/**
 * CLI Session Commands Tests
 *
 * Tests the `orion session` CLI command group:
 * - session list: List recent sessions with metadata
 * - session history: Paginated message history for a session
 * - session context: Session summary with tool stats
 *
 * Uses a mock DatabaseSync that returns predictable data.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ---- Mock infrastructure ----

// We need to mock the config and db modules since session.mjs imports them.
// The session module uses: openDb() from db.mjs, scrubSecrets() from lib/scrub.mjs,
// output/outputTable from output.mjs, exitWithError/exitWithUsage from errors.mjs.

// Capture stdout writes for assertion
let stdoutCapture: string[] = [];
let stderrCapture: string[] = [];
const origStdoutWrite = process.stdout.write;
const origStderrWrite = process.stderr.write;

// Mock process.exit to throw instead of exiting
const mockExit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
  throw new Error(`process.exit(${code})`);
}) as unknown as typeof process.exit);

// Build a mock DatabaseSync with configurable query results
interface MockStatement {
  all: ReturnType<typeof vi.fn>;
  get: ReturnType<typeof vi.fn>;
}

let mockStatements: Map<string, MockStatement>;
let mockDb: { prepare: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> };

function createMockDb() {
  mockStatements = new Map();
  mockDb = {
    prepare: vi.fn((sql: string) => {
      // Normalize whitespace for matching
      const normalized = sql.replace(/\s+/g, ' ').trim();
      // Find the first registered statement whose key appears in the normalized SQL
      for (const [key, stmt] of mockStatements) {
        if (normalized.includes(key)) return stmt;
      }
      // Default: return empty results
      return { all: vi.fn(() => []), get: vi.fn(() => undefined) };
    }),
    close: vi.fn(),
  };
  return mockDb;
}

function registerStatement(keyFragment: string, results: unknown[], getResult?: unknown) {
  const stmt: MockStatement = {
    all: vi.fn((..._args: unknown[]) => results),
    get: vi.fn((..._args: unknown[]) => getResult),
  };
  mockStatements.set(keyFragment, stmt);
  return stmt;
}

// Mock modules
vi.mock('../../../src-tauri/sidecar/cli/db.mjs', () => ({
  openDb: vi.fn(() => mockDb),
}));

vi.mock('../../../src-tauri/sidecar/cli/config.mjs', () => ({
  getConfig: vi.fn(() => ({
    dbPath: '/tmp/test-orion.db',
    vaultRoot: '/tmp/vault',
    firebaseUid: 'test-uid',
  })),
}));

// Import the module under test AFTER mocks are set up
// We'll dynamically import it in beforeEach

// ---- Test Data ----

const SAMPLE_SESSIONS = [
  {
    id: 'sess-001',
    conversation_id: 'conv-001',
    display_name: 'Test Session 1',
    title: 'First session',
    type: 'daily',
    last_active: '2026-03-19T10:00:00Z',
    message_count: 5,
    project_id: null,
    started_at: '2026-03-19T09:00:00Z',
  },
  {
    id: 'sess-002',
    conversation_id: 'conv-002',
    display_name: 'Project Work',
    title: 'Working on feature X',
    type: 'project',
    last_active: '2026-03-19T11:00:00Z',
    message_count: 12,
    project_id: 'proj-abc',
    started_at: '2026-03-19T08:00:00Z',
  },
];

const SAMPLE_MESSAGES = [
  {
    id: 'msg-001',
    role: 'user',
    content: 'Hello, can you help me?',
    created_at: '2026-03-19T09:00:00Z',
    tool_calls: null,
  },
  {
    id: 'msg-002',
    role: 'assistant',
    content: 'Of course! What do you need help with?',
    created_at: '2026-03-19T09:01:00Z',
    tool_calls: JSON.stringify([
      { name: 'Read', input: { file: 'test.ts' } },
      { name: 'Bash', input: { command: 'ls' } },
    ]),
  },
  {
    id: 'msg-003',
    role: 'user',
    content: 'My secret key is sk-ant-abcdefghijklmnopqrstuvwxyz1234 please check it',
    created_at: '2026-03-19T09:02:00Z',
    tool_calls: null,
  },
];

const SAMPLE_META_ROW = {
  id: 'sess-001',
  display_name: 'Test Session 1',
  title: 'First session',
  type: 'daily',
  last_active: '2026-03-19T10:00:00Z',
  message_count: 5,
  project_id: null,
  conversation_id: 'conv-001',
  started_at: '2026-03-19T09:00:00Z',
};

// ---- Helpers ----

function captureStdout() {
  stdoutCapture = [];
  stderrCapture = [];
  process.stdout.write = vi.fn((chunk: unknown) => {
    stdoutCapture.push(String(chunk));
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = vi.fn((chunk: unknown) => {
    stderrCapture.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;
}

function restoreStdout() {
  process.stdout.write = origStdoutWrite;
  process.stderr.write = origStderrWrite;
}

function getStdout(): string {
  return stdoutCapture.join('');
}

function getStdoutJson(): unknown {
  const raw = getStdout().trim();
  return JSON.parse(raw);
}

// ---- Tests ----

describe('CLI session commands', () => {
  let sessionModule: { run: (command: string | null, positional: string[], flags: Record<string, unknown>, jsonMode: boolean) => Promise<void> };

  beforeEach(async () => {
    createMockDb();
    captureStdout();
    // Dynamic import to pick up fresh mocks
    sessionModule = await import('../../../src-tauri/sidecar/cli/commands/session.mjs');
  });

  afterEach(() => {
    restoreStdout();
    vi.clearAllMocks();
  });

  // ========================================
  // session list
  // ========================================
  describe('session list', () => {
    it('returns sessions as JSON array', async () => {
      registerStatement('FROM session_index si', SAMPLE_SESSIONS);

      await sessionModule.run('list', [], {}, true);
      const result = getStdoutJson() as unknown[];

      expect(result).toHaveLength(2);
      expect(result[0]).toHaveProperty('id', 'sess-001');
      expect(result[0]).toHaveProperty('conversationId', 'conv-001');
      expect(result[0]).toHaveProperty('displayName', 'Test Session 1');
      expect(result[0]).toHaveProperty('type', 'daily');
      expect(result[0]).toHaveProperty('lastActive');
      expect(result[0]).toHaveProperty('messageCount', 5);
      expect(result[0]).toHaveProperty('startedAt');
    });

    it('uses outputTable for human-readable format', async () => {
      registerStatement('FROM session_index si', SAMPLE_SESSIONS);

      await sessionModule.run('list', [], {}, false);
      const out = getStdout();

      // Table should contain column headers and data
      expect(out).toContain('sess-001');
      expect(out).toContain('sess-002');
      expect(out).toContain('daily');
      expect(out).toContain('project');
    });

    it('applies default limit of 20', async () => {
      const stmt = registerStatement('FROM session_index si', []);
      await sessionModule.run('list', [], {}, true);

      // The prepare().all() call should have been called with limit=20
      expect(stmt.all).toHaveBeenCalled();
      const callArgs = stmt.all.mock.calls[0];
      // Last param should be 20 (default limit)
      expect(callArgs[callArgs.length - 1]).toBe(20);
    });

    it('clamps limit to [1, 50]', async () => {
      const stmt = registerStatement('FROM session_index si', []);

      await sessionModule.run('list', [], { limit: '0' }, true);
      let callArgs = stmt.all.mock.calls[0];
      expect(callArgs[callArgs.length - 1]).toBe(1);

      stmt.all.mockClear();
      await sessionModule.run('list', [], { limit: '999' }, true);
      callArgs = stmt.all.mock.calls[0];
      expect(callArgs[callArgs.length - 1]).toBe(50);
    });

    it('filters by session type', async () => {
      const stmt = registerStatement('FROM session_index si', []);

      await sessionModule.run('list', [], { type: 'daily' }, true);

      // SQL should include the type filter, and params should include 'daily'
      const callArgs = stmt.all.mock.calls[0];
      expect(callArgs).toContain('daily');
    });

    it('rejects invalid session type', async () => {
      registerStatement('FROM session_index si', []);

      await expect(
        sessionModule.run('list', [], { type: 'bogus' }, true)
      ).rejects.toThrow('process.exit');

      const out = getStdout();
      expect(out).toContain('Invalid session type');
    });

    it('filters by project-id', async () => {
      const stmt = registerStatement('FROM session_index si', []);

      await sessionModule.run('list', [], { 'project-id': 'proj-abc' }, true);

      const callArgs = stmt.all.mock.calls[0];
      expect(callArgs).toContain('proj-abc');
    });

    it('returns camelCase keys in JSON output', async () => {
      registerStatement('FROM session_index si', SAMPLE_SESSIONS);

      await sessionModule.run('list', [], {}, true);
      const result = getStdoutJson() as Record<string, unknown>[];

      // Should NOT have snake_case keys
      expect(result[0]).not.toHaveProperty('conversation_id');
      expect(result[0]).not.toHaveProperty('display_name');
      expect(result[0]).not.toHaveProperty('last_active');
      expect(result[0]).not.toHaveProperty('message_count');
      expect(result[0]).not.toHaveProperty('project_id');
      expect(result[0]).not.toHaveProperty('started_at');
    });

    it('handles empty result set', async () => {
      registerStatement('FROM session_index si', []);

      await sessionModule.run('list', [], {}, true);
      const result = getStdoutJson();
      expect(result).toEqual([]);
    });
  });

  // ========================================
  // session history
  // ========================================
  describe('session history', () => {
    it('returns metadata + paginated messages in JSON', async () => {
      registerStatement('FROM session_index si', [], SAMPLE_META_ROW);
      // Total count
      registerStatement('COUNT(*)', [], { count: 3 });
      // Messages
      registerStatement('FROM messages', SAMPLE_MESSAGES);

      await sessionModule.run('history', ['sess-001'], {}, true);
      const result = getStdoutJson() as Record<string, unknown>;

      expect(result).toHaveProperty('metadata');
      expect(result).toHaveProperty('messages');
      expect(result).toHaveProperty('totalMessages', 3);
      expect(result).toHaveProperty('hasMore');
      expect(result).toHaveProperty('nextOffset');

      const meta = result.metadata as Record<string, unknown>;
      expect(meta).toHaveProperty('id', 'sess-001');
      expect(meta).toHaveProperty('displayName', 'Test Session 1');

      const msgs = result.messages as Record<string, unknown>[];
      expect(msgs).toHaveLength(3);
      expect(msgs[0]).toHaveProperty('role', 'user');
      expect(msgs[0]).toHaveProperty('id', 'msg-001');
      expect(msgs[0]).toHaveProperty('createdAt');
    });

    it('errors when session-id is missing', async () => {
      await expect(
        sessionModule.run('history', [], {}, true)
      ).rejects.toThrow('process.exit');

      const out = getStdout();
      expect(out).toContain('session-id');
    });

    it('scrubs secrets from message content', async () => {
      registerStatement('FROM session_index si', [], SAMPLE_META_ROW);
      registerStatement('COUNT(*)', [], { count: 3 });
      registerStatement('FROM messages', SAMPLE_MESSAGES);

      await sessionModule.run('history', ['sess-001'], {}, true);
      const result = getStdoutJson() as Record<string, unknown>;
      const msgs = result.messages as Record<string, unknown>[];

      // msg-003 contains a secret key pattern
      const msg3 = msgs.find((m) => m.id === 'msg-003');
      expect(msg3).toBeDefined();
      expect(String(msg3!.content)).toContain('[REDACTED]');
      expect(String(msg3!.content)).not.toContain('sk-ant-');
    });

    it('counts tool calls from JSON column', async () => {
      registerStatement('FROM session_index si', [], SAMPLE_META_ROW);
      registerStatement('COUNT(*)', [], { count: 3 });
      registerStatement('FROM messages', SAMPLE_MESSAGES);

      await sessionModule.run('history', ['sess-001'], {}, true);
      const result = getStdoutJson() as Record<string, unknown>;
      const msgs = result.messages as Record<string, unknown>[];

      // msg-002 has 2 tool calls
      const msg2 = msgs.find((m) => m.id === 'msg-002');
      expect(msg2).toHaveProperty('toolCallCount', 2);

      // msg-001 has no tool calls
      const msg1 = msgs.find((m) => m.id === 'msg-001');
      expect(msg1).toHaveProperty('toolCallCount', 0);
    });

    it('applies default limit 50 and offset 0', async () => {
      registerStatement('FROM session_index si', [], SAMPLE_META_ROW);
      const countStmt = registerStatement('COUNT(*)', [], { count: 0 });
      const msgStmt = registerStatement('FROM messages', []);

      await sessionModule.run('history', ['sess-001'], {}, true);

      // Messages query should use limit=50, offset=0
      const callArgs = msgStmt.all.mock.calls[0];
      // Should contain conversation_id, limit, offset
      expect(callArgs).toContain(50);
      expect(callArgs).toContain(0);
    });

    it('clamps limit to [1, 100] and offset to max 10000', async () => {
      registerStatement('FROM session_index si', [], SAMPLE_META_ROW);
      registerStatement('COUNT(*)', [], { count: 0 });
      const msgStmt = registerStatement('FROM messages', []);

      await sessionModule.run('history', ['sess-001'], { limit: '200', offset: '99999' }, true);

      const callArgs = msgStmt.all.mock.calls[0];
      expect(callArgs).toContain(100);   // clamped from 200
      expect(callArgs).toContain(10000); // clamped from 99999
    });

    it('computes hasMore and nextOffset correctly', async () => {
      registerStatement('FROM session_index si', [], SAMPLE_META_ROW);
      registerStatement('COUNT(*)', [], { count: 100 });
      registerStatement('FROM messages', SAMPLE_MESSAGES); // 3 messages returned

      await sessionModule.run('history', ['sess-001'], { offset: '10' }, true);
      const result = getStdoutJson() as Record<string, unknown>;

      expect(result.totalMessages).toBe(100);
      expect(result.hasMore).toBe(true);
      expect(result.nextOffset).toBe(13); // 10 + 3
    });

    it('sets hasMore=false when all messages returned', async () => {
      registerStatement('FROM session_index si', [], SAMPLE_META_ROW);
      registerStatement('COUNT(*)', [], { count: 3 });
      registerStatement('FROM messages', SAMPLE_MESSAGES);

      await sessionModule.run('history', ['sess-001'], {}, true);
      const result = getStdoutJson() as Record<string, unknown>;

      expect(result.hasMore).toBe(false);
      expect(result.nextOffset).toBe(3);
    });

    it('outputs human-readable format with truncated messages', async () => {
      const longContent = 'A'.repeat(300);
      registerStatement('FROM session_index si', [], SAMPLE_META_ROW);
      registerStatement('COUNT(*)', [], { count: 1 });
      registerStatement('FROM messages', [
        { id: 'msg-long', role: 'user', content: longContent, created_at: '2026-03-19T09:00:00Z', tool_calls: null },
      ]);

      await sessionModule.run('history', ['sess-001'], {}, false);
      const out = getStdout();

      // Should contain truncated content (200 chars max)
      expect(out).toContain('[user]');
      expect(out.length).toBeLessThan(longContent.length);
    });

    it('errors when session not found', async () => {
      registerStatement('FROM session_index si', [], undefined);

      await expect(
        sessionModule.run('history', ['nonexistent'], {}, true)
      ).rejects.toThrow('process.exit');

      const out = getStdout();
      expect(out).toContain('not found');
    });
  });

  // ========================================
  // session context
  // ========================================
  describe('session context', () => {
    it('returns full context summary in JSON', async () => {
      // Metadata
      registerStatement('FROM session_index si', [], SAMPLE_META_ROW);
      // First user message
      registerStatement("role = 'user' ORDER BY created_at ASC", [], { content: 'Hello there' });
      // Last user message
      registerStatement("role = 'user' ORDER BY created_at DESC", [], { content: 'Goodbye' });
      // Role counts
      registerStatement('GROUP BY role', [
        { role: 'user', cnt: 3 },
        { role: 'assistant', cnt: 4 },
      ]);
      // Tool calls
      registerStatement('tool_calls IS NOT NULL', [
        { tool_calls: JSON.stringify([{ name: 'Read' }, { name: 'Bash' }, { name: 'Read' }]) },
        { tool_calls: JSON.stringify([{ name: 'Write' }]) },
      ]);

      await sessionModule.run('context', ['sess-001'], {}, true);
      const result = getStdoutJson() as Record<string, unknown>;

      expect(result).toHaveProperty('metadata');
      expect(result).toHaveProperty('firstUserMessage', 'Hello there');
      expect(result).toHaveProperty('lastUserMessage', 'Goodbye');
      expect(result).toHaveProperty('messageCount', 7);
      expect(result).toHaveProperty('userMessageCount', 3);
      expect(result).toHaveProperty('assistantMessageCount', 4);

      const tools = result.topToolNames as string[];
      expect(tools).toBeDefined();
      expect(tools.length).toBeGreaterThan(0);
      // Read appears 2x, should be first
      expect(tools[0]).toContain('Read');
      expect(tools[0]).toContain('2x');
    });

    it('errors when session-id is missing', async () => {
      await expect(
        sessionModule.run('context', [], {}, true)
      ).rejects.toThrow('process.exit');

      const out = getStdout();
      expect(out).toContain('session-id');
    });

    it('scrubs secrets from first and last user messages', async () => {
      registerStatement('FROM session_index si', [], SAMPLE_META_ROW);
      registerStatement("role = 'user' ORDER BY created_at ASC", [], {
        content: 'My key is sk-ant-abcdefghijklmnopqrstuvwxyz1234',
      });
      registerStatement("role = 'user' ORDER BY created_at DESC", [], {
        content: 'Another secret ghp_abcdefghijklmnopqrstuvwxyz123456789012',
      });
      registerStatement('GROUP BY role', []);
      registerStatement('tool_calls IS NOT NULL', []);

      await sessionModule.run('context', ['sess-001'], {}, true);
      const result = getStdoutJson() as Record<string, unknown>;

      expect(String(result.firstUserMessage)).toContain('[REDACTED]');
      expect(String(result.firstUserMessage)).not.toContain('sk-ant-');
      expect(String(result.lastUserMessage)).toContain('[REDACTED]');
      expect(String(result.lastUserMessage)).not.toContain('ghp_');
    });

    it('handles null first/last messages gracefully', async () => {
      registerStatement('FROM session_index si', [], SAMPLE_META_ROW);
      registerStatement("role = 'user' ORDER BY created_at ASC", [], undefined);
      registerStatement("role = 'user' ORDER BY created_at DESC", [], undefined);
      registerStatement('GROUP BY role', []);
      registerStatement('tool_calls IS NOT NULL', []);

      await sessionModule.run('context', ['sess-001'], {}, true);
      const result = getStdoutJson() as Record<string, unknown>;

      expect(result.firstUserMessage).toBeNull();
      expect(result.lastUserMessage).toBeNull();
    });

    it('handles tool_name as well as name in tool_calls', async () => {
      registerStatement('FROM session_index si', [], SAMPLE_META_ROW);
      registerStatement("role = 'user' ORDER BY created_at ASC", [], { content: 'hi' });
      registerStatement("role = 'user' ORDER BY created_at DESC", [], { content: 'bye' });
      registerStatement('GROUP BY role', [{ role: 'user', cnt: 1 }, { role: 'assistant', cnt: 1 }]);
      registerStatement('tool_calls IS NOT NULL', [
        { tool_calls: JSON.stringify([{ tool_name: 'Grep' }, { name: 'Bash' }]) },
      ]);

      await sessionModule.run('context', ['sess-001'], {}, true);
      const result = getStdoutJson() as Record<string, unknown>;

      const tools = result.topToolNames as string[];
      const toolNames = tools.map(t => t.split(' (')[0]);
      expect(toolNames).toContain('Grep');
      expect(toolNames).toContain('Bash');
    });

    it('limits to top 10 tools', async () => {
      registerStatement('FROM session_index si', [], SAMPLE_META_ROW);
      registerStatement("role = 'user' ORDER BY created_at ASC", [], { content: 'hi' });
      registerStatement("role = 'user' ORDER BY created_at DESC", [], { content: 'bye' });
      registerStatement('GROUP BY role', []);

      // Generate 15 distinct tool names
      const toolCalls = Array.from({ length: 15 }, (_, i) => ({ name: `Tool${i}` }));
      registerStatement('tool_calls IS NOT NULL', [
        { tool_calls: JSON.stringify(toolCalls) },
      ]);

      await sessionModule.run('context', ['sess-001'], {}, true);
      const result = getStdoutJson() as Record<string, unknown>;

      expect((result.topToolNames as string[]).length).toBeLessThanOrEqual(10);
    });

    it('handles malformed tool_calls JSON gracefully', async () => {
      registerStatement('FROM session_index si', [], SAMPLE_META_ROW);
      registerStatement("role = 'user' ORDER BY created_at ASC", [], { content: 'hi' });
      registerStatement("role = 'user' ORDER BY created_at DESC", [], { content: 'bye' });
      registerStatement('GROUP BY role', [{ role: 'user', cnt: 1 }]);
      registerStatement('tool_calls IS NOT NULL', [
        { tool_calls: 'not valid json{{{' },
        { tool_calls: JSON.stringify([{ name: 'Read' }]) },
      ]);

      await sessionModule.run('context', ['sess-001'], {}, true);
      const result = getStdoutJson() as Record<string, unknown>;

      // Should still include the valid tool
      const tools = result.topToolNames as string[];
      expect(tools.length).toBe(1);
      expect(tools[0]).toContain('Read');
    });

    it('outputs human-readable format', async () => {
      registerStatement('FROM session_index si', [], SAMPLE_META_ROW);
      registerStatement("role = 'user' ORDER BY created_at ASC", [], { content: 'Hello' });
      registerStatement("role = 'user' ORDER BY created_at DESC", [], { content: 'Bye' });
      registerStatement('GROUP BY role', [{ role: 'user', cnt: 2 }, { role: 'assistant', cnt: 3 }]);
      registerStatement('tool_calls IS NOT NULL', []);

      await sessionModule.run('context', ['sess-001'], {}, false);
      const out = getStdout();

      expect(out).toContain('Test Session 1');
      expect(out).toContain('daily');
      expect(out).toContain('Hello');
    });
  });

  // ========================================
  // Unknown/missing subcommand
  // ========================================
  describe('subcommand routing', () => {
    it('errors on unknown subcommand', async () => {
      await expect(
        sessionModule.run('bogus', [], {}, true)
      ).rejects.toThrow('process.exit');

      const out = getStdout();
      expect(out).toContain('Unknown');
    });

    it('errors on missing subcommand', async () => {
      await expect(
        sessionModule.run(null, [], {}, true)
      ).rejects.toThrow('process.exit');
    });
  });

  // ========================================
  // DB lifecycle
  // ========================================
  describe('database lifecycle', () => {
    it('closes the database after list command', async () => {
      registerStatement('FROM session_index si', []);

      await sessionModule.run('list', [], {}, true);
      expect(mockDb.close).toHaveBeenCalled();
    });

    it('closes the database after history command', async () => {
      registerStatement('FROM session_index si', [], SAMPLE_META_ROW);
      registerStatement('COUNT(*)', [], { count: 0 });
      registerStatement('FROM messages', []);

      await sessionModule.run('history', ['sess-001'], {}, true);
      expect(mockDb.close).toHaveBeenCalled();
    });

    it('closes the database after context command', async () => {
      registerStatement('FROM session_index si', [], SAMPLE_META_ROW);
      registerStatement("role = 'user' ORDER BY created_at ASC", [], undefined);
      registerStatement("role = 'user' ORDER BY created_at DESC", [], undefined);
      registerStatement('GROUP BY role', []);
      registerStatement('tool_calls IS NOT NULL', []);

      await sessionModule.run('context', ['sess-001'], {}, true);
      expect(mockDb.close).toHaveBeenCalled();
    });
  });
});
