/**
 * CLI Integration Test Helpers
 *
 * Shared utilities for testing the `orion` CLI via subprocess execution.
 * Each test suite creates an isolated SQLite database with seeded data,
 * writes a config JSON file pointing to it, and runs the CLI binary
 * as a subprocess with ORION_CLI_CONFIG set.
 *
 * This avoids the ESM mocking limitation (vi.mock doesn't reliably
 * intercept .mjs imports) by testing the full integration path.
 */

import { execFileSync } from 'child_process';
import { writeFileSync, mkdirSync, existsSync, unlinkSync, rmSync } from 'fs';
import { execSync } from 'child_process';
import { join } from 'path';
import { tmpdir } from 'os';

/**
 * Path to the CLI entry point (relative to the project root).
 * __dirname is tests/unit/sidecar/cli/ — we navigate up to the project root.
 */
const PROJECT_ROOT = join(__dirname, '..', '..', '..', '..');
const CLI_PATH = join(PROJECT_ROOT, 'src-tauri', 'sidecar', 'cli', 'orion-cli.mjs');

/**
 * Create an isolated test directory with a unique name.
 */
export function createTestDir(suffix: string): string {
  const dir = join(tmpdir(), `orion-cli-test-${suffix}-${process.pid}-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Create a SQLite database with the required schema and seed data.
 * Uses the sqlite3 CLI which is available on macOS.
 */
export function createTestDb(dbPath: string, extraSql?: string): void {
  const schema = `
    CREATE TABLE IF NOT EXISTS session_index (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      type TEXT NOT NULL,
      display_name TEXT NOT NULL,
      last_active TEXT NOT NULL,
      is_active INTEGER DEFAULT 1,
      tasks_completed INTEGER DEFAULT 0,
      captures_made INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      title TEXT,
      sdk_session_id TEXT,
      sdk_conversation_id TEXT,
      type TEXT,
      project_id TEXT,
      started_at TEXT,
      last_active TEXT,
      message_count INTEGER DEFAULT 0,
      summary TEXT,
      input_tokens INTEGER DEFAULT 0,
      output_tokens INTEGER DEFAULT 0,
      estimated_cost TEXT DEFAULT '0.00'
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT,
      tool_calls TEXT,
      tool_results TEXT,
      created_at TEXT NOT NULL,
      sdk_message_id TEXT,
      input_tokens INTEGER DEFAULT 0,
      output_tokens INTEGER DEFAULT 0,
      cache_read_tokens INTEGER DEFAULT 0,
      cache_write_tokens INTEGER DEFAULT 0,
      cost REAL DEFAULT 0.0,
      is_error INTEGER DEFAULT 0,
      parent_tool_use_id TEXT,
      stop_reason TEXT
    );

    CREATE TABLE IF NOT EXISTS para_projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      path TEXT,
      description TEXT,
      metadata TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      kind TEXT,
      priority TEXT,
      deadline TEXT,
      area_id TEXT,
      owner TEXT,
      goal TEXT,
      start_date TEXT,
      estimated_completion TEXT,
      progress INTEGER,
      tags TEXT,
      heartbeat_cadence TEXT,
      responsibility TEXT,
      goals TEXT
    );

    CREATE TABLE IF NOT EXISTS para_areas (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      path TEXT,
      description TEXT,
      metadata TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      review_cadence TEXT,
      heartbeat_cadence TEXT,
      tags TEXT,
      responsibility TEXT,
      goals TEXT,
      priority TEXT,
      deadline TEXT
    );

    CREATE TABLE IF NOT EXISTS para_resources (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      path TEXT,
      description TEXT,
      metadata TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      category TEXT,
      tags TEXT,
      type TEXT,
      source_url TEXT,
      priority TEXT,
      deadline TEXT
    );

    CREATE TABLE IF NOT EXISTS para_tasks (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'registered',
      priority INTEGER DEFAULT 3,
      due_date TEXT,
      do_date TEXT,
      assignee TEXT,
      blocked_by TEXT,
      project_id TEXT,
      area_id TEXT,
      parent_id TEXT,
      url TEXT,
      notes TEXT,
      tags TEXT DEFAULT '[]',
      is_archived INTEGER DEFAULT 0,
      source_path TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT,
      seq INTEGER DEFAULT 1,
      created_by TEXT,
      completed_by TEXT,
      estimate_minutes INTEGER,
      recurrence TEXT,
      sort_order INTEGER,
      activity TEXT DEFAULT '[]',
      session_id TEXT
    );

    CREATE TABLE IF NOT EXISTS para_inbox_items (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      source TEXT,
      priority_score INTEGER DEFAULT 50,
      processed INTEGER DEFAULT 0,
      path TEXT,
      metadata TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      project_id TEXT,
      area_id TEXT
    );

    CREATE TABLE IF NOT EXISTS cron_jobs (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      schedule_kind TEXT NOT NULL,
      schedule_config TEXT NOT NULL,
      payload TEXT NOT NULL,
      project_id TEXT,
      area_id TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      delete_after_run INTEGER NOT NULL DEFAULT 0,
      next_run_at TEXT,
      last_run_at TEXT,
      last_status TEXT,
      last_error TEXT,
      last_duration_ms INTEGER,
      consecutive_errors INTEGER DEFAULT 0,
      running_at_ms INTEGER,
      permission_mode TEXT NOT NULL DEFAULT 'restricted',
      approved_tools TEXT NOT NULL DEFAULT '[]',
      max_budget_usd TEXT,
      max_consecutive_errors INTEGER DEFAULT 10,
      timeout_seconds INTEGER DEFAULT 600,
      created_by TEXT NOT NULL DEFAULT 'user',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      execution_mode TEXT NOT NULL DEFAULT 'agent',
      recipe_slug TEXT,
      recipe_inputs TEXT DEFAULT '{}',
      trigger_slug TEXT,
      trigger_id TEXT,
      trigger_config TEXT DEFAULT '{}',
      trigger_status TEXT,
      trigger_cooldown_ms INTEGER DEFAULT 60000,
      services TEXT DEFAULT '[]'
    );
  `;

  const fullSql = schema + (extraSql ? '\n' + extraSql : '');
  // Use sqlite3 CLI to create DB — avoids node:sqlite import in test setup
  execSync(`sqlite3 "${dbPath}" <<'ORION_SQL_EOF'
${fullSql}
ORION_SQL_EOF`, { encoding: 'utf-8' });
}

/**
 * Write the CLI config file that ORION_CLI_CONFIG points to.
 */
export function writeConfig(dir: string, dbPath: string): string {
  const configPath = join(dir, 'cli-config.json');
  const config = {
    dbPath,
    vaultRoot: join(dir, 'vault'),
    firebaseUid: 'test-uid-123',
    appDataDir: join(dir, 'app-data'),
    toolsDir: join(dir, 'tools'),
    sidecarDir: join(PROJECT_ROOT, 'src-tauri', 'sidecar'),
  };
  writeFileSync(configPath, JSON.stringify(config));
  return configPath;
}

/**
 * Run the Orion CLI as a subprocess and return parsed output.
 *
 * @param args - CLI arguments (e.g., ['session', 'list', '--json'])
 * @param configPath - Path to the CLI config JSON file
 * @returns Object with stdout (string), parsed JSON (if --json), and exit code
 */
export function runCli(
  args: string[],
  configPath: string,
): { stdout: string; stderr: string; code: number; json: unknown | null } {
  try {
    const stdout = execFileSync('node', [CLI_PATH, ...args], {
      env: {
        ...process.env,
        ORION_CLI_CONFIG: configPath,
        // Suppress the node:sqlite experimental warning from polluting output
        NODE_NO_WARNINGS: '1',
      },
      encoding: 'utf-8',
      timeout: 15000,
    });

    // Try to parse JSON from stdout (for --json mode)
    let json: unknown | null = null;
    const trimmed = stdout.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        json = JSON.parse(trimmed);
      } catch {
        // Not valid JSON
      }
    }

    return { stdout, stderr: '', code: 0, json };
  } catch (err: unknown) {
    const e = err as {
      stdout?: string;
      stderr?: string;
      status?: number;
    };
    const stdout = e.stdout || '';
    const stderr = e.stderr || '';

    let json: unknown | null = null;
    const trimmed = stdout.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        json = JSON.parse(trimmed);
      } catch {
        // Not valid JSON
      }
    }

    return { stdout, stderr, code: e.status ?? 1, json };
  }
}

/**
 * Run the CLI expecting JSON output. Convenience wrapper.
 */
export function runCliJson(
  args: string[],
  configPath: string,
): { data: unknown; code: number; raw: string } {
  const result = runCli([...args, '--json'], configPath);
  return { data: result.json, code: result.code, raw: result.stdout };
}

/**
 * Execute raw SQL against the test database.
 */
export function execSql(dbPath: string, sql: string): string {
  return execSync(`sqlite3 "${dbPath}" "${sql}"`, { encoding: 'utf-8' }).trim();
}

/**
 * Clean up a test directory (call in afterAll).
 */
export function cleanupTestDir(dir: string): void {
  if (existsSync(dir)) {
    rmSync(dir, { recursive: true, force: true });
  }
}
