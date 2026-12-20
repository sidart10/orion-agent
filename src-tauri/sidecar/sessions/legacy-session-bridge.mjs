/**
 * Legacy session bridge — the single legacy→Pi conversion seam
 * (Spec 7, Task 12 Step 4; mega-plan L1227-1261).
 *
 * `preparePiConversation` classifies an INTERACTIVE conversation row at
 * first resume and, when it is a Claude-SDK-only conversation, seeds the
 * first Pi session from the DB-visible transcript (OQ-1: the on-disk
 * Claude JSONL under {appData}/sdk-sessions/ is probe/forensic input only
 * and is NEVER deleted by this bridge). Seeding rides the host's existing
 * cross-engine preamble support: the transcript turns flow through
 * `createSession({ conversationId, conversationHistory })` into
 * `runPiSession({ conversationHistory })` where `buildCrossEngineContext`
 * renders the capped preamble (`PI_RECOVERY_SEED_BUDGET`: 10 pairs / 1500
 * chars / 32000 total, oldest shed first — lossy
 * by design; the FULL fidelity record remains the untouched legacy
 * artifacts: DB messages + the Claude JSONL).
 *
 * Global constraint (mega-plan L38, verbatim): "Preserve legacy
 * transcripts. A failed legacy-session conversion must leave the original
 * conversation readable and must not silently start an empty chat." —
 * on failure this module removes the Pi persistence the attempt window
 * created (snapshot-scoped; no empty/partial runtime session survives)
 * and rethrows; the legacy inputs are never mutated. Snapshot-time files
 * are preserved; a mid-window concurrent write is an accepted residual
 * race (narrowed by the host's per-conversation dispatch lock).
 *
 * M8: background/child namespaced ids (cron_/autopilot_/subagent_) never
 * enter the bridge — they never had Claude SDK transcripts.
 *
 * @module sessions/legacy-session-bridge
 */

import { existsSync } from "node:fs";
import { join } from "node:path";

import {
  hasSessionFiles,
  probePiSession,
  getSessionDir,
} from "../engine/pi-session-manager.mjs";
import { log as defaultLog } from "../protocol/emit.mjs";

const NAMESPACED_ID = /^(cron|autopilot|subagent)_/;

/**
 * @typedef {Object} PreparePiConversationResult
 * @property {'resume'|'converted'|'fresh'} action
 * @property {'pi'|'legacy'|'unknown'} runtimeKind - the classification the
 *   caller persists via `update_runtime_identity` (adaptation 6)
 * @property {string|null} runtimeSessionId - the REAL Pi session id
 * @property {string|null} legacySdkSessionId
 */

/**
 * Classify + (when needed) convert a conversation for the Pi runtime.
 *
 * Matrix (plan L1238):
 * - unknown-Pi: valid Pi persistence exists → resume as 'pi' (no seed).
 * - unknown-Claude / first conversion: no Pi persistence + legacy inputs
 *   (transcript or legacySdkSessionId) → seed the first Pi session via
 *   `createSession`, classify 'legacy'.
 * - idempotent repeat: an already-converted ('legacy') row with valid
 *   persistence → resume; `createSession` is NOT called again.
 * - partial failure: `createSession` throws → files the attempt window
 *   created (snapshot-scoped — including the attempt's own flushed
 *   session) are removed; the error propagates; legacy record intact.
 * - retry: after a cleaned failure the next call RECONVERTS cleanly and
 *   re-seeds the preamble (the attempt's flushed session never survives
 *   to be resumed as a partial conversation).
 *
 * @param {{
 *   conversationId: string,
 *   runtimeKind?: 'unknown'|'legacy'|'pi',
 *   runtimeSessionId?: string|null,
 *   legacySdkSessionId?: string|null,
 *   transcript?: Array<{role: string, content: string}>|null,
 *   createSession: (args: { conversationId: string,
 *     conversationHistory: Array<object>|null }) =>
 *     Promise<{ runtimeSessionId?: string|null } | void>,
 *   log?: (message: string) => void,
 * }} params
 * @returns {Promise<PreparePiConversationResult>}
 */
export async function preparePiConversation({
  conversationId,
  runtimeKind = "unknown",
  runtimeSessionId = null,
  legacySdkSessionId = null,
  transcript = null,
  createSession,
  log = defaultLog,
} = {}) {
  if (!conversationId || typeof conversationId !== "string") {
    throw new TypeError("preparePiConversation requires a conversationId");
  }
  if (NAMESPACED_ID.test(conversationId)) {
    throw new TypeError(
      `preparePiConversation: background/child-namespaced conversation ids never enter the legacy bridge ("${conversationId}")`,
    );
  }
  if (typeof createSession !== "function") {
    throw new TypeError("preparePiConversation requires a createSession callback");
  }

  // 1) Real Pi persistence present → validate and resume. probePiSession
  //    throws PiSessionStaleError on invalid persistence (fail loud — the
  //    caller owns the recovery decision; this bridge never deletes
  //    persistence it did not create).
  if (hasSessionFiles(conversationId)) {
    const probe = probePiSession({
      conversationId,
      candidateSessionId: runtimeSessionId,
    });
    return {
      action: "resume",
      // A previously converted row keeps its 'legacy' classification (it
      // retains legacy_sdk_session_id regardless — M5c); everything else
      // with real Pi persistence is 'pi'.
      runtimeKind: runtimeKind === "legacy" ? "legacy" : "pi",
      runtimeSessionId: probe.runtimeSessionId,
      legacySdkSessionId: legacySdkSessionId ?? null,
    };
  }

  // 2) No Pi persistence. Without legacy inputs there is nothing to
  //    convert — the normal first-turn path owns fresh sessions.
  const turns = Array.isArray(transcript)
    ? transcript.filter((t) => t && typeof t === "object")
    : [];
  const hasLegacyInputs = turns.length > 0 || !!legacySdkSessionId;
  if (!hasLegacyInputs) {
    return {
      action: "fresh",
      runtimeKind: "unknown",
      runtimeSessionId: null,
      legacySdkSessionId: null,
    };
  }

  // 3) Conversion: seed the first Pi session from the DB-visible transcript.
  //    A cleaned/aged transcript degrades to whatever turns the DB still
  //    carries (possibly none) — the conversation still converts and the
  //    legacy record remains the readable fidelity source.
  // RE-VERIFY FIX-1: snapshot the session-dir listing BEFORE the attempt —
  // failure cleanup removes exactly the files the attempt window created
  // (regardless of header validity: the SDK flushes the attempt's OWN
  // session on the first assistant append, and preserving it would make the
  // retry resume a partial session instead of reconverting).
  let preAttemptFiles = new Set();
  try {
    const dir = getSessionDir(conversationId);
    if (existsSync(dir)) {
      const { readdirSync } = await import('node:fs');
      preAttemptFiles = new Set(readdirSync(dir));
    }
  } catch {
    preAttemptFiles = new Set();
  }
  try {
    const created = await createSession({
      conversationId,
      conversationHistory: turns.length > 0 ? turns : null,
    });
    let sid = created?.runtimeSessionId ?? null;
    if (!sid) {
      // The creator did not report the id — read it from the REAL header.
      const probe = probePiSession({ conversationId });
      sid = probe.valid ? probe.runtimeSessionId : null;
    }
    if (!sid) {
      throw new Error(
        `legacy conversion for "${conversationId}" produced no persisted Pi session`,
      );
    }
    log(
      `[legacy-session-bridge] Converted "${conversationId}" → Pi session ${sid} (legacySdkSessionId=${legacySdkSessionId ?? "(none)"}, seededTurns=${turns.length})`,
    );
    return {
      action: "converted",
      runtimeKind: "legacy",
      runtimeSessionId: sid,
      legacySdkSessionId: legacySdkSessionId ?? null,
    };
  } catch (err) {
    // Partial-failure cleanup (RE-VERIFY FIX-1: SNAPSHOT-scoped): delete
    // exactly the files created during the attempt window — including the
    // attempt's OWN flushed session — so the retry re-enters conversion
    // and re-seeds the preamble (the retry-converts-cleanly contract).
    // Files present at the snapshot survive untouched. The mid-window
    // concurrent-sibling write is an accepted residual race, narrowed in
    // production by the host's per-conversation dispatch lock. Legacy
    // artifacts (DB messages, {appData}/sdk-sessions/) are NEVER touched.
    try {
      const dir = getSessionDir(conversationId);
      if (existsSync(dir)) {
        const { readdirSync, unlinkSync, rmdirSync } = await import('node:fs');
        let kept = 0;
        for (const file of readdirSync(dir)) {
          if (preAttemptFiles.has(file)) {
            kept += 1;
          } else {
            try {
              unlinkSync(join(dir, file));
            } catch {
              /* best-effort */
            }
          }
        }
        if (kept === 0) {
          try {
            rmdirSync(dir);
          } catch {
            /* non-empty or already gone */
          }
        }
        log(
          `[legacy-session-bridge] Conversion failed for "${conversationId}" — removed the attempt's partial Pi persistence (${kept} snapshot-time file(s) preserved; legacy transcript remains readable)`,
        );
      }
    } catch (cleanupErr) {
      log(
        `[legacy-session-bridge] Partial-persistence cleanup failed for "${conversationId}" (non-fatal): ${cleanupErr?.message}`,
      );
    }
    throw err;
  }
}
