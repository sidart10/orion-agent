/**
 * Shared schedule helpers for cron subsystem.
 *
 * Extracted from cron-service.mjs (H-3 tech debt fix) to eliminate duplication
 * of computeNextRunAt logic. Consumed by cron-service.mjs and the `orion cron`
 * CLI (cli/commands/cron.mjs).
 */

import { Cron } from "croner";

export const MIN_INTERVAL_MS = 300_000; // 5 minutes

// =============================================================================
// Cron payload validation (IMPL-004)
// =============================================================================

/**
 * Maximum length (in characters) for `payload.message`.
 *
 * 50,000 chars ≈ 12K tokens — leaves room for the orion system prompt, the
 * cron system-prompt append, entity CLAUDE.md context, and the user's
 * `payload.systemPromptAppend` without blowing the context window.
 *
 * Enforced synchronously in `validateCronPayload` so the scheduler UI / MCP
 * tool caller gets a clear rejection before cron dispatch.
 */
export const MAX_MESSAGE_LEN = 50000;

/**
 * Maximum length (in characters) for `payload.systemPromptAppend`.
 *
 * 20,000 chars ≈ 5K tokens — sane upper bound for user-provided instruction
 * injection. Larger context should be referenced via CLAUDE.md instead of
 * inlined into every cron tick.
 */
export const MAX_SYSTEM_PROMPT_APPEND_LEN = 20000;

/**
 * Allowed values for `payload.effort` — the thinking-budget hint the Pi cron
 * dispatch passes as `effort` (cron/executor.mjs `executePiIsolated`).
 *
 * Cron defaults to `'low'` for cost-efficient background work. Interactive
 * sessions default to `'high'` and are NOT changed by this constant.
 */
export const VALID_EFFORTS = ["low", "medium", "high", "max"];

/**
 * Allowed values for `payload.sessionMode` — controls how cron job runs share
 * (or don't share) conversation state across executions.
 *
 *   - `'isolated'` (default): a fresh ephemeral session each run. The
 *     `conversationId` is stable per-job (`cron_${jobId}`) but Pi runs with
 *     `isContinue: false`.
 *   - `'persistent'`: same `conversationId` AND `isContinue: true` so Pi
 *     resumes the prior turn.
 *   - `'project'`: resolves to vault Projects/{slug} cwd + loads entity
 *     CLAUDE.md into the system prompt; falls back to isolated with a warn
 *     log if resolution fails (see executor.mjs `resolveProjectCwd` + the
 *     sessionMode='project' branch in
 *     executePiIsolated). Resolution input is `job.project_id` which may be
 *     either the directory slug name or the `id:` field in the project's
 *     `index.md` manifest (legacy `_meta.yaml`).
 */
export const VALID_SESSION_MODES = ["isolated", "persistent", "project"];

/**
 * Validate the cron payload's `effort` and `sessionMode` fields.
 *
 * Throws a descriptive Error when an unknown value is supplied. Missing
 * (undefined / null) values are accepted — the executor applies defaults
 * (`effort = 'low'`, `sessionMode = 'isolated'`).
 *
 * @param {object} payload - Parsed cron job payload
 * @throws {Error} when an unknown effort or sessionMode is supplied
 */
export function validateCronPayload(payload) {
  if (!payload || typeof payload !== "object") return;

  if (payload.effort != null && !VALID_EFFORTS.includes(payload.effort)) {
    throw new Error(
      `Invalid effort "${payload.effort}". Must be one of: ${VALID_EFFORTS.join(", ")}.`,
    );
  }

  if (
    payload.sessionMode != null &&
    !VALID_SESSION_MODES.includes(payload.sessionMode)
  ) {
    throw new Error(
      `Invalid sessionMode "${payload.sessionMode}". Must be one of: ${VALID_SESSION_MODES.join(", ")}.`,
    );
  }

  if (
    typeof payload.message === "string" &&
    payload.message.length > MAX_MESSAGE_LEN
  ) {
    throw new Error(
      `payload.message exceeds ${MAX_MESSAGE_LEN} chars (got ${payload.message.length}). Reduce the size or split into multiple jobs.`,
    );
  }

  if (
    typeof payload.systemPromptAppend === "string" &&
    payload.systemPromptAppend.length > MAX_SYSTEM_PROMPT_APPEND_LEN
  ) {
    throw new Error(
      `payload.systemPromptAppend exceeds ${MAX_SYSTEM_PROMPT_APPEND_LEN} chars (got ${payload.systemPromptAppend.length}). Use shorter context or reference files via CLAUDE.md.`,
    );
  }
}

/**
 * Compute the next run time for a job based on its schedule.
 *
 * @param {string} scheduleKind - 'at' | 'every' | 'cron'
 * @param {string|object} scheduleConfig - JSON string or parsed config object
 * @param {string|null} lastRunAt - ISO timestamp of last run (optional)
 * @param {string|null} [defaultTz] - IANA timezone for cron expressions that
 *   don't carry their own `config.tz` (the user's Settings → Account timezone
 *   preference, resolved per-call via `resolveUserTimezone`). Per-job
 *   `config.tz` always wins; when both are absent the fallback stays UTC —
 *   the pre-preference behavior.
 * @returns {string|null} ISO timestamp of next run, or null
 */
export function computeNextRunAt(scheduleKind, scheduleConfig, lastRunAt, defaultTz) {
  if (!scheduleKind || !scheduleConfig) return null;

  let config;
  try {
    config =
      typeof scheduleConfig === "string"
        ? JSON.parse(scheduleConfig)
        : scheduleConfig;
  } catch {
    return null;
  }

  switch (scheduleKind) {
    case "at": {
      if (!config.at) return null;
      const target = new Date(config.at).getTime();
      return target > Date.now() ? config.at : null;
    }
    case "every": {
      if (config.everyMs == null) return null;
      const interval = Math.max(config.everyMs, MIN_INTERVAL_MS);
      const now = Date.now();

      if (config.anchorMs != null) {
        const elapsed = now - config.anchorMs;
        const periods = Math.ceil(elapsed / interval);
        let next = config.anchorMs + periods * interval;
        if (next <= now) next += interval;
        return new Date(next).toISOString();
      }

      if (lastRunAt) {
        const lastRun = new Date(lastRunAt).getTime();
        return new Date(lastRun + interval).toISOString();
      }

      return new Date(now + interval).toISOString();
    }
    case "cron": {
      if (!config.expr) return null;
      try {
        const opts = { timezone: config.tz || defaultTz || "UTC" };
        const cron = new Cron(config.expr, opts);
        const next = cron.nextRun(new Date());
        return next ? next.toISOString() : null;
      } catch {
        return null;
      }
    }
    default:
      return null;
  }
}
