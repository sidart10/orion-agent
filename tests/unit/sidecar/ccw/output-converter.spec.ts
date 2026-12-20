/**
 * CLI Output Converter Tests
 *
 * Tests the CliOutputUnit type system, GeminiJsonLineParser, TextPassthroughParser,
 * createOutputParser factory, and flattenOutputUnits helper.
 *
 * The output converter normalizes heterogeneous CLI output into a uniform
 * CliOutputUnit[] intermediate representation.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import {
  GeminiJsonLineParser,
  TextPassthroughParser,
  CodexJsonLineParser,
  ClaudeJsonLineParser,
  OpenCodeJsonLineParser,
  createOutputParser,
  flattenOutputUnits,
} from '../../../../src-tauri/sidecar/ccw/cli/output-converter.mjs';

// ── Helpers ─────────────────────────────────────────────────────────────

/** Encode a string as a Buffer (simulating stdout chunks). */
function buf(str: string): Buffer {
  return Buffer.from(str, 'utf-8');
}

/** Build a Gemini JSON-line from an object. */
function jsonLine(obj: Record<string, unknown>): string {
  return JSON.stringify(obj) + '\n';
}

// ── CliOutputUnit shape ─────────────────────────────────────────────────

describe('CliOutputUnit shape', () => {
  it('GeminiJsonLineParser produces units with required fields', () => {
    const parser = new GeminiJsonLineParser();
    const line = jsonLine({ type: 'text', content: 'hello' });
    const units = parser.parse(buf(line), 'stdout');

    expect(units.length).toBe(1);
    expect(units[0]).toHaveProperty('type');
    expect(units[0]).toHaveProperty('content');
    expect(units[0]).toHaveProperty('timestamp');
    expect(typeof units[0].type).toBe('string');
    expect(typeof units[0].content).toBe('string');
    expect(typeof units[0].timestamp).toBe('string');
  });

  it('timestamp is valid ISO-8601', () => {
    const parser = new GeminiJsonLineParser();
    const units = parser.parse(buf(jsonLine({ type: 'text', content: 'x' })), 'stdout');
    const parsed = new Date(units[0].timestamp);
    expect(parsed.getTime()).not.toBeNaN();
  });
});

// ── GeminiJsonLineParser ────────────────────────────────────────────────

describe('GeminiJsonLineParser', () => {
  let parser: InstanceType<typeof GeminiJsonLineParser>;

  beforeEach(() => {
    parser = new GeminiJsonLineParser();
  });

  // -- Basic type mapping --

  describe('type mapping', () => {
    it('maps "text" events to agent_message', () => {
      const units = parser.parse(buf(jsonLine({ type: 'text', content: 'Hello world' })), 'stdout');
      expect(units).toHaveLength(1);
      expect(units[0].type).toBe('agent_message');
      expect(units[0].content).toBe('Hello world');
    });

    it('maps "actionGroup" with toolUse actions to tool_call units', () => {
      const event = {
        type: 'actionGroup',
        actions: [
          {
            type: 'toolUse',
            toolName: 'read_file',
            input: { path: '/tmp/test.txt' },
          },
        ],
      };
      const units = parser.parse(buf(jsonLine(event)), 'stdout');
      expect(units).toHaveLength(1);
      expect(units[0].type).toBe('tool_call');
      expect(units[0].meta).toBeDefined();
      expect(units[0].meta.tool).toBe('read_file');
      expect(units[0].content).toContain('/tmp/test.txt');
    });

    it('maps "turnEnd" to metadata unit', () => {
      const event = {
        type: 'turnEnd',
        metadata: { tokensUsed: 150, model: 'gemini-2.5-pro' },
      };
      const units = parser.parse(buf(jsonLine(event)), 'stdout');
      expect(units).toHaveLength(1);
      expect(units[0].type).toBe('metadata');
      expect(units[0].meta).toBeDefined();
      expect(units[0].meta.event).toBe('turnEnd');
      expect(units[0].content).toContain('tokensUsed');
    });

    it('maps unknown event types to stdout', () => {
      const event = { type: 'some_unknown_event', data: { key: 'val' } };
      const units = parser.parse(buf(jsonLine(event)), 'stdout');
      expect(units).toHaveLength(1);
      expect(units[0].type).toBe('stdout');
      expect(units[0].content).toContain('some_unknown_event');
    });
  });

  // -- Multiple actions in one actionGroup --

  describe('actionGroup with multiple actions', () => {
    it('produces one tool_call per action in the group', () => {
      const event = {
        type: 'actionGroup',
        actions: [
          { type: 'toolUse', toolName: 'read_file', input: { path: 'a.txt' } },
          { type: 'toolUse', toolName: 'write_file', input: { path: 'b.txt', content: 'hi' } },
        ],
      };
      const units = parser.parse(buf(jsonLine(event)), 'stdout');
      expect(units).toHaveLength(2);
      expect(units[0].meta.tool).toBe('read_file');
      expect(units[1].meta.tool).toBe('write_file');
    });

    it('handles non-toolUse actions in actionGroup as stdout', () => {
      const event = {
        type: 'actionGroup',
        actions: [
          { type: 'codeExecution', code: 'print("hi")', output: 'hi' },
        ],
      };
      const units = parser.parse(buf(jsonLine(event)), 'stdout');
      expect(units).toHaveLength(1);
      expect(units[0].type).toBe('stdout');
    });

    it('handles empty actions array gracefully', () => {
      const event = { type: 'actionGroup', actions: [] };
      const units = parser.parse(buf(jsonLine(event)), 'stdout');
      expect(units).toHaveLength(0);
    });

    it('handles missing actions field gracefully', () => {
      const event = { type: 'actionGroup' };
      const units = parser.parse(buf(jsonLine(event)), 'stdout');
      expect(units).toHaveLength(0);
    });
  });

  // -- Buffer accumulation and split lines --

  describe('buffer handling', () => {
    it('handles data split across multiple chunks', () => {
      const fullLine = JSON.stringify({ type: 'text', content: 'split test' });
      const half1 = fullLine.substring(0, 10);
      const half2 = fullLine.substring(10) + '\n';

      const units1 = parser.parse(buf(half1), 'stdout');
      expect(units1).toHaveLength(0); // Incomplete line, nothing emitted yet

      const units2 = parser.parse(buf(half2), 'stdout');
      expect(units2).toHaveLength(1);
      expect(units2[0].type).toBe('agent_message');
      expect(units2[0].content).toBe('split test');
    });

    it('handles multiple complete lines in one chunk', () => {
      const data =
        jsonLine({ type: 'text', content: 'first' }) +
        jsonLine({ type: 'text', content: 'second' });
      const units = parser.parse(buf(data), 'stdout');
      expect(units).toHaveLength(2);
      expect(units[0].content).toBe('first');
      expect(units[1].content).toBe('second');
    });

    it('skips empty lines between JSON objects', () => {
      const data =
        jsonLine({ type: 'text', content: 'a' }) +
        '\n' +
        jsonLine({ type: 'text', content: 'b' });
      const units = parser.parse(buf(data), 'stdout');
      expect(units).toHaveLength(2);
      expect(units[0].content).toBe('a');
      expect(units[1].content).toBe('b');
    });

    it('buffers incomplete last line', () => {
      const data = jsonLine({ type: 'text', content: 'complete' }) + '{"type":"text","content":"partial';
      const units = parser.parse(buf(data), 'stdout');
      expect(units).toHaveLength(1);
      expect(units[0].content).toBe('complete');
    });
  });

  // -- flush() --

  describe('flush', () => {
    it('returns empty array when buffer is empty', () => {
      expect(parser.flush()).toHaveLength(0);
    });

    it('processes remaining buffer content', () => {
      // Feed incomplete line without trailing newline
      parser.parse(buf('{"type":"text","content":"tail"}'), 'stdout');
      const flushed = parser.flush();
      expect(flushed).toHaveLength(1);
      expect(flushed[0].type).toBe('agent_message');
      expect(flushed[0].content).toBe('tail');
    });

    it('emits stdout unit for unparseable buffer content', () => {
      parser.parse(buf('not-valid-json'), 'stdout');
      const flushed = parser.flush();
      expect(flushed).toHaveLength(1);
      expect(flushed[0].type).toBe('stdout');
      expect(flushed[0].content).toBe('not-valid-json');
    });

    it('clears the buffer after flushing', () => {
      parser.parse(buf('{"type":"text","content":"x"}'), 'stdout');
      parser.flush();
      expect(parser.flush()).toHaveLength(0);
    });
  });

  // -- Error handling --

  describe('error handling', () => {
    it('wraps non-JSON lines as stdout units', () => {
      const data = 'WARNING: something happened\n';
      const units = parser.parse(buf(data), 'stdout');
      expect(units).toHaveLength(1);
      expect(units[0].type).toBe('stdout');
      expect(units[0].content).toBe('WARNING: something happened');
    });

    it('wraps non-JSON stderr lines as stderr units', () => {
      const data = 'Error: connection failed\n';
      const units = parser.parse(buf(data), 'stderr');
      expect(units).toHaveLength(1);
      expect(units[0].type).toBe('stderr');
      expect(units[0].content).toBe('Error: connection failed');
    });

    it('continues parsing after encountering malformed JSON', () => {
      const data =
        jsonLine({ type: 'text', content: 'good' }) +
        'BAD LINE\n' +
        jsonLine({ type: 'text', content: 'also good' });
      const units = parser.parse(buf(data), 'stdout');
      expect(units).toHaveLength(3);
      expect(units[0].type).toBe('agent_message');
      expect(units[1].type).toBe('stdout');
      expect(units[1].content).toBe('BAD LINE');
      expect(units[2].type).toBe('agent_message');
    });
  });

  // -- Stream (channel) handling --

  describe('stream channel', () => {
    it('uses stderr type for stderr channel even with valid JSON', () => {
      // Non-JSON stderr data should be tagged as stderr
      const units = parser.parse(buf('plain stderr text\n'), 'stderr');
      expect(units[0].type).toBe('stderr');
    });

    it('parses valid JSON from stderr as normal events', () => {
      // Some CLIs emit JSON to stderr too; the parser should still parse it
      const units = parser.parse(buf(jsonLine({ type: 'text', content: 'from stderr' })), 'stderr');
      expect(units).toHaveLength(1);
      expect(units[0].type).toBe('agent_message');
    });
  });
});

// ── TextPassthroughParser ───────────────────────────────────────────────

describe('TextPassthroughParser', () => {
  let parser: InstanceType<typeof TextPassthroughParser>;

  beforeEach(() => {
    parser = new TextPassthroughParser();
  });

  it('wraps stdout chunks as stdout units', () => {
    const units = parser.parse(buf('hello world'), 'stdout');
    expect(units).toHaveLength(1);
    expect(units[0].type).toBe('stdout');
    expect(units[0].content).toBe('hello world');
  });

  it('wraps stderr chunks as stderr units', () => {
    const units = parser.parse(buf('error output'), 'stderr');
    expect(units).toHaveLength(1);
    expect(units[0].type).toBe('stderr');
    expect(units[0].content).toBe('error output');
  });

  it('has a flush that returns empty array', () => {
    expect(parser.flush()).toHaveLength(0);
  });

  it('includes timestamp on each unit', () => {
    const units = parser.parse(buf('test'), 'stdout');
    expect(units[0].timestamp).toBeDefined();
    expect(new Date(units[0].timestamp).getTime()).not.toBeNaN();
  });

  it('handles empty buffer', () => {
    const units = parser.parse(buf(''), 'stdout');
    // Should either produce empty unit or be filtered
    expect(units).toBeDefined();
    if (units.length > 0) {
      expect(units[0].content).toBe('');
    }
  });
});

// ── CodexJsonLineParser ──────────────────────────────────────────────────

describe('CodexJsonLineParser', () => {
  let parser: InstanceType<typeof CodexJsonLineParser>;

  beforeEach(() => {
    parser = new CodexJsonLineParser();
  });

  describe('type mapping', () => {
    it('maps thread.started to metadata', () => {
      const units = parser.parse(buf(jsonLine({ type: 'thread.started', thread_id: 'abc' })), 'stderr');
      expect(units).toHaveLength(1);
      expect(units[0].type).toBe('metadata');
      expect(units[0].meta.event).toBe('thread.started');
    });

    it('maps turn.started to progress', () => {
      const units = parser.parse(buf(jsonLine({ type: 'turn.started' })), 'stderr');
      expect(units).toHaveLength(1);
      expect(units[0].type).toBe('progress');
    });

    it('maps item.started to progress with item type', () => {
      const units = parser.parse(buf(jsonLine({ type: 'item.started', item: { type: 'reasoning' } })), 'stderr');
      expect(units).toHaveLength(1);
      expect(units[0].type).toBe('progress');
      expect(units[0].meta.itemType).toBe('reasoning');
    });

    it('maps item.completed with reasoning to thought', () => {
      const units = parser.parse(buf(jsonLine({
        type: 'item.completed',
        item: { type: 'reasoning', summary: ['Analyzing code', 'Found issue'] },
      })), 'stderr');
      expect(units).toHaveLength(1);
      expect(units[0].type).toBe('thought');
      expect(units[0].content).toContain('Analyzing code');
    });

    it('maps item.completed with agent_message to agent_message', () => {
      const units = parser.parse(buf(jsonLine({
        type: 'item.completed',
        item: { type: 'agent_message', content: [{ text: 'Here is the fix.' }] },
      })), 'stderr');
      expect(units).toHaveLength(1);
      expect(units[0].type).toBe('agent_message');
      expect(units[0].content).toBe('Here is the fix.');
    });

    it('maps item.completed with command_execution to tool_call', () => {
      const units = parser.parse(buf(jsonLine({
        type: 'item.completed',
        item: {
          type: 'command_execution',
          command: 'ls -la',
          aggregated_output: 'total 32\ndrwxr-xr-x ...',
          exit_code: 0,
        },
      })), 'stderr');
      expect(units).toHaveLength(1);
      expect(units[0].type).toBe('tool_call');
      expect(units[0].meta.tool).toBe('shell');
      expect(units[0].meta.exitCode).toBe(0);
    });

    it('maps item.completed with function_call to tool_call', () => {
      const units = parser.parse(buf(jsonLine({
        type: 'item.completed',
        item: { type: 'function_call', name: 'read_file', arguments: { path: '/tmp/x' } },
      })), 'stderr');
      expect(units).toHaveLength(1);
      expect(units[0].type).toBe('tool_call');
      expect(units[0].meta.tool).toBe('read_file');
    });

    it('maps turn.completed to metadata with usage', () => {
      const units = parser.parse(buf(jsonLine({
        type: 'turn.completed',
        usage: { input_tokens: 100, output_tokens: 50 },
      })), 'stderr');
      expect(units).toHaveLength(1);
      expect(units[0].type).toBe('metadata');
      expect(units[0].meta.event).toBe('turn.completed');
    });

    it('handles legacy response_item with message payload', () => {
      const units = parser.parse(buf(jsonLine({
        type: 'response_item',
        payload: { type: 'message', content: [{ text: 'Legacy response' }] },
      })), 'stderr');
      expect(units).toHaveLength(1);
      expect(units[0].type).toBe('agent_message');
      expect(units[0].content).toBe('Legacy response');
    });
  });

  describe('non-JSON stderr classification', () => {
    it('classifies error lines as stderr', () => {
      const units = parser.parse(buf('Error: something broke\n'), 'stderr');
      expect(units).toHaveLength(1);
      expect(units[0].type).toBe('stderr');
    });

    it('classifies non-error lines as progress', () => {
      const units = parser.parse(buf('Starting analysis...\n'), 'stderr');
      expect(units).toHaveLength(1);
      expect(units[0].type).toBe('progress');
    });
  });

  describe('buffer handling', () => {
    it('handles split chunks', () => {
      const full = JSON.stringify({ type: 'turn.started' });
      parser.parse(buf(full.slice(0, 10)), 'stderr');
      const units = parser.parse(buf(full.slice(10) + '\n'), 'stderr');
      expect(units).toHaveLength(1);
      expect(units[0].type).toBe('progress');
    });

    it('flushes remaining buffer', () => {
      parser.parse(buf('{"type":"turn.started"}'), 'stderr');
      const flushed = parser.flush();
      expect(flushed).toHaveLength(1);
      expect(flushed[0].type).toBe('progress');
    });

    it('flush classifies non-JSON content consistently with parse()', () => {
      // Non-JSON without trailing newline — flush should use _classifyNonJson
      parser.parse(buf('Starting analysis...'), 'stderr');
      const flushed = parser.flush();
      expect(flushed).toHaveLength(1);
      expect(flushed[0].type).toBe('progress'); // informational, not 'stdout'
    });

    it('flush classifies error content as stderr', () => {
      parser.parse(buf('Error: connection refused'), 'stderr');
      const flushed = parser.flush();
      expect(flushed).toHaveLength(1);
      expect(flushed[0].type).toBe('stderr');
    });
  });
});

// ── ClaudeJsonLineParser ────────────────────────────────────────────────

describe('ClaudeJsonLineParser', () => {
  let parser: InstanceType<typeof ClaudeJsonLineParser>;

  beforeEach(() => {
    parser = new ClaudeJsonLineParser();
  });

  describe('type mapping', () => {
    it('maps system event to metadata with init info', () => {
      const units = parser.parse(buf(jsonLine({
        type: 'system',
        subtype: 'init',
        session_id: 'sess-abc',
        model: 'claude-sonnet-4',
        tools: ['Read', 'Edit'],
      })), 'stdout');
      expect(units).toHaveLength(1);
      expect(units[0].type).toBe('metadata');
      expect(units[0].meta.event).toBe('system');
      expect(units[0].meta.subtype).toBe('init');
      expect(units[0].meta.sessionId).toBe('sess-abc');
      expect(units[0].meta.model).toBe('claude-sonnet-4');
    });

    it('maps assistant event with text content to agent_message', () => {
      const units = parser.parse(buf(jsonLine({
        type: 'assistant',
        message: {
          content: [{ type: 'text', text: 'Here is the analysis.' }],
        },
      })), 'stdout');
      expect(units).toHaveLength(1);
      expect(units[0].type).toBe('agent_message');
      expect(units[0].content).toBe('Here is the analysis.');
    });

    it('maps assistant event with tool_use content to tool_call', () => {
      const units = parser.parse(buf(jsonLine({
        type: 'assistant',
        message: {
          content: [{
            type: 'tool_use',
            name: 'Read',
            id: 'tu_123',
            input: { file_path: '/tmp/x.ts' },
          }],
        },
      })), 'stdout');
      expect(units).toHaveLength(1);
      expect(units[0].type).toBe('tool_call');
      expect(units[0].meta.tool).toBe('Read');
      expect(units[0].meta.toolUseId).toBe('tu_123');
    });

    it('maps assistant with mixed content blocks', () => {
      const units = parser.parse(buf(jsonLine({
        type: 'assistant',
        message: {
          content: [
            { type: 'text', text: 'Reading file...' },
            { type: 'tool_use', name: 'Read', id: 'tu_1', input: { file_path: 'a.ts' } },
          ],
        },
      })), 'stdout');
      expect(units).toHaveLength(2);
      expect(units[0].type).toBe('agent_message');
      expect(units[1].type).toBe('tool_call');
    });

    it('maps result event to metadata with cost info', () => {
      const units = parser.parse(buf(jsonLine({
        type: 'result',
        subtype: 'success',
        cost_usd: 0.045,
        duration_ms: 12500,
      })), 'stdout');
      expect(units).toHaveLength(1);
      expect(units[0].type).toBe('metadata');
      expect(units[0].meta.event).toBe('result');
      expect(units[0].meta.cost).toBe(0.045);
      expect(units[0].meta.duration).toBe(12500);
    });
  });

  describe('error handling', () => {
    it('wraps non-JSON stderr as stderr units', () => {
      const units = parser.parse(buf('Warning: something\n'), 'stderr');
      expect(units).toHaveLength(1);
      expect(units[0].type).toBe('stderr');
    });

    it('continues after malformed JSON', () => {
      const data = jsonLine({ type: 'result', subtype: 'success' }) +
        'BAD LINE\n' +
        jsonLine({ type: 'assistant', message: { content: [{ type: 'text', text: 'ok' }] } });
      const units = parser.parse(buf(data), 'stdout');
      expect(units).toHaveLength(3);
      expect(units[0].type).toBe('metadata');
      expect(units[1].type).toBe('stdout');
      expect(units[2].type).toBe('agent_message');
    });
  });

  describe('thinking blocks', () => {
    it('maps thinking content blocks to thought units', () => {
      const units = parser.parse(buf(jsonLine({
        type: 'assistant',
        message: {
          content: [
            { type: 'thinking', thinking: 'Let me consider...' },
            { type: 'text', text: 'Here is my answer.' },
          ],
        },
      })), 'stdout');
      expect(units).toHaveLength(2);
      expect(units[0].type).toBe('thought');
      expect(units[0].content).toBe('Let me consider...');
      expect(units[1].type).toBe('agent_message');
    });
  });

  describe('flush', () => {
    it('flushes remaining buffer as parsed event', () => {
      parser.parse(buf('{"type":"system","subtype":"init"}'), 'stdout');
      const flushed = parser.flush();
      expect(flushed).toHaveLength(1);
      expect(flushed[0].type).toBe('metadata');
    });

    it('flushes non-JSON remaining as stdout', () => {
      parser.parse(buf('partial non-json'), 'stdout');
      const flushed = parser.flush();
      expect(flushed).toHaveLength(1);
      expect(flushed[0].type).toBe('stdout');
    });
  });
});

// ── OpenCodeJsonLineParser ──────────────────────────────────────────────

describe('OpenCodeJsonLineParser', () => {
  let parser: InstanceType<typeof OpenCodeJsonLineParser>;

  beforeEach(() => {
    parser = new OpenCodeJsonLineParser();
  });

  describe('type mapping', () => {
    it('maps step_start to progress', () => {
      const units = parser.parse(buf(jsonLine({ type: 'step_start', message: 'Starting' })), 'stdout');
      expect(units).toHaveLength(1);
      expect(units[0].type).toBe('progress');
      expect(units[0].content).toBe('Starting');
    });

    it('maps text to agent_message', () => {
      const units = parser.parse(buf(jsonLine({
        type: 'text',
        part: { text: 'Here is the explanation.' },
      })), 'stdout');
      expect(units).toHaveLength(1);
      expect(units[0].type).toBe('agent_message');
      expect(units[0].content).toBe('Here is the explanation.');
    });

    it('converts numeric timestamp to ISO string', () => {
      const ts = 1711036800000; // 2024-03-21T20:00:00.000Z
      const units = parser.parse(buf(jsonLine({
        type: 'text',
        timestamp: ts,
        part: { text: 'hello' },
      })), 'stdout');
      expect(units).toHaveLength(1);
      const parsed = new Date(units[0].timestamp);
      expect(parsed.getTime()).toBe(ts);
    });

    it('maps tool_use to tool_call', () => {
      const units = parser.parse(buf(jsonLine({
        type: 'tool_use',
        part: { tool: 'read_file', input: { path: '/tmp/x' } },
      })), 'stdout');
      expect(units).toHaveLength(1);
      expect(units[0].type).toBe('tool_call');
      expect(units[0].meta.tool).toBe('read_file');
    });

    it('maps tool_use with output to tool_call + tool_result', () => {
      const units = parser.parse(buf(jsonLine({
        type: 'tool_use',
        part: { tool: 'read_file', input: { path: '/tmp/x' }, output: 'file contents' },
      })), 'stdout');
      expect(units).toHaveLength(2);
      expect(units[0].type).toBe('tool_call');
      expect(units[1].type).toBe('tool_result');
      expect(units[1].content).toBe('file contents');
    });

    it('maps step_finish to metadata with token/cost info', () => {
      const units = parser.parse(buf(jsonLine({
        type: 'step_finish',
        part: { tokens: 500, cost: 0.01 },
      })), 'stdout');
      expect(units).toHaveLength(1);
      expect(units[0].type).toBe('metadata');
      expect(units[0].meta.event).toBe('step_finish');
      expect(units[0].meta.tokens).toBe(500);
      expect(units[0].meta.cost).toBe(0.01);
    });

    it('applies timestamp to step_finish events', () => {
      const ts = 1711036800000;
      const units = parser.parse(buf(jsonLine({
        type: 'step_finish',
        timestamp: ts,
        part: { tokens: 100, cost: 0.005 },
      })), 'stdout');
      expect(units).toHaveLength(1);
      const parsed = new Date(units[0].timestamp);
      expect(parsed.getTime()).toBe(ts);
    });

    it('applies timestamp to tool_use events', () => {
      const ts = 1711036800000;
      const units = parser.parse(buf(jsonLine({
        type: 'tool_use',
        timestamp: ts,
        part: { tool: 'write_file', input: { path: '/tmp/out' } },
      })), 'stdout');
      expect(units).toHaveLength(1);
      const parsed = new Date(units[0].timestamp);
      expect(parsed.getTime()).toBe(ts);
    });

    it('applies timestamp to tool_result when output is inline', () => {
      const ts = 1711036800000;
      const units = parser.parse(buf(jsonLine({
        type: 'tool_use',
        timestamp: ts,
        part: { tool: 'read_file', input: {}, output: 'contents' },
      })), 'stdout');
      expect(units).toHaveLength(2);
      // Both tool_call and tool_result should have the event timestamp
      expect(new Date(units[0].timestamp).getTime()).toBe(ts);
      expect(new Date(units[1].timestamp).getTime()).toBe(ts);
    });
  });

  describe('buffer handling', () => {
    it('handles split lines', () => {
      const full = JSON.stringify({ type: 'step_start', message: 'Go' });
      parser.parse(buf(full.slice(0, 8)), 'stdout');
      const units = parser.parse(buf(full.slice(8) + '\n'), 'stdout');
      expect(units).toHaveLength(1);
      expect(units[0].type).toBe('progress');
    });

    it('flushes remaining buffer', () => {
      parser.parse(buf('{"type":"step_start","message":"X"}'), 'stdout');
      const flushed = parser.flush();
      expect(flushed).toHaveLength(1);
      expect(flushed[0].type).toBe('progress');
    });
  });
});

// ── createOutputParser factory ──────────────────────────────────────────

describe('createOutputParser', () => {
  it('returns GeminiJsonLineParser for "json-lines" format (no tool)', () => {
    const parser = createOutputParser('json-lines');
    expect(parser).toBeInstanceOf(GeminiJsonLineParser);
  });

  it('returns TextPassthroughParser for "text" format', () => {
    const parser = createOutputParser('text');
    expect(parser).toBeInstanceOf(TextPassthroughParser);
  });

  it('returns TextPassthroughParser as default for unknown formats', () => {
    const parser = createOutputParser('unknown-format');
    expect(parser).toBeInstanceOf(TextPassthroughParser);
  });

  it('returns GeminiJsonLineParser when called with no arguments', () => {
    const parser = createOutputParser();
    expect(parser).toBeInstanceOf(GeminiJsonLineParser);
  });

  it('returned parser conforms to IOutputParser interface', () => {
    const parser = createOutputParser('json-lines');
    expect(typeof parser.parse).toBe('function');
    expect(typeof parser.flush).toBe('function');
  });

  // Tool-specific routing
  describe('tool-specific routing', () => {
    it('returns GeminiJsonLineParser for tool=gemini', () => {
      const parser = createOutputParser('json-lines', 'gemini');
      expect(parser).toBeInstanceOf(GeminiJsonLineParser);
    });

    it('returns GeminiJsonLineParser for tool=qwen (reuses Gemini parser)', () => {
      const parser = createOutputParser('json-lines', 'qwen');
      expect(parser).toBeInstanceOf(GeminiJsonLineParser);
    });

    it('returns CodexJsonLineParser for tool=codex', () => {
      const parser = createOutputParser('json-lines', 'codex');
      expect(parser).toBeInstanceOf(CodexJsonLineParser);
    });

    it('returns ClaudeJsonLineParser for tool=claude', () => {
      const parser = createOutputParser('json-lines', 'claude');
      expect(parser).toBeInstanceOf(ClaudeJsonLineParser);
    });

    it('returns OpenCodeJsonLineParser for tool=opencode', () => {
      const parser = createOutputParser('json-lines', 'opencode');
      expect(parser).toBeInstanceOf(OpenCodeJsonLineParser);
    });

    it('explicit text format takes priority over tool routing', () => {
      // format='text' overrides tool routing (e.g., Codex resume outputs plain text)
      const parser = createOutputParser('text', 'codex');
      expect(parser).toBeInstanceOf(TextPassthroughParser);
    });

    it('tool param takes priority when format is json-lines', () => {
      // Tool routing still applies for json-lines format
      const parser = createOutputParser('json-lines', 'codex');
      expect(parser).toBeInstanceOf(CodexJsonLineParser);
    });
  });
});

// ── flattenOutputUnits ──────────────────────────────────────────────────

describe('flattenOutputUnits', () => {
  const sampleUnits = [
    { type: 'agent_message', content: 'Hello ', timestamp: new Date().toISOString() },
    { type: 'tool_call', content: '{"path":"/tmp/x"}', timestamp: new Date().toISOString(), meta: { tool: 'read_file' } },
    { type: 'agent_message', content: 'world.', timestamp: new Date().toISOString() },
    { type: 'stderr', content: 'warning here', timestamp: new Date().toISOString() },
    { type: 'metadata', content: '{"tokens":100}', timestamp: new Date().toISOString() },
  ];

  it('concatenates all content when no filters provided', () => {
    const result = flattenOutputUnits(sampleUnits);
    expect(result).toBe('Hello {"path":"/tmp/x"}world.warning here{"tokens":100}');
  });

  it('filters by includeTypes', () => {
    const result = flattenOutputUnits(sampleUnits, { includeTypes: ['agent_message'] });
    expect(result).toBe('Hello world.');
  });

  it('filters by excludeTypes', () => {
    const result = flattenOutputUnits(sampleUnits, { excludeTypes: ['tool_call', 'metadata', 'stderr'] });
    expect(result).toBe('Hello world.');
  });

  it('applies both includeTypes and excludeTypes', () => {
    const result = flattenOutputUnits(sampleUnits, {
      includeTypes: ['agent_message', 'tool_call'],
      excludeTypes: ['tool_call'],
    });
    expect(result).toBe('Hello world.');
  });

  it('strips JSON code blocks when option is set', () => {
    const units = [
      {
        type: 'agent_message',
        content: 'Here is the result:\n```json\n{"key":"value"}\n```\nDone.',
        timestamp: new Date().toISOString(),
      },
    ];
    const result = flattenOutputUnits(units, { stripCommandJsonBlocks: true });
    expect(result).not.toContain('```json');
    expect(result).not.toContain('"key"');
    expect(result).toContain('Here is the result:');
    expect(result).toContain('Done.');
  });

  it('returns trimmed result', () => {
    const units = [
      { type: 'stdout', content: '  spaced  ', timestamp: new Date().toISOString() },
    ];
    const result = flattenOutputUnits(units);
    expect(result).toBe('spaced');
  });

  it('handles empty units array', () => {
    expect(flattenOutputUnits([])).toBe('');
  });

  it('handles units with empty content', () => {
    const units = [
      { type: 'stdout', content: '', timestamp: new Date().toISOString() },
      { type: 'stdout', content: '', timestamp: new Date().toISOString() },
    ];
    expect(flattenOutputUnits(units)).toBe('');
  });
});

// ── Realistic Gemini CLI output simulation ──────────────────────────────

describe('Realistic Gemini CLI output', () => {
  it('parses a multi-event stream correctly', () => {
    const parser = new GeminiJsonLineParser();

    // Simulate a realistic Gemini -o stream-json session
    const events = [
      jsonLine({ type: 'text', content: 'Let me analyze that file.' }),
      jsonLine({
        type: 'actionGroup',
        actions: [
          { type: 'toolUse', toolName: 'read_file', input: { file_path: 'src/main.ts' } },
        ],
      }),
      jsonLine({ type: 'text', content: 'The file contains a React component...' }),
      jsonLine({
        type: 'turnEnd',
        metadata: { tokensUsed: 2500, model: 'gemini-2.5-pro', finishReason: 'stop' },
      }),
    ];

    const allUnits: any[] = [];
    for (const event of events) {
      allUnits.push(...parser.parse(buf(event), 'stdout'));
    }

    expect(allUnits).toHaveLength(4);
    expect(allUnits[0].type).toBe('agent_message');
    expect(allUnits[1].type).toBe('tool_call');
    expect(allUnits[1].meta.tool).toBe('read_file');
    expect(allUnits[2].type).toBe('agent_message');
    expect(allUnits[3].type).toBe('metadata');
    expect(allUnits[3].meta.event).toBe('turnEnd');
  });

  it('handles intermixed stderr warnings in stream', () => {
    const parser = new GeminiJsonLineParser();

    const allUnits: any[] = [];
    allUnits.push(...parser.parse(buf(jsonLine({ type: 'text', content: 'Working...' })), 'stdout'));
    allUnits.push(...parser.parse(buf('WARN: rate limit approaching\n'), 'stderr'));
    allUnits.push(...parser.parse(buf(jsonLine({ type: 'text', content: 'Done.' })), 'stdout'));

    expect(allUnits).toHaveLength(3);
    expect(allUnits[0].type).toBe('agent_message');
    expect(allUnits[1].type).toBe('stderr');
    expect(allUnits[2].type).toBe('agent_message');
  });
});
