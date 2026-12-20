/**
 * TrustedEvaluatorService — the in-parent evaluator boundary
 * (Spec 6 C1, brief M21 / mega-plan L1033-1041; adaptation 7).
 *
 * Binds the pure evaluator cores ({capture,failure,signal-detector}
 * cores) to a completion callback backed by `runPiCompletion`:
 *
 *   - Authority: a sidecar-minted UTILITY policy (M14 —
 *     mintBackgroundRunPolicyContext, entrypoint 'evaluator'); Contract 3
 *     holds — the branded context lives ONLY in this parent process, never
 *     in a hook subprocess, never over stdin.
 *   - Route (M19b, transport per M7): resolvePiModelRoute UNCONDITIONALLY —
 *     the evaluator `claude-haiku-*` id resolves to the Pi `orion-anthropic`
 *     transport, and M7 registers that transport whenever it is actually
 *     STAGED. Billing follows the staged
 *     mode: the Credits pair (ANTHROPIC_BASE_URL + ANTHROPIC_AUTH_TOKEN)
 *     rides the Worker Anthropic proxy — server-side `proxy-` rows; a
 *     staged ANTHROPIC_API_KEY (BYOK direct) goes straight to
 *     api.anthropic.com on the user's own key — no Worker row at all.
 *     Either way the client side never reports: the reportPiUsage skip for
 *     orion-anthropic is unconditional, and runPiCompletion never enters
 *     the lifecycle reporter at all (M20.3).
 *   - Recursion firewall: runPiCompletion derives all-profiles-none and
 *     dispatches piAgentQuery DIRECTLY (never the lifecycle wrapper) — a
 *     completion fired from an evaluator can never re-trigger a hook.
 *   - Timeout budgets preserved via AbortSignal (capture 12s, failure 8s,
 *     signal extraction 2.5s). NOTE: the legacy per-call `max_tokens` cap
 *     is not expressible through the session transport; the verbatim
 *     prompts already demand terse JSON verdicts.
 *   - Fail open EVERYWHERE: a missing binding (no vault, mint failure)
 *     degrades to the deterministic guards/fallbacks PRE-network.
 *
 * Consumed by engine/pi-hook-adapter.mjs (in-process interception of the
 * configured evaluator commands). The Claude programmatic-hook consumer was
 * deleted with the runtime in Spec 9 Task 12.
 *
 * @module hooks/trusted-evaluator-service
 */

import { resolvePiModelRoute } from '../engine/pi-model-resolver.mjs';
import { evaluateCaptureSignals } from './capture-evaluator-core.mjs';
import { evaluateFailureSignals } from './failure-evaluator-core.mjs';
import { extractSignalsViaComplete } from './signal-detector-core.mjs';

const EVALUATOR_MODEL = 'claude-haiku-4-5-20251001';

let requestCounter = 0;

/**
 * Create a service instance.
 *
 * @param {{
 *   policy?: object|null,          // pre-minted trusted policy (tests / host capture)
 *   vaultRoot?: string|null,       // mint containment override
 *   model?: string,                // evaluator model id
 *   log?: (msg: string) => void,
 * }} [options]
 */
export function createTrustedEvaluatorService(options = {}) {
  const log = options.log ?? (() => {});
  const model = options.model ?? EVALUATOR_MODEL;

  // Lazy binding, KEYED on the containment source (BR-5): a sign-in /
  // vault switch changes ORION_VAULT_ROOT and the next evaluation
  // re-derives the binding instead of pinning a pre-auth containment
  // (process.cwd()) for the process lifetime. A mint/route FAILURE is
  // never cached — the failed result is returned for THIS call only
  // (deterministic fail-open) and the next evaluation retries.
  let bindingState = null; // { key, complete } | null
  const currentBindingKey = () =>
    options.policy
      ? '__explicit_policy__'
      : (options.vaultRoot ?? process.env.ORION_VAULT_ROOT ?? process.cwd());
  const getBinding = async () => {
    const key = currentBindingKey();
    if (bindingState && bindingState.key === key) return bindingState;
    try {
      const policy =
        options.policy ??
        (await (async () => {
          const { mintBackgroundRunPolicyContext } = await import(
            '../permissions/background-policy.mjs'
          );
          return mintBackgroundRunPolicyContext({
            containmentRoot: key,
            sessionType: 'utility',
            entrypoint: 'evaluator',
          });
        })());
      const route = resolvePiModelRoute(model);
      const complete = async (prompt, { timeoutMs = 8000 } = {}) => {
        const { runPiCompletion } = await import('../engine/pi-session-host.mjs');
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
          requestCounter += 1;
          const result = await runPiCompletion({
            prompt,
            route,
            runPolicyContext: policy,
            cwd: policy.executionCwd,
            abortSignal: controller.signal,
            deps: { requestId: `evaluator-${Date.now()}-${requestCounter}` },
          });
          if (result?.error) throw new Error(String(result.error));
          return result?.text ?? '';
        } finally {
          clearTimeout(timer);
        }
      };
      bindingState = { key, complete };
      return bindingState;
    } catch (err) {
      log(
        `[trusted-evaluator] binding unavailable (deterministic fail-open THIS call; retry next evaluation): ${err?.message}`,
      );
      // BR-5: not memoized — a transient failure must not degrade the
      // process to deterministic-only until restart.
      return { key, complete: null };
    }
  };

  return {
    /** Stop payload → capture verdict ({ok} | {ok:false, reason}). */
    async evaluateCapture(input) {
      // Guards run BEFORE any binding work (pre-network fast path).
      if (!input || typeof input !== 'object') return { ok: true };
      if (input.stop_hook_active || input.stopHookActive) return { ok: true };
      const lastMessage =
        input.last_assistant_message || input.lastAssistantMessage || '';
      if (lastMessage.length < 200) return { ok: true };
      const { complete } = await getBinding();
      return evaluateCaptureSignals(input, { complete, log });
    },

    /** PostToolUseFailure payload → failure verdict. */
    async evaluateFailure(input) {
      if (!input || typeof input !== 'object') return { ok: true };
      if (input.is_interrupt || input.isInterrupt) return { ok: true };
      const { complete } = await getBinding();
      return evaluateFailureSignals(input, { complete, log });
    },

    /** Prompt → extracted signals (model-backed, deterministic fallback). */
    async extractSignals(prompt) {
      const { extractSignalsDeterministic, normalizeSignals } = await import(
        './signal-detector-hook.mjs'
      );
      const { complete } = await getBinding();
      return extractSignalsViaComplete(String(prompt ?? ''), {
        complete,
        fallback: extractSignalsDeterministic,
        normalize: normalizeSignals,
      });
    },

    /** Full UserPromptSubmit side-effect path (journal write + dedupe). */
    async detectSignals(input) {
      const { handleSignalDetectorHook } = await import('./signal-detector-hook.mjs');
      return handleSignalDetectorHook(input, {
        extractor: (message) => this.extractSignals(message),
        log,
      });
    },
  };
}

// ── Process-level lazy singleton (both engines share one binding) ───────────

let singleton = null;

/** @param {Parameters<typeof createTrustedEvaluatorService>[0]} [options] */
export function getTrustedEvaluatorService(options) {
  if (!singleton) singleton = createTrustedEvaluatorService(options);
  return singleton;
}

/** Test-only: drop the singleton + binding memo. */
export function _resetTrustedEvaluatorServiceForTests() {
  singleton = null;
}
