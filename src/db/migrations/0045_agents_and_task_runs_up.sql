-- Migration 0045: Agents + Task Runs (Multica Backend Port — IMPL-000)
-- WFS-multica-backend-port
--
-- Lands the schema baseline for the Multica backend port:
--   • 7 new tables: agents, para_task_runs, task_run_messages,
--     para_task_comments, activity_log, mentions, autopilots
--   • Rename existing per-entity para_tasks.seq → entity_seq (preserves
--     idx_para_tasks_seq semantics, updated to idx_para_tasks_entity_seq)
--   • Add 5 new para_tasks columns: seq (global), assignee_type, assignee_id,
--     identifier, position (TEXT fractional index per locked decision #2)
--   • Trigger renders identifier T-{seq} on insert/update (locked decision #3)
--   • Add 2 session_index columns: provider, para_task_run_id
--   • Seed feature flag user_preferences('feature_agents_v2', 'false') (Opus B2)
--
-- Slot reconciliation (2026-04-22): plan said "0037" but runner.ts declares
-- TypeScript-only migrations 0037-0044 (LATEST_MIGRATION_VERSION = 44). Using
-- next-free slot 0045 to avoid collision with existing applyMigration0037.
--
-- Five locked decisions (2026-04-21) applied:
--   #1 agents = filesystem truth + DB cache (backfill script — see scripts/backfill-agents.mjs)
--   #2 position TEXT (lexicographic string), not REAL
--   #3 seq INTEGER + trigger rendering T-{seq}
--   #4 autopilots.acceptance_mode DEFAULT 'suggest'
--   #5 para_task_comments flat — NO parent_id column

-- ============================================================
-- Section A: 7 new tables
-- ============================================================

-- A.1 agents (source of truth = prompts/agents/*.md; DB row is cache)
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
CREATE INDEX IF NOT EXISTS idx_agents_slug ON agents(slug);
CREATE INDEX IF NOT EXISTS idx_agents_provider ON agents(provider);
CREATE INDEX IF NOT EXISTS idx_agents_archived ON agents(is_archived);

-- A.2 para_task_runs (one row per task × agent × invocation)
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
CREATE INDEX IF NOT EXISTS idx_task_runs_task ON para_task_runs(task_id);
CREATE INDEX IF NOT EXISTS idx_task_runs_agent ON para_task_runs(agent_id);
CREATE INDEX IF NOT EXISTS idx_task_runs_status ON para_task_runs(status);
CREATE INDEX IF NOT EXISTS idx_task_runs_task_status ON para_task_runs(task_id, status);

-- A.3 task_run_messages (persistent event log — fidelity enabler)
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
CREATE INDEX IF NOT EXISTS idx_task_run_messages_run ON task_run_messages(task_run_id, seq);

-- A.4 para_task_comments (flat — NO parent_id per locked decision #5)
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
CREATE INDEX IF NOT EXISTS idx_task_comments_task ON para_task_comments(task_id, created_at);

-- A.5 activity_log (audit trail)
CREATE TABLE IF NOT EXISTS activity_log (
    id TEXT PRIMARY KEY,
    task_id TEXT REFERENCES para_tasks(id) ON DELETE CASCADE,
    actor_type TEXT NOT NULL CHECK (actor_type IN ('user', 'agent', 'system')),
    actor_id TEXT,
    action TEXT NOT NULL,
    details_json TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_activity_task ON activity_log(task_id, created_at);

-- A.6 mentions (inbox routing)
CREATE TABLE IF NOT EXISTS mentions (
    id TEXT PRIMARY KEY,
    source_type TEXT NOT NULL CHECK (source_type IN ('comment', 'task', 'run_summary')),
    source_id TEXT NOT NULL,
    mentioned_type TEXT NOT NULL CHECK (mentioned_type IN ('user', 'agent')),
    mentioned_id TEXT NOT NULL,
    is_read INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_mentions_recipient ON mentions(mentioned_type, mentioned_id, is_read);

-- A.7 autopilots (cron/webhook/mention triggers, AI-WITH-YOU suggest-default)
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
CREATE INDEX IF NOT EXISTS idx_autopilots_agent ON autopilots(agent_id);
CREATE INDEX IF NOT EXISTS idx_autopilots_status ON autopilots(status);

-- ============================================================
-- Section B: Rename para_tasks.seq → entity_seq (preserve per-entity semantics)
--
-- Existing 'seq INTEGER' is per-entity (indexed on (source_path, seq)) and used
-- by onboarding.ts:70-71. We rename it to entity_seq and recreate the index on
-- the new name before adding the new GLOBAL seq column in Section C.
-- ============================================================

DROP INDEX IF EXISTS idx_para_tasks_seq;
ALTER TABLE para_tasks RENAME COLUMN seq TO entity_seq;
CREATE INDEX IF NOT EXISTS idx_para_tasks_entity_seq ON para_tasks(source_path, entity_seq);

-- ============================================================
-- Section C: New para_tasks columns + polymorphic assignee index
--
-- `seq` here is the NEW global monotonic integer, rendered as T-{seq}.
-- Existing `assignee` TEXT column preserved untouched; new polymorphic
-- (assignee_type, assignee_id) columns + index added alongside.
-- Existing idx_para_tasks_assignee on the old assignee text column is
-- LEFT INTACT per Opus re-audit 2026-04-22 (zero blast radius).
-- ============================================================

ALTER TABLE para_tasks ADD COLUMN seq INTEGER;
ALTER TABLE para_tasks ADD COLUMN assignee_type TEXT
    CHECK (assignee_type IN ('user', 'agent'));
ALTER TABLE para_tasks ADD COLUMN assignee_id TEXT;
ALTER TABLE para_tasks ADD COLUMN identifier TEXT;
ALTER TABLE para_tasks ADD COLUMN position TEXT;

CREATE INDEX IF NOT EXISTS idx_tasks_assignee_polymorphic ON para_tasks(assignee_type, assignee_id);
CREATE INDEX IF NOT EXISTS idx_tasks_identifier ON para_tasks(identifier);

-- ============================================================
-- Section D: session_index additions (provider + per-session run link)
--
-- dual-table invariant (orion-session-tables): session_index extensions
-- do NOT touch conversations; readers joining on both tables continue working.
-- ============================================================

ALTER TABLE session_index ADD COLUMN provider TEXT DEFAULT 'claude_sdk';
ALTER TABLE session_index ADD COLUMN para_task_run_id TEXT
    REFERENCES para_task_runs(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_session_provider ON session_index(provider);
CREATE INDEX IF NOT EXISTS idx_session_task_run ON session_index(para_task_run_id);

-- ============================================================
-- Section E: Global seq allocator + T-{seq} render trigger (locked decision #3)
--
-- On INSERT, if seq IS NULL: allocate next monotonic integer across the table
-- (gap-free, no renumber on delete) and render identifier = 'T-' || seq.
-- On UPDATE, if seq changed and identifier is NULL: re-render identifier.
-- ============================================================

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

CREATE TRIGGER IF NOT EXISTS para_tasks_render_identifier
AFTER INSERT ON para_tasks
FOR EACH ROW
WHEN NEW.seq IS NOT NULL AND NEW.identifier IS NULL
BEGIN
    UPDATE para_tasks SET identifier = 'T-' || NEW.seq WHERE id = NEW.id;
END;

-- ============================================================
-- Section F: Feature flag seed (Opus B2)
--
-- IMPL-006/007/008/009/011 gate against user_preferences.feature_agents_v2.
-- Default 'false' — IMPL-011 flips to 'true' after all exit gates pass.
-- ============================================================

INSERT OR IGNORE INTO user_preferences (key, value) VALUES ('feature_agents_v2', 'false');

-- ============================================================
-- Version stamp
-- ============================================================

INSERT OR IGNORE INTO schema_migrations (version) VALUES (45);
