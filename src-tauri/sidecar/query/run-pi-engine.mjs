/**
 * runPiEngine — thin QueryContext adapter over the PiSessionHost
 * (Spec 5 / mega-plan Task 7 Step 3).
 *
 * The Pi-engine orchestration (cached fast path + full-setup fresh path)
 * moved VERBATIM into engine/pi-session-host.mjs — the SINGLE construction
 * path for Pi sessions. This module's remaining responsibilities:
 *
 *   1. The Phase-1 interim billing gate (`assertPiBillingGate`) — untouched
 *      (PLAN-billing-enforcement-hardening §6).
 *   2. piEmit construction (`createPiEmit` — modelChange → trackModelSwitch
 *      Langfuse enrichment).
 *   3. QueryContext (RunPiEngineCtx) → `runPiSession()` input translation.
 *      No second resource loader, no second policy object — the host owns
 *      both (mega-plan L913-915).
 *
 * The host's helpers are re-exported here by name for existing consumers
 * (specs + downstream imports). See engine/pi-session-host.mjs for the
 * RunPiEngineCtx field inventory and the load-bearing branch docs
 * (D2-D5).
 *
 * @typedef {import('../engine/pi-session-host.mjs')} PiSessionHost
 */

import { assertPiBillingGate } from "./pi-billing-gate.mjs";
import { log } from "../protocol/emit.mjs";
import {
  classifyLegacyHistoryIdentity,
  isLegacyHistoryError,
  resolveLegacyConversationHistory,
} from "../sessions/legacy-history-resolver.mjs";
import {
  createPiEmit,
  normalizeContentBlocksForPi,
  resolvePiAttachments,
  deriveCliCommandLists,
  runPiEngineCached,
  runPiEngineFresh,
  runPiSession,
} from "../engine/pi-session-host.mjs";

// Back-compat named re-exports — same functions, single implementation in
// the host (never a second copy; `export * from` is a dts-generator hard
// error, so names are explicit).
export {
  createPiEmit,
  normalizeContentBlocksForPi,
  resolvePiAttachments,
  deriveCliCommandLists,
  runPiEngineCached,
  runPiEngineFresh,
};

/**
 * Top-level Pi engine dispatcher: billing gate, piEmit, then the host.
 *
 * @param {object} ctx    RunPiEngineCtx (see pi-session-host.mjs)
 * @param {object} perms  { boundCanUseTool, runPolicyContext }
 * @param {object} deps   Engine deps (setActiveQuery/.../trackModelSwitch)
 * @returns {Promise<unknown>}                Whatever runPiAgentQuery returns
 */
export async function runPiEngine(ctx, perms, deps) {
  // Phase 1 interim billing gate (PLAN-billing-enforcement-hardening §6):
  // POOLED providers only — BYOK / codex / ollama / Pi-anthropic skip.
  // Runs before BOTH the cached and fresh paths. Throws a 402-shaped error
  // that handleQueryInternal's handleEngineError (B4) renders canonically.
  // TEMPORARY: delete per provider once the Phase 2 Worker proxy covers it.
  await assertPiBillingGate(ctx.route);

  const piEmit = createPiEmit(deps.trackModelSwitch);
  const dispatch = (conversationHistory, legacyHistoryResolution = null) =>
    runPiSession({
      entrypoint: "chat",
      command: ctx.command,
      route: ctx.route,
      runPolicyContext: ctx.runPolicyContext,
      cwd: ctx.effectiveCwd,
      sessionType: ctx.options?.sessionType,
      userAvailable: ctx.runPolicyContext?.userAvailable,
      conversationHistory: conversationHistory ?? null,
      legacyHistoryResolution,
      toolProfile: "standard",
      packageProfile: "standard",
      hookProfile: "standard",
      deps: { ctx, perms, engine: deps, piEmit },
    });

  // ── Spec 7 (B4 — Task 12): resume classifier — probe → bridge → persist ──
  // INTERACTIVE conversations only. Reserved background/child ids are left
  // for the host namespace seam to reject; a bot_ prefix is not provenance
  // and therefore never exempts a serialized query from legacy recovery. The bridge:
  //  - resumes valid Pi persistence untouched;
  //  - converts unknown-Claude rows by making THIS query the seeded first
  //    Pi session (conversationHistory → the host's M5a preamble path);
  //    the 'legacy' classification is stamped onto the OPTIONS BAG before
  //    the dispatch so the lifecycle's complete event carries it and the
  //    frontend persists it via update_runtime_identity;
  //  - throws PiSessionStaleError on invalid persistence (fail loud);
  //  - unrelated classification INFRA failure degrades to a plain dispatch
  //    only when no legacy identity is recognized; every recovery failure for
  //    a recognized identity is authoritative and fails before dispatch.
  const piConversationId = ctx.options?.conversationId;
  const legacyIdentity = classifyLegacyHistoryIdentity(ctx.options);
  // Spec 7 (F9): both persisted runtime classifications bypass the adapter's
  // per-turn probe/bridge. The host owns persistence precedence and any
  // durable legacy recovery for already-stamped rows.
  const alreadyClassified =
    ctx.options?.runtimeKind === "pi" || ctx.options?.runtimeKind === "legacy";
  if (
    piConversationId &&
    !alreadyClassified &&
    !/^(cron|autopilot|subagent)_/.test(piConversationId)
  ) {
    let converted = null;
    let dispatchStarted = false;
    try {
      // Probe Pi FIRST. A valid persisted Pi session always wins over an old
      // legacy id; malformed persistence remains a typed fail-loud error.
      const { preparePiConversation } = await import(
        "../sessions/legacy-session-bridge.mjs"
      );
      const preflight = await preparePiConversation({
        conversationId: piConversationId,
        runtimeKind: ctx.options?.runtimeKind ?? "unknown",
        runtimeSessionId: ctx.options?.runtimeSessionId ?? null,
        legacySdkSessionId: null,
        transcript: null,
        createSession: async () => {
          throw new Error("legacy preflight must not create a session");
        },
      });
      if (preflight.action === "resume") {
        dispatchStarted = true;
        return await dispatch(null);
      }

      // Without durable legacy evidence, the host's existing cross-engine
      // context path may still provide a preamble, but cache-only turns never
      // classify a conversation as legacy.
      if (!legacyIdentity.recognized) {
        dispatchStarted = true;
        return await dispatch(null);
      }

      const resolved = resolveLegacyConversationHistory({
        conversationId: piConversationId,
        sessionId: ctx.options?.sessionId ?? null,
        runtimeKind: ctx.options?.runtimeKind ?? "unknown",
        runtimeSessionId: ctx.options?.runtimeSessionId ?? null,
        legacySdkSessionId: legacyIdentity.legacySdkSessionId,
        queryLegacySdkSessionId: ctx.options?.legacySdkSessionId ?? null,
        dbPath: ctx.options?.legacyHistoryFallback?.databasePath,
        ...(ctx.options?.legacyHistoryFallback
          ? { databaseFallback: ctx.options.legacyHistoryFallback }
          : {}),
      });
      await preparePiConversation({
        conversationId: piConversationId,
        runtimeKind: ctx.options?.runtimeKind ?? "unknown",
        runtimeSessionId: ctx.options?.runtimeSessionId ?? null,
        legacySdkSessionId: legacyIdentity.legacySdkSessionId,
        transcript: resolved.turns,
        createSession: async ({ conversationHistory }) => {
          // Persist-classification ordering: the complete event fires
          // DURING this dispatch — the options bag must carry the
          // classification before it.
          ctx.options.runtimeKind = "legacy";
          ctx.options.legacySdkSessionId =
            legacyIdentity.legacySdkSessionId ?? null;
          dispatchStarted = true;
          converted = {
            result: await dispatch(conversationHistory, resolved),
          };
          // The bridge probes the persisted header for the real id.
          return {};
        },
      });
    } catch (err) {
      // A conversion dispatch failure IS the query failure (the bridge
      // already cleaned partial persistence), and every recovery failure for
      // a recognized legacy identity stays authoritative.
      if (legacyIdentity.recognized || isLegacyHistoryError(err) || dispatchStarted) {
        throw err;
      }
      // #613 review: unusable Pi persistence (corrupt/truncated JSONL —
      // PI_SESSION_STALE from the preflight probe) used to fail LOUD here on
      // every send, permanently bricking the conversation while the recovery
      // machinery sat one branch away. With no recognized legacy identity
      // there is nothing the loud failure protects: degrade to a plain
      // dispatch — the host's #609 FM-C gate classifies the persistence as
      // unusable (`hasUsableSessionFiles`) and reseeds from the authoritative
      // SQLite tail instead of starting empty.
      if (err?.code === "PI_SESSION_STALE") {
        log(
          `[run-pi-engine] Pi persistence for ${piConversationId} is unusable (${err?.message}); ` +
            `dispatching with SQLite-tail recovery instead of failing the send`,
        );
      }
      // Anything else is non-legacy classification infrastructure — degrade.
    }
    if (converted) return converted.result;
  }

  return await dispatch(null);
}
