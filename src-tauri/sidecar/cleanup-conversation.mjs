/**
 * Conversation Cleanup Helper (IMPL-008)
 *
 * NOTE (#613 review): the `cleanup_conversation` stdin command that invokes
 * this helper has no sender — sdk-runner.mjs dispatches the case, but
 * `delete_conversation` kills the sidecar and never sends it. The LIVE
 * deletion path for a conversation's on-disk artifacts is Rust-side: `cleanup_conversation_files` in
 * `src-tauri/src/commands/conversation/crud.rs`, which covers the same
 * surface (pi-sessions dir, context file, continuity records). Keep the two
 * in sync if either surface changes.
 *
 * Extracted from `sdk-runner.mjs`'s `cleanup_conversation` case body so the
 * full flow is independently testable WITHOUT loading the rest of the
 * sidecar (sdk-runner.mjs transitively imports `node:sqlite` consumers
 * which Vitest cannot bundle under jsdom — see IMPL-007 summary's
 * "Pre-existing infra failure" note).
 *
 * Responsibilities (each step is best-effort + failure-isolated):
 *   1. Pi session-files via `deleteSession` (IMPL-006, legacy)
 *   2. In-memory conversation context via `clearContext` (legacy)
 *   3. Structured continuity records via `deleteContinuity` (IMPL-008)
 *
 * The third step is wrapped in its OWN try/catch so a failure there does
 * not reverse the first two. When `getContinuityRoot()` returns null
 * (continuity not wired in this process), the third step silently no-ops.
 *
 * The continuity root in production is resolved from environment variables
 * via `resolveContinuityRootFromEnv()`:
 *   - `ORION_CONTINUITY_ROOT` (explicit override) → returned verbatim
 *   - `ORION_APP_DATA_DIR` → resolved through `resolveContinuityRoot()`
 *     (so the standard `{appDataDir}/continuity` shape is used)
 *   - Neither set → null (continuity not configured; skip)
 *
 * sdk-runner.mjs main() resolves the root once at boot through
 * `resolveContinuityRootFromEnv()`, passes the value to
 * `configureConversationContext`, and shares it through the
 * `getContinuityRoot` closure with handler.mjs and the Pi engine deps.
 * The `cleanup_conversation` case calls this helper without a
 * `getContinuityRoot` dep, so the helper resolves from env itself.
 */

import { resolveContinuityRoot } from "./continuity/store.mjs";

/**
 * Resolve the structured-continuity root for cleanup. Returns null when
 * continuity is not configured in this process.
 *
 * Returns null on resolution failure — `resolveContinuityRoot` throws on
 * forbidden ancestors and we don't want that to break the broader cleanup
 * path. The caller treats null as "continuity not configured; skip".
 *
 * @returns {string | null}
 */
export function resolveContinuityRootFromEnv() {
  const explicit = process.env.ORION_CONTINUITY_ROOT;
  if (typeof explicit === "string" && explicit.length > 0) {
    return explicit;
  }
  const appDataDir = process.env.ORION_APP_DATA_DIR;
  if (typeof appDataDir !== "string" || appDataDir.length === 0) {
    return null;
  }
  try {
    return resolveContinuityRoot({ appDataDir });
  } catch {
    return null;
  }
}

/**
 * Handle a `cleanup_conversation` command. Removes:
 *   - Pi session files via `deleteSession` (IMPL-006)
 *   - In-memory conversation context via `clearContext` (legacy)
 *   - Structured continuity records via `deleteContinuity` (IMPL-008)
 *
 * Each of the three is wrapped in its OWN try/catch so a failure in one
 * does not block the other two. Pi session + context cleanup share an
 * outer try (matches the pre-IMPL-008 behaviour) so a failure in either
 * is reported as a single cleanup failure; structured continuity is
 * wrapped separately because it is purely additive and must not break
 * the legacy path.
 *
 * Exported so unit tests can invoke it directly with mocked deps without
 * driving the full stdin loop or importing sdk-runner.mjs.
 *
 * @param {{ id?: string, conversation_id?: string }} command
 * @param {{
 *   log: (msg: string) => void,
 *   importPiSessionManager?: () => Promise<any>,
 *   importConversationContext?: () => Promise<any>,
 *   importContinuityStore?: () => Promise<any>,
 *   getContinuityRoot?: () => (string | null),
 * }} deps
 * @returns {Promise<void>}
 */
export async function cleanupConversation(command, deps) {
  const log_ = deps?.log || (() => {});
  const { conversation_id: convId } = command || {};

  // Legacy cleanups (Pi session files + in-memory conversation context).
  // Shared try/catch matches the pre-IMPL-008 behaviour.
  try {
    const piMod = deps?.importPiSessionManager
      ? await deps.importPiSessionManager()
      : await import("./engine/pi-session-manager.mjs");
    piMod.deleteSession(convId);
    const ctxMod = deps?.importConversationContext
      ? await deps.importConversationContext()
      : await import("./query/conversation-context.mjs");
    ctxMod.clearContext(convId);
    log_(`Cleaned up session data for conversation ${convId}`);
  } catch (err) {
    log_(`Error cleaning up conversation ${convId}: ${err?.message}`);
  }

  // IMPL-008: structured continuity deletion (separate try/catch so a
  // failure here cannot reverse the legacy cleanup above).
  try {
    const root = deps?.getContinuityRoot
      ? deps.getContinuityRoot()
      : resolveContinuityRootFromEnv();
    if (root && convId) {
      const contMod = deps?.importContinuityStore
        ? await deps.importContinuityStore()
        : await import("./continuity/store.mjs");
      const result = await contMod.deleteContinuity(root, convId, {
        logger: (m) => log_(`[deleteContinuity] ${m}`),
      });
      log_(
        `[cleanup] structured continuity: parent=${result.parentDeleted}, subagents=${result.subagentsDeleted}, tmp=${result.tmpDeleted}, errors=${result.errors.length}`,
      );
    }
  } catch (err) {
    log_(
      `[cleanup] structured continuity delete error (non-fatal): ${err?.message || err}`,
    );
  }
}
