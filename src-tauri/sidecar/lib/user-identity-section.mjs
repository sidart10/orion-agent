/**
 * user-identity-section.mjs — shared "address the user by name" prompt layer.
 *
 * The Settings → Account `display_name` user preference is how the user tells
 * Orion what to call them. This module is the ONE consumer that turns that
 * preference into a system-prompt section:
 *
 *   (pre-Spec-9) Claude SDK — its top-level builder called
 *     buildUserIdentitySection(readDisplayNameLive()) in-place (same pattern
 *     as buildCliToolsSection / buildAgentMemorySection). Covers interactive
 *     chat AND cron/autopilot dispatch (the spawned sdk-runner runs the same
 *     handler path).
 *   Pi — engine/pi-system-prompt.mjs takes a pre-rendered
 *     `userIdentitySection` param, threaded from engine/pi-session-host.mjs
 *     (interactive), cron/context.mjs::buildCronSystemPrompt (cron), and
 *     autopilot/dispatcher.mjs (autopilot).
 *
 * The read is LIVE (fresh single-key SELECT per query, short-lived
 * connection per the para-direct.mjs pattern) so a Settings change takes
 * effect on the next message with no sidecar restart.
 *
 * D9-safe by construction: neither injection point is on a subagent-dispatch
 * path (buildOrionSystemPrompt is top-level-only).
 */

import { createRequire } from "node:module";

const _require = createRequire(import.meta.url);

/** Hard cap — a display name is a short human name, not prose. */
export const DISPLAY_NAME_MAX_CHARS = 80;

/**
 * Sanitize a raw display_name preference value for prompt injection:
 * strip control characters, collapse all whitespace (including newlines —
 * a newline would break out of the section body) to single spaces, trim,
 * and cap at {@link DISPLAY_NAME_MAX_CHARS}.
 *
 * Control characters are filtered by code point (< 0x20, plus DEL 0x7F)
 * rather than a regex range so the source stays free of raw control bytes.
 *
 * @param {unknown} value
 * @returns {string | null} Cleaned name, or null when unusable
 */
export function sanitizeDisplayName(value) {
  if (typeof value !== "string") return null;
  const cleaned = Array.from(value)
    .map((ch) => {
      const cp = ch.codePointAt(0);
      return cp < 0x20 || cp === 0x7f ? " " : ch;
    })
    .join("")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return null;
  if (cleaned.length > DISPLAY_NAME_MAX_CHARS) {
    return cleaned.slice(0, DISPLAY_NAME_MAX_CHARS).trim();
  }
  return cleaned;
}

/**
 * Resolve the user's display name from user_preferences. Pure given a db
 * handle (mirrors resolveUserTimezone in lib/preferences.mjs) so tests can
 * pass a fake `{ prepare }` object.
 *
 * @param {object|null|undefined} db - DatabaseSync instance (or null in tests)
 * @param {object} [opts]
 * @param {(msg: string) => void} [opts.log]
 * @returns {string | null} Sanitized display name, or null
 */
export function resolveDisplayName(db, opts = {}) {
  const log =
    opts.log ||
    ((msg) => {
      try {
        process.stderr.write(`[user-identity] ${msg}\n`);
      } catch {
        /* ignore */
      }
    });

  if (!db || typeof db.prepare !== "function") {
    return null;
  }

  let row = null;
  try {
    row = db
      .prepare("SELECT value FROM user_preferences WHERE key = ?")
      .get("display_name");
  } catch (err) {
    log(`resolveDisplayName: DB read failed: ${String(err)}; using null`);
    return null;
  }

  return sanitizeDisplayName(row?.value);
}

/**
 * Live per-query read of the display_name preference. Opens a short-lived
 * read-only connection on ORION_DB_PATH (para-direct.mjs pattern: query_only
 * hard-blocks accidental writes; busy_timeout rides out short writer locks on
 * the shared profile DB). Never throws — any failure resolves to null so the
 * section is simply omitted.
 *
 * @param {object} [opts]
 * @param {string} [opts.dbPath] - Override for tests; defaults to ORION_DB_PATH
 * @param {(msg: string) => void} [opts.log]
 * @returns {string | null}
 */
export function readDisplayNameLive(opts = {}) {
  const dbPath = opts.dbPath ?? process.env.ORION_DB_PATH;
  if (!dbPath) return null;

  let db = null;
  try {
    const { DatabaseSync } = _require("node:sqlite");
    db = new DatabaseSync(dbPath);
    db.exec("PRAGMA busy_timeout = 2000; PRAGMA query_only = ON;");
    return resolveDisplayName(db, opts);
  } catch (err) {
    try {
      process.stderr.write(
        `[user-identity] readDisplayNameLive failed: ${String(err)}; omitting section\n`,
      );
    } catch {
      /* ignore */
    }
    return null;
  } finally {
    try {
      db?.close();
    } catch {
      /* already closed */
    }
  }
}

/**
 * Build the "## User" system-prompt section. Returns '' when no usable name
 * so callers can gate on truthiness (same contract as buildCliToolsSection /
 * buildAgentMemorySection).
 *
 * @param {string | null | undefined} displayName
 * @returns {string}
 */
export function buildUserIdentitySection(displayName) {
  const name = sanitizeDisplayName(displayName);
  if (!name) return "";
  return (
    `## User\n\n` +
    `The user's name is ${name}. Address them as ${name} naturally in conversation.`
  );
}
