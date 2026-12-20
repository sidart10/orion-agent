/**
 * Tests for evals/langfuse/lib/sidecar-spawner.mjs
 *
 * Tests the SidecarSpawner class which spawns the Orion sidecar process,
 * manages the JSON-line IPC protocol, and collects query results.
 *
 * Uses dependency injection (_deps) to avoid ESM mock issues with .mjs files.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'events';
import { Readable, Writable } from 'stream';
import { SidecarSpawner } from '../../../evals/langfuse/lib/sidecar-spawner.mjs';

// ---------- Mock infrastructure ----------

/** Create a mock child process with stdin/stdout/stderr as real streams */
function createMockProcess() {
  const stdin = new Writable({
    write(_chunk: any, _encoding: BufferEncoding, cb: (error?: Error | null) => void) { cb(); },
  });
  const stdout = new Readable({ read() {} });
  const stderr = new Readable({ read() {} });

  const proc = Object.assign(new EventEmitter(), {
    stdin,
    stdout,
    stderr,
    pid: 12345,
    kill: vi.fn(),
  });

  return proc;
}

/** Emit a JSON line on the mock process stdout */
function emitLine(proc: ReturnType<typeof createMockProcess>, data: Record<string, unknown>) {
  proc.stdout.push(JSON.stringify(data) + '\n');
}

// ---------- Test setup ----------

let mockProcess: ReturnType<typeof createMockProcess>;
let mockSpawn: ReturnType<typeof vi.fn>;
let mockMkdtempSync: ReturnType<typeof vi.fn>;
let mockRmSync: ReturnType<typeof vi.fn>;

function createDeps() {
  return {
    spawn: mockSpawn,
    mkdtempSync: mockMkdtempSync,
    rmSync: mockRmSync,
  };
}

const defaultConfig = {
  sidecarDir: '/path/to/sidecar',
  projectDir: '/path/to/project',
  anthropicApiKey: 'sk-test-key',
  langfusePublicKey: 'pk-lf-test',
  langfuseSecretKey: 'sk-lf-test',
  langfuseBaseUrl: 'https://us.cloud.langfuse.com',
  appDataDir: '/path/to/appdata',
};

function createConfig(overrides: Record<string, unknown> = {}) {
  return { ...defaultConfig, _deps: createDeps(), ...overrides };
}

beforeEach(() => {
  mockProcess = createMockProcess();
  mockSpawn = vi.fn(() => mockProcess);
  mockMkdtempSync = vi.fn(() => '/tmp/orion-eval-mock123');
  mockRmSync = vi.fn();
});

afterEach(() => {
  // End stdout so readline doesn't hang
  try { mockProcess.stdout.push(null); } catch { /* already ended */ }
});

// ---------- Helper: start a spawner and complete the hello handshake ----------

async function startedSpawner(configOverrides: Record<string, unknown> = {}) {
  const spawner = new SidecarSpawner(createConfig(configOverrides));
  const startPromise = spawner.start();
  // Wait a tick for readline to set up
  await new Promise(r => setTimeout(r, 10));
  emitLine(mockProcess, { type: 'hello', protocolVersion: 2, sdkVersion: '0.2.74', sidecarVersion: '1.0.0' });
  await startPromise;
  return spawner;
}

/** Helper: mock stdin.write to capture writes */
function captureStdinWrites(): string[] {
  const writes: string[] = [];
  mockProcess.stdin.write = vi.fn(function(
    this: Writable,
    chunk: any,
    encodingOrCb?: BufferEncoding | ((error: Error | null | undefined) => void),
    cb?: (error: Error | null | undefined) => void,
  ) {
    writes.push(chunk.toString());
    const callback = typeof encodingOrCb === 'function' ? encodingOrCb : cb;
    if (callback) callback(null);
    return true;
  }) as any;
  return writes;
}

// ---------- Tests ----------

describe('SidecarSpawner', () => {
  describe('constructor', () => {
    it('stores config and initializes process as null', () => {
      const spawner = new SidecarSpawner(createConfig());
      expect(spawner.process).toBeNull();
      expect(spawner.ready).toBe(false);
    });

    it('accepts custom langfuseBaseUrl with default fallback', () => {
      const spawner1 = new SidecarSpawner(createConfig());
      expect(spawner1.langfuseBaseUrl).toBe('https://us.cloud.langfuse.com');

      const spawner2 = new SidecarSpawner(createConfig({ langfuseBaseUrl: 'https://eu.cloud.langfuse.com' }));
      expect(spawner2.langfuseBaseUrl).toBe('https://eu.cloud.langfuse.com');
    });
  });

  describe('start()', () => {
    it('spawns node with sdk-runner.mjs and resolves after hello event', async () => {
      const spawner = await startedSpawner();

      expect(spawner.ready).toBe(true);
      expect(spawner.process).toBe(mockProcess);
    });

    it('passes correct environment variables to spawn', async () => {
      await startedSpawner();

      expect(mockSpawn).toHaveBeenCalledTimes(1);
      const callArgs = mockSpawn.mock.calls[0];
      // First arg is 'node'
      expect(callArgs[0]).toBe('node');
      // Second arg includes sdk-runner.mjs path
      expect(callArgs[1][0]).toContain('sdk-runner.mjs');
      // Third arg has env
      const env = callArgs[2].env;
      expect(env.ANTHROPIC_API_KEY).toBe('sk-test-key');
      expect(env.LANGFUSE_PUBLIC_KEY).toBe('pk-lf-test');
      expect(env.LANGFUSE_SECRET_KEY).toBe('sk-lf-test');
      expect(env.LANGFUSE_MASK_LEVEL).toBe('none');
      expect(env.LANGFUSE_SAMPLE_RATE).toBe('1.0');
    });

    it('rejects with timeout if hello not received within 30 seconds', async () => {
      vi.useFakeTimers();
      const spawner = new SidecarSpawner(createConfig());

      const startPromise = spawner.start();

      // Advance past 30s timeout
      vi.advanceTimersByTime(31_000);

      await expect(startPromise).rejects.toThrow(/timeout.*hello/i);

      vi.useRealTimers();
    });

    it('rejects if process exits before hello event', async () => {
      const spawner = new SidecarSpawner(createConfig());

      const startPromise = spawner.start();

      // Process exits immediately
      await new Promise(r => setTimeout(r, 10));
      mockProcess.emit('exit', 1, null);

      await expect(startPromise).rejects.toThrow(/exit/i);
    });

    it('creates a temp directory for eval isolation', async () => {
      const spawner = await startedSpawner();

      expect(spawner.evalTmpDir).toContain('orion-eval-');
    });

    it('sets stdio to pipe for all three channels', async () => {
      await startedSpawner();

      const callArgs = mockSpawn.mock.calls[0];
      expect(callArgs[2].stdio).toEqual(['pipe', 'pipe', 'pipe']);
    });

    it('sets cwd to projectDir', async () => {
      await startedSpawner();

      const callArgs = mockSpawn.mock.calls[0];
      expect(callArgs[2].cwd).toBe('/path/to/project');
    });

    it('passes ORION_APP_DATA_DIR as the temp dir (not the config appDataDir)', async () => {
      await startedSpawner();

      const env = mockSpawn.mock.calls[0][2].env;
      expect(env.ORION_APP_DATA_DIR).toEqual(
        expect.stringMatching(/orion-eval-.+\/app-data$/),
      );
    });

    it('sets NODE_PATH to sidecar node_modules', async () => {
      await startedSpawner();

      const env = mockSpawn.mock.calls[0][2].env;
      expect(env.NODE_PATH).toContain('node_modules');
      expect(env.NODE_PATH).toContain('/path/to/sidecar');
    });
  });

  describe('sendQuery()', () => {
    it('sends a JSON query command to stdin and collects complete event', async () => {
      const spawner = await startedSpawner();
      const writes = captureStdinWrites();

      const queryPromise = spawner.sendQuery('What is 2+2?');

      // Wait for the write to happen
      await new Promise(r => setTimeout(r, 10));

      // Parse what was written
      expect(writes.length).toBe(1);
      const cmd = JSON.parse(writes[0].trim());
      expect(cmd.type).toBe('query');
      expect(cmd.prompt).toBe('What is 2+2?');
      expect(cmd.options.permissionMode).toBe('bypassPermissions');
      expect(cmd.options.maxTurns).toBe(50);
      expect(cmd.options.maxBudgetUsd).toBe(3.00);

      // Simulate sidecar response events
      emitLine(mockProcess, { type: 'text', id: cmd.id, content: '4', isPartial: false });
      emitLine(mockProcess, {
        type: 'complete',
        id: cmd.id,
        sessionId: 'sess-123',
        costUsd: 0.01,
        tokenCount: 42,
        durationMs: 1500,
        traceId: 'trace-abc',
        stopReason: 'end_turn',
      });

      const result = await queryPromise;
      expect(result.id).toBe(cmd.id);
      expect(result.traceId).toBe('trace-abc');
      expect(result.sessionId).toBe('sess-123');
      expect(result.costUsd).toBe(0.01);
      expect(result.durationMs).toBe(1500);
      expect(result.tokenCount).toBe(42);
      expect(result.stopReason).toBe('end_turn');
      expect(result.error).toBeNull();
      expect(result.events).toBeInstanceOf(Array);
      expect(result.events.length).toBe(2);
    });

    it('returns error info when sidecar emits error event', async () => {
      const spawner = await startedSpawner();
      const writes = captureStdinWrites();

      const queryPromise = spawner.sendQuery('bad query');

      await new Promise(r => setTimeout(r, 10));
      const cmd = JSON.parse(writes[0].trim());

      emitLine(mockProcess, {
        type: 'error',
        id: cmd.id,
        code: 'API_ERROR',
        message: 'Rate limited',
        recoverable: false,
      });

      const result = await queryPromise;
      expect(result.error).toBe('Rate limited');
      expect(result.traceId).toBeNull();
    });

    it('merges custom options into the query command', async () => {
      const spawner = await startedSpawner();
      const writes = captureStdinWrites();

      const queryPromise = spawner.sendQuery('test', {
        model: 'claude-opus-4-6',
        maxTurns: 10,
      });

      await new Promise(r => setTimeout(r, 10));
      const cmd = JSON.parse(writes[0].trim());
      expect(cmd.options.model).toBe('claude-opus-4-6');
      expect(cmd.options.maxTurns).toBe(10);
      // Defaults should still be present unless overridden
      expect(cmd.options.permissionMode).toBe('bypassPermissions');

      // Complete the query so promise resolves
      emitLine(mockProcess, { type: 'complete', id: cmd.id });
      await queryPromise;
    });

    it('ignores events from different query IDs', async () => {
      const spawner = await startedSpawner();
      const writes = captureStdinWrites();

      const queryPromise = spawner.sendQuery('test');

      await new Promise(r => setTimeout(r, 10));
      const cmd = JSON.parse(writes[0].trim());

      // Emit event for a DIFFERENT query ID (should be ignored)
      emitLine(mockProcess, { type: 'text', id: 'other-query-id', content: 'wrong' });

      // Emit events for the correct query ID
      emitLine(mockProcess, { type: 'text', id: cmd.id, content: 'right' });
      emitLine(mockProcess, { type: 'complete', id: cmd.id });

      const result = await queryPromise;
      // Should only have the text event for our query + complete
      expect(result.events.length).toBe(2);
      expect(result.events[0].content).toBe('right');
    });

    it('rejects with timeout if no complete/error within 600s', async () => {
      const spawner = await startedSpawner();
      vi.useFakeTimers();

      mockProcess.stdin.write = vi.fn(function(
        this: Writable,
        _chunk: any,
        encodingOrCb?: BufferEncoding | ((error: Error | null | undefined) => void),
        cb?: (error: Error | null | undefined) => void,
      ) {
        const callback = typeof encodingOrCb === 'function' ? encodingOrCb : cb;
        if (callback) callback(null);
        return true;
      }) as any;

      const queryPromise = spawner.sendQuery('slow query');

      // Advance past 600s
      vi.advanceTimersByTime(601_000);

      await expect(queryPromise).rejects.toThrow(/timeout/i);

      vi.useRealTimers();
    });

    it('rejects if process exits unexpectedly during query', async () => {
      const spawner = await startedSpawner();

      mockProcess.stdin.write = vi.fn(function(
        this: Writable,
        _chunk: any,
        encodingOrCb?: BufferEncoding | ((error: Error | null | undefined) => void),
        cb?: (error: Error | null | undefined) => void,
      ) {
        const callback = typeof encodingOrCb === 'function' ? encodingOrCb : cb;
        if (callback) callback(null);
        return true;
      }) as any;

      const queryPromise = spawner.sendQuery('test');
      await new Promise(r => setTimeout(r, 10));

      // Process crashes
      mockProcess.emit('exit', 1, null);

      await expect(queryPromise).rejects.toThrow(/exit/i);
    });

    it('generates unique query IDs', async () => {
      const spawner = await startedSpawner();
      const writes = captureStdinWrites();

      // Send two queries (complete the first before sending the second)
      const q1Promise = spawner.sendQuery('query 1');
      await new Promise(r => setTimeout(r, 10));
      const cmd1 = JSON.parse(writes[0].trim());
      emitLine(mockProcess, { type: 'complete', id: cmd1.id });
      await q1Promise;

      const q2Promise = spawner.sendQuery('query 2');
      await new Promise(r => setTimeout(r, 10));
      const cmd2 = JSON.parse(writes[1].trim());
      emitLine(mockProcess, { type: 'complete', id: cmd2.id });
      await q2Promise;

      expect(cmd1.id).not.toBe(cmd2.id);
      expect(cmd1.id).toMatch(/^eval-/);
      expect(cmd2.id).toMatch(/^eval-/);
    });

    it('handles malformed JSON lines gracefully', async () => {
      const spawner = await startedSpawner();
      const writes = captureStdinWrites();

      const queryPromise = spawner.sendQuery('test');
      await new Promise(r => setTimeout(r, 10));
      const cmd = JSON.parse(writes[0].trim());

      // Emit malformed JSON (should be skipped without crashing)
      mockProcess.stdout.push('this is not json\n');

      // Then emit valid events
      emitLine(mockProcess, { type: 'text', id: cmd.id, content: 'ok' });
      emitLine(mockProcess, { type: 'complete', id: cmd.id });

      const result = await queryPromise;
      expect(result.events.length).toBe(2);
      expect(result.error).toBeNull();
    });

    it('includes disallowedTools in default options', async () => {
      const spawner = await startedSpawner();
      const writes = captureStdinWrites();

      const queryPromise = spawner.sendQuery('test');
      await new Promise(r => setTimeout(r, 10));
      const cmd = JSON.parse(writes[0].trim());

      expect(cmd.options.disallowedTools).toEqual(
        expect.arrayContaining(['Write', 'Edit', 'NotebookEdit']),
      );

      emitLine(mockProcess, { type: 'complete', id: cmd.id });
      await queryPromise;
    });

    it('sets sandbox.enabled to false for eval queries', async () => {
      const spawner = await startedSpawner();
      const writes = captureStdinWrites();

      const queryPromise = spawner.sendQuery('test');
      await new Promise(r => setTimeout(r, 10));
      const cmd = JSON.parse(writes[0].trim());

      expect(cmd.options.sandbox).toEqual({ enabled: false });

      emitLine(mockProcess, { type: 'complete', id: cmd.id });
      await queryPromise;
    });

    it('sets forceTrace to true', async () => {
      const spawner = await startedSpawner();
      const writes = captureStdinWrites();

      const queryPromise = spawner.sendQuery('test');
      await new Promise(r => setTimeout(r, 10));
      const cmd = JSON.parse(writes[0].trim());

      expect(cmd.options.forceTrace).toBe(true);

      emitLine(mockProcess, { type: 'complete', id: cmd.id });
      await queryPromise;
    });

    it('sets sessionType to eval', async () => {
      const spawner = await startedSpawner();
      const writes = captureStdinWrites();

      const queryPromise = spawner.sendQuery('test');
      await new Promise(r => setTimeout(r, 10));
      const cmd = JSON.parse(writes[0].trim());

      expect(cmd.options.sessionType).toBe('eval');

      emitLine(mockProcess, { type: 'complete', id: cmd.id });
      await queryPromise;
    });

    it('uses conversationId equal to queryId', async () => {
      const spawner = await startedSpawner();
      const writes = captureStdinWrites();

      const queryPromise = spawner.sendQuery('test');
      await new Promise(r => setTimeout(r, 10));
      const cmd = JSON.parse(writes[0].trim());

      expect(cmd.options.conversationId).toBe(cmd.id);

      emitLine(mockProcess, { type: 'complete', id: cmd.id });
      await queryPromise;
    });

    it('defaults model to claude-sonnet-4-6', async () => {
      const spawner = await startedSpawner();
      const writes = captureStdinWrites();

      const queryPromise = spawner.sendQuery('test');
      await new Promise(r => setTimeout(r, 10));
      const cmd = JSON.parse(writes[0].trim());

      expect(cmd.options.model).toBe('claude-sonnet-4-6');

      emitLine(mockProcess, { type: 'complete', id: cmd.id });
      await queryPromise;
    });

    it('defaults maxBudgetUsd to 3.00', async () => {
      const spawner = await startedSpawner();
      const writes = captureStdinWrites();

      const queryPromise = spawner.sendQuery('test');
      await new Promise(r => setTimeout(r, 10));
      const cmd = JSON.parse(writes[0].trim());

      expect(cmd.options.maxBudgetUsd).toBe(3.00);

      emitLine(mockProcess, { type: 'complete', id: cmd.id });
      await queryPromise;
    });
  });

  describe('close()', () => {
    it('closes stdin and waits for process exit', async () => {
      const spawner = await startedSpawner();

      const endSpy = vi.spyOn(mockProcess.stdin, 'end');

      const closePromise = spawner.close();

      // Simulate process exit
      await new Promise(r => setTimeout(r, 10));
      mockProcess.emit('exit', 0, null);

      await closePromise;

      expect(endSpy).toHaveBeenCalled();
    });

    it('cleans up temp directory', async () => {
      const spawner = await startedSpawner();

      const closePromise = spawner.close();
      await new Promise(r => setTimeout(r, 10));
      mockProcess.emit('exit', 0, null);
      await closePromise;

      expect(mockRmSync).toHaveBeenCalledWith(
        expect.stringContaining('orion-eval'),
        { recursive: true, force: true },
      );
    });

    it('force kills after 30s if process does not exit', async () => {
      vi.useFakeTimers();
      const spawner = await startedSpawner();

      const closePromise = spawner.close();

      // Advance past 30s timeout
      vi.advanceTimersByTime(31_000);

      // Process should be killed
      await closePromise;

      expect(mockProcess.kill).toHaveBeenCalledWith('SIGKILL');

      vi.useRealTimers();
    });

    it('handles close() when not started (no-op)', async () => {
      const spawner = new SidecarSpawner(createConfig());
      // Should not throw
      await spawner.close();
    });

    it('handles close() errors gracefully during cleanup', async () => {
      mockRmSync.mockImplementation(() => {
        throw new Error('ENOENT');
      });

      const spawner = await startedSpawner();

      const closePromise = spawner.close();
      await new Promise(r => setTimeout(r, 10));
      mockProcess.emit('exit', 0, null);

      // Should not throw even if rmSync fails
      await closePromise;
    });
  });

  describe('edge cases', () => {
    it('handles stdin write error when process is already dead', async () => {
      const spawner = await startedSpawner();

      // Make stdin.write call back with error (process already dead)
      mockProcess.stdin.write = vi.fn(function(
        this: Writable,
        _chunk: any,
        encodingOrCb?: BufferEncoding | ((error: Error | null | undefined) => void),
        cb?: (error: Error | null | undefined) => void,
      ) {
        const callback = typeof encodingOrCb === 'function' ? encodingOrCb : cb;
        if (callback) callback(new Error('write EPIPE'));
        return false;
      }) as any;

      await expect(spawner.sendQuery('test')).rejects.toThrow(/write.*stdin|EPIPE/i);
    });

    it('collects multiple event types in events array', async () => {
      const spawner = await startedSpawner();
      const writes = captureStdinWrites();

      const queryPromise = spawner.sendQuery('multi-event test');
      await new Promise(r => setTimeout(r, 10));
      const cmd = JSON.parse(writes[0].trim());

      // Emit a rich sequence of events
      emitLine(mockProcess, { type: 'thinking', id: cmd.id, content: 'hmm' });
      emitLine(mockProcess, { type: 'text', id: cmd.id, content: 'hello' });
      emitLine(mockProcess, { type: 'toolStarting', id: cmd.id, toolId: 't1', name: 'Read' });
      emitLine(mockProcess, { type: 'toolStart', id: cmd.id, toolId: 't1', name: 'Read', input: {} });
      emitLine(mockProcess, { type: 'toolComplete', id: cmd.id, toolId: 't1', result: 'ok', isError: false });
      emitLine(mockProcess, { type: 'usageUpdate', id: cmd.id, outputTokens: 100 });
      emitLine(mockProcess, {
        type: 'complete',
        id: cmd.id,
        sessionId: 'sess',
        costUsd: 0.05,
        tokenCount: 200,
        durationMs: 3000,
        traceId: 'trace-xyz',
        stopReason: 'end_turn',
      });

      const result = await queryPromise;
      expect(result.events.length).toBe(7);
      const eventTypes = result.events.map((e: any) => e.type);
      expect(eventTypes).toEqual([
        'thinking', 'text', 'toolStarting', 'toolStart',
        'toolComplete', 'usageUpdate', 'complete',
      ]);
      expect(result.traceId).toBe('trace-xyz');
    });

    it('ignores events with no id field', async () => {
      const spawner = await startedSpawner();
      const writes = captureStdinWrites();

      const queryPromise = spawner.sendQuery('test');
      await new Promise(r => setTimeout(r, 10));
      const cmd = JSON.parse(writes[0].trim());

      // Emit event with no id (should be ignored)
      emitLine(mockProcess, { type: 'pong' });

      // Emit valid events
      emitLine(mockProcess, { type: 'text', id: cmd.id, content: 'ok' });
      emitLine(mockProcess, { type: 'complete', id: cmd.id });

      const result = await queryPromise;
      expect(result.events.length).toBe(2);
    });

    it('returns defaults for missing complete fields', async () => {
      const spawner = await startedSpawner();
      const writes = captureStdinWrites();

      const queryPromise = spawner.sendQuery('test');
      await new Promise(r => setTimeout(r, 10));
      const cmd = JSON.parse(writes[0].trim());

      // Complete event with minimal fields
      emitLine(mockProcess, { type: 'complete', id: cmd.id });

      const result = await queryPromise;
      expect(result.traceId).toBeNull();
      expect(result.sessionId).toBeNull();
      expect(result.costUsd).toBe(0);
      expect(result.durationMs).toBe(0);
      expect(result.tokenCount).toBe(0);
      expect(result.stopReason).toBeNull();
      expect(result.error).toBeNull();
    });

    it('handles empty lines from stdout', async () => {
      const spawner = await startedSpawner();
      const writes = captureStdinWrites();

      const queryPromise = spawner.sendQuery('test');
      await new Promise(r => setTimeout(r, 10));
      const cmd = JSON.parse(writes[0].trim());

      // Emit empty lines
      mockProcess.stdout.push('\n');
      mockProcess.stdout.push('  \n');

      // Then valid events
      emitLine(mockProcess, { type: 'complete', id: cmd.id });

      const result = await queryPromise;
      expect(result.events.length).toBe(1);
    });
  });
});
