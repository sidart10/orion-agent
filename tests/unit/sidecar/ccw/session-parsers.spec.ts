/**
 * CCW CLI Session Parsers Tests
 *
 * Tests for parsing Gemini (JSON), Claude (JSONL), Codex (JSONL),
 * and Qwen (JSONL) session files into normalized SessionMessage arrays.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { join } from 'path';
import { mkdirSync, writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';

let parsersModule: any;

const TEST_ROOT = join(tmpdir(), 'ccw-parsers-test-' + process.pid);

// ── Fixture data ────────────────────────────────────────────────────────────

const GEMINI_SESSION = {
  id: 'session-abc123',
  startTime: '2026-03-21T10:00:00.000Z',
  messages: [
    {
      role: 'user',
      parts: [{ text: 'Analyze the auth module' }],
    },
    {
      role: 'model',
      parts: [
        { text: "I'll analyze the authentication module." },
        {
          functionCall: {
            name: 'read_file',
            args: { path: 'src/auth.ts' },
          },
        },
      ],
    },
    {
      role: 'tool',
      parts: [
        {
          functionResponse: {
            name: 'read_file',
            response: { content: 'export class Auth {}' },
          },
        },
      ],
    },
    {
      role: 'model',
      parts: [{ text: 'The auth module exports a simple Auth class.' }],
    },
  ],
};

const CLAUDE_JSONL_LINES = [
  '{"type":"system","subtype":"init","session_id":"sess-xyz789","model":"claude-sonnet-4-5-20250514","timestamp":"2026-03-21T10:05:00.000Z"}',
  '{"type":"user","message":{"role":"user","content":[{"type":"text","text":"Fix the login bug"}]},"userType":"external"}',
  '{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"I\'ll investigate the login issue."},{"type":"tool_use","id":"tu_1","name":"Read","input":{"file_path":"/src/login.ts"}}]}}',
  '{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"tu_1","content":"export function login() {}"}]},"userType":"tool_result"}',
  '{"type":"assistant","message":{"role":"assistant","content":[{"type":"thinking","thinking":"Let me trace the issue..."},{"type":"text","text":"Found the bug - missing null check."}]}}',
  '{"type":"progress","hookId":"hook1","hookName":"PreToolUse","isSidechain":false}',
  '{"type":"queue-operation","operation":"enqueue","queueId":"q1"}',
  '{"type":"result","subtype":"success","cost_usd":0.03,"duration_ms":8000}',
];

// Codex session data — real format verified from ~/.codex/sessions/
// All events use top-level `type` field; response_item.payload.type has subtypes
const CODEX_JSONL_LINES = [
  '{"type":"session_meta","timestamp":"2026-03-22T02:08:08.352Z","payload":{"id":"019d134c-b866-7202-a374-a0bbafadf62d","cwd":"/Users/example","originator":"user"}}',
  '{"type":"event_msg","timestamp":"2026-03-22T02:08:08.000Z","payload":{"type":"task_started"}}',
  '{"type":"turn_context","timestamp":"2026-03-22T02:08:08.000Z","payload":{"cwd":"/Users/example","timezone":"America/Los_Angeles"}}',
  '{"type":"response_item","timestamp":"2026-03-22T02:08:08.352Z","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"analyze auth module"}]}}',
  '{"type":"response_item","timestamp":"2026-03-22T02:08:09.000Z","payload":{"type":"message","role":"developer","content":[{"type":"input_text","text":"Environment context: sandbox enabled, git config loaded"}]}}',
  '{"type":"response_item","timestamp":"2026-03-22T02:08:10.000Z","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"I\'ll analyze the auth module."}]}}',
  '{"type":"response_item","timestamp":"2026-03-22T02:08:11.000Z","payload":{"type":"function_call","name":"exec_command","arguments":"{\\"command\\":\\"cat src/auth.ts\\"}","call_id":"call_abc123"}}',
  '{"type":"response_item","timestamp":"2026-03-22T02:08:12.000Z","payload":{"type":"function_call_output","call_id":"call_abc123","output":"export class Auth {}"}}',
];

// Qwen session data — real format verified from ~/.qwen/projects/
const QWEN_JSONL_LINES = [
  '{"type":"user","sessionId":"46a319dd-0a96-4535-aca4-19b0d40dbf1f","timestamp":"2026-03-22T03:41:10.309Z","message":{"role":"user","parts":[{"text":"analyze the code"}]}}',
  '{"type":"assistant","sessionId":"46a319dd-0a96-4535-aca4-19b0d40dbf1f","timestamp":"2026-03-22T03:41:15.000Z","model":"coder-model","message":{"role":"model","parts":[{"text":"thinking about it...","thought":true},{"text":"I\'ll analyze the code for you."}]}}',
  '{"type":"system","subtype":"ui_telemetry","sessionId":"46a319dd-0a96-4535-aca4-19b0d40dbf1f","timestamp":"2026-03-22T03:41:16.000Z"}',
  '{"type":"assistant","sessionId":"46a319dd-0a96-4535-aca4-19b0d40dbf1f","timestamp":"2026-03-22T03:41:20.000Z","model":"coder-model","message":{"role":"model","parts":[{"functionCall":{"name":"read_file","args":{"path":"src/main.ts"}}}]}}',
  '{"type":"assistant","sessionId":"46a319dd-0a96-4535-aca4-19b0d40dbf1f","timestamp":"2026-03-22T03:41:22.000Z","model":"coder-model","message":{"role":"model","parts":[{"functionResponse":{"name":"read_file","response":{"content":"export function main() {}"}}}]}}',
];

// ── Setup / Teardown ────────────────────────────────────────────────────────

beforeEach(async () => {
  rmSync(TEST_ROOT, { recursive: true, force: true });
  mkdirSync(TEST_ROOT, { recursive: true });
  vi.resetModules();
  parsersModule = await import(
    '../../../../src-tauri/sidecar/ccw/cli/session-parsers.mjs'
  );
});

afterEach(() => {
  rmSync(TEST_ROOT, { recursive: true, force: true });
});

// ── Helpers ─────────────────────────────────────────────────────────────────

function writeGeminiSession(
  filename: string,
  data: Record<string, any>,
): string {
  const filePath = join(TEST_ROOT, filename);
  writeFileSync(filePath, JSON.stringify(data));
  return filePath;
}

function writeClaudeSession(filename: string, lines: string[]): string {
  const filePath = join(TEST_ROOT, filename);
  writeFileSync(filePath, lines.join('\n'));
  return filePath;
}

function writeCodexSession(filename: string, lines: string[]): string {
  const filePath = join(TEST_ROOT, filename);
  writeFileSync(filePath, lines.join('\n'));
  return filePath;
}

function writeQwenSession(filename: string, lines: string[]): string {
  const filePath = join(TEST_ROOT, filename);
  writeFileSync(filePath, lines.join('\n'));
  return filePath;
}

// ── parseGeminiSession ──────────────────────────────────────────────────────

describe('parseGeminiSession', () => {
  it('parses user messages correctly', () => {
    const fp = writeGeminiSession('s1.json', GEMINI_SESSION);
    const msgs = parsersModule.parseGeminiSession(fp);
    // Filter for human user messages (not tool responses which also have role='user')
    const humanMsgs = msgs.filter(
      (m: any) => m.role === 'user' && !m.toolName,
    );
    expect(humanMsgs).toHaveLength(1);
    expect(humanMsgs[0].content).toBe('Analyze the auth module');
  });

  it('maps model role to assistant', () => {
    const fp = writeGeminiSession('s2.json', GEMINI_SESSION);
    const msgs = parsersModule.parseGeminiSession(fp);
    const assistantMsgs = msgs.filter((m: any) => m.role === 'assistant');
    // model produced: text, functionCall, text = 3 assistant messages
    expect(assistantMsgs.length).toBeGreaterThanOrEqual(3);
    expect(assistantMsgs[0].content).toBe(
      "I'll analyze the authentication module.",
    );
  });

  it('maps tool role to user (matches Claude API convention)', () => {
    const fp = writeGeminiSession('s3.json', GEMINI_SESSION);
    const msgs = parsersModule.parseGeminiSession(fp);
    // Tool responses map to 'user' role — there are 2 user messages:
    // the original user message + the tool response
    const userMsgs = msgs.filter((m: any) => m.role === 'user');
    expect(userMsgs.length).toBeGreaterThanOrEqual(2);
    const toolResponseMsgs = userMsgs.filter((m: any) => m.toolName === 'read_file' && m.toolResult);
    expect(toolResponseMsgs).toHaveLength(1);
  });

  it('extracts function calls with toolName and toolInput', () => {
    const fp = writeGeminiSession('s4.json', GEMINI_SESSION);
    const msgs = parsersModule.parseGeminiSession(fp);
    const toolCallMsgs = msgs.filter((m: any) => m.toolInput != null);
    expect(toolCallMsgs).toHaveLength(1);
    expect(toolCallMsgs[0].toolName).toBe('read_file');
    expect(toolCallMsgs[0].toolInput).toContain('src/auth.ts');
    expect(toolCallMsgs[0].content).toBe('Tool call: read_file');
  });

  it('extracts function responses with toolName and toolResult', () => {
    const fp = writeGeminiSession('s5.json', GEMINI_SESSION);
    const msgs = parsersModule.parseGeminiSession(fp);
    const toolResultMsgs = msgs.filter((m: any) => m.toolResult != null);
    expect(toolResultMsgs).toHaveLength(1);
    expect(toolResultMsgs[0].toolName).toBe('read_file');
    expect(toolResultMsgs[0].toolResult).toContain('export class Auth {}');
    expect(toolResultMsgs[0].content).toBe('Tool result: read_file');
  });

  it('returns empty array for session with no messages', () => {
    const fp = writeGeminiSession('empty.json', { id: 'empty' });
    const msgs = parsersModule.parseGeminiSession(fp);
    expect(msgs).toEqual([]);
  });

  it('returns empty array for session with null messages', () => {
    const fp = writeGeminiSession('null-msgs.json', {
      id: 'x',
      messages: null,
    });
    const msgs = parsersModule.parseGeminiSession(fp);
    expect(msgs).toEqual([]);
  });

  it('throws on invalid JSON', () => {
    const fp = join(TEST_ROOT, 'invalid.json');
    writeFileSync(fp, 'not valid json {{{');
    expect(() => parsersModule.parseGeminiSession(fp)).toThrow();
  });

  it('includes timestamp when startTime is present', () => {
    const fp = writeGeminiSession('ts.json', GEMINI_SESSION);
    const msgs = parsersModule.parseGeminiSession(fp);
    const expected = new Date('2026-03-21T10:00:00.000Z').getTime();
    for (const msg of msgs) {
      expect(msg.timestamp).toBe(expected);
    }
  });

  it('omits timestamp when startTime is absent', () => {
    const session = { ...GEMINI_SESSION, startTime: undefined };
    const fp = writeGeminiSession('no-ts.json', session);
    const msgs = parsersModule.parseGeminiSession(fp);
    for (const msg of msgs) {
      expect(msg.timestamp).toBeUndefined();
    }
  });

  it('skips messages with no parts array', () => {
    const session = {
      messages: [{ role: 'user' }, { role: 'model', parts: [{ text: 'hi' }] }],
    };
    const fp = writeGeminiSession('no-parts.json', session);
    const msgs = parsersModule.parseGeminiSession(fp);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].content).toBe('hi');
  });
});

// ── parseClaudeSession ──────────────────────────────────────────────────────

describe('parseClaudeSession', () => {
  it('extracts external user messages only', () => {
    const fp = writeClaudeSession('c1.jsonl', CLAUDE_JSONL_LINES);
    const msgs = parsersModule.parseClaudeSession(fp);
    const userMsgs = msgs.filter((m: any) => m.role === 'user');
    expect(userMsgs).toHaveLength(1);
    expect(userMsgs[0].content).toBe('Fix the login bug');
  });

  it('extracts assistant text content', () => {
    const fp = writeClaudeSession('c2.jsonl', CLAUDE_JSONL_LINES);
    const msgs = parsersModule.parseClaudeSession(fp);
    const assistantText = msgs.filter(
      (m: any) => m.role === 'assistant' && !m.toolName,
    );
    expect(assistantText.length).toBeGreaterThanOrEqual(2);
    expect(assistantText[0].content).toBe(
      "I'll investigate the login issue.",
    );
    expect(assistantText[1].content).toBe(
      'Found the bug - missing null check.',
    );
  });

  it('extracts tool_use blocks with toolName and toolInput', () => {
    const fp = writeClaudeSession('c3.jsonl', CLAUDE_JSONL_LINES);
    const msgs = parsersModule.parseClaudeSession(fp);
    const toolUseMsgs = msgs.filter(
      (m: any) => m.toolName != null && m.toolInput != null,
    );
    expect(toolUseMsgs).toHaveLength(1);
    expect(toolUseMsgs[0].toolName).toBe('Read');
    expect(toolUseMsgs[0].toolInput).toContain('/src/login.ts');
    expect(toolUseMsgs[0].content).toBe('Tool call: Read');
  });

  it('skips thinking blocks', () => {
    const fp = writeClaudeSession('c4.jsonl', CLAUDE_JSONL_LINES);
    const msgs = parsersModule.parseClaudeSession(fp);
    const thinkingMsgs = msgs.filter((m: any) =>
      m.content?.includes('trace the issue'),
    );
    expect(thinkingMsgs).toHaveLength(0);
  });

  it('skips tool_result user messages (userType !== external)', () => {
    const fp = writeClaudeSession('c5.jsonl', CLAUDE_JSONL_LINES);
    const msgs = parsersModule.parseClaudeSession(fp);
    const toolResultUserMsgs = msgs.filter((m: any) =>
      m.content?.includes('export function login'),
    );
    expect(toolResultUserMsgs).toHaveLength(0);
  });

  it('skips progress events', () => {
    const fp = writeClaudeSession('c6.jsonl', CLAUDE_JSONL_LINES);
    const msgs = parsersModule.parseClaudeSession(fp);
    const progressMsgs = msgs.filter((m: any) =>
      m.content?.includes('PreToolUse'),
    );
    expect(progressMsgs).toHaveLength(0);
  });

  it('skips queue-operation events', () => {
    const fp = writeClaudeSession('c7.jsonl', CLAUDE_JSONL_LINES);
    const msgs = parsersModule.parseClaudeSession(fp);
    const queueMsgs = msgs.filter((m: any) =>
      m.content?.includes('enqueue'),
    );
    expect(queueMsgs).toHaveLength(0);
  });

  it('extracts result as system message', () => {
    const fp = writeClaudeSession('c8.jsonl', CLAUDE_JSONL_LINES);
    const msgs = parsersModule.parseClaudeSession(fp);
    const resultMsgs = msgs.filter(
      (m: any) => m.role === 'system' && m.content?.includes('Session result'),
    );
    expect(resultMsgs).toHaveLength(1);
    expect(resultMsgs[0].content).toContain('success');
    expect(resultMsgs[0].content).toContain('$0.03');
    expect(resultMsgs[0].content).toContain('8000ms');
  });

  it('skips unparseable lines gracefully', () => {
    const lines = [
      '{"type":"user","message":{"role":"user","content":[{"type":"text","text":"hello"}]},"userType":"external"}',
      'NOT VALID JSON {{{',
      '{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"hi back"}]}}',
    ];
    const fp = writeClaudeSession('bad-line.jsonl', lines);
    const msgs = parsersModule.parseClaudeSession(fp);
    expect(msgs).toHaveLength(2);
    expect(msgs[0].content).toBe('hello');
    expect(msgs[1].content).toBe('hi back');
  });

  it('returns empty array for empty file', () => {
    const fp = join(TEST_ROOT, 'empty.jsonl');
    writeFileSync(fp, '');
    const msgs = parsersModule.parseClaudeSession(fp);
    expect(msgs).toEqual([]);
  });

  it('returns empty array for file with only blank lines', () => {
    const fp = join(TEST_ROOT, 'blanks.jsonl');
    writeFileSync(fp, '\n\n\n');
    const msgs = parsersModule.parseClaudeSession(fp);
    expect(msgs).toEqual([]);
  });
});

// ── parseCodexSession ──────────────────────────────────────────────────────

describe('parseCodexSession', () => {
  it('parses user messages from response_item with role=user', () => {
    const fp = writeCodexSession('codex1.jsonl', CODEX_JSONL_LINES);
    const msgs = parsersModule.parseCodexSession(fp);
    const userMsgs = msgs.filter(
      (m: any) => m.role === 'user' && !m.toolName && !m.toolResult,
    );
    expect(userMsgs).toHaveLength(1);
    expect(userMsgs[0].content).toBe('analyze auth module');
  });

  it('parses assistant messages from response_item with role=assistant', () => {
    const fp = writeCodexSession('codex2.jsonl', CODEX_JSONL_LINES);
    const msgs = parsersModule.parseCodexSession(fp);
    const assistantMsgs = msgs.filter(
      (m: any) => m.role === 'assistant' && !m.toolName,
    );
    expect(assistantMsgs).toHaveLength(1);
    expect(assistantMsgs[0].content).toBe("I'll analyze the auth module.");
  });

  it('extracts function_call as tool use with toolName and toolInput', () => {
    const fp = writeCodexSession('codex3.jsonl', CODEX_JSONL_LINES);
    const msgs = parsersModule.parseCodexSession(fp);
    const toolUseMsgs = msgs.filter(
      (m: any) => m.toolName != null && m.toolInput != null,
    );
    expect(toolUseMsgs).toHaveLength(1);
    expect(toolUseMsgs[0].toolName).toBe('exec_command');
    expect(toolUseMsgs[0].toolInput).toContain('cat src/auth.ts');
    expect(toolUseMsgs[0].content).toBe('Tool call: exec_command');
    expect(toolUseMsgs[0].role).toBe('assistant');
  });

  it('extracts function_call_output as tool result', () => {
    const fp = writeCodexSession('codex4.jsonl', CODEX_JSONL_LINES);
    const msgs = parsersModule.parseCodexSession(fp);
    const toolResultMsgs = msgs.filter(
      (m: any) => m.toolResult != null,
    );
    expect(toolResultMsgs).toHaveLength(1);
    expect(toolResultMsgs[0].toolResult).toBe('export class Auth {}');
    expect(toolResultMsgs[0].content).toBe('Tool result: exec_command');
    expect(toolResultMsgs[0].role).toBe('user');
  });

  it('skips developer role messages', () => {
    const fp = writeCodexSession('codex5.jsonl', CODEX_JSONL_LINES);
    const msgs = parsersModule.parseCodexSession(fp);
    const devMsgs = msgs.filter((m: any) =>
      m.content?.includes('sandbox enabled'),
    );
    expect(devMsgs).toHaveLength(0);
  });

  it('skips event_msg events', () => {
    const fp = writeCodexSession('codex6.jsonl', CODEX_JSONL_LINES);
    const msgs = parsersModule.parseCodexSession(fp);
    const eventMsgs = msgs.filter((m: any) =>
      m.content?.includes('task_started'),
    );
    expect(eventMsgs).toHaveLength(0);
  });

  it('skips turn_context events', () => {
    const fp = writeCodexSession('codex7.jsonl', CODEX_JSONL_LINES);
    const msgs = parsersModule.parseCodexSession(fp);
    const ctxMsgs = msgs.filter((m: any) =>
      m.content?.includes('timezone'),
    );
    expect(ctxMsgs).toHaveLength(0);
  });

  it('returns empty array for empty file', () => {
    const fp = join(TEST_ROOT, 'codex-empty.jsonl');
    writeFileSync(fp, '');
    const msgs = parsersModule.parseCodexSession(fp);
    expect(msgs).toEqual([]);
  });

  it('skips unparseable lines gracefully', () => {
    const lines = [
      '{"type":"response_item","timestamp":"2026-03-22T02:08:08.352Z","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"hello"}]}}',
      'NOT VALID JSON {{{',
      '{"type":"response_item","timestamp":"2026-03-22T02:08:10.000Z","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"hi back"}]}}',
    ];
    const fp = writeCodexSession('codex-bad.jsonl', lines);
    const msgs = parsersModule.parseCodexSession(fp);
    expect(msgs).toHaveLength(2);
    expect(msgs[0].content).toBe('hello');
    expect(msgs[1].content).toBe('hi back');
  });

  it('includes timestamps on messages', () => {
    const fp = writeCodexSession('codex-ts.jsonl', CODEX_JSONL_LINES);
    const msgs = parsersModule.parseCodexSession(fp);
    const userMsg = msgs.find(
      (m: any) => m.role === 'user' && m.content === 'analyze auth module',
    );
    expect(userMsg).toBeDefined();
    expect(userMsg.timestamp).toBe(
      new Date('2026-03-22T02:08:08.352Z').getTime(),
    );
  });

  it('skips reasoning events', () => {
    const lines = [
      '{"type":"reasoning","timestamp":"2026-03-22T02:08:08.000Z","payload":{"encrypted_content":"abc123"}}',
      '{"type":"response_item","timestamp":"2026-03-22T02:08:10.000Z","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"hello"}]}}',
    ];
    const fp = writeCodexSession('codex-reasoning.jsonl', lines);
    const msgs = parsersModule.parseCodexSession(fp);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].content).toBe('hello');
  });

  it('skips compacted events', () => {
    const lines = [
      '{"type":"compacted","timestamp":"2026-03-22T02:08:08.000Z","payload":{"summary":"context compacted"}}',
      '{"type":"response_item","timestamp":"2026-03-22T02:08:10.000Z","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"hello"}]}}',
    ];
    const fp = writeCodexSession('codex-compacted.jsonl', lines);
    const msgs = parsersModule.parseCodexSession(fp);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].content).toBe('hello');
  });

  it('handles input_image content blocks with placeholder', () => {
    const lines = [
      '{"type":"response_item","timestamp":"2026-03-22T02:08:08.352Z","payload":{"type":"message","role":"user","content":[{"type":"input_image","image_url":"data:image/png;base64,abc"},{"type":"input_text","text":"what is this?"}]}}',
    ];
    const fp = writeCodexSession('codex-image.jsonl', lines);
    const msgs = parsersModule.parseCodexSession(fp);
    // Should have 2 messages: image placeholder + text
    expect(msgs).toHaveLength(2);
    expect(msgs[0].content).toBe('[Image attached]');
    expect(msgs[1].content).toBe('what is this?');
  });
});

// ── parseQwenSession ───────────────────────────────────────────────────────

describe('parseQwenSession', () => {
  it('parses user messages from parts[]', () => {
    const fp = writeQwenSession('qwen1.jsonl', QWEN_JSONL_LINES);
    const msgs = parsersModule.parseQwenSession(fp);
    const userMsgs = msgs.filter(
      (m: any) => m.role === 'user' && !m.toolName,
    );
    expect(userMsgs).toHaveLength(1);
    expect(userMsgs[0].content).toBe('analyze the code');
  });

  it('parses assistant messages from parts[] (non-thought)', () => {
    const fp = writeQwenSession('qwen2.jsonl', QWEN_JSONL_LINES);
    const msgs = parsersModule.parseQwenSession(fp);
    const assistantText = msgs.filter(
      (m: any) => m.role === 'assistant' && !m.toolName && !m.toolResult,
    );
    expect(assistantText).toHaveLength(1);
    expect(assistantText[0].content).toBe("I'll analyze the code for you.");
  });

  it('skips thinking blocks (thought: true)', () => {
    const fp = writeQwenSession('qwen3.jsonl', QWEN_JSONL_LINES);
    const msgs = parsersModule.parseQwenSession(fp);
    const thinkingMsgs = msgs.filter((m: any) =>
      m.content?.includes('thinking about it'),
    );
    expect(thinkingMsgs).toHaveLength(0);
  });

  it('skips system/ui_telemetry events', () => {
    const fp = writeQwenSession('qwen4.jsonl', QWEN_JSONL_LINES);
    const msgs = parsersModule.parseQwenSession(fp);
    const telemetryMsgs = msgs.filter((m: any) =>
      m.content?.includes('telemetry'),
    );
    expect(telemetryMsgs).toHaveLength(0);
  });

  it('maps model role to assistant', () => {
    const fp = writeQwenSession('qwen5.jsonl', QWEN_JSONL_LINES);
    const msgs = parsersModule.parseQwenSession(fp);
    // No messages should have role 'model' — they should all be remapped
    const modelMsgs = msgs.filter((m: any) => m.role === 'model');
    expect(modelMsgs).toHaveLength(0);
    // Assistant messages should exist
    const assistantMsgs = msgs.filter((m: any) => m.role === 'assistant');
    expect(assistantMsgs.length).toBeGreaterThan(0);
  });

  it('returns empty array for empty file', () => {
    const fp = join(TEST_ROOT, 'qwen-empty.jsonl');
    writeFileSync(fp, '');
    const msgs = parsersModule.parseQwenSession(fp);
    expect(msgs).toEqual([]);
  });

  it('includes timestamps on messages', () => {
    const fp = writeQwenSession('qwen-ts.jsonl', QWEN_JSONL_LINES);
    const msgs = parsersModule.parseQwenSession(fp);
    const userMsg = msgs.find(
      (m: any) => m.role === 'user' && m.content === 'analyze the code',
    );
    expect(userMsg).toBeDefined();
    expect(userMsg.timestamp).toBe(
      new Date('2026-03-22T03:41:10.309Z').getTime(),
    );
  });

  it('extracts functionCall parts as tool use', () => {
    const fp = writeQwenSession('qwen-fc.jsonl', QWEN_JSONL_LINES);
    const msgs = parsersModule.parseQwenSession(fp);
    const toolUseMsgs = msgs.filter(
      (m: any) => m.toolName != null && m.toolInput != null,
    );
    expect(toolUseMsgs).toHaveLength(1);
    expect(toolUseMsgs[0].toolName).toBe('read_file');
    expect(toolUseMsgs[0].toolInput).toContain('src/main.ts');
    expect(toolUseMsgs[0].content).toBe('Tool call: read_file');
    expect(toolUseMsgs[0].role).toBe('assistant');
  });

  it('extracts functionResponse parts as tool result', () => {
    const fp = writeQwenSession('qwen-fr.jsonl', QWEN_JSONL_LINES);
    const msgs = parsersModule.parseQwenSession(fp);
    const toolResultMsgs = msgs.filter(
      (m: any) => m.toolResult != null,
    );
    expect(toolResultMsgs).toHaveLength(1);
    expect(toolResultMsgs[0].toolName).toBe('read_file');
    expect(toolResultMsgs[0].toolResult).toContain('export function main');
    expect(toolResultMsgs[0].content).toBe('Tool result: read_file');
    expect(toolResultMsgs[0].role).toBe('assistant');
  });

  it('skips unparseable lines gracefully', () => {
    const lines = [
      '{"type":"user","sessionId":"abc","timestamp":"2026-03-22T03:41:10.309Z","message":{"role":"user","parts":[{"text":"hello"}]}}',
      'NOT VALID JSON',
      '{"type":"assistant","sessionId":"abc","timestamp":"2026-03-22T03:41:15.000Z","model":"m","message":{"role":"model","parts":[{"text":"hi back"}]}}',
    ];
    const fp = writeQwenSession('qwen-bad.jsonl', lines);
    const msgs = parsersModule.parseQwenSession(fp);
    expect(msgs).toHaveLength(2);
    expect(msgs[0].content).toBe('hello');
    expect(msgs[1].content).toBe('hi back');
  });
});

// ── parseSession (dispatcher) ───────────────────────────────────────────────

describe('parseSession', () => {
  it('dispatches to parseGeminiSession for tool=gemini', () => {
    const fp = writeGeminiSession('dispatch-gemini.json', GEMINI_SESSION);
    const msgs = parsersModule.parseSession(fp, 'gemini');
    expect(msgs.length).toBeGreaterThan(0);
    expect(msgs[0].role).toBe('user');
    expect(msgs[0].content).toBe('Analyze the auth module');
  });

  it('dispatches to parseClaudeSession for tool=claude', () => {
    const fp = writeClaudeSession('dispatch-claude.jsonl', CLAUDE_JSONL_LINES);
    const msgs = parsersModule.parseSession(fp, 'claude');
    expect(msgs.length).toBeGreaterThan(0);
    const userMsgs = msgs.filter((m: any) => m.role === 'user');
    expect(userMsgs[0].content).toBe('Fix the login bug');
  });

  it('dispatches to parseCodexSession for tool=codex', () => {
    const fp = writeCodexSession('dispatch-codex.jsonl', CODEX_JSONL_LINES);
    const msgs = parsersModule.parseSession(fp, 'codex');
    expect(msgs.length).toBeGreaterThan(0);
    const userMsgs = msgs.filter(
      (m: any) => m.role === 'user' && !m.toolName,
    );
    expect(userMsgs[0].content).toBe('analyze auth module');
  });

  it('dispatches to parseQwenSession for tool=qwen', () => {
    const fp = writeQwenSession('dispatch-qwen.jsonl', QWEN_JSONL_LINES);
    const msgs = parsersModule.parseSession(fp, 'qwen');
    expect(msgs.length).toBeGreaterThan(0);
    const userMsgs = msgs.filter(
      (m: any) => m.role === 'user' && !m.toolName,
    );
    expect(userMsgs[0].content).toBe('analyze the code');
  });

  it('throws for unsupported tool=opencode', () => {
    const fp = writeGeminiSession('oc.json', { messages: [] });
    expect(() => parsersModule.parseSession(fp, 'opencode')).toThrow(
      /Unsupported tool/,
    );
  });
});

// ── getSessionStartTime ─────────────────────────────────────────────────────

describe('getSessionStartTime', () => {
  it('returns unix ms for Gemini session with startTime', () => {
    const fp = writeGeminiSession('ts-gemini.json', GEMINI_SESSION);
    const ts = parsersModule.getSessionStartTime(fp, 'gemini');
    const expected = new Date('2026-03-21T10:00:00.000Z').getTime();
    expect(ts).toBe(expected);
  });

  it('returns unix ms for Claude session with system init timestamp', () => {
    const fp = writeClaudeSession('ts-claude.jsonl', CLAUDE_JSONL_LINES);
    const ts = parsersModule.getSessionStartTime(fp, 'claude');
    const expected = new Date('2026-03-21T10:05:00.000Z').getTime();
    expect(ts).toBe(expected);
  });

  it('returns null for Gemini session without startTime', () => {
    const session = { id: 'no-start', messages: [] };
    const fp = writeGeminiSession('no-start.json', session);
    const ts = parsersModule.getSessionStartTime(fp, 'gemini');
    expect(ts).toBeNull();
  });

  it('returns null for non-existent file (should not throw)', () => {
    const fp = join(TEST_ROOT, 'doesnotexist.json');
    const ts = parsersModule.getSessionStartTime(fp, 'gemini');
    expect(ts).toBeNull();
  });

  it('returns unix ms for Codex session with session_meta timestamp', () => {
    const fp = writeCodexSession('ts-codex.jsonl', CODEX_JSONL_LINES);
    const ts = parsersModule.getSessionStartTime(fp, 'codex');
    const expected = new Date('2026-03-22T02:08:08.352Z').getTime();
    expect(ts).toBe(expected);
  });

  it('returns unix ms for Codex session without session_meta (fallback to first timestamp)', () => {
    const lines = [
      '{"type":"event_msg","timestamp":"2026-03-22T02:10:00.000Z","payload":{"type":"task_started"}}',
      '{"type":"response_item","timestamp":"2026-03-22T02:10:01.000Z","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"hi"}]}}',
    ];
    const fp = writeCodexSession('ts-codex-fallback.jsonl', lines);
    const ts = parsersModule.getSessionStartTime(fp, 'codex');
    const expected = new Date('2026-03-22T02:10:00.000Z').getTime();
    expect(ts).toBe(expected);
  });

  it('returns unix ms for Qwen session with first event timestamp', () => {
    const fp = writeQwenSession('ts-qwen.jsonl', QWEN_JSONL_LINES);
    const ts = parsersModule.getSessionStartTime(fp, 'qwen');
    const expected = new Date('2026-03-22T03:41:10.309Z').getTime();
    expect(ts).toBe(expected);
  });

  it('returns null for unsupported tool', () => {
    const fp = writeGeminiSession('unsupported.json', GEMINI_SESSION);
    const ts = parsersModule.getSessionStartTime(fp, 'opencode');
    expect(ts).toBeNull();
  });

  it('returns null for Claude session with no timestamp in first 10 lines', () => {
    const lines = [
      '{"type":"user","message":{"role":"user","content":"hi"},"userType":"external"}',
    ];
    const fp = writeClaudeSession('no-ts-claude.jsonl', lines);
    const ts = parsersModule.getSessionStartTime(fp, 'claude');
    expect(ts).toBeNull();
  });

  it('returns null for Gemini session with invalid startTime string', () => {
    const session = { id: 'bad-ts', startTime: 'not-a-date', messages: [] };
    const fp = writeGeminiSession('bad-ts.json', session);
    const ts = parsersModule.getSessionStartTime(fp, 'gemini');
    expect(ts).toBeNull();
  });
});
