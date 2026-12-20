/**
 * handleEngineError — outer-catch error handling for handleQueryInternal.
 *
 * Extracted from query/handler.mjs lines 3461-3563 (WFS-handler-decompose
 * step 1, plan §5 helper 7). Pure function of the catch state — closes over
 * NO mutable handler.mjs state. Tests inject deps via vi.mock() of the
 * sibling modules below.
 *
 * Load-bearing branches preserved:
 *   B4 — Worker billing 4xxx classifier runs BEFORE the generic-error path.
 *        Reorder breaks the UPGRADE flow: MODEL_RESTRICTED would emit
 *        AUTH_ERROR instead of routing the user to billing.
 *   B5 — Every error return calls the close-trio:
 *          getActiveQuery(id) → deleteActiveQuery(id) → safeCloseQuery(unwrap(...))
 *        Skipping safeCloseQuery leaks the SDK child cli.js subprocess.
 *   H3 — Langfuse activeToolSpans are force-ended only for spans whose
 *        toolData.requestId === id. Ending unrelated requests' spans would
 *        truncate concurrent queries' traces.
 *
 * @typedef {Object} HandleEngineErrorCtx
 * @property {string} id                     Request ID (the SDK query id)
 * @property {string} [conversationId]       Reserved for future use; not read here
 * @property {string} [cliConfigPath]        Reserved for future use; not read here
 * @property {string} [mediaCredsPath]       Reserved for future use; not read here
 *
 * @typedef {Object} LangfuseDeps
 * @property {Map<string, {requestId: string, span: any}>} activeToolSpans
 * @property {boolean} langfuseEnabled
 *
 * @typedef {Object} TaskRunCleanup
 * @property {() => string|null} getTaskRunCleanup
 * @property {(id: string|null) => void} setTaskRunCleanup
 */

import {
  detectErrorCode,
  isNetworkOrRateLimit,
  getErrorCode,
  isRecoverable,
  extractWorkerCode,
} from "../protocol/errors.mjs";
import { getErrorMetadata } from "../observability/langfuse-helpers.mjs";
import { emit, log } from "../protocol/emit.mjs";
import {
  getActiveQuery,
  deleteActiveQuery,
  safeCloseQuery,
  unwrapActiveQueryHandle,
} from "./active-queries.mjs";
import { completeRun as _taskRunsCompleteRun } from "../tasks/runs.mjs";
import { forgetRun as _messageLogForgetRun } from "../tasks/message-log.mjs";
// VAL-031: BYOK credential-failure detection. Fires alongside the normal
// error event below, regardless of which branch ultimately renders the
// user-facing message — the predicate is gated on BYOK mode + auth/quota
// classification so non-BYOK or non-credential errors emit nothing extra.
// Symmetric Pi path lives in engine/pi-query-lifecycle.mjs.
import { maybeEmitByokCredentialFailure } from "./byok-failure.mjs";
// Task 9: scrub the generic user-facing error message. Pi errors reach this
// seam (handler.mjs routes a thrown Pi route here with runtime:'pi'), so raw
// provider/transport text — incl. developer env-var guidance — must be scrubbed.
import { scrubCredentialShapes } from "../engine/pi-errors.mjs";

/**
 * @param {Error & {sdkErrors?: string[], body?: string, sdkSubtype?: string, status?: number}} error
 * @param {HandleEngineErrorCtx} ctx
 * @param {LangfuseDeps} langfuseDeps
 * @param {TaskRunCleanup} taskRunCleanup
 */
export function handleEngineError(error, ctx, langfuseDeps, taskRunCleanup) {
  // Spec 7 (D2/M10 — Task 13 Step 2): runtime/provider vocabulary. The
  // handler threads the resolved route ('pi' + the ACTUAL Pi provider);
  // absent (claude routes, pre-route throws) keeps today's 'claude'
  // classification byte-identical.
  const { id, runtime = "claude", provider = null } = ctx;
  const { activeToolSpans, langfuseEnabled } = langfuseDeps;

  // 1. IMPL-001: mark any outstanding task run as failed. Read the run id
  //    via the closure-scoped getter so a half-created run from earlier in
  //    handleQueryInternal is still finalised. Set to null so the orchestrator's
  //    finally cannot double-finalise.
  try {
    const taskRunId = taskRunCleanup.getTaskRunCleanup();
    if (taskRunId) {
      _taskRunsCompleteRun(taskRunId, {
        status: "failed",
        error: error?.message || String(error),
      });
      _messageLogForgetRun(taskRunId);
      taskRunCleanup.setTaskRunCleanup(null);
    }
  } catch (runErr) {
    log(
      `[task-run] failed-state completeRun threw (non-fatal): ${runErr?.message ?? runErr}`,
    );
  }

  // 2a. VAL-031 BYOK credential-failure detection. Runs BEFORE the billing
  //     classifier so the frontend BYOK banner fires regardless of which
  //     downstream branch (B4 billing or generic) renders the user-facing
  //     error. Detection-only — never auto-falls-back (AI-WITH-YOU gate).
  //     Wrapped in maybeEmitByokCredentialFailure so a downstream emit
  //     failure never masks the original engine error.
  maybeEmitByokCredentialFailure(
    emit,
    {
      engine: runtime === "pi" ? "pi" : "claude",
      ...(runtime === "pi" && provider ? { provider } : {}),
      error,
      statusCode: error?.status ?? null,
    },
    log,
  );

  // 2. Classify Worker billing 4xxx errors (B4 — must run BEFORE generic path).
  let workerCode = null;
  try {
    const text =
      error?.sdkErrors?.join(" ") || error?.body || error?.message || "";
    workerCode = extractWorkerCode(text);
  } catch {
    /* ignore extraction errors */
  }

  const is402 =
    error?.status === 402 ||
    workerCode === "FREE_QUOTA_EXCEEDED" ||
    workerCode === "SUBSCRIPTION_REQUIRED" ||
    workerCode === "CREDITS_EXHAUSTED" ||
    workerCode === "NO_PAYMENT_METHOD" ||
    workerCode === "RELOAD_FAILED";
  const isModelRestricted =
    error?.status === 403 || workerCode === "MODEL_RESTRICTED";

  if (is402 || isModelRestricted) {
    const code =
      workerCode === "FREE_QUOTA_EXCEEDED"
        ? "4003"
        : workerCode === "CREDITS_EXHAUSTED"
          ? "4005"
          : workerCode === "NO_PAYMENT_METHOD"
            ? "4006"
            : workerCode === "RELOAD_FAILED"
              ? "4007"
              : workerCode === "MODEL_RESTRICTED"
                ? "4004"
                : "4002";
    const message =
      workerCode === "FREE_QUOTA_EXCEEDED"
        ? "Free credits exhausted. Upgrade to Pro for unlimited usage."
        : workerCode === "CREDITS_EXHAUSTED"
          ? "Credits exhausted. Enable Extra Usage in Settings to continue."
          : workerCode === "NO_PAYMENT_METHOD"
            ? "No payment method on file. Add one in Billing Settings."
            : workerCode === "RELOAD_FAILED"
              ? "Auto-reload paused. Update your payment method in Settings."
              : workerCode === "MODEL_RESTRICTED"
                ? "This model requires a Pro subscription."
                : "Subscription required to use Orion Agent.";
    emit({ type: "error", id, code, message, recoverable: false });
    const billingFailedQuery = getActiveQuery(id);
    deleteActiveQuery(id);
    safeCloseQuery(unwrapActiveQueryHandle(billingFailedQuery), id);
    return;
  }

  // 3. Generic error path.
  const errorCode = error?.sdkSubtype
    ? getErrorCode(error.sdkSubtype)
    : detectErrorCode(error);
  const errorMeta = getErrorMetadata(error);
  const recoverable = error?.sdkSubtype
    ? isRecoverable(error.sdkSubtype)
    : isNetworkOrRateLimit(error);

  // H3 — force-end Langfuse spans for THIS request only. Other concurrent
  // queries' spans must remain open.
  if (langfuseEnabled) {
    for (const [toolId, toolData] of activeToolSpans) {
      if (toolData.requestId === id && toolData.span) {
        toolData.span.update({
          level: "ERROR",
          statusMessage: "Request failed",
        });
        toolData.span.end();
        activeToolSpans.delete(toolId);
      }
    }
  }

  emit({
    type: "error",
    id,
    code: errorCode,
    message: scrubCredentialShapes(error?.message || String(error)),
    recoverable,
    category: errorMeta?.category,
  });
  const genericFailedQuery = getActiveQuery(id);
  deleteActiveQuery(id);
  safeCloseQuery(unwrapActiveQueryHandle(genericFailedQuery), id);
}
