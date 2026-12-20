/**
 * mcp-chat-filter.spec — SID-174 chat curation + health-gate filters +
 * tool-schema token estimator (lib/mcp-chat-filter.mjs).
 */
import { describe, it, expect, vi } from 'vitest';

import {
  filterChatDisabledServers,
  filterProbeUnhealthyServers,
  filterUnhealthyServers,
  estimateToolSchemaTokens,
  // eslint-disable-next-line @typescript-eslint/ban-ts-comment
  // @ts-ignore — .mjs module without type declarations
} from '../../../../src-tauri/sidecar/lib/mcp-chat-filter.mjs';

describe('filterChatDisabledServers', () => {
  it('removes chatEnabled:false servers and keeps the rest', () => {
    const input = {
      todoist: { url: 'https://todoist.example/mcp', chatEnabled: false },
      notion: { url: 'https://notion.example/mcp' },
    };
    const log = vi.fn();
    const { filtered, removed } = filterChatDisabledServers(input, log);
    expect(Object.keys(filtered)).toEqual(['notion']);
    expect(removed).toEqual(['todoist']);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toContain('[mcp-chat-filter]');
    expect(log.mock.calls[0][0]).toContain('todoist');
  });

  it('default-on: absent chatEnabled keeps the server (back-compat)', () => {
    const input = { a: { url: 'https://a.example' } };
    const { filtered, removed } = filterChatDisabledServers(input);
    expect(filtered).toEqual({ a: { url: 'https://a.example' } });
    expect(removed).toEqual([]);
  });

  it('non-false chatEnabled values keep the server', () => {
    const input = {
      a: { url: 'https://a.example', chatEnabled: true },
      b: { url: 'https://b.example', chatEnabled: 'false' },
    };
    const { filtered } = filterChatDisabledServers(input);
    expect(Object.keys(filtered).sort()).toEqual(['a', 'b']);
  });

  it('tolerates null/undefined input', () => {
    expect(filterChatDisabledServers(null)).toEqual({ filtered: {}, removed: [] });
    expect(filterChatDisabledServers(undefined)).toEqual({ filtered: {}, removed: [] });
  });

  it('never mutates the input map', () => {
    const input = {
      a: { url: 'https://a.example', chatEnabled: false },
      b: { url: 'https://b.example' },
    };
    const snapshot = JSON.parse(JSON.stringify(input));
    filterChatDisabledServers(input);
    expect(input).toEqual(snapshot);
  });

  it('sorts removed names for deterministic logs', () => {
    const input = {
      zeta: { url: 'https://z.example', chatEnabled: false },
      alpha: { url: 'https://a.example', chatEnabled: false },
    };
    const { removed } = filterChatDisabledServers(input);
    expect(removed).toEqual(['alpha', 'zeta']);
  });
});

describe('filterUnhealthyServers', () => {
  it('removes servers named in the brokenAuth Set and logs re-connect guidance', () => {
    const input = {
      todoist: { url: 'https://todoist.example/mcp' },
      notion: { url: 'https://notion.example/mcp' },
    };
    const log = vi.fn();
    const { filtered, removed } = filterUnhealthyServers(input, new Set(['todoist']), log);
    expect(Object.keys(filtered)).toEqual(['notion']);
    expect(removed).toEqual(['todoist']);
    expect(log.mock.calls[0][0]).toContain('[mcp-health-gate]');
    expect(log.mock.calls[0][0]).toContain('Studio → Tools');
  });

  it('accepts an array of names', () => {
    const input = { a: { url: 'https://a.example' } };
    const { removed } = filterUnhealthyServers(input, ['a']);
    expect(removed).toEqual(['a']);
  });

  it('empty/absent broken set removes nothing and logs nothing', () => {
    const input = { a: { url: 'https://a.example' } };
    const log = vi.fn();
    const { filtered, removed } = filterUnhealthyServers(input, new Set(), log);
    expect(filtered).toEqual(input);
    expect(removed).toEqual([]);
    expect(log).not.toHaveBeenCalled();
  });

  it('tolerates null input', () => {
    expect(filterUnhealthyServers(null, new Set(['x']))).toEqual({
      filtered: {},
      removed: [],
    });
  });

  it('never mutates the input map', () => {
    const input = { a: { url: 'https://a.example' } };
    const snapshot = JSON.parse(JSON.stringify(input));
    filterUnhealthyServers(input, new Set(['a']));
    expect(input).toEqual(snapshot);
  });
});

describe('filterProbeUnhealthyServers', () => {
  it('removes servers with known persisted probe failures and logs status reasons', () => {
    const input = {
      exa: { url: 'https://exa.example/mcp' },
      notion: { url: 'https://notion.example/mcp' },
      local: { command: 'node' },
    };
    const health = new Map([
      ['exa', { status: 'missing_secret', reason: 'Missing required env var reference(s).' }],
      ['notion', { status: 'healthy', reason: 'ok' }],
    ]);
    const log = vi.fn();

    const { filtered, removed } = filterProbeUnhealthyServers(input, health, log);

    expect(Object.keys(filtered).sort()).toEqual(['local', 'notion']);
    expect(removed).toEqual([
      { name: 'exa', status: 'missing_secret', reason: 'Missing required env var reference(s).' },
    ]);
    expect(log.mock.calls[0][0]).toContain('[mcp-probe-gate]');
    expect(log.mock.calls[0][0]).toContain('exa:missing_secret');
  });

  it('keeps unknown/unprobed servers for backwards compatibility', () => {
    const input = { a: { url: 'https://a.example/mcp' } };
    const { filtered, removed } = filterProbeUnhealthyServers(input, new Map());
    expect(filtered).toEqual(input);
    expect(removed).toEqual([]);
  });

  it('accepts plain object snapshots and never mutates input', () => {
    const input = {
      a: { url: 'https://a.example/mcp' },
      b: { url: 'https://b.example/mcp' },
    };
    const snapshot = JSON.parse(JSON.stringify(input));
    const { filtered, removed } = filterProbeUnhealthyServers(input, {
      a: { status: 'registered_client_required', reason: 'No DCR' },
    });
    expect(Object.keys(filtered)).toEqual(['b']);
    expect(removed[0]).toMatchObject({ name: 'a', status: 'registered_client_required' });
    expect(input).toEqual(snapshot);
  });
});

describe('estimateToolSchemaTokens', () => {
  it('returns 0 for empty/invalid input', () => {
    expect(estimateToolSchemaTokens([])).toBe(0);
    expect(estimateToolSchemaTokens(null)).toBe(0);
    expect(estimateToolSchemaTokens(undefined)).toBe(0);
  });

  it('is a deterministic positive integer for known defs (flat shape)', () => {
    const defs = [
      {
        name: 'create_task',
        description: 'Create a task in the tracker',
        inputSchema: { type: 'object', properties: { title: { type: 'string' } } },
      },
    ];
    const a = estimateToolSchemaTokens(defs);
    const b = estimateToolSchemaTokens(defs);
    expect(a).toBeGreaterThan(0);
    expect(Number.isInteger(a)).toBe(true);
    expect(a).toBe(b);
  });

  it('accepts the mcp-bridge flatten shape ({serverName, tools}) and sums across servers', () => {
    const tool = {
      name: 't',
      description: 'd',
      inputSchema: { type: 'object' },
    };
    const one = estimateToolSchemaTokens([{ serverName: 's1', tools: [tool] }]);
    const two = estimateToolSchemaTokens([
      { serverName: 's1', tools: [tool] },
      { serverName: 's2', tools: [tool] },
    ]);
    expect(one).toBeGreaterThan(0);
    expect(two).toBeGreaterThanOrEqual(one * 2 - 1); // ceil rounding tolerance
  });

  it('skips unserializable schemas without throwing', () => {
    const circular: Record<string, unknown> = { name: 'c', description: 'd' };
    circular.inputSchema = circular; // circular reference
    expect(() => estimateToolSchemaTokens([circular])).not.toThrow();
  });
});
