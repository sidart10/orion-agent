/**
 * CCW CLI Resume Strategy Tests
 *
 * Tests for selecting resume strategy (native/prompt-concat/hybrid)
 * and building context prefixes from parsed session messages.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Mock sibling modules ────────────────────────────────────────────────────

vi.mock('../../../../src-tauri/sidecar/ccw/cli/session-discovery.mjs', () => ({
  discoverSession: vi.fn(),
}));

vi.mock('../../../../src-tauri/sidecar/ccw/cli/session-parsers.mjs', () => ({
  parseSession: vi.fn(),
}));

let resumeModule: any;
let mockDiscoverSession: any;
let mockParseSession: any;

beforeEach(async () => {
  vi.resetModules();

  // Re-mock after resetModules
  vi.doMock(
    '../../../../src-tauri/sidecar/ccw/cli/session-discovery.mjs',
    () => ({
      discoverSession: vi.fn(),
    }),
  );
  vi.doMock(
    '../../../../src-tauri/sidecar/ccw/cli/session-parsers.mjs',
    () => ({
      parseSession: vi.fn(),
    }),
  );

  resumeModule = await import(
    '../../../../src-tauri/sidecar/ccw/cli/resume-strategy.mjs'
  );

  const discoveryMod = await import(
    '../../../../src-tauri/sidecar/ccw/cli/session-discovery.mjs'
  );
  const parsersMod = await import(
    '../../../../src-tauri/sidecar/ccw/cli/session-parsers.mjs'
  );

  mockDiscoverSession = discoveryMod.discoverSession;
  mockParseSession = parsersMod.parseSession;
});

// ── Helpers ─────────────────────────────────────────────────────────────────

function makeExecution(overrides: Record<string, any> = {}): any {
  return {
    id: 'gem-143022-x7k2',
    tool: 'gemini',
    dir: '/Users/test/project',
    nativeSessionId: 'sess-abc',
    timestamp: '2026-03-21T10:00:00.000Z',
    ...overrides,
  };
}

function makeMessages(): any[] {
  return [
    { role: 'user', content: 'Analyze the codebase' },
    { role: 'assistant', content: 'I will analyze the codebase structure.' },
    {
      role: 'assistant',
      content: 'Tool call: read_file',
      toolName: 'read_file',
      toolInput: '{"path":"src/main.ts"}',
    },
    {
      role: 'system',
      content: 'Tool result: read_file',
      toolName: 'read_file',
      toolResult: 'export function main() {}',
    },
    { role: 'assistant', content: 'The main function is defined here.' },
  ];
}

// ── getResumeFlag ───────────────────────────────────────────────────────────

describe('getResumeFlag', () => {
  it('returns --resume flag for gemini', () => {
    const result = resumeModule.getResumeFlag('gemini');
    expect(result).toEqual({ flag: '--resume', style: 'flag' });
  });

  it('returns --resume flag for claude', () => {
    const result = resumeModule.getResumeFlag('claude');
    expect(result).toEqual({ flag: '--resume', style: 'flag' });
  });

  it('returns resume subcommand for codex', () => {
    const result = resumeModule.getResumeFlag('codex');
    expect(result).toEqual({ flag: 'resume', style: 'subcommand' });
  });

  it('returns --resume flag for qwen', () => {
    const result = resumeModule.getResumeFlag('qwen');
    expect(result).toEqual({ flag: '--resume', style: 'flag' });
  });

  it('returns --session flag for opencode', () => {
    const result = resumeModule.getResumeFlag('opencode');
    expect(result).toEqual({ flag: '--session', style: 'flag' });
  });

  it('returns default --resume for unknown tool', () => {
    const result = resumeModule.getResumeFlag('unknowntool');
    expect(result).toEqual({ flag: '--resume', style: 'flag' });
  });
});

// ── supportsNativeResume ────────────────────────────────────────────────────

describe('supportsNativeResume', () => {
  it.each(['gemini', 'claude', 'codex', 'qwen', 'opencode'])(
    'returns true for %s',
    (tool) => {
      expect(resumeModule.supportsNativeResume(tool)).toBe(true);
    },
  );

  it('returns false for unknown tool', () => {
    expect(resumeModule.supportsNativeResume('unknowntool')).toBe(false);
  });

  it('returns false for empty string', () => {
    expect(resumeModule.supportsNativeResume('')).toBe(false);
  });
});

// ── buildContextPrefix ──────────────────────────────────────────────────────

describe('buildContextPrefix', () => {
  it('formats user messages as [User]: text', () => {
    const msgs = [{ role: 'user', content: 'Hello world' }];
    const result = resumeModule.buildContextPrefix(msgs);
    expect(result).toContain('[User]: Hello world');
  });

  it('formats assistant messages as [Assistant]: text', () => {
    const msgs = [{ role: 'assistant', content: 'I can help with that.' }];
    const result = resumeModule.buildContextPrefix(msgs);
    expect(result).toContain('[Assistant]: I can help with that.');
  });

  it('formats system messages as [System]: text', () => {
    const msgs = [{ role: 'system', content: 'Session started' }];
    const result = resumeModule.buildContextPrefix(msgs);
    expect(result).toContain('[System]: Session started');
  });

  it('formats tool use with [used tool: ToolName]', () => {
    const msgs = [
      {
        role: 'assistant',
        content: 'Tool call: read_file',
        toolName: 'read_file',
        toolInput: '{"path":"a.ts"}',
      },
    ];
    const result = resumeModule.buildContextPrefix(msgs);
    expect(result).toContain('[Assistant used tool: read_file]');
  });

  it('formats tool results with [Tool result: ToolName]', () => {
    const msgs = [
      {
        role: 'system',
        content: 'Tool result: read_file',
        toolName: 'read_file',
        toolResult: 'file content here',
      },
    ];
    const result = resumeModule.buildContextPrefix(msgs);
    expect(result).toContain('[Tool result: read_file]');
  });

  it('wraps in <previous_conversation> tags', () => {
    const msgs = [{ role: 'user', content: 'hi' }];
    const result = resumeModule.buildContextPrefix(msgs);
    expect(result).toContain('<previous_conversation>');
    expect(result).toContain('</previous_conversation>');
  });

  it('includes continuation prompt at the end', () => {
    const msgs = [{ role: 'user', content: 'hi' }];
    const result = resumeModule.buildContextPrefix(msgs);
    expect(result).toContain(
      'Continue from where we left off. Here is my new request:',
    );
  });

  it('truncates when messages exceed maxTokens', () => {
    // Create many messages that exceed a small budget
    const msgs = Array.from({ length: 100 }, (_, i) => ({
      role: 'user',
      content: `Message number ${i} with some substantial content to take up space in the context window.`,
    }));

    const result = resumeModule.buildContextPrefix(msgs, { maxTokens: 200 });

    // Should include truncation notice
    expect(result).toContain('[...earlier messages truncated...]');
    // Should still have the wrapper tags
    expect(result).toContain('<previous_conversation>');
    expect(result).toContain('</previous_conversation>');
  });

  it('adds truncation notice when truncated', () => {
    const msgs = Array.from({ length: 50 }, (_, i) => ({
      role: 'assistant',
      content: `Response ${i}: ${'x'.repeat(100)}`,
    }));

    const result = resumeModule.buildContextPrefix(msgs, { maxTokens: 100 });
    expect(result).toContain('[...earlier messages truncated...]');
  });

  it('keeps most recent messages when truncating', () => {
    const msgs = [
      { role: 'user', content: 'OLD message that should be dropped' },
      ...Array.from({ length: 20 }, (_, i) => ({
        role: 'assistant',
        content: `Padding message ${i}: ${'x'.repeat(200)}`,
      })),
      { role: 'user', content: 'RECENT message that should be kept' },
    ];

    const result = resumeModule.buildContextPrefix(msgs, { maxTokens: 300 });

    // Most recent message should be present
    expect(result).toContain('RECENT message that should be kept');
  });

  it('returns empty string for empty messages array', () => {
    const result = resumeModule.buildContextPrefix([]);
    expect(result).toBe('');
  });

  it('returns empty string for null input', () => {
    const result = resumeModule.buildContextPrefix(null);
    expect(result).toBe('');
  });

  it('returns empty string for undefined input', () => {
    const result = resumeModule.buildContextPrefix(undefined);
    expect(result).toBe('');
  });

  it('handles a full conversation with mixed message types', () => {
    const msgs = makeMessages();
    const result = resumeModule.buildContextPrefix(msgs);
    expect(result).toContain('[User]: Analyze the codebase');
    expect(result).toContain(
      '[Assistant]: I will analyze the codebase structure.',
    );
    expect(result).toContain('[Assistant used tool: read_file]');
    expect(result).toContain('[Tool result: read_file]');
    expect(result).toContain(
      '[Assistant]: The main function is defined here.',
    );
  });
});

// ── selectResumeStrategy ────────────────────────────────────────────────────

describe('selectResumeStrategy', () => {
  it('returns native when discovery finds a session (hybrid default)', () => {
    mockDiscoverSession.mockReturnValue({
      filePath: '/home/.claude/projects/test/sess-abc.jsonl',
      tool: 'gemini',
      sessionId: 'sess-abc',
      confidence: 1.0,
    });

    const result = resumeModule.selectResumeStrategy(makeExecution());

    expect(result.strategy).toBe('native');
    expect(result.sessionId).toBe('sess-abc');
    expect(result.tool).toBe('gemini');
  });

  it('returns prompt-concat when discovery fails (hybrid default)', () => {
    mockDiscoverSession.mockReturnValue(null);

    const result = resumeModule.selectResumeStrategy(makeExecution());

    // Gemini is in PARSEABLE_TOOLS, so it tries prompt-concat.
    // discoverSession returns null on the 2nd call inside buildPromptConcatResult too.
    expect(result.strategy).toBe('prompt-concat');
    expect(result.tool).toBe('gemini');
  });

  it('returns prompt-concat when preferred strategy is prompt-concat', () => {
    mockDiscoverSession.mockReturnValue({
      filePath: '/tmp/session.json',
      tool: 'gemini',
      confidence: 1.0,
    });
    mockParseSession.mockReturnValue([
      { role: 'user', content: 'hello' },
    ]);

    const result = resumeModule.selectResumeStrategy(makeExecution(), {
      preferredStrategy: 'prompt-concat',
    });

    expect(result.strategy).toBe('prompt-concat');
  });

  it('returns native with null sessionId when preferred is native but no session found', () => {
    mockDiscoverSession.mockReturnValue(null);

    const execution = makeExecution({ nativeSessionId: null });
    const result = resumeModule.selectResumeStrategy(execution, {
      preferredStrategy: 'native',
    });

    expect(result.strategy).toBe('native');
    expect(result.sessionId).toBeNull();
  });

  it('returns native with execution nativeSessionId when preferred is native but no file discovered', () => {
    mockDiscoverSession.mockReturnValue(null);

    const execution = makeExecution({ nativeSessionId: 'sess-from-exec' });
    const result = resumeModule.selectResumeStrategy(execution, {
      preferredStrategy: 'native',
    });

    expect(result.strategy).toBe('native');
    expect(result.sessionId).toBe('sess-from-exec');
  });

  it('includes resume flag info in result', () => {
    mockDiscoverSession.mockReturnValue({
      filePath: '/tmp/session.jsonl',
      tool: 'claude',
      sessionId: 'sess-1',
      confidence: 1.0,
    });

    const result = resumeModule.selectResumeStrategy(
      makeExecution({ tool: 'claude' }),
    );

    expect(result.resumeFlag).toBeDefined();
    expect(result.resumeFlag.flag).toBe('--resume');
    expect(result.resumeFlag.style).toBe('flag');
  });

  it('includes correct tool in result', () => {
    mockDiscoverSession.mockReturnValue(null);

    const result = resumeModule.selectResumeStrategy(
      makeExecution({ tool: 'claude' }),
    );

    expect(result.tool).toBe('claude');
  });

  it('handles null execution gracefully', () => {
    const result = resumeModule.selectResumeStrategy(null);
    expect(result).toBeDefined();
    expect(result.tool).toBe('unknown');
  });

  it('handles undefined execution gracefully', () => {
    const result = resumeModule.selectResumeStrategy(undefined);
    expect(result).toBeDefined();
    expect(result.tool).toBe('unknown');
  });

  it('handles execution with no tool gracefully', () => {
    const result = resumeModule.selectResumeStrategy({ id: 'x' });
    expect(result).toBeDefined();
    expect(result.tool).toBe('unknown');
  });

  it('returns codex resume flag for codex tool', () => {
    mockDiscoverSession.mockReturnValue(null);

    const result = resumeModule.selectResumeStrategy(
      makeExecution({ tool: 'codex' }),
    );

    expect(result.resumeFlag.flag).toBe('resume');
    expect(result.resumeFlag.style).toBe('subcommand');
  });

  it('falls back to prompt-concat in hybrid mode for unsupported parser tool', () => {
    // Codex is in NATIVE_RESUME_TOOLS but NOT in PARSEABLE_TOOLS
    mockDiscoverSession.mockReturnValue(null);

    const result = resumeModule.selectResumeStrategy(
      makeExecution({ tool: 'codex' }),
    );

    // Hybrid fallback, but codex is not parseable, so contextPrefix should be null
    expect(result.strategy).toBe('prompt-concat');
    expect(result.contextPrefix).toBeNull();
  });

  it('builds context prefix from parsed session in prompt-concat mode', () => {
    const sessionPath = '/tmp/session.json';
    mockDiscoverSession.mockReturnValue({
      filePath: sessionPath,
      tool: 'gemini',
      confidence: 0.9,
    });
    mockParseSession.mockReturnValue([
      { role: 'user', content: 'Analyze this' },
      { role: 'assistant', content: 'Sure, analyzing.' },
    ]);

    const result = resumeModule.selectResumeStrategy(makeExecution(), {
      preferredStrategy: 'prompt-concat',
    });

    expect(result.strategy).toBe('prompt-concat');
    expect(result.contextPrefix).toContain('[User]: Analyze this');
    expect(result.contextPrefix).toContain('[Assistant]: Sure, analyzing.');
    expect(result.sessionFilePath).toBe(sessionPath);
  });
});
