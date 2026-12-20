/**
 * Tests for ccw/cli/prompt-builder.mjs
 *
 * Covers:
 * - extractCleanOutput() — priority-based output extraction from turns
 * - mergeConversations() — multi-conversation merging with source tracking
 * - buildMergedPrompt() — prompt building from merged conversations
 * - PromptConcatenator class — all methods and 3 output formats
 * - createPromptConcatenator() — factory function
 * - buildPrompt() / buildMultiTurnPrompt() — convenience helpers
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// We import from the .mjs file — vi.mock handles the output-converter dependency
vi.mock(
  '../../../../src-tauri/sidecar/ccw/cli/output-converter.mjs',
  () => ({
    flattenOutputUnits: vi.fn((units: any[], options: any) => {
      // Simple mock: filter by includeTypes if provided, join content
      let filtered = units;
      if (options?.includeTypes) {
        filtered = filtered.filter((u: any) => options.includeTypes.includes(u.type));
      }
      if (options?.excludeTypes) {
        filtered = filtered.filter((u: any) => !options.excludeTypes.includes(u.type));
      }
      return filtered.map((u: any) => u.content).join('').trim();
    }),
  })
);

// Dynamic import for ESM .mjs module
let mod: any;

beforeEach(async () => {
  mod = await import('../../../../src-tauri/sidecar/ccw/cli/prompt-builder.mjs');
});

// ── Test Data Helpers ───────────────────────────────────────────────

function makeTurn(overrides: any = {}): any {
  return {
    turn: 1,
    timestamp: '2026-03-22T10:00:00.000Z',
    prompt: 'Hello',
    duration_ms: 1500,
    status: 'success',
    exit_code: 0,
    output: {
      stdout: 'World',
      stderr: '',
      truncated: false,
    },
    ...overrides,
  };
}

function makeConversation(overrides: any = {}): any {
  return {
    id: 'conv-001',
    created_at: '2026-03-22T10:00:00.000Z',
    updated_at: '2026-03-22T10:05:00.000Z',
    tool: 'gemini',
    model: 'gemini-2.5-pro',
    mode: 'analysis',
    category: 'user',
    total_duration_ms: 3000,
    turn_count: 1,
    latest_status: 'success',
    turns: [makeTurn()],
    ...overrides,
  };
}

// ── extractCleanOutput ──────────────────────────────────────────────

describe('extractCleanOutput', () => {
  it('should prioritize structured IR when available', () => {
    const turn = makeTurn({
      output: {
        stdout: 'raw stdout',
        stderr: '',
        truncated: false,
        structured: [
          { type: 'agent_message', content: 'structured response' },
          { type: 'stdout', content: ' with stdout' },
        ],
      },
    });

    const result = mod.extractCleanOutput(turn);
    // structured IR is used, flattenOutputUnits is called
    // The mock filters to includeTypes: stdout, code, file_diff
    // so 'agent_message' is excluded by default (not in include list)
    // only 'stdout' type passes the include filter
    expect(result).toContain('stdout');
  });

  it('should fall back to stdout_full when no structured IR', () => {
    const turn = makeTurn({
      output: {
        stdout: 'truncated...',
        stderr: '',
        truncated: true,
        stdout_full: 'full output text here',
      },
    });

    const result = mod.extractCleanOutput(turn);
    expect(result).toBe('full output text here');
  });

  it('should fall back to stdout when no structured IR or stdout_full', () => {
    const turn = makeTurn({
      output: {
        stdout: 'basic output',
        stderr: '',
        truncated: false,
      },
    });

    const result = mod.extractCleanOutput(turn);
    expect(result).toBe('basic output');
  });

  it('should return [No output] when output.stdout is empty', () => {
    const turn = makeTurn({
      output: {
        stdout: '',
        stderr: '',
        truncated: false,
      },
    });

    const result = mod.extractCleanOutput(turn);
    expect(result).toBe('[No output]');
  });

  it('should include thoughts when includeThoughts is true', () => {
    const turn = makeTurn({
      output: {
        stdout: 'raw',
        stderr: '',
        truncated: false,
        structured: [
          { type: 'thought', content: 'thinking...' },
          { type: 'stdout', content: 'output' },
        ],
      },
    });

    const result = mod.extractCleanOutput(turn, { includeThoughts: true });
    // With includeThoughts, 'thought' is added to includeTypes
    expect(result).toContain('thinking');
  });
});

// ── mergeConversations ──────────────────────────────────────────────

describe('mergeConversations', () => {
  it('should merge turns from multiple conversations', () => {
    const conv1 = makeConversation({
      id: 'conv-A',
      turns: [
        makeTurn({ turn: 1, timestamp: '2026-03-22T10:00:00.000Z', prompt: 'First' }),
      ],
    });
    const conv2 = makeConversation({
      id: 'conv-B',
      turns: [
        makeTurn({ turn: 1, timestamp: '2026-03-22T10:01:00.000Z', prompt: 'Second' }),
      ],
    });

    const result = mod.mergeConversations([conv1, conv2]);

    expect(result.mergedTurns).toHaveLength(2);
    expect(result.sourceConversations).toHaveLength(2);
  });

  it('should sort merged turns by timestamp', () => {
    const conv1 = makeConversation({
      id: 'conv-A',
      turns: [
        makeTurn({ turn: 1, timestamp: '2026-03-22T10:05:00.000Z', prompt: 'Later' }),
      ],
    });
    const conv2 = makeConversation({
      id: 'conv-B',
      turns: [
        makeTurn({ turn: 1, timestamp: '2026-03-22T10:00:00.000Z', prompt: 'Earlier' }),
      ],
    });

    const result = mod.mergeConversations([conv1, conv2]);

    expect(result.mergedTurns[0].prompt).toBe('Earlier');
    expect(result.mergedTurns[1].prompt).toBe('Later');
  });

  it('should re-number turns sequentially', () => {
    const conv = makeConversation({
      id: 'conv-A',
      turns: [
        makeTurn({ turn: 5, timestamp: '2026-03-22T10:00:00.000Z' }),
        makeTurn({ turn: 10, timestamp: '2026-03-22T10:01:00.000Z' }),
      ],
    });

    const result = mod.mergeConversations([conv]);

    expect(result.mergedTurns[0].turn).toBe(1);
    expect(result.mergedTurns[1].turn).toBe(2);
  });

  it('should add source_id to each merged turn', () => {
    const conv = makeConversation({
      id: 'conv-X',
      turns: [makeTurn()],
    });

    const result = mod.mergeConversations([conv]);

    expect(result.mergedTurns[0].source_id).toBe('conv-X');
  });

  it('should calculate total duration', () => {
    const conv = makeConversation({
      turns: [
        makeTurn({ duration_ms: 1000 }),
        makeTurn({ duration_ms: 2000, timestamp: '2026-03-22T10:01:00.000Z' }),
      ],
    });

    const result = mod.mergeConversations([conv]);

    expect(result.totalDuration).toBe(3000);
  });
});

// ── PromptConcatenator ──────────────────────────────────────────────

describe('PromptConcatenator', () => {
  describe('constructor defaults', () => {
    it('should default to plain format', () => {
      const pc = new mod.PromptConcatenator();
      const output = pc.build('test');
      // Plain text format starts with === NEW REQUEST ===
      expect(output).toContain('=== NEW REQUEST ===');
    });

    it('should accept format option', () => {
      const pc = new mod.PromptConcatenator({ format: 'json' });
      const output = pc.build('test');
      expect(() => JSON.parse(output)).not.toThrow();
    });

    it('should default maxOutputLength to 8192', () => {
      const pc = new mod.PromptConcatenator();
      // Add a long assistant turn — up to 8192 it should not truncate
      const content = 'x'.repeat(8192);
      pc.addAssistantTurn(content);
      const output = pc.build('test');
      expect(output).not.toContain('[truncated]');
    });
  });

  describe('setMetadata', () => {
    it('should include metadata in plain text output', () => {
      const pc = new mod.PromptConcatenator({ format: 'plain' });
      pc.setMetadata('project', 'orion');
      const output = pc.build('go');
      expect(output).toContain('=== CONTEXT ===');
      expect(output).toContain('project: orion');
    });

    it('should be chainable', () => {
      const pc = new mod.PromptConcatenator();
      const result = pc.setMetadata('k', 'v');
      expect(result).toBe(pc);
    });
  });

  describe('addUserTurn', () => {
    it('should add a user turn', () => {
      const pc = new mod.PromptConcatenator({ format: 'plain' });
      pc.addUserTurn('hello');
      const output = pc.build('next');
      expect(output).toContain('USER:');
      expect(output).toContain('hello');
    });

    it('should be chainable', () => {
      const pc = new mod.PromptConcatenator();
      const result = pc.addUserTurn('hello');
      expect(result).toBe(pc);
    });
  });

  describe('addAssistantTurn', () => {
    it('should add an assistant turn', () => {
      const pc = new mod.PromptConcatenator({ format: 'plain' });
      pc.addUserTurn('q');
      pc.addAssistantTurn('a');
      const output = pc.build('next');
      expect(output).toContain('ASSISTANT:');
      expect(output).toContain('a');
    });

    it('should truncate content exceeding maxOutputLength', () => {
      const pc = new mod.PromptConcatenator({ maxOutputLength: 10 });
      pc.addUserTurn('q');
      pc.addAssistantTurn('a'.repeat(20));
      const output = pc.build('next');
      expect(output).toContain('[truncated]');
    });

    it('should not truncate content within maxOutputLength', () => {
      const pc = new mod.PromptConcatenator({ maxOutputLength: 100 });
      pc.addUserTurn('q');
      pc.addAssistantTurn('short answer');
      const output = pc.build('next');
      expect(output).not.toContain('[truncated]');
    });

    it('should be chainable', () => {
      const pc = new mod.PromptConcatenator();
      const result = pc.addAssistantTurn('answer');
      expect(result).toBe(pc);
    });
  });

  describe('addFromConversationTurn', () => {
    it('should add both user and assistant turns from a conversation turn', () => {
      const pc = new mod.PromptConcatenator({ format: 'plain' });
      const turn = makeTurn({ prompt: 'my question' });
      pc.addFromConversationTurn(turn);
      const output = pc.build('next');
      expect(output).toContain('USER:');
      expect(output).toContain('my question');
      expect(output).toContain('ASSISTANT:');
    });

    it('should use extractCleanOutput for assistant content', () => {
      const pc = new mod.PromptConcatenator({ format: 'plain' });
      const turn = makeTurn({
        prompt: 'q',
        output: {
          stdout: '',
          stderr: '',
          truncated: false,
          stdout_full: 'full output from assistant',
        },
      });
      pc.addFromConversationTurn(turn);
      const output = pc.build('next');
      expect(output).toContain('full output from assistant');
    });

    it('should include source_id when provided', () => {
      const pc = new mod.PromptConcatenator({ format: 'plain' });
      const turn = makeTurn({ prompt: 'q' });
      pc.addFromConversationTurn(turn, 'src-123');
      const output = pc.build('next');
      expect(output).toContain('[src-123]');
    });
  });

  describe('loadConversation', () => {
    it('should load all turns from a conversation', () => {
      const pc = new mod.PromptConcatenator({ format: 'plain' });
      const conv = makeConversation({
        turns: [
          makeTurn({ turn: 1, prompt: 'Turn 1' }),
          makeTurn({ turn: 2, prompt: 'Turn 2', timestamp: '2026-03-22T10:01:00.000Z' }),
        ],
      });
      pc.loadConversation(conv);
      const output = pc.build('next');
      expect(output).toContain('Turn 1');
      expect(output).toContain('Turn 2');
    });

    it('should be chainable', () => {
      const pc = new mod.PromptConcatenator();
      const result = pc.loadConversation(makeConversation());
      expect(result).toBe(pc);
    });
  });

  describe('reset', () => {
    it('should clear turns and metadata', () => {
      const pc = new mod.PromptConcatenator({ format: 'plain' });
      pc.setMetadata('k', 'v');
      pc.addUserTurn('hello');
      pc.addAssistantTurn('world');
      pc.reset();
      const output = pc.build('fresh');
      expect(output).not.toContain('hello');
      expect(output).not.toContain('world');
      expect(output).not.toContain('=== CONTEXT ===');
    });

    it('should be chainable', () => {
      const pc = new mod.PromptConcatenator();
      const result = pc.reset();
      expect(result).toBe(pc);
    });
  });

  // ── Plain Text Format ───────────────────────────────────────────

  describe('build (plain format)', () => {
    it('should have CONTEXT, CONVERSATION HISTORY, and NEW REQUEST sections', () => {
      const pc = new mod.PromptConcatenator({ format: 'plain' });
      pc.setMetadata('project', 'test');
      pc.addUserTurn('question');
      pc.addAssistantTurn('answer');
      const output = pc.build('new request');

      expect(output).toContain('=== CONTEXT ===');
      expect(output).toContain('=== CONVERSATION HISTORY ===');
      expect(output).toContain('=== NEW REQUEST ===');
      expect(output).toContain('new request');
    });

    it('should include turn markers with turn numbers', () => {
      const pc = new mod.PromptConcatenator({ format: 'plain' });
      pc.addUserTurn('q1');
      pc.addAssistantTurn('a1');
      pc.addUserTurn('q2');
      pc.addAssistantTurn('a2');
      const output = pc.build('next');

      expect(output).toContain('--- Turn 1');
      expect(output).toContain('--- Turn 2');
    });

    it('should omit CONTEXT section when no metadata', () => {
      const pc = new mod.PromptConcatenator({ format: 'plain' });
      pc.addUserTurn('q');
      pc.addAssistantTurn('a');
      const output = pc.build('next');

      expect(output).not.toContain('=== CONTEXT ===');
    });

    it('should omit CONVERSATION HISTORY when no turns', () => {
      const pc = new mod.PromptConcatenator({ format: 'plain' });
      const output = pc.build('just a question');

      expect(output).not.toContain('=== CONVERSATION HISTORY ===');
      expect(output).toContain('=== NEW REQUEST ===');
      expect(output).toContain('just a question');
    });
  });

  // ── YAML Format ─────────────────────────────────────────────────

  describe('build (yaml format)', () => {
    it('should produce valid YAML structure', () => {
      const pc = new mod.PromptConcatenator({ format: 'yaml' });
      pc.setMetadata('project', 'test');
      pc.addUserTurn('question');
      pc.addAssistantTurn('answer');
      const output = pc.build('new request');

      expect(output).toContain('context:');
      expect(output).toContain('conversation:');
      expect(output).toContain('new_request: |');
    });

    it('should use YAML block scalar (|) for multiline content', () => {
      const pc = new mod.PromptConcatenator({ format: 'yaml' });
      pc.addUserTurn('line1\nline2');
      pc.addAssistantTurn('resp');
      const output = pc.build('req');

      expect(output).toContain('    user: |');
      expect(output).toContain('      line1');
      expect(output).toContain('      line2');
    });

    it('should include turn metadata', () => {
      const pc = new mod.PromptConcatenator({ format: 'yaml' });
      pc.addUserTurn('q', { timestamp: '2026-03-22T10:00:00Z' });
      pc.addAssistantTurn('a', { status: 'success', duration_ms: 1500 });
      const output = pc.build('req');

      expect(output).toContain('timestamp: 2026-03-22T10:00:00Z');
      expect(output).toContain('status: success');
      expect(output).toContain('duration_ms: 1500');
    });

    it('should quote YAML-special characters in metadata values', () => {
      const pc = new mod.PromptConcatenator({ format: 'yaml' });
      pc.setMetadata('note', 'value: with colon');
      const output = pc.build('req');

      expect(output).toContain('"value: with colon"');
    });
  });

  // ── JSON Format ─────────────────────────────────────────────────

  describe('build (json format)', () => {
    it('should produce valid JSON', () => {
      const pc = new mod.PromptConcatenator({ format: 'json' });
      pc.setMetadata('project', 'test');
      pc.addUserTurn('question');
      pc.addAssistantTurn('answer');
      const output = pc.build('new request');

      const parsed = JSON.parse(output);
      expect(parsed.new_request).toBe('new request');
    });

    it('should include context when metadata is set', () => {
      const pc = new mod.PromptConcatenator({ format: 'json' });
      pc.setMetadata('project', 'orion');
      const output = pc.build('req');
      const parsed = JSON.parse(output);

      expect(parsed.context).toBeDefined();
      expect(parsed.context.project).toBe('orion');
    });

    it('should include conversation array with turn data', () => {
      const pc = new mod.PromptConcatenator({ format: 'json' });
      pc.addUserTurn('q1', { source_id: 'src-A' });
      pc.addAssistantTurn('a1', { status: 'success', duration_ms: 1000 });
      const output = pc.build('req');
      const parsed = JSON.parse(output);

      expect(parsed.conversation).toHaveLength(1);
      expect(parsed.conversation[0].user).toBe('q1');
      expect(parsed.conversation[0].assistant).toBe('a1');
      expect(parsed.conversation[0].source).toBe('src-A');
      expect(parsed.conversation[0].status).toBe('success');
      expect(parsed.conversation[0].duration_ms).toBe(1000);
    });

    it('should omit context when no metadata', () => {
      const pc = new mod.PromptConcatenator({ format: 'json' });
      const output = pc.build('req');
      const parsed = JSON.parse(output);

      expect(parsed.context).toBeUndefined();
    });

    it('should omit conversation when no turns', () => {
      const pc = new mod.PromptConcatenator({ format: 'json' });
      const output = pc.build('req');
      const parsed = JSON.parse(output);

      expect(parsed.conversation).toBeUndefined();
      expect(parsed.new_request).toBe('req');
    });
  });
});

// ── createPromptConcatenator ────────────────────────────────────────

describe('createPromptConcatenator', () => {
  it('should return a PromptConcatenator instance', () => {
    const pc = mod.createPromptConcatenator();
    expect(pc).toBeInstanceOf(mod.PromptConcatenator);
  });

  it('should pass options through', () => {
    const pc = mod.createPromptConcatenator({ format: 'json' });
    const output = pc.build('test');
    expect(() => JSON.parse(output)).not.toThrow();
  });
});

// ── buildPrompt ─────────────────────────────────────────────────────

describe('buildPrompt', () => {
  it('should build a prompt from a conversation and new prompt', () => {
    const conv = makeConversation({
      turns: [makeTurn({ prompt: 'original question' })],
    });

    const result = mod.buildPrompt(conv, 'follow up');

    expect(result).toContain('original question');
    expect(result).toContain('follow up');
    expect(result).toContain('=== NEW REQUEST ===');
  });

  it('should support yaml format', () => {
    const conv = makeConversation({ turns: [makeTurn()] });
    const result = mod.buildPrompt(conv, 'next', 'yaml');

    expect(result).toContain('new_request: |');
  });

  it('should support json format', () => {
    const conv = makeConversation({ turns: [makeTurn()] });
    const result = mod.buildPrompt(conv, 'next', 'json');

    const parsed = JSON.parse(result);
    expect(parsed.new_request).toBe('next');
  });
});

// ── buildMultiTurnPrompt ────────────────────────────────────────────

describe('buildMultiTurnPrompt', () => {
  it('should delegate to buildPrompt', () => {
    const conv = makeConversation({
      turns: [makeTurn({ prompt: 'my prompt' })],
    });

    const result = mod.buildMultiTurnPrompt(conv, 'next question');

    expect(result).toContain('my prompt');
    expect(result).toContain('next question');
  });

  it('should default to plain format', () => {
    const conv = makeConversation({ turns: [makeTurn()] });
    const result = mod.buildMultiTurnPrompt(conv, 'next');

    expect(result).toContain('=== NEW REQUEST ===');
  });
});

// ── buildMergedPrompt ───────────────────────────────────────────────

describe('buildMergedPrompt', () => {
  it('should build a prompt from merged conversations', () => {
    const conv1 = makeConversation({
      id: 'conv-A',
      turns: [makeTurn({ prompt: 'Q from A' })],
    });
    const conv2 = makeConversation({
      id: 'conv-B',
      turns: [makeTurn({ prompt: 'Q from B', timestamp: '2026-03-22T10:01:00.000Z' })],
    });

    const mergeResult = mod.mergeConversations([conv1, conv2]);
    const output = mod.buildMergedPrompt(mergeResult, 'unified next step');

    expect(output).toContain('Q from A');
    expect(output).toContain('Q from B');
    expect(output).toContain('unified next step');
  });

  it('should include merged_sources metadata', () => {
    const conv1 = makeConversation({ id: 'A' });
    const conv2 = makeConversation({
      id: 'B',
      turns: [makeTurn({ timestamp: '2026-03-22T10:01:00.000Z' })],
    });

    const mergeResult = mod.mergeConversations([conv1, conv2]);
    const output = mod.buildMergedPrompt(mergeResult, 'next');

    expect(output).toContain('merged_sources');
    expect(output).toContain('A');
    expect(output).toContain('B');
  });

  it('should support different formats', () => {
    const conv = makeConversation({ id: 'X' });
    const mergeResult = mod.mergeConversations([conv]);

    const jsonOutput = mod.buildMergedPrompt(mergeResult, 'next', 'json');
    const parsed = JSON.parse(jsonOutput);
    expect(parsed.new_request).toBe('next');
  });
});
