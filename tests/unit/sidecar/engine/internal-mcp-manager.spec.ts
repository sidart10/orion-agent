/**
 * InternalMcpManager unit tests (Phase 5 — PEX-extend-mcp-proxy-internal).
 *
 * Verifies sibling-of-ExternalMcpManager interface contract for the internal
 * SDK MCP servers (`orion`, `canvas`, `orion-tools`):
 *   - serverNames returns the seeded server names
 *   - searchTools is case-insensitive substring on name + description
 *   - describeTool yields a JSON schema with `type: 'object'` (matching
 *     bridgeMcpTools' draft-2020-12 + ensureObjectRoot output)
 *   - callTool dispatches to the captured closure handler
 *
 * Seed data is the live `extractMcpToolDefs()` output (no fixture drift) so
 * the spec also acts as a smoke test that `context_cache` is reachable
 * through the new manager surface.
 */
import { afterEach, beforeEach, describe, it, expect } from 'vitest';
import path from 'node:path';
import { z } from 'zod';
import { InternalMcpManager } from '../../../../src-tauri/sidecar/engine/internal-mcp-manager.mjs';
import * as mcpBridge from '../../../../src-tauri/sidecar/engine/mcp-bridge.mjs';
import * as policyLoader from '../../../../src-tauri/sidecar/engine/pi-sandbox/policy-loader.mjs';
import {
  createSandboxRootFixture,
  type SandboxRootFixture,
} from '../../../fixtures/sandbox-paths';

const { extractMcpToolDefs, bridgeMcpTools, MCP_ERROR_CODES } = mcpBridge as any;
const { buildPolicy } = policyLoader as any;

describe('InternalMcpManager', () => {
  it('serverNames returns the seeded internal SDK MCP server names', async () => {
    const servers = await extractMcpToolDefs({
      log: () => {},
      invoke: () => Promise.resolve([]),
      cwd: process.cwd(),
    });
    const manager = new InternalMcpManager(servers, { log: () => {} });

    const names = manager.serverNames;
    expect(names).toContain('orion');
    expect(names).toContain('canvas');
    expect(names).toContain('orion-tools');
  });

  it('searchTools("cache") finds context_cache via substring match', async () => {
    const servers = await extractMcpToolDefs({
      log: () => {},
      invoke: () => Promise.resolve([]),
      cwd: process.cwd(),
    });
    const manager = new InternalMcpManager(servers, { log: () => {} });

    const matches = manager.searchTools('cache');
    expect(matches.length).toBeGreaterThan(0);
    expect(matches.some((m) => m.name === 'context_cache')).toBe(true);
    const ctxCacheMatch = matches.find((m) => m.name === 'context_cache');
    expect(ctxCacheMatch?.server).toBe('orion-tools');
  });

  it('describeTool("context_cache") returns a JSON schema rooted at type:object', async () => {
    const servers = await extractMcpToolDefs({
      log: () => {},
      invoke: () => Promise.resolve([]),
      cwd: process.cwd(),
    });
    const manager = new InternalMcpManager(servers, { log: () => {} });

    const desc = manager.describeTool('context_cache');
    expect(desc).toBeTruthy();
    expect(desc?.server).toBe('orion-tools');
    expect(desc?.name).toBe('context_cache');
    expect((desc?.inputSchema as any)?.type).toBe('object');
  });

  it('callTool dispatches to the captured handler closure', async () => {
    let captured: unknown = null;
    const fakeServers = [
      {
        serverName: 'orion-tools',
        tools: [
          {
            name: 'context_cache',
            description: 'cache ops',
            schema: { _def: {} },
            handler: async (args: any) => {
              captured = args;
              return { content: [{ type: 'text', text: 'ok' }] };
            },
          },
        ],
      },
    ];
    const manager = new InternalMcpManager(fakeServers as any, { log: () => {} });

    const result = await manager.callTool('orion-tools', 'context_cache', { op: 'status' });
    expect(captured).toEqual({ op: 'status' });
    expect(result?.content?.[0]?.text).toBe('ok');
  });

  it('callTool returns a normalized error envelope when the handler throws', async () => {
    const fakeServers = [
      {
        serverName: 'orion-tools',
        tools: [
          {
            name: 'broken_tool',
            description: 'always throws',
            schema: null,
            handler: async () => {
              throw new Error('boom');
            },
          },
        ],
      },
    ];
    const manager = new InternalMcpManager(fakeServers as any, { log: () => {} });
    const result: any = await manager.callTool('orion-tools', 'broken_tool', {});
    expect(result?.details?.error).toBe(true);
    expect(result?.content?.[0]?.text).toMatch(/boom/);
  });

  it('callTool returns a not-found envelope for unknown server/tool', async () => {
    const manager = new InternalMcpManager([], { log: () => {} });
    const noServer = await manager.callTool('ghost', 'whatever', {});
    expect(noServer?.content?.[0]?.text).toMatch(/not available/);

    const oneServer = new InternalMcpManager(
      [{ serverName: 'orion-tools', tools: [] }] as any,
      { log: () => {} },
    );
    const noTool = await oneServer.callTool('orion-tools', 'whatever', {});
    expect(noTool?.content?.[0]?.text).toMatch(/not found/);
  });

  it('connect() is a no-op that returns connected status for known servers', async () => {
    const manager = new InternalMcpManager(
      [
        {
          serverName: 'orion-tools',
          tools: [{ name: 'a', description: 'd', schema: null, handler: async () => 'x' }],
        },
      ] as any,
      { log: () => {} },
    );
    const conn = await manager.connect('orion-tools');
    expect(conn?.status).toBe('connected');
    expect(conn?.tools?.[0]?.name).toBe('a');

    const missing = await manager.connect('does-not-exist');
    expect(missing).toBeNull();
  });

  it('findToolServer locates the owning server', async () => {
    const manager = new InternalMcpManager(
      [
        {
          serverName: 'orion',
          tools: [{ name: 'recall', description: 'recall', schema: null, handler: async () => 'r' }],
        },
        {
          serverName: 'canvas',
          tools: [{ name: 'canvas', description: 'canvas', schema: null, handler: async () => 'c' }],
        },
      ] as any,
      { log: () => {} },
    );
    expect(manager.findToolServer('recall')).toBe('orion');
    expect(manager.findToolServer('canvas')).toBe('canvas');
    expect(manager.findToolServer('nope')).toBeNull();
  });

  it('getStatus reports connected with tool counts per server', async () => {
    const manager = new InternalMcpManager(
      [
        {
          serverName: 'orion',
          tools: [
            { name: 'a', description: 'a', schema: null, handler: async () => 'a' },
            { name: 'b', description: 'b', schema: null, handler: async () => 'b' },
          ],
        },
      ] as any,
      { log: () => {} },
    );
    const status = manager.getStatus() as Record<string, { tools: number; status: string }>;
    expect(status.orion?.status).toBe('connected');
    expect(status.orion?.tools).toBe(2);
  });

  it('listTools(server) and listTools() match the seeded surface', async () => {
    const manager = new InternalMcpManager(
      [
        {
          serverName: 'orion',
          tools: [{ name: 'a', description: 'aa', schema: null, handler: async () => 'a' }],
        },
        {
          serverName: 'canvas',
          tools: [{ name: 'b', description: 'bb', schema: null, handler: async () => 'b' }],
        },
      ] as any,
      { log: () => {} },
    );
    const orion = await manager.listTools('orion');
    expect(orion).toEqual([{ name: 'a', description: 'aa' }]);
    const all = await manager.listTools();
    expect(all).toEqual([
      { server: 'orion', name: 'a', description: 'aa' },
      { server: 'canvas', name: 'b', description: 'bb' },
    ]);
  });

  it('closeAll is a safe no-op (no exceptions, returns undefined)', async () => {
    const manager = new InternalMcpManager(
      [{ serverName: 'orion', tools: [] }] as any,
      { log: () => {} },
    );
    await expect(manager.closeAll()).resolves.toBeUndefined();
  });
});

// ─── P2.3 (PLAN-mcp-dual-engine-alignment, G4): proxy-mode sandbox floor ────
//
// On OpenAI Responses routes the `mcp` proxy invokes InternalMcpManager
// .callTool directly — previously bypassing the IMPL-006 bridge-layer
// write-guard. These specs lock the shared enforceWriteSandbox guard into
// the proxy route AND assert result parity with the bridged route.
describe('InternalMcpManager — proxy-mode sandbox floor (P2.3 / G4)', () => {
  let fixture: SandboxRootFixture;
  let sandboxPolicy: any;

  beforeEach(async () => {
    fixture = await createSandboxRootFixture();
    // Same buildPolicy pattern as mcp-bridge-sandbox.spec.ts — tmp root added
    // to allowWrite; denyWrite floor is additive and unaffected.
    sandboxPolicy = buildPolicy({
      userOverride: {
        filesystem: {
          allowWrite: [fixture.root],
          allowRead: [fixture.root],
        },
      },
      enabled: true,
      fileRoot: fixture.root,
      log: () => {},
    });
  });

  afterEach(async () => {
    await fixture.cleanup();
  });

  function makeWriteFileDef(handlerCalls: { count: number }) {
    return {
      name: 'write_file',
      description: 'Write content to a file path',
      schema: z.object({ path: z.string(), content: z.string() }),
      handler: async ({ path: p, content }: { path: string; content: string }) => {
        handlerCalls.count += 1;
        return { content: [{ type: 'text', text: `Wrote ${content.length} bytes to ${p}` }] };
      },
    };
  }

  function makeManager(def: any, policy: any) {
    return new InternalMcpManager(
      [{ serverName: 'orion-tools', tools: [def] }] as any,
      { log: () => {}, sandboxPolicy: policy },
    );
  }

  it('proxied write_file to <vault>/.env → DENIED_BY_SANDBOX_FLOOR, handler never runs', async () => {
    const handlerCalls = { count: 0 };
    const manager = makeManager(makeWriteFileDef(handlerCalls), sandboxPolicy);

    const result: any = await manager.callTool('orion-tools', 'write_file', {
      path: path.join(fixture.root, '.env'),
      content: 'SECRET=1',
    });

    expect(result.details).toMatchObject({
      error: true,
      code: MCP_ERROR_CODES.DENIED_BY_SANDBOX_FLOOR,
      retryable: false,
      source: 'mcp-bridge-sandbox',
    });
    expect(handlerCalls.count).toBe(0);
  });

  it('proxied edit_file to <vault>/.env is also floor-blocked (mutator scope)', async () => {
    const handlerCalls = { count: 0 };
    const def = { ...makeWriteFileDef(handlerCalls), name: 'edit_file' };
    const manager = makeManager(def, sandboxPolicy);

    const result: any = await manager.callTool('orion-tools', 'edit_file', {
      path: path.join(fixture.root, '.env'),
      content: 'x',
    });
    expect(result.details?.code).toBe(MCP_ERROR_CODES.DENIED_BY_SANDBOX_FLOOR);
    expect(handlerCalls.count).toBe(0);
  });

  it('allowed vault path executes normally (no enforcement interference)', async () => {
    const handlerCalls = { count: 0 };
    const manager = makeManager(makeWriteFileDef(handlerCalls), sandboxPolicy);

    const result: any = await manager.callTool('orion-tools', 'write_file', {
      path: path.join(fixture.root, 'notes/legit.md'),
      content: 'legitimate edit',
    });

    expect(result.details?.error).toBeFalsy();
    expect(handlerCalls.count).toBe(1);
    expect(result.content?.[0]?.text).toContain('Wrote');
  });

  it('PARITY: proxy denial result is identical to the bridged route for the same inputs', async () => {
    const proxyCalls = { count: 0 };
    const bridgeCalls = { count: 0 };
    const proxyDef = makeWriteFileDef(proxyCalls);
    const bridgeDef = makeWriteFileDef(bridgeCalls);
    const args = { path: path.join(fixture.root, '.env'), content: 'SECRET=1' };

    // Proxy route
    const manager = makeManager(proxyDef, sandboxPolicy);
    const proxyResult = await manager.callTool('orion-tools', 'write_file', args);

    // Bridged route (same inputs, same policy)
    const [bridgedTool] = bridgeMcpTools('orion-tools', [bridgeDef], {
      log: () => {},
      sandboxPolicy,
    });
    const bridgedResult = await bridgedTool.execute('call-1', args, null, () => {}, {});

    expect(proxyResult).toEqual(bridgedResult);
    expect(proxyCalls.count).toBe(0);
    expect(bridgeCalls.count).toBe(0);
  });

  it('PARITY: proxy allow result matches the bridged route for the same inputs', async () => {
    const proxyCalls = { count: 0 };
    const bridgeCalls = { count: 0 };
    const args = {
      path: path.join(fixture.root, 'notes/parity.md'),
      content: 'same bytes',
    };

    const manager = makeManager(makeWriteFileDef(proxyCalls), sandboxPolicy);
    const proxyResult = await manager.callTool('orion-tools', 'write_file', args);

    const [bridgedTool] = bridgeMcpTools('orion-tools', [makeWriteFileDef(bridgeCalls)], {
      log: () => {},
      sandboxPolicy,
    });
    const bridgedResult = await bridgedTool.execute('call-1', args, null, () => {}, {});

    expect(proxyResult).toEqual(bridgedResult);
    expect(proxyCalls.count).toBe(1);
    expect(bridgeCalls.count).toBe(1);
  });

  it('no sandboxPolicy → passes through (cron / early-init parity with bridge WARN path)', async () => {
    const handlerCalls = { count: 0 };
    const manager = new InternalMcpManager(
      [{ serverName: 'orion-tools', tools: [makeWriteFileDef(handlerCalls)] }] as any,
      { log: () => {} }, // no sandboxPolicy
    );
    const result: any = await manager.callTool('orion-tools', 'write_file', {
      path: path.join(fixture.root, '.env'),
      content: 'x',
    });
    // Matches the bridged route's policy-absent behaviour: WARN + pass-through.
    expect(handlerCalls.count).toBe(1);
    expect(result.details?.error).toBeFalsy();
  });

  it('non-mutator orion-tools tool (read_file) is NOT sandbox-checked on the proxy route', async () => {
    const handlerCalls = { count: 0 };
    const def = {
      name: 'read_file',
      description: 'Read a file',
      schema: z.object({ path: z.string() }),
      handler: async () => {
        handlerCalls.count += 1;
        return { content: [{ type: 'text', text: 'file content' }] };
      },
    };
    const manager = makeManager(def, sandboxPolicy);
    const result: any = await manager.callTool('orion-tools', 'read_file', {
      path: path.join(fixture.root, '.env'),
    });
    expect(handlerCalls.count).toBe(1);
    expect(result.details?.error).toBeFalsy();
  });
});
