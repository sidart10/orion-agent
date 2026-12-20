/**
 * Migration Runner
 * All incremental migration SQL + apply functions.
 * Extracted from init.ts to reduce its size.
 */

import type { IDatabase } from '../types';
import { logger } from '@/lib/logger';

// =============================================================================
// Migration 0001: Add active_request_id column
// =============================================================================

const MIGRATION_0001_ADD_ACTIVE_REQUEST = `
ALTER TABLE conversations ADD COLUMN active_request_id TEXT;
`;

const MIGRATION_0001_CREATE_INDEX = `
CREATE INDEX IF NOT EXISTS idx_conversations_active_request ON conversations(active_request_id);
`;

const MIGRATION_0001_SCHEMA_TRACKING = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

const MIGRATION_0001_VERSION = `
INSERT OR IGNORE INTO schema_migrations (version) VALUES (1);
`;

// =============================================================================
// Migration 0002: Tool Permission Memory
// =============================================================================

const MIGRATION_0002_CREATE_TABLE = `
CREATE TABLE IF NOT EXISTS tool_permission_memory (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tool_name TEXT NOT NULL,
  input_pattern TEXT,
  decision TEXT NOT NULL CHECK (decision IN ('allow', 'deny')),
  scope TEXT NOT NULL CHECK (scope IN ('session', 'permanent')),
  session_id TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  UNIQUE(tool_name, scope, session_id)
);
`;

const MIGRATION_0002_CREATE_INDEX = `
CREATE INDEX IF NOT EXISTS idx_tool_memory_lookup
  ON tool_permission_memory(tool_name, session_id);
`;

const MIGRATION_0002_VERSION = `
INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (2, datetime('now'));
`;

// =============================================================================
// Migration 0003: Activity stream + token columns
// =============================================================================

const MIGRATION_0003_MESSAGES_ACTIVITY = `
ALTER TABLE messages ADD COLUMN activity_stream TEXT;
`;

const MIGRATION_0003_MESSAGES_INPUT = `
ALTER TABLE messages ADD COLUMN input_tokens INTEGER;
`;

const MIGRATION_0003_MESSAGES_OUTPUT = `
ALTER TABLE messages ADD COLUMN output_tokens INTEGER;
`;

const MIGRATION_0003_MESSAGES_CACHE_CREATE = `
ALTER TABLE messages ADD COLUMN cache_creation_tokens INTEGER;
`;

const MIGRATION_0003_MESSAGES_CACHE_READ = `
ALTER TABLE messages ADD COLUMN cache_read_tokens INTEGER;
`;

const MIGRATION_0003_CONV_INPUT = `
ALTER TABLE conversations ADD COLUMN total_input_tokens INTEGER DEFAULT 0;
`;

const MIGRATION_0003_CONV_OUTPUT = `
ALTER TABLE conversations ADD COLUMN total_output_tokens INTEGER DEFAULT 0;
`;

const MIGRATION_0003_CONV_COST = `
ALTER TABLE conversations ADD COLUMN total_cost_usd TEXT;
`;

const MIGRATION_0003_VERSION = `
INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (3, datetime('now'));
`;

// =============================================================================
// Migration 0008: Slash Command Registry
// =============================================================================

const MIGRATION_0008_CREATE_TABLE = `
CREATE TABLE IF NOT EXISTS slash_commands (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT,
  source TEXT NOT NULL CHECK (source IN ('builtin', 'sdk', 'skill', 'custom')),
  category TEXT NOT NULL DEFAULT 'custom',
  priority INTEGER NOT NULL DEFAULT 100,
  is_enabled INTEGER NOT NULL DEFAULT 1,
  skill_path TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

const MIGRATION_0008_INDEXES = `
CREATE UNIQUE INDEX IF NOT EXISTS unique_command_name ON slash_commands(name);
CREATE INDEX IF NOT EXISTS idx_commands_source ON slash_commands(source);
CREATE INDEX IF NOT EXISTS idx_commands_enabled ON slash_commands(is_enabled);
CREATE INDEX IF NOT EXISTS idx_commands_category_priority ON slash_commands(category, priority);
`;

const MIGRATION_0008_SEED = `
INSERT OR IGNORE INTO slash_commands (name, description, source, category, priority) VALUES
  ('/clear', 'Clear conversation history', 'builtin', 'conversation', 10),
  ('/compact', 'Summarize conversation and continue', 'builtin', 'conversation', 20);
`;

const MIGRATION_0008_VERSION = `
INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (8, datetime('now'));
`;

// =============================================================================
// Migration 0009: User Preferences
// =============================================================================

const MIGRATION_0009_CREATE_TABLE = `
CREATE TABLE IF NOT EXISTS user_preferences (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL UNIQUE,
  value TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

const MIGRATION_0009_INDEX = `
CREATE UNIQUE INDEX IF NOT EXISTS unique_preference_key ON user_preferences(key);
`;

const MIGRATION_0009_SEED = `
INSERT OR IGNORE INTO user_preferences (key, value) VALUES
  ('web_search_enabled', 'prompt'),
  ('tool_permission_mode', 'default');
`;

const MIGRATION_0009_VERSION = `
INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (9, datetime('now'));
`;

// =============================================================================
// Migration 0010: Folder Permissions
// =============================================================================

const MIGRATION_0010_CREATE_TABLE = `
CREATE TABLE IF NOT EXISTS folder_permissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  folder_path TEXT NOT NULL,
  permission TEXT NOT NULL CHECK (permission IN ('allow', 'deny')),
  scope TEXT NOT NULL CHECK (scope IN ('session', 'permanent')),
  session_id TEXT,
  tools TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

const MIGRATION_0010_INDEXES = `
CREATE UNIQUE INDEX IF NOT EXISTS unique_folder_permission
  ON folder_permissions(folder_path, scope, COALESCE(session_id, ''));
CREATE INDEX IF NOT EXISTS idx_folder_path ON folder_permissions(folder_path);
`;

const MIGRATION_0010_VERSION = `
INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (10, datetime('now'));
`;

// =============================================================================
// Migration 0012: Session Type Sync Triggers
// =============================================================================

const MIGRATION_0012_TRIGGER_CONV_TO_INDEX = `
CREATE TRIGGER IF NOT EXISTS sync_session_type_on_conv_update
AFTER UPDATE OF type ON conversations
WHEN NEW.type != OLD.type
BEGIN
  UPDATE session_index SET type = NEW.type WHERE conversation_id = NEW.id;
END;
`;

const MIGRATION_0012_TRIGGER_INDEX_TO_CONV = `
CREATE TRIGGER IF NOT EXISTS sync_session_type_on_index_update
AFTER UPDATE OF type ON session_index
WHEN NEW.type != OLD.type
BEGIN
  UPDATE conversations SET type = NEW.type WHERE id = NEW.conversation_id;
END;
`;

const MIGRATION_0012_VERSION = `
INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (12, datetime('now'));
`;

// =============================================================================
// Migration 0014: Completion Stats on Messages
// =============================================================================

const MIGRATION_0014_COST = `
ALTER TABLE messages ADD COLUMN cost_usd REAL;
`;

const MIGRATION_0014_DURATION = `
ALTER TABLE messages ADD COLUMN duration_ms INTEGER;
`;

const MIGRATION_0014_STOP_REASON = `
ALTER TABLE messages ADD COLUMN stop_reason TEXT;
`;

const MIGRATION_0014_VERSION = `
INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (14, datetime('now'));
`;

// =============================================================================
// Migration 0015: Cron Jobs & Runs Tables
// =============================================================================

const MIGRATION_0015_CRON_JOBS = `
CREATE TABLE IF NOT EXISTS cron_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  schedule_kind TEXT NOT NULL CHECK (schedule_kind IN ('at', 'every', 'cron')),
  schedule_config TEXT NOT NULL,
  payload TEXT NOT NULL,
  project_id TEXT,
  area_id TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  delete_after_run INTEGER NOT NULL DEFAULT 0,
  next_run_at TEXT,
  last_run_at TEXT,
  last_status TEXT CHECK (last_status IN ('ok', 'error', 'skipped', 'timeout')),
  last_error TEXT,
  last_duration_ms INTEGER,
  consecutive_errors INTEGER DEFAULT 0,
  running_at_ms INTEGER,
  permission_mode TEXT NOT NULL DEFAULT 'restricted' CHECK (permission_mode IN ('restricted', 'preapproved')),
  approved_tools TEXT NOT NULL DEFAULT '[]',
  max_budget_usd TEXT,
  max_consecutive_errors INTEGER DEFAULT 10,
  timeout_seconds INTEGER DEFAULT 600,
  created_by TEXT NOT NULL DEFAULT 'user' CHECK (created_by IN ('user', 'agent')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;

const MIGRATION_0015_CRON_JOBS_INDEXES = `
CREATE INDEX IF NOT EXISTS idx_cron_jobs_enabled ON cron_jobs (enabled);
CREATE INDEX IF NOT EXISTS idx_cron_jobs_next_run ON cron_jobs (next_run_at);
CREATE INDEX IF NOT EXISTS idx_cron_jobs_project ON cron_jobs (project_id);
CREATE INDEX IF NOT EXISTS idx_cron_jobs_area ON cron_jobs (area_id);
`;

const MIGRATION_0015_CRON_RUNS = `
CREATE TABLE IF NOT EXISTS cron_runs (
  id TEXT PRIMARY KEY NOT NULL,
  job_id TEXT NOT NULL,
  started_at TEXT NOT NULL,
  completed_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('ok', 'error', 'skipped', 'timeout', 'running')),
  error TEXT,
  duration_ms INTEGER,
  sdk_session_id TEXT,
  input_tokens INTEGER,
  output_tokens INTEGER,
  cost_usd TEXT,
  summary TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (job_id) REFERENCES cron_jobs (id) ON DELETE CASCADE
);
`;

const MIGRATION_0015_CRON_RUNS_INDEXES = `
CREATE INDEX IF NOT EXISTS idx_cron_runs_job ON cron_runs (job_id);
CREATE INDEX IF NOT EXISTS idx_cron_runs_status ON cron_runs (status);
CREATE INDEX IF NOT EXISTS idx_cron_runs_started ON cron_runs (started_at);
CREATE INDEX IF NOT EXISTS idx_cron_runs_job_created ON cron_runs (job_id, created_at DESC);
`;

const MIGRATION_0015_VERSION = `
INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (15, datetime('now'));
`;

// =============================================================================
// Migration 0016: Heartbeat Cadence
// =============================================================================

const MIGRATION_0016_ADD_HEARTBEAT_CADENCE_PROJECTS = `
ALTER TABLE para_projects ADD COLUMN heartbeat_cadence TEXT;
`;

const MIGRATION_0016_ADD_HEARTBEAT_CADENCE_AREAS = `
ALTER TABLE para_areas ADD COLUMN heartbeat_cadence TEXT;
`;

const MIGRATION_0016_VERSION = `
INSERT OR IGNORE INTO schema_migrations (version) VALUES (16);
`;

// =============================================================================
// Migration 0017: Content Blocks
// =============================================================================

const MIGRATION_0017_ADD_CONTENT_BLOCKS = `
ALTER TABLE messages ADD COLUMN content_blocks TEXT;
`;

const MIGRATION_0017_VERSION = `
INSERT OR IGNORE INTO schema_migrations (version) VALUES (17);
`;

// =============================================================================
// Migration 0018: Canvas State Table
// =============================================================================

const MIGRATION_0018_CREATE_TABLE = `
CREATE TABLE IF NOT EXISTS canvas_state (
  conversation_id TEXT PRIMARY KEY NOT NULL,
  open_tabs TEXT,
  active_tab_id TEXT,
  mode TEXT,
  active_file_path TEXT,
  widget_spec TEXT,
  widget_title TEXT,
  is_canvas_open INTEGER DEFAULT 0,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (conversation_id) REFERENCES conversations (id) ON DELETE CASCADE
);
`;

const MIGRATION_0018_VERSION = `
INSERT OR IGNORE INTO schema_migrations (version) VALUES (18);
`;

// =============================================================================
// Table rebuilds on a pooled connection
// =============================================================================
//
// In the app, `db` is tauri-plugin-sql, whose SQLite backend is an sqlx POOL (up to 10
// connections). Each execute() may run on a different connection, and a connection keeps the
// schema it last read until it next starts a transaction. SQLite reports some errors while
// *preparing* a statement, straight from that cached schema. So a rebuild split over several
// execute() calls (CREATE x_new → COPY → DROP x → RENAME x_new TO x) could hit a connection that
// still "saw" x and fail the RENAME with "there is already another table or index with this name",
// leaving x dropped and x_new orphaned: every later launch then failed to open the database.
// A separate execute('BEGIN') / execute('COMMIT') doesn't help either: they can land on other
// connections than the statements between them.
//
// So a rebuild runs as ONE execute(): sqlx prepares and runs each `;`-separated statement in turn
// on the same connection. The leading read of sqlite_master makes that connection notice a schema
// change made elsewhere and reload before anything else is prepared.
// Regression test: tests/unit/db/migrations/pooled-connection-migrations.spec.ts

/** Run statements in order on a single pooled connection (one execute() call). */
async function executeOnOneConnection(db: IDatabase, statements: string[]): Promise<void> {
  const body = statements
    .map((s) => s.trim().replace(/;\s*$/, ''))
    .filter((s) => s.length > 0)
    .join(';\n');
  await db.execute(`SELECT count(*) FROM sqlite_master;\n${body};`);
}

// =============================================================================
// Migration 0019: Trigger Columns on cron_jobs
// =============================================================================

const MIGRATION_0019_ADD_TRIGGER_SLUG = `
ALTER TABLE cron_jobs ADD COLUMN trigger_slug TEXT;
`;

// Recreate cron_jobs with updated CHECK constraint to allow 'trigger' schedule_kind.
// SQLite does not support ALTER TABLE ... ALTER CONSTRAINT, so we must recreate.
const MIGRATION_0019_RECREATE_CRON_JOBS = `
CREATE TABLE IF NOT EXISTS cron_jobs_new (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  schedule_kind TEXT NOT NULL CHECK (schedule_kind IN ('at', 'every', 'cron', 'trigger')),
  schedule_config TEXT NOT NULL,
  payload TEXT NOT NULL,
  project_id TEXT,
  area_id TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  delete_after_run INTEGER NOT NULL DEFAULT 0,
  next_run_at TEXT,
  last_run_at TEXT,
  last_status TEXT CHECK (last_status IN ('ok', 'error', 'skipped', 'timeout')),
  last_error TEXT,
  last_duration_ms INTEGER,
  consecutive_errors INTEGER DEFAULT 0,
  running_at_ms INTEGER,
  permission_mode TEXT NOT NULL DEFAULT 'restricted' CHECK (permission_mode IN ('restricted', 'preapproved')),
  approved_tools TEXT NOT NULL DEFAULT '[]',
  max_budget_usd TEXT,
  max_consecutive_errors INTEGER DEFAULT 10,
  timeout_seconds INTEGER DEFAULT 600,
  created_by TEXT NOT NULL DEFAULT 'user' CHECK (created_by IN ('user', 'agent')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  trigger_slug TEXT,
  trigger_id TEXT,
  trigger_config TEXT DEFAULT '{}',
  trigger_status TEXT,
  trigger_cooldown_ms INTEGER DEFAULT 60000
);
`;

const MIGRATION_0019_COPY_DATA = `
INSERT INTO cron_jobs_new (
  id, name, description, schedule_kind, schedule_config, payload,
  project_id, area_id, enabled, delete_after_run,
  next_run_at, last_run_at, last_status, last_error, last_duration_ms,
  consecutive_errors, running_at_ms,
  permission_mode, approved_tools, max_budget_usd,
  max_consecutive_errors, timeout_seconds,
  created_by, created_at, updated_at
)
SELECT
  id, name, description, schedule_kind, schedule_config, payload,
  project_id, area_id, enabled, delete_after_run,
  next_run_at, last_run_at, last_status, last_error, last_duration_ms,
  consecutive_errors, running_at_ms,
  permission_mode, approved_tools, max_budget_usd,
  max_consecutive_errors, timeout_seconds,
  created_by, created_at, updated_at
FROM cron_jobs;
`;

const MIGRATION_0019_DROP_OLD = `
DROP TABLE cron_jobs;
`;

const MIGRATION_0019_RENAME = `
ALTER TABLE cron_jobs_new RENAME TO cron_jobs;
`;

// Recreate all indexes after table rename
const MIGRATION_0019_RECREATE_INDEXES = `
CREATE INDEX IF NOT EXISTS idx_cron_jobs_enabled ON cron_jobs(enabled);
CREATE INDEX IF NOT EXISTS idx_cron_jobs_next_run ON cron_jobs(next_run_at);
CREATE INDEX IF NOT EXISTS idx_cron_jobs_project ON cron_jobs(project_id);
CREATE INDEX IF NOT EXISTS idx_cron_jobs_area ON cron_jobs(area_id);
CREATE INDEX IF NOT EXISTS idx_cron_jobs_trigger_id ON cron_jobs(trigger_id);
CREATE INDEX IF NOT EXISTS idx_cron_jobs_trigger_slug ON cron_jobs(trigger_slug);
`;

const MIGRATION_0019_VERSION = `
INSERT OR IGNORE INTO schema_migrations (version) VALUES (19);
`;

// =============================================================================
// Apply Functions
// =============================================================================

async function applyMigration0001(db: IDatabase): Promise<void> {
  try {
    await db.execute(MIGRATION_0001_ADD_ACTIVE_REQUEST);
    logger.debug('[DB] Migration 0001: Added active_request_id column');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('duplicate column')) {
      logger.debug('[DB] Migration 0001: Column already exists, skipping');
    } else {
      throw error;
    }
  }

  await db.execute(MIGRATION_0001_CREATE_INDEX);
  await db.execute(MIGRATION_0001_SCHEMA_TRACKING);
  await db.execute(MIGRATION_0001_VERSION);
}

async function applyMigration0002(db: IDatabase): Promise<void> {
  await db.execute(MIGRATION_0002_CREATE_TABLE);
  logger.debug('[DB] Migration 0002: Created tool_permission_memory table');
  await db.execute(MIGRATION_0002_CREATE_INDEX);
  await db.execute(MIGRATION_0002_VERSION);
}

async function applyMigration0003(db: IDatabase): Promise<void> {
  const columns = [
    { sql: MIGRATION_0003_MESSAGES_ACTIVITY, name: 'activity_stream' },
    { sql: MIGRATION_0003_MESSAGES_INPUT, name: 'input_tokens' },
    { sql: MIGRATION_0003_MESSAGES_OUTPUT, name: 'output_tokens' },
    {
      sql: MIGRATION_0003_MESSAGES_CACHE_CREATE,
      name: 'cache_creation_tokens',
    },
    { sql: MIGRATION_0003_MESSAGES_CACHE_READ, name: 'cache_read_tokens' },
    { sql: MIGRATION_0003_CONV_INPUT, name: 'total_input_tokens' },
    { sql: MIGRATION_0003_CONV_OUTPUT, name: 'total_output_tokens' },
    { sql: MIGRATION_0003_CONV_COST, name: 'total_cost_usd' },
  ];

  for (const { sql, name } of columns) {
    try {
      await db.execute(sql);
      logger.debug(`[DB] Migration 0003: Added ${name} column`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes('duplicate column')) {
        logger.debug(`[DB] Migration 0003: Column ${name} already exists, skipping`);
      } else {
        throw error;
      }
    }
  }

  await db.execute(MIGRATION_0003_VERSION);
}

async function applyMigration0008(db: IDatabase): Promise<void> {
  await db.execute(MIGRATION_0008_CREATE_TABLE);
  logger.debug('[DB] Migration 0008: Created slash_commands table');

  const indexStatements = MIGRATION_0008_INDEXES.trim()
    .split(';')
    .filter((s) => s.trim());
  for (const stmt of indexStatements) {
    if (stmt.trim()) {
      await db.execute(stmt + ';');
    }
  }

  await db.execute(MIGRATION_0008_SEED);
  await db.execute(MIGRATION_0008_VERSION);
}

async function applyMigration0009(db: IDatabase): Promise<void> {
  await db.execute(MIGRATION_0009_CREATE_TABLE);
  logger.debug('[DB] Migration 0009: Created user_preferences table');
  await db.execute(MIGRATION_0009_INDEX);
  await db.execute(MIGRATION_0009_SEED);
  await db.execute(MIGRATION_0009_VERSION);
}

async function applyMigration0010(db: IDatabase): Promise<void> {
  await db.execute(MIGRATION_0010_CREATE_TABLE);
  logger.debug('[DB] Migration 0010: Created folder_permissions table');

  const missingColumns = [
    {
      name: 'scope',
      sql: `ALTER TABLE folder_permissions ADD COLUMN scope TEXT NOT NULL DEFAULT 'permanent' CHECK (scope IN ('session', 'permanent'))`,
    },
    {
      name: 'session_id',
      sql: `ALTER TABLE folder_permissions ADD COLUMN session_id TEXT`,
    },
    {
      name: 'tools',
      sql: `ALTER TABLE folder_permissions ADD COLUMN tools TEXT`,
    },
  ];

  for (const { name, sql } of missingColumns) {
    try {
      await db.execute(sql);
      logger.debug(`[DB] Migration 0010: Added ${name} column`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes('duplicate column')) {
        logger.debug(`[DB] Migration 0010: Column ${name} already exists, skipping`);
      } else {
        throw error;
      }
    }
  }

  const indexStatements = MIGRATION_0010_INDEXES.trim()
    .split(';')
    .filter((s) => s.trim());
  for (const stmt of indexStatements) {
    if (stmt.trim()) {
      await db.execute(stmt + ';');
    }
  }

  await db.execute(MIGRATION_0010_VERSION);
}

async function applyMigration0012(db: IDatabase): Promise<void> {
  await db.execute(MIGRATION_0012_TRIGGER_CONV_TO_INDEX);
  await db.execute(MIGRATION_0012_TRIGGER_INDEX_TO_CONV);
  logger.debug('[DB] Migration 0012: Created session type sync triggers');
  await db.execute(MIGRATION_0012_VERSION);
}

async function applyMigration0013(db: IDatabase): Promise<void> {
  const tables = await db.select<{ name: string }>(
    `SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'para_%'`,
  );
  const requiredTables = ['para_projects', 'para_areas', 'para_resources', 'para_inbox_items'];
  const missingTables = requiredTables.filter((t) => !tables.some((row) => row.name === t));
  if (missingTables.length > 0) {
    logger.warn(
      `[DB] Migration 0013: Missing prerequisite tables: ${missingTables.join(', ')} — skipping`,
    );
    return;
  }

  await db.execute(`
    CREATE TABLE IF NOT EXISTS para_resource_projects (
      resource_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'yaml',
      last_synced_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (resource_id, project_id),
      FOREIGN KEY (resource_id) REFERENCES para_resources(id) ON DELETE RESTRICT ON UPDATE CASCADE,
      FOREIGN KEY (project_id) REFERENCES para_projects(id) ON DELETE RESTRICT ON UPDATE CASCADE
    )
  `);
  await db.execute(
    `CREATE INDEX IF NOT EXISTS idx_res_proj_resource ON para_resource_projects(resource_id)`,
  );
  await db.execute(
    `CREATE INDEX IF NOT EXISTS idx_res_proj_project ON para_resource_projects(project_id)`,
  );
  await db.execute(
    `CREATE INDEX IF NOT EXISTS idx_res_proj_source ON para_resource_projects(source)`,
  );

  await db.execute(`
    CREATE TABLE IF NOT EXISTS para_resource_areas (
      resource_id TEXT NOT NULL,
      area_id TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'yaml',
      last_synced_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (resource_id, area_id),
      FOREIGN KEY (resource_id) REFERENCES para_resources(id) ON DELETE RESTRICT ON UPDATE CASCADE,
      FOREIGN KEY (area_id) REFERENCES para_areas(id) ON DELETE RESTRICT ON UPDATE CASCADE
    )
  `);
  await db.execute(
    `CREATE INDEX IF NOT EXISTS idx_res_area_resource ON para_resource_areas(resource_id)`,
  );
  await db.execute(`CREATE INDEX IF NOT EXISTS idx_res_area_area ON para_resource_areas(area_id)`);
  await db.execute(`CREATE INDEX IF NOT EXISTS idx_res_area_source ON para_resource_areas(source)`);

  for (const alterSql of [
    `ALTER TABLE para_inbox_items ADD COLUMN target_project_id TEXT`,
    `ALTER TABLE para_inbox_items ADD COLUMN target_area_id TEXT`,
  ]) {
    try {
      await db.execute(alterSql);
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      if (!msg.includes('duplicate column')) throw error;
    }
  }
  await db.execute(
    `CREATE INDEX IF NOT EXISTS idx_inbox_target_project ON para_inbox_items(target_project_id)`,
  );
  await db.execute(
    `CREATE INDEX IF NOT EXISTS idx_inbox_target_area ON para_inbox_items(target_area_id)`,
  );

  await db.execute(
    `INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (13, datetime('now'))`,
  );
  logger.debug('[DB] Migration 0013: Created PARA relation junction tables + inbox target columns');
}

async function applyMigration0014(db: IDatabase): Promise<void> {
  const columns = [
    { sql: MIGRATION_0014_COST, name: 'cost_usd' },
    { sql: MIGRATION_0014_DURATION, name: 'duration_ms' },
    { sql: MIGRATION_0014_STOP_REASON, name: 'stop_reason' },
  ];

  for (const { sql, name } of columns) {
    try {
      await db.execute(sql);
      logger.debug(`[DB] Migration 0014: Added ${name} column`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes('duplicate column')) {
        logger.debug(`[DB] Migration 0014: Column ${name} already exists, skipping`);
      } else {
        throw error;
      }
    }
  }

  await db.execute(MIGRATION_0014_VERSION);
}

async function applyMigration0015(db: IDatabase): Promise<void> {
  try {
    await db.execute(MIGRATION_0015_CRON_JOBS);
    logger.debug('[DB] Migration 0015: Created cron_jobs table');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('already exists')) {
      logger.debug('[DB] Migration 0015: cron_jobs table already exists, skipping');
    } else {
      throw error;
    }
  }

  for (const stmt of MIGRATION_0015_CRON_JOBS_INDEXES.split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)) {
    await db.execute(stmt);
  }

  try {
    await db.execute(MIGRATION_0015_CRON_RUNS);
    logger.debug('[DB] Migration 0015: Created cron_runs table');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('already exists')) {
      logger.debug('[DB] Migration 0015: cron_runs table already exists, skipping');
    } else {
      throw error;
    }
  }

  for (const stmt of MIGRATION_0015_CRON_RUNS_INDEXES.split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)) {
    await db.execute(stmt);
  }

  await db.execute(MIGRATION_0015_VERSION);
}

async function applyMigration0016(db: IDatabase): Promise<void> {
  try {
    await db.execute(MIGRATION_0016_ADD_HEARTBEAT_CADENCE_PROJECTS);
    logger.debug('[DB] Migration 0016: Added heartbeat_cadence to para_projects');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('duplicate column')) {
      logger.debug('[DB] Migration 0016: para_projects.heartbeat_cadence already exists, skipping');
    } else {
      throw error;
    }
  }

  try {
    await db.execute(MIGRATION_0016_ADD_HEARTBEAT_CADENCE_AREAS);
    logger.debug('[DB] Migration 0016: Added heartbeat_cadence to para_areas');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('duplicate column')) {
      logger.debug('[DB] Migration 0016: para_areas.heartbeat_cadence already exists, skipping');
    } else {
      throw error;
    }
  }

  await db.execute(MIGRATION_0016_VERSION);
}

async function applyMigration0017(db: IDatabase): Promise<void> {
  try {
    await db.execute(MIGRATION_0017_ADD_CONTENT_BLOCKS);
    logger.debug('[DB] Migration 0017: Added content_blocks to messages');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('duplicate column')) {
      logger.debug('[DB] Migration 0017: messages.content_blocks already exists, skipping');
    } else {
      throw error;
    }
  }

  await db.execute(MIGRATION_0017_VERSION);
}

async function applyMigration0018(db: IDatabase): Promise<void> {
  try {
    await db.execute(MIGRATION_0018_CREATE_TABLE);
    logger.debug('[DB] Migration 0018: Created canvas_state table');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('already exists')) {
      logger.debug('[DB] Migration 0018: canvas_state table already exists, skipping');
    } else {
      throw error;
    }
  }

  await db.execute(MIGRATION_0018_VERSION);
}

async function applyMigration0019(db: IDatabase): Promise<void> {
  // Fast path: check if this migration was already applied via schema_migrations.
  // This avoids the fragile ALTER/DROP/RENAME dance on every startup.
  try {
    const rows = await db.select<{ version: number }>(
      'SELECT version FROM schema_migrations WHERE version = 19',
    );
    if (rows.length > 0) {
      logger.debug('[DB] Migration 0019: Already applied (version 19 in schema_migrations)');
      return;
    }
  } catch {
    // schema_migrations might not exist yet — proceed with migration
  }

  // Strategy: Recreate cron_jobs table to update CHECK constraint on schedule_kind
  // to allow 'trigger'. SQLite does not support ALTER TABLE ... ALTER CONSTRAINT.
  // The recreation also adds the 5 new trigger columns.
  //
  // Steps: CREATE new → COPY data → DROP old → RENAME new → recreate indexes

  // Check if trigger columns already exist (partial prior run)
  try {
    await db.execute(MIGRATION_0019_ADD_TRIGGER_SLUG);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('duplicate column')) {
      // Column already exists — ensure indexes and version stamp, then return.
      for (const stmt of MIGRATION_0019_RECREATE_INDEXES.split(';')
        .map((s) => s.trim())
        .filter((s) => s.length > 0)) {
        await db.execute(stmt);
      }
      await db.execute(MIGRATION_0019_VERSION);
      logger.debug('[DB] Migration 0019: Already applied (trigger columns exist), ensured indexes');
      return;
    }
    throw error;
  }

  // Table recreation: create new → copy → drop old → rename
  try {
    await executeOnOneConnection(db, [
      MIGRATION_0019_RECREATE_CRON_JOBS,
      MIGRATION_0019_COPY_DATA,
      MIGRATION_0019_DROP_OLD,
      MIGRATION_0019_RENAME,
    ]);
    logger.debug(
      '[DB] Migration 0019: Recreated cron_jobs with trigger columns + updated CHECK constraint',
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // Match both "already exists" and "already another table or index with this name"
    if (message.includes('already') || message.includes('no such table: cron_jobs_new')) {
      logger.warn(`[DB] Migration 0019: Table recreation issue (${message}), skipping`);
    } else {
      throw error;
    }
  }

  // Recreate all indexes (idempotent with IF NOT EXISTS)
  for (const stmt of MIGRATION_0019_RECREATE_INDEXES.split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)) {
    await db.execute(stmt);
  }
  logger.debug('[DB] Migration 0019: Created indexes on cron_jobs');

  await db.execute(MIGRATION_0019_VERSION);
}

// =============================================================================
// Migration 0020: Slash Command Registry Consolidation
// =============================================================================

// T2: Target source='sdk' instead of a NOT IN list — decouples from command names
const MIGRATION_0020_PURGE_SDK = `DELETE FROM slash_commands WHERE source = 'sdk'`;

const MIGRATION_0020_INSERT_RENAMED = `
INSERT OR IGNORE INTO slash_commands (name, description, source, category, priority) VALUES
  ('/capture', 'Capture item to inbox', 'skill', 'capture', 100),
  ('/triage', 'Process inbox items', 'skill', 'triage', 110),
  ('/review', 'Review areas and projects', 'skill', 'review', 120),
  ('/search', 'Search everything', 'skill', 'search', 130);
`;

const MIGRATION_0020_VERSION = `
INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (20, datetime('now'));
`;

async function applyMigration0020(db: IDatabase): Promise<void> {
  // Purge SDK-discovered commands that polluted the DB (agent-context-isolation,
  // agentic-workflow, etc.). Targets source='sdk' to avoid deleting canonical
  // builtin/skill commands (T2: decoupled from command name list).
  await db.execute(MIGRATION_0020_PURGE_SDK);
  logger.debug('[DB] Migration 0020: Purged SDK-discovered commands from slash_commands');

  // Insert renamed PARA commands with new short names
  // Uses INSERT OR IGNORE so this is idempotent if commands already exist
  await db.execute(MIGRATION_0020_INSERT_RENAMED);
  logger.debug('[DB] Migration 0020: Ensured /capture, /triage, /review, /search exist');

  await db.execute(MIGRATION_0020_VERSION);
}

// =============================================================================
// Migration 0021: Expand Slash Command Categories + Seed All Skills
// =============================================================================

const MIGRATION_0021_RECREATE_TABLE = `
CREATE TABLE IF NOT EXISTS slash_commands_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT,
  source TEXT NOT NULL CHECK (source IN ('builtin', 'sdk', 'skill', 'custom')),
  category TEXT NOT NULL DEFAULT 'custom',
  priority INTEGER NOT NULL DEFAULT 100,
  is_enabled INTEGER NOT NULL DEFAULT 1,
  skill_path TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

const MIGRATION_0021_COPY_DATA = `
INSERT INTO slash_commands_new (id, name, description, source, category, priority, is_enabled, skill_path, created_at, updated_at)
SELECT id, name, description, source, category, priority, is_enabled, skill_path, created_at, updated_at
FROM slash_commands;
`;

const MIGRATION_0021_DROP_OLD = `DROP TABLE slash_commands;`;
const MIGRATION_0021_RENAME = `ALTER TABLE slash_commands_new RENAME TO slash_commands;`;

const MIGRATION_0021_RECREATE_INDEXES = `
CREATE UNIQUE INDEX IF NOT EXISTS unique_command_name ON slash_commands(name);
CREATE INDEX IF NOT EXISTS idx_commands_source ON slash_commands(source);
CREATE INDEX IF NOT EXISTS idx_commands_enabled ON slash_commands(is_enabled);
CREATE INDEX IF NOT EXISTS idx_commands_category_priority ON slash_commands(category, priority);
`;

const MIGRATION_0021_SEED_SKILLS = `
INSERT OR IGNORE INTO slash_commands (name, description, source, category, priority) VALUES
  ('/brief', 'Morning briefing with context and actions', 'skill', 'workflow', 200),
  ('/plan', 'Create a new PARA project from a goal', 'skill', 'workflow', 210),
  ('/delegate', 'Route request to the right agent', 'skill', 'workflow', 220),
  ('/discovery', 'Deep interview to transform ideas into specs', 'skill', 'workflow', 230),
  ('/superdesign', 'Design agent for frontend UI/UX', 'skill', 'workflow', 240),
  ('/recall', 'Query memory for past learnings', 'skill', 'memory', 300),
  ('/remember', 'Store a learning in memory', 'skill', 'memory', 310),
  ('/continuity', 'Save state for context preservation', 'skill', 'memory', 320),
  ('/handoff', 'Create handoff for session transfer', 'skill', 'memory', 330),
  ('/resume', 'Resume work from a handoff document', 'skill', 'memory', 340),
  ('/help', 'Interactive workspace discovery', 'skill', 'info', 400),
  ('/inbox', 'View and manage inbox items', 'skill', 'info', 410),
  ('/inbox-process', 'Triage inbox: score, extract, suggest filing', 'skill', 'info', 420),
  ('/overview', 'Show how Orion Agent works', 'skill', 'info', 430),
  ('/tour', 'Onboarding: what can Orion do?', 'skill', 'info', 440);
`;

const MIGRATION_0021_VERSION = `
INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (21, datetime('now'));
`;

async function applyMigration0021(db: IDatabase): Promise<void> {
  // Check if migration already applied by testing if new categories work
  try {
    await db.execute(`SELECT 1 FROM slash_commands WHERE category = 'workflow' LIMIT 0`);
    // If this succeeds without error, the CHECK constraint already allows 'workflow'.
    // Just ensure seed data exists and stamp version.
    await db.execute(MIGRATION_0021_SEED_SKILLS);
    await db.execute(MIGRATION_0021_VERSION);
    logger.debug('[DB] Migration 0021: Categories already expanded, ensured seed data');
    return;
  } catch {
    // CHECK constraint rejects 'workflow' — proceed with table recreation
  }

  // Recreate table with expanded CHECK constraint
  try {
    await executeOnOneConnection(db, [
      MIGRATION_0021_RECREATE_TABLE,
      MIGRATION_0021_COPY_DATA,
      MIGRATION_0021_DROP_OLD,
      MIGRATION_0021_RENAME,
    ]);
    logger.debug('[DB] Migration 0021: Recreated slash_commands with expanded categories');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('already exists') || message.includes('no such table')) {
      logger.warn(`[DB] Migration 0021: Table recreation issue (${message}), skipping`);
    } else {
      throw error;
    }
  }

  // Recreate indexes
  for (const stmt of MIGRATION_0021_RECREATE_INDEXES.split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)) {
    await db.execute(stmt);
  }

  // Seed all skill commands
  await db.execute(MIGRATION_0021_SEED_SKILLS);
  logger.debug('[DB] Migration 0021: Seeded 15 skill commands');

  await db.execute(MIGRATION_0021_VERSION);
}

// =============================================================================
// Migration 0022: Remove CHECK constraint on category (scalability)
// =============================================================================
// The CHECK constraint on `category` required a migration every time a new
// category was added. Categories are validated at the TypeScript layer
// (CommandCategory type + COMMAND_CATEGORIES array) — no need for DB enforcement.
// This also fixes migration 0021's bug: INSERT OR IGNORE silently swallowed
// CHECK violations, so the constraint was never actually expanded.

const MIGRATION_0022_RECREATE_TABLE = `
CREATE TABLE IF NOT EXISTS slash_commands_v3 (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT,
  source TEXT NOT NULL CHECK (source IN ('builtin', 'sdk', 'skill', 'custom')),
  category TEXT NOT NULL DEFAULT 'custom',
  priority INTEGER NOT NULL DEFAULT 100,
  is_enabled INTEGER NOT NULL DEFAULT 1,
  skill_path TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

const MIGRATION_0022_COPY_DATA = `
INSERT OR IGNORE INTO slash_commands_v3 (id, name, description, source, category, priority, is_enabled, skill_path, created_at, updated_at)
SELECT id, name, description, source, category, priority, is_enabled, skill_path, created_at, updated_at
FROM slash_commands;
`;

const MIGRATION_0022_DROP_OLD = `DROP TABLE IF EXISTS slash_commands;`;
const MIGRATION_0022_DROP_LEFTOVER = `DROP TABLE IF EXISTS slash_commands_new;`;
const MIGRATION_0022_RENAME = `ALTER TABLE slash_commands_v3 RENAME TO slash_commands;`;

const MIGRATION_0022_RECREATE_INDEXES = `
CREATE UNIQUE INDEX IF NOT EXISTS unique_command_name ON slash_commands(name);
CREATE INDEX IF NOT EXISTS idx_commands_source ON slash_commands(source);
CREATE INDEX IF NOT EXISTS idx_commands_enabled ON slash_commands(is_enabled);
CREATE INDEX IF NOT EXISTS idx_commands_category_priority ON slash_commands(category, priority);
`;

const MIGRATION_0022_PURGE_STALE = `
DELETE FROM slash_commands WHERE name IN ('/config', '/cost', '/model', '/help')
  AND source = 'builtin';
`;

const MIGRATION_0022_VERSION = `
INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (22, datetime('now'));
`;

async function applyMigration0022(db: IDatabase): Promise<void> {
  // Quick check: if table already lacks CHECK constraint, just purge stale + stamp
  try {
    await db.execute(
      `INSERT INTO slash_commands (name, description, source, category, priority)
       VALUES ('__migration_probe_0022', 'probe', 'custom', 'any_category_should_work', 999)`,
    );
    // If INSERT succeeded, no CHECK constraint — clean up probe and stamp
    await db.execute(`DELETE FROM slash_commands WHERE name = '__migration_probe_0022'`);
    await db.execute(MIGRATION_0022_PURGE_STALE);
    await db.execute(MIGRATION_0022_VERSION);
    logger.debug('[DB] Migration 0022: CHECK already removed, purged stale commands');
    return;
  } catch {
    // CHECK constraint still exists — proceed with table recreation
    // Clean up probe row in case it partially succeeded
    try {
      await db.execute(`DELETE FROM slash_commands WHERE name = '__migration_probe_0022'`);
    } catch {
      /* ignore */
    }
  }

  // Recreate table without CHECK on category
  try {
    // Drop leftover from failed migration 0021 attempts
    await executeOnOneConnection(db, [
      MIGRATION_0022_DROP_LEFTOVER,
      MIGRATION_0022_RECREATE_TABLE,
      MIGRATION_0022_COPY_DATA,
      MIGRATION_0022_DROP_OLD,
      MIGRATION_0022_RENAME,
    ]);
    logger.info('[DB] Migration 0022: Recreated slash_commands without category CHECK');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error(`[DB] Migration 0022: Table recreation failed: ${message}`);
    throw error;
  }

  // Recreate indexes
  for (const stmt of MIGRATION_0022_RECREATE_INDEXES.split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)) {
    await db.execute(stmt);
  }

  // Purge stale built-in commands that have no executor
  await db.execute(MIGRATION_0022_PURGE_STALE);

  await db.execute(MIGRATION_0022_VERSION);
  logger.info('[DB] Migration 0022: Purged stale commands, stamped version');
}

// =============================================================================
// Migration 0023: Add execution_mode and recipe fields to cron_jobs
// =============================================================================

const MIGRATION_0023_EXECUTION_MODE = `
ALTER TABLE cron_jobs ADD COLUMN execution_mode TEXT NOT NULL DEFAULT 'agent'
  CHECK (execution_mode IN ('agent', 'recipe'));
`;

const MIGRATION_0023_RECIPE_SLUG = `
ALTER TABLE cron_jobs ADD COLUMN recipe_slug TEXT;
`;

const MIGRATION_0023_RECIPE_INPUTS = `
ALTER TABLE cron_jobs ADD COLUMN recipe_inputs TEXT DEFAULT '{}';
`;

const MIGRATION_0023_VERSION = `
INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (23, datetime('now'));
`;

async function applyMigration0023(db: IDatabase): Promise<void> {
  const stmts = [
    MIGRATION_0023_EXECUTION_MODE,
    MIGRATION_0023_RECIPE_SLUG,
    MIGRATION_0023_RECIPE_INPUTS,
  ];

  for (const stmt of stmts) {
    try {
      await db.execute(stmt);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes('duplicate column') || message.includes('already exists')) {
        // Column already added — idempotent
        continue;
      }
      throw error;
    }
  }

  await db.execute(MIGRATION_0023_VERSION);
  logger.debug(
    '[DB] Migration 0023: Added execution_mode, recipe_slug, recipe_inputs to cron_jobs',
  );
}

// =============================================================================
// Migration 0024: Add capability preference defaults
// =============================================================================

const MIGRATION_0024_FILE_EDIT_MODE = `
INSERT OR IGNORE INTO user_preferences (key, value) VALUES ('file_edit_mode', 'prompt');
`;

const MIGRATION_0024_CODE_EXECUTION_MODE = `
INSERT OR IGNORE INTO user_preferences (key, value) VALUES ('code_execution_mode', 'sandboxed');
`;

const MIGRATION_0024_SIMPLIFY_WEB_SEARCH = `
UPDATE user_preferences SET value = 'enabled'
  WHERE key = 'web_search_enabled' AND value = 'prompt';
`;

const MIGRATION_0024_VERSION = `
INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (24, datetime('now'));
`;

async function applyMigration0024(db: IDatabase): Promise<void> {
  await db.execute(MIGRATION_0024_FILE_EDIT_MODE);
  await db.execute(MIGRATION_0024_CODE_EXECUTION_MODE);
  await db.execute(MIGRATION_0024_SIMPLIFY_WEB_SEARCH);
  await db.execute(MIGRATION_0024_VERSION);
  logger.debug('[DB] Migration 0024: Added capability preference defaults');
}

// =============================================================================
// Migration 0025: Add services column to cron_jobs
// =============================================================================

const MIGRATION_0025_ADD_SERVICES = `
ALTER TABLE cron_jobs ADD COLUMN services TEXT DEFAULT '[]';
`;

const MIGRATION_0025_VERSION = `
INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (25, datetime('now'));
`;

async function applyMigration0025(db: IDatabase): Promise<void> {
  try {
    await db.execute(MIGRATION_0025_ADD_SERVICES);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('duplicate column') || message.includes('already exists')) {
      // Column already added -- idempotent
    } else {
      throw error;
    }
  }

  await db.execute(MIGRATION_0025_VERSION);
  logger.debug('[DB] Migration 0025: Added services column to cron_jobs');
}

// =============================================================================
// Migration 0026: PARA Tasks Table (Command Center Phase 0)
// =============================================================================

const MIGRATION_0026_CREATE_TABLE = `
CREATE TABLE IF NOT EXISTS para_tasks (
  id            TEXT PRIMARY KEY,
  title         TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'todo',
  priority      TEXT NOT NULL DEFAULT 'medium',
  due_date      TEXT,
  do_date       TEXT,
  assignee      TEXT,
  blocked_by    TEXT,
  project_id    TEXT,
  area_id       TEXT,
  parent_id     TEXT,
  url           TEXT,
  notes         TEXT,
  tags          TEXT,
  is_archived   INTEGER NOT NULL DEFAULT 0,
  source_path   TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  completed_at  TEXT
);
`;

const MIGRATION_0026_INDEXES = `
CREATE INDEX IF NOT EXISTS idx_para_tasks_status ON para_tasks(status);
CREATE INDEX IF NOT EXISTS idx_para_tasks_project ON para_tasks(project_id);
CREATE INDEX IF NOT EXISTS idx_para_tasks_area ON para_tasks(area_id);
CREATE INDEX IF NOT EXISTS idx_para_tasks_due ON para_tasks(due_date);
CREATE INDEX IF NOT EXISTS idx_para_tasks_do ON para_tasks(do_date);
CREATE INDEX IF NOT EXISTS idx_para_tasks_parent ON para_tasks(parent_id);
CREATE INDEX IF NOT EXISTS idx_para_tasks_source ON para_tasks(source_path);
CREATE INDEX IF NOT EXISTS idx_para_tasks_archived ON para_tasks(is_archived);
`;

const MIGRATION_0026_VERSION = `
INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (26, datetime('now'));
`;

async function applyMigration0026(db: IDatabase): Promise<void> {
  await db.execute(MIGRATION_0026_CREATE_TABLE);
  logger.debug('[DB] Migration 0026: Created para_tasks table');

  for (const stmt of MIGRATION_0026_INDEXES.split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)) {
    await db.execute(stmt);
  }
  logger.debug('[DB] Migration 0026: Created 8 indexes on para_tasks');

  await db.execute(MIGRATION_0026_VERSION);
}

// =============================================================================
// Migration 0027: Service Catalog + Connection Cache
// =============================================================================

const MIGRATION_0027_SERVICE_CATALOG = `
CREATE TABLE IF NOT EXISTS service_catalog (
  slug            TEXT PRIMARY KEY,
  display_name    TEXT NOT NULL,
  description     TEXT,
  iconify_icon    TEXT,
  fallback_icon   TEXT NOT NULL DEFAULT 'lucide:plug',
  category        TEXT NOT NULL DEFAULT 'other',
  auth_type       TEXT NOT NULL DEFAULT 'OAUTH2',
  is_available    INTEGER NOT NULL DEFAULT 1,
  sort_order      INTEGER NOT NULL DEFAULT 100,
  logo_url        TEXT,
  catalog_version INTEGER NOT NULL DEFAULT 1,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
`;

const MIGRATION_0027_CONNECTION_CACHE = `
CREATE TABLE IF NOT EXISTS connection_cache (
  slug            TEXT PRIMARY KEY,
  is_connected    INTEGER NOT NULL DEFAULT 0,
  status          TEXT NOT NULL DEFAULT 'UNKNOWN',
  account_alias   TEXT,
  is_disabled     INTEGER NOT NULL DEFAULT 0,
  fetched_at      TEXT NOT NULL,
  raw_json        TEXT
);
`;

const MIGRATION_0027_ACCOUNT_CACHE = `
CREATE TABLE IF NOT EXISTS account_cache (
  id              TEXT PRIMARY KEY,
  toolkit         TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'UNKNOWN',
  status_reason   TEXT,
  is_disabled     INTEGER NOT NULL DEFAULT 0,
  account_alias   TEXT,
  composio_created_at TEXT,
  composio_updated_at TEXT,
  fetched_at      TEXT NOT NULL,
  raw_json        TEXT
);
`;

const MIGRATION_0027_INDEXES = `
CREATE INDEX IF NOT EXISTS idx_connection_cache_status ON connection_cache(is_connected);
CREATE INDEX IF NOT EXISTS idx_account_cache_toolkit ON account_cache(toolkit);
CREATE INDEX IF NOT EXISTS idx_account_cache_status ON account_cache(status);
CREATE INDEX IF NOT EXISTS idx_service_catalog_category ON service_catalog(category);
CREATE INDEX IF NOT EXISTS idx_service_catalog_available ON service_catalog(is_available);
`;

const MIGRATION_0027_VERSION = `
INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (27, datetime('now'));
`;

async function applyMigration0027(db: IDatabase): Promise<void> {
  await db.execute(MIGRATION_0027_SERVICE_CATALOG);
  await db.execute(MIGRATION_0027_CONNECTION_CACHE);
  await db.execute(MIGRATION_0027_ACCOUNT_CACHE);
  logger.debug(
    '[DB] Migration 0027: Created service_catalog, connection_cache, account_cache tables',
  );

  for (const stmt of MIGRATION_0027_INDEXES.split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)) {
    await db.execute(stmt);
  }
  logger.debug('[DB] Migration 0027: Created 5 indexes');

  await db.execute(MIGRATION_0027_VERSION);
}

// =============================================================================
// Migration 0028: Task Enrichment Phase 1
// =============================================================================

const MIGRATION_0028_INDEXES = `
CREATE INDEX IF NOT EXISTS idx_para_tasks_seq ON para_tasks(source_path, seq);
CREATE INDEX IF NOT EXISTS idx_para_tasks_assignee ON para_tasks(assignee);
CREATE INDEX IF NOT EXISTS idx_para_tasks_recurrence ON para_tasks(recurrence);
`;

const MIGRATION_0028_VERSION = `
INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (28, datetime('now'));
`;

async function applyMigration0028(db: IDatabase): Promise<void> {
  // SQLite requires one ALTER TABLE per statement
  const columns = [
    'ALTER TABLE para_tasks ADD COLUMN seq INTEGER',
    'ALTER TABLE para_tasks ADD COLUMN created_by TEXT',
    'ALTER TABLE para_tasks ADD COLUMN completed_by TEXT',
    'ALTER TABLE para_tasks ADD COLUMN estimate_minutes INTEGER',
    'ALTER TABLE para_tasks ADD COLUMN recurrence TEXT',
    'ALTER TABLE para_tasks ADD COLUMN sort_order INTEGER',
    'ALTER TABLE para_tasks ADD COLUMN activity TEXT',
  ];
  for (const stmt of columns) {
    try {
      await db.execute(stmt);
    } catch {
      /* column may already exist */
    }
  }
  logger.debug('[DB] Migration 0028: Added 7 enrichment columns to para_tasks');

  for (const stmt of MIGRATION_0028_INDEXES.split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)) {
    await db.execute(stmt);
  }
  logger.debug('[DB] Migration 0028: Created 3 indexes');

  await db.execute(MIGRATION_0028_VERSION);
}

// =============================================================================
// Migration 0029: PARA Entity Enrichment (Phase 2+3)
// =============================================================================

const MIGRATION_0029_INDEXES = `
CREATE INDEX IF NOT EXISTS idx_para_projects_owner ON para_projects(owner);
CREATE INDEX IF NOT EXISTS idx_para_resources_type ON para_resources(type);
`;

const MIGRATION_0029_VERSION = `
INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (29, datetime('now'));
`;

async function applyMigration0029(db: IDatabase): Promise<void> {
  // SQLite requires one ALTER TABLE per statement
  const columns = [
    // Projects: +7 columns
    'ALTER TABLE para_projects ADD COLUMN description TEXT',
    'ALTER TABLE para_projects ADD COLUMN tags TEXT',
    'ALTER TABLE para_projects ADD COLUMN owner TEXT',
    'ALTER TABLE para_projects ADD COLUMN goal TEXT',
    'ALTER TABLE para_projects ADD COLUMN start_date TEXT',
    'ALTER TABLE para_projects ADD COLUMN estimated_completion TEXT',
    'ALTER TABLE para_projects ADD COLUMN progress INTEGER',
    // Areas: +4 columns
    'ALTER TABLE para_areas ADD COLUMN description TEXT',
    'ALTER TABLE para_areas ADD COLUMN tags TEXT',
    'ALTER TABLE para_areas ADD COLUMN responsibility TEXT',
    'ALTER TABLE para_areas ADD COLUMN goals TEXT',
    // Resources: +4 columns
    'ALTER TABLE para_resources ADD COLUMN description TEXT',
    'ALTER TABLE para_resources ADD COLUMN tags TEXT',
    'ALTER TABLE para_resources ADD COLUMN type TEXT',
    'ALTER TABLE para_resources ADD COLUMN source_url TEXT',
  ];
  for (const stmt of columns) {
    try {
      await db.execute(stmt);
    } catch {
      /* column may already exist */
    }
  }
  logger.debug(
    '[DB] Migration 0029: Added 15 enrichment columns to para_projects, para_areas, para_resources',
  );

  for (const stmt of MIGRATION_0029_INDEXES.split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)) {
    await db.execute(stmt);
  }
  logger.debug('[DB] Migration 0029: Created 2 indexes');

  await db.execute(MIGRATION_0029_VERSION);
}

// =============================================================================
// Migration 0030: Toolkit Safety Policy (Connected Services Redesign)
// =============================================================================

const MIGRATION_0030_CREATE_TABLE = `
CREATE TABLE IF NOT EXISTS toolkit_safety_policy (
  toolkit TEXT PRIMARY KEY NOT NULL,
  policy TEXT NOT NULL DEFAULT 'full_access',
  updated_at TEXT NOT NULL
);
`;

const MIGRATION_0030_VERSION = `
INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (30, datetime('now'));
`;

async function applyMigration0030(db: IDatabase) {
  const applied = await db.select<{ version: number }[]>(
    'SELECT version FROM schema_migrations WHERE version = 30',
  );
  if (applied.length > 0) return;
  logger.info('[migration] Applying 0030: toolkit_safety_policy table');
  await db.execute(MIGRATION_0030_CREATE_TABLE);
  await db.execute(MIGRATION_0030_VERSION);
}

// =============================================================================
// Migration 0031: Canvas Artifacts (Phase 6a — Named Widget Specs)
// =============================================================================

const MIGRATION_0031_CREATE_TABLE = `
CREATE TABLE IF NOT EXISTS canvas_artifacts (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  spec TEXT NOT NULL,
  thumbnail TEXT,
  tags TEXT,
  project_id TEXT,
  source_conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  is_archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;

const MIGRATION_0031_INDEXES = `
CREATE INDEX IF NOT EXISTS idx_canvas_artifacts_name ON canvas_artifacts(name);
CREATE INDEX IF NOT EXISTS idx_canvas_artifacts_tags ON canvas_artifacts(tags);
CREATE INDEX IF NOT EXISTS idx_canvas_artifacts_project ON canvas_artifacts(project_id);
CREATE INDEX IF NOT EXISTS idx_canvas_artifacts_source ON canvas_artifacts(source_conversation_id);
CREATE INDEX IF NOT EXISTS idx_canvas_artifacts_archived ON canvas_artifacts(is_archived);
CREATE INDEX IF NOT EXISTS idx_canvas_artifacts_created ON canvas_artifacts(created_at);
`;

const MIGRATION_0031_VERSION = `
INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (31, datetime('now'));
`;

async function applyMigration0031(db: IDatabase) {
  const applied = await db.select<{ version: number }[]>(
    'SELECT version FROM schema_migrations WHERE version = 31',
  );
  if (applied.length > 0) return;
  logger.info('[migration] Applying 0031: canvas_artifacts table');
  await db.execute(MIGRATION_0031_CREATE_TABLE);
  for (const stmt of MIGRATION_0031_INDEXES.split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)) {
    await db.execute(stmt);
  }
  await db.execute(MIGRATION_0031_VERSION);
}

// =============================================================================
// Migration 0032: Cleanup removed skills (PARA capability cleanup Phase 3)
// =============================================================================
// /triage absorbed into /inbox, /automate was hidden tombstone,
// /task-management moved to system reminder, /inbox-process renamed to /messages

const MIGRATION_0032_CLEANUP = `
DELETE FROM slash_commands WHERE name IN ('/triage', '/automate', '/task-management');
`;

const MIGRATION_0032_RENAME = `
UPDATE slash_commands SET name = '/messages', description = 'Process incoming messages from email, chat, and notifications' WHERE name = '/inbox-process';
`;

const MIGRATION_0032_VERSION = `
INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (32, datetime('now'));
`;

async function applyMigration0032(db: IDatabase) {
  const applied = await db.select<{ version: number }[]>(
    'SELECT version FROM schema_migrations WHERE version = 32',
  );
  if (applied.length > 0) return;
  logger.info('[migration] Applying 0032: cleanup removed skills');
  await db.execute(MIGRATION_0032_CLEANUP);
  await db.execute(MIGRATION_0032_RENAME);
  await db.execute(MIGRATION_0032_VERSION);
}

// =============================================================================
// Migration 0033: Add session outcome metrics (Phase 3G)
// =============================================================================

const MIGRATION_0033_ADD_TASKS_COMPLETED = `
ALTER TABLE session_index ADD COLUMN tasks_completed INTEGER DEFAULT 0;
`;

const MIGRATION_0033_ADD_CAPTURES_MADE = `
ALTER TABLE session_index ADD COLUMN captures_made INTEGER DEFAULT 0;
`;

const MIGRATION_0033_VERSION = `
INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (33, datetime('now'));
`;

async function applyMigration0033(db: IDatabase) {
  const applied = await db.select<{ version: number }[]>(
    'SELECT version FROM schema_migrations WHERE version = 33',
  );
  if (applied.length > 0) return;
  logger.info('[migration] Applying 0033: add session outcome metrics');
  // ALTER TABLE ADD COLUMN is safe for existing data — existing rows get DEFAULT 0
  try {
    await db.execute(MIGRATION_0033_ADD_TASKS_COMPLETED);
  } catch {
    /* column may already exist */
  }
  try {
    await db.execute(MIGRATION_0033_ADD_CAPTURES_MADE);
  } catch {
    /* column may already exist */
  }
  await db.execute(MIGRATION_0033_VERSION);
}

// =============================================================================
// Migration 0034: Add session_id to para_tasks (session-outcome tracking)
// =============================================================================

const MIGRATION_0034_ADD_SESSION_ID = `
ALTER TABLE para_tasks ADD COLUMN session_id TEXT;
`;

const MIGRATION_0034_VERSION = `
INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (34, datetime('now'));
`;

async function applyMigration0034(db: IDatabase) {
  const applied = await db.select<{ version: number }[]>(
    'SELECT version FROM schema_migrations WHERE version = 34',
  );
  if (applied.length > 0) return;
  logger.info('[migration] Applying 0034: add session_id to para_tasks');
  try {
    await db.execute(MIGRATION_0034_ADD_SESSION_ID);
  } catch {
    /* column may already exist */
  }
  await db.execute(MIGRATION_0034_VERSION);
}

// =============================================================================
// Migration 0035: Normalize source_path (strip /tasks.yaml suffix)
// =============================================================================

const MIGRATION_0035_NORMALIZE_SOURCE_PATH = `
UPDATE para_tasks
SET source_path = REPLACE(source_path, '/tasks.yaml', '')
WHERE source_path LIKE '%/%/tasks.yaml';
`;

const MIGRATION_0035_VERSION = `
INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (35, datetime('now'));
`;

async function applyMigration0035(db: IDatabase) {
  const applied = await db.select<{ version: number }[]>(
    'SELECT version FROM schema_migrations WHERE version = 35',
  );
  if (applied.length > 0) return;
  logger.info('[migration] Applying 0035: normalize source_path (strip /tasks.yaml suffix)');
  await db.execute(MIGRATION_0035_NORMALIZE_SOURCE_PATH);
  await db.execute(MIGRATION_0035_VERSION);
}

// =============================================================================
// Migration 0036: PARA task schema alignment (status + priority values)
// =============================================================================

const MIGRATION_0036_CREATE_NEW_TABLE = `
CREATE TABLE para_tasks_new (
  id              TEXT PRIMARY KEY,
  title           TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'registered',
  priority        INTEGER NOT NULL DEFAULT 3,
  due_date        TEXT,
  do_date         TEXT,
  assignee        TEXT,
  blocked_by      TEXT,
  project_id      TEXT,
  area_id         TEXT,
  parent_id       TEXT,
  url             TEXT,
  notes           TEXT,
  tags            TEXT,
  is_archived     INTEGER NOT NULL DEFAULT 0,
  source_path     TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  completed_at    TEXT,
  seq             INTEGER,
  created_by      TEXT,
  completed_by    TEXT,
  estimate_minutes INTEGER,
  recurrence      TEXT,
  sort_order      INTEGER,
  activity        TEXT,
  session_id      TEXT
);
`;

const MIGRATION_0036_COPY_DATA = `
INSERT INTO para_tasks_new (
  id, title, status, priority, due_date, do_date, assignee, blocked_by,
  project_id, area_id, parent_id, url, notes, tags, is_archived,
  source_path, created_at, updated_at, completed_at, seq,
  created_by, completed_by, estimate_minutes, recurrence,
  sort_order, activity, session_id
)
SELECT
  id, title,
  CASE status
    WHEN 'todo' THEN 'registered'
    WHEN 'doing' THEN 'executing'
    WHEN 'done' THEN 'completed'
    WHEN 'blocked' THEN 'paused'
    ELSE status
  END,
  CASE priority
    WHEN 'urgent' THEN 1
    WHEN 'high' THEN 2
    WHEN 'medium' THEN 3
    WHEN 'low' THEN 4
    ELSE 3
  END,
  due_date, do_date, assignee, blocked_by,
  project_id, area_id, parent_id, url, notes, tags, is_archived,
  source_path, created_at, updated_at, completed_at, seq,
  created_by, completed_by, estimate_minutes, recurrence,
  sort_order, activity, session_id
FROM para_tasks;
`;

const MIGRATION_0036_DROP_OLD = `DROP TABLE para_tasks;`;
const MIGRATION_0036_RENAME = `ALTER TABLE para_tasks_new RENAME TO para_tasks;`;

const MIGRATION_0036_RECREATE_INDEXES = `
CREATE INDEX IF NOT EXISTS idx_para_tasks_status ON para_tasks(status);
CREATE INDEX IF NOT EXISTS idx_para_tasks_project ON para_tasks(project_id);
CREATE INDEX IF NOT EXISTS idx_para_tasks_area ON para_tasks(area_id);
CREATE INDEX IF NOT EXISTS idx_para_tasks_due ON para_tasks(due_date);
CREATE INDEX IF NOT EXISTS idx_para_tasks_do ON para_tasks(do_date);
CREATE INDEX IF NOT EXISTS idx_para_tasks_parent ON para_tasks(parent_id);
CREATE INDEX IF NOT EXISTS idx_para_tasks_source ON para_tasks(source_path);
CREATE INDEX IF NOT EXISTS idx_para_tasks_archived ON para_tasks(is_archived);
CREATE INDEX IF NOT EXISTS idx_para_tasks_seq ON para_tasks(source_path, seq);
CREATE INDEX IF NOT EXISTS idx_para_tasks_assignee ON para_tasks(assignee);
CREATE INDEX IF NOT EXISTS idx_para_tasks_recurrence ON para_tasks(recurrence);
`;

const MIGRATION_0036_VERSION = `
INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (36, datetime('now'));
`;

async function applyMigration0036(db: IDatabase): Promise<void> {
  // Idempotency: check if migration already applied
  try {
    // Check if priority is already integer type
    const typeCheck = await db.select<{ pt: string }>(
      `SELECT typeof(priority) as pt FROM para_tasks LIMIT 1`,
    );
    if (typeCheck.length > 0 && typeCheck[0].pt === 'integer') {
      // Already migrated — just stamp version
      await db.execute(MIGRATION_0036_VERSION);
      logger.debug('[DB] Migration 0036: para_tasks already has integer priority, skipping');
      return;
    }
    // If table has no rows, check column type via pragma
    if (typeCheck.length === 0) {
      const colInfo = await db.select<{ type: string }>(
        `SELECT type FROM pragma_table_info('para_tasks') WHERE name = 'priority'`,
      );
      if (colInfo.length > 0 && colInfo[0].type === 'INTEGER') {
        await db.execute(MIGRATION_0036_VERSION);
        logger.debug(
          '[DB] Migration 0036: para_tasks already has INTEGER priority column, skipping',
        );
        return;
      }
    }
  } catch {
    // Table doesn't exist or other issue — proceed with migration
  }

  // Resume a rebuild an earlier launch didn't finish (review on #702). The batch below runs
  // without a transaction, so a launch killed mid-batch can leave para_tasks_new behind:
  // - killed after DROP, before RENAME: para_tasks_new holds the user's tasks, and migration 0026
  //   re-creates an EMPTY para_tasks (old schema) on the next launch. Keep the leftover: drop the
  //   empty table and rename. (Without this the plain CREATE failed "already exists", the batch
  //   was skipped, v36 was stamped and the tasks were stranded.)
  // - killed before DROP: para_tasks still has every row; the leftover is a partial copy. Drop it
  //   and rebuild from scratch.
  const leftover = await db.select<{ n: number }>(
    `SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'para_tasks_new'`,
  );
  if (leftover[0]?.n > 0) {
    // Only a missing table counts as empty. Anything else (e.g. a transient "database is locked")
    // must abort: treating it as empty would drop a populated para_tasks (review on #702).
    let oldRows: number;
    try {
      const old = await db.select<{ n: number }>(`SELECT count(*) AS n FROM para_tasks`);
      oldRows = old.length > 0 ? Number(old[0].n) : 0;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes('no such table')) throw error;
      oldRows = 0;
    }
    if (oldRows === 0) {
      await executeOnOneConnection(db, [
        `DROP TABLE IF EXISTS para_tasks`,
        MIGRATION_0036_RENAME,
      ]);
      logger.warn('[DB] Migration 0036: resumed an interrupted rebuild (kept para_tasks_new)');
      for (const stmt of MIGRATION_0036_RECREATE_INDEXES.split(';')
        .map((s) => s.trim())
        .filter((s) => s.length > 0)) {
        await db.execute(stmt);
      }
      await db.execute(MIGRATION_0036_VERSION);
      return;
    }
    await db.execute(`DROP TABLE para_tasks_new`);
    logger.warn('[DB] Migration 0036: dropped a partial para_tasks_new from an interrupted run');
  }

  // Recreate table with new schema (INTEGER priority, new status defaults).
  // This used to be wrapped in execute('BEGIN') … execute('COMMIT'), but on the pooled connection
  // those can land on different connections than the statements (see executeOnOneConnection), and
  // a failed batch would leave a transaction open on whichever connection ran it.
  try {
    await executeOnOneConnection(db, [
      MIGRATION_0036_CREATE_NEW_TABLE,
      MIGRATION_0036_COPY_DATA,
      MIGRATION_0036_DROP_OLD,
      MIGRATION_0036_RENAME,
    ]);
    logger.debug(
      '[DB] Migration 0036: Recreated para_tasks with integer priority + new status values',
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('already exists') || message.includes('no such table')) {
      logger.warn(`[DB] Migration 0036: Table recreation issue (${message}), skipping`);
    } else {
      throw error;
    }
  }

  // Recreate all 11 indexes (outside transaction — indexes are non-destructive)
  for (const stmt of MIGRATION_0036_RECREATE_INDEXES.split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)) {
    await db.execute(stmt);
  }

  await db.execute(MIGRATION_0036_VERSION);
  logger.info('[migration] Applied 0036: PARA task schema alignment (status + priority)');
}

// =============================================================================
// Migration 0037: Add bound_solution_id to para_tasks
// =============================================================================

const MIGRATION_0037_ADD_BOUND_SOLUTION = `
ALTER TABLE para_tasks ADD COLUMN bound_solution_id TEXT;
`;

const MIGRATION_0037_VERSION = `
INSERT OR IGNORE INTO schema_migrations (version) VALUES (37);
`;

async function applyMigration0037(db: IDatabase): Promise<void> {
  try {
    await db.execute(MIGRATION_0037_ADD_BOUND_SOLUTION);
    logger.debug('[DB] Migration 0037: Added bound_solution_id to para_tasks');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('duplicate column')) {
      logger.debug('[DB] Migration 0037: para_tasks.bound_solution_id already exists, skipping');
    } else {
      throw error;
    }
  }

  await db.execute(MIGRATION_0037_VERSION);
}

// =============================================================================
// Migration 0038: Add project kind column
// =============================================================================

const MIGRATION_0038_ADD_PROJECT_KIND = `
ALTER TABLE para_projects ADD COLUMN kind TEXT;
`;

const MIGRATION_0038_VERSION = `
INSERT OR IGNORE INTO schema_migrations (version) VALUES (38);
`;

async function applyMigration0038(db: IDatabase): Promise<void> {
  try {
    await db.execute(MIGRATION_0038_ADD_PROJECT_KIND);
    logger.debug('[DB] Migration 0038: Added kind to para_projects');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('duplicate column')) {
      logger.debug('[DB] Migration 0038: para_projects.kind already exists, skipping');
    } else {
      throw error;
    }
  }

  await db.execute(MIGRATION_0038_VERSION);
}

// =============================================================================
// Migration 0039: Add external_path to para_projects
// =============================================================================

const MIGRATION_0039_ADD_EXTERNAL_PATH = `
ALTER TABLE para_projects ADD COLUMN external_path TEXT;
`;

const MIGRATION_0039_ADD_EXTERNAL_TYPE = `
ALTER TABLE para_projects ADD COLUMN external_type TEXT;
`;

const MIGRATION_0039_VERSION = `
INSERT OR IGNORE INTO schema_migrations (version) VALUES (39);
`;

async function applyMigration0039(db: IDatabase): Promise<void> {
  try {
    await db.execute(MIGRATION_0039_ADD_EXTERNAL_PATH);
    logger.debug('[DB] Migration 0039: Added external_path to para_projects');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('duplicate column')) {
      logger.debug('[DB] Migration 0039: para_projects.external_path already exists, skipping');
    } else {
      throw error;
    }
  }

  try {
    await db.execute(MIGRATION_0039_ADD_EXTERNAL_TYPE);
    logger.debug('[DB] Migration 0039: Added external_type to para_projects');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('duplicate column')) {
      logger.debug('[DB] Migration 0039: para_projects.external_type already exists, skipping');
    } else {
      throw error;
    }
  }

  await db.execute(MIGRATION_0039_VERSION);
}

// =============================================================================
// Migration 0040: Remove dead 'planning' status from tasks
// =============================================================================

const MIGRATION_0040_REWRITE_PLANNING = `
UPDATE para_tasks SET status = 'registered' WHERE status = 'planning';
`;

const MIGRATION_0040_VERSION = `
INSERT OR IGNORE INTO schema_migrations (version) VALUES (40);
`;

async function applyMigration0040(db: IDatabase): Promise<void> {
  await db.execute(MIGRATION_0040_REWRITE_PLANNING);
  logger.debug('[DB] Migration 0040: Rewrote planning → registered in para_tasks');
  await db.execute(MIGRATION_0040_VERSION);
}

// =============================================================================
// Migration 0041: Add tags column to session_index
// =============================================================================

const MIGRATION_0041_ADD_TAGS = `
ALTER TABLE session_index ADD COLUMN tags TEXT DEFAULT '';
`;

const MIGRATION_0041_VERSION = `
INSERT OR IGNORE INTO schema_migrations (version) VALUES (41);
`;

async function applyMigration0041(db: IDatabase): Promise<void> {
  try {
    await db.execute(MIGRATION_0041_ADD_TAGS);
    logger.debug('[DB] Migration 0041: Added tags to session_index');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('duplicate column')) {
      logger.debug('[DB] Migration 0041: session_index.tags already exists, skipping');
    } else {
      throw error;
    }
  }

  await db.execute(MIGRATION_0041_VERSION);
}

// =============================================================================
// Migration 0042: Onboarding state singleton table (Phase 0.5a / IMPL-044)
// Mirrors src/db/migrations/0035_onboarding_state_up.sql (orphaned drizzle artifact;
// runner.ts numbering is independent of .sql filename sequence — see codebase note).
// =============================================================================

const MIGRATION_0042_CREATE_ONBOARDING_STATE = `
CREATE TABLE IF NOT EXISTS onboarding_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  schema_version INTEGER NOT NULL DEFAULT 1,
  state TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

const MIGRATION_0042_SEED_SINGLETON = `
INSERT OR IGNORE INTO onboarding_state (id, schema_version, state)
VALUES (1, 1, '{}');
`;

const MIGRATION_0042_VERSION = `
INSERT OR IGNORE INTO schema_migrations (version) VALUES (42);
`;

async function applyMigration0042(db: IDatabase): Promise<void> {
  const applied = await db.select<{ version: number }[]>(
    'SELECT version FROM schema_migrations WHERE version = 42',
  );
  if (applied.length > 0) return;

  await db.execute(MIGRATION_0042_CREATE_ONBOARDING_STATE);
  await db.execute(MIGRATION_0042_SEED_SINGLETON);
  await db.execute(MIGRATION_0042_VERSION);
  logger.debug('[DB] Migration 0042: Created onboarding_state singleton table');
}

// =============================================================================
// Migration 0043: Add events_jsonl_path column to cron_runs (IMPL-4)
// =============================================================================
//
// Per-run JSONL artifact path. Cron Pi executor writes every tool / text /
// thinking event emitted during a run to this file so the Run History UI can
// replay completed runs. Nullable — pre-IMPL-4 rows and runs that produced no
// events both legitimately have no file.

const MIGRATION_0043_ADD_EVENTS_PATH = `
ALTER TABLE cron_runs ADD COLUMN events_jsonl_path TEXT;
`;

const MIGRATION_0043_VERSION = `
INSERT OR IGNORE INTO schema_migrations (version) VALUES (43);
`;

async function applyMigration0043(db: IDatabase): Promise<void> {
  try {
    await db.execute(MIGRATION_0043_ADD_EVENTS_PATH);
    logger.debug('[DB] Migration 0043: Added events_jsonl_path to cron_runs');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('duplicate column')) {
      logger.debug('[DB] Migration 0043: cron_runs.events_jsonl_path already exists, skipping');
    } else {
      throw error;
    }
  }

  await db.execute(MIGRATION_0043_VERSION);
}

// =============================================================================
// Migration 0044: Fork/Merge Session Lineage (G6)
// WFS-ccw-orion-integration IMPL-007
//
// Adds parent_session_id + transaction_id to session_index and
// parent_conversation_id to conversations. ON DELETE SET NULL preserves
// forked descendants when the parent is deleted.
// =============================================================================

const MIGRATION_0044_ADD_PARENT_SESSION_ID = `
ALTER TABLE session_index ADD COLUMN parent_session_id TEXT REFERENCES session_index(id) ON DELETE SET NULL;
`;

const MIGRATION_0044_ADD_TRANSACTION_ID = `
ALTER TABLE session_index ADD COLUMN transaction_id TEXT;
`;

const MIGRATION_0044_ADD_PARENT_CONVERSATION_ID = `
ALTER TABLE conversations ADD COLUMN parent_conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL;
`;

const MIGRATION_0044_CREATE_INDEXES = `
CREATE INDEX IF NOT EXISTS idx_session_index_parent ON session_index(parent_session_id);
CREATE INDEX IF NOT EXISTS idx_session_index_txn ON session_index(transaction_id);
CREATE INDEX IF NOT EXISTS idx_conversations_parent ON conversations(parent_conversation_id);
`;

const MIGRATION_0044_VERSION = `
INSERT OR IGNORE INTO schema_migrations (version) VALUES (44);
`;

async function applyMigration0044(db: IDatabase): Promise<void> {
  const applied = await db.select<{ version: number }[]>(
    'SELECT version FROM schema_migrations WHERE version = 44',
  );
  if (applied.length > 0) return;

  // No transaction here: on the app's pooled connection, execute('BEGIN') and execute('COMMIT')
  // can land on different connections than the statements between them, which deadlocked a fresh
  // profile ("database is locked"; see executeOnOneConnection). Each ALTER commits on its own, the
  // version row is written last, and a run interrupted part-way finishes on the next launch
  // because every step below tolerates having already been applied ("duplicate column" on an
  // ALTER; IF NOT EXISTS on the indexes).
  try {
    await db.execute(MIGRATION_0044_ADD_PARENT_SESSION_ID);
    logger.debug('[DB] Migration 0044: Added parent_session_id to session_index');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.includes('duplicate column')) throw error;
    logger.debug('[DB] Migration 0044: parent_session_id already exists, skipping');
  }

  try {
    await db.execute(MIGRATION_0044_ADD_TRANSACTION_ID);
    logger.debug('[DB] Migration 0044: Added transaction_id to session_index');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.includes('duplicate column')) throw error;
    logger.debug('[DB] Migration 0044: transaction_id already exists, skipping');
  }

  try {
    await db.execute(MIGRATION_0044_ADD_PARENT_CONVERSATION_ID);
    logger.debug('[DB] Migration 0044: Added parent_conversation_id to conversations');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.includes('duplicate column')) throw error;
    logger.debug('[DB] Migration 0044: parent_conversation_id already exists, skipping');
  }

  for (const stmt of MIGRATION_0044_CREATE_INDEXES.split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)) {
    await db.execute(stmt);
  }
  logger.debug('[DB] Migration 0044: Created 3 lineage indexes');

  await db.execute(MIGRATION_0044_VERSION);
  logger.info('[migration] Applied 0044 (per-statement path): Fork/merge session lineage (G6)');
}

// =============================================================================
// Migration 0045: Agents + Task Runs (Multica Backend Port — IMPL-000)
// WFS-multica-backend-port
//
// 7 new tables (agents, para_task_runs, task_run_messages, para_task_comments,
// activity_log, mentions, autopilots), rename para_tasks.seq → entity_seq,
// 5 new para_tasks columns (global seq, assignee_type, assignee_id, identifier,
// position), 2 new session_index columns (provider, para_task_run_id),
// seq allocator trigger rendering T-{seq}, feature_agents_v2 flag seed.
//
// Slot reconciliation: plan said "0037" but runner.ts occupied 0037-0044. Next
// free slot is 0045.
// =============================================================================

// ── 0045 A: 7 new tables (split so we can log each) ─────────────────────────
const MIGRATION_0045_CREATE_AGENTS = `
CREATE TABLE IF NOT EXISTS agents (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    avatar_emoji TEXT,
    source_path TEXT NOT NULL,
    provider TEXT NOT NULL DEFAULT 'claude_sdk',
    model TEXT,
    custom_env TEXT,
    custom_args TEXT,
    mcp_config TEXT,
    max_concurrent_runs INTEGER NOT NULL DEFAULT 1,
    is_archived INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

const MIGRATION_0045_CREATE_TASK_RUNS = `
CREATE TABLE IF NOT EXISTS para_task_runs (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES para_tasks(id) ON DELETE CASCADE,
    agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE RESTRICT,
    conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
    sdk_session_id TEXT,
    work_dir TEXT,
    status TEXT NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'dispatched', 'running', 'completed', 'failed', 'cancelled')),
    source TEXT NOT NULL DEFAULT 'manual'
        CHECK (source IN ('manual', 'autopilot', 'mention', 'webhook', 'api')),
    error TEXT,
    result_json TEXT,
    dispatched_at TEXT,
    started_at TEXT,
    completed_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

const MIGRATION_0045_CREATE_TASK_RUN_MESSAGES = `
CREATE TABLE IF NOT EXISTS task_run_messages (
    id TEXT PRIMARY KEY,
    task_run_id TEXT NOT NULL REFERENCES para_task_runs(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    type TEXT NOT NULL
        CHECK (type IN ('tool_use', 'tool_result', 'thinking', 'text', 'error')),
    tool TEXT,
    input_json TEXT,
    output_json TEXT,
    content TEXT,
    is_error INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(task_run_id, seq)
);
`;

const MIGRATION_0045_CREATE_TASK_COMMENTS = `
CREATE TABLE IF NOT EXISTS para_task_comments (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES para_tasks(id) ON DELETE CASCADE,
    author_type TEXT NOT NULL CHECK (author_type IN ('user', 'agent', 'system')),
    author_id TEXT,
    body_md TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'comment'
        CHECK (kind IN ('comment', 'status_change', 'run_summary', 'system')),
    task_run_id TEXT REFERENCES para_task_runs(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

const MIGRATION_0045_CREATE_ACTIVITY_LOG = `
CREATE TABLE IF NOT EXISTS activity_log (
    id TEXT PRIMARY KEY,
    task_id TEXT REFERENCES para_tasks(id) ON DELETE CASCADE,
    actor_type TEXT NOT NULL CHECK (actor_type IN ('user', 'agent', 'system')),
    actor_id TEXT,
    action TEXT NOT NULL,
    details_json TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

const MIGRATION_0045_CREATE_MENTIONS = `
CREATE TABLE IF NOT EXISTS mentions (
    id TEXT PRIMARY KEY,
    source_type TEXT NOT NULL CHECK (source_type IN ('comment', 'task', 'run_summary')),
    source_id TEXT NOT NULL,
    mentioned_type TEXT NOT NULL CHECK (mentioned_type IN ('user', 'agent')),
    mentioned_id TEXT NOT NULL,
    is_read INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

const MIGRATION_0045_CREATE_AUTOPILOTS = `
CREATE TABLE IF NOT EXISTS autopilots (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT,
    agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    project_id TEXT,
    task_title_template TEXT NOT NULL,
    priority INTEGER NOT NULL DEFAULT 3,
    trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('schedule', 'webhook', 'mention')),
    cron_expression TEXT,
    webhook_token TEXT,
    status TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'paused', 'archived')),
    acceptance_mode TEXT NOT NULL DEFAULT 'suggest'
        CHECK (acceptance_mode IN ('suggest', 'auto')),
    last_fired_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

const MIGRATION_0045_CREATE_INDEXES = `
CREATE INDEX IF NOT EXISTS idx_agents_slug ON agents(slug);
CREATE INDEX IF NOT EXISTS idx_agents_provider ON agents(provider);
CREATE INDEX IF NOT EXISTS idx_agents_archived ON agents(is_archived);
CREATE INDEX IF NOT EXISTS idx_task_runs_task ON para_task_runs(task_id);
CREATE INDEX IF NOT EXISTS idx_task_runs_agent ON para_task_runs(agent_id);
CREATE INDEX IF NOT EXISTS idx_task_runs_status ON para_task_runs(status);
CREATE INDEX IF NOT EXISTS idx_task_runs_task_status ON para_task_runs(task_id, status);
CREATE INDEX IF NOT EXISTS idx_task_run_messages_run ON task_run_messages(task_run_id, seq);
CREATE INDEX IF NOT EXISTS idx_task_comments_task ON para_task_comments(task_id, created_at);
CREATE INDEX IF NOT EXISTS idx_activity_task ON activity_log(task_id, created_at);
CREATE INDEX IF NOT EXISTS idx_mentions_recipient ON mentions(mentioned_type, mentioned_id, is_read);
CREATE INDEX IF NOT EXISTS idx_autopilots_agent ON autopilots(agent_id);
CREATE INDEX IF NOT EXISTS idx_autopilots_status ON autopilots(status);
`;

// ── 0045 B: rename existing seq → entity_seq + restore index ────────────────
const MIGRATION_0045_DROP_OLD_SEQ_INDEX = `DROP INDEX IF EXISTS idx_para_tasks_seq;`;
const MIGRATION_0045_RENAME_SEQ = `ALTER TABLE para_tasks RENAME COLUMN seq TO entity_seq;`;
const MIGRATION_0045_ENTITY_SEQ_INDEX = `CREATE INDEX IF NOT EXISTS idx_para_tasks_entity_seq ON para_tasks(source_path, entity_seq);`;

// ── 0045 C: new para_tasks columns (global seq + polymorphic assignee) ──────
const MIGRATION_0045_ADD_GLOBAL_SEQ = `ALTER TABLE para_tasks ADD COLUMN seq INTEGER;`;
const MIGRATION_0045_ADD_ASSIGNEE_TYPE = `ALTER TABLE para_tasks ADD COLUMN assignee_type TEXT CHECK (assignee_type IN ('user', 'agent'));`;
const MIGRATION_0045_ADD_ASSIGNEE_ID = `ALTER TABLE para_tasks ADD COLUMN assignee_id TEXT;`;
const MIGRATION_0045_ADD_IDENTIFIER = `ALTER TABLE para_tasks ADD COLUMN identifier TEXT;`;
const MIGRATION_0045_ADD_POSITION = `ALTER TABLE para_tasks ADD COLUMN position TEXT;`;
const MIGRATION_0045_ASSIGNEE_POLY_INDEX = `CREATE INDEX IF NOT EXISTS idx_tasks_assignee_polymorphic ON para_tasks(assignee_type, assignee_id);`;
const MIGRATION_0045_IDENTIFIER_INDEX = `CREATE INDEX IF NOT EXISTS idx_tasks_identifier ON para_tasks(identifier);`;

// ── 0045 D: session_index additions ─────────────────────────────────────────
const MIGRATION_0045_ADD_PROVIDER = `ALTER TABLE session_index ADD COLUMN provider TEXT DEFAULT 'claude_sdk';`;
const MIGRATION_0045_ADD_TASK_RUN_ID = `ALTER TABLE session_index ADD COLUMN para_task_run_id TEXT REFERENCES para_task_runs(id) ON DELETE SET NULL;`;
const MIGRATION_0045_SESSION_INDEXES = `
CREATE INDEX IF NOT EXISTS idx_session_provider ON session_index(provider);
CREATE INDEX IF NOT EXISTS idx_session_task_run ON session_index(para_task_run_id);
`;

// ── 0045 E: seq allocator + T-{seq} identifier render trigger ───────────────
const MIGRATION_0045_ALLOCATE_TRIGGER = `
CREATE TRIGGER IF NOT EXISTS para_tasks_allocate_seq
AFTER INSERT ON para_tasks
FOR EACH ROW
WHEN NEW.seq IS NULL
BEGIN
    UPDATE para_tasks
        SET seq        = COALESCE((SELECT MAX(seq) FROM para_tasks), 0) + 1,
            identifier = 'T-' || (COALESCE((SELECT MAX(seq) FROM para_tasks), 0) + 1)
        WHERE id = NEW.id;
END;
`;

const MIGRATION_0045_RENDER_TRIGGER = `
CREATE TRIGGER IF NOT EXISTS para_tasks_render_identifier
AFTER INSERT ON para_tasks
FOR EACH ROW
WHEN NEW.seq IS NOT NULL AND NEW.identifier IS NULL
BEGIN
    UPDATE para_tasks SET identifier = 'T-' || NEW.seq WHERE id = NEW.id;
END;
`;

// ── 0045 F: feature flag seed ───────────────────────────────────────────────
const MIGRATION_0045_FEATURE_FLAG = `INSERT OR IGNORE INTO user_preferences (key, value) VALUES ('feature_agents_v2', 'false');`;

const MIGRATION_0045_VERSION = `INSERT OR IGNORE INTO schema_migrations (version) VALUES (45);`;

/**
 * Apply migration 0045. Idempotent on re-run: each DDL statement is wrapped
 * in a try/catch that swallows "duplicate column" / "already exists" errors
 * and falls through. On a fresh DB, applies the full schema. On a DB that
 * already saw 0045, no-ops.
 */
async function applyMigration0045(db: IDatabase): Promise<void> {
  const applied = await db.select<{ version: number }[]>(
    'SELECT version FROM schema_migrations WHERE version = 45',
  );
  if (applied.length > 0) return;

  // Helper: execute a DDL statement but tolerate idempotency-class errors.
  const tolerate = async (stmt: string, label: string) => {
    try {
      await db.execute(stmt);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (
        message.includes('duplicate column') ||
        message.includes('already exists') ||
        message.includes('no such column') // from a partial RENAME rerun
      ) {
        logger.debug(`[DB] Migration 0045: ${label} already applied, skipping`);
        return;
      }
      throw error;
    }
  };

  // Section A: 7 new tables
  await tolerate(MIGRATION_0045_CREATE_AGENTS, 'agents table');
  await tolerate(MIGRATION_0045_CREATE_TASK_RUNS, 'para_task_runs table');
  await tolerate(MIGRATION_0045_CREATE_TASK_RUN_MESSAGES, 'task_run_messages table');
  await tolerate(MIGRATION_0045_CREATE_TASK_COMMENTS, 'para_task_comments table');
  await tolerate(MIGRATION_0045_CREATE_ACTIVITY_LOG, 'activity_log table');
  await tolerate(MIGRATION_0045_CREATE_MENTIONS, 'mentions table');
  await tolerate(MIGRATION_0045_CREATE_AUTOPILOTS, 'autopilots table');

  for (const stmt of MIGRATION_0045_CREATE_INDEXES.split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)) {
    await db.execute(stmt);
  }
  logger.debug('[DB] Migration 0045: Created 7 new tables + 13 indexes');

  // Section B: rename per-entity seq → entity_seq.
  // The RENAME is the one non-idempotent part — we gate it on the presence of
  // the original column so a re-run (where entity_seq already exists) is safe.
  await tolerate(MIGRATION_0045_DROP_OLD_SEQ_INDEX, 'old seq index drop');
  try {
    await db.execute(MIGRATION_0045_RENAME_SEQ);
    logger.debug('[DB] Migration 0045: Renamed para_tasks.seq → entity_seq');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (
      message.includes('no such column') ||
      message.includes('duplicate column') ||
      message.includes('already exists')
    ) {
      logger.debug('[DB] Migration 0045: entity_seq already renamed, skipping');
    } else {
      throw error;
    }
  }
  await tolerate(MIGRATION_0045_ENTITY_SEQ_INDEX, 'idx_para_tasks_entity_seq');

  // Section C: new para_tasks columns
  await tolerate(MIGRATION_0045_ADD_GLOBAL_SEQ, 'para_tasks.seq (global)');
  await tolerate(MIGRATION_0045_ADD_ASSIGNEE_TYPE, 'para_tasks.assignee_type');
  await tolerate(MIGRATION_0045_ADD_ASSIGNEE_ID, 'para_tasks.assignee_id');
  await tolerate(MIGRATION_0045_ADD_IDENTIFIER, 'para_tasks.identifier');
  await tolerate(MIGRATION_0045_ADD_POSITION, 'para_tasks.position');
  await tolerate(MIGRATION_0045_ASSIGNEE_POLY_INDEX, 'idx_tasks_assignee_polymorphic');
  await tolerate(MIGRATION_0045_IDENTIFIER_INDEX, 'idx_tasks_identifier');

  // Section D: session_index additions
  await tolerate(MIGRATION_0045_ADD_PROVIDER, 'session_index.provider');
  await tolerate(MIGRATION_0045_ADD_TASK_RUN_ID, 'session_index.para_task_run_id');
  for (const stmt of MIGRATION_0045_SESSION_INDEXES.split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)) {
    await db.execute(stmt);
  }

  // Section E: triggers
  await db.execute(MIGRATION_0045_ALLOCATE_TRIGGER);
  await db.execute(MIGRATION_0045_RENDER_TRIGGER);
  logger.debug('[DB] Migration 0045: Installed seq allocator + render triggers');

  // Section F: feature flag seed
  await db.execute(MIGRATION_0045_FEATURE_FLAG);

  await db.execute(MIGRATION_0045_VERSION);
  logger.info('[migration] Applied 0045: Agents + Task Runs (Multica backend port)');
}

// =============================================================================
// Migration 0046: Multica Backend Port — Round 1 Multi-CLI Corrections
// WFS-multica-backend-port
//
// Applies the 5 Codex-anchored corrections onto the schema landed by
// migration 0045.
//
// Corrections applied:
//   C1: DROP activity_log table
//   C2: Split autopilots → autopilots + autopilot_triggers + autopilot_runs
//   C3: DROP para_tasks.position  (reuse existing sortOrder INTEGER)
//   M1: DROP session_index.para_task_run_id  (bind via para_task_runs.conversation_id)
//   M2: ADD  para_task_comments.parent_id    (schema-ready; UI flat in v1)
// =============================================================================

const MIGRATION_0046_CREATE_TRIGGERS = `
CREATE TABLE IF NOT EXISTS autopilot_triggers (
    id TEXT PRIMARY KEY,
    autopilot_id TEXT NOT NULL REFERENCES autopilots(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('schedule', 'webhook', 'mention', 'api')),
    enabled INTEGER NOT NULL DEFAULT 1,
    cron_expression TEXT,
    timezone TEXT DEFAULT 'UTC',
    next_run_at TEXT,
    webhook_token TEXT,
    label TEXT,
    last_fired_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

const MIGRATION_0046_CREATE_RUNS = `
CREATE TABLE IF NOT EXISTS autopilot_runs (
    id TEXT PRIMARY KEY,
    autopilot_id TEXT NOT NULL REFERENCES autopilots(id) ON DELETE CASCADE,
    trigger_id TEXT REFERENCES autopilot_triggers(id) ON DELETE SET NULL,
    source TEXT NOT NULL CHECK (source IN ('schedule', 'manual', 'webhook', 'api', 'mention')),
    status TEXT NOT NULL DEFAULT 'proposed'
        CHECK (status IN ('proposed', 'accepted', 'dismissed', 'auto_enqueued', 'running', 'completed', 'failed', 'skipped')),
    proposed_title TEXT NOT NULL,
    proposed_notes TEXT,
    task_id TEXT REFERENCES para_tasks(id) ON DELETE SET NULL,
    task_run_id TEXT REFERENCES para_task_runs(id) ON DELETE SET NULL,
    triggered_at TEXT NOT NULL DEFAULT (datetime('now')),
    decided_at TEXT,
    completed_at TEXT,
    error TEXT
);
`;

const MIGRATION_0046_CREATE_INDEXES = `
CREATE INDEX IF NOT EXISTS idx_task_comments_parent ON para_task_comments(parent_id);
CREATE INDEX IF NOT EXISTS idx_autopilot_triggers_autopilot ON autopilot_triggers(autopilot_id);
CREATE INDEX IF NOT EXISTS idx_autopilot_triggers_next_run ON autopilot_triggers(next_run_at) WHERE enabled = 1 AND kind = 'schedule';
CREATE INDEX IF NOT EXISTS idx_autopilot_runs_autopilot ON autopilot_runs(autopilot_id);
CREATE INDEX IF NOT EXISTS idx_autopilot_runs_status ON autopilot_runs(status);
CREATE INDEX IF NOT EXISTS idx_autopilot_runs_task ON autopilot_runs(task_id);
`;

const MIGRATION_0046_DATA_MIGRATE_TRIGGERS = `
INSERT INTO autopilot_triggers (
    id, autopilot_id, kind, enabled, cron_expression, webhook_token,
    last_fired_at, created_at, updated_at
)
SELECT
    'atrig_' || id,
    id,
    trigger_kind,
    1,
    cron_expression,
    webhook_token,
    last_fired_at,
    created_at,
    updated_at
FROM autopilots
WHERE NOT EXISTS (
    SELECT 1 FROM autopilot_triggers WHERE autopilot_id = autopilots.id
);
`;

const MIGRATION_0046_VERSION = `
INSERT OR IGNORE INTO schema_migrations (version) VALUES (46);
`;

async function applyMigration0046(db: IDatabase): Promise<void> {
  const applied = await db.select<{ version: number }[]>(
    'SELECT version FROM schema_migrations WHERE version = 46',
  );
  if (applied.length > 0) return;

  const tolerate = async (stmt: string, label: string) => {
    try {
      await db.execute(stmt);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (
        message.includes('duplicate column') ||
        message.includes('no such column') ||
        message.includes('no such table') ||
        message.includes('already exists')
      ) {
        logger.debug(`[DB] Migration 0046: ${label} already reconciled, skipping`);
        return;
      }
      throw error;
    }
  };

  // C1: Drop activity_log table (derived from para_task_runs + system comments)
  await tolerate('DROP INDEX IF EXISTS idx_activity_task;', 'C1 activity_log index');
  await tolerate('DROP TABLE IF EXISTS activity_log;', 'C1 activity_log table');

  // M2: Add para_task_comments.parent_id column
  await tolerate(
    'ALTER TABLE para_task_comments ADD COLUMN parent_id TEXT REFERENCES para_task_comments(id) ON DELETE CASCADE;',
    'M2 comments.parent_id',
  );

  // C3: Drop para_tasks.position column (reuse sortOrder)
  await tolerate('ALTER TABLE para_tasks DROP COLUMN position;', 'C3 para_tasks.position');

  // M1: Drop session_index.para_task_run_id + index
  await tolerate('DROP INDEX IF EXISTS idx_session_task_run;', 'M1 session_task_run index');
  await tolerate(
    'ALTER TABLE session_index DROP COLUMN para_task_run_id;',
    'M1 session_index.para_task_run_id',
  );

  // C2: Split autopilots — create new tables, migrate data, drop old columns
  await tolerate(MIGRATION_0046_CREATE_TRIGGERS, 'C2 autopilot_triggers table');
  await tolerate(MIGRATION_0046_CREATE_RUNS, 'C2 autopilot_runs table');

  // Data migration — only runs if there's existing autopilots data to migrate
  try {
    await db.execute(MIGRATION_0046_DATA_MIGRATE_TRIGGERS);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // If trigger_kind column already dropped (re-run), skip silently
    if (!message.includes('no such column')) throw error;
    logger.debug('[DB] Migration 0046: data migration already complete, skipping');
  }

  await tolerate('ALTER TABLE autopilots DROP COLUMN trigger_kind;', 'C2 autopilots.trigger_kind');
  await tolerate(
    'ALTER TABLE autopilots DROP COLUMN cron_expression;',
    'C2 autopilots.cron_expression',
  );
  await tolerate(
    'ALTER TABLE autopilots DROP COLUMN webhook_token;',
    'C2 autopilots.webhook_token',
  );
  await tolerate(
    'ALTER TABLE autopilots DROP COLUMN last_fired_at;',
    'C2 autopilots.last_fired_at',
  );
  await tolerate(
    "ALTER TABLE autopilots ADD COLUMN concurrency_policy TEXT NOT NULL DEFAULT 'skip' CHECK (concurrency_policy IN ('skip', 'queue', 'replace'));",
    'C2 autopilots.concurrency_policy',
  );

  // Indexes
  for (const stmt of MIGRATION_0046_CREATE_INDEXES.split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)) {
    await db.execute(stmt);
  }

  await db.execute(MIGRATION_0046_VERSION);
  logger.info('[migration] Applied 0046: Multica Round 1 corrections (C1+C2+C3+M1+M2)');
}

// =============================================================================
// Migration 0047 — Flip feature_agents_v2 default ON (IMPL-011 exit gate)
// =============================================================================

async function applyMigration0047(db: IDatabase): Promise<void> {
  const applied = await db.select<{ version: number }[]>(
    'SELECT version FROM schema_migrations WHERE version = 47',
  );
  if (applied.length > 0) return;

  // Flip only the canonical 'false' → 'true'. Don't clobber installs that
  // set a non-canonical value (tests, manual overrides).
  await db.execute(
    "UPDATE user_preferences SET value = 'true' WHERE key = 'feature_agents_v2' AND value = 'false';",
  );
  // Defensive: seed if 0045's seed was somehow skipped.
  await db.execute(
    "INSERT OR IGNORE INTO user_preferences (key, value) VALUES ('feature_agents_v2', 'true');",
  );
  await db.execute('INSERT OR IGNORE INTO schema_migrations (version) VALUES (47);');
  logger.info('[migration] Applied 0047: feature_agents_v2 default → true');
}

// =============================================================================
// Migration 0048 — cron_telemetry (ambient-cost telemetry table)
//   WFS-bg-services-consolidation-2026-05-01, IMPL-011.
//
// Wiring note: the 0048 + 0049 .sql pairs shipped (2026-05-12 / 2026-05-19)
// before F-005's 0050 + 0051, but the runner wiring for both was deferred and
// then missed — leaving a gap at 48/49 in this chain. cron_telemetry is
// created NOWHERE else: it is absent from the sql.ts baseline snapshot and no
// Rust code issues a CREATE for it (cron_service.rs only INSERTs, silently
// no-opping on "no such table"). Without this function the per-stage ambient-
// cost telemetry the table powers is permanently empty. See applyMigrations()
// for the backfill guard that re-runs this on installs already at version 51.
// =============================================================================

async function applyMigration0048(db: IDatabase): Promise<void> {
  const applied = await db.select<{ version: number }[]>(
    'SELECT version FROM schema_migrations WHERE version = 48',
  );
  if (applied.length > 0) return;

  await db.execute(`
    CREATE TABLE IF NOT EXISTS cron_telemetry (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      stage         TEXT    NOT NULL,
      model         TEXT    NOT NULL DEFAULT '',
      fallback_used INTEGER NOT NULL DEFAULT 0,
      tokens_in     INTEGER NOT NULL DEFAULT 0,
      tokens_out    INTEGER NOT NULL DEFAULT 0,
      cost_usd      REAL    NOT NULL DEFAULT 0,
      duration_ms   INTEGER NOT NULL DEFAULT 0,
      started_at    TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);
  await db.execute(
    'CREATE INDEX IF NOT EXISTS idx_cron_telemetry_stage_started ON cron_telemetry(stage, started_at);',
  );
  await db.execute('INSERT OR IGNORE INTO schema_migrations (version) VALUES (48);');
  logger.info('[migration] Applied 0048: cron_telemetry table');
}

// =============================================================================
// Migration 0049 — credential_audit_log (BYOK credential mutation audit log)
//   PLAN-byok-credentials-2026-05-19, phase3-cost-safety, VAL-032.
//
// credential_audit_log is ALSO created defensively at runtime by the Rust
// path src-tauri/src/credentials/audit.rs::ensure_table — a CREATE TABLE IF
// NOT EXISTS run on every credential read/write so a mutation made before
// this runner reaches 0049 still has somewhere to land. This function is the
// canonical schema-of-record + version stamp; the DDL below is byte-identical
// to ensure_table, so whichever path runs first wins and the other is a
// harmless no-op. It is wired here (not left descriptive-only) so the
// schema_migrations chain has no gap at 49 — that gap is exactly what let
// 0048 above go un-wired and undetected.
// =============================================================================

async function applyMigration0049(db: IDatabase): Promise<void> {
  const applied = await db.select<{ version: number }[]>(
    'SELECT version FROM schema_migrations WHERE version = 49',
  );
  if (applied.length > 0) return;

  await db.execute(`
    CREATE TABLE IF NOT EXISTS credential_audit_log (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp     TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
      firebase_uid  TEXT,
      provider      TEXT    NOT NULL,
      action        TEXT    NOT NULL CHECK (action IN ('set', 'delete', 'verify')),
      success       INTEGER NOT NULL
    );
  `);
  await db.execute(
    'CREATE INDEX IF NOT EXISTS idx_credential_audit_log_timestamp ON credential_audit_log(timestamp);',
  );
  await db.execute('INSERT OR IGNORE INTO schema_migrations (version) VALUES (49);');
  logger.info('[migration] Applied 0049: credential_audit_log table');
}

// =============================================================================
// Migration 0050 — Re-flip feature_agents_v2 ON (F-005 Phase 1 — Workflow A re-enable)
// =============================================================================

async function applyMigration0050(db: IDatabase): Promise<void> {
  const applied = await db.select<{ version: number }[]>(
    'SELECT version FROM schema_migrations WHERE version = 50',
  );
  if (applied.length > 0) return;

  // Re-flip only the canonical 'false' → 'true'. The guarded WHERE clause
  // means we never clobber a user who explicitly disabled the flag.
  await db.execute(
    "UPDATE user_preferences SET value = 'true' WHERE key = 'feature_agents_v2' AND value = 'false';",
  );
  // Defensive: seed if the 0045 seed was somehow skipped on this install.
  await db.execute(
    "INSERT OR IGNORE INTO user_preferences (key, value) VALUES ('feature_agents_v2', 'true');",
  );
  await db.execute('INSERT OR IGNORE INTO schema_migrations (version) VALUES (50);');
  logger.info('[migration] Applied 0050: feature_agents_v2 re-enabled (F-005 Phase 1)');
}

// =============================================================================
// Migration 0051 — Archive columns + C2 autopilot-pipeline extension
//   (F-005 PARA 4th Cornerstone — Archive; absorbed WFS-archive-system::IMPL-001)
//
// Part A — session archive (T2 mitigation):
//   Adds is_archived/archived_at to session_index AND conversations. The
//   SessionType enum is UNCHANGED — is_archived is orthogonal to type. The
//   dual-table invariant (orion-session-tables.md) means BOTH tables carry
//   the columns and a session-archive write updates both transactionally.
//
// Part B — C2 auto-archive routing (Consolidated Constraint #8):
//   Auto-archive does NOT get any standalone rule/candidate tables — it routes
//   entirely through the canonical autopilot pipeline. An auto-archive "rule"
//   is an `autopilots` row with kind='archive'; a "stale candidate" is an
//   `autopilot_runs` row with status='proposed' and archive_entity_* populated.
//   This migration adds the small archive-specific extension columns so those
//   rows are representable.
//
//   agent_id / task_title_template NOT-NULL RELAXATION — DECISION:
//   The `autopilots` table requires agent_id (NOT NULL, FK→agents CASCADE) and
//   task_title_template (NOT NULL). An archive rule has neither. SQLite cannot
//   ALTER COLUMN to drop a NOT NULL constraint — doing so would require a full
//   `autopilots` table rebuild (CREATE new / copy / drop / rename), which would
//   have to faithfully recreate the FK, both indexes, and the status/
//   concurrency_policy CHECK constraints, risking corruption of existing
//   autopilot rows. That is the HIGHEST blast-radius option.
//
//   Instead we take the LOWER blast-radius path: seed ONE sentinel system-agent
//   row (`agent_system_archive`) and use a fixed sentinel template string for
//   archive-rule rows. The existing `autopilots` schema is left COMPLETELY
//   unchanged — no table rebuild, FK satisfied by the sentinel row, all CHECK
//   constraints and the assert_auto_opt_in gate intact. archive.rs writes
//   archive rules with agent_id='agent_system_archive' +
//   task_title_template='[archive-rule]'.
// =============================================================================

/**
 * Sentinel agent id used by archive-rule autopilots rows (see decision above).
 *
 * KEEP IN SYNC with the same constant in two other places:
 *   - `src-tauri/src/commands/archive.rs` (`const ARCHIVE_SENTINEL_AGENT_ID`)
 *   - `src/db/migrations/0051_archive_columns_up.sql` (the `INSERT OR IGNORE
 *     INTO agents` literal)
 * There is no shared constant mechanism across the Rust ⇄ TS boundary.
 */
const ARCHIVE_SENTINEL_AGENT_ID = 'agent_system_archive';

/**
 * Apply one idempotent `ALTER TABLE ... ADD COLUMN` statement, swallowing the
 * "duplicate column" error so re-runs are safe (mirrors applyMigration0041).
 */
async function addColumnIfMissing(db: IDatabase, sql: string, label: string): Promise<void> {
  try {
    await db.execute(sql);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('duplicate column') || message.includes('duplicate column name')) {
      logger.debug(`[DB] Migration 0051: ${label} already exists, skipping`);
    } else {
      throw error;
    }
  }
}

async function applyMigration0051(db: IDatabase): Promise<void> {
  const applied = await db.select<{ version: number }[]>(
    'SELECT version FROM schema_migrations WHERE version = 51',
  );
  if (applied.length > 0) return;

  // --- Part A: session archive columns (T2 mitigation) -----------------------
  await addColumnIfMissing(
    db,
    'ALTER TABLE session_index ADD COLUMN is_archived INTEGER NOT NULL DEFAULT 0;',
    'session_index.is_archived',
  );
  await addColumnIfMissing(
    db,
    'ALTER TABLE session_index ADD COLUMN archived_at TEXT;',
    'session_index.archived_at',
  );
  await addColumnIfMissing(
    db,
    'ALTER TABLE conversations ADD COLUMN is_archived INTEGER NOT NULL DEFAULT 0;',
    'conversations.is_archived',
  );
  await addColumnIfMissing(
    db,
    'ALTER TABLE conversations ADD COLUMN archived_at TEXT;',
    'conversations.archived_at',
  );
  // Partial index — only the (small) archived set is indexed.
  await db.execute(
    'CREATE INDEX IF NOT EXISTS idx_session_index_is_archived ON session_index(is_archived) WHERE is_archived = 1;',
  );

  // --- Part B: C2 autopilot-pipeline extension -------------------------------
  // Discriminator: 'task' (existing autopilots) vs 'archive' (auto-archive rules).
  await addColumnIfMissing(
    db,
    "ALTER TABLE autopilots ADD COLUMN kind TEXT NOT NULL DEFAULT 'task';",
    'autopilots.kind',
  );
  // Archive-rule config (NULL for kind='task' rows).
  await addColumnIfMissing(
    db,
    'ALTER TABLE autopilots ADD COLUMN archive_category TEXT;',
    'autopilots.archive_category',
  );
  await addColumnIfMissing(
    db,
    'ALTER TABLE autopilots ADD COLUMN archive_days_idle INTEGER;',
    'autopilots.archive_days_idle',
  );
  // Archive-candidate fields on autopilot_runs (NULL for task-centric runs).
  await addColumnIfMissing(
    db,
    'ALTER TABLE autopilot_runs ADD COLUMN archive_entity_id TEXT;',
    'autopilot_runs.archive_entity_id',
  );
  await addColumnIfMissing(
    db,
    'ALTER TABLE autopilot_runs ADD COLUMN archive_entity_type TEXT;',
    'autopilot_runs.archive_entity_type',
  );
  await addColumnIfMissing(
    db,
    'ALTER TABLE autopilot_runs ADD COLUMN archive_reason TEXT;',
    'autopilot_runs.archive_reason',
  );

  // Sentinel system-agent — satisfies the autopilots.agent_id NOT-NULL FK for
  // archive-rule rows without a table rebuild (see decision in the header).
  // INSERT OR IGNORE so re-runs and a real backfilled agent of the same id
  // never collide. source_path is a synthetic marker — this agent has no
  // markdown file and is never dispatched.
  await db.execute(
    `INSERT OR IGNORE INTO agents (id, name, slug, description, source_path, provider)
     VALUES ('${ARCHIVE_SENTINEL_AGENT_ID}', 'Archive (system)', 'system-archive',
             'System sentinel agent for auto-archive rules. Not dispatchable.',
             '<system>/archive', 'claude_sdk');`,
  );

  await db.execute('INSERT OR IGNORE INTO schema_migrations (version) VALUES (51);');
  logger.info(
    '[migration] Applied 0051: archive columns (session_index, conversations) + C2 autopilot extension',
  );
}

async function applyMigration0052(db: IDatabase): Promise<void> {
  const applied = await db.select<{ version: number }[]>(
    'SELECT version FROM schema_migrations WHERE version = 52',
  );
  if (applied.length > 0) return;

  // Agent visibility — controls which surfaces an agent appears on:
  //   'chat'     → pickable in the chat agent-prefix picker only
  //   'subagent' → dispatchable as a subagent (Agent/Task, spawn_subagent) only
  //   'both'     → both surfaces
  //
  // DERIVED column (D7): config.yaml is the source of truth. initLoader
  // re-derives this on every reconcile via resolveVisibility(). The DEFAULT
  // 'both' is the safe permissive fallback for any row written outside the
  // initLoader path (e.g. the sentinel system-agent from 0051).
  await addColumnIfMissing(
    db,
    "ALTER TABLE agents ADD COLUMN visibility TEXT NOT NULL DEFAULT 'both';",
    'agents.visibility',
  );

  await db.execute('INSERT OR IGNORE INTO schema_migrations (version) VALUES (52);');
  logger.info('[migration] Applied 0052: agents.visibility column');
}

async function applyMigration0053(db: IDatabase): Promise<void> {
  const applied = await db.select<{ version: number }[]>(
    'SELECT version FROM schema_migrations WHERE version = 53',
  );
  if (applied.length > 0) return;

  // Track C1 multi-canvas (2026-06-01) — adds a nullable `canvases` JSON column
  // to canvas_state holding CanvasInstance[] (the multi-canvas source of truth).
  //
  // ADDITIVE + NULLABLE: existing single-canvas rows have canvases = NULL. The
  // load path (canvas-persistence.ts / switchCanvasSession) migrates them by
  // synthesizing one Canvas 1 from the legacy single-canvas columns (open_tabs,
  // active_tab_id, mode, active_file_path, widget_spec, widget_title), so no
  // user loses artifacts on upgrade. The legacy columns are STILL written from
  // the active canvas for downgrade safety.
  await addColumnIfMissing(
    db,
    'ALTER TABLE canvas_state ADD COLUMN canvases TEXT;',
    'canvas_state.canvases',
  );

  await db.execute('INSERT OR IGNORE INTO schema_migrations (version) VALUES (53);');
  logger.info('[migration] Applied 0053: canvas_state.canvases column');
}

// =============================================================================
// Migration 0054: PARA entity `path` re-value FILE -> DIR
// =============================================================================
//
// Chained in applyMigrations(), which calls applyMigration0054() after
// applyMigration0053().
//
// WHAT: `para_projects.path` (and its siblings `para_areas.path`,
// `para_resources.path`) historically stored the manifest FILE path of an
// entity bundle (legacy `<dir>/_meta.yaml`). The 1a write path
// (src/lib/para/create-project.ts) now persists the bundle DIRECTORY (`<dir>`).
// This migration re-values existing FILE paths to DIR so the UNIQUE `path`
// column becomes uniform.
//
// SCOPE (verified against the live profile DB, read-only census 2026-06-17):
//   - para_projects   29 rows, 25 FILE-suffixed -> MIGRATE
//   - para_areas       9 rows,  9 FILE-suffixed -> MIGRATE
//   - para_resources  14 rows, 13 FILE-suffixed -> MIGRATE
//   - para_contacts    0 FILE-suffixed -> EXCLUDED (path IS the file, e.g.
//                       firstname-lastname.yaml — NOT a manifest-bundle dir)
//   - para_inbox_items 0 FILE-suffixed -> EXCLUDED (individual file, not a bundle)
//
// TRANSFORM: a pure path-STRING transform mirroring getProjectDir() in
// src/lib/para/project-path.ts EXACTLY — strip a trailing `/_meta.yaml` or
// `/index.md` (POSIX `/` or Windows `\` separator); leave an already-directory
// path unchanged (IDEMPOTENT). It NEVER consults the filesystem (so an ORPHAN
// row whose manifest is gone is still re-valued) and touches ONLY the `path`
// column, NEVER `id` (zero id corruption).
//
// UNIQUE(path): after the transform paths are dirs. The guarded UPDATEs only
// re-value rows that still carry a FILE suffix; a hypothetical collision (two
// FILE rows under the same dir) would surface as a UNIQUE-constraint error on
// the UPDATE rather than silent data loss.

const PARA_PATH_MIGRATED_TABLES = ['para_projects', 'para_areas', 'para_resources'] as const;

// The four FILE suffixes getProjectDir() strips, longest-first is irrelevant
// here because each is matched by an exact LIKE + stripped by its exact length.
const PARA_PATH_FILE_SUFFIXES = ['/_meta.yaml', '\\_meta.yaml', '/index.md', '\\index.md'] as const;

/**
 * Runs in the migration chain (applyMigrations() calls it). Re-values the
 * UNIQUE `path` column FILE->DIR for every legacy row in the three PARA entity
 * tables that use the manifest-bundle convention. EXPORTED so the round-trip
 * fixture test can import it directly.
 */
export async function applyMigration0054(db: IDatabase): Promise<void> {
  const applied = await db.select<{ version: number }[]>(
    'SELECT version FROM schema_migrations WHERE version = 54',
  );
  if (applied.length > 0) return;

  // Pre-image backup so DOWN is a FAITHFUL inverse: it records (table, id,
  // old FILE path) for every row about to be re-valued. DOWN restores `path`
  // from this snapshot keyed by id, then drops the table — so an already-dir
  // row (never snapshotted) is left untouched on rollback, and a future
  // `index.md` row is restored to `index.md` (not blindly to `_meta.yaml`).
  await db.execute(
    `CREATE TABLE IF NOT EXISTS _migration_0054_path_backup (
       entity_table TEXT NOT NULL,
       id TEXT NOT NULL,
       old_path TEXT NOT NULL,
       PRIMARY KEY (entity_table, id)
     );`,
  );

  for (const table of PARA_PATH_MIGRATED_TABLES) {
    for (const suffix of PARA_PATH_FILE_SUFFIXES) {
      // Snapshot the pre-image of the rows this suffix-pass will change.
      // EXACT tail match (NOT LIKE — `_` in `_meta.yaml` is a LIKE wildcard
      // that would over-match). `substr(path, -N) = ?` compares the last N
      // chars to the literal suffix.
      await db.execute(
        `INSERT OR IGNORE INTO _migration_0054_path_backup (entity_table, id, old_path)
         SELECT '${table}', id, path FROM ${table}
          WHERE substr(path, -${suffix.length}) = ?`,
        [suffix],
      );
      // Re-value: strip exactly the suffix length, touching ONLY `path`, never
      // `id` (zero id corruption). Already-dir rows are skipped -> idempotent.
      await db.execute(
        `UPDATE ${table}
            SET path = substr(path, 1, length(path) - ${suffix.length})
          WHERE substr(path, -${suffix.length}) = ?`,
        [suffix],
      );
    }
  }

  await db.execute('INSERT OR IGNORE INTO schema_migrations (version) VALUES (54);');
  logger.info(
    '[migration] Applied 0054: PARA entity path FILE->DIR (para_projects, para_areas, para_resources)',
  );
}

// =============================================================================
// Migration 0055: PARA entity status-change audit triggers
// =============================================================================
//
// WHAT: three AFTER-UPDATE-OF-status triggers (one per PARA entity table —
// para_projects, para_areas, para_resources) that INSERT a `status_change` row
// into `entity_changes` whenever a row's `status` actually changes.
//
// WHY: a regression mass-archived projects/areas via a raw-SQL
// `UPDATE para_* SET status='archived'` that bypassed EVERY app code path and
// left NO audit trail. The app's Rust `handle_archive_entity` writes an
// `entity_changes` row, but raw SQL (and, until DELIVERABLE 2, the CLI archive
// path) does not. A DB trigger fires for ALL connections — including a raw
// `sqlite3` shell or an external tool — so ANY future status drift leaves a
// traceable fingerprint.
//
// DOUBLE-AUDIT (intentional): an app-side archive now produces BOTH a
// `source='system'` row (from the Rust path) AND a `source='db_trigger'` row
// (from this trigger). The distinct `source` values keep them distinguishable.
// A raw-SQL / external write produces ONLY the `db_trigger` row — that lone row
// IS the drift fingerprint.
//
// SCHEMA NOTE: the trigger's ON-table (para_*) exists by migration 0055. The
// INSERT target (`entity_changes`) is created by the Rust init path
// (src-tauri/src/memory/schema.rs) and resolved at trigger-FIRE time, not at
// CREATE-TRIGGER time — SQLite does not require the inserted-into table to
// exist when the trigger is defined. In the live runtime the table always
// pre-exists; tests create it explicitly.
//
// entity_type literals match the entity_changes convention used by the Rust
// writer: 'project' / 'area' / 'resource'.
//
// id = lower(hex(randomblob(16))) — a 32-char hex string, the same shape the
// Rust writer uses (uuid-without-dashes); generated inside the trigger so every
// row is unique with zero app involvement.
//
// CREATE TRIGGER IF NOT EXISTS keeps this idempotent / safe to re-run.

const MIGRATION_0055_TRIGGER_PROJECTS = `
CREATE TRIGGER IF NOT EXISTS trg_para_projects_status_audit
AFTER UPDATE OF status ON para_projects
FOR EACH ROW
WHEN old.status IS NOT new.status
BEGIN
  INSERT INTO entity_changes (
    id, entity_id, entity_type, field_name, old_value, new_value,
    change_type, detected_at, source, conversation_id
  ) VALUES (
    lower(hex(randomblob(16))), new.id, 'project', 'status', old.status, new.status,
    'status_change', datetime('now'), 'db_trigger', NULL
  );
END;
`;

const MIGRATION_0055_TRIGGER_AREAS = `
CREATE TRIGGER IF NOT EXISTS trg_para_areas_status_audit
AFTER UPDATE OF status ON para_areas
FOR EACH ROW
WHEN old.status IS NOT new.status
BEGIN
  INSERT INTO entity_changes (
    id, entity_id, entity_type, field_name, old_value, new_value,
    change_type, detected_at, source, conversation_id
  ) VALUES (
    lower(hex(randomblob(16))), new.id, 'area', 'status', old.status, new.status,
    'status_change', datetime('now'), 'db_trigger', NULL
  );
END;
`;

const MIGRATION_0055_TRIGGER_RESOURCES = `
CREATE TRIGGER IF NOT EXISTS trg_para_resources_status_audit
AFTER UPDATE OF status ON para_resources
FOR EACH ROW
WHEN old.status IS NOT new.status
BEGIN
  INSERT INTO entity_changes (
    id, entity_id, entity_type, field_name, old_value, new_value,
    change_type, detected_at, source, conversation_id
  ) VALUES (
    lower(hex(randomblob(16))), new.id, 'resource', 'status', old.status, new.status,
    'status_change', datetime('now'), 'db_trigger', NULL
  );
END;
`;

/**
 * Migration 0055: status-change audit triggers on the three PARA entity tables.
 * Idempotent (CREATE TRIGGER IF NOT EXISTS + INSERT OR IGNORE version stamp).
 * EXPORTED so the round-trip migration test can import it directly.
 */
export async function applyMigration0055(db: IDatabase): Promise<void> {
  const applied = await db.select<{ version: number }[]>(
    'SELECT version FROM schema_migrations WHERE version = 55',
  );
  if (applied.length > 0) return;

  await db.execute(MIGRATION_0055_TRIGGER_PROJECTS);
  await db.execute(MIGRATION_0055_TRIGGER_AREAS);
  await db.execute(MIGRATION_0055_TRIGGER_RESOURCES);

  await db.execute('INSERT OR IGNORE INTO schema_migrations (version) VALUES (55);');
  logger.info(
    '[migration] Applied 0055: PARA status-change audit triggers (para_projects, para_areas, para_resources)',
  );
}

// Migration 0056 — social publishing MIRROR tables
//   PLAN-social-publishing-2026-06-20.
//
// The local SQLite is a status/edit/cancel MIRROR of vendor-queued posts — NOT
// the delivery source of truth. The vendor queue owns delivery; these tables
// let the app list, edit, and cancel scheduled posts and surface a derived
// index of a profile's linked accounts without round-tripping the vendor on
// every read.
//
//   social_scheduled_posts    — one row per queued/draft post; `vendor_job_id`
//                                links to the vendor's queued item, `status`
//                                mirrors the vendor lifecycle.
//   social_connected_accounts — derived index of linked accounts per profile.
//
// Additive + idempotent: two CREATE TABLE IF NOT EXISTS + indexes, gated on the
// version-56 stamp.
// =============================================================================

async function applyMigration0056(db: IDatabase): Promise<void> {
  const applied = await db.select<{ version: number }[]>(
    'SELECT version FROM schema_migrations WHERE version = 56',
  );
  if (applied.length > 0) return;

  await db.execute(`
    CREATE TABLE IF NOT EXISTS social_scheduled_posts (
      id            TEXT PRIMARY KEY,
      platforms     TEXT NOT NULL DEFAULT '[]',
      content       TEXT NOT NULL DEFAULT '',
      scheduled_at  TEXT,
      vendor_job_id TEXT,
      status        TEXT NOT NULL DEFAULT 'draft',
      provider_slug TEXT,
      firebase_uid  TEXT,
      created_at    TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  await db.execute(
    'CREATE INDEX IF NOT EXISTS idx_social_posts_status ON social_scheduled_posts(status);',
  );
  await db.execute(
    'CREATE INDEX IF NOT EXISTS idx_social_posts_scheduled ON social_scheduled_posts(scheduled_at);',
  );
  await db.execute(
    'CREATE INDEX IF NOT EXISTS idx_social_posts_uid ON social_scheduled_posts(firebase_uid);',
  );
  await db.execute(
    'CREATE INDEX IF NOT EXISTS idx_social_posts_vendor_job ON social_scheduled_posts(vendor_job_id);',
  );

  await db.execute(`
    CREATE TABLE IF NOT EXISTS social_connected_accounts (
      id              TEXT PRIMARY KEY,
      platform        TEXT NOT NULL,
      account_handle  TEXT,
      vendor_username TEXT,
      firebase_uid    TEXT,
      connected_at    TEXT NOT NULL DEFAULT (datetime('now')),
      status          TEXT NOT NULL DEFAULT 'connected'
    );
  `);
  await db.execute(
    'CREATE INDEX IF NOT EXISTS idx_social_accounts_platform ON social_connected_accounts(platform);',
  );
  await db.execute(
    'CREATE INDEX IF NOT EXISTS idx_social_accounts_uid ON social_connected_accounts(firebase_uid);',
  );

  await db.execute('INSERT OR IGNORE INTO schema_migrations (version) VALUES (56);');
  logger.info(
    '[migration] Applied 0056: social publishing mirror tables (social_scheduled_posts, social_connected_accounts)',
  );
}

// =============================================================================
// Migration 0057: re-sweep legacy task statuses -> canonical + para_tasks audit
// =============================================================================
//
// WHAT: (1) re-applies migration 0034's EXACT legacy->canonical task-status
// mapping to any para_tasks rows that regrew legacy values after 0034 ran
// (onboarding.ts re-seeded 'registered'/'completed' on every fresh install /
// content-version bump until the write-guard landed alongside this migration);
// (2) adds an AFTER-UPDATE-OF-status audit trigger on para_tasks — migration
// 0055 covered the three PARA *entity* tables but NOT para_tasks, so task-status
// drift had no DB-level fingerprint.
//
// WHY (re-sweep): the canonical 5 (todo|queued|in_progress|done|blocked) are the
// DB $type + the entire frontend vocabulary. Legacy rows (registered/planned/
// executing/paused/failed/completed) mis-count as open and silently break
// status readers. The write-guard (onboarding.ts + the Zod enum) stops NEW
// legacy writes; this migration heals the rows already on disk.
//
// FORENSIC BACKUP: every pre-sweep status is snapshotted into
// _migration_0057_status_backup BEFORE the UPDATEs (mirrors 0054's
// _migration_0054_path_backup) so the artifact DOWN is a faithful inverse — the
// UP is lossy (registered+planned collapse to todo; paused+failed to blocked).
//
// MAPPING (verbatim from migration 0034 — test-pinned by
// tests/integration/sidecar/status-migration.spec.ts): registered/planned->todo,
// executing->in_progress, paused/failed->blocked, completed->done, queued
// unchanged.

const MIGRATION_0057_BACKUP_TABLE = `
CREATE TABLE IF NOT EXISTS _migration_0057_status_backup (
  task_id TEXT PRIMARY KEY,
  old_status TEXT NOT NULL
);
`;

const MIGRATION_0057_BACKUP_INSERT = `
INSERT OR IGNORE INTO _migration_0057_status_backup (task_id, old_status)
SELECT id, status FROM para_tasks
 WHERE status IN ('registered','planned','executing','paused','failed','completed');
`;

// The re-sweep UPDATEs mirror migration 0034 EXACTLY (paused+failed combined).
const MIGRATION_0057_RESWEEP = [
  `UPDATE para_tasks SET status = 'todo' WHERE status = 'registered';`,
  `UPDATE para_tasks SET status = 'todo' WHERE status = 'planned';`,
  `UPDATE para_tasks SET status = 'in_progress' WHERE status = 'executing';`,
  `UPDATE para_tasks SET status = 'blocked' WHERE status IN ('paused', 'failed');`,
  `UPDATE para_tasks SET status = 'done' WHERE status = 'completed';`,
];

// Symmetric to the 0055 entity-table triggers; entity_type 'task'.
const MIGRATION_0057_TRIGGER_TASKS = `
CREATE TRIGGER IF NOT EXISTS trg_para_tasks_status_audit
AFTER UPDATE OF status ON para_tasks
FOR EACH ROW
WHEN old.status IS NOT new.status
BEGIN
  INSERT INTO entity_changes (
    id, entity_id, entity_type, field_name, old_value, new_value,
    change_type, detected_at, source, conversation_id
  ) VALUES (
    lower(hex(randomblob(16))), new.id, 'task', 'status', old.status, new.status,
    'status_change', datetime('now'), 'db_trigger', NULL
  );
END;
`;

/**
 * Migration 0057: re-sweep legacy task statuses to canonical (0034's mapping,
 * with a forensic backup) + a para_tasks status-change audit trigger.
 * Idempotent (version guard + CREATE TRIGGER IF NOT EXISTS + INSERT OR IGNORE).
 * EXPORTED so the round-trip migration test can import it directly.
 */
export async function applyMigration0057(db: IDatabase): Promise<void> {
  const applied = await db.select<{ version: number }[]>(
    'SELECT version FROM schema_migrations WHERE version = 57',
  );
  if (applied.length > 0) return;

  // Snapshot pre-sweep statuses BEFORE re-valuing (faithful DOWN inverse).
  await db.execute(MIGRATION_0057_BACKUP_TABLE);
  await db.execute(MIGRATION_0057_BACKUP_INSERT);

  // Re-sweep legacy -> canonical (verbatim 0034 mapping).
  for (const stmt of MIGRATION_0057_RESWEEP) {
    await db.execute(stmt);
  }

  // para_tasks status-change audit trigger (0055 covered entity tables only).
  await db.execute(MIGRATION_0057_TRIGGER_TASKS);

  await db.execute('INSERT OR IGNORE INTO schema_migrations (version) VALUES (57);');
  logger.info(
    '[migration] Applied 0057: re-swept legacy task statuses -> canonical + para_tasks status audit trigger',
  );
}

// =============================================================================
// Migration 0058: dream-cycle verdict cache
// =============================================================================
//
// Cheap significance verdicts are cached by journal file path + content hash so
// rerunning the dream-cycle on unchanged journal days makes zero model calls.
// Edited days get a new hash and are rescored.

export async function applyMigration0058(db: IDatabase): Promise<void> {
  const applied = await db.select<{ version: number }[]>(
    'SELECT version FROM schema_migrations WHERE version = 58',
  );
  if (applied.length > 0) return;

  await db.execute(`
    CREATE TABLE IF NOT EXISTS dream_verdicts (
      id           TEXT PRIMARY KEY,
      file_path    TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      verdict      TEXT NOT NULL CHECK (verdict IN ('worth', 'routine')),
      reason       TEXT NOT NULL DEFAULT '',
      model        TEXT,
      scored_at    TEXT NOT NULL,
      cost_usd     REAL NOT NULL DEFAULT 0,
      created_at   TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at   TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(file_path, content_hash)
    );
  `);
  await db.execute(
    'CREATE INDEX IF NOT EXISTS idx_dream_verdicts_file ON dream_verdicts(file_path);',
  );
  await db.execute(
    'CREATE INDEX IF NOT EXISTS idx_dream_verdicts_verdict ON dream_verdicts(verdict);',
  );
  await db.execute(
    'CREATE INDEX IF NOT EXISTS idx_dream_verdicts_scored ON dream_verdicts(scored_at);',
  );
  await db.execute('INSERT OR IGNORE INTO schema_migrations (version) VALUES (58);');
  logger.info('[migration] Applied 0058: dream-cycle verdict cache (dream_verdicts)');
}

// =============================================================================
// Migration 0059: derived MCP servers index
// =============================================================================
//
// Rebuildable mirror of installed MCP server config. `.mcp.json` remains the
// source of truth; the sidecar boot/auth-change reconciler repopulates this
// table from normalized persisted config. Probe fields are intentionally nullable
// until the Wave 3 health framework writes them.

export async function applyMigration0059(db: IDatabase): Promise<void> {
  const applied = await db.select<{ version: number }[]>(
    'SELECT version FROM schema_migrations WHERE version = 59',
  );
  if (applied.length > 0) return;

  await db.execute(`
    CREATE TABLE IF NOT EXISTS mcp_servers_index (
      slug          TEXT PRIMARY KEY,
      source        TEXT NOT NULL,
      transport     TEXT NOT NULL,
      auth_class    TEXT NOT NULL,
      added_via     TEXT NOT NULL DEFAULT 'config',
      added_at      TEXT NOT NULL DEFAULT (datetime('now')),
      last_probe_at TEXT,
      health_status TEXT,
      health_reason TEXT,
      auth_state TEXT,
      last_successful_tools_at TEXT,
      tool_count INTEGER NOT NULL DEFAULT 0,
      tools_json TEXT,
      probe_error_code TEXT
    );
  `);
  await db.execute(
    'CREATE INDEX IF NOT EXISTS idx_mcp_servers_index_source ON mcp_servers_index(source);',
  );
  await db.execute(
    'CREATE INDEX IF NOT EXISTS idx_mcp_servers_index_transport ON mcp_servers_index(transport);',
  );
  await db.execute(
    'CREATE INDEX IF NOT EXISTS idx_mcp_servers_index_auth ON mcp_servers_index(auth_class);',
  );
  await db.execute(
    'CREATE INDEX IF NOT EXISTS idx_mcp_servers_index_health ON mcp_servers_index(health_status);',
  );
  await db.execute('INSERT OR IGNORE INTO schema_migrations (version) VALUES (59);');
  logger.info('[migration] Applied 0059: derived MCP servers index (mcp_servers_index)');
}

// =============================================================================
// Migration 0060: access profiles and authoritative tool grants
// =============================================================================

export async function applyMigration0060(db: IDatabase): Promise<void> {
  const applied = await db.select<{ version: number }[]>(
    'SELECT version FROM schema_migrations WHERE version = 60',
  );
  if (applied.length > 0) return;

  await db.execute(`
    CREATE TABLE IF NOT EXISTS tool_access_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tool_key TEXT NOT NULL,
      decision TEXT NOT NULL CHECK (decision IN ('allow', 'block')),
      scope_kind TEXT NOT NULL CHECK (scope_kind IN ('project', 'global')),
      project_path TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('pending', 'active', 'disabled')),
      request_id TEXT,
      source TEXT NOT NULL DEFAULT 'migrated' CHECK (source IN ('migrated', 'prompt', 'settings')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(tool_key, project_path),
      UNIQUE(request_id),
      CHECK (
        (scope_kind = 'global' AND project_path = '__global__') OR
        (scope_kind = 'project' AND project_path <> '__global__')
      )
    );
  `);
  await db.execute(
    'CREATE INDEX IF NOT EXISTS idx_tool_access_lookup ON tool_access_rules(tool_key, project_path, state);',
  );
  await db.execute(
    'CREATE INDEX IF NOT EXISTS idx_tool_access_scope ON tool_access_rules(scope_kind, project_path, state);',
  );
  await db.execute(
    'CREATE INDEX IF NOT EXISTS idx_tool_access_effective_snapshot ON tool_access_rules(project_path, state, tool_key);',
  );

  // Effective global MCP rows preserve existing behavior. Project blocks only
  // narrow access and are safe to activate. Project allows were previously
  // ignored by runtime, so they remain disabled until explicit user review.
  await db.execute(`
    INSERT OR IGNORE INTO tool_access_rules
      (tool_key, decision, scope_kind, project_path, state, created_at, updated_at)
    SELECT
      'mcp__' || server_name || '__' || tool_name,
      permission,
      CASE WHEN project_path = '__global__' THEN 'global' ELSE 'project' END,
      project_path,
      CASE
        WHEN project_path = '__global__' THEN 'active'
        WHEN permission = 'block' THEN 'active'
        ELSE 'disabled'
      END,
      created_at,
      updated_at
    FROM mcp_tool_permissions
    WHERE permission IN ('allow', 'block');
  `);

  // Generic permanent memory was never consumed by live policy. Preserve it
  // only as disabled review material; session rows intentionally do not migrate.
  await db.execute(`
    INSERT OR IGNORE INTO tool_access_rules
      (tool_key, decision, scope_kind, project_path, state, created_at, updated_at)
    SELECT
      'builtin::' || tool_name,
      CASE WHEN decision = 'deny' THEN 'block' ELSE 'allow' END,
      'global',
      '__global__',
      'disabled',
      COALESCE(created_at, datetime('now')),
      COALESCE(updated_at, datetime('now'))
    FROM tool_permission_memory
    WHERE scope = 'permanent';
  `);

  await db.execute('INSERT OR IGNORE INTO schema_migrations (version) VALUES (60);');
  logger.info('[migration] Applied 0060: access profiles and authoritative tool grants');
}

/**
 * Migration 0061: Pi runtime session identity (Spec 7 / Task 12).
 *
 * Additive, reversible columns on `conversations`:
 * - `runtime_session_id` — the REAL Pi session id (JSONL header identity),
 *   stamped transactionally on Pi completes via `update_runtime_identity`.
 * - `runtime_kind` — 'unknown' | 'legacy' | 'pi'. Defaults to 'unknown'.
 *   On a `complete` that carries `runtimeSessionId`, `update_runtime_identity`
 *   writes 'legacy' when the sidecar classified the conversation as a
 *   converted legacy one, otherwise 'pi'; a 'legacy' row is never relabelled.
 * - `legacy_sdk_session_id` — the Claude SDK session id preserved at
 *   conversion time (bridge/forensic input).
 *
 * `sdk_session_id` is PRESERVED UNTOUCHED (downgrade + forensic safety);
 * the 0061 `_down.sql` artifact is the reversibility record.
 */
export async function applyMigration0061(db: IDatabase): Promise<void> {
  const applied = await db.select<{ version: number }[]>(
    'SELECT version FROM schema_migrations WHERE version = 61',
  );
  if (applied.length > 0) return;

  await db.execute('ALTER TABLE conversations ADD COLUMN runtime_session_id TEXT;');
  await db.execute(
    "ALTER TABLE conversations ADD COLUMN runtime_kind TEXT NOT NULL DEFAULT 'unknown' CHECK (runtime_kind IN ('unknown','legacy','pi'));",
  );
  await db.execute('ALTER TABLE conversations ADD COLUMN legacy_sdk_session_id TEXT;');

  await db.execute('INSERT OR IGNORE INTO schema_migrations (version) VALUES (61);');
  logger.info('[migration] Applied 0061: pi runtime session identity columns');
}

// =============================================================================
// Migration 0062: durable Pi lineage operation journal
// =============================================================================

/**
 * Persists the immutable fork/merge request before sidecar preparation and the
 * validated result before/with target adoption. Target/source IDs are durable
 * text rather than foreign keys because pending rows predate target rows and
 * source deletion must not erase recovery evidence.
 */
export async function applyMigration0062(db: IDatabase): Promise<void> {
  const applied = await db.select<{ version: number }[]>(
    'SELECT version FROM schema_migrations WHERE version = 62',
  );

  await db.execute(`
    CREATE TABLE IF NOT EXISTS session_lineage_operations (
      operation_id TEXT PRIMARY KEY NOT NULL
        CHECK (length(trim(operation_id)) > 0),
      target_session_id TEXT NOT NULL
        CHECK (length(trim(target_session_id)) > 0),
      target_conversation_id TEXT NOT NULL UNIQUE
        CHECK (length(trim(target_conversation_id)) > 0),
      mode TEXT NOT NULL
        CHECK (mode IN ('fork', 'merge')),
      canonical_parent_session_id TEXT NOT NULL
        CHECK (length(trim(canonical_parent_session_id)) > 0),
      canonical_parent_conversation_id TEXT NOT NULL
        CHECK (length(trim(canonical_parent_conversation_id)) > 0),
      ordered_source_conversation_ids_json TEXT NOT NULL
        CHECK (
          json_valid(ordered_source_conversation_ids_json) AND
          json_type(ordered_source_conversation_ids_json) = 'array' AND
          json_array_length(ordered_source_conversation_ids_json) BETWEEN 1 AND 40
        ),
      ordered_source_conversation_ids_digest TEXT NOT NULL
        CHECK (
          length(ordered_source_conversation_ids_digest) = 64 AND
          ordered_source_conversation_ids_digest NOT GLOB '*[^0-9a-f]*'
        ),
      source_snapshot_json TEXT NOT NULL
        CHECK (
          json_valid(source_snapshot_json) AND
          json_type(source_snapshot_json) = 'array' AND
          json_array_length(source_snapshot_json) >= 1
        ),
      bounded_transcript_json TEXT NOT NULL
        CHECK (
          json_valid(bounded_transcript_json) AND
          json_type(bounded_transcript_json) = 'array' AND
          json_array_length(bounded_transcript_json) <= 40
        ),
      target_cwd TEXT NOT NULL
        CHECK (length(trim(target_cwd)) > 0),
      display_name TEXT NOT NULL
        CHECK (length(trim(display_name)) > 0),
      request_snapshot_digest TEXT NOT NULL
        CHECK (
          length(request_snapshot_digest) = 64 AND
          request_snapshot_digest NOT GLOB '*[^0-9a-f]*'
        ),
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'adopted')),
      sidecar_input_digest TEXT,
      prepared_action TEXT,
      prepared_runtime_kind TEXT,
      prepared_runtime_session_id TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
        CHECK (length(trim(created_at)) > 0),
      adopted_at TEXT,

      CHECK (operation_id = target_session_id),
      CHECK (
        (mode = 'fork' AND json_array_length(ordered_source_conversation_ids_json) = 1) OR
        (mode = 'merge' AND json_array_length(ordered_source_conversation_ids_json) >= 1)
      ),
      CHECK (
        json_array_length(source_snapshot_json) =
          json_array_length(ordered_source_conversation_ids_json)
      ),
      CHECK (
        status = 'pending' AND
        sidecar_input_digest IS NULL AND
        prepared_action IS NULL AND
        prepared_runtime_kind IS NULL AND
        prepared_runtime_session_id IS NULL AND
        adopted_at IS NULL
        OR
        status = 'adopted' AND
        sidecar_input_digest IS NOT NULL AND
        length(sidecar_input_digest) = 64 AND
        sidecar_input_digest NOT GLOB '*[^0-9a-f]*' AND
        prepared_action IS NOT NULL AND
        prepared_action IN ('cloned', 'seeded', 'existing') AND
        prepared_runtime_kind IS NOT NULL AND
        prepared_runtime_kind IN ('pi', 'unknown') AND
        adopted_at IS NOT NULL AND
        length(trim(adopted_at)) > 0 AND
        (
          prepared_action = 'cloned' AND
          prepared_runtime_kind = 'pi' AND
          prepared_runtime_session_id IS NOT NULL AND
          length(trim(prepared_runtime_session_id)) > 0
          OR
          prepared_action = 'seeded' AND
          prepared_runtime_kind = 'unknown' AND
          prepared_runtime_session_id IS NULL
          OR
          prepared_action = 'existing' AND
          (
            prepared_runtime_kind = 'pi' AND
            prepared_runtime_session_id IS NOT NULL AND
            length(trim(prepared_runtime_session_id)) > 0
            OR
            prepared_runtime_kind = 'unknown' AND
            prepared_runtime_session_id IS NULL
          )
        )
      )
    ) WITHOUT ROWID;
  `);
  // UPDATE-only guards are insufficient: SQLite REPLACE can delete/reinsert a
  // conflicting row without running DELETE triggers when recursive triggers
  // are off. Reject every insert whose operation or target is already owned.
  await db.execute(`
    CREATE TRIGGER IF NOT EXISTS trg_session_lineage_operations_insert_collision
    BEFORE INSERT ON session_lineage_operations
    FOR EACH ROW
    WHEN EXISTS (
      SELECT 1
      FROM session_lineage_operations AS existing
      WHERE existing.operation_id = NEW.operation_id
         OR existing.target_session_id = NEW.target_session_id
         OR existing.target_conversation_id = NEW.target_conversation_id
    )
    BEGIN
      SELECT RAISE(ABORT, 'session lineage operation or target already journaled');
    END;
  `);
  // DROP TABLE does not execute row DELETE triggers, so the paired down
  // artifact can still remove the table after explicitly dropping this guard.
  await db.execute(`
    CREATE TRIGGER IF NOT EXISTS trg_session_lineage_operations_delete_protected
    BEFORE DELETE ON session_lineage_operations
    FOR EACH ROW
    BEGIN
      SELECT RAISE(ABORT, 'session lineage operation journal is append-only');
    END;
  `);
  await db.execute(`
    CREATE TRIGGER IF NOT EXISTS trg_session_lineage_operations_request_immutable
    BEFORE UPDATE OF
      operation_id,
      target_session_id,
      target_conversation_id,
      mode,
      canonical_parent_session_id,
      canonical_parent_conversation_id,
      ordered_source_conversation_ids_json,
      ordered_source_conversation_ids_digest,
      source_snapshot_json,
      bounded_transcript_json,
      target_cwd,
      display_name,
      request_snapshot_digest,
      created_at
    ON session_lineage_operations
    FOR EACH ROW
    WHEN NOT (
      NEW.operation_id IS OLD.operation_id AND
      NEW.target_session_id IS OLD.target_session_id AND
      NEW.target_conversation_id IS OLD.target_conversation_id AND
      NEW.mode IS OLD.mode AND
      NEW.canonical_parent_session_id IS OLD.canonical_parent_session_id AND
      NEW.canonical_parent_conversation_id IS OLD.canonical_parent_conversation_id AND
      NEW.ordered_source_conversation_ids_json IS OLD.ordered_source_conversation_ids_json AND
      NEW.ordered_source_conversation_ids_digest IS OLD.ordered_source_conversation_ids_digest AND
      NEW.source_snapshot_json IS OLD.source_snapshot_json AND
      NEW.bounded_transcript_json IS OLD.bounded_transcript_json AND
      NEW.target_cwd IS OLD.target_cwd AND
      NEW.display_name IS OLD.display_name AND
      NEW.request_snapshot_digest IS OLD.request_snapshot_digest AND
      NEW.created_at IS OLD.created_at
    )
    BEGIN
      SELECT RAISE(ABORT, 'session lineage request snapshot is immutable');
    END;
  `);
  await db.execute(`
    CREATE TRIGGER IF NOT EXISTS trg_session_lineage_operations_adoption_immutable
    BEFORE UPDATE OF
      status,
      sidecar_input_digest,
      prepared_action,
      prepared_runtime_kind,
      prepared_runtime_session_id,
      adopted_at
    ON session_lineage_operations
    FOR EACH ROW
    WHEN OLD.status = 'adopted' AND NOT (
      NEW.status IS OLD.status AND
      NEW.sidecar_input_digest IS OLD.sidecar_input_digest AND
      NEW.prepared_action IS OLD.prepared_action AND
      NEW.prepared_runtime_kind IS OLD.prepared_runtime_kind AND
      NEW.prepared_runtime_session_id IS OLD.prepared_runtime_session_id AND
      NEW.adopted_at IS OLD.adopted_at
    )
    BEGIN
      SELECT RAISE(ABORT, 'session lineage adoption result is immutable');
    END;
  `);

  // Direct/non-fast-path invocation reconciles every guard even when version
  // 62 is stamped. applyMigrations intentionally skips a fully complete stamp
  // set; 0062 is unshipped and writes its stamp only after all guards exist.
  if (applied.length > 0) return;

  await db.execute('INSERT OR IGNORE INTO schema_migrations (version) VALUES (62);');
  logger.info('[migration] Applied 0062: durable Pi lineage operation journal');
}

// =============================================================================
// Migration 0063: immutable active database instance identity
// =============================================================================

async function readValidDatabaseInstanceId(db: IDatabase): Promise<string> {
  let identities: Array<{ singleton: number; instance_id: string }>;
  try {
    identities = await db.select<{ singleton: number; instance_id: string }>(
      'SELECT singleton, instance_id FROM orion_database_identity ORDER BY singleton',
    );
  } catch (error) {
    throw new Error('Invalid Orion database identity schema', { cause: error });
  }
  const identity = identities[0];
  if (
    identities.length !== 1 ||
    identity?.singleton !== 1 ||
    !/^[0-9a-f]{64}$/.test(identity.instance_id)
  ) {
    throw new Error('Invalid Orion database identity singleton');
  }
  return identity.instance_id;
}

const DATABASE_IDENTITY_TRIGGER_DEFINITIONS = [
  {
    name: 'trg_orion_database_identity_insert_immutable',
    sql: `CREATE TRIGGER IF NOT EXISTS trg_orion_database_identity_insert_immutable
          BEFORE INSERT ON orion_database_identity
          FOR EACH ROW
          WHEN EXISTS (SELECT 1 FROM orion_database_identity)
          BEGIN
            SELECT RAISE(ABORT, 'Orion database identity is immutable');
          END;`,
  },
  {
    name: 'trg_orion_database_identity_update_immutable',
    sql: `CREATE TRIGGER IF NOT EXISTS trg_orion_database_identity_update_immutable
          BEFORE UPDATE ON orion_database_identity
          FOR EACH ROW
          BEGIN
            SELECT RAISE(ABORT, 'Orion database identity is immutable');
          END;`,
  },
  {
    name: 'trg_orion_database_identity_delete_immutable',
    sql: `CREATE TRIGGER IF NOT EXISTS trg_orion_database_identity_delete_immutable
          BEFORE DELETE ON orion_database_identity
          FOR EACH ROW
          BEGIN
            SELECT RAISE(ABORT, 'Orion database identity is immutable');
          END;`,
  },
] as const;

type SqlCanonicalizationState =
  | 'normal'
  | 'singleQuote'
  | 'doubleQuote'
  | 'backtick'
  | 'bracket'
  | 'lineComment'
  | 'blockComment';

function isSqlWhitespace(character: string): boolean {
  return (
    character === ' ' ||
    character === '\t' ||
    character === '\n' ||
    character === '\r' ||
    character === '\v' ||
    character === '\f'
  );
}

function trimSqlWhitespace(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && isSqlWhitespace(value[start])) start += 1;
  while (end > start && isSqlWhitespace(value[end - 1])) end -= 1;
  return value.slice(start, end);
}

/**
 * Canonicalize only the syntax SQLite rewrites when persisting CREATE TRIGGER.
 * Whitespace is interchangeable in normal SQL, but bytes inside literals,
 * quoted identifiers, and comments remain security-significant.
 */
export function canonicalizeDatabaseIdentityTriggerSql(sql: string): string {
  let state: SqlCanonicalizationState = 'normal';
  let output = '';
  let pendingWhitespace = false;

  const flushWhitespace = () => {
    if (pendingWhitespace && output.length > 0) {
      output += ' ';
    }
    pendingWhitespace = false;
  };

  for (let index = 0; index < sql.length; index += 1) {
    const character = sql[index];
    const next = sql[index + 1];

    if (state === 'normal') {
      if (isSqlWhitespace(character)) {
        pendingWhitespace = true;
        continue;
      }
      flushWhitespace();
      if (character === "'") {
        state = 'singleQuote';
      } else if (character === '"') {
        state = 'doubleQuote';
      } else if (character === '`') {
        state = 'backtick';
      } else if (character === '[') {
        state = 'bracket';
      } else if (character === '-' && next === '-') {
        output += '--';
        index += 1;
        state = 'lineComment';
        continue;
      } else if (character === '/' && next === '*') {
        output += '/*';
        index += 1;
        state = 'blockComment';
        continue;
      }
      output += character;
      continue;
    }

    output += character;
    if (state === 'lineComment') {
      if (character === '\n' || character === '\r') {
        state = 'normal';
      }
      continue;
    }
    if (state === 'blockComment') {
      if (character === '*' && next === '/') {
        output += '/';
        index += 1;
        state = 'normal';
      }
      continue;
    }

    const closingDelimiter =
      state === 'singleQuote'
        ? "'"
        : state === 'doubleQuote'
          ? '"'
          : state === 'backtick'
            ? '`'
            : ']';
    if (character === closingDelimiter) {
      if (next === closingDelimiter) {
        output += next;
        index += 1;
      } else {
        state = 'normal';
      }
    }
  }

  let canonical = trimSqlWhitespace(output);
  const conditionalPrefix = 'CREATE TRIGGER IF NOT EXISTS ';
  if (canonical.startsWith(conditionalPrefix)) {
    canonical = `CREATE TRIGGER ${canonical.slice(conditionalPrefix.length)}`;
  }
  if (canonical.endsWith(';')) {
    canonical = trimSqlWhitespace(canonical.slice(0, -1));
  }
  return canonical;
}

async function attestCanonicalDatabaseIdentityTriggers(
  db: IDatabase,
  expectedInstanceId: string,
): Promise<void> {
  let triggers: Array<{ name: string; tbl_name: string; sql: string | null }>;
  try {
    triggers = await db.select<{ name: string; tbl_name: string; sql: string | null }>(`
      SELECT name, tbl_name, sql
      FROM sqlite_master
      WHERE type = 'trigger'
        AND (
          tbl_name = 'orion_database_identity' OR
          name IN (
            'trg_orion_database_identity_insert_immutable',
            'trg_orion_database_identity_update_immutable',
            'trg_orion_database_identity_delete_immutable'
          )
        )
      ORDER BY name
    `);
  } catch (error) {
    throw new Error('Invalid Orion database identity guard schema', { cause: error });
  }

  if (triggers.length !== DATABASE_IDENTITY_TRIGGER_DEFINITIONS.length) {
    throw new Error('Invalid Orion database identity guard set');
  }
  const triggersByName = new Map(triggers.map((trigger) => [trigger.name, trigger]));
  for (const expected of DATABASE_IDENTITY_TRIGGER_DEFINITIONS) {
    const actual = triggersByName.get(expected.name);
    if (
      actual?.tbl_name !== 'orion_database_identity' ||
      typeof actual.sql !== 'string' ||
      canonicalizeDatabaseIdentityTriggerSql(actual.sql) !==
        canonicalizeDatabaseIdentityTriggerSql(expected.sql)
    ) {
      throw new Error(`Invalid Orion database identity ${expected.name} guard`);
    }
  }

  if ((await readValidDatabaseInstanceId(db)) !== expectedInstanceId) {
    throw new Error('Orion database identity changed during guard attestation');
  }
}

/**
 * Creates one random, durable identity for each logical Orion SQLite database.
 * The row is immutable so a serialized authority can detect path/file ABA and
 * accidental reuse of an authority envelope against another database.
 */
export async function applyMigration0063(db: IDatabase): Promise<void> {
  const applied = await db.select<{ version: number }[]>(
    'SELECT version FROM schema_migrations WHERE version = 63',
  );

  // A version-63 stamp is a claim that the durable identity already exists.
  // Validate that claim before any CREATE/INSERT so corruption cannot silently
  // mint a new logical database identity.
  if (applied.length === 0) {
    await db.execute(`
      CREATE TABLE IF NOT EXISTS orion_database_identity (
        singleton INTEGER PRIMARY KEY NOT NULL
          CHECK (singleton = 1),
        instance_id TEXT NOT NULL UNIQUE
          CHECK (
            length(instance_id) = 64 AND
            instance_id = lower(instance_id) AND
            instance_id NOT GLOB '*[^0-9a-f]*'
          )
      ) WITHOUT ROWID;
    `);
    await db.execute(`
      INSERT INTO orion_database_identity (singleton, instance_id)
      SELECT 1, lower(hex(randomblob(32)))
      WHERE NOT EXISTS (SELECT 1 FROM orion_database_identity);
    `);
  }

  const instanceId = await readValidDatabaseInstanceId(db);

  for (const trigger of DATABASE_IDENTITY_TRIGGER_DEFINITIONS) {
    await db.execute(trigger.sql);
  }

  // IDatabase calls may be served by different pooled SQLite connections, so
  // cross-call savepoints cannot safely probe mutations. Attest the canonical
  // durable trigger definitions read-only, then re-read the singleton.
  await attestCanonicalDatabaseIdentityTriggers(db, instanceId);

  // Reconcile the guards even when a version stamp already exists. Never
  // rotate or replace a malformed identity: validation above fails closed.
  if (applied.length > 0) return;

  await db.execute('INSERT OR IGNORE INTO schema_migrations (version) VALUES (63);');
  logger.info('[migration] Applied 0063: immutable active database identity');
}

// =============================================================================
// Public API
// =============================================================================

/**
 * Highest migration version in this file.
 * Update when adding new migrations — a test enforces this stays in sync.
 *
 * Migration 0054 (PARA entity `path` FILE->DIR — the Phase-1 manifest cutover's
 * DB half) is now CHAINED in applyMigrations() below and counted here. Armed by
 * the gated 2026-06-17 Phase-1 live-cutover session (its reversible DOWN restores
 * `path` from `_migration_0054_path_backup`).
 *
 * Migration 0055 (PARA status-change audit triggers) is CHAINED below — a
 * DB-level safety net so ANY status drift, including raw-SQL writes that bypass
 * the app, leaves a `source='db_trigger'` row in `entity_changes`.
 *
 * Migration 0056 (social publishing mirror tables) is CHAINED below — the local
 * SQLite is a status/edit/cancel MIRROR of vendor-queued posts; the vendor queue
 * owns delivery.
 *
 * Migration 0057 (re-sweep legacy task statuses -> canonical + a para_tasks
 * status-change audit trigger) is CHAINED below. Reuses migration 0034's exact
 * mapping with a forensic backup (`_migration_0057_status_backup`); the paired
 * trigger extends 0055's entity-table coverage to para_tasks.
 *
 * Migration 0058 (dream-cycle verdict cache) is CHAINED below. It lets the
 * nightly compounding cycle skip unchanged routine journal days without a model
 * call.
 *
 * Migration 0059 (derived MCP servers index) is CHAINED below. It creates the
 * rebuildable SQLite mirror that later MCP health/probe work can annotate.
 *
 * Migration 0061 (Pi runtime session identity) is CHAINED below — additive
 * `runtime_session_id` / `runtime_kind` / `legacy_sdk_session_id` columns on
 * `conversations` for the Task-12 persistence cutover; `sdk_session_id`
 * stays untouched (reversibility record = the 0061 _down.sql artifact).
 *
 * Migration 0062 (durable Pi lineage operation journal) is CHAINED below. It
 * stores immutable fork/merge snapshots before target rows exist and validates
 * the pending/adopted sidecar-result pairing without target-row foreign keys.
 *
 * Migration 0063 (immutable active database identity) is CHAINED below. It
 * gives every logical SQLite database one durable identity used by the generic
 * query authority envelope in addition to the OS file tuple.
 */
/*
 * Migration 0066 (drop the social publishing mirror tables created by 0056)
 * is CHAINED below on every path, after 0065.
 */
export const LATEST_MIGRATION_VERSION = 66;

/**
 * Migration 0064: Unrestricted-mode consent receipts (#587 Phase B, D3).
 *
 * One row per (consent contract version, signed-in identity, profile database
 * identity). Rust (`src-tauri/src/unrestricted_consent.rs`) is the sole writer
 * and the runtime authority: `send_message` reduces a requested `unrestricted`
 * access mode to `sandboxed` unless a row for the CURRENT version exists.
 * Rust also creates this table defensively in `DbState::ensure_required_tables`
 * (same DDL, IF NOT EXISTS) so the gate works before this runner has run.
 * `profile_instance_id` is the 0063 `orion_database_identity.instance_id`.
 */
export async function applyMigration0064(db: IDatabase): Promise<void> {
  const applied = await db.select<{ version: number }[]>(
    'SELECT version FROM schema_migrations WHERE version = 64',
  );
  if (applied.length > 0) return;

  await db.execute(`
    CREATE TABLE IF NOT EXISTS unrestricted_consent_receipts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      consent_version INTEGER NOT NULL CHECK (consent_version > 0),
      user_identity TEXT NOT NULL CHECK (length(user_identity) > 0),
      profile_instance_id TEXT NOT NULL CHECK (length(profile_instance_id) = 64),
      copy_digest TEXT NOT NULL CHECK (length(copy_digest) > 0),
      acknowledged_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(consent_version, user_identity, profile_instance_id)
    );
  `);
  await db.execute(
    'CREATE INDEX IF NOT EXISTS idx_unrestricted_consent_lookup ON unrestricted_consent_receipts(user_identity, profile_instance_id, consent_version);',
  );
  await db.execute('INSERT OR IGNORE INTO schema_migrations (version) VALUES (64);');
  logger.info('[migration] Applied 0064: unrestricted consent receipts');
}

/**
 * Migration 0065: durable, operation-bound path grants (#587 Phase C2, D2).
 *
 * One row = exactly one canonical resource (a file, or a directory with
 * explicit recursion) × exactly one operation capability (`read` | `write` |
 * `delete` — none implies another) × one scope (`project` | `global`).
 * Rust (`src-tauri/src/path_grants.rs`) is the sole writer: a grant is
 * minted only from a permission prompt whose pending record owns the
 * resource identity, staged `pending` and activated once the exact prompt
 * invocation is prepared. `send_message` folds the active snapshot into the
 * per-query authority and the rule-generation digest, so a committed grant
 * evicts any cached Pi session on the next turn. Rust also creates this
 * table defensively in `DbState::ensure_required_tables` (same DDL,
 * IF NOT EXISTS) so a grant can be read before this runner has run.
 */
export async function applyMigration0065(db: IDatabase): Promise<void> {
  const applied = await db.select<{ version: number }[]>(
    'SELECT version FROM schema_migrations WHERE version = 65',
  );
  if (applied.length > 0) return;

  await db.execute(`
    CREATE TABLE IF NOT EXISTS path_access_grants (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      resource_path TEXT NOT NULL CHECK (length(resource_path) > 0),
      capability TEXT NOT NULL CHECK (capability IN ('read', 'write', 'delete')),
      kind TEXT NOT NULL CHECK (kind IN ('file', 'directory')),
      recursive INTEGER NOT NULL DEFAULT 0 CHECK (recursive IN (0, 1)),
      scope_kind TEXT NOT NULL CHECK (scope_kind IN ('project', 'global')),
      project_path TEXT NOT NULL,
      decision TEXT NOT NULL DEFAULT 'allow' CHECK (decision IN ('allow')),
      state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('pending', 'active', 'disabled')),
      revision INTEGER NOT NULL DEFAULT 1,
      request_id TEXT,
      source TEXT NOT NULL DEFAULT 'prompt' CHECK (source IN ('prompt', 'settings')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(resource_path, capability, project_path),
      CHECK (
        (scope_kind = 'global' AND project_path = '__global__') OR
        (scope_kind = 'project' AND project_path <> '__global__')
      )
    );
  `);
  await db.execute(
    'CREATE INDEX IF NOT EXISTS idx_path_grants_lookup ON path_access_grants(project_path, state, capability);',
  );
  await db.execute(
    'CREATE INDEX IF NOT EXISTS idx_path_grants_request ON path_access_grants(request_id);',
  );
  await db.execute('INSERT OR IGNORE INTO schema_migrations (version) VALUES (65);');
  logger.info('[migration] Applied 0065: path access grants');
}

/**
 * Migration 0066: drop the social publishing MIRROR tables.
 *
 * The social publishing feature was removed (never reachable end-to-end: the
 * pooled vendor key was never configured). Drops every table + index that
 * 0056 created. 0056 stays shipped and unedited — existing installs already
 * ran it. Idempotent (IF EXISTS); the .sql pair is the Drizzle artifact.
 */
export async function applyMigration0066(db: IDatabase): Promise<void> {
  const applied = await db.select<{ version: number }[]>(
    'SELECT version FROM schema_migrations WHERE version = 66',
  );
  if (applied.length > 0) return;

  for (const index of [
    'idx_social_posts_status',
    'idx_social_posts_scheduled',
    'idx_social_posts_uid',
    'idx_social_posts_vendor_job',
    'idx_social_accounts_platform',
    'idx_social_accounts_uid',
  ]) {
    await db.execute(`DROP INDEX IF EXISTS ${index};`);
  }
  await db.execute('DROP TABLE IF EXISTS social_scheduled_posts;');
  await db.execute('DROP TABLE IF EXISTS social_connected_accounts;');
  await db.execute('INSERT OR IGNORE INTO schema_migrations (version) VALUES (66);');
  logger.info('[migration] Applied 0066: dropped social publishing mirror tables');
}

/**
 * Apply all incremental migrations in order.
 * Each migration is idempotent — safe to run multiple times.
 *
 * Fast path: If all migrations are already applied (returning user), skip the
 * heavyweight chain but still reconcile and attest migration 0063's durable
 * database identity guards before startup continues.
 */
export async function applyMigrations(db: IDatabase): Promise<void> {
  // Fast path: check if all migrations are already applied.
  // schema_migrations is created by migration 0001 — if it doesn't exist,
  // we're on a fresh DB and must run everything.
  //
  // `MAX(version) >= LATEST` alone is NOT a sufficient "fully migrated"
  // signal. Migrations 0048 (cron_telemetry) and 0049 (credential_audit_log)
  // were authored before 0050/0051 but wired into this chain afterwards, so an
  // install that reached version 51 *before that wiring landed* has
  // MAX(version) = 51 yet is missing 48 and 49. The same shape can recur when a
  // sentinel/future version exists while current required migrations are absent
  // (0056 social publishing + 0057 task-status re-sweep + 0058 dream verdicts
  // + 0059 MCP index + 0060 access rules + 0061 Pi identity + 0062 lineage
  // + 0063 active database identity).
  // Count both sets before
  // returning; a high MAX with incomplete 0056/0057 can be repaired directly,
  // while missing 48/49 still falls through the full idempotent chain.
  let maxApplied = 0;
  let backfilledCount = 0;
  let requiredCurrentCount = 0;
  try {
    const rows = await db.select<{
      max_v: number | null;
      backfilled: number | null;
      required_current: number | null;
    }>(
      'SELECT MAX(version) as max_v, SUM(CASE WHEN version IN (48, 49) THEN 1 ELSE 0 END) as backfilled, SUM(CASE WHEN version IN (56, 57, 58, 59, 60, 61, 62, 63) THEN 1 ELSE 0 END) as required_current FROM schema_migrations',
    );
    maxApplied = rows[0]?.max_v ?? 0;
    backfilledCount = rows[0]?.backfilled ?? 0;
    requiredCurrentCount = rows[0]?.required_current ?? 0;
  } catch {
    // Table doesn't exist yet (fresh DB) — run all migrations
    maxApplied = 0;
    backfilledCount = 0;
    requiredCurrentCount = 0;
  }

  if (maxApplied >= LATEST_MIGRATION_VERSION && backfilledCount >= 2 && requiredCurrentCount >= 8) {
    await applyMigration0063(db);
    await applyMigration0064(db);
    await applyMigration0065(db);
    await applyMigration0066(db);
    return;
  }

  if (maxApplied >= LATEST_MIGRATION_VERSION && backfilledCount >= 2) {
    await applyMigration0056(db);
    await applyMigration0057(db);
    await applyMigration0058(db);
    await applyMigration0059(db);
    await applyMigration0060(db);
    await applyMigration0061(db);
    await applyMigration0062(db);
    await applyMigration0063(db);
    await applyMigration0064(db);
    await applyMigration0065(db);
    await applyMigration0066(db);
    return;
  }

  // Run all migrations from the beginning.
  // Individual migrations are idempotent (IF NOT EXISTS, INSERT OR IGNORE, try/catch),
  // so re-running already-applied ones is safe — just unnecessary IPC overhead.
  await applyMigration0001(db);
  await applyMigration0002(db);
  await applyMigration0003(db);
  await applyMigration0008(db);
  await applyMigration0009(db);
  await applyMigration0010(db);
  await applyMigration0012(db);
  await applyMigration0013(db);
  await applyMigration0014(db);
  await applyMigration0015(db);
  await applyMigration0016(db);
  await applyMigration0017(db);
  await applyMigration0018(db);
  await applyMigration0019(db);
  await applyMigration0020(db);
  await applyMigration0021(db);
  await applyMigration0022(db);
  await applyMigration0023(db);
  await applyMigration0024(db);
  await applyMigration0025(db);
  await applyMigration0026(db);
  await applyMigration0027(db);
  await applyMigration0028(db);
  await applyMigration0029(db);
  await applyMigration0030(db);
  await applyMigration0031(db);
  await applyMigration0032(db);
  await applyMigration0033(db);
  await applyMigration0034(db);
  await applyMigration0035(db);
  await applyMigration0036(db);
  await applyMigration0037(db);
  await applyMigration0038(db);
  await applyMigration0039(db);
  await applyMigration0040(db);
  await applyMigration0041(db);
  await applyMigration0042(db);
  await applyMigration0043(db);
  await applyMigration0044(db);
  await applyMigration0045(db);
  await applyMigration0046(db);
  await applyMigration0047(db);
  await applyMigration0048(db);
  await applyMigration0049(db);
  await applyMigration0050(db);
  await applyMigration0051(db);
  await applyMigration0052(db);
  await applyMigration0053(db);
  await applyMigration0054(db);
  await applyMigration0055(db);
  await applyMigration0056(db);
  await applyMigration0057(db);
  await applyMigration0058(db);
  await applyMigration0059(db);
  await applyMigration0060(db);
  await applyMigration0061(db);
  await applyMigration0062(db);
  await applyMigration0063(db);
  await applyMigration0064(db);
  await applyMigration0065(db);
  await applyMigration0066(db);
}
