/**
 * CCW CLI Session Discovery Tests
 *
 * Tests for locating native CLI session files on disk.
 * Claude: direct lookup by nativeSessionId
 * Gemini: time-based matching via SHA-256 project hash
 * Codex: date-dir scoped with UUID filename match + time-based fallback
 * Qwen: Claude-style path encoding with direct lookup + time-based fallback
 *
 * Strategy: Since session-discovery.mjs imports { homedir } from 'os',
 * and mocking Node builtins in ESM is unreliable, we create real temp
 * fixtures under the actual homedir paths that the functions will look up.
 * To avoid polluting the real home directory, we use unique test-scoped
 * subdirectory names that won't collide.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { join } from 'path';
import { mkdirSync, writeFileSync, rmSync } from 'fs';
import { homedir, tmpdir } from 'os';
import { createHash } from 'crypto';

// Use a unique CWD that won't collide with real projects.
// The encoded/hashed paths under ~/.claude/ and ~/.gemini/ are unique
// per CWD, so test files won't collide with real data.
const TEST_CWD = `/tmp/ccw-discovery-test-${process.pid}-${Date.now()}`;

const HOME = homedir();

// Codex date-dir tests need unique year values per pool to avoid cleanup races
// when vitest runs the same file in multiple workspace projects (unit + xstate-tests).
// process.pid is shared across pools, so we use a random base to ensure
// no two concurrent executions collide on the same ~/.codex/sessions/<year>/ path.
const CODEX_YEAR_BASE = 4000 + Math.floor(Math.random() * 5000);

// Computed paths that the module will look up
function claudeProjectDir(cwd: string): string {
  const encoded = cwd.replace(/\//g, '-');
  return join(HOME, '.claude', 'projects', encoded);
}

function geminiChatsDir(cwd: string): string {
  const hash = createHash('sha256').update(cwd).digest('hex');
  return join(HOME, '.gemini', 'tmp', hash, 'chats');
}

// Track all created directories for cleanup
const createdDirs: string[] = [];

let discoveryModule: any;

beforeEach(async () => {
  // Dynamic import to get a fresh module each time
  const { vi: viInstance } = await import('vitest');
  viInstance.resetModules();
  discoveryModule = await import(
    '../../../../src-tauri/sidecar/ccw/cli/session-discovery.mjs'
  );
});

afterEach(() => {
  // Clean up all test-created directories
  for (const dir of createdDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
  createdDirs.length = 0;
});

// ── Helpers ─────────────────────────────────────────────────────────────────

function computeHash(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

function createClaudeSessionFile(
  cwd: string,
  sessionId: string,
  content = '',
): string {
  const dir = claudeProjectDir(cwd);
  mkdirSync(dir, { recursive: true });
  if (!createdDirs.includes(dir)) createdDirs.push(dir);

  const filePath = join(dir, `${sessionId}.jsonl`);
  writeFileSync(
    filePath,
    content ||
      '{"type":"system","subtype":"init","session_id":"' +
        sessionId +
        '","timestamp":"2026-03-21T10:00:00.000Z"}\n',
  );
  return filePath;
}

function createGeminiSessionFile(
  cwd: string,
  filename: string,
  startTime: string,
): string {
  const chatsDir = geminiChatsDir(cwd);
  mkdirSync(chatsDir, { recursive: true });
  // Track the top-level .gemini/tmp/<hash> dir for cleanup
  const hash = computeHash(cwd);
  const hashDir = join(HOME, '.gemini', 'tmp', hash);
  if (!createdDirs.includes(hashDir)) createdDirs.push(hashDir);

  const filePath = join(chatsDir, filename);
  // Match real Gemini session format: uses `sessionId` (UUID), not `id`
  const sessionUuid = filename.replace('session-', '').replace('.json', '') + '-uuid';
  const session = {
    sessionId: sessionUuid,
    projectHash: hash,
    startTime,
    messages: [{ role: 'user', parts: [{ text: 'hello' }] }],
  };
  writeFileSync(filePath, JSON.stringify(session));
  return filePath;
}

function createCodexSessionFile(
  dateDir: string,
  filename: string,
  content: string,
): string {
  const fullDir = join(HOME, '.codex', 'sessions', ...dateDir.split('/'));
  mkdirSync(fullDir, { recursive: true });
  // Track top-level year dir for cleanup
  const topDir = join(HOME, '.codex', 'sessions', dateDir.split('/')[0]);
  if (!createdDirs.includes(topDir)) createdDirs.push(topDir);

  const filePath = join(fullDir, filename);
  writeFileSync(filePath, content);
  return filePath;
}

function createQwenSessionFile(
  cwd: string,
  sessionId: string,
  content: string,
): string {
  const encodedCwd = cwd.replace(/\//g, '-');
  const chatsDir = join(HOME, '.qwen', 'projects', encodedCwd, 'chats');
  mkdirSync(chatsDir, { recursive: true });
  const projectDir = join(HOME, '.qwen', 'projects', encodedCwd);
  if (!createdDirs.includes(projectDir)) createdDirs.push(projectDir);

  const filePath = join(chatsDir, `${sessionId}.jsonl`);
  writeFileSync(filePath, content);
  return filePath;
}

// ── geminiProjectHash ───────────────────────────────────────────────────────

describe('geminiProjectHash', () => {
  it('returns a 64-char hex string', () => {
    const hash = discoveryModule.geminiProjectHash('/some/path');
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
  });

  it('is deterministic (same input returns same output)', () => {
    const h1 = discoveryModule.geminiProjectHash('/Users/test/project');
    const h2 = discoveryModule.geminiProjectHash('/Users/test/project');
    expect(h1).toBe(h2);
  });

  it('different inputs produce different hashes', () => {
    const h1 = discoveryModule.geminiProjectHash('/path/a');
    const h2 = discoveryModule.geminiProjectHash('/path/b');
    expect(h1).not.toBe(h2);
  });

  it('matches Node crypto SHA-256 output', () => {
    const input = '/Users/example/Desktop/orion-butler';
    const expected = computeHash(input);
    const result = discoveryModule.geminiProjectHash(input);
    expect(result).toBe(expected);
  });
});

// ── encodeClaudeCwd ─────────────────────────────────────────────────────────

describe('encodeClaudeCwd', () => {
  it('encodes /Users/example/Desktop to -Users-example-Desktop', () => {
    const result = discoveryModule.encodeClaudeCwd('/Users/example/Desktop');
    expect(result).toBe('-Users-example-Desktop');
  });

  it('handles root / as -', () => {
    const result = discoveryModule.encodeClaudeCwd('/');
    expect(result).toBe('-');
  });

  it('encodes a complex path correctly', () => {
    const result = discoveryModule.encodeClaudeCwd(
      '/Users/example/Desktop/orion-butler',
    );
    expect(result).toBe('-Users-example-Desktop-orion-butler');
  });

  it('handles path without leading slash', () => {
    const result = discoveryModule.encodeClaudeCwd('relative/path');
    expect(result).toBe('relative-path');
  });
});

// ── discoverClaudeSession ───────────────────────────────────────────────────

describe('discoverClaudeSession', () => {
  it('returns DiscoveredSession when file exists with correct path', () => {
    const sessionId = 'sess-abc123';
    const expectedPath = createClaudeSessionFile(TEST_CWD, sessionId);

    const result = discoveryModule.discoverClaudeSession({
      tool: 'claude',
      nativeSessionId: sessionId,
      dir: TEST_CWD,
    });

    expect(result).not.toBeNull();
    expect(result.filePath).toBe(expectedPath);
    expect(result.tool).toBe('claude');
    expect(result.sessionId).toBe(sessionId);
  });

  it('returns null when nativeSessionId is missing', () => {
    const result = discoveryModule.discoverClaudeSession({
      tool: 'claude',
      dir: TEST_CWD,
    });
    expect(result).toBeNull();
  });

  it('returns null when dir is missing', () => {
    const result = discoveryModule.discoverClaudeSession({
      tool: 'claude',
      nativeSessionId: 'sess-abc123',
    });
    expect(result).toBeNull();
  });

  it('returns null when file does not exist on disk', () => {
    const result = discoveryModule.discoverClaudeSession({
      tool: 'claude',
      nativeSessionId: 'nonexistent-session-' + Date.now(),
      dir: TEST_CWD,
    });
    expect(result).toBeNull();
  });

  it('has confidence 1.0', () => {
    const sessionId = 'sess-confident';
    createClaudeSessionFile(TEST_CWD, sessionId);

    const result = discoveryModule.discoverClaudeSession({
      tool: 'claude',
      nativeSessionId: sessionId,
      dir: TEST_CWD,
    });

    expect(result).not.toBeNull();
    expect(result.confidence).toBe(1.0);
  });
});

// ── discoverGeminiSession ───────────────────────────────────────────────────

describe('discoverGeminiSession', () => {
  it('returns DiscoveredSession when file matches within 60s window', () => {
    const execTime = '2026-03-21T10:00:00.000Z';
    const sessionStartTime = '2026-03-21T10:00:05.000Z'; // 5s delta
    createGeminiSessionFile(TEST_CWD, 'session-xyz.json', sessionStartTime);

    const result = discoveryModule.discoverGeminiSession({
      tool: 'gemini',
      dir: TEST_CWD,
      timestamp: execTime,
    });

    expect(result).not.toBeNull();
    expect(result.tool).toBe('gemini');
    expect(result.filePath).toContain('session-xyz.json');
    expect(result.sessionId).toBe('xyz-uuid');
    expect(result.confidence).toBeGreaterThan(0);
    expect(result.confidence).toBeLessThanOrEqual(1.0);
  });

  it('returns null when no files within time window', () => {
    // Session 2.5 minutes away from execution time (150s > 60s window)
    const execTime = '2026-03-21T10:00:00.000Z';
    const sessionStartTime = '2026-03-21T10:02:30.000Z';
    createGeminiSessionFile(TEST_CWD, 'session-far.json', sessionStartTime);

    const result = discoveryModule.discoverGeminiSession({
      tool: 'gemini',
      dir: TEST_CWD,
      timestamp: execTime,
    });

    expect(result).toBeNull();
  });

  it('returns null when chats directory does not exist', () => {
    // Use a unique CWD that has no fixture files
    const result = discoveryModule.discoverGeminiSession({
      tool: 'gemini',
      dir: `/tmp/ccw-no-chats-${Date.now()}`,
      timestamp: '2026-03-21T10:00:00.000Z',
    });
    expect(result).toBeNull();
  });

  it('returns null when dir is missing', () => {
    const result = discoveryModule.discoverGeminiSession({
      tool: 'gemini',
      timestamp: '2026-03-21T10:00:00.000Z',
    });
    expect(result).toBeNull();
  });

  it('returns null when timestamp is missing', () => {
    createGeminiSessionFile(
      TEST_CWD,
      'session-x.json',
      '2026-03-21T10:00:00.000Z',
    );
    const result = discoveryModule.discoverGeminiSession({
      tool: 'gemini',
      dir: TEST_CWD,
    });
    expect(result).toBeNull();
  });

  it('picks the closest match when multiple candidates exist', () => {
    const execTime = '2026-03-21T10:00:00.000Z';

    // Session A: 30s away
    createGeminiSessionFile(
      TEST_CWD,
      'session-aaa.json',
      '2026-03-21T10:00:30.000Z',
    );

    // Session B: 5s away (closer)
    createGeminiSessionFile(
      TEST_CWD,
      'session-bbb.json',
      '2026-03-21T10:00:05.000Z',
    );

    const result = discoveryModule.discoverGeminiSession({
      tool: 'gemini',
      dir: TEST_CWD,
      timestamp: execTime,
    });

    expect(result).not.toBeNull();
    expect(result.filePath).toContain('session-bbb.json');
  });

  it('confidence decreases with time delta', () => {
    // We need two separate CWDs so they don't share a chats dir
    const cwdClose = TEST_CWD + '/close';
    const cwdFar = TEST_CWD + '/far';
    const execTime = '2026-03-21T10:00:00.000Z';

    // Close match: 1s delta
    createGeminiSessionFile(
      cwdClose,
      'session-close.json',
      '2026-03-21T10:00:01.000Z',
    );

    const closeResult = discoveryModule.discoverGeminiSession({
      tool: 'gemini',
      dir: cwdClose,
      timestamp: execTime,
    });

    // Far match: 50s delta
    createGeminiSessionFile(
      cwdFar,
      'session-far.json',
      '2026-03-21T10:00:50.000Z',
    );

    const farResult = discoveryModule.discoverGeminiSession({
      tool: 'gemini',
      dir: cwdFar,
      timestamp: execTime,
    });

    expect(closeResult).not.toBeNull();
    expect(farResult).not.toBeNull();
    expect(closeResult.confidence).toBeGreaterThan(farResult.confidence);
  });
});

// ── discoverCodexSession ───────────────────────────────────────────────────

describe('discoverCodexSession', () => {
  // Each test uses a unique year to avoid cross-pool cleanup races.
  // Vitest runs tests in parallel across pools (unit + xstate-tests),
  // and shared year dirs under ~/.codex/sessions/ cause cleanup collisions.

  it('finds session by UUID in filename when nativeSessionId exists', () => {
    const y = CODEX_YEAR_BASE;
    const uuid = '019d134c-b866-7202-a374-a0bbafadf62d';
    const dateDir = `${y}/03/21`;
    const filename = `rollout-${y}-03-21T19-08-08-${uuid}.jsonl`;
    const content = `{"type":"session_meta","timestamp":"${y}-03-21T19:08:08.000Z","payload":{"id":"${uuid}","cwd":"/Users/example"}}\n`;
    const expectedPath = createCodexSessionFile(dateDir, filename, content);

    const result = discoveryModule.discoverCodexSession({
      tool: 'codex',
      nativeSessionId: uuid,
      timestamp: `${y}-03-21T19:08:08.000Z`,
    });

    expect(result).not.toBeNull();
    expect(result.filePath).toBe(expectedPath);
    expect(result.tool).toBe('codex');
    expect(result.sessionId).toBe(uuid);
    expect(result.confidence).toBe(1.0);
  });

  it('falls back to time-based match when nativeSessionId is null', () => {
    const y = CODEX_YEAR_BASE + 1;
    const uuid = '019d134c-b866-7202-a374-a0bbafadf62d';
    const dateDir = `${y}/03/21`;
    const filename = `rollout-${y}-03-21T19-08-08-${uuid}.jsonl`;
    // Session started at 19:08:08 UTC
    const content = `{"type":"session_meta","timestamp":"${y}-03-21T19:08:08.000Z","payload":{"id":"${uuid}","cwd":"/Users/example"}}\n`;
    createCodexSessionFile(dateDir, filename, content);

    const result = discoveryModule.discoverCodexSession({
      tool: 'codex',
      nativeSessionId: null,
      // Execution timestamp 10s after session start — within 60s window
      timestamp: `${y}-03-21T19:08:18.000Z`,
    });

    expect(result).not.toBeNull();
    expect(result.tool).toBe('codex');
    expect(result.confidence).toBeGreaterThan(0);
    expect(result.confidence).toBeLessThanOrEqual(1.0);
  });

  it('returns null when no matching session in date dir', () => {
    const y = CODEX_YEAR_BASE + 2;
    const dateDir = `${y}/03/21`;
    const filename = `rollout-${y}-03-21T19-08-08-abc123.jsonl`;
    const content = `{"type":"session_meta","timestamp":"${y}-03-21T19:08:08.000Z","payload":{"id":"abc123","cwd":"/Users/example"}}\n`;
    createCodexSessionFile(dateDir, filename, content);

    const result = discoveryModule.discoverCodexSession({
      tool: 'codex',
      nativeSessionId: 'nonexistent-uuid',
      timestamp: `${y}-03-21T22:00:00.000Z`, // Far from 19:08:08 (>60s)
    });

    expect(result).toBeNull();
  });

  it('returns null when date dir does not exist', () => {
    const result = discoveryModule.discoverCodexSession({
      tool: 'codex',
      nativeSessionId: 'some-uuid',
      timestamp: '2099-01-01T10:00:00.000Z', // A date dir that definitely doesn't exist
    });

    expect(result).toBeNull();
  });

  it('returns null when timestamp is missing', () => {
    const result = discoveryModule.discoverCodexSession({
      tool: 'codex',
      nativeSessionId: 'some-uuid',
    });

    expect(result).toBeNull();
  });

  it('returns null for invalid timestamp', () => {
    const result = discoveryModule.discoverCodexSession({
      tool: 'codex',
      nativeSessionId: 'some-uuid',
      timestamp: 'not-a-date',
    });

    expect(result).toBeNull();
  });

  it('handles +1 day timezone fallback (session in next day dir)', () => {
    const y = CODEX_YEAR_BASE + 3;
    // execution.timestamp is ${y}-03-21T23:50:00Z (UTC)
    // But Codex stored in local date dir ${y}/03/22 (because local time is ahead)
    const uuid = '019d134c-timezone-test-uuid';
    const dateDir = `${y}/03/22`; // Next day
    const filename = `rollout-${y}-03-22T00-08-08-${uuid}.jsonl`;
    // Session's actual timestamp is close to execution time
    const content = `{"type":"session_meta","timestamp":"${y}-03-21T23:50:05.000Z","payload":{"id":"${uuid}","cwd":"/Users/example"}}\n`;
    createCodexSessionFile(dateDir, filename, content);

    const result = discoveryModule.discoverCodexSession({
      tool: 'codex',
      nativeSessionId: uuid,
      // Primary date dir would be ${y}/03/21, but file is in ${y}/03/22
      timestamp: `${y}-03-21T23:50:00.000Z`,
    });

    expect(result).not.toBeNull();
    expect(result.tool).toBe('codex');
    expect(result.sessionId).toBe(uuid);
    expect(result.confidence).toBe(1.0);
  });

  it('handles -1 day timezone fallback (session in previous day dir)', () => {
    const y = CODEX_YEAR_BASE + 4;
    // execution.timestamp is ${y}-03-22T00:10:00Z (UTC)
    // But Codex stored in local date dir ${y}/03/21 (because local time is behind)
    const uuid = '019d134c-prev-day-test';
    const dateDir = `${y}/03/21`; // Previous day
    const filename = `rollout-${y}-03-21T17-08-08-${uuid}.jsonl`;
    // Session's actual timestamp is close to execution time
    const content = `{"type":"session_meta","timestamp":"${y}-03-22T00:09:55.000Z","payload":{"id":"${uuid}","cwd":"/Users/example"}}\n`;
    createCodexSessionFile(dateDir, filename, content);

    const result = discoveryModule.discoverCodexSession({
      tool: 'codex',
      nativeSessionId: uuid,
      // Primary date dir would be ${y}/03/22, but file is in ${y}/03/21
      timestamp: `${y}-03-22T00:10:00.000Z`,
    });

    expect(result).not.toBeNull();
    expect(result.tool).toBe('codex');
    expect(result.sessionId).toBe(uuid);
    expect(result.confidence).toBe(1.0);
  });
});

// ── discoverQwenSession ─────────────────────────────────────────────────────

describe('discoverQwenSession', () => {
  it('finds session by direct lookup when nativeSessionId exists', () => {
    const sessionId = '46a319dd-0a96-4535-aca4-19b0d40dbf1f';
    const content = `{"type":"user","sessionId":"${sessionId}","timestamp":"2026-03-22T03:41:10.309Z","message":{"role":"user","parts":[{"text":"hello"}]}}\n`;
    const expectedPath = createQwenSessionFile(TEST_CWD, sessionId, content);

    const result = discoveryModule.discoverQwenSession({
      tool: 'qwen',
      nativeSessionId: sessionId,
      dir: TEST_CWD,
    });

    expect(result).not.toBeNull();
    expect(result.filePath).toBe(expectedPath);
    expect(result.tool).toBe('qwen');
    expect(result.sessionId).toBe(sessionId);
    expect(result.confidence).toBe(1.0);
  });

  it('falls back to time-based match when nativeSessionId is null', () => {
    const sessionId = '46a319dd-timebased-test';
    const content = `{"type":"user","sessionId":"${sessionId}","timestamp":"2026-03-22T03:41:10.000Z","message":{"role":"user","parts":[{"text":"hello"}]}}\n`;
    createQwenSessionFile(TEST_CWD, sessionId, content);

    const result = discoveryModule.discoverQwenSession({
      tool: 'qwen',
      nativeSessionId: null,
      dir: TEST_CWD,
      // 5 seconds after session start — within 60s window
      timestamp: '2026-03-22T03:41:15.000Z',
    });

    expect(result).not.toBeNull();
    expect(result.tool).toBe('qwen');
    expect(result.confidence).toBeGreaterThan(0);
    expect(result.confidence).toBeLessThanOrEqual(1.0);
  });

  it('returns null when chats dir does not exist', () => {
    const result = discoveryModule.discoverQwenSession({
      tool: 'qwen',
      nativeSessionId: 'some-uuid',
      dir: `/tmp/ccw-no-qwen-chats-${Date.now()}`,
    });

    expect(result).toBeNull();
  });

  it('returns null when dir is missing', () => {
    const result = discoveryModule.discoverQwenSession({
      tool: 'qwen',
      nativeSessionId: 'some-uuid',
    });

    expect(result).toBeNull();
  });

  it('reuses encodeClaudeCwd for path encoding', () => {
    // Verify Qwen uses the same path encoding as Claude by checking
    // the session is found at the expected encoded path.
    // Use TEST_CWD to avoid cross-pool collisions on shared paths.
    const cwd = TEST_CWD + '/encode-test';
    const sessionId = 'qwen-encode-test';
    const content = `{"type":"user","sessionId":"${sessionId}","timestamp":"2026-03-22T03:41:10.309Z","message":{"role":"user","parts":[{"text":"hello"}]}}\n`;
    const expectedPath = createQwenSessionFile(cwd, sessionId, content);

    const result = discoveryModule.discoverQwenSession({
      tool: 'qwen',
      nativeSessionId: sessionId,
      dir: cwd,
    });

    expect(result).not.toBeNull();
    expect(result.filePath).toBe(expectedPath);
    // The encoded path should use dash replacement (no slashes in the encoded dir name)
    const encodedCwd = cwd.replace(/\//g, '-');
    expect(expectedPath).toContain(encodedCwd);
  });

  it('returns null when no session matches time window', () => {
    const sessionId = 'qwen-far-session';
    // Session started 5 minutes ago (well outside 60s window)
    const content = `{"type":"user","sessionId":"${sessionId}","timestamp":"2026-03-22T03:35:00.000Z","message":{"role":"user","parts":[{"text":"hello"}]}}\n`;
    createQwenSessionFile(TEST_CWD, sessionId, content);

    const result = discoveryModule.discoverQwenSession({
      tool: 'qwen',
      nativeSessionId: null,
      dir: TEST_CWD,
      timestamp: '2026-03-22T03:41:10.000Z', // 6+ minutes later
    });

    expect(result).toBeNull();
  });
});

// ── discoverSession (dispatcher) ────────────────────────────────────────────

describe('discoverSession', () => {
  it('routes to discoverClaudeSession for tool=claude', () => {
    const sessionId = 'sess-dispatch';
    createClaudeSessionFile(TEST_CWD, sessionId);

    const result = discoveryModule.discoverSession({
      tool: 'claude',
      nativeSessionId: sessionId,
      dir: TEST_CWD,
    });

    expect(result).not.toBeNull();
    expect(result.tool).toBe('claude');
    expect(result.sessionId).toBe(sessionId);
  });

  it('routes to discoverGeminiSession for tool=gemini', () => {
    const execTime = '2026-03-21T10:00:00.000Z';
    createGeminiSessionFile(
      TEST_CWD,
      'session-dispatch.json',
      '2026-03-21T10:00:02.000Z',
    );

    const result = discoveryModule.discoverSession({
      tool: 'gemini',
      dir: TEST_CWD,
      timestamp: execTime,
    });

    expect(result).not.toBeNull();
    expect(result.tool).toBe('gemini');
  });

  it('routes to discoverCodexSession for tool=codex', () => {
    const y = CODEX_YEAR_BASE + 5;
    const uuid = '019d134c-dispatch-codex-test';
    const dateDir = `${y}/06/15`;
    const filename = `rollout-${y}-06-15T12-00-00-${uuid}.jsonl`;
    const content = `{"type":"session_meta","timestamp":"${y}-06-15T12:00:00.000Z","payload":{"id":"${uuid}","cwd":"/Users/example"}}\n`;
    createCodexSessionFile(dateDir, filename, content);

    const result = discoveryModule.discoverSession({
      tool: 'codex',
      nativeSessionId: uuid,
      timestamp: `${y}-06-15T12:00:00.000Z`,
    });

    expect(result).not.toBeNull();
    expect(result.tool).toBe('codex');
    expect(result.sessionId).toBe(uuid);
    expect(result.confidence).toBe(1.0);
  });

  it('routes to discoverQwenSession for tool=qwen', () => {
    const sessionId = '46a319dd-0a96-4535-aca4-19b0d40dbf1f';
    const content = `{"type":"user","sessionId":"${sessionId}","timestamp":"2026-03-22T03:41:10.309Z","message":{"role":"user","parts":[{"text":"hello"}]}}\n`;
    createQwenSessionFile(TEST_CWD, sessionId, content);

    const result = discoveryModule.discoverSession({
      tool: 'qwen',
      nativeSessionId: sessionId,
      dir: TEST_CWD,
    });

    expect(result).not.toBeNull();
    expect(result.tool).toBe('qwen');
    expect(result.sessionId).toBe(sessionId);
    expect(result.confidence).toBe(1.0);
  });

  it('returns null for unsupported tool=opencode', () => {
    const result = discoveryModule.discoverSession({
      tool: 'opencode',
      dir: TEST_CWD,
      timestamp: '2026-03-21T10:00:00.000Z',
    });
    expect(result).toBeNull();
  });

  it('returns null for null execution', () => {
    const result = discoveryModule.discoverSession(null);
    expect(result).toBeNull();
  });

  it('returns null for undefined execution', () => {
    const result = discoveryModule.discoverSession(undefined);
    expect(result).toBeNull();
  });

  it('returns null for execution with no tool', () => {
    const result = discoveryModule.discoverSession({ dir: TEST_CWD });
    expect(result).toBeNull();
  });
});

// ── listClaudeSessions ──────────────────────────────────────────────────────

describe('listClaudeSessions', () => {
  it('returns file paths for existing sessions', () => {
    createClaudeSessionFile(TEST_CWD, 'sess-001');
    createClaudeSessionFile(TEST_CWD, 'sess-002');

    const result = discoveryModule.listClaudeSessions(TEST_CWD);
    expect(result).toHaveLength(2);
    expect(result[0]).toContain('sess-001.jsonl');
    expect(result[1]).toContain('sess-002.jsonl');
  });

  it('returns empty array when directory does not exist', () => {
    const result = discoveryModule.listClaudeSessions(
      `/tmp/ccw-no-claude-${Date.now()}`,
    );
    expect(result).toEqual([]);
  });

  it('returns empty array for null cwd', () => {
    const result = discoveryModule.listClaudeSessions(null);
    expect(result).toEqual([]);
  });

  it('only returns .jsonl files', () => {
    createClaudeSessionFile(TEST_CWD, 'sess-valid');

    // Add a non-jsonl file to the same directory
    const dir = claudeProjectDir(TEST_CWD);
    writeFileSync(join(dir, 'notes.txt'), 'not a session');

    const result = discoveryModule.listClaudeSessions(TEST_CWD);
    expect(result).toHaveLength(1);
    expect(result[0]).toContain('.jsonl');
  });
});

// ── listGeminiSessions ──────────────────────────────────────────────────────

describe('listGeminiSessions', () => {
  it('returns file paths for existing sessions', () => {
    createGeminiSessionFile(
      TEST_CWD,
      'session-aaa.json',
      '2026-03-21T10:00:00.000Z',
    );
    createGeminiSessionFile(
      TEST_CWD,
      'session-bbb.json',
      '2026-03-21T11:00:00.000Z',
    );

    const result = discoveryModule.listGeminiSessions(TEST_CWD);
    expect(result).toHaveLength(2);
    expect(result[0]).toContain('session-aaa.json');
    expect(result[1]).toContain('session-bbb.json');
  });

  it('returns empty array when directory does not exist', () => {
    const result = discoveryModule.listGeminiSessions(
      `/tmp/ccw-no-gemini-${Date.now()}`,
    );
    expect(result).toEqual([]);
  });

  it('returns empty array for null cwd', () => {
    const result = discoveryModule.listGeminiSessions(null);
    expect(result).toEqual([]);
  });

  it('only returns session-*.json files', () => {
    createGeminiSessionFile(
      TEST_CWD,
      'session-valid.json',
      '2026-03-21T10:00:00.000Z',
    );

    // Add a non-matching file
    const chatsDir = geminiChatsDir(TEST_CWD);
    writeFileSync(join(chatsDir, 'metadata.json'), '{}');

    const result = discoveryModule.listGeminiSessions(TEST_CWD);
    expect(result).toHaveLength(1);
    expect(result[0]).toContain('session-valid.json');
  });
});
