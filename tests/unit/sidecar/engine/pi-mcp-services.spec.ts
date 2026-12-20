/**
 * Tests for engine/pi-mcp-services.mjs (Spec 2 / mega-plan Task 5 Step 2) —
 * `listTools(catalog, server)` / `callTool(catalog, server, name, args)`
 * presented over the neutral catalog for the Pi side / private package.
 *
 * Contract pins:
 *   - covers internal groups (orion/canvas/orion-tools),
 *     plugin script tools, web servers, and curated external MCP;
 *   - internal calls dispatch the RAW def handler directly (no SDK objects)
 *     and normalize results exactly like the bridged route;
 *   - the orion-tools write-sandbox floor (enforceWriteSandbox) applies on
 *     this route too — denial envelopes byte-match the bridged route;
 *   - web/external servers route through the EXISTING manager — this module
 *     adds NO connect/close lifecycle of its own;
 *   - unknown servers/tools and manager-less external calls fail TYPED
 *     (McpToolError), never silently.
 */
import { describe, it, expect, vi } from 'vitest';

import {
  listMcpServers,
  listTools,
  callTool,
} from '../../../../src-tauri/sidecar/engine/pi-mcp-services.mjs';
import { McpToolError, MCP_ERROR_CODES } from '../../../../src-tauri/sidecar/engine/mcp-bridge.mjs';

const def = (name: string, handler: (args: unknown) => unknown) => ({
  name,
  description: `${name} description`,
  schema: {},
  handler,
});

function makeCatalog(overrides: Record<string, unknown> = {}) {
  return {
    internalToolGroups: new Map<string, Record<string, unknown>>([
      [
        'orion',
        {
          source: 'orion',
          version: '1.0.0',
          tools: [def('knowledge_search', async () => 'memory-hit')],
        },
      ],
      [
        'orion-tools',
        {
          source: 'orion',
          version: '1.0.0',
          tools: [def('write_file', async () => ({ ok: true }))],
        },
      ],
      [
        'plugin-toolpack',
        {
          source: 'plugin',
          tools: [def('greet', async (a: unknown) => `hi ${(a as { who: string }).who}`)],
        },
      ],
    ]),
    externalConfig: { mcpServers: { notion: { type: 'http', url: 'https://mcp.notion.com/mcp' } } },
    webServers: { exa: { command: 'node', args: ['exa-mcp-server'], env: { EXA_API_KEY: 'k' } } },
    ...overrides,
  };
}

describe('pi-mcp-services — listing', () => {
  it('listMcpServers enumerates internal groups + web + curated external servers', () => {
    const names = listMcpServers(makeCatalog());
    expect(names).toContain('orion');
    expect(names).toContain('orion-tools');
    expect(names).toContain('plugin-toolpack');
    expect(names).toContain('exa');
    expect(names).toContain('notion');
  });

  it('listTools returns the raw defs BY REFERENCE for internal/plugin groups', () => {
    const catalog = makeCatalog();
    const tools = listTools(catalog, 'orion');
    expect(tools).toBe(
      (catalog.internalToolGroups as Map<string, { tools: unknown }>).get('orion')!.tools,
    );
    const pluginTools = listTools(catalog, 'plugin-toolpack');
    expect(pluginTools[0].name).toBe('greet');
  });

  it('listTools for web/external servers routes through the provided manager; throws typed without one', async () => {
    const manager = { listTools: vi.fn(async () => [{ name: 'search' }]), callTool: vi.fn() };
    const viaManager = await listTools(makeCatalog(), 'notion', { manager });
    expect(manager.listTools).toHaveBeenCalledWith('notion');
    expect(viaManager).toEqual([{ name: 'search' }]);

    expect(() => listTools(makeCatalog(), 'exa')).toThrowError(McpToolError);
  });

  it('unknown server throws a typed McpToolError', () => {
    expect(() => listTools(makeCatalog(), 'nope')).toThrowError(McpToolError);
  });
});

describe('pi-mcp-services — callTool (internal)', () => {
  it('dispatches the raw handler and normalizes the result like the bridged route', async () => {
    const result = await callTool(makeCatalog(), 'orion', 'knowledge_search', {});
    expect(result).toEqual({ content: [{ type: 'text', text: 'memory-hit' }] });

    const pluginResult = await callTool(makeCatalog(), 'plugin-toolpack', 'greet', { who: 'sid' });
    expect(pluginResult).toEqual({ content: [{ type: 'text', text: 'hi sid' }] });
  });

  it('unknown tool on a known server fails typed', async () => {
    await expect(callTool(makeCatalog(), 'orion', 'no_such_tool', {})).rejects.toThrowError(
      McpToolError,
    );
  });

  it('handler errors normalize to the bridged-route error envelope (never an uncaught throw)', async () => {
    const catalog = makeCatalog();
    (catalog.internalToolGroups as Map<string, { tools: unknown[] }>).set('orion', {
      source: 'orion',
      version: '1.0.0',
      tools: [def('exploder', async () => Promise.reject(new Error('kaboom')))],
    } as never);
    const result = await callTool(catalog, 'orion', 'exploder', {});
    expect(result.details).toEqual({ error: true });
    expect(result.content[0].text).toContain('kaboom');
  });

  it('orion-tools file mutators run the enforceWriteSandbox floor — denial envelope, handler NOT called', async () => {
    const handler = vi.fn(async () => ({ ok: true }));
    const catalog = makeCatalog();
    (catalog.internalToolGroups as Map<string, unknown>).set('orion-tools', {
      source: 'orion',
      version: '1.0.0',
      tools: [def('write_file', handler)],
    });
    const sandboxPolicy = {
      fileRoot: '/allowed/root',
      filesystem: { denyWrite: ['/blocked'], allowWrite: ['/allowed/root'] },
    };
    const result = await callTool(
      catalog,
      'orion-tools',
      'write_file',
      { path: '/blocked/x.txt' },
      { sandboxPolicy },
    );
    expect(handler).not.toHaveBeenCalled();
    expect(result.details.error).toBe(true);
    expect(result.details.code).toBe(MCP_ERROR_CODES.DENIED_BY_SANDBOX_FLOOR);
    expect(result.details.retryable).toBe(false);
  });
});

describe('pi-mcp-services — H1 asymmetry: spawn_session never crosses the Pi surface', () => {
  /**
   * A chat depth-0 catalog is the ONE case where the neutral catalog's
   * 'orion' group legitimately contains spawn_session (H1 gate OPEN for the
   * Claude adapter) AND memory/tools.mjs's own defense-in-depth handler
   * check passes. The Pi-side service surface must still exclude it —
   * spawn_session is Claude-only; Pi has spawn_subagent.
   */
  const chatDepth0Catalog = () => {
    const spawnHandler = vi.fn(async () => 'spawned!');
    const catalog = makeCatalog({ spawnGate: true });
    (catalog.internalToolGroups as Map<string, unknown>).set('orion', {
      source: 'orion',
      version: '1.0.0',
      tools: [
        def('knowledge_search', async () => 'memory-hit'),
        def('spawn_session', spawnHandler),
      ],
    });
    return { catalog, spawnHandler };
  };

  it('listTools(catalog, "orion") on a chat depth-0 catalog EXCLUDES spawn_session', () => {
    const { catalog } = chatDepth0Catalog();
    const tools = listTools(catalog, 'orion') as Array<{ name: string }>;
    expect(tools.map((t) => t.name)).toEqual(['knowledge_search']);
    expect(tools.map((t) => t.name)).not.toContain('spawn_session');
  });

  it('listTools still returns the group array BY REFERENCE when no spawn_session is present', () => {
    const catalog = makeCatalog();
    const tools = listTools(catalog, 'orion');
    expect(tools).toBe(
      (catalog.internalToolGroups as Map<string, { tools: unknown }>).get('orion')!.tools,
    );
  });

  it('callTool(catalog, "orion", "spawn_session") on a chat depth-0 catalog rejects TYPED and never runs the handler', async () => {
    const { catalog, spawnHandler } = chatDepth0Catalog();
    await expect(callTool(catalog, 'orion', 'spawn_session', {})).rejects.toThrowError(
      McpToolError,
    );
    await expect(callTool(catalog, 'orion', 'spawn_session', {})).rejects.toMatchObject({
      code: 'spawn-session-claude-only',
      retryable: false,
    });
    expect(spawnHandler).not.toHaveBeenCalled();
    // Sibling tools on the same group keep working.
    const ok = await callTool(catalog, 'orion', 'knowledge_search', {});
    expect(ok).toEqual({ content: [{ type: 'text', text: 'memory-hit' }] });
  });
});

describe('pi-mcp-services — callTool (web/external via manager, no own lifecycle)', () => {
  it('routes through the existing manager and normalizes; never connects/closes itself', async () => {
    const manager = {
      callTool: vi.fn(async () => ({ content: [{ type: 'text', text: 'ext-ok' }] })),
      connect: vi.fn(),
      closeAll: vi.fn(),
    };
    const result = await callTool(makeCatalog(), 'notion', 'search', { q: 'x' }, { manager });
    expect(manager.callTool).toHaveBeenCalledWith('notion', 'search', { q: 'x' });
    expect(result).toEqual({ content: [{ type: 'text', text: 'ext-ok' }] });
    expect(manager.connect).not.toHaveBeenCalled();
    expect(manager.closeAll).not.toHaveBeenCalled();
  });

  it('external/web call WITHOUT a manager fails typed (no ad-hoc transport)', async () => {
    await expect(callTool(makeCatalog(), 'notion', 'search', {})).rejects.toThrowError(
      McpToolError,
    );
    await expect(callTool(makeCatalog(), 'exa', 'web_search', {})).rejects.toThrowError(
      McpToolError,
    );
  });

  it('unknown server fails typed', async () => {
    await expect(callTool(makeCatalog(), 'ghost', 'x', {})).rejects.toThrowError(McpToolError);
  });
});

// ---------------------------------------------------------------------------
// Spec 5 (M4) — host services surface with def NORMALIZATION.
//
// The @orion/pi-runtime package adapters require every internal def to
// expose a JSON-Schema `inputSchema` (a raw Zod `schema` without one fails
// the whole package load with ORION_PI_UNNORMALIZED_TOOL_DEF — the
// fail-closed backstop). Normalization lives HOST-SIDE on this seam, using
// the EXACT converter the bridged route uses (mcp-bridge::toToolSchema) so
// the package surface and the bridged surface can never disagree on a
// schema's wire shape.
// ---------------------------------------------------------------------------

import { z } from 'zod';
import { buildPiMcpServicesSurface } from '../../../../src-tauri/sidecar/engine/pi-mcp-services.mjs';
import { bridgeMcpTools } from '../../../../src-tauri/sidecar/engine/mcp-bridge.mjs';
import { createMcpProxyTool } from '../../../../src-tauri/sidecar/orion-pi-runtime/adapters/adapter-registry.mjs';

describe('pi-mcp-services — host services surface with def normalization (Spec 5 M4)', () => {
  const zodDef = () => ({
    name: 'note_add',
    description: 'add a note',
    schema: z.object({ text: z.string(), count: z.number().positive() }),
    handler: async () => 'noted',
  });

  const zodCatalog = () =>
    makeCatalog({
      internalToolGroups: new Map([
        ['orion-tools', { source: 'orion', version: '1.0.0', tools: [zodDef()] }],
      ]),
      surfaceDigest: 'surface-digest-fixture',
    });

  it('normalizes internal Zod defs to a JSON-Schema inputSchema, byte-parity with the bridged route', () => {
    const rawDef = zodDef();
    const catalog = makeCatalog({
      internalToolGroups: new Map([
        ['orion-tools', { source: 'orion', version: '1.0.0', tools: [rawDef] }],
      ]),
    });
    const surface = buildPiMcpServicesSurface(catalog, {});
    const [normalized] = surface.listTools('orion-tools') as Array<Record<string, unknown>>;
    expect(normalized.inputSchema).toBeTruthy();
    expect(normalized.name).toBe('note_add');
    // Byte-parity oracle: the bridged route's `parameters` for the SAME def.
    const [bridged] = bridgeMcpTools('orion-tools', [zodDef()], { log: vi.fn() }) as Array<
      Record<string, unknown>
    >;
    expect(JSON.stringify(normalized.inputSchema)).toBe(JSON.stringify(bridged.parameters));
    // The raw catalog def is NEVER mutated (normalized copies leave the seam).
    expect((rawDef as Record<string, unknown>).inputSchema).toBeUndefined();
  });

  it('normalized defs pass the package adapter precondition; raw Zod defs still fail closed', () => {
    const surface = buildPiMcpServicesSurface(zodCatalog(), {});
    const [normalized] = surface.listTools('orion-tools') as Array<Record<string, unknown>>;
    const services = { mcp: { callTool: vi.fn() } };
    // Normalized def → proxy tool constructs cleanly.
    expect(() => createMcpProxyTool('orion-tools', normalized, services)).not.toThrow();
    // The UN-normalized def keeps failing closed — the backstop stays.
    expect(() => createMcpProxyTool('orion-tools', zodDef(), services)).toThrowError(
      expect.objectContaining({ code: 'ORION_PI_UNNORMALIZED_TOOL_DEF' }),
    );
  });

  it('satisfies the mcp-surface adapter service contract (listServers/listTools/callTool/surfaceDigest)', async () => {
    const surface = buildPiMcpServicesSurface(zodCatalog(), {});
    expect(typeof surface.listServers).toBe('function');
    expect(typeof surface.listTools).toBe('function');
    expect(typeof surface.callTool).toBe('function');
    expect(typeof surface.surfaceDigest).toBe('function');
    expect(surface.listServers()).toContain('orion-tools');
    expect(surface.surfaceDigest()).toBe('surface-digest-fixture');
    // callTool dispatches through the shared internal dispatcher (same
    // envelopes as the direct free-function route).
    const result = await surface.callTool('orion-tools', 'note_add', { text: 'x', count: 1 });
    expect(result).toEqual({ content: [{ type: 'text', text: 'noted' }] });
  });

  it('web/external listTools passes through the manager untouched (async, no normalization)', async () => {
    const manager = {
      listTools: vi.fn(async () => [{ name: 'search', inputSchema: { type: 'object' } }]),
    };
    const surface = buildPiMcpServicesSurface(makeCatalog(), { manager });
    const defs = await surface.listTools('notion');
    expect(manager.listTools).toHaveBeenCalledWith('notion');
    expect(defs).toEqual([{ name: 'search', inputSchema: { type: 'object' } }]);
  });
});
