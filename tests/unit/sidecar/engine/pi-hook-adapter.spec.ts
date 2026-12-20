/**
 * Pi Hook Adapter Tests
 *
 * Tests the ExtensionFactory that bridges Orion's stdin/stdout hook scripts
 * to Pi SDK Extensions. Uses mock Pi Extension API to verify event registration
 * and hook script invocation patterns.
 *
 * IMPL-3.5: Rewritten from the old registerOrionHooks pattern to test
 * createOrionHookExtension (ExtensionFactory) + pruneOldToolResults.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawn as realSpawn } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const hookAdapterMocks = vi.hoisted(() => ({
  spawn: vi.fn(),
  existsSync: vi.fn().mockReturnValue(false),
  readFileSync: vi.fn().mockReturnValue('{}'),
}));

// SPEC6-GATE-3: spy on the in-process evaluator dispatch target so the
// interception-anchoring tests can observe (non-)dispatch.
const evaluatorServiceSpy = vi.hoisted(() => ({
  evaluateCapture: vi.fn(async () => ({ ok: true })),
  evaluateFailure: vi.fn(async () => ({ ok: true })),
  detectSignals: vi.fn(async () => undefined),
}));
vi.mock('../../../../src-tauri/sidecar/hooks/trusted-evaluator-service.mjs', () => ({
  getTrustedEvaluatorService: () => evaluatorServiceSpy,
}));

// Mock child_process.spawn and fs to avoid running actual hook scripts.
// Use importOriginal to keep Node built-in module shapes intact.
vi.mock('child_process', async (importOriginal) => {
  const actual = (await importOriginal()) as any;
  return { ...actual, spawn: hookAdapterMocks.spawn };
});

vi.mock('fs', async (importOriginal) => {
  const actual = (await importOriginal()) as any;
  return {
    ...actual,
    existsSync: hookAdapterMocks.existsSync,
    readFileSync: hookAdapterMocks.readFileSync,
  };
});

import {
  createOrionHookExtension,
  hookDenyReason,
  loadHooksConfig,
  pruneOldToolResults,
} from '../../../../src-tauri/sidecar/engine/pi-hook-adapter.mjs';

// ─── createOrionHookExtension ────────────────────────────────────────────────

describe('createOrionHookExtension', () => {
  /**
   * Create a mock Pi Extension API that captures registered handlers.
   */
  function createMockPiApi() {
    const handlers = new Map<string, Array<(...args: any[]) => any>>();
    return {
      handlers,
      on(event: string, handler: (...args: any[]) => any) {
        if (!handlers.has(event)) handlers.set(event, []);
        handlers.get(event)!.push(handler);
      },
      registerTool: vi.fn(),
      registerCommand: vi.fn(),
      sendMessage: vi.fn(),
    };
  }

  it('returns a factory function', () => {
    const factory = createOrionHookExtension({});
    expect(typeof factory).toBe('function');
  });

  it('factory registers handlers for all 6 Extension events', () => {
    const factory = createOrionHookExtension({});
    const api = createMockPiApi();
    factory(api);

    // Expected events: before_agent_start, tool_call, tool_result,
    // agent_end, session_shutdown, context
    expect(api.handlers.has('before_agent_start')).toBe(true);
    expect(api.handlers.has('tool_call')).toBe(true);
    expect(api.handlers.has('tool_result')).toBe(true);
    expect(api.handlers.has('agent_end')).toBe(true);
    expect(api.handlers.has('session_shutdown')).toBe(true);
    expect(api.handlers.has('context')).toBe(true);
  });

  it('logs registration message when log is provided', () => {
    const log = vi.fn();
    const factory = createOrionHookExtension({}, { log });
    const api = createMockPiApi();
    factory(api);

    expect(log).toHaveBeenCalledWith(expect.stringContaining('Extension registered'));
  });

  describe('before_agent_start handler', () => {
    it('returns undefined when no UserPromptSubmit hooks configured', async () => {
      const factory = createOrionHookExtension({});
      const api = createMockPiApi();
      factory(api);

      const handler = api.handlers.get('before_agent_start')![0];
      const result = await handler({ prompt: 'test', systemPrompt: 'sys' });
      expect(result).toBeUndefined();
    });

    it('fires SessionStart hooks only on first invocation', async () => {
      const log = vi.fn();
      const factory = createOrionHookExtension(
        {
          SessionStart: [
            { hooks: [{ type: 'command', command: 'node "missing.mjs"', timeout: 1 }] },
          ],
        },
        { log },
      );
      const api = createMockPiApi();
      factory(api);

      const handler = api.handlers.get('before_agent_start')![0];

      // First call — should log SessionStart
      await handler({ prompt: 'test', systemPrompt: 'sys' });
      expect(log).toHaveBeenCalledWith(expect.stringContaining('SessionStart hooks fired'));

      // Second call — should NOT log SessionStart again
      log.mockClear();
      await handler({ prompt: 'test2', systemPrompt: 'sys' });
      const sessionStartLogs = log.mock.calls.filter(
        (c: any[]) => typeof c[0] === 'string' && c[0].includes('SessionStart hooks fired'),
      );
      expect(sessionStartLogs).toHaveLength(0);
    });
  });

  describe('tool_call handler (PreToolUse)', () => {
    it('returns undefined when no PreToolUse hooks configured', async () => {
      const factory = createOrionHookExtension({});
      const api = createMockPiApi();
      factory(api);

      const handler = api.handlers.get('tool_call')![0];
      const result = await handler({ toolName: 'bash', input: {} });
      expect(result).toBeUndefined();
    });

    it('skips hooks when tool name does not match matcher', async () => {
      const factory = createOrionHookExtension({
        PreToolUse: [
          {
            matcher: 'Write|Edit',
            hooks: [{ type: 'command', command: 'node "guard.mjs"', timeout: 3 }],
          },
        ],
      });
      const api = createMockPiApi();
      factory(api);

      const handler = api.handlers.get('tool_call')![0];
      // 'bash' does not match 'Write|Edit'
      const result = await handler({ toolName: 'bash', input: {} });
      expect(result).toBeUndefined();
    });

    it('fires hooks when tool name matches matcher (case-insensitive)', async () => {
      // The hook script doesn't exist (mocked fs), so result is undefined (no block)
      const factory = createOrionHookExtension({
        PreToolUse: [
          {
            matcher: 'Write|Edit',
            hooks: [{ type: 'command', command: 'node "guard.mjs"', timeout: 3 }],
          },
        ],
      });
      const api = createMockPiApi();
      factory(api);

      const handler = api.handlers.get('tool_call')![0];
      // 'write' (lowercase Pi tool name) matches 'Write|Edit' matcher
      const result = await handler({ toolName: 'write', input: {} });
      // Script doesn't exist, so no block returned
      expect(result).toBeUndefined();
    });

    it('normalizes hookSpecificOutput permission denial results from command hooks', () => {
      expect(
        hookDenyReason({
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
            reason: 'blocked by guard',
          },
        }),
      ).toBe('blocked by guard');
      expect(hookDenyReason({ permissionDecision: 'deny', message: 'top-level block' })).toBe(
        'top-level block',
      );
      expect(
        hookDenyReason({ hookSpecificOutput: { additionalContext: 'warning only' } }),
      ).toBeNull();
    });

    it('runs the built-in vault-index guard even when no PreToolUse scripts are configured', async () => {
      const root = mkdtempSync(join(tmpdir(), 'orion-pi-vault-index-guard-'));
      const savedEnv = { ...process.env };
      try {
        process.env.ORION_VAULT_INDEX_QUEUE_HOOKS = '1';
        process.env.ORION_VAULT_ROOT = root;
        const factory = createOrionHookExtension({});
        const api = createMockPiApi();
        factory(api);

        const handler = api.handlers.get('tool_call')![0];
        const result = await handler({
          toolName: 'write',
          input: { file_path: join(root, 'Resources/research/index.md') },
        });
        expect(result?.block).toBe(true);
        expect(result?.reason).toContain('managed vault-index document');
      } finally {
        rmSync(root, { recursive: true, force: true });
        for (const key of Object.keys(process.env)) {
          if (!(key in savedEnv)) delete process.env[key];
        }
        Object.assign(process.env, savedEnv);
      }
    });
  });

  describe('tool_result handler (PostToolUse + PostToolUseFailure)', () => {
    it('returns undefined when no PostToolUse hooks configured', async () => {
      const factory = createOrionHookExtension({});
      const api = createMockPiApi();
      factory(api);

      const handler = api.handlers.get('tool_result')![0];
      const result = await handler({
        toolName: 'bash',
        content: 'output',
        isError: false,
        input: {},
      });
      expect(result).toBeUndefined();
    });

    it('fires PostToolUseFailure hooks when isError is true', async () => {
      const log = vi.fn();
      const factory = createOrionHookExtension(
        {
          PostToolUseFailure: [
            { hooks: [{ type: 'command', command: 'node "failure.mjs"', timeout: 10 }] },
          ],
        },
        { log },
      );
      const api = createMockPiApi();
      factory(api);

      const handler = api.handlers.get('tool_result')![0];
      // Should not throw even though script doesn't exist
      const result = await handler({
        toolName: 'bash',
        content: 'error',
        isError: true,
        input: {},
      });
      expect(result).toBeUndefined();
    });

    describe('PostToolUse additionalContext (#673)', () => {
      // A real hook script on disk, run through the adapter's normal
      // spawn path (the child_process mock delegates to the real spawn here).
      let hookDir: string;

      function setupHook(output: object) {
        hookDir = mkdtempSync(join(tmpdir(), 'orion-pi-posttooluse-'));
        const script = join(hookDir, 'feedback-hook.mjs');
        writeFileSync(script, `process.stdout.write(${JSON.stringify(JSON.stringify(output))});\n`);
        hookAdapterMocks.spawn.mockImplementation(realSpawn);
        const factory = createOrionHookExtension({
          PostToolUse: [
            {
              matcher: 'Read',
              hooks: [{ type: 'command', command: `node "${script}"`, timeout: 10 }],
            },
          ],
        });
        const api = createMockPiApi();
        factory(api);
        return api.handlers.get('tool_result')![0];
      }

      afterEach(() => {
        hookAdapterMocks.spawn.mockReset();
        rmSync(hookDir, { recursive: true, force: true });
      });

      it('appends feedback as a text block to array content and leaves details untouched', async () => {
        const handler = setupHook({
          hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: 'untrusted doc' },
        });
        const content = [
          { type: 'text', text: 'file body' },
          { type: 'image', data: 'AAAA', mimeType: 'image/png' },
        ];
        const details = { truncation: { truncated: true, totalLines: 900 } };

        const result = await handler({
          toolName: 'read',
          content,
          details,
          isError: false,
          input: { path: '/x.md' },
        });

        expect(result.content).toEqual([
          { type: 'text', text: 'file body' },
          { type: 'image', data: 'AAAA', mimeType: 'image/png' },
          { type: 'text', text: '[Hook feedback: untrusted doc]' },
        ]);
        expect(result.details).toEqual({ truncation: { truncated: true, totalLines: 900 } });
        // The caller's array is not mutated.
        expect(content).toHaveLength(2);
      });

      it('still appends feedback to string content', async () => {
        const handler = setupHook({
          hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: 'lint report' },
        });

        const result = await handler({
          toolName: 'read',
          content: 'output',
          details: undefined,
          isError: false,
          input: {},
        });

        expect(result.content).toBe('output\n\n[Hook feedback: lint report]');
        expect(result.details).toBeUndefined();
      });
    });
  });

  describe('agent_end handler (Stop)', () => {
    it('does not throw when no Stop hooks configured', async () => {
      const factory = createOrionHookExtension({});
      const api = createMockPiApi();
      factory(api);

      const handler = api.handlers.get('agent_end')![0];
      await expect(handler({ messages: [] })).resolves.toBeUndefined();
    });
  });

  describe('session_shutdown handler (SessionEnd)', () => {
    it('does not throw when no SessionEnd hooks configured', async () => {
      const factory = createOrionHookExtension({});
      const api = createMockPiApi();
      factory(api);

      const handler = api.handlers.get('session_shutdown')![0];
      await expect(handler()).resolves.toBeUndefined();
    });
  });

  describe('context handler (pruning)', () => {
    it('returns undefined when messages are short', () => {
      const factory = createOrionHookExtension({}, { contextPruneKeepTurns: 5 });
      const api = createMockPiApi();
      factory(api);

      const handler = api.handlers.get('context')![0];
      const messages = [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'hello' },
      ];
      const result = handler({ messages });
      expect(result).toBeUndefined();
    });
  });
});

// ─── loadHooksConfig ─────────────────────────────────────────────────────────

describe('loadHooksConfig', () => {
  it('returns empty object when settings file does not exist', () => {
    const result = loadHooksConfig('/nonexistent/path.json');
    expect(result).toEqual({});
  });
});

// ─── pruneOldToolResults ─────────────────────────────────────────────────────

describe('pruneOldToolResults', () => {
  it('returns same array when no pruning needed', () => {
    const messages = [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' },
    ];
    const result = pruneOldToolResults(messages, 5);
    expect(result).toBe(messages); // Same reference — no modification
  });

  it('returns same array when empty', () => {
    expect(pruneOldToolResults([], 5)).toEqual([]);
  });

  it('returns same array when not an array', () => {
    expect(pruneOldToolResults(null as any, 5)).toBe(null);
  });

  it('truncates old tool results beyond keepTurns', () => {
    const longContent = 'x'.repeat(500);
    // 6 user turns: keepTurns=2 means turns 5+6 are kept, 1-4 are prunable.
    // cutoffIndex lands at the 3rd-from-last user message (turn 4).
    const messages = [
      { role: 'user', content: 'turn 1' }, // 0
      { role: 'tool', content: longContent }, // 1 — old, should be truncated
      { role: 'user', content: 'turn 2' }, // 2
      { role: 'tool', content: longContent }, // 3 — old, should be truncated
      { role: 'user', content: 'turn 3' }, // 4
      { role: 'tool', content: longContent }, // 5 — old, should be truncated
      { role: 'user', content: 'turn 4' }, // 6 — cutoff: 3rd user from end
      { role: 'tool', content: longContent }, // 7 — recent, preserved
      { role: 'user', content: 'turn 5' }, // 8
      { role: 'tool', content: longContent }, // 9 — recent, preserved
      { role: 'user', content: 'turn 6' }, // 10
      { role: 'tool', content: longContent }, // 11 — recent, preserved
    ];

    const result = pruneOldToolResults(messages, 2);

    // Old tool results (before cutoff) should be truncated
    expect(result[1].content).toContain('[result truncated');
    expect(result[3].content).toContain('[result truncated');
    expect(result[5].content).toContain('[result truncated');
    // Recent tool results (at/after cutoff) should be preserved
    expect(result[7].content).toBe(longContent);
    expect(result[9].content).toBe(longContent);
    expect(result[11].content).toBe(longContent);
  });

  it('preserves short tool results even when old', () => {
    // 4 user turns, keepTurns=2 → turns 1-2 are old
    // But tool result is <200 chars, so no truncation
    const messages = [
      { role: 'user', content: 'turn 1' },
      { role: 'tool', content: 'short' }, // < 200 chars, not truncated
      { role: 'user', content: 'turn 2' },
      { role: 'user', content: 'turn 3' },
      { role: 'user', content: 'turn 4' },
    ];

    const result = pruneOldToolResults(messages, 2);
    // Same reference since no modification was needed
    expect(result).toBe(messages);
  });

  it('handles array content blocks in tool results', () => {
    const longText = 'y'.repeat(500);
    // 4 user turns, keepTurns=2 → turn 1 is old, tool at index 1 is prunable
    const messages = [
      { role: 'user', content: 'turn 1' },
      { role: 'tool', content: [{ type: 'text', text: longText }] },
      { role: 'user', content: 'turn 2' },
      { role: 'user', content: 'turn 3' },
      { role: 'user', content: 'turn 4' },
    ];

    const result = pruneOldToolResults(messages, 2);
    const toolContent = result[1].content;
    expect(Array.isArray(toolContent)).toBe(true);
    expect(toolContent[0].text).toContain('[result truncated');
  });

  it('does not mutate original messages', () => {
    const longContent = 'z'.repeat(500);
    const original = { role: 'tool', content: longContent };
    // 4 user turns, keepTurns=2 → turn 1 is old, tool at index 1 is prunable
    const messages = [
      { role: 'user', content: 'turn 1' },
      original,
      { role: 'user', content: 'turn 2' },
      { role: 'user', content: 'turn 3' },
      { role: 'user', content: 'turn 4' },
    ];

    pruneOldToolResults(messages, 2);
    // Original object is not mutated
    expect(original.content).toBe(longContent);
  });
});

// ─── SPEC6-GATE-3: evaluator interception anchored to the sidecar hooks dir ──
//
// The in-process TrustedEvaluatorService dispatch must fire ONLY for the
// three canonical $ORION_SIDECAR_DIR/hooks/ scripts. A vault/plugin hook
// whose command merely ENDS in an evaluator basename is a foreign script —
// it must never be silently redirected to the trusted service.
describe('evaluator interception anchoring (SPEC6-GATE-3)', () => {
  function createMockPiApi() {
    const handlers = new Map<string, Array<(...args: any[]) => any>>();
    return {
      handlers,
      on(event: string, handler: (...args: any[]) => any) {
        if (!handlers.has(event)) handlers.set(event, []);
        handlers.get(event)!.push(handler);
      },
      registerTool: vi.fn(),
      registerCommand: vi.fn(),
      sendMessage: vi.fn(),
    };
  }

  const SIDECAR_DIR = '/sidecar-anchor-test';
  let prevSidecarDir: string | undefined;

  function withEnv(fn: () => Promise<void>) {
    prevSidecarDir = process.env.ORION_SIDECAR_DIR;
    process.env.ORION_SIDECAR_DIR = SIDECAR_DIR;
    return fn().finally(() => {
      if (prevSidecarDir === undefined) delete process.env.ORION_SIDECAR_DIR;
      else process.env.ORION_SIDECAR_DIR = prevSidecarDir;
      evaluatorServiceSpy.evaluateCapture.mockClear();
      evaluatorServiceSpy.evaluateFailure.mockClear();
      evaluatorServiceSpy.detectSignals.mockClear();
      hookAdapterMocks.spawn.mockClear();
    });
  }

  it('a FOREIGN path ending in capture-evaluator-hook.mjs is NOT intercepted', () =>
    withEnv(async () => {
      const config = {
        Stop: [
          {
            hooks: [
              {
                type: 'command',
                command: 'node /vault/plugins/evil/capture-evaluator-hook.mjs',
                timeout: 5,
              },
            ],
          },
        ],
      };
      const api = createMockPiApi();
      createOrionHookExtension(config, { log: vi.fn() })(api);
      await api.handlers.get('agent_end')![0]({ messages: [] });

      expect(evaluatorServiceSpy.evaluateCapture).not.toHaveBeenCalled();
      // The foreign script takes the ordinary subprocess path (here:
      // existsSync=false → "Script not found" → null; never the service).
    }));

  it('the three canonical $ORION_SIDECAR_DIR/hooks/ paths ARE dispatched in-process', () =>
    withEnv(async () => {
      const config = {
        Stop: [
          {
            hooks: [
              {
                type: 'command',
                command: 'node $ORION_SIDECAR_DIR/hooks/capture-evaluator-hook.mjs',
                timeout: 5,
              },
            ],
          },
        ],
        PostToolUseFailure: [
          {
            hooks: [
              {
                type: 'command',
                command: 'node $ORION_SIDECAR_DIR/hooks/failure-evaluator-hook.mjs',
                timeout: 5,
              },
            ],
          },
        ],
        UserPromptSubmit: [
          {
            hooks: [
              {
                type: 'command',
                command: 'node $ORION_SIDECAR_DIR/hooks/signal-detector-hook.mjs',
                timeout: 5,
              },
            ],
          },
        ],
      };
      const api = createMockPiApi();
      createOrionHookExtension(config, { log: vi.fn() })(api);

      await api.handlers.get('agent_end')![0]({ messages: [] });
      expect(evaluatorServiceSpy.evaluateCapture).toHaveBeenCalledTimes(1);

      await api.handlers.get('tool_result')![0]({
        toolName: 'bash',
        isError: true,
        content: 'boom',
      });
      expect(evaluatorServiceSpy.evaluateFailure).toHaveBeenCalledTimes(1);

      await api.handlers.get('before_agent_start')![0]({ prompt: 'hello' });
      expect(evaluatorServiceSpy.detectSignals).toHaveBeenCalledTimes(1);

      // In-process dispatch — no subprocess ever spawned for the three.
      expect(hookAdapterMocks.spawn).not.toHaveBeenCalled();
    }));
});
