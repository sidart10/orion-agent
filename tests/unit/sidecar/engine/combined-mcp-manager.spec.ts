/**
 * CombinedMcpManager unit tests (Phase 5 — PEX-extend-mcp-proxy-internal).
 *
 * Verifies the facade-of-two-managers contract:
 *   - serverNames concatenates external first then internal
 *   - search dedups (server,name) pairs and stable-sorts the result
 *   - findToolServer / describeTool resolve external first then internal
 *   - null tolerance on either side; both null returns safe defaults
 *   - external-side throws are caught and logged, never bleed into internal
 *
 * Tests use minimal fake managers (no SDK dependency) so the spec runs
 * fast and isolates the federation logic.
 */
import { describe, it, expect, vi } from 'vitest';
import { CombinedMcpManager } from '../../../../src-tauri/sidecar/engine/combined-mcp-manager.mjs';

function makeFake(name: string, tools: Array<{ name: string; description?: string }>) {
  return {
    serverNames: [name],
    async connect(n: string) {
      if (n !== name) return null;
      return { tools, status: 'connected' };
    },
    async listTools(n?: string) {
      if (n && n !== name) return [];
      return n ? tools : tools.map((t) => ({ server: name, ...t }));
    },
    async callTool(n: string, t: string, args: any) {
      return {
        content: [{ type: 'text', text: `${n}/${t}:${JSON.stringify(args)}` }],
      };
    },
    searchTools(q: string) {
      const lc = q.toLowerCase();
      return tools
        .filter(
          (t) =>
            t.name.toLowerCase().includes(lc) ||
            (t.description || '').toLowerCase().includes(lc),
        )
        .map((t) => ({ server: name, name: t.name, description: t.description || '' }));
    },
    describeTool(t: string) {
      const tool = tools.find((x) => x.name === t);
      return tool
        ? { server: name, name: tool.name, description: tool.description || '', inputSchema: { type: 'object' } }
        : null;
    },
    findToolServer(t: string) {
      return tools.some((x) => x.name === t) ? name : null;
    },
    getStatus() {
      return { [name]: { status: 'connected', tools: tools.length } };
    },
    async closeAll() {
      /* noop */
    },
  };
}

describe('CombinedMcpManager', () => {
  it('serverNames concatenates external first then internal', () => {
    const ext = makeFake('exa', [{ name: 'web_search' }]);
    const int = makeFake('orion', [{ name: 'recall' }]);
    const combined = new CombinedMcpManager(ext as any, int as any, { log: () => {} });
    expect(combined.serverNames).toEqual(['exa', 'orion']);
  });

  it('serverNames falls through when external is null', () => {
    const int = makeFake('orion', [{ name: 'recall' }]);
    const combined = new CombinedMcpManager(null, int as any, { log: () => {} });
    expect(combined.serverNames).toEqual(['orion']);
  });

  it('serverNames falls through when internal is null', () => {
    const ext = makeFake('exa', [{ name: 'web_search' }]);
    const combined = new CombinedMcpManager(ext as any, null, { log: () => {} });
    expect(combined.serverNames).toEqual(['exa']);
  });

  it('serverNames is empty when both are null', () => {
    const combined = new CombinedMcpManager(null, null, { log: () => {} });
    expect(combined.serverNames).toEqual([]);
  });

  it('searchTools dedups (server,name) pairs and stable-sorts results', () => {
    const ext = makeFake('exa', [
      { name: 'web_search', description: 'search web' },
      { name: 'fetch_url', description: 'fetch url' },
    ]);
    const int = makeFake('orion', [
      { name: 'recall', description: 'memory recall' },
      { name: 'knowledge_search', description: 'knowledge search' },
    ]);
    const combined = new CombinedMcpManager(ext as any, int as any, { log: () => {} });
    const results = combined.searchTools('search');
    // Both ext.web_search and int.knowledge_search match
    expect(results.length).toBe(2);
    // Stable sort: server then name lexicographic
    expect(results[0].server).toBe('exa');
    expect(results[0].name).toBe('web_search');
    expect(results[1].server).toBe('orion');
    expect(results[1].name).toBe('knowledge_search');
  });

  it('searchTools dedups duplicates produced by overlapping server names', () => {
    // Same server name in both managers (pathological but possible)
    const ext = makeFake('shared', [{ name: 'tool_a', description: 'desc' }]);
    const int = makeFake('shared', [{ name: 'tool_a', description: 'desc' }]);
    const combined = new CombinedMcpManager(ext as any, int as any, { log: () => {} });
    const results = combined.searchTools('tool');
    expect(results.length).toBe(1);
    expect(results[0].server).toBe('shared');
    expect(results[0].name).toBe('tool_a');
  });

  it('findToolServer checks external first, then internal', () => {
    const ext = makeFake('exa', [{ name: 'web_search' }]);
    const int = makeFake('orion', [
      { name: 'recall' },
      { name: 'web_search' }, // collision: external should win
    ]);
    const combined = new CombinedMcpManager(ext as any, int as any, { log: () => {} });
    expect(combined.findToolServer('web_search')).toBe('exa');
    expect(combined.findToolServer('recall')).toBe('orion');
    expect(combined.findToolServer('nope')).toBeNull();
  });

  it('describeTool checks external first, then internal', () => {
    const ext = makeFake('exa', [{ name: 'web_search', description: 'ext desc' }]);
    const int = makeFake('orion', [{ name: 'web_search', description: 'int desc' }]);
    const combined = new CombinedMcpManager(ext as any, int as any, { log: () => {} });
    const desc = combined.describeTool('web_search');
    expect(desc?.server).toBe('exa');
    expect(desc?.description).toBe('ext desc');
  });

  it('callTool dispatches to the owning manager', async () => {
    const ext = makeFake('exa', [{ name: 'web_search' }]);
    const int = makeFake('orion', [{ name: 'recall' }]);
    const combined = new CombinedMcpManager(ext as any, int as any, { log: () => {} });
    const extResult = await combined.callTool('exa', 'web_search', { q: 'cats' });
    expect(extResult.content[0].text).toContain('exa/web_search');
    const intResult = await combined.callTool('orion', 'recall', { topic: 'foo' });
    expect(intResult.content[0].text).toContain('orion/recall');
  });

  it('callTool returns a not-available envelope when both managers lack the server', async () => {
    const combined = new CombinedMcpManager(null, null, { log: () => {} });
    const result = await combined.callTool('ghost', 'tool', {});
    expect(result.content[0].text).toMatch(/not available/);
  });

  it('catches and logs external-side searchTools throws without bleeding to internal', () => {
    const log = vi.fn();
    const broken = {
      serverNames: ['broken'],
      searchTools: () => {
        throw new Error('boom');
      },
    };
    const int = makeFake('orion', [{ name: 'recall', description: 'memory' }]);
    const combined = new CombinedMcpManager(broken as any, int as any, { log });
    const results = combined.searchTools('memory');
    expect(results.length).toBe(1);
    expect(results[0].server).toBe('orion');
    expect(log).toHaveBeenCalled();
  });

  it('closeAll uses Promise.allSettled (one-side rejection does not throw)', async () => {
    const ext = {
      serverNames: ['ext'],
      closeAll: async () => {
        throw new Error('boom');
      },
    };
    const int = {
      serverNames: ['int'],
      closeAll: async () => {
        /* ok */
      },
    };
    const combined = new CombinedMcpManager(ext as any, int as any, { log: () => {} });
    await expect(combined.closeAll()).resolves.toBeUndefined();
  });

  it('getStatus merges status from both managers (external first)', () => {
    const ext = makeFake('exa', [{ name: 'a' }]);
    const int = makeFake('orion', [{ name: 'b' }, { name: 'c' }]);
    const combined = new CombinedMcpManager(ext as any, int as any, { log: () => {} });
    const status = combined.getStatus() as Record<string, { tools: number; status: string }>;
    expect(status.exa?.tools).toBe(1);
    expect(status.orion?.tools).toBe(2);
  });

  it('getOAuthStatus delegates to the external manager (external-first)', () => {
    const oauthReturn = { server: 'serverX', status: 'needs_auth', lastError: 'token expired' };
    const ext = {
      serverNames: ['serverX'],
      getOAuthStatus: vi.fn((name?: string) => oauthReturn),
    };
    const int = makeFake('orion', [{ name: 'recall' }]);
    const combined = new CombinedMcpManager(ext as any, int as any, { log: () => {} });
    const result = combined.getOAuthStatus('serverX');
    expect(ext.getOAuthStatus).toHaveBeenCalledWith('serverX');
    // Returns exactly what the external manager returned (delegation).
    expect(result).toBe(oauthReturn);
  });

  it('getOAuthStatus is null-tolerant with a string arg when external is absent', () => {
    const int = makeFake('orion', [{ name: 'recall' }]);
    const combined = new CombinedMcpManager(null, int as any, { log: () => {} });
    expect(combined.getOAuthStatus('serverX')).toEqual({
      server: 'serverX',
      status: 'unknown',
      lastError: null,
    });
  });

  it('getOAuthStatus is null-tolerant with no arg when external is absent', () => {
    const combined = new CombinedMcpManager(null, null, { log: () => {} });
    expect(combined.getOAuthStatus()).toEqual({});
  });

  it('getOAuthStatus falls back to defaults when external lacks getOAuthStatus', () => {
    const ext = makeFake('exa', [{ name: 'web_search' }]); // no getOAuthStatus method
    const combined = new CombinedMcpManager(ext as any, null, { log: () => {} });
    expect(combined.getOAuthStatus('serverX')).toEqual({
      server: 'serverX',
      status: 'unknown',
      lastError: null,
    });
    expect(combined.getOAuthStatus()).toEqual({});
  });
});
