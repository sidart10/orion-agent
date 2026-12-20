/**
 * Pi Session Manager Tests
 *
 * Tests session lifecycle (create, resume, dispose, delete),
 * cross-engine context injection, and stale session cleanup.
 *
 * The pi-coding-agent SessionManager is mocked to avoid disk I/O
 * and external dependencies. Filesystem operations are mocked
 * via vi.mock('fs').
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createHash } from 'node:crypto';

// ---------------------------------------------------------------------------
// Mocks — hoisted before any imports
// ---------------------------------------------------------------------------

const mocks = vi.hoisted(() => {
  const mockSessionMgrInstance = {
    getSessionId: vi.fn().mockReturnValue('pi-session-001'),
    getSessionDir: vi.fn().mockReturnValue('/mock/pi-sessions/conv-123'),
    getSessionFile: vi.fn().mockReturnValue('/mock/pi-sessions/conv-123/session.jsonl'),
    getCwd: vi.fn().mockReturnValue('/tmp/test'),
    isPersisted: vi.fn().mockReturnValue(true),
    buildSessionContext: vi
      .fn()
      .mockReturnValue({ messages: [], thinkingLevel: 'medium', model: null }),
    appendMessage: vi.fn().mockReturnValue('entry-1'),
    getEntries: vi.fn().mockReturnValue([]),
    getLeafId: vi.fn().mockReturnValue('leaf-1'),
  };

  const mockCreate = vi.fn().mockReturnValue(mockSessionMgrInstance);
  const mockOpen = vi.fn().mockReturnValue(mockSessionMgrInstance);
  const mockContinueRecent = vi.fn().mockReturnValue(mockSessionMgrInstance);
  const mockInMemory = vi.fn().mockReturnValue(mockSessionMgrInstance);

  const piCodingAgentFactory = () => ({
    SessionManager: {
      create: mockCreate,
      open: mockOpen,
      continueRecent: mockContinueRecent,
      inMemory: mockInMemory,
    },
    createAgentSession: vi.fn(),
    codingTools: [],
  });

  // Track fs mock state
  const existingDirs = new Set<string>();
  const existingFiles = new Map<string, string[]>(); // dir -> files
  const fileContents = new Map<string, string>();
  const fdToPath = new Map<number, string>();
  let nextFd = 10;

  const mockExistsSync = vi.fn((p: string) => existingDirs.has(p) || fileContents.has(p));
  const mockMkdirSync = vi.fn((p: string) => {
    existingDirs.add(p);
  });
  const mockRmSync = vi.fn((p: string) => {
    existingDirs.delete(p);
    existingFiles.delete(p);
    fileContents.delete(p);
  });
  const mockReaddirSync = vi.fn((p: string) => existingFiles.get(p) || []);
  const mockOpenSync = vi.fn((p: string, flags?: string) => {
    if (typeof flags === 'string' && flags.includes('w')) {
      fileContents.set(p, fileContents.get(p) || '');
    }
    if (existingDirs.has(p)) {
      const fd = nextFd++;
      fdToPath.set(fd, p);
      return fd;
    }
    if (!fileContents.has(p)) {
      const error = new Error(`ENOENT: ${p}`) as Error & { code?: string };
      error.code = 'ENOENT';
      throw error;
    }
    const fd = nextFd++;
    fdToPath.set(fd, p);
    return fd;
  });
  const mockReadSync = vi.fn((fd: number, buffer: Buffer, offset: number, length: number, position: number) => {
    const path = fdToPath.get(fd);
    const content = Buffer.from(fileContents.get(path || '') || '', 'utf8');
    const slice = content.subarray(position, position + length);
    slice.copy(buffer, offset);
    return slice.length;
  });
  const mockCloseSync = vi.fn((fd: number) => {
    fdToPath.delete(fd);
  });
  const mockReadFileSync = vi.fn((p: string) => Buffer.from(fileContents.get(p) || '', 'utf8'));
  const mockWriteFileSync = vi.fn((target: string | number, content: Buffer | string) => {
    const value = Buffer.isBuffer(content) ? content.toString('utf8') : String(content);
    if (typeof target === 'number') {
      const path = fdToPath.get(target);
      if (!path) throw new Error(`unknown fd ${target}`);
      fileContents.set(path, value);
      return;
    }
    fileContents.set(target, value);
  });
  const mockFsyncSync = vi.fn();

  return {
    mockSessionMgrInstance,
    mockCreate,
    mockOpen,
    mockContinueRecent,
    mockInMemory,
    piCodingAgentFactory,
    existingDirs,
    existingFiles,
    fileContents,
    mockExistsSync,
    mockMkdirSync,
    mockRmSync,
    mockReaddirSync,
    mockOpenSync,
    mockReadSync,
    mockCloseSync,
    mockReadFileSync,
    mockWriteFileSync,
    mockFsyncSync,
  };
});

// Mock pi-coding-agent (bare specifier; vitest.config.ts aliases it to one copy)
vi.mock('@earendil-works/pi-coding-agent', mocks.piCodingAgentFactory);

// Mock sidecar protocol
vi.mock('../../../../src-tauri/sidecar/protocol/emit.mjs', () => ({ log: vi.fn() }));

// Mock fs module — need default export for ESM compat
vi.mock('fs', () => {
  const fsMock = {
    mkdirSync: mocks.mockMkdirSync,
    existsSync: mocks.mockExistsSync,
    rmSync: mocks.mockRmSync,
    readdirSync: mocks.mockReaddirSync,
    openSync: mocks.mockOpenSync,
    readSync: mocks.mockReadSync,
    closeSync: mocks.mockCloseSync,
    readFileSync: mocks.mockReadFileSync,
    writeFileSync: mocks.mockWriteFileSync,
    fsyncSync: mocks.mockFsyncSync,
  };
  return { ...fsMock, default: fsMock };
});

// Mock os.tmpdir — need default export for ESM compat
vi.mock('os', () => {
  const osMock = { tmpdir: () => '/tmp' };
  return { ...osMock, default: osMock };
});

// ---------------------------------------------------------------------------
// Import module under test AFTER mocks
// ---------------------------------------------------------------------------

import {
  createOrResumeSession,
  getSessionDir,
  hasSessionFiles,
  hasUsableSessionFiles,
  locateSessionFileByRuntimeSessionId,
  materializeAdoptedSessionHeader,
  disposeSession,
  deleteSession,
  buildCrossEngineContext,
  PI_CROSS_ENGINE_CONTEXT_CONTRACT,
  PI_RECOVERY_SEED_BUDGET,
  _reset,
  _activeCount,
} from '../../../../src-tauri/sidecar/engine/pi-session-manager.mjs';

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('pi-session-manager', () => {
  const CONV_ID = 'conv-abc-123';

  beforeEach(() => {
    vi.clearAllMocks();
    _reset();
    mocks.existingDirs.clear();
    mocks.existingFiles.clear();
    mocks.fileContents.clear();

    // Set ORION_APP_DATA_DIR for deterministic paths
    process.env.ORION_APP_DATA_DIR = '/mock/app-data';
  });

  afterEach(() => {
    delete process.env.ORION_APP_DATA_DIR;
  });

  // -------------------------------------------------------------------------
  // getSessionDir
  // -------------------------------------------------------------------------

  describe('getSessionDir', () => {
    it('returns path under ORION_APP_DATA_DIR/pi-sessions/', () => {
      const dir = getSessionDir(CONV_ID);
      expect(dir).toBe('/mock/app-data/pi-sessions/conv-abc-123');
    });

    it('throws when ORION_APP_DATA_DIR is not set', () => {
      delete process.env.ORION_APP_DATA_DIR;
      expect(() => getSessionDir(CONV_ID)).toThrow(
        'ORION_APP_DATA_DIR not set — sidecar misconfigured. Rust always sets this env var; see docs/architecture/env-var-forwarding.md',
      );
    });
  });

  // -------------------------------------------------------------------------
  // hasSessionFiles
  // -------------------------------------------------------------------------

  describe('hasSessionFiles', () => {
    it('returns false when directory does not exist', () => {
      expect(hasSessionFiles(CONV_ID)).toBe(false);
    });

    it('returns false when directory exists but has no .jsonl files', () => {
      const dir = getSessionDir(CONV_ID);
      mocks.existingDirs.add(dir);
      mocks.existingFiles.set(dir, ['readme.txt']);
      expect(hasSessionFiles(CONV_ID)).toBe(false);
    });

    it('returns true when directory has .jsonl files', () => {
      const dir = getSessionDir(CONV_ID);
      mocks.existingDirs.add(dir);
      mocks.existingFiles.set(dir, ['session-001.jsonl']);
      expect(hasSessionFiles(CONV_ID)).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // hasUsableSessionFiles (#613: content-validating recovery gate)
  // -------------------------------------------------------------------------

  describe('hasUsableSessionFiles', () => {
    const seedSessionFile = (name: string, firstLine: string) => {
      const dir = getSessionDir(CONV_ID);
      mocks.existingDirs.add(dir);
      mocks.existingFiles.set(dir, [name]);
      mocks.fileContents.set(`${dir}/${name}`, `${firstLine}\n`);
    };

    it('returns false when no session files exist', () => {
      expect(hasUsableSessionFiles(CONV_ID)).toBe(false);
    });

    it('returns true when the newest .jsonl carries a valid Pi session header', () => {
      seedSessionFile(
        'session-001.jsonl',
        JSON.stringify({ type: 'session', id: 'pi-real-id', cwd: '/w' }),
      );
      expect(hasUsableSessionFiles(CONV_ID)).toBe(true);
    });

    it('returns false — never throws — for a corrupt/truncated .jsonl (the #609 silent-amnesia class)', () => {
      // A filename-only check routed this damage class past the SQLite
      // reseed and into the Pi SDK, which silently opened an empty session.
      seedSessionFile('session-001.jsonl', '{"type":"sess'); // truncated JSON
      expect(hasUsableSessionFiles(CONV_ID)).toBe(false);
    });

    it('returns false for an empty .jsonl', () => {
      seedSessionFile('session-001.jsonl', '');
      expect(hasUsableSessionFiles(CONV_ID)).toBe(false);
    });

    it('returns false for a parseable first line that is not a Pi session header', () => {
      seedSessionFile('session-001.jsonl', JSON.stringify({ type: 'message' }));
      expect(hasUsableSessionFiles(CONV_ID)).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // createOrResumeSession
  // -------------------------------------------------------------------------

  describe('createOrResumeSession', () => {
    it('creates a new session when no existing files', () => {
      const mgr = createOrResumeSession(CONV_ID, { cwd: '/project' });

      expect(mocks.mockCreate).toHaveBeenCalledWith(
        '/project',
        expect.stringContaining('pi-sessions/conv-abc-123'),
      );
      expect(mocks.mockContinueRecent).not.toHaveBeenCalled();
      expect(mgr).toBe(mocks.mockSessionMgrInstance);
    });

    it('continues recent session when .jsonl files exist', () => {
      const dir = getSessionDir(CONV_ID);
      mocks.existingDirs.add(dir);
      mocks.existingFiles.set(dir, ['session.jsonl']);

      const mgr = createOrResumeSession(CONV_ID, { cwd: '/project' });

      expect(mocks.mockContinueRecent).toHaveBeenCalledWith(
        '/project',
        expect.stringContaining('pi-sessions/conv-abc-123'),
      );
      expect(mocks.mockCreate).not.toHaveBeenCalled();
      expect(mgr).toBe(mocks.mockSessionMgrInstance);
    });

    it('continues recent session when isContinue is true and files exist', () => {
      const dir = getSessionDir(CONV_ID);
      mocks.existingDirs.add(dir);
      mocks.existingFiles.set(dir, ['session.jsonl']);

      createOrResumeSession(CONV_ID, { cwd: '/project', isContinue: true });

      expect(mocks.mockContinueRecent).toHaveBeenCalled();
    });

    it('opens the exact adopted runtime session file when runtimeSessionId is provided', () => {
      const dir = getSessionDir(CONV_ID);
      const path = `${dir}/2026-07-23T00-00-00-000Z_pi-session-999.jsonl`;
      mocks.existingDirs.add(dir);
      mocks.existingFiles.set(dir, ['2026-07-23T00-00-00-000Z_pi-session-999.jsonl']);
      mocks.fileContents.set(
        path,
        `${JSON.stringify({
          type: 'session',
          version: 3,
          id: 'pi-session-999',
          timestamp: '2026-07-23T00:00:00.000Z',
          cwd: '/project',
        })}\n`,
      );

      const mgr = createOrResumeSession(CONV_ID, {
        cwd: '/project',
        runtimeSessionId: 'pi-session-999',
      });

      expect(locateSessionFileByRuntimeSessionId(CONV_ID, 'pi-session-999')).toBe(path);
      expect(mocks.mockOpen).toHaveBeenCalledWith(
        path,
        expect.stringContaining('pi-sessions/conv-abc-123'),
        '/project',
      );
      expect(mgr).toBe(mocks.mockSessionMgrInstance);
    });

    it('rejects reopening an adopted runtime when the requested cwd does not match the header cwd', () => {
      const dir = getSessionDir(CONV_ID);
      const path = `${dir}/2026-07-23T00-00-00-000Z_pi-session-999.jsonl`;
      mocks.existingDirs.add(dir);
      mocks.existingFiles.set(dir, ['2026-07-23T00-00-00-000Z_pi-session-999.jsonl']);
      mocks.fileContents.set(
        path,
        `${JSON.stringify({
          type: 'session',
          version: 3,
          id: 'pi-session-999',
          timestamp: '2026-07-23T00:00:00.000Z',
          cwd: '/project/actual',
        })}\n`,
      );

      expect(() =>
        createOrResumeSession(CONV_ID, {
          cwd: '/project/requested',
          runtimeSessionId: 'pi-session-999',
        }),
      ).toThrow(/unexpected working directory/i);
      expect(mocks.mockOpen).not.toHaveBeenCalled();
    });

    it('uses process.cwd() when no cwd provided', () => {
      createOrResumeSession(CONV_ID);

      expect(mocks.mockCreate).toHaveBeenCalledWith(process.cwd(), expect.any(String));
    });

    it('creates session directory with mkdirSync recursive', () => {
      createOrResumeSession(CONV_ID);

      expect(mocks.mockMkdirSync).toHaveBeenCalledWith(
        expect.stringContaining('pi-sessions/conv-abc-123'),
        { recursive: true },
      );
    });

    it('caches session manager in memory', () => {
      expect(_activeCount()).toBe(0);
      createOrResumeSession(CONV_ID);
      expect(_activeCount()).toBe(1);
    });
  });

  describe('materializeAdoptedSessionHeader', () => {
    it('writes the resolved effective cwd into the adopted session header', () => {
      const dir = getSessionDir(CONV_ID);
      mocks.existingDirs.add(dir);

      const path = materializeAdoptedSessionHeader(CONV_ID, {
        runtimeSessionId: 'pi-session-222',
        cwd: '/project/../project/focused',
        timestamp: '2026-07-23T00:00:00.000Z',
      });

      expect(path).toContain('pi-session-222.jsonl');
      expect(mocks.fileContents.get(path)).toContain('"cwd":"/project/focused"');
    });
  });

  // -------------------------------------------------------------------------
  // disposeSession
  // -------------------------------------------------------------------------

  describe('disposeSession', () => {
    it('removes in-memory reference', () => {
      createOrResumeSession(CONV_ID);
      expect(_activeCount()).toBe(1);

      disposeSession(CONV_ID);
      expect(_activeCount()).toBe(0);
    });

    it('does not throw when disposing unknown conversation', () => {
      expect(() => disposeSession('unknown-id')).not.toThrow();
    });
  });

  // -------------------------------------------------------------------------
  // deleteSession
  // -------------------------------------------------------------------------

  describe('deleteSession', () => {
    it('removes in-memory reference and deletes directory', () => {
      createOrResumeSession(CONV_ID);
      const dir = getSessionDir(CONV_ID);
      mocks.existingDirs.add(dir);

      deleteSession(CONV_ID);

      expect(_activeCount()).toBe(0);
      expect(mocks.mockRmSync).toHaveBeenCalledWith(dir, { recursive: true, force: true });
    });

    it('does not throw when directory does not exist', () => {
      expect(() => deleteSession('nonexistent')).not.toThrow();
      expect(mocks.mockRmSync).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // buildCrossEngineContext
  // -------------------------------------------------------------------------

  describe('buildCrossEngineContext', () => {
    it('exports the exact renderer contract recorded by project-switch receipts', () => {
      expect(PI_CROSS_ENGINE_CONTEXT_CONTRACT).toEqual({
        schema: 'orion.pi-cross-engine-context',
        version: 1,
        maxRecentMessages: 20,
        maxContentCharactersPerMessage: 1500,
        maxRenderedCharacters: 6000,
        contentTruncationSuffix: '... [truncated]',
        renderedTruncationSuffix: '... (truncated)',
      });
      expect(Object.isFrozen(PI_CROSS_ENGINE_CONTEXT_CONTRACT)).toBe(true);
    });

    it('returns null for empty turns', () => {
      expect(buildCrossEngineContext([])).toBeNull();
      expect(buildCrossEngineContext(null)).toBeNull();
      expect(buildCrossEngineContext(undefined)).toBeNull();
    });

    it('formats user and assistant turns', () => {
      const turns = [
        { role: 'user', content: 'Hello' },
        { role: 'assistant', content: 'Hi there!' },
      ];
      const result = buildCrossEngineContext(turns);
      expect(result).toContain('[User]: Hello');
      expect(result).toContain('[Assistant]: Hi there!');
      expect(result).toContain('PREVIOUS CONVERSATION CONTEXT');
    });

    it('includes tool usage summary', () => {
      const turns = [
        { role: 'user', content: 'Read file.ts' },
        {
          role: 'assistant',
          content: 'Here is the content',
          tools: [
            { name: 'Read', isError: false },
            { name: 'Bash', isError: true },
          ],
        },
      ];
      const result = buildCrossEngineContext(turns);
      expect(result).toContain('Tool: Read [OK]');
      expect(result).toContain('Tool: Bash [ERROR]');
    });

    it('limits to most recent turns', () => {
      // Create 30 turns (exceeds MAX_HISTORY_TURNS * 2 = 20)
      const turns = Array.from({ length: 30 }, (_, i) => ({
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: `Message ${i}`,
      }));
      const result = buildCrossEngineContext(turns);
      // Should not contain early messages
      expect(result).not.toContain('Message 0');
      expect(result).not.toContain('Message 5');
      // Should contain recent messages
      expect(result).toContain('Message 29');
      expect(result).toContain('Message 20');
      expect(result).toContain(
        `(${PI_CROSS_ENGINE_CONTEXT_CONTRACT.maxRecentMessages} messages from prior conversation context)`,
      );
    });

    it('truncates long content', () => {
      const turns = [{ role: 'user', content: 'x'.repeat(3000) }];
      const result = buildCrossEngineContext(turns);
      // Content should be truncated (MAX_HISTORY_CONTENT_LEN = 1500)
      expect(result).toContain('[truncated]');
      expect(result).toContain(PI_CROSS_ENGINE_CONTEXT_CONTRACT.contentTruncationSuffix);
      expect(result!.length).toBeLessThan(3000 + 500); // content + headers
    });

    it('truncates total output when very large', () => {
      // Create enough turns to exceed MAX_HISTORY_CHARS (6000)
      const turns = Array.from({ length: 20 }, (_, i) => ({
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: 'A'.repeat(500),
      }));
      const result = buildCrossEngineContext(turns);
      expect(result!.length).toBeLessThanOrEqual(6100); // MAX_HISTORY_CHARS + small overhead for truncation suffix
      expect(result).toContain(PI_CROSS_ENGINE_CONTEXT_CONTRACT.renderedTruncationSuffix);
    });

    it('includes turn count in footer', () => {
      const turns = [
        { role: 'user', content: 'Hi' },
        { role: 'assistant', content: 'Hello' },
        { role: 'user', content: 'How are you?' },
      ];
      const result = buildCrossEngineContext(turns);
      expect(result).toContain('3 messages from prior conversation context');
    });

    it('keeps the default (hashed contract) rendering byte-identical', () => {
      // Project-switch receipts persist a sha256 of this exact output — the
      // recovery budget must never leak into the default path.
      const turns = Array.from({ length: 20 }, (_, i) => ({
        role: i % 2 ? 'assistant' : 'user',
        content: `m${i}:${'A'.repeat(500)}`,
      }));
      const result = buildCrossEngineContext(turns);
      expect(createHash('sha256').update(result!).digest('hex')).toBe(
        '18cacba435320efb5e648e55c07b6cff923a75d02bf40ff6021ad427735c68e3',
      );
      expect(buildCrossEngineContext(turns, {})).toBe(result);
      expect(buildCrossEngineContext(turns, { recoverySeed: false })).toBe(result);
    });

    describe('recoverySeed budget', () => {
      const longTurns = (count: number) =>
        Array.from({ length: count }, (_, i) => ({
          role: i % 2 ? 'assistant' : 'user',
          content: `MSG${i}-${'B'.repeat(1490)}`,
        }));

      it('exports a frozen budget wider than the contract cap', () => {
        expect(PI_RECOVERY_SEED_BUDGET).toEqual({
          maxRecentMessages: 20,
          maxContentCharactersPerMessage: 1500,
          maxRenderedCharacters: 32000,
        });
        expect(Object.isFrozen(PI_RECOVERY_SEED_BUDGET)).toBe(true);
      });

      it('keeps all 20 full-length messages the upstream bound can deliver', () => {
        const turns = longTurns(20);
        const contract = buildCrossEngineContext(turns)!;
        const seed = buildCrossEngineContext(turns, { recoverySeed: true })!;
        // The contract rendering keeps only the oldest few and loses the newest.
        expect(contract).not.toContain('MSG19-');
        for (let i = 0; i < 20; i++) expect(seed).toContain(`MSG${i}-`);
        expect(seed).toContain('(20 messages from prior conversation context)');
        expect(seed.length).toBeLessThanOrEqual(
          PI_RECOVERY_SEED_BUDGET.maxRenderedCharacters,
        );
        expect(seed).not.toContain(PI_CROSS_ENGINE_CONTEXT_CONTRACT.renderedTruncationSuffix);
      });

      it('sheds the OLDEST messages first when over budget', () => {
        // Tool lines push 20 turns past the 32,000-char budget.
        const turns = longTurns(20).map((turn) => ({
          ...turn,
          tools: Array.from({ length: 10 }, (_, k) => ({
            name: `tool_${k}_${'n'.repeat(40)}`,
            isError: false,
          })),
        }));
        const seed = buildCrossEngineContext(turns, { recoverySeed: true })!;
        expect(seed.length).toBeLessThanOrEqual(
          PI_RECOVERY_SEED_BUDGET.maxRenderedCharacters,
        );
        expect(seed).toContain('MSG19-');
        expect(seed).toContain('MSG18-');
        expect(seed).not.toContain('MSG0-');
        const kept = Array.from({ length: 20 }, (_, i) => seed.includes(`MSG${i}-`));
        const firstKept = kept.indexOf(true);
        // A contiguous newest tail — nothing dropped from the middle or end.
        expect(kept.slice(firstKept).every(Boolean)).toBe(true);
        expect(seed).toContain(
          `(${20 - firstKept} messages from prior conversation context)`,
        );
      });

      it('still caps at 20 messages and 1500 chars per message', () => {
        const turns = Array.from({ length: 30 }, (_, i) => ({
          role: i % 2 ? 'assistant' : 'user',
          content: `Message ${i} ${'x'.repeat(i === 29 ? 3000 : 0)}`,
        }));
        const seed = buildCrossEngineContext(turns, { recoverySeed: true })!;
        expect(seed).not.toContain('Message 9 ');
        expect(seed).toContain('Message 10 ');
        expect(seed).toContain(PI_CROSS_ENGINE_CONTEXT_CONTRACT.contentTruncationSuffix);
        expect(seed.length).toBeLessThan(3000);
      });

      it('hard-truncates when the single newest message alone exceeds the budget', () => {
        const turns = [
          {
            role: 'assistant',
            content: 'only',
            tools: Array.from({ length: 64 }, () => ({
              name: 'n'.repeat(600),
              isError: false,
            })),
          },
        ];
        const seed = buildCrossEngineContext(turns, { recoverySeed: true })!;
        expect(seed.length).toBeLessThanOrEqual(
          PI_RECOVERY_SEED_BUDGET.maxRenderedCharacters + 20,
        );
        expect(seed).toContain(PI_CROSS_ENGINE_CONTEXT_CONTRACT.renderedTruncationSuffix);
      });

      it('matches the default rendering when under both caps', () => {
        const turns = [
          { role: 'user', content: 'Hello' },
          { role: 'assistant', content: 'Hi', tools: [{ name: 'Read', isError: false }] },
        ];
        expect(buildCrossEngineContext(turns, { recoverySeed: true })).toBe(
          buildCrossEngineContext(turns),
        );
        expect(buildCrossEngineContext([], { recoverySeed: true })).toBeNull();
      });
    });
  });

  // cleanupStaleSessions was DELETED in the #609 fix (owner decision
  // 2026-08-19): conversation JSONL is permanent; only the user-initiated
  // deleteSession removes a session directory. Its describe block went with it.

  // -------------------------------------------------------------------------
  // _reset
  // -------------------------------------------------------------------------

  describe('_reset', () => {
    it('clears all active sessions', () => {
      createOrResumeSession('conv-1');
      createOrResumeSession('conv-2');
      expect(_activeCount()).toBe(2);

      _reset();
      expect(_activeCount()).toBe(0);
    });
  });

  // -------------------------------------------------------------------------
  // IMPL-006: buildCrossEngineContext legacy-fallback smoke (no behavior change)
  // -------------------------------------------------------------------------
  //
  // IMPL-006 promotes structured continuity to the preferred cross-engine
  // path inside run-pi-engine.mjs. `buildCrossEngineContext(turns)` here is
  // the LEGACY FALLBACK formatter — its body MUST stay byte-stable so the
  // safety net keeps working when no structured continuity root is wired
  // (every pre-IMPL-008 environment, plus the no-vault boot window forever).
  //
  // These smoke tests duplicate small bits of the IMPL-001-era assertions
  // above for one purpose: catch any incidental regression introduced by
  // IMPL-006's factoring work (the `isEmptyContinuity` move out of
  // conversation-context.mjs + lifecycle-hooks.mjs into formatter.mjs). If
  // these break, the legacy fallback diverged — which is the bug that would
  // silently break Pi cross-engine in production.

  describe('buildCrossEngineContext (legacy fallback — IMPL-006)', () => {
    it('legacy behavior unchanged: empty input → null', () => {
      expect(buildCrossEngineContext([])).toBeNull();
      expect(buildCrossEngineContext(null)).toBeNull();
      expect(buildCrossEngineContext(undefined)).toBeNull();
    });

    it('legacy behavior unchanged: PREVIOUS CONVERSATION CONTEXT header + turn rendering', () => {
      const turns = [
        { role: 'user', content: 'Hello' },
        { role: 'assistant', content: 'Hi there!' },
      ];
      const result = buildCrossEngineContext(turns);
      // The exact pre-IMPL-006 header string. The IMPL-006 structured-first
      // path in run-pi-engine.mjs uses a DIFFERENT header ("Previous
      // Conversation Context (cross-engine)" via formatContinuityPrompt) —
      // anyone touching this string also has to touch the legacy fallback
      // tests above, which is the intended back-pressure.
      expect(result).toContain('PREVIOUS CONVERSATION CONTEXT');
      expect(result).toContain('[User]: Hello');
      expect(result).toContain('[Assistant]: Hi there!');
    });

    it('legacy behavior unchanged: turn-count footer', () => {
      const turns = [
        { role: 'user', content: 'a' },
        { role: 'assistant', content: 'b' },
      ];
      const result = buildCrossEngineContext(turns);
      expect(result).toContain('2 messages from prior conversation context');
    });
  });
});

// ---------------------------------------------------------------------------
// F7 (SPEC5-BEH-5) — eviction-import failures must be LOGGED, never
// silently swallowed: a host-graph load failure would otherwise skip the
// live-session eviction with zero trace.
// ---------------------------------------------------------------------------
describe('deleteSession — host eviction-import failure logging (F7)', () => {
  it('logs a recognizable error when the pi-session-host import fails', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const savedAppData = process.env.ORION_APP_DATA_DIR;
    process.env.ORION_APP_DATA_DIR = '/tmp/orion-f7-appdata';
    vi.resetModules();
    vi.doMock('../../../../src-tauri/sidecar/engine/pi-session-host.mjs', () => {
      throw new Error('host graph exploded');
    });
    try {
      const { deleteSession: freshDeleteSession } = await import(
        '../../../../src-tauri/sidecar/engine/pi-session-manager.mjs'
      );
      freshDeleteSession('conv-f7-import-fail');
      await vi.waitFor(() => {
        expect(
          errSpy.mock.calls.some((c) => String(c[0]).includes('[pi-session-host:evict]')),
        ).toBe(true);
      });
    } finally {
      errSpy.mockRestore();
      if (savedAppData !== undefined) process.env.ORION_APP_DATA_DIR = savedAppData;
      else delete process.env.ORION_APP_DATA_DIR;
      vi.doUnmock('../../../../src-tauri/sidecar/engine/pi-session-host.mjs');
      vi.resetModules();
    }
  });
});
