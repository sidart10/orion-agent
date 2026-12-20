-- =============================================================================
-- Fixture: session-index.sql
-- =============================================================================
-- 5 sessions across 2 projects + 1 inactive session for the is_active=1 filter,
-- with a mix of session types covering all VALID_SESSION_TYPES values
-- ('daily', 'project', 'inbox', 'adhoc') and varying message counts so the
-- query tests can exercise:
--   - listSessions (empty / populated / filtered by type, projectId, limit)
--   - sessionTranscript (pagination, missing-id, hasMore=true)
--   - sessionSummary (first/last user message, role counts, top tools, no-tools)
-- =============================================================================

-- Schema -----------------------------------------------------------------------
-- (Mirrors tests/unit/sidecar/cli/helpers.ts so the queries see identical
--  columns. Only the columns the queries.mjs SQL touches are required, but we
--  declare the full shape for forward-compat.)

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

-- Sessions --------------------------------------------------------------------
-- 5 ACTIVE sessions across 2 projects (proj_alpha, proj_beta) +
-- 1 INACTIVE session ('si_inactive') to verify is_active=1 filter.

-- si_1: project type, proj_alpha, 4 messages (2 user + 2 assistant), tool calls
INSERT INTO session_index VALUES
  ('si_1', 'conv_1', 'project', 'Alpha Project Session', '2026-04-19T10:00:00Z', 1, 0, 0);
INSERT INTO conversations VALUES
  ('conv_1', 'Alpha Work', NULL, NULL, 'project', 'proj_alpha',
   '2026-04-19T09:00:00Z', '2026-04-19T10:30:00Z', 4, NULL, 0, 0, '0.00');

-- si_2: adhoc type, no project, 2 messages (1 user + 1 assistant), 1 tool call
INSERT INTO session_index VALUES
  ('si_2', 'conv_2', 'adhoc', 'Quick Question', '2026-04-19T09:30:00Z', 1, 0, 0);
INSERT INTO conversations VALUES
  ('conv_2', 'Adhoc Chat', NULL, NULL, 'adhoc', NULL,
   '2026-04-19T09:15:00Z', '2026-04-19T09:30:00Z', 2, NULL, 0, 0, '0.00');

-- si_3: daily type, no project, 0 messages (empty session — for empty edge cases)
INSERT INTO session_index VALUES
  ('si_3', 'conv_3', 'daily', 'Morning Standup', '2026-04-19T08:00:00Z', 1, 0, 0);
INSERT INTO conversations VALUES
  ('conv_3', NULL, NULL, NULL, 'daily', NULL,
   '2026-04-19T08:00:00Z', '2026-04-19T08:00:00Z', 0, NULL, 0, 0, '0.00');

-- si_4: project type, proj_beta, 3 messages (2 user + 1 assistant), no tool calls
INSERT INTO session_index VALUES
  ('si_4', 'conv_4', 'project', 'Beta Project Session', '2026-04-19T07:30:00Z', 1, 0, 0);
INSERT INTO conversations VALUES
  ('conv_4', 'Beta Work', NULL, NULL, 'project', 'proj_beta',
   '2026-04-19T07:00:00Z', '2026-04-19T07:30:00Z', 3, NULL, 0, 0, '0.00');

-- si_5: inbox type, no project, 1 user-only message
INSERT INTO session_index VALUES
  ('si_5', 'conv_5', 'inbox', 'Inbox Triage', '2026-04-19T07:00:00Z', 1, 0, 0);
INSERT INTO conversations VALUES
  ('conv_5', NULL, NULL, NULL, 'inbox', NULL,
   '2026-04-19T06:55:00Z', '2026-04-19T07:00:00Z', 1, NULL, 0, 0, '0.00');

-- si_inactive: is_active=0; should be excluded from listSessions
INSERT INTO session_index VALUES
  ('si_inactive', 'conv_inactive', 'adhoc', 'Archived', '2026-04-18T10:00:00Z', 0, 0, 0);
INSERT INTO conversations VALUES
  ('conv_inactive', NULL, NULL, NULL, 'adhoc', NULL,
   '2026-04-18T09:00:00Z', '2026-04-18T10:00:00Z', 0, NULL, 0, 0, '0.00');

-- Messages --------------------------------------------------------------------
-- conv_1 (4 messages: user → assistant w/ 2 tools → user → assistant w/ 1 tool)
-- The first user message contains a fake API key to verify scrubSecrets() runs.
INSERT INTO messages VALUES
  ('m_1_1', 'conv_1', 'user',
   'Initial request with leaked sk-ant-abcdefghij1234567890zzzz token',
   NULL, NULL, '2026-04-19T09:01:00Z', NULL, 0, 0, 0, 0, 0.0, 0, NULL, NULL);

INSERT INTO messages VALUES
  ('m_1_2', 'conv_1', 'assistant', 'Working on it',
   '[{"name":"Read","input":{"file":"a.ts"}},{"name":"Bash","input":{"cmd":"ls"}}]',
   NULL, '2026-04-19T09:02:00Z', NULL, 0, 0, 0, 0, 0.0, 0, NULL, NULL);

INSERT INTO messages VALUES
  ('m_1_3', 'conv_1', 'user', 'Also can you look at b.ts?',
   NULL, NULL, '2026-04-19T09:10:00Z', NULL, 0, 0, 0, 0, 0.0, 0, NULL, NULL);

INSERT INTO messages VALUES
  ('m_1_4', 'conv_1', 'assistant', 'Done. Here is the summary.',
   '[{"name":"Read","input":{"file":"b.ts"}}]',
   NULL, '2026-04-19T09:15:00Z', NULL, 0, 0, 0, 0, 0.0, 0, NULL, NULL);

-- conv_2 (2 messages — 1 user + 1 assistant w/ 1 tool, no secrets)
INSERT INTO messages VALUES
  ('m_2_1', 'conv_2', 'user', 'What is at /etc/hosts?',
   NULL, NULL, '2026-04-19T09:20:00Z', NULL, 0, 0, 0, 0, 0.0, 0, NULL, NULL);

INSERT INTO messages VALUES
  ('m_2_2', 'conv_2', 'assistant', 'The hosts file content.',
   '[{"name":"Read","input":{"file":"/etc/hosts"}}]',
   NULL, '2026-04-19T09:21:00Z', NULL, 0, 0, 0, 0, 0.0, 0, NULL, NULL);

-- conv_3: NO messages (empty session — exercises totalMessages=0 + topToolNames=[])

-- conv_4 (3 messages: user → user → assistant; no tool_calls)
INSERT INTO messages VALUES
  ('m_4_1', 'conv_4', 'user', 'First Beta message',
   NULL, NULL, '2026-04-19T07:05:00Z', NULL, 0, 0, 0, 0, 0.0, 0, NULL, NULL);

INSERT INTO messages VALUES
  ('m_4_2', 'conv_4', 'user', 'Second Beta message',
   NULL, NULL, '2026-04-19T07:10:00Z', NULL, 0, 0, 0, 0, 0.0, 0, NULL, NULL);

INSERT INTO messages VALUES
  ('m_4_3', 'conv_4', 'assistant', 'Beta reply',
   NULL, NULL, '2026-04-19T07:15:00Z', NULL, 0, 0, 0, 0, 0.0, 0, NULL, NULL);

-- conv_5 (1 user message only — no assistant)
INSERT INTO messages VALUES
  ('m_5_1', 'conv_5', 'user', 'Triage this',
   NULL, NULL, '2026-04-19T06:55:00Z', NULL, 0, 0, 0, 0, 0.0, 0, NULL, NULL);
