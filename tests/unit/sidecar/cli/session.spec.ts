/**
 * CLI Session Command Tests
 *
 * Tests the `orion session` CLI command group via subprocess execution:
 * - session list: List sessions with optional type/limit/project-id filters
 * - session history: Paginated message history with secret scrubbing
 * - session context: Session summary with tool usage stats
 *
 * Each test runs the CLI binary against a pre-seeded SQLite database
 * to verify end-to-end correctness.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { join } from 'path';
import {
  createTestDir,
  createTestDb,
  writeConfig,
  runCliJson,
  runCli,
  cleanupTestDir,
} from './helpers';

let testDir: string;
let dbPath: string;
let configPath: string;

const SEED_DATA = `
  -- Session 1: project type
  INSERT INTO session_index VALUES ('si_1', 'conv_1', 'project', 'Test Project Session', '2026-03-19T10:00:00Z', 1, 0, 0);
  INSERT INTO conversations VALUES ('conv_1', 'My Project Session', NULL, NULL, 'project', 'proj_test', '2026-03-19T09:00:00Z', '2026-03-19T10:30:00Z', 3, NULL, 0, 0, '0.00');

  -- Session 2: adhoc type
  INSERT INTO session_index VALUES ('si_2', 'conv_2', 'adhoc', 'Quick Chat', '2026-03-19T09:00:00Z', 1, 0, 0);
  INSERT INTO conversations VALUES ('conv_2', 'Quick Question', NULL, NULL, 'adhoc', NULL, '2026-03-19T08:00:00Z', '2026-03-19T09:15:00Z', 2, NULL, 0, 0, '0.00');

  -- Session 3: daily type
  INSERT INTO session_index VALUES ('si_3', 'conv_3', 'daily', 'Daily Standup', '2026-03-19T08:00:00Z', 1, 0, 0);
  INSERT INTO conversations VALUES ('conv_3', 'Morning Standup', NULL, NULL, 'daily', NULL, '2026-03-19T07:00:00Z', '2026-03-19T08:00:00Z', 1, NULL, 0, 0, '0.00');

  -- Session 4: inactive session (should be excluded from list)
  INSERT INTO session_index VALUES ('si_4', 'conv_4', 'adhoc', 'Archived Session', '2026-03-18T10:00:00Z', 0, 0, 0);
  INSERT INTO conversations VALUES ('conv_4', 'Old Session', NULL, NULL, 'adhoc', NULL, '2026-03-18T09:00:00Z', '2026-03-18T10:00:00Z', 0, NULL, 0, 0, '0.00');

  -- Messages for session 1 (conv_1)
  INSERT INTO messages VALUES ('msg_1', 'conv_1', 'user', 'Hello this is a test with secret sk-ant-test12345678901234567890', NULL, NULL, '2026-03-19T10:00:00Z', NULL, 0, 0, 0, 0, 0.0, 0, NULL, NULL);
  INSERT INTO messages VALUES ('msg_2', 'conv_1', 'assistant', 'Sure I can help with that', '[{"name":"Read","input":{"file":"test.ts"}},{"name":"Bash","input":{"cmd":"ls"}}]', NULL, '2026-03-19T10:01:00Z', NULL, 0, 0, 0, 0, 0.0, 0, NULL, NULL);
  INSERT INTO messages VALUES ('msg_3', 'conv_1', 'user', 'Thanks for the help', NULL, NULL, '2026-03-19T10:02:00Z', NULL, 0, 0, 0, 0, 0.0, 0, NULL, NULL);

  -- Messages for session 2 (conv_2)
  INSERT INTO messages VALUES ('msg_4', 'conv_2', 'user', 'Quick question about config', NULL, NULL, '2026-03-19T09:00:00Z', NULL, 0, 0, 0, 0, 0.0, 0, NULL, NULL);
  INSERT INTO messages VALUES ('msg_5', 'conv_2', 'assistant', 'The config file is at /etc/config.json', '[{"name":"Read","input":{"file":"config.json"}}]', NULL, '2026-03-19T09:01:00Z', NULL, 0, 0, 0, 0, 0.0, 0, NULL, NULL);
`;

beforeAll(() => {
  testDir = createTestDir('session');
  dbPath = join(testDir, 'orion.db');
  createTestDb(dbPath, SEED_DATA);
  configPath = writeConfig(testDir, dbPath);
});

afterAll(() => {
  cleanupTestDir(testDir);
});

describe('orion session list', () => {
  it('returns an array of active sessions in JSON mode', () => {
    const { data, code } = runCliJson(['session', 'list'], configPath);
    expect(code).toBe(0);
    expect(Array.isArray(data)).toBe(true);
    const sessions = data as Array<Record<string, unknown>>;
    // Should return 3 active sessions (si_4 is inactive)
    expect(sessions.length).toBe(3);
  });

  it('returns sessions sorted by lastActive descending', () => {
    const { data } = runCliJson(['session', 'list'], configPath);
    const sessions = data as Array<{ lastActive: string }>;
    // si_1 (10:00) > si_2 (09:00) > si_3 (08:00)
    expect(sessions[0].lastActive).toBe('2026-03-19T10:00:00Z');
    expect(sessions[1].lastActive).toBe('2026-03-19T09:00:00Z');
    expect(sessions[2].lastActive).toBe('2026-03-19T08:00:00Z');
  });

  it('outputs camelCase keys in JSON mode', () => {
    const { data } = runCliJson(['session', 'list'], configPath);
    const sessions = data as Array<Record<string, unknown>>;
    const first = sessions[0];
    // Verify camelCase conversion happened
    expect(first).toHaveProperty('id');
    expect(first).toHaveProperty('conversationId');
    expect(first).toHaveProperty('displayName');
    expect(first).toHaveProperty('lastActive');
    expect(first).toHaveProperty('messageCount');
    expect(first).toHaveProperty('projectId');
    expect(first).toHaveProperty('startedAt');
    // Should NOT have snake_case keys
    expect(first).not.toHaveProperty('conversation_id');
    expect(first).not.toHaveProperty('display_name');
    expect(first).not.toHaveProperty('last_active');
  });

  it('filters by --type project', () => {
    const { data, code } = runCliJson(['session', 'list', '--type', 'project'], configPath);
    expect(code).toBe(0);
    const sessions = data as Array<{ type: string }>;
    expect(sessions.length).toBe(1);
    expect(sessions[0].type).toBe('project');
  });

  it('filters by --type adhoc', () => {
    const { data, code } = runCliJson(['session', 'list', '--type', 'adhoc'], configPath);
    expect(code).toBe(0);
    const sessions = data as Array<{ type: string }>;
    // Only si_2 is active adhoc (si_4 is inactive)
    expect(sessions.length).toBe(1);
    expect(sessions[0].type).toBe('adhoc');
  });

  it('respects --limit flag', () => {
    const { data, code } = runCliJson(['session', 'list', '--limit', '2'], configPath);
    expect(code).toBe(0);
    const sessions = data as Array<Record<string, unknown>>;
    expect(sessions.length).toBe(2);
  });

  it('returns error for invalid session type', () => {
    const { data, code } = runCliJson(['session', 'list', '--type', 'invalid'], configPath);
    expect(code).toBe(1);
    const error = data as { error: string };
    expect(error.error).toContain('Invalid session type');
    expect(error.error).toContain('invalid');
  });
});

describe('orion session history', () => {
  it('returns metadata and messages for a valid session', () => {
    const { data, code } = runCliJson(['session', 'history', 'si_1'], configPath);
    expect(code).toBe(0);

    const result = data as {
      metadata: Record<string, unknown>;
      messages: Array<Record<string, unknown>>;
      totalMessages: number;
      hasMore: boolean;
      nextOffset: number;
    };

    expect(result.metadata).toBeDefined();
    expect(result.metadata.id).toBe('si_1');
    expect(result.metadata.type).toBe('project');
    expect(result.messages).toBeInstanceOf(Array);
    expect(result.messages.length).toBe(3);
    expect(result.totalMessages).toBe(3);
    expect(result.hasMore).toBe(false);
  });

  it('returns error when session ID is missing', () => {
    const { data, code } = runCliJson(['session', 'history'], configPath);
    expect(code).toBe(1);
    const error = data as { error: string };
    expect(error.error).toContain('Invalid usage');
  });

  it('returns error for nonexistent session', () => {
    const { data, code } = runCliJson(['session', 'history', 'si_nonexistent'], configPath);
    expect(code).toBe(1);
    const error = data as { error: string };
    expect(error.error).toContain('Session not found');
  });

  it('scrubs secrets from message content', () => {
    const { data, code } = runCliJson(['session', 'history', 'si_1'], configPath);
    expect(code).toBe(0);

    const result = data as {
      messages: Array<{ content: string; role: string }>;
    };

    // Find the user message that had the secret
    const userMsg = result.messages.find(m => m.role === 'user' && m.content.includes('test'));
    expect(userMsg).toBeDefined();
    // The sk-ant- pattern should be replaced with [REDACTED]
    expect(userMsg!.content).toContain('[REDACTED]');
    expect(userMsg!.content).not.toContain('sk-ant-test12345678901234567890');
  });

  it('includes toolCallCount for messages with tool_calls', () => {
    const { data } = runCliJson(['session', 'history', 'si_1'], configPath);
    const result = data as {
      messages: Array<{ role: string; toolCallCount: number }>;
    };

    // The assistant message had 2 tool calls (Read, Bash)
    const assistantMsg = result.messages.find(m => m.role === 'assistant');
    expect(assistantMsg).toBeDefined();
    expect(assistantMsg!.toolCallCount).toBe(2);

    // User messages have 0 tool calls
    const userMsg = result.messages.find(m => m.role === 'user');
    expect(userMsg!.toolCallCount).toBe(0);
  });

  it('supports pagination with --offset and --limit', () => {
    const { data, code } = runCliJson(
      ['session', 'history', 'si_1', '--offset', '1', '--limit', '1'],
      configPath,
    );
    expect(code).toBe(0);

    const result = data as {
      messages: Array<{ id: string }>;
      totalMessages: number;
      hasMore: boolean;
      nextOffset: number;
    };

    expect(result.messages.length).toBe(1);
    // Offset 1, limit 1 => msg_2 (the second message by created_at ASC)
    expect(result.messages[0].id).toBe('msg_2');
    expect(result.totalMessages).toBe(3);
    expect(result.hasMore).toBe(true);
    expect(result.nextOffset).toBe(2);
  });

  it('returns hasMore=false when all messages are retrieved', () => {
    const { data } = runCliJson(
      ['session', 'history', 'si_1', '--limit', '100'],
      configPath,
    );

    const result = data as { hasMore: boolean; nextOffset: number };
    expect(result.hasMore).toBe(false);
    expect(result.nextOffset).toBe(3);
  });
});

describe('orion session context', () => {
  it('returns session context summary', () => {
    const { data, code } = runCliJson(['session', 'context', 'si_1'], configPath);
    expect(code).toBe(0);

    const result = data as {
      metadata: Record<string, unknown>;
      firstUserMessage: string;
      lastUserMessage: string;
      messageCount: number;
      userMessageCount: number;
      assistantMessageCount: number;
      topToolNames: string[];
    };

    expect(result.metadata.id).toBe('si_1');
    expect(result.userMessageCount).toBe(2);
    expect(result.assistantMessageCount).toBe(1);
    expect(result.messageCount).toBe(3);
  });

  it('scrubs secrets from first and last user messages', () => {
    const { data } = runCliJson(['session', 'context', 'si_1'], configPath);

    const result = data as {
      firstUserMessage: string;
      lastUserMessage: string;
    };

    // First user message contained the secret
    expect(result.firstUserMessage).toContain('[REDACTED]');
    expect(result.firstUserMessage).not.toContain('sk-ant-test');
    // Last user message was clean
    expect(result.lastUserMessage).toBe('Thanks for the help');
  });

  it('returns top tool names sorted by frequency', () => {
    const { data } = runCliJson(['session', 'context', 'si_1'], configPath);

    const result = data as { topToolNames: string[] };
    // Session 1 has one assistant message with [Read, Bash] tool calls
    expect(result.topToolNames).toHaveLength(2);
    // Both tools used once, check both appear
    const toolStr = result.topToolNames.join(',');
    expect(toolStr).toContain('Read');
    expect(toolStr).toContain('Bash');
    // Each should have (1x) suffix
    expect(result.topToolNames[0]).toContain('(1x)');
  });

  it('returns error when session ID is missing', () => {
    const { data, code } = runCliJson(['session', 'context'], configPath);
    expect(code).toBe(1);
    const error = data as { error: string };
    expect(error.error).toContain('Invalid usage');
  });

  it('returns error for nonexistent session', () => {
    const { data, code } = runCliJson(['session', 'context', 'si_nope'], configPath);
    expect(code).toBe(1);
    const error = data as { error: string };
    expect(error.error).toContain('Session not found');
  });
});

describe('orion session router', () => {
  it('returns error for unknown session subcommand', () => {
    const { data, code } = runCliJson(['session', 'bogus'], configPath);
    expect(code).toBe(1);
    const error = data as { error: string };
    expect(error.error).toContain('Unknown session command');
  });
});
