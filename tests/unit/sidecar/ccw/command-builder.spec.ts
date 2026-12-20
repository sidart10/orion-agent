/**
 * CCW CLI Command Builder Tests
 *
 * Tests buildCommand() and checkToolAvailability() from command-builder.mjs.
 * C1 scope: Gemini fully implemented; other CLIs throw "deferred to C2".
 *
 * Uses vi.mock for child_process spawn (which command-builder uses for PATH lookup).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ── Mock child_process at module level ──────────────────────────────────────

/**
 * spawnHandler controls what each spawn call returns.
 * Tests set this before calling checkToolAvailability().
 */
let spawnHandler: (tool: string) => { code: number; stdout: string };

/**
 * The mock spawn function. We define it here so vi.mock can close over it
 * AND tests can assert on call counts via mockSpawn.
 */
const mockSpawn = vi.fn((_cmd: string, args: string[], _opts: unknown) => {
  const tool = args[0];
  const result = spawnHandler(tool);

  type DataCb = (data: Buffer) => void;
  type CloseCb = (code: number) => void;
  type ErrorCb = (err: Error) => void;

  const stdoutListeners: DataCb[] = [];
  const closeListeners: CloseCb[] = [];
  const errorListeners: ErrorCb[] = [];

  const child = {
    stdout: {
      on: vi.fn((event: string, cb: DataCb) => {
        if (event === 'data') stdoutListeners.push(cb);
      }),
    },
    on: vi.fn((event: string, cb: CloseCb | ErrorCb) => {
      if (event === 'close') closeListeners.push(cb as CloseCb);
      if (event === 'error') errorListeners.push(cb as ErrorCb);
    }),
    kill: vi.fn(),
  };

  // Simulate async resolution on next microtask
  queueMicrotask(() => {
    if (result.stdout) {
      for (const cb of stdoutListeners) cb(Buffer.from(result.stdout));
    }
    for (const cb of closeListeners) cb(result.code);
  });

  return child;
});

vi.mock('child_process', () => ({
  default: { spawn: mockSpawn },
  spawn: mockSpawn,
}));

// ── Import the module under test ────────────────────────────────────────────

const {
  buildCommand,
  checkToolAvailability,
  clearToolCache,
  isDebugEnabled,
  debugLog,
  validateCliArg,
} = await import(
  '../../../../src-tauri/sidecar/ccw/cli/command-builder.mjs'
);

// ── Tests ───────────────────────────────────────────────────────────────────

describe('command-builder', () => {
  beforeEach(() => {
    clearToolCache();
    mockSpawn.mockClear();
    // Default: tools are found at a predictable path
    spawnHandler = (tool: string) => ({
      code: 0,
      stdout: `/usr/local/bin/${tool}\n`,
    });
    // Clear debug env
    delete process.env.DEBUG;
    delete process.env.CCW_DEBUG;
  });

  // ── isDebugEnabled ──────────────────────────────────────────────────────

  describe('isDebugEnabled', () => {
    afterEach(() => {
      delete process.env.DEBUG;
      delete process.env.CCW_DEBUG;
    });

    it('returns false when no debug env vars are set', () => {
      expect(isDebugEnabled()).toBe(false);
    });

    it('returns true when DEBUG=true', () => {
      process.env.DEBUG = 'true';
      expect(isDebugEnabled()).toBe(true);
    });

    it('returns true when DEBUG=1', () => {
      process.env.DEBUG = '1';
      expect(isDebugEnabled()).toBe(true);
    });

    it('returns true when CCW_DEBUG=true', () => {
      process.env.CCW_DEBUG = 'true';
      expect(isDebugEnabled()).toBe(true);
    });

    it('returns false for arbitrary DEBUG values', () => {
      process.env.DEBUG = 'verbose';
      expect(isDebugEnabled()).toBe(false);
    });
  });

  // ── debugLog ────────────────────────────────────────────────────────────

  describe('debugLog', () => {
    afterEach(() => {
      delete process.env.CCW_DEBUG;
    });

    it('does not log when debug is disabled', () => {
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
      debugLog('TEST', 'hello');
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    });

    it('logs to stderr when debug is enabled', () => {
      process.env.CCW_DEBUG = 'true';
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
      debugLog('TEST', 'hello world');
      expect(spy).toHaveBeenCalledTimes(1);
      const msg = spy.mock.calls[0][0] as string;
      expect(msg).toContain('[CCW-CLI]');
      expect(msg).toContain('[TEST]');
      expect(msg).toContain('hello world');
      spy.mockRestore();
    });

    it('includes JSON data when provided', () => {
      process.env.CCW_DEBUG = 'true';
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
      debugLog('BUILD', 'params', { tool: 'gemini' });
      expect(spy).toHaveBeenCalledTimes(1);
      const [msg, data] = spy.mock.calls[0];
      expect(msg).toContain('[BUILD]');
      expect(data).toContain('"tool"');
      spy.mockRestore();
    });
  });

  // ── checkToolAvailability ───────────────────────────────────────────────

  describe('checkToolAvailability', () => {
    it('returns available: true with path when tool is found', async () => {
      spawnHandler = () => ({ code: 0, stdout: '/usr/local/bin/gemini\n' });
      const result = await checkToolAvailability('gemini');
      expect(result).toEqual({ available: true, path: '/usr/local/bin/gemini' });
    });

    it('returns available: false when tool is not found (exit code 1)', async () => {
      spawnHandler = () => ({ code: 1, stdout: '' });
      const result = await checkToolAvailability('nonexistent');
      expect(result).toEqual({ available: false, path: null });
    });

    it('returns first path when which returns multiple lines', async () => {
      spawnHandler = () => ({
        code: 0,
        stdout: '/usr/local/bin/gemini\n/usr/bin/gemini\n',
      });
      const result = await checkToolAvailability('gemini');
      expect(result.path).toBe('/usr/local/bin/gemini');
    });

    it('caches successful lookups', async () => {
      spawnHandler = () => ({ code: 0, stdout: '/usr/local/bin/gemini\n' });

      await checkToolAvailability('gemini');
      await checkToolAvailability('gemini');

      // spawn should only be called once due to caching
      expect(mockSpawn).toHaveBeenCalledTimes(1);
    });

    it('does not cache failed lookups', async () => {
      spawnHandler = () => ({ code: 1, stdout: '' });
      await checkToolAvailability('gemini');

      spawnHandler = () => ({ code: 0, stdout: '/usr/local/bin/gemini\n' });
      await checkToolAvailability('gemini');

      // Should have called spawn twice since first failure was not cached
      expect(mockSpawn).toHaveBeenCalledTimes(2);
    });

    it('clearToolCache resets the cache', async () => {
      spawnHandler = () => ({ code: 0, stdout: '/usr/local/bin/gemini\n' });

      await checkToolAvailability('gemini');
      clearToolCache();
      await checkToolAvailability('gemini');

      expect(mockSpawn).toHaveBeenCalledTimes(2);
    });

    it('returns false when stdout is empty even with code 0', async () => {
      spawnHandler = () => ({ code: 0, stdout: '' });
      const result = await checkToolAvailability('gemini');
      expect(result).toEqual({ available: false, path: null });
    });
  });

  // ── buildCommand ────────────────────────────────────────────────────────

  describe('buildCommand', () => {
    // ── Gemini (fully implemented) ──────────────────────────────────────

    describe('gemini', () => {
      it('returns base gemini command with stream-json output', () => {
        const result = buildCommand({ tool: 'gemini', prompt: 'Fix the bug' });
        expect(result.command).toBe('gemini');
        expect(result.args).toContain('-o');
        expect(result.args).toContain('stream-json');
        expect(result.useStdin).toBe(true);
        expect(result.outputFormat).toBe('json-lines');
      });

      it('includes model flag when model is specified', () => {
        const result = buildCommand({
          tool: 'gemini',
          prompt: 'hello',
          model: 'gemini-2.5-pro',
        });
        expect(result.args).toContain('-m');
        expect(result.args).toContain('gemini-2.5-pro');
      });

      it('does not include model flag when model is not specified', () => {
        const result = buildCommand({ tool: 'gemini', prompt: 'hello' });
        expect(result.args).not.toContain('-m');
      });

      it('adds --approval-mode yolo when mode is write', () => {
        const result = buildCommand({
          tool: 'gemini',
          prompt: 'refactor',
          mode: 'write',
        });
        expect(result.args).toContain('--approval-mode');
        expect(result.args).toContain('yolo');
      });

      it('does not add approval-mode when mode is not write', () => {
        const result = buildCommand({
          tool: 'gemini',
          prompt: 'analyze',
          mode: 'analysis',
        });
        expect(result.args).not.toContain('--approval-mode');
      });

      it('adds --include-directories when include is specified', () => {
        const result = buildCommand({
          tool: 'gemini',
          prompt: 'hello',
          include: 'src/',
        });
        expect(result.args).toContain('--include-directories');
        expect(result.args).toContain('src/');
      });

      it('does not add include flag when include is not specified', () => {
        const result = buildCommand({ tool: 'gemini', prompt: 'hello' });
        expect(result.args).not.toContain('--include-directories');
      });

      it('preserves correct argument order (model before output)', () => {
        const result = buildCommand({
          tool: 'gemini',
          prompt: 'hello',
          model: 'gemini-2.5-flash',
          mode: 'write',
          include: 'lib/',
        });
        const args = result.args;
        const modelIdx = args.indexOf('-m');
        const approvalIdx = args.indexOf('--approval-mode');
        const includeIdx = args.indexOf('--include-directories');
        const outputIdx = args.indexOf('-o');

        // model before approval-mode
        expect(modelIdx).toBeLessThan(approvalIdx);
        // approval-mode before include
        expect(approvalIdx).toBeLessThan(includeIdx);
        // include before output format
        expect(includeIdx).toBeLessThan(outputIdx);
      });

      it('ignores dir parameter (not used by gemini CLI)', () => {
        const result = buildCommand({
          tool: 'gemini',
          prompt: 'hello',
          dir: '/some/path',
        });
        // dir is not included in args - Gemini uses cwd instead
        expect(result.args).not.toContain('/some/path');
      });
    });

    // ── Qwen ──────────────────────────────────────────────────────────

    describe('qwen', () => {
      it('returns base qwen command with stream-json output (same as gemini)', () => {
        const result = buildCommand({ tool: 'qwen', prompt: 'Explain this' });
        expect(result.command).toBe('qwen');
        expect(result.args).toContain('-o');
        expect(result.args).toContain('stream-json');
        expect(result.useStdin).toBe(true);
        expect(result.outputFormat).toBe('json-lines');
      });

      it('includes model flag when specified', () => {
        const result = buildCommand({ tool: 'qwen', prompt: 'hi', model: 'qwen-72b' });
        expect(result.args).toContain('-m');
        expect(result.args).toContain('qwen-72b');
      });

      it('adds --approval-mode yolo for write mode', () => {
        const result = buildCommand({ tool: 'qwen', prompt: 'fix', mode: 'write' });
        expect(result.args).toContain('--approval-mode');
        expect(result.args).toContain('yolo');
      });

      it('adds include filter when specified', () => {
        const result = buildCommand({ tool: 'qwen', prompt: 'hi', include: 'src/' });
        expect(result.args).toContain('--include-directories');
        expect(result.args).toContain('src/');
      });
    });

    // ── Codex ─────────────────────────────────────────────────────────

    describe('codex', () => {
      it('builds exec mode command by default', () => {
        const result = buildCommand({ tool: 'codex', prompt: 'Fix the bug' });
        expect(result.command).toBe('codex');
        expect(result.args).toContain('exec');
        expect(result.args).toContain('--full-auto');
        expect(result.args).toContain('--json');
        expect(result.args).toContain('--skip-git-repo-check');
        expect(result.args).toContain('-');
        expect(result.useStdin).toBe(true);
        expect(result.outputFormat).toBe('json-lines');
      });

      it('includes model flag in exec mode', () => {
        const result = buildCommand({ tool: 'codex', prompt: 'hi', model: 'o3' });
        expect(result.args).toContain('-m');
        expect(result.args).toContain('o3');
      });

      it('does not pass --add-dir for dir param (cwd handles it)', () => {
        const result = buildCommand({ tool: 'codex', prompt: 'hi', dir: '/tmp/project' });
        expect(result.args).not.toContain('--add-dir');
      });

      it('passes --add-dir for include param', () => {
        const result = buildCommand({ tool: 'codex', prompt: 'hi', include: '/tmp/extra,/tmp/lib' });
        expect(result.args).toContain('--add-dir');
        expect(result.args).toContain('/tmp/extra');
        expect(result.args).toContain('/tmp/lib');
      });

      it('builds review mode with --uncommitted by default', () => {
        const result = buildCommand({ tool: 'codex', prompt: '', mode: 'review' });
        expect(result.args[0]).toBe('review');
        expect(result.args).toContain('--uncommitted');
        expect(result.args).toContain('--json');
        expect(result.useStdin).toBe(false);
      });

      it('builds review mode with --base flag', () => {
        const result = buildCommand({ tool: 'codex', prompt: '', mode: 'review', base: 'main' } as any);
        expect(result.args).toContain('--base');
        expect(result.args).toContain('main');
        expect(result.args).not.toContain('--uncommitted');
      });

      it('builds review mode with --commit flag', () => {
        const result = buildCommand({ tool: 'codex', prompt: '', mode: 'review', commit: 'abc123' } as any);
        expect(result.args).toContain('--commit');
        expect(result.args).toContain('abc123');
      });

      it('uses -c model= syntax in review mode', () => {
        const result = buildCommand({ tool: 'codex', prompt: '', mode: 'review', model: 'o3' });
        expect(result.args).toContain('-c');
        expect(result.args).toContain('model=o3');
        expect(result.args).not.toContain('-m');
      });

      it('builds resume mode with session id via exec resume', () => {
        const result = buildCommand({ tool: 'codex', prompt: 'continue', resume: 'sess-123' } as any);
        // Uses `codex exec resume` (non-interactive) not `codex resume` (TUI/requires TTY)
        expect(result.args[0]).toBe('exec');
        expect(result.args[1]).toBe('resume');
        expect(result.args).toContain('sess-123');
        expect(result.args).toContain('--json'); // Codex >=0.100 supports --json on exec resume (T7 fix)
        expect(result.args).toContain('continue');
        expect(result.useStdin).toBe(false);
        expect(result.outputFormat).toBe('json-lines');
      });
    });

    // ── Claude ────────────────────────────────────────────────────────

    describe('claude', () => {
      it('builds base claude command with stream-json output', () => {
        const result = buildCommand({ tool: 'claude', prompt: 'Explain this' });
        expect(result.command).toBe('claude');
        expect(result.args).toContain('-p');
        expect(result.args).toContain('--output-format');
        expect(result.args).toContain('stream-json');
        expect(result.args).toContain('--verbose');
        expect(result.useStdin).toBe(true);
        expect(result.outputFormat).toBe('json-lines');
      });

      it('does not translate write mode into legacy bypassPermissions', () => {
        const result = buildCommand({ tool: 'claude', prompt: 'fix', mode: 'write' });
        expect(result.args).not.toContain('--permission-mode');
        expect(result.args).not.toContain('bypassPermissions');
      });

      it('does not add permission mode for analysis', () => {
        const result = buildCommand({ tool: 'claude', prompt: 'explain', mode: 'analysis' });
        expect(result.args).not.toContain('--permission-mode');
      });

      it('includes model flag', () => {
        const result = buildCommand({ tool: 'claude', prompt: 'hi', model: 'opus' });
        expect(result.args).toContain('--model');
        expect(result.args).toContain('opus');
      });

      it('includes effort flag', () => {
        const result = buildCommand({ tool: 'claude', prompt: 'hi', effort: 'low' } as any);
        expect(result.args).toContain('--effort');
        expect(result.args).toContain('low');
      });

      it('includes dir as --add-dir', () => {
        const result = buildCommand({ tool: 'claude', prompt: 'hi', dir: '/tmp/project' });
        expect(result.args).toContain('--add-dir');
        expect(result.args).toContain('/tmp/project');
      });

      it('builds resume mode', () => {
        const result = buildCommand({ tool: 'claude', prompt: 'continue', resume: 'sess-456' } as any);
        expect(result.args).toContain('--resume');
        expect(result.args).toContain('sess-456');
      });

      it('builds continue session mode', () => {
        const result = buildCommand({ tool: 'claude', prompt: 'more', continueSession: true } as any);
        expect(result.args).toContain('--continue');
      });
    });

    // ── OpenCode ──────────────────────────────────────────────────────

    describe('opencode', () => {
      it('builds opencode command with json format and positional prompt', () => {
        const result = buildCommand({ tool: 'opencode', prompt: 'Explain this code' });
        expect(result.command).toBe('opencode');
        expect(result.args).toContain('run');
        expect(result.args).toContain('--format');
        expect(result.args).toContain('json');
        expect(result.args).toContain('Explain this code');
        expect(result.useStdin).toBe(false);
        expect(result.outputFormat).toBe('json-lines');
      });

      it('includes model flag', () => {
        const result = buildCommand({ tool: 'opencode', prompt: 'hi', model: 'gpt-4o' });
        expect(result.args).toContain('--model');
        expect(result.args).toContain('gpt-4o');
      });

      it('supports session resume', () => {
        const result = buildCommand({ tool: 'opencode', prompt: 'continue', resume: 'sess-789' } as any);
        expect(result.args).toContain('--session');
        expect(result.args).toContain('sess-789');
      });

      it('supports continue session', () => {
        const result = buildCommand({ tool: 'opencode', prompt: 'more', continueSession: true } as any);
        expect(result.args).toContain('--continue');
      });
    });

    // ── Unknown tool ────────────────────────────────────────────────────

    describe('unknown tools', () => {
      it('throws for completely unknown tool', () => {
        expect(() =>
          buildCommand({ tool: 'chatgpt', prompt: 'hello' })
        ).toThrow(/unknown cli tool/i);
      });

      it('includes tool name in error', () => {
        expect(() =>
          buildCommand({ tool: 'foobar', prompt: 'hello' })
        ).toThrow('foobar');
      });
    });

    // ── Edge cases ──────────────────────────────────────────────────────

    describe('edge cases', () => {
      it('handles empty prompt', () => {
        const result = buildCommand({ tool: 'gemini', prompt: '' });
        expect(result.command).toBe('gemini');
        expect(result.useStdin).toBe(true);
      });

      it('handles undefined optional params', () => {
        const result = buildCommand({
          tool: 'gemini',
          prompt: 'hello',
          model: undefined,
          mode: undefined,
          dir: undefined,
          include: undefined,
        });
        expect(result.args).toEqual(['-o', 'stream-json']);
      });

      it('throws when tool is missing', () => {
        expect(() =>
          buildCommand({ prompt: 'hello' } as any)
        ).toThrow();
      });
    });

    // ── Argument injection prevention (Fix 0.4) ─────────────────────────

    describe('argument injection prevention', () => {
      it('rejects model with shell metacharacters', () => {
        expect(() =>
          buildCommand({ tool: 'gemini', prompt: 'hi', model: 'foo; rm -rf /' })
        ).toThrow(/Invalid model/i);
      });

      it('rejects model with backticks', () => {
        expect(() =>
          buildCommand({ tool: 'claude', prompt: 'hi', model: '`whoami`' })
        ).toThrow(/Invalid model/i);
      });

      it('rejects model with $() subshell', () => {
        expect(() =>
          buildCommand({ tool: 'qwen', prompt: 'hi', model: '$(cat /etc/passwd)' })
        ).toThrow(/Invalid model/i);
      });

      it('accepts valid model names', () => {
        // These should not throw
        expect(() =>
          buildCommand({ tool: 'gemini', prompt: 'hi', model: 'gemini-2.5-pro' })
        ).not.toThrow();
        expect(() =>
          buildCommand({ tool: 'claude', prompt: 'hi', model: 'claude-sonnet-4-20250514' })
        ).not.toThrow();
        expect(() =>
          buildCommand({ tool: 'codex', prompt: 'hi', model: 'o3' })
        ).not.toThrow();
        expect(() =>
          buildCommand({ tool: 'opencode', prompt: 'hi', model: 'gpt-4o' })
        ).not.toThrow();
      });

      it('accepts model names with slashes and colons (provider/model)', () => {
        expect(() =>
          buildCommand({ tool: 'opencode', prompt: 'hi', model: 'openrouter/meta-llama/llama-3:70b' })
        ).not.toThrow();
      });

      it('rejects resume with shell metacharacters', () => {
        expect(() =>
          buildCommand({ tool: 'claude', prompt: 'hi', resume: 'sess;rm -rf /' } as any)
        ).toThrow(/Invalid resume/i);
      });

      it('accepts valid resume session IDs', () => {
        expect(() =>
          buildCommand({ tool: 'claude', prompt: 'hi', resume: 'sess-abc-123' } as any)
        ).not.toThrow();
        expect(() =>
          buildCommand({ tool: 'codex', prompt: 'hi', resume: 'abc_def_123' } as any)
        ).not.toThrow();
      });

      it('rejects effort with invalid values', () => {
        expect(() =>
          buildCommand({ tool: 'claude', prompt: 'hi', effort: 'rm -rf /' } as any)
        ).toThrow(/Invalid effort/i);
      });

      it('accepts valid effort values', () => {
        for (const effort of ['low', 'medium', 'high']) {
          expect(() =>
            buildCommand({ tool: 'claude', prompt: 'hi', effort } as any)
          ).not.toThrow();
        }
      });

      it('rejects base branch with shell metacharacters', () => {
        expect(() =>
          buildCommand({ tool: 'codex', prompt: '', mode: 'review', base: 'main; echo hacked' } as any)
        ).toThrow(/Invalid base/i);
      });

      it('accepts valid base branch names', () => {
        expect(() =>
          buildCommand({ tool: 'codex', prompt: '', mode: 'review', base: 'main' } as any)
        ).not.toThrow();
        expect(() =>
          buildCommand({ tool: 'codex', prompt: '', mode: 'review', base: 'feature/my-branch' } as any)
        ).not.toThrow();
      });

      it('rejects commit SHA with non-hex characters', () => {
        expect(() =>
          buildCommand({ tool: 'codex', prompt: '', mode: 'review', commit: 'xyz123;rm' } as any)
        ).toThrow(/Invalid commit/i);
      });

      it('accepts valid commit SHAs', () => {
        expect(() =>
          buildCommand({ tool: 'codex', prompt: '', mode: 'review', commit: 'abc123' } as any)
        ).not.toThrow();
        expect(() =>
          buildCommand({ tool: 'codex', prompt: '', mode: 'review', commit: '33a5702f' } as any)
        ).not.toThrow();
        expect(() =>
          buildCommand({ tool: 'codex', prompt: '', mode: 'review', commit: 'deadbeefcafebabe1234567890abcdef12345678' } as any)
        ).not.toThrow();
      });

      it('rejects include with shell metacharacters', () => {
        expect(() =>
          buildCommand({ tool: 'gemini', prompt: 'hi', include: 'src/; rm -rf /' })
        ).toThrow(/Invalid include/i);
      });

      it('rejects include with backticks', () => {
        expect(() =>
          buildCommand({ tool: 'codex', prompt: 'hi', include: '`whoami`' })
        ).toThrow(/Invalid include/i);
      });

      it('accepts valid include paths', () => {
        expect(() =>
          buildCommand({ tool: 'gemini', prompt: 'hi', include: 'src/' })
        ).not.toThrow();
        expect(() =>
          buildCommand({ tool: 'codex', prompt: 'hi', include: '/tmp/extra, /tmp/lib' })
        ).not.toThrow();
        expect(() =>
          buildCommand({ tool: 'codex', prompt: 'hi', include: 'src/components:lib/utils' })
        ).not.toThrow();
      });

      it('rejects dir with shell metacharacters', () => {
        expect(() =>
          buildCommand({ tool: 'claude', prompt: 'hi', dir: '/tmp/$(whoami)' })
        ).toThrow(/Invalid dir/i);
      });

      it('accepts valid dir paths', () => {
        expect(() =>
          buildCommand({ tool: 'claude', prompt: 'hi', dir: '/tmp/project' })
        ).not.toThrow();
        expect(() =>
          buildCommand({ tool: 'claude', prompt: 'hi', dir: '/Users/me/my-project' })
        ).not.toThrow();
      });
    });
  });

  // ── validateCliArg ──────────────────────────────────────────────────────

  describe('validateCliArg', () => {
    it('does nothing for null/undefined values', () => {
      expect(() => validateCliArg('model', null)).not.toThrow();
      expect(() => validateCliArg('model', undefined)).not.toThrow();
    });

    it('does nothing for names without a known pattern', () => {
      expect(() => validateCliArg('unknownParam', 'anything goes')).not.toThrow();
    });

    it('validates model against built-in pattern', () => {
      expect(() => validateCliArg('model', 'gemini-2.5-pro')).not.toThrow();
      expect(() => validateCliArg('model', 'foo; rm -rf /')).toThrow(/Invalid model/);
    });

    it('validates resume against built-in pattern', () => {
      expect(() => validateCliArg('resume', 'sess-abc-123')).not.toThrow();
      expect(() => validateCliArg('resume', 'sess; echo hack')).toThrow(/Invalid resume/);
    });

    it('validates effort against built-in pattern', () => {
      expect(() => validateCliArg('effort', 'high')).not.toThrow();
      expect(() => validateCliArg('effort', 'extreme')).toThrow(/Invalid effort/);
    });

    it('validates mode against built-in pattern', () => {
      expect(() => validateCliArg('mode', 'analysis')).not.toThrow();
      expect(() => validateCliArg('mode', 'write')).not.toThrow();
      expect(() => validateCliArg('mode', 'review')).not.toThrow();
      expect(() => validateCliArg('mode', 'read_only')).not.toThrow();
      expect(() => validateCliArg('mode', 'exec; rm')).toThrow(/Invalid mode/);
    });

    it('validates base against built-in pattern', () => {
      expect(() => validateCliArg('base', 'main')).not.toThrow();
      expect(() => validateCliArg('base', 'feature/my-branch')).not.toThrow();
      expect(() => validateCliArg('base', 'main; echo')).toThrow(/Invalid base/);
    });

    it('validates commit against built-in pattern', () => {
      expect(() => validateCliArg('commit', 'abc123')).not.toThrow();
      expect(() => validateCliArg('commit', 'zzzzzz')).toThrow(/Invalid commit/);
    });

    it('uses custom pattern when provided', () => {
      const alphaOnly = /^[a-zA-Z]+$/;
      expect(() => validateCliArg('custom', 'hello', alphaOnly)).not.toThrow();
      expect(() => validateCliArg('custom', 'hello123', alphaOnly)).toThrow(/Invalid custom/);
    });
  });
});
