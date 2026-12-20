/**
 * CLI Command: orion agent
 *
 * Cache-warms the derived `agents` SQLite index for vault agent folders, and
 * lists non-archived agents. Mirrors the create-automation precedent (the
 * create-agent Studio skill writes a folder-per-agent bundle to
 * <vault>/agents/<slug>/, then calls `orion agent sync <slug>` to make the
 * agent loader-visible WITHOUT waiting on the Node reconcile broadcast).
 *
 * CRITICAL — ZERO DRIFT: `sync` does NOT hand-derive the DB row. It reuses the
 * loader's own derivation (readAgentWorkspace → workspaceToDbRow, which calls
 * resolveVisibility internally) and runs the SAME upsert SQL the boot/auth
 * reconcile uses (initLoader.mjs). It is literally the reconcile-for-one-agent,
 * so the row it writes is identical to what the next full reconcile derives —
 * never orphan-DELETEd, never column-drifted vs the Rust
 * `sync_agent_db_row_from_config` reference (commands/agents.rs).
 *
 * The `agents` table lives in the main Orion DB (ORION_DB_PATH / config.dbPath).
 */

import { join } from 'path';
import { getConfig } from '../config.mjs';
import { openDb } from '../db.mjs';
import { output, outputTable } from '../output.mjs';
import { exitWithError, exitWithUsage } from '../errors.mjs';
import { readAgentWorkspace } from '../../agents/loader.mjs';
import { workspaceToDbRow } from '../../agents/initLoader.mjs';

const LIST_COLUMNS = ['id', 'name', 'slug', 'visibility', 'description'];

/**
 * The reconcile upsert — read VERBATIM from initLoader.mjs (the boot/auth-change
 * reconcile). Keeping the SQL identical guarantees `sync` writes the exact same
 * row shape + columns the full reconcile writes, preserving runtime-only columns
 * (is_archived, custom_env, custom_args, mcp_config, max_concurrent_runs) on
 * conflict.
 */
const RECONCILE_UPSERT_SQL = `INSERT INTO agents (
    id, name, slug, description, avatar_emoji, source_path,
    provider, model, visibility, max_concurrent_runs, is_archived, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, datetime('now'))
  ON CONFLICT(id) DO UPDATE SET
    name = excluded.name,
    description = excluded.description,
    avatar_emoji = excluded.avatar_emoji,
    source_path = excluded.source_path,
    provider = excluded.provider,
    model = excluded.model,
    visibility = excluded.visibility,
    updated_at = datetime('now')`;

/**
 * Entry point for `orion agent <command>`.
 *
 * @param {string|null} command - Subcommand: sync, list
 * @param {string[]} positional - Positional args (e.g., slug for sync)
 * @param {Record<string, string|boolean>} flags - Parsed flags
 * @param {boolean} jsonMode - Output JSON if true
 */
export async function run(command, positional, flags, jsonMode) {
  switch (command) {
    case 'sync':
      return handleSync(positional, jsonMode);
    case 'list':
      return handleList(jsonMode);
    default:
      exitWithUsage(
        'agent',
        'orion agent <sync <slug>|list> [--json]',
        jsonMode,
      );
  }
}

// =============================================================================
// SYNC — cache-warm the derived `agents` index for one vault agent folder.
// =============================================================================

function handleSync(positional, jsonMode) {
  const slug = positional[0];
  if (!slug) {
    exitWithUsage('agent sync', 'orion agent sync <slug> [--json]', jsonMode);
  }

  const { vaultRoot } = getConfig();
  if (!vaultRoot) {
    exitWithError('vaultRoot not set in CLI config — cannot resolve agent folder', jsonMode);
  }

  const dir = join(vaultRoot, 'agents', slug);

  // Validation gate: readAgentWorkspace returns null when the folder is missing,
  // AGENTS.md is absent, or config.yaml is missing/malformed/lacks a non-empty
  // name+description (see loader.mjs::parseConfigYaml). Fail loudly.
  const ws = readAgentWorkspace(dir);
  if (!ws || !ws.config) {
    exitWithError(
      `Invalid or missing agent folder at ${dir} — require config.yaml (with non-empty name + description) and AGENTS.md`,
      jsonMode,
    );
  }

  // Tag the layer so resolveVisibility (inside workspaceToDbRow) applies the
  // vault default ('both' when visibility is unset/invalid). This is a vault
  // agent — never a built-in.
  ws.sourceLayer = 'vault';
  const row = workspaceToDbRow(ws);

  const db = openDb(false);
  try {
    db.prepare(RECONCILE_UPSERT_SQL).run(
      row.id,
      row.name,
      row.slug,
      row.description,
      row.avatarEmoji,
      row.sourcePath,
      row.provider,
      row.model,
      row.visibility,
    );

    if (jsonMode) {
      output(
        {
          success: true,
          id: row.id,
          slug: row.slug,
          name: row.name,
          visibility: row.visibility,
        },
        true,
      );
    } else {
      output(`Synced agent: ${row.id} (${row.name}, visibility=${row.visibility})`);
    }
  } finally {
    db.close();
  }
}

// =============================================================================
// LIST — non-archived agents from the DB index.
// =============================================================================

function handleList(jsonMode) {
  const db = openDb(true);
  try {
    const rows = db
      .prepare(
        'SELECT id, name, slug, description, visibility, is_archived FROM agents WHERE is_archived = 0 ORDER BY name',
      )
      .all();
    outputTable(rows, LIST_COLUMNS, jsonMode);
  } finally {
    db.close();
  }
}
