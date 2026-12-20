/**
 * Tests for Session Briefing Hook (Phase 3E + 3F)
 *
 * Tests the hook's ability to:
 * 1. Produce valid hookSpecificOutput on SessionStart (startup source)
 * 2. Exit silently on resume/compact sources
 * 3. Query today's tasks, overdue tasks from para_tasks table
 * 4. Count Inbox items from the vault filesystem
 * 5. Query last session and recent sessions from session_index
 * 6. Format time-ago strings for session awareness (3F)
 * 7. Handle missing DB, missing tables, and missing vault gracefully
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execSync } from 'child_process';
import { mkdirSync, writeFileSync, rmSync, existsSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { createRequire } from 'module';

// ---------------------------------------------------------------------------
// Test utilities
// ---------------------------------------------------------------------------

const HOOK_PATH = join(
  __dirname,
  '..',
  '..',
  '..',
  'src-tauri',
  'sidecar',
  'hooks',
  'session-briefing-hook.mjs'
);

/**
 * Run the hook with given input and env overrides. Returns parsed output.
 */
function runHook(
  input: Record<string, unknown>,
  envOverrides: Record<string, string> = {}
): Record<string, unknown> {
  const inputJson = JSON.stringify(input);
  const env = {
    ...process.env,
    HOME: process.env.HOME,
    ...envOverrides,
  };

  try {
    const stdout = execSync(
      `echo '${inputJson.replace(/'/g, "'\\''")}' | node ${HOOK_PATH}`,
      {
        encoding: 'utf-8',
        timeout: 5000,
        env,
      }
    );
    return JSON.parse(stdout.trim());
  } catch (err: unknown) {
    const error = err as { stdout?: string; stderr?: string };
    if (error.stdout) {
      try {
        return JSON.parse(error.stdout.trim());
      } catch {
        /* fall through */
      }
    }
    throw err;
  }
}

/**
 * Extract the additionalContext string from hook output.
 */
function getContext(
  input: Record<string, unknown>,
  envOverrides: Record<string, string> = {}
): string {
  const result = runHook(input, envOverrides) as {
    hookSpecificOutput?: { additionalContext: string };
  };
  return result.hookSpecificOutput?.additionalContext || '';
}

function getLocalDateString(date = new Date()): string {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
}

// ---------------------------------------------------------------------------
// Shared test fixtures
// ---------------------------------------------------------------------------

let testDir: string;
let dbPath: string;
let vaultRoot: string;
let testCounter = 0;

/**
 * Create a temporary SQLite database with optional tables.
 */
function createTestDb(options: {
  withSessionIndex?: boolean;
  withParaTasks?: boolean;
  withInboxItems?: boolean;
  sessions?: Array<{
    id: string;
    conversation_id: string;
    type: string;
    display_name: string;
    last_active: string;
    is_active: number;
  }>;
  tasks?: Array<{
    id: string;
    title: string;
    status: string;
    priority: string | number;
    due_date?: string;
    do_date?: string;
    project_id?: string;
    source_path: string;
  }>;
  inboxItems?: Array<{
    id: string;
    type?: string;
    processed?: boolean | number;
    path?: string;
    metadata?: string;
    created_at?: string;
  }>;
}): void {
  const _require = createRequire(import.meta.url);

  let DatabaseSync: new (...args: unknown[]) => {
    exec: (sql: string) => void;
    prepare: (sql: string) => {
      run: (...args: unknown[]) => void;
    };
    close: () => void;
  };

  try {
    const sqliteModule = _require('node:sqlite');
    DatabaseSync = sqliteModule.DatabaseSync;
  } catch {
    // node:sqlite not available in this Node version -- skip DB setup
    return;
  }

  const db = new DatabaseSync(dbPath);

  if (options.withSessionIndex) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS session_index (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL,
        type TEXT NOT NULL,
        display_name TEXT NOT NULL,
        last_active TEXT NOT NULL,
        is_active INTEGER DEFAULT 1
      )
    `);

    if (options.sessions) {
      const stmt = db.prepare(`
        INSERT INTO session_index (id, conversation_id, type, display_name, last_active, is_active)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      for (const s of options.sessions) {
        stmt.run(s.id, s.conversation_id, s.type, s.display_name, s.last_active, s.is_active);
      }
    }
  }

  if (options.withParaTasks) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS para_tasks (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        status TEXT NOT NULL,
        priority TEXT NOT NULL,
        due_date TEXT,
        do_date TEXT,
        project_id TEXT,
        area_id TEXT,
        parent_id TEXT,
        assignee TEXT,
        blocked_by TEXT,
        url TEXT,
        notes TEXT,
        tags TEXT,
        is_archived INTEGER DEFAULT 0,
        source_path TEXT NOT NULL,
        sort_order INTEGER DEFAULT 0,
        created_at TEXT,
        updated_at TEXT
      )
    `);

    if (options.tasks) {
      const stmt = db.prepare(`
        INSERT INTO para_tasks (id, title, status, priority, due_date, do_date, project_id, source_path)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const t of options.tasks) {
        stmt.run(
          t.id,
          t.title,
          t.status,
          t.priority,
          t.due_date || null,
          t.do_date || null,
          t.project_id || null,
          t.source_path
        );
      }
    }
  }

  if (options.withInboxItems || options.inboxItems) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS para_inbox_items (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        source TEXT,
        priority_score INTEGER,
        processed INTEGER DEFAULT 0,
        path TEXT NOT NULL,
        metadata TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);

    if (options.inboxItems) {
      const stmt = db.prepare(`
        INSERT INTO para_inbox_items (id, type, source, priority_score, processed, path, metadata, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const item of options.inboxItems) {
        const createdAt = item.created_at || new Date().toISOString();
        const processed = item.processed === true || item.processed === 1 ? 1 : 0;
        stmt.run(
          item.id,
          item.type || 'note',
          'test',
          null,
          processed,
          item.path || join(vaultRoot, 'Inbox', `${item.id}.md`),
          item.metadata || '{}',
          createdAt,
          createdAt
        );
      }
    }
  }

  db.close();
}

// ---------------------------------------------------------------------------
// Setup / Teardown
// ---------------------------------------------------------------------------

beforeEach(() => {
  testCounter++;
  testDir = join(tmpdir(), `session-briefing-test-${Date.now()}-${testCounter}-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(testDir, { recursive: true });
  dbPath = join(testDir, 'orion.db');
  vaultRoot = join(testDir, 'vault');
  mkdirSync(join(vaultRoot, 'Inbox'), { recursive: true });
});

afterEach(() => {
  try {
    rmSync(testDir, { recursive: true, force: true });
  } catch {
    /* ignore cleanup errors */
  }
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('Session Briefing Hook', () => {
  describe('hook output format', () => {
    it('returns hookSpecificOutput with hookEventName SessionStart on startup', () => {
      // No DB, no vault -- should return empty object (no parts)
      const result = runHook(
        { source: 'startup', hook_event_name: 'SessionStart' },
        { ORION_DB_PATH: '', ORION_VAULT_ROOT: '' }
      );
      // Without DB or vault, no briefing data -> empty output
      expect(result).toEqual({});
    });

    it('returns briefing content when DB has data', () => {
      createTestDb({
        withSessionIndex: true,
        sessions: [
          {
            id: 'si_1',
            conversation_id: 'conv_1',
            type: 'adhoc',
            display_name: 'Test Session',
            last_active: new Date(Date.now() - 3600000).toISOString(),
            is_active: 0,
          },
        ],
      });

      const result = runHook(
        { source: 'startup', hook_event_name: 'SessionStart' },
        { ORION_DB_PATH: dbPath, ORION_VAULT_ROOT: vaultRoot }
      ) as { hookSpecificOutput?: { hookEventName: string; additionalContext: string } };

      expect(result).toHaveProperty('hookSpecificOutput');
      expect(result.hookSpecificOutput).toHaveProperty('hookEventName', 'SessionStart');
      expect(result.hookSpecificOutput).toHaveProperty('additionalContext');
      expect(result.hookSpecificOutput!.additionalContext).toContain('session-briefing');
    });
  });

  describe('source filtering', () => {
    it('returns empty object on resume source', () => {
      const result = runHook(
        { source: 'resume', hook_event_name: 'SessionStart' },
        { ORION_DB_PATH: dbPath, ORION_VAULT_ROOT: vaultRoot }
      );
      expect(result).toEqual({});
    });

    it('returns empty object on compact source', () => {
      const result = runHook(
        { source: 'compact', hook_event_name: 'SessionStart' },
        { ORION_DB_PATH: dbPath, ORION_VAULT_ROOT: vaultRoot }
      );
      expect(result).toEqual({});
    });

    it('processes startup source normally', () => {
      createTestDb({
        withSessionIndex: true,
        sessions: [
          {
            id: 'si_1',
            conversation_id: 'conv_1',
            type: 'project',
            display_name: 'My Project',
            last_active: new Date(Date.now() - 7200000).toISOString(),
            is_active: 0,
          },
        ],
      });

      const ctx = getContext(
        { source: 'startup', hook_event_name: 'SessionStart' },
        { ORION_DB_PATH: dbPath, ORION_VAULT_ROOT: vaultRoot }
      );
      expect(ctx).toContain('Last session');
      expect(ctx).toContain('My Project');
    });

    it('processes clear source (no explicit source field) normally', () => {
      createTestDb({
        withSessionIndex: true,
        sessions: [
          {
            id: 'si_1',
            conversation_id: 'conv_1',
            type: 'adhoc',
            display_name: 'Previous Chat',
            last_active: new Date(Date.now() - 3600000).toISOString(),
            is_active: 0,
          },
        ],
      });

      const ctx = getContext(
        { hook_event_name: 'SessionStart' },
        { ORION_DB_PATH: dbPath, ORION_VAULT_ROOT: vaultRoot }
      );
      expect(ctx).toContain('Previous Chat');
    });
  });

  describe("today's tasks (Phase 3E)", () => {
    it('lists tasks with do_date = today', () => {
      const today = getLocalDateString();
      createTestDb({
        withParaTasks: true,
        withSessionIndex: true,
        tasks: [
          {
            id: 'task_1',
            title: 'Write unit tests',
            status: 'registered',
            priority: 2,
            do_date: today,
            source_path: '/test/tasks.yaml',
          },
          {
            id: 'task_2',
            title: 'Done task',
            status: 'completed',
            priority: 4,
            do_date: today,
            source_path: '/test/tasks.yaml',
          },
        ],
      });

      const ctx = getContext(
        { source: 'startup' },
        { ORION_DB_PATH: dbPath, ORION_VAULT_ROOT: vaultRoot }
      );
      expect(ctx).toContain('Write unit tests');
      // Done tasks should NOT appear
      expect(ctx).not.toContain('Done task');
    });

    it('lists tasks with due_date = today', () => {
      const today = getLocalDateString();
      createTestDb({
        withParaTasks: true,
        withSessionIndex: true,
        tasks: [
          {
            id: 'task_3',
            title: 'Submit report',
            status: 'executing',
            priority: 3,
            due_date: today,
            source_path: '/test/tasks.yaml',
          },
        ],
      });

      const ctx = getContext(
        { source: 'startup' },
        { ORION_DB_PATH: dbPath, ORION_VAULT_ROOT: vaultRoot }
      );
      expect(ctx).toContain('Submit report');
    });

    it('uses canonical statuses and excludes archived today tasks', () => {
      const today = getLocalDateString();
      createTestDb({
        withParaTasks: true,
        withSessionIndex: true,
        tasks: [
          {
            id: 'task_legacy',
            title: 'Legacy executing task',
            status: 'executing',
            priority: 2,
            do_date: today,
            source_path: '/test/tasks.yaml',
          },
          {
            id: 'task_archived',
            title: 'Archived today task',
            status: 'queued',
            priority: 1,
            do_date: today,
            source_path: '/test/tasks.yaml',
          },
        ],
      });
      const _require = createRequire(import.meta.url);
      const { DatabaseSync } = _require('node:sqlite');
      const db = new DatabaseSync(dbPath);
      db.prepare("UPDATE para_tasks SET is_archived = 1 WHERE id = 'task_archived'").run();
      db.close();

      const ctx = getContext(
        { source: 'startup' },
        { ORION_DB_PATH: dbPath, ORION_VAULT_ROOT: vaultRoot }
      );
      expect(ctx).toContain('Legacy executing task');
      expect(ctx).not.toContain('Archived today task');
    });
  });

  describe('overdue tasks (Phase 3E)', () => {
    it('lists overdue actionable tasks and excludes completed legacy rows', () => {
      createTestDb({
        withParaTasks: true,
        withSessionIndex: true,
        tasks: [
          {
            id: 'task_4',
            title: 'Overdue review',
            status: 'registered',
            priority: 2,
            due_date: '2025-01-15',
            source_path: '/test/tasks.yaml',
          },
          {
            id: 'task_5',
            title: 'Completed overdue',
            status: 'completed',
            priority: 4,
            due_date: '2025-01-15',
            source_path: '/test/tasks.yaml',
          },
        ],
      });

      const ctx = getContext(
        { source: 'startup' },
        { ORION_DB_PATH: dbPath, ORION_VAULT_ROOT: vaultRoot }
      );
      expect(ctx).toContain('Overdue');
      expect(ctx).toContain('Overdue review');
      expect(ctx).toContain('2025-01-15');
      // Completed overdue should NOT appear
      expect(ctx).not.toContain('Completed overdue');
    });

    it('does not treat blocked legacy tasks as overdue actionable items', () => {
      createTestDb({
        withParaTasks: true,
        withSessionIndex: true,
        tasks: [
          {
            id: 'task_paused',
            title: 'Paused stale task',
            status: 'paused',
            priority: 2,
            due_date: '2025-03-15',
            source_path: '/test/tasks.yaml',
          },
          {
            id: 'task_failed',
            title: 'Failed stale task',
            status: 'failed',
            priority: 2,
            due_date: '2025-03-16',
            source_path: '/test/tasks.yaml',
          },
        ],
      });

      const ctx = getContext(
        { source: 'startup' },
        { ORION_DB_PATH: dbPath, ORION_VAULT_ROOT: vaultRoot }
      );
      expect(ctx).not.toContain('Paused stale task');
      expect(ctx).not.toContain('Failed stale task');
      expect(ctx).not.toContain('Overdue');
    });
  });

  describe('inbox count (Phase 3E)', () => {
    it('shows inbox triage reminder when > 5 DB unprocessed items', () => {
      createTestDb({
        withSessionIndex: true,
        inboxItems: [
          ...Array.from({ length: 7 }, (_, i) => ({ id: `inbox_${i}`, processed: false })),
          { id: 'inbox_processed', processed: true },
        ],
      });

      const ctx = getContext(
        { source: 'startup' },
        { ORION_DB_PATH: dbPath, ORION_VAULT_ROOT: vaultRoot }
      );
      expect(ctx).toContain('Inbox');
      expect(ctx).toContain('7');
      expect(ctx).toContain('unprocessed items');
      expect(ctx).toContain('triage');
    });

    it('does not show inbox when <= 5 DB unprocessed items', () => {
      createTestDb({
        withSessionIndex: true,
        inboxItems: Array.from({ length: 5 }, (_, i) => ({ id: `inbox_small_${i}`, processed: false })),
        sessions: [
          {
            id: 'si_1',
            conversation_id: 'conv_1',
            type: 'adhoc',
            display_name: 'Chat',
            last_active: new Date(Date.now() - 3600000).toISOString(),
            is_active: 0,
          },
        ],
      });

      const ctx = getContext(
        { source: 'startup' },
        { ORION_DB_PATH: dbPath, ORION_VAULT_ROOT: vaultRoot }
      );
      // Should NOT mention inbox triage
      expect(ctx).not.toContain('triage');
    });

    it('does not count raw Inbox support files as canonical inbox items', () => {
      for (let i = 0; i < 12; i++) {
        writeFileSync(join(vaultRoot, 'Inbox', `note-${i}.md`), `Note ${i}`);
      }
      writeFileSync(join(vaultRoot, 'Inbox', '.DS_Store'), '');
      writeFileSync(join(vaultRoot, 'Inbox', '.gitkeep'), '');

      createTestDb({ withSessionIndex: true });

      const ctx = getContext(
        { source: 'startup' },
        { ORION_DB_PATH: dbPath, ORION_VAULT_ROOT: vaultRoot }
      );
      // Raw files are filesystem diagnostics elsewhere; this hook only trusts DB counts.
      expect(ctx).not.toContain('triage');
      expect(ctx).not.toContain('12');
    });
  });

  describe('last session (Phase 3E)', () => {
    it('shows last inactive session', () => {
      createTestDb({
        withSessionIndex: true,
        sessions: [
          {
            id: 'si_1',
            conversation_id: 'conv_1',
            type: 'project',
            display_name: 'Budget Planning',
            last_active: new Date(Date.now() - 7200000).toISOString(),
            is_active: 0,
          },
        ],
      });

      const ctx = getContext(
        { source: 'startup' },
        { ORION_DB_PATH: dbPath, ORION_VAULT_ROOT: vaultRoot }
      );
      expect(ctx).toContain('Last session');
      expect(ctx).toContain('Budget Planning');
      expect(ctx).toContain('project');
    });

    it('skips active sessions for last session display', () => {
      createTestDb({
        withSessionIndex: true,
        sessions: [
          {
            id: 'si_active',
            conversation_id: 'conv_active',
            type: 'adhoc',
            display_name: 'Current Session',
            last_active: new Date().toISOString(),
            is_active: 1,
          },
        ],
      });

      const ctx = getContext(
        { source: 'startup' },
        { ORION_DB_PATH: dbPath, ORION_VAULT_ROOT: vaultRoot }
      );
      // No inactive sessions -> no "Last session" line
      expect(ctx).not.toContain('Last session');
    });
  });

  describe('recent sessions / session-to-session awareness (Phase 3F)', () => {
    it('shows recent sessions with time-ago when multiple exist', () => {
      const twoHoursAgo = new Date(Date.now() - 2 * 3600000).toISOString();
      const oneDayAgo = new Date(Date.now() - 24 * 3600000).toISOString();
      const threeDaysAgo = new Date(Date.now() - 3 * 24 * 3600000).toISOString();

      createTestDb({
        withSessionIndex: true,
        sessions: [
          {
            id: 'si_1',
            conversation_id: 'conv_1',
            type: 'project',
            display_name: 'Project Alpha',
            last_active: twoHoursAgo,
            is_active: 0,
          },
          {
            id: 'si_2',
            conversation_id: 'conv_2',
            type: 'adhoc',
            display_name: 'Quick Chat',
            last_active: oneDayAgo,
            is_active: 0,
          },
          {
            id: 'si_3',
            conversation_id: 'conv_3',
            type: 'daily',
            display_name: 'Daily Briefing',
            last_active: threeDaysAgo,
            is_active: 0,
          },
        ],
      });

      const ctx = getContext(
        { source: 'startup' },
        { ORION_DB_PATH: dbPath, ORION_VAULT_ROOT: vaultRoot }
      );
      expect(ctx).toContain('Recent sessions');
      expect(ctx).toContain('Project Alpha');
      expect(ctx).toContain('Quick Chat');
      expect(ctx).toContain('Daily Briefing');
      // Time-ago formatting
      expect(ctx).toContain('h ago');
      expect(ctx).toContain('d ago');
    });

    it('does not show recent sessions when only 1 session exists', () => {
      createTestDb({
        withSessionIndex: true,
        sessions: [
          {
            id: 'si_1',
            conversation_id: 'conv_1',
            type: 'adhoc',
            display_name: 'Only Session',
            last_active: new Date(Date.now() - 3600000).toISOString(),
            is_active: 0,
          },
        ],
      });

      const ctx = getContext(
        { source: 'startup' },
        { ORION_DB_PATH: dbPath, ORION_VAULT_ROOT: vaultRoot }
      );
      // Only 1 session -> no "Recent sessions" line (still has "Last session")
      expect(ctx).toContain('Last session');
      expect(ctx).not.toContain('Recent sessions');
    });
  });

  describe('graceful degradation', () => {
    it('returns empty object when ORION_DB_PATH is not set', () => {
      const result = runHook(
        { source: 'startup' },
        { ORION_DB_PATH: '', ORION_VAULT_ROOT: vaultRoot }
      );
      expect(result).toEqual({});
    });

    it('returns empty object when DB file does not exist', () => {
      const result = runHook(
        { source: 'startup' },
        { ORION_DB_PATH: '/nonexistent/path/orion.db', ORION_VAULT_ROOT: vaultRoot }
      );
      expect(result).toEqual({});
    });

    it('handles missing para_tasks table gracefully', () => {
      createTestDb({
        withSessionIndex: true,
        sessions: [
          {
            id: 'si_1',
            conversation_id: 'conv_1',
            type: 'adhoc',
            display_name: 'Some Session',
            last_active: new Date(Date.now() - 3600000).toISOString(),
            is_active: 0,
          },
        ],
      });

      // DB exists but has no para_tasks table -- should still produce session info
      const ctx = getContext(
        { source: 'startup' },
        { ORION_DB_PATH: dbPath, ORION_VAULT_ROOT: vaultRoot }
      );
      expect(ctx).toContain('Last session');
      expect(ctx).toContain('Some Session');
    });

    it('handles missing session_index table gracefully', () => {
      const today = getLocalDateString();
      createTestDb({
        withParaTasks: true,
        tasks: [
          {
            id: 'task_1',
            title: 'My Task',
            status: 'registered',
            priority: 2,
            do_date: today,
            source_path: '/test/tasks.yaml',
          },
        ],
      });

      // DB exists but has no session_index table -- should still produce task info
      const ctx = getContext(
        { source: 'startup' },
        { ORION_DB_PATH: dbPath, ORION_VAULT_ROOT: vaultRoot }
      );
      expect(ctx).toContain('My Task');
    });

    it('returns empty object for invalid JSON input', () => {
      const stdout = execSync(`echo 'not json' | node ${HOOK_PATH}`, {
        encoding: 'utf-8',
        timeout: 5000,
        env: { ...process.env },
      });
      expect(JSON.parse(stdout.trim())).toEqual({});
    });

    it('handles missing Inbox directory gracefully', () => {
      // Remove the Inbox directory
      rmSync(join(vaultRoot, 'Inbox'), { recursive: true, force: true });

      createTestDb({
        withSessionIndex: true,
        sessions: [
          {
            id: 'si_1',
            conversation_id: 'conv_1',
            type: 'adhoc',
            display_name: 'Test',
            last_active: new Date(Date.now() - 3600000).toISOString(),
            is_active: 0,
          },
        ],
      });

      // Should not crash, should still show session data
      const ctx = getContext(
        { source: 'startup' },
        { ORION_DB_PATH: dbPath, ORION_VAULT_ROOT: vaultRoot }
      );
      expect(ctx).toContain('Last session');
    });
  });

  describe('combined briefing output', () => {
    it('combines tasks, inbox, and session data in one briefing', () => {
      const today = getLocalDateString();
      const twoHoursAgo = new Date(Date.now() - 2 * 3600000).toISOString();
      const oneDayAgo = new Date(Date.now() - 24 * 3600000).toISOString();

      createTestDb({
        withParaTasks: true,
        withSessionIndex: true,
        inboxItems: Array.from({ length: 8 }, (_, i) => ({ id: `inbox_combo_${i}`, processed: false })),
        tasks: [
          {
            id: 'task_1',
            title: 'Finalize design',
            status: 'registered',
            priority: 2,
            do_date: today,
            source_path: '/test/tasks.yaml',
          },
          {
            id: 'task_2',
            title: 'Late invoice',
            status: 'registered',
            priority: 1,
            due_date: '2025-12-01',
            source_path: '/test/tasks.yaml',
          },
        ],
        sessions: [
          {
            id: 'si_1',
            conversation_id: 'conv_1',
            type: 'project',
            display_name: 'Design Sprint',
            last_active: twoHoursAgo,
            is_active: 0,
          },
          {
            id: 'si_2',
            conversation_id: 'conv_2',
            type: 'adhoc',
            display_name: 'Research',
            last_active: oneDayAgo,
            is_active: 0,
          },
        ],
      });

      const ctx = getContext(
        { source: 'startup' },
        { ORION_DB_PATH: dbPath, ORION_VAULT_ROOT: vaultRoot }
      );

      // Should contain all sections
      expect(ctx).toContain('session-briefing');
      expect(ctx).toContain('Finalize design');
      expect(ctx).toContain('Overdue');
      expect(ctx).toContain('Late invoice');
      expect(ctx).toContain('Inbox');
      expect(ctx).toContain('8');
      expect(ctx).toContain('Last session');
      expect(ctx).toContain('Design Sprint');
      expect(ctx).toContain('Recent sessions');
    });
  });

  describe('syntax check', () => {
    it('hook file passes node --check', () => {
      const result = execSync(`node --check ${HOOK_PATH}`, {
        encoding: 'utf-8',
        timeout: 5000,
      });
      // node --check exits 0 on success, throws on failure
      expect(true).toBe(true);
    });
  });
});
