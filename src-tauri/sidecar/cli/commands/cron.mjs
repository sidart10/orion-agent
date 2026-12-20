/**
 * CLI Command: orion cron
 *
 * Manages cron jobs — list, create, update, delete scheduled background jobs.
 * The direct CLI surface for schedule management (the legacy MCP schedule
 * tool was removed — this CLI is the only agent-facing surface).
 *
 * The cron_jobs table lives in the main Orion DB (same as ORION_DB_PATH).
 */

import { randomUUID } from 'crypto';
import { openDb } from '../db.mjs';
import { output, outputTable } from '../output.mjs';
import { exitWithError, exitWithUsage } from '../errors.mjs';
import {
  computeNextRunAt,
  VALID_EFFORTS,
  VALID_SESSION_MODES,
} from '../../cron/schedule-helpers.mjs';
import { resolveUserTimezone } from '../../lib/preferences.mjs';

const MAX_AGENT_JOBS = 20;

/**
 * Validate a --model flag at create/update time. At dispatch, routeModel
 * (engine/model-router.mjs → resolvePiModelRoute) throws PiModelRouteError
 * for a provider-less Pi name like "gemini-2.5-flash", so the job fails when
 * it runs. Reject those here, where the author can still fix them.
 *
 * @param {string|undefined} model
 * @returns {string|null} error message, or null when acceptable
 */
function validateModelFlag(model) {
  if (!model || typeof model !== 'string') return null;
  if (model.startsWith('claude-')) return null; // orion-anthropic route (Pi)
  if (model.includes('/')) return null; // provider/model — Pi route
  return (
    `Invalid --model "${model}": Pi models need a provider prefix ` +
    `(e.g. "google/${model}"); Claude models start with "claude-". ` +
    `Without a provider this would silently route to the Claude SDK and fail at run time.`
  );
}

/**
 * Validate --effort / --session-mode flags at create/update time against the
 * SAME enum sets the executor's validateCronPayload enforces at dispatch
 * (cron/schedule-helpers.mjs), so a bad value fails here, not at run time.
 *
 * @param {Record<string, string|boolean>} flags
 * @returns {string|null} error message, or null when acceptable
 */
function validateEffortAndSessionMode(flags) {
  if (flags.effort !== undefined && !VALID_EFFORTS.includes(flags.effort)) {
    return `Invalid --effort "${flags.effort}". Must be one of: ${VALID_EFFORTS.join('|')}.`;
  }
  if (flags['session-mode'] !== undefined && !VALID_SESSION_MODES.includes(flags['session-mode'])) {
    return `Invalid --session-mode "${flags['session-mode']}". Must be one of: ${VALID_SESSION_MODES.join('|')}.`;
  }
  return null;
}

const VALID_COLUMNS = new Set([
  'id', 'name', 'description', 'schedule_kind', 'schedule_config',
  'payload', 'project_id', 'area_id', 'enabled', 'created_by',
  'created_at', 'updated_at', 'next_run_at',
  'trigger_slug', 'trigger_config', 'trigger_id', 'trigger_cooldown_ms',
  'permission_mode', 'approved_tools', 'max_budget_usd',
  'max_consecutive_errors', 'timeout_seconds', 'delete_after_run',
  'execution_mode', 'recipe_slug', 'recipe_inputs', 'services',
]);

const TABLE_COLUMNS = ['id', 'name', 'schedule_kind', 'enabled', 'next_run_at', 'last_status'];

/**
 * Entry point for `orion cron <command>`.
 *
 * @param {string|null} command - Subcommand: list, create, update, delete
 * @param {string[]} positional - Positional args (e.g., job-id)
 * @param {Record<string, string|boolean>} flags - Parsed flags
 * @param {boolean} jsonMode - Output JSON if true
 */
export async function run(command, positional, flags, jsonMode) {
  switch (command) {
    case 'list':
      return handleList(jsonMode);
    case 'create':
      return handleCreate(flags, jsonMode);
    case 'update':
      return handleUpdate(positional, flags, jsonMode);
    case 'delete':
      return handleDelete(positional, jsonMode);
    default:
      exitWithUsage(
        'cron',
        'orion cron <list|create|update|delete> [args...] [--json]',
        jsonMode,
      );
  }
}

// =============================================================================
// LIST
// =============================================================================

function handleList(jsonMode) {
  const db = openDb(true);
  try {
    const rows = db.prepare('SELECT * FROM cron_jobs WHERE enabled = 1').all();
    outputTable(rows, TABLE_COLUMNS, jsonMode);
  } finally {
    db.close();
  }
}

// =============================================================================
// CREATE
// =============================================================================

function handleCreate(flags, jsonMode) {
  const name = flags.name;
  const scheduleKind = flags.kind;
  const message = flags.message;

  if (!name) {
    exitWithError('--name is required for cron create', jsonMode);
  }
  if (!scheduleKind) {
    exitWithError('--kind is required for cron create (every|at|cron)', jsonMode);
  }
  if (scheduleKind === 'trigger') {
    exitWithError(
      "Schedule kind 'trigger' is not supported: event-driven automations have no firing path. Use every|at|cron.",
      jsonMode,
    );
  }

  let scheduleConfig;
  try {
    scheduleConfig = flags.config ? JSON.parse(flags.config) : {};
  } catch {
    exitWithError('--config must be valid JSON', jsonMode);
  }

  const modelError = validateModelFlag(flags.model);
  if (modelError) {
    exitWithError(modelError, jsonMode);
  }

  const enumError = validateEffortAndSessionMode(flags);
  if (enumError) {
    exitWithError(enumError, jsonMode);
  }

  const db = openDb(false);
  try {
    // Rate limit: max 20 agent-created jobs
    const agentCount = db.prepare(
      "SELECT COUNT(*) as count FROM cron_jobs WHERE created_by = 'agent'"
    ).get()?.count ?? 0;
    if (agentCount >= MAX_AGENT_JOBS) {
      db.close();
      exitWithError('Rate limit: max 20 agent-created jobs reached', jsonMode);
    }

    // Validate schedule
    const nextRunAt = computeNextRunAt(scheduleKind, scheduleConfig, null, resolveUserTimezone(db));

    if (!nextRunAt && scheduleKind !== 'at') {
      db.close();
      exitWithError('Could not compute next run time from schedule config', jsonMode);
    }

    // Build payload
    const payload = { message: message || undefined };
    if (flags.model) payload.model = flags.model;
    if (flags.workflow) payload.workflow = flags.workflow;
    if (flags.effort !== undefined) payload.effort = flags.effort;
    if (flags['session-mode'] !== undefined) payload.sessionMode = flags['session-mode'];

    const id = `cjob_${randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();

    // Build the job row
    const jobRow = {
      id,
      name,
      description: flags.description || null,
      schedule_kind: scheduleKind,
      schedule_config: JSON.stringify(scheduleConfig),
      payload: JSON.stringify(payload),
      project_id: flags['project-id'] || null,
      area_id: flags['area-id'] || null,
      enabled: 1,
      created_by: 'agent',
      created_at: now,
      updated_at: now,
      next_run_at: nextRunAt,
      execution_mode: 'agent',
      recipe_slug: null,
      recipe_inputs: '{}',
      approved_tools: flags['approved-tools']
        ? (typeof flags['approved-tools'] === 'string' ? flags['approved-tools'] : JSON.stringify(flags['approved-tools']))
        : '[]',
      services: flags.services
        ? (typeof flags.services === 'string' ? flags.services : JSON.stringify(flags.services))
        : '[]',
    };

    // Filter to valid columns and insert
    const entries = Object.entries(jobRow).filter(([k]) => VALID_COLUMNS.has(k));
    const cols = entries.map(([k]) => k).join(', ');
    const placeholders = entries.map(() => '?').join(', ');
    const values = entries.map(([, v]) => v ?? null);
    db.prepare(`INSERT INTO cron_jobs (${cols}) VALUES (${placeholders})`).run(...values);

    if (jsonMode) {
      output({ success: true, id, name, nextRunAt }, true);
    } else {
      output(`Created job: ${id}`);
    }
  } finally {
    db.close();
  }
}

// =============================================================================
// UPDATE
// =============================================================================

function handleUpdate(positional, flags, jsonMode) {
  const jobId = positional[0];
  if (!jobId) {
    exitWithUsage('cron update', 'orion cron update <job-id> [--name "..."] [--enabled true|false]', jsonMode);
  }

  const db = openDb(false);
  try {
    // Verify job exists
    const existing = db.prepare('SELECT * FROM cron_jobs WHERE id = ?').get(jobId);
    if (!existing) {
      db.close();
      exitWithError(`Job not found: ${jobId}`, jsonMode);
    }

    // Build patch
    const patch = {};
    const now = new Date().toISOString();

    if (flags.name !== undefined) patch.name = flags.name;
    if (flags.description !== undefined) patch.description = flags.description;

    // Schedule fields
    if (flags.kind === 'trigger') {
      db.close();
      exitWithError(
        "Schedule kind 'trigger' is not supported: event-driven automations have no firing path. Use every|at|cron.",
        jsonMode,
      );
    }
    if (flags.kind !== undefined) patch.schedule_kind = flags.kind;
    if (flags.config !== undefined) {
      try {
        patch.schedule_config = typeof flags.config === 'string' ? flags.config : JSON.stringify(flags.config);
        // Validate it's valid JSON
        JSON.parse(patch.schedule_config);
      } catch {
        db.close();
        exitWithError('--config must be valid JSON', jsonMode);
      }
    }

    // Enabled flag (convert string to int)
    if (flags.enabled !== undefined) {
      patch.enabled = (flags.enabled === 'true' || flags.enabled === true) ? 1 : 0;
    }

    // Project/Area
    if (flags['project-id'] !== undefined) patch.project_id = flags['project-id'];
    if (flags['area-id'] !== undefined) patch.area_id = flags['area-id'];

    // Payload merge: message, model, workflow, effort, sessionMode live
    // inside the payload JSON column
    if (flags.model !== undefined) {
      const modelError = validateModelFlag(flags.model);
      if (modelError) {
        db.close();
        exitWithError(modelError, jsonMode);
      }
    }
    const enumError = validateEffortAndSessionMode(flags);
    if (enumError) {
      db.close();
      exitWithError(enumError, jsonMode);
    }
    if (
      flags.message !== undefined || flags.model !== undefined || flags.workflow !== undefined ||
      flags.effort !== undefined || flags['session-mode'] !== undefined
    ) {
      let currentPayload = {};
      try { currentPayload = JSON.parse(existing.payload || '{}'); } catch { /* ignore */ }
      if (flags.message !== undefined) currentPayload.message = flags.message;
      if (flags.model !== undefined) currentPayload.model = flags.model;
      if (flags.workflow !== undefined) currentPayload.workflow = flags.workflow;
      if (flags.effort !== undefined) currentPayload.effort = flags.effort;
      if (flags['session-mode'] !== undefined) currentPayload.sessionMode = flags['session-mode'];
      patch.payload = JSON.stringify(currentPayload);
    }

    if (flags['approved-tools'] !== undefined) {
      patch.approved_tools = typeof flags['approved-tools'] === 'string'
        ? flags['approved-tools'] : JSON.stringify(flags['approved-tools']);
    }

    // Recompute next_run_at when schedule changes
    const scheduleKind = flags.kind || existing.schedule_kind;
    const scheduleConfigStr = flags.config !== undefined
      ? patch.schedule_config
      : existing.schedule_config;

    if (flags.kind !== undefined || flags.config !== undefined) {
      const nextRunAt = computeNextRunAt(
        scheduleKind,
        scheduleConfigStr,
        existing.last_run_at,
        resolveUserTimezone(db),
      );
      if (nextRunAt) patch.next_run_at = nextRunAt;
    }

    patch.updated_at = now;

    // Build and execute UPDATE
    const entries = Object.entries(patch);
    const setClauses = entries.map(([k]) => `${k} = ?`).join(', ');
    const values = entries.map(([, v]) => v ?? null);
    db.prepare(`UPDATE cron_jobs SET ${setClauses} WHERE id = ?`).run(...values, jobId);

    if (jsonMode) {
      output({ success: true, id: jobId }, true);
    } else {
      output(`Updated job: ${jobId}`);
    }
  } finally {
    db.close();
  }
}

// =============================================================================
// DELETE
// =============================================================================

function handleDelete(positional, jsonMode) {
  const jobId = positional[0];
  if (!jobId) {
    exitWithUsage('cron delete', 'orion cron delete <job-id>', jsonMode);
  }

  const db = openDb(false);
  try {
    // Verify job exists before deleting
    const existing = db.prepare('SELECT id FROM cron_jobs WHERE id = ?').get(jobId);
    if (!existing) {
      db.close();
      exitWithError(`Job not found: ${jobId}`, jsonMode);
    }

    db.prepare('DELETE FROM cron_jobs WHERE id = ?').run(jobId);

    if (jsonMode) {
      output({ success: true, id: jobId }, true);
    } else {
      output(`Deleted job: ${jobId}`);
    }
  } finally {
    db.close();
  }
}
