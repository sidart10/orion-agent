/**
 * parse-llm-json.mjs Tests
 *
 * Tests the `parseLlmJson()` utility that extracts structured JSON from
 * raw LLM output. Covers all 3 extraction strategies:
 *   1. Direct JSON parse
 *   2. Fenced code block extraction (```json ... ```)
 *   3. First { ... } or [ ... ] boundary detection with depth tracking
 *
 * The function is a pure utility with no external dependencies, so we
 * import it directly (no mocking needed).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

let mod: any;

beforeEach(async () => {
  vi.resetModules();
  mod = await import('../../../../../src-tauri/sidecar/cli/lib/parse-llm-json.mjs');
});

// ── Null / empty / invalid input ─────────────────────────────────────

describe('parseLlmJson — null/empty input', () => {
  it('returns null for null input', () => {
    expect(mod.parseLlmJson(null)).toBeNull();
  });

  it('returns null for undefined input', () => {
    expect(mod.parseLlmJson(undefined)).toBeNull();
  });

  it('returns null for empty string', () => {
    expect(mod.parseLlmJson('')).toBeNull();
  });

  it('returns null for whitespace-only string', () => {
    expect(mod.parseLlmJson('   \n\t  ')).toBeNull();
  });

  it('returns null for non-string input (number)', () => {
    expect(mod.parseLlmJson(42 as any)).toBeNull();
  });

  it('returns null for non-string input (object)', () => {
    expect(mod.parseLlmJson({} as any)).toBeNull();
  });

  it('returns null for non-string input (boolean)', () => {
    expect(mod.parseLlmJson(true as any)).toBeNull();
  });
});

// ── Strategy 1: Pure JSON string ─────────────────────────────────────

describe('parseLlmJson — pure JSON (Strategy 1)', () => {
  it('parses a simple JSON object', () => {
    const result = mod.parseLlmJson('{"key": "value"}');
    expect(result).toEqual({ key: 'value' });
  });

  it('parses a JSON array', () => {
    const result = mod.parseLlmJson('[1, 2, 3]');
    expect(result).toEqual([1, 2, 3]);
  });

  it('parses JSON with leading/trailing whitespace', () => {
    const result = mod.parseLlmJson('  \n  {"a": 1}  \n  ');
    expect(result).toEqual({ a: 1 });
  });

  it('parses nested JSON objects', () => {
    const input = JSON.stringify({
      findings: [
        { title: 'Bug', severity: 'high', files: ['src/a.ts'] },
        { title: 'Smell', severity: 'low', files: ['src/b.ts'] },
      ],
    });
    const result = mod.parseLlmJson(input);
    expect(result.findings).toHaveLength(2);
    expect(result.findings[0].title).toBe('Bug');
  });

  it('parses a JSON string value', () => {
    const result = mod.parseLlmJson('"hello"');
    expect(result).toBe('hello');
  });

  it('parses a JSON number', () => {
    const result = mod.parseLlmJson('42');
    expect(result).toBe(42);
  });

  it('parses JSON with unicode characters', () => {
    const result = mod.parseLlmJson('{"name": "caf\\u00e9"}');
    expect(result).toEqual({ name: 'caf\u00e9' });
  });
});

// ── Strategy 2: Fenced code blocks ───────────────────────────────────

describe('parseLlmJson — fenced blocks (Strategy 2)', () => {
  it('extracts JSON from ```json ... ``` block', () => {
    const input = `Here are the results:

\`\`\`json
{"findings": [{"title": "Issue 1", "severity": "high"}]}
\`\`\`

That's all I found.`;

    const result = mod.parseLlmJson(input);
    expect(result).toEqual({
      findings: [{ title: 'Issue 1', severity: 'high' }],
    });
  });

  it('extracts JSON from ``` ... ``` block (no language tag)', () => {
    const input = `Analysis complete:

\`\`\`
{"count": 5, "items": ["a", "b"]}
\`\`\`

Done.`;

    const result = mod.parseLlmJson(input);
    expect(result).toEqual({ count: 5, items: ['a', 'b'] });
  });

  it('handles multi-line JSON in fenced block', () => {
    const input = `Results:

\`\`\`json
{
  "findings": [
    {
      "title": "Missing error handling",
      "severity": "medium",
      "files": ["src/handler.ts"]
    }
  ]
}
\`\`\``;

    const result = mod.parseLlmJson(input);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].title).toBe('Missing error handling');
  });

  it('extracts array from fenced block', () => {
    const input = `\`\`\`json
[{"id": 1}, {"id": 2}]
\`\`\``;

    const result = mod.parseLlmJson(input);
    expect(result).toEqual([{ id: 1 }, { id: 2 }]);
  });
});

// ── Strategy 3: First { ... } or [ ... ] boundary ────────────────────

describe('parseLlmJson — boundary extraction (Strategy 3)', () => {
  it('extracts JSON object from preamble text', () => {
    const input = 'Here is the analysis: {"score": 42, "status": "ok"} and some trailing text';
    const result = mod.parseLlmJson(input);
    expect(result).toEqual({ score: 42, status: 'ok' });
  });

  it('extracts JSON array from first [ ... ] boundary', () => {
    const input = 'Found these items: [{"name": "a"}, {"name": "b"}] end.';
    const result = mod.parseLlmJson(input);
    expect(result).toEqual([{ name: 'a' }, { name: 'b' }]);
  });

  it('handles nested braces correctly', () => {
    const input = `Some text before {"outer": {"inner": {"deep": true}}, "val": 1} after text`;
    const result = mod.parseLlmJson(input);
    expect(result).toEqual({ outer: { inner: { deep: true } }, val: 1 });
  });

  it('handles nested arrays within objects', () => {
    const input = `prefix {"data": [1, [2, 3], {"nested": [4]}]} suffix`;
    const result = mod.parseLlmJson(input);
    expect(result).toEqual({ data: [1, [2, 3], { nested: [4] }] });
  });

  it('handles strings containing braces (does not break)', () => {
    const input = `preamble {"key": "value with { brace } inside", "other": "also } here"} end`;
    const result = mod.parseLlmJson(input);
    expect(result).toEqual({
      key: 'value with { brace } inside',
      other: 'also } here',
    });
  });

  it('handles escaped quotes inside strings', () => {
    const input = `text {"msg": "he said \\"hello\\"", "ok": true} tail`;
    const result = mod.parseLlmJson(input);
    expect(result).toEqual({ msg: 'he said "hello"', ok: true });
  });

  it('handles escaped backslashes before quotes', () => {
    const input = `text {"path": "C:\\\\Users\\\\test", "ok": true} tail`;
    const result = mod.parseLlmJson(input);
    expect(result).toEqual({ path: 'C:\\Users\\test', ok: true });
  });

  it('prefers object over array when object appears first', () => {
    const input = 'data: {"a": 1} then [1,2,3] later';
    const result = mod.parseLlmJson(input);
    expect(result).toEqual({ a: 1 });
  });

  it('prefers array over object when array appears first', () => {
    const input = 'data: [1,2,3] then {"a": 1} later';
    const result = mod.parseLlmJson(input);
    expect(result).toEqual([1, 2, 3]);
  });

  it('handles complex real-world LLM output with preamble', () => {
    const input = `I've analyzed the codebase and found several issues. Here are my findings:

{"findings": [{"title": "Missing null check", "description": "The handler at line 42 does not check for null before accessing .data", "files": ["src/handler.ts"], "severity": "high", "category": "reliability"}]}

I hope this helps with your code review.`;

    const result = mod.parseLlmJson(input);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].title).toBe('Missing null check');
    expect(result.findings[0].severity).toBe('high');
  });
});

// ── Non-JSON text (all strategies fail) ──────────────────────────────

describe('parseLlmJson — non-JSON text', () => {
  it('returns null for plain prose', () => {
    expect(mod.parseLlmJson('This is just regular text with no JSON.')).toBeNull();
  });

  it('returns null for text with incomplete JSON', () => {
    expect(mod.parseLlmJson('partial: {"key": "value"')).toBeNull();
  });

  it('returns null for text with only opening brace', () => {
    expect(mod.parseLlmJson('some text { but no closing')).toBeNull();
  });

  it('returns null for text with only closing brace', () => {
    expect(mod.parseLlmJson('some text } random brace')).toBeNull();
  });

  it('returns null for fenced block with invalid JSON', () => {
    const input = `\`\`\`json
{not valid: json at all}
\`\`\``;
    // The fenced block extraction tries to parse but fails,
    // then boundary extraction also fails on the same invalid content
    expect(mod.parseLlmJson(input)).toBeNull();
  });

  it('returns null for markdown without JSON', () => {
    const input = `# Analysis Report

## Summary
Everything looks fine.

## Details
No issues found.`;
    expect(mod.parseLlmJson(input)).toBeNull();
  });
});

// ── Edge cases ───────────────────────────────────────────────────────

describe('parseLlmJson — edge cases', () => {
  it('handles empty JSON object', () => {
    expect(mod.parseLlmJson('{}')).toEqual({});
  });

  it('handles empty JSON array', () => {
    expect(mod.parseLlmJson('[]')).toEqual([]);
  });

  it('handles JSON with boolean/null values', () => {
    const result = mod.parseLlmJson('{"a": true, "b": false, "c": null}');
    expect(result).toEqual({ a: true, b: false, c: null });
  });

  it('handles very deeply nested structure', () => {
    const deep = { a: { b: { c: { d: { e: 'leaf' } } } } };
    const result = mod.parseLlmJson(JSON.stringify(deep));
    expect(result).toEqual(deep);
  });

  it('handles JSON with newlines inside strings', () => {
    const result = mod.parseLlmJson('{"text": "line1\\nline2"}');
    expect(result).toEqual({ text: 'line1\nline2' });
  });

  it('handles JSON with tabs inside strings', () => {
    const result = mod.parseLlmJson('{"text": "col1\\tcol2"}');
    expect(result).toEqual({ text: 'col1\tcol2' });
  });

  it('handles findings array matching discover output format', () => {
    const discoverOutput = JSON.stringify({
      findings: [
        {
          title: 'Complex function',
          description: 'processData() is 200 lines long',
          files: ['src/processor.ts', 'src/utils.ts'],
          severity: 'medium',
          category: 'quality',
        },
        {
          title: 'SQL injection risk',
          description: 'User input concatenated into query',
          files: ['src/db.ts'],
          severity: 'high',
          category: 'security',
        },
      ],
    });

    const result = mod.parseLlmJson(discoverOutput);
    expect(result.findings).toHaveLength(2);
    expect(result.findings[0].category).toBe('quality');
    expect(result.findings[1].severity).toBe('high');
    expect(result.findings[1].files).toContain('src/db.ts');
  });
});
