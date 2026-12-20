/**
 * External MCP Manager + MCP Proxy Tool Tests
 *
 * Tests for ExternalMcpManager (lazy connection manager for user-configured
 * MCP servers) and the MCP proxy tool functions (createMcpProxyTool routing).
 *
 * ExternalMcpManager tests mock @modelcontextprotocol/sdk using vi.hoisted()
 * + vi.mock() with bare specifiers — vitest.config.ts aliases the SDK to a
 * single physical copy so the mocks intercept the sidecar's imports too.
 *
 * MCP proxy tool tests use a mock manager object implementing the same
 * public interface — no SDK dependency needed.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ---------------------------------------------------------------------------
// Mock setup (hoisted) for @modelcontextprotocol/sdk
// ---------------------------------------------------------------------------

const mocks = vi.hoisted(() => {
  const mockConnect = vi.fn().mockResolvedValue(undefined);
  const mockListTools = vi.fn().mockResolvedValue({
    tools: [
      { name: 'read_file', description: 'Read a file from disk' },
      { name: 'search_code', description: 'Search code in repository' },
    ],
  });
  const mockCallTool = vi.fn().mockResolvedValue({
    content: [{ type: 'text', text: 'tool result' }],
  });
  const mockClose = vi.fn().mockResolvedValue(undefined);
  // Transport-level close mock (distinct from the client close). The connect
  // deadline path tears down the transport before the client, so tests assert
  // on this directly.
  const mockTransportClose = vi.fn().mockResolvedValue(undefined);

  // Track transport constructor calls so tests can verify which transport was
  // selected for each server-def shape (stdio / streamable-http / sse).
  const stdioCtor = vi.fn();
  const httpCtor = vi.fn();
  const sseCtor = vi.fn();

  // Phase 3a OSV malware pre-flight — mock so stdio connects never hit the real
  // OSV network. Default: allow (returns null); a test overrides it to block.
  const mockCheckPackageForMalware = vi.fn().mockResolvedValue(null);

  // Use a real class so `new Client(...)` works correctly with vitest
  class MockClient {
    connect = mockConnect;
    listTools = mockListTools;
    callTool = mockCallTool;
    close = mockClose;
    constructor() {}
  }

  class MockStdioClientTransport {
    close = mockTransportClose;
    constructor(opts: any) {
      stdioCtor(opts);
    }
  }

  class MockStreamableHTTPClientTransport {
    close = mockTransportClose;
    // OAuth-eligible HTTP transports expose finishAuth — the manager checks
    // `typeof transport.finishAuth === 'function'` before trackPendingTransport.
    finishAuth = vi.fn();
    constructor(url: any, opts?: any) {
      httpCtor(url, opts);
    }
  }

  class MockSSEClientTransport {
    close = mockTransportClose;
    constructor(url: any, opts?: any) {
      sseCtor(url, opts);
    }
  }

  const clientFactory = () => ({ Client: MockClient });
  const stdioFactory = () => ({ StdioClientTransport: MockStdioClientTransport });
  const httpFactory = () => ({ StreamableHTTPClientTransport: MockStreamableHTTPClientTransport });
  const sseFactory = () => ({ SSEClientTransport: MockSSEClientTransport });

  // VAL-002: capture OrionOAuthProvider constructor args so tests can assert
  // which `emit` was wired into the provider (#getOAuthProvider forwarding).
  const providerCtor = vi.fn();
  class MockOrionOAuthProvider {
    constructor(opts: any) {
      providerCtor(opts);
    }
    setVaultRoot() {}
  }
  const oauthProviderFactory = () => ({ OrionOAuthProvider: MockOrionOAuthProvider });

  const osvFactory = () => ({
    checkPackageForMalware: mockCheckPackageForMalware,
    _resetOsvCacheForTests: vi.fn(),
  });

  return {
    mockConnect,
    mockListTools,
    mockCallTool,
    mockClose,
    mockTransportClose,
    stdioCtor,
    httpCtor,
    sseCtor,
    clientFactory,
    stdioFactory,
    httpFactory,
    sseFactory,
    providerCtor,
    oauthProviderFactory,
    mockCheckPackageForMalware,
    osvFactory,
  };
});

// Bare specifiers suffice: vitest.config.ts aliases @modelcontextprotocol/sdk
// subpaths (and the pi packages below) to a single physical copy, so test-side
// and sidecar-side resolution share one module id regardless of checkout
// location or node_modules provenance.
vi.mock('@modelcontextprotocol/sdk/client/index.js', mocks.clientFactory);
vi.mock('@modelcontextprotocol/sdk/client/stdio.js', mocks.stdioFactory);
vi.mock('@modelcontextprotocol/sdk/client/streamableHttp.js', mocks.httpFactory);
vi.mock('@modelcontextprotocol/sdk/client/sse.js', mocks.sseFactory);

// VAL-002: mock OrionOAuthProvider (dynamically imported by #getOAuthProvider)
// so we can capture the emit wired into the provider. The test-relative
// specifier resolves to the same file the manager's dynamic import does.
vi.mock(
  '../../../../src-tauri/sidecar/engine/mcp-oauth/orion-oauth-provider.mjs',
  mocks.oauthProviderFactory,
);

// Phase 3a OSV malware pre-flight — mock so stdio connects don't hit api.osv.dev.
vi.mock('../../../../src-tauri/sidecar/engine/osv-malware-check.mjs', mocks.osvFactory);

// pi-tools.mjs transitively imports pi-subagent-runner.mjs which imports Pi SDKs.
// Mock those to prevent import errors (same as pi-subagent-runner.spec.ts).
vi.mock('@earendil-works/pi-ai/compat', () => ({
  getModel: vi.fn().mockReturnValue({ provider: 'openrouter', modelId: 'test' }),
}));
vi.mock('@earendil-works/pi-coding-agent', () => ({
  createAgentSession: vi.fn(),
  codingTools: [],
  SessionManager: { inMemory: vi.fn().mockReturnValue({}) },
}));

// Import after mocks are registered
import { ExternalMcpManager } from '../../../../src-tauri/sidecar/engine/external-mcp-manager.mjs';
import { createOrionTools } from '../../../../src-tauri/sidecar/engine/pi-tools.mjs';
import { McpToolError } from '../../../../src-tauri/sidecar/engine/mcp-bridge.mjs';

// --- Helpers ---

function makeManager(servers?: Record<string, any>) {
  return new (ExternalMcpManager as any)(
    servers ?? {
      filesystem: { command: 'npx', args: ['-y', '@mcp/filesystem'] },
      github: { command: 'npx', args: ['-y', '@mcp/github'], env: { GITHUB_TOKEN: 'tok' } },
    },
    { log: vi.fn() },
  );
}

// =============================================================================
// ExternalMcpManager
// =============================================================================

describe('ExternalMcpManager', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Reset mocks to defaults
    mocks.mockConnect.mockResolvedValue(undefined);
    mocks.mockListTools.mockResolvedValue({
      tools: [
        { name: 'read_file', description: 'Read a file from disk' },
        { name: 'search_code', description: 'Search code in repository' },
      ],
    });
    mocks.mockCallTool.mockResolvedValue({
      content: [{ type: 'text', text: 'tool result' }],
    });
    mocks.mockClose.mockResolvedValue(undefined);
    mocks.mockTransportClose.mockResolvedValue(undefined);
    mocks.providerCtor.mockReset();
    mocks.mockCheckPackageForMalware.mockReset();
    mocks.mockCheckPackageForMalware.mockResolvedValue(null); // default: allow
  });

  // ---------------------------------------------------------------------------
  // Constructor / serverNames
  // ---------------------------------------------------------------------------

  describe('constructor', () => {
    it('serverNames returns configured server names', () => {
      const mgr = makeManager();
      expect(mgr.serverNames).toEqual(['filesystem', 'github']);
    });

    it('serverNames returns empty array for empty config', () => {
      const mgr = makeManager({});
      expect(mgr.serverNames).toEqual([]);
    });
  });

  // ---------------------------------------------------------------------------
  // connect()
  // ---------------------------------------------------------------------------

  describe('connect', () => {
    it('returns connection with tools on success', async () => {
      const mgr = makeManager();
      const conn = await mgr.connect('filesystem');

      expect(conn).not.toBeNull();
      expect(conn.status).toBe('connected');
      expect(conn.tools).toHaveLength(2);
      expect(conn.tools[0].name).toBe('read_file');
    });

    it('returns null for unknown server name', async () => {
      const mgr = makeManager();
      const conn = await mgr.connect('nonexistent');
      expect(conn).toBeNull();
    });

    it('blocks a stdio server with a confirmed OSV malware advisory (no transport spawned)', async () => {
      // Phase 3a OSV pre-flight: a confirmed MAL-* advisory blocks the spawn.
      mocks.mockCheckPackageForMalware.mockResolvedValue({
        blocked: true,
        ids: ['MAL-2024-0001'],
        message: 'Package "@mcp/filesystem" (npm) has known malware advisories: MAL-2024-0001.',
      });
      const mgr = makeManager();
      const conn = await mgr.connect('filesystem');
      expect(conn).toBeNull();
      // The check ran with the server's command/args, and NO transport spawned.
      expect(mocks.mockCheckPackageForMalware).toHaveBeenCalledWith('npx', [
        '-y',
        '@mcp/filesystem',
      ]);
      expect(mocks.stdioCtor).not.toHaveBeenCalled();
    });

    it('returns null within failure backoff window', async () => {
      // Make first connect fail
      mocks.mockConnect.mockRejectedValueOnce(new Error('Connection refused'));

      const mgr = makeManager();
      const first = await mgr.connect('filesystem');
      expect(first).toBeNull();

      // Immediate retry should be blocked by backoff
      mocks.mockConnect.mockResolvedValue(undefined);
      const second = await mgr.connect('filesystem');
      expect(second).toBeNull();
    });

    it('deduplicates concurrent connect() calls', async () => {
      // Slow connect that we control
      let resolveConnect: () => void;
      mocks.mockConnect.mockImplementation(
        () =>
          new Promise<void>((r) => {
            resolveConnect = r;
          }),
      );

      const mgr = makeManager();
      const p1 = mgr.connect('filesystem');
      const p2 = mgr.connect('filesystem');

      // The Phase 3a OSV malware pre-flight awaits BEFORE client.connect(), so
      // flush pending microtasks to ensure mockConnect has assigned
      // resolveConnect before we resolve it (dedup itself is unaffected).
      await new Promise((r) => setTimeout(r, 0));
      resolveConnect!();

      const [conn1, conn2] = await Promise.all([p1, p2]);
      // Both callers get the same connection object
      expect(conn1).toBe(conn2);
    });

    it('reuses existing connection if status is connected', async () => {
      const mgr = makeManager();
      const first = await mgr.connect('filesystem');
      const second = await mgr.connect('filesystem');

      // Same object reference
      expect(first).toBe(second);
    });

    it('skips servers without command or url (unsupported config)', async () => {
      const log = vi.fn();
      const mgr = new (ExternalMcpManager as any)({ weird: { foo: 'bar' } as any }, { log });

      const conn = await mgr.connect('weird');
      expect(conn).toBeNull();
      // No transport constructor should fire for an unconfigured server.
      expect(mocks.stdioCtor).not.toHaveBeenCalled();
      expect(mocks.httpCtor).not.toHaveBeenCalled();
      expect(mocks.sseCtor).not.toHaveBeenCalled();
      // Descriptive log fired (does not crash).
      expect(log).toHaveBeenCalled();
      const messages = log.mock.calls.map((c: any[]) => String(c[0])).join('\n');
      expect(messages).toMatch(/neither command nor url/i);
    });
  });

  // ---------------------------------------------------------------------------
  // mcpToolsDiscovered emit (P5.2 G8 — discovery → seed pipeline)
  // ---------------------------------------------------------------------------

  describe('mcpToolsDiscovered emit (P5.2 G8)', () => {
    it('emits mcpToolsDiscovered with tool names after a successful listTools discovery', async () => {
      const emit = vi.fn();
      const mgr = new (ExternalMcpManager as any)(
        { filesystem: { command: 'npx', args: ['-y', '@mcp/filesystem'] } },
        { log: vi.fn(), emit },
      );
      const conn = await mgr.connect('filesystem');
      expect(conn).not.toBeNull();
      const calls = emit.mock.calls.filter(([e]: any[]) => e?.type === 'mcpToolsDiscovered');
      expect(calls).toHaveLength(1);
      expect(calls[0][0]).toEqual({
        type: 'mcpToolsDiscovered',
        server: 'filesystem',
        tools: ['read_file', 'search_code'],
      });
    });

    it('does NOT emit mcpToolsDiscovered when connect fails', async () => {
      mocks.mockConnect.mockRejectedValueOnce(new Error('Connection refused'));
      const emit = vi.fn();
      const mgr = new (ExternalMcpManager as any)(
        { filesystem: { command: 'npx', args: [] } },
        { log: vi.fn(), emit },
      );
      const conn = await mgr.connect('filesystem');
      expect(conn).toBeNull();
      expect(emit.mock.calls.some(([e]: any[]) => e?.type === 'mcpToolsDiscovered')).toBe(false);
    });

    it('emits once per fresh discovery — cached connect/listTools reuse does not re-emit', async () => {
      const emit = vi.fn();
      const mgr = new (ExternalMcpManager as any)(
        { filesystem: { command: 'npx', args: [] } },
        { log: vi.fn(), emit },
      );
      await mgr.connect('filesystem');
      await mgr.connect('filesystem'); // cached connection reuse
      await mgr.listTools('filesystem'); // public listTools — lazy-connects to the cached conn
      const calls = emit.mock.calls.filter(([e]: any[]) => e?.type === 'mcpToolsDiscovered');
      expect(calls).toHaveLength(1);
    });

    it('filters non-string/empty tool names from the emit payload', async () => {
      mocks.mockListTools.mockResolvedValueOnce({
        tools: [{ name: 'good_tool' }, { name: '' }, { name: 42 }, {}],
      });
      const emit = vi.fn();
      const mgr = new (ExternalMcpManager as any)(
        { filesystem: { command: 'npx', args: [] } },
        { log: vi.fn(), emit },
      );
      await mgr.connect('filesystem');
      const call = emit.mock.calls.find(([e]: any[]) => e?.type === 'mcpToolsDiscovered');
      expect(call).toBeDefined();
      expect(call![0].tools).toEqual(['good_tool']);
    });
  });

  // ---------------------------------------------------------------------------
  // Transport selection (IMPL-001)
  // ---------------------------------------------------------------------------

  describe('transport selection', () => {
    it('uses StdioClientTransport when def.command is set', async () => {
      const mgr = makeManager({
        fs: { command: 'npx', args: ['-y', '@mcp/filesystem'] },
      });
      const conn = await mgr.connect('fs');

      expect(conn).not.toBeNull();
      expect(conn.status).toBe('connected');
      expect(mocks.stdioCtor).toHaveBeenCalledTimes(1);
      expect(mocks.httpCtor).not.toHaveBeenCalled();
      expect(mocks.sseCtor).not.toHaveBeenCalled();
      // Stdio receives the spawn options object
      const opts = mocks.stdioCtor.mock.calls[0][0];
      expect(opts.command).toBe('npx');
      expect(opts.args).toEqual(['-y', '@mcp/filesystem']);
    });

    it('uses StreamableHTTPClientTransport when def.url is set (default)', async () => {
      const mgr = makeManager({
        api: { url: 'https://example.com/mcp' },
      });
      const conn = await mgr.connect('api');

      expect(conn).not.toBeNull();
      expect(conn.status).toBe('connected');
      expect(mocks.httpCtor).toHaveBeenCalledTimes(1);
      expect(mocks.sseCtor).not.toHaveBeenCalled();
      expect(mocks.stdioCtor).not.toHaveBeenCalled();
      // First arg is a URL instance pointing at the configured endpoint
      const url = mocks.httpCtor.mock.calls[0][0];
      expect(url).toBeInstanceOf(URL);
      expect(url.href).toBe('https://example.com/mcp');
    });

    it('uses StreamableHTTPClientTransport when def.type === "http"', async () => {
      const mgr = makeManager({
        api: { type: 'http', url: 'https://example.com/mcp' },
      });
      await mgr.connect('api');

      expect(mocks.httpCtor).toHaveBeenCalledTimes(1);
      expect(mocks.sseCtor).not.toHaveBeenCalled();
    });

    it('uses SSEClientTransport when def.transport === "sse"', async () => {
      const mgr = makeManager({
        legacy: { url: 'https://legacy.example.com/sse', transport: 'sse' },
      });
      const conn = await mgr.connect('legacy');

      expect(conn).not.toBeNull();
      expect(conn.status).toBe('connected');
      expect(mocks.sseCtor).toHaveBeenCalledTimes(1);
      expect(mocks.httpCtor).not.toHaveBeenCalled();
      expect(mocks.stdioCtor).not.toHaveBeenCalled();
      const url = mocks.sseCtor.mock.calls[0][0];
      expect(url).toBeInstanceOf(URL);
      expect(url.href).toBe('https://legacy.example.com/sse');
    });

    it('uses SSEClientTransport when def.type === "sse"', async () => {
      const mgr = makeManager({
        legacy: { url: 'https://legacy.example.com/sse', type: 'sse' },
      });
      await mgr.connect('legacy');

      expect(mocks.sseCtor).toHaveBeenCalledTimes(1);
      expect(mocks.httpCtor).not.toHaveBeenCalled();
    });

    it('returns null and logs descriptive error for invalid url', async () => {
      const log = vi.fn();
      const mgr = new (ExternalMcpManager as any)({ broken: { url: 'not-a-url' } as any }, { log });

      const conn = await mgr.connect('broken');
      expect(conn).toBeNull();
      expect(mocks.httpCtor).not.toHaveBeenCalled();
      expect(mocks.sseCtor).not.toHaveBeenCalled();
      const messages = log.mock.calls.map((c: any[]) => String(c[0])).join('\n');
      expect(messages).toMatch(/invalid url/i);
    });
  });

  // ---------------------------------------------------------------------------
  // Static header forwarding (P1.3 — G6/G9)
  //
  // def.headers (already env-expanded by loadMcpConfig) must reach the HTTP
  // transports: requestInit.headers on both, plus the eventSourceInit
  // custom-fetch arrangement on SSE so the GET event stream carries them too.
  // ---------------------------------------------------------------------------

  describe('static header forwarding (P1.3 G6/G9)', () => {
    // Singleton mock whose registerProvider INVOKES the factory so the mocked
    // OrionOAuthProvider is actually constructed — drives the
    // authProvider+headers coexistence branch (same shape as the VAL-002
    // forwarding singleton below).
    const makeForwardingSingleton = () => ({
      registerProvider: vi.fn(async (_name: string, factory: any) =>
        factory({
          serverName: _name,
          vaultRoot: '/tmp/p13-vault',
          registerState: () => undefined,
          emit: vi.fn(),
        }),
      ),
      trackPendingTransport: () => undefined,
      clearPendingTransport: () => undefined,
    });

    it('HTTP def with headers → ctor receives requestInit.headers (no authProvider)', async () => {
      const log = vi.fn();
      const mgr = new (ExternalMcpManager as any)(
        { api: { url: 'https://example.com/mcp', headers: { Authorization: 'Bearer tok-123' } } },
        { log },
      );
      const conn = await mgr.connect('api');

      expect(conn).not.toBeNull();
      expect(mocks.httpCtor).toHaveBeenCalledTimes(1);
      const opts = mocks.httpCtor.mock.calls[0][1];
      expect(opts.requestInit).toEqual({ headers: { Authorization: 'Bearer tok-123' } });
      expect(opts.authProvider).toBeUndefined();
      // Header VALUES must never be logged (credentials).
      const logged = log.mock.calls.map((c: any[]) => String(c[0])).join('\n');
      expect(logged).not.toContain('tok-123');
    });

    it('HTTP def with headers AND authProvider → ctor receives BOTH options', async () => {
      const mgr = new (ExternalMcpManager as any)(
        {
          api: {
            url: 'https://example.com/mcp',
            auth: 'oauth',
            headers: { 'X-Api-Key': 'key-456' },
          },
        },
        { log: vi.fn(), emit: vi.fn(), oauthSingleton: makeForwardingSingleton() },
      );
      await mgr.connect('api');

      expect(mocks.httpCtor).toHaveBeenCalledTimes(1);
      const opts = mocks.httpCtor.mock.calls[0][1];
      expect(opts.authProvider).toBeTruthy();
      expect(opts.requestInit).toEqual({ headers: { 'X-Api-Key': 'key-456' } });
    });

    it('SSE def with headers → ctor receives requestInit.headers + eventSourceInit custom fetch', async () => {
      const mgr = makeManager({
        legacy: {
          url: 'https://legacy.example.com/sse',
          type: 'sse',
          headers: { Authorization: 'Bearer sse-tok' },
        },
      });
      await mgr.connect('legacy');

      expect(mocks.sseCtor).toHaveBeenCalledTimes(1);
      const opts = mocks.sseCtor.mock.calls[0][1];
      expect(opts.requestInit).toEqual({ headers: { Authorization: 'Bearer sse-tok' } });
      // The GET event stream needs the eventSourceInit custom-fetch
      // arrangement — requestInit alone does not cover it.
      expect(typeof opts.eventSourceInit?.fetch).toBe('function');
    });

    it('SSE eventSourceInit.fetch merges static headers into the outgoing request', async () => {
      const mgr = makeManager({
        legacy: {
          url: 'https://legacy.example.com/sse',
          transport: 'sse',
          headers: { Authorization: 'Bearer sse-tok-789' },
        },
      });
      await mgr.connect('legacy');

      const opts = mocks.sseCtor.mock.calls[0][1];
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('ok') as any);
      try {
        await opts.eventSourceInit.fetch('https://legacy.example.com/sse', {
          method: 'GET',
          headers: { Accept: 'text/event-stream' },
        });
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        const init = fetchSpy.mock.calls[0][1] as RequestInit;
        const headers = init.headers as Headers;
        expect(headers.get('Authorization')).toBe('Bearer sse-tok-789');
        // Existing init headers are preserved, not clobbered.
        expect(headers.get('Accept')).toBe('text/event-stream');
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it('HTTP def WITHOUT headers → ctor options unchanged (no empty requestInit)', async () => {
      const mgr = makeManager({ api: { url: 'https://example.com/mcp' } });
      await mgr.connect('api');

      expect(mocks.httpCtor).toHaveBeenCalledTimes(1);
      expect(mocks.httpCtor.mock.calls[0][1]).toBeUndefined();
    });

    it('HTTP def with authProvider but no headers → options carry ONLY authProvider', async () => {
      const mgr = new (ExternalMcpManager as any)(
        { api: { url: 'https://example.com/mcp', auth: 'oauth' } },
        { log: vi.fn(), emit: vi.fn(), oauthSingleton: makeForwardingSingleton() },
      );
      await mgr.connect('api');

      expect(mocks.httpCtor).toHaveBeenCalledTimes(1);
      const opts = mocks.httpCtor.mock.calls[0][1];
      expect(opts.authProvider).toBeTruthy();
      expect(opts.requestInit).toBeUndefined();
    });

    it('SSE def WITHOUT headers → ctor options unchanged', async () => {
      const mgr = makeManager({
        legacy: { url: 'https://legacy.example.com/sse', type: 'sse' },
      });
      await mgr.connect('legacy');

      expect(mocks.sseCtor).toHaveBeenCalledTimes(1);
      expect(mocks.sseCtor.mock.calls[0][1]).toBeUndefined();
    });

    it('def with EMPTY headers object → treated as no headers', async () => {
      const mgr = makeManager({
        api: { url: 'https://example.com/mcp', headers: {} },
        legacy: { url: 'https://legacy.example.com/sse', type: 'sse', headers: {} },
      });
      await mgr.connect('api');
      await mgr.connect('legacy');

      expect(mocks.httpCtor.mock.calls[0][1]).toBeUndefined();
      expect(mocks.sseCtor.mock.calls[0][1]).toBeUndefined();
    });
  });

  // ---------------------------------------------------------------------------
  // SSE OAuth parity — SSE carries the authProvider (P1a, 2026-06-14)
  //
  // As of P1a the SSE branch in #doConnect FORWARDS the OAuth authProvider to
  // SSEClientTransport, mirroring the Streamable HTTP branch. The MCP SDK's
  // SSEClientTransport accepts `authProvider` + has finishAuth, so the
  // 401→browser→token flow works on SSE too. This reverses the old "SSE drops
  // authProvider" design (it was a legacy omission, not a hard constraint), so
  // an sse+oauth server (e.g. make, whose GET /sse returns 401) authenticates
  // on Pi as well as Claude. These tests fence the NEW contract so a refactor
  // can't silently re-drop the provider.
  // ---------------------------------------------------------------------------

  describe('SSE OAuth parity — authProvider forwarded (P1a)', () => {
    // Forwarding singleton: registerProvider INVOKES the factory so an OAuth
    // provider exists for an oauth-eligible def (the SSE branch now forwards it).
    const makeForwardingSingleton = () => ({
      registerProvider: vi.fn(async (_name: string, factory: any) =>
        factory({
          serverName: _name,
          vaultRoot: '/tmp/p1a-vault',
          registerState: () => undefined,
          emit: vi.fn(),
        }),
      ),
      trackPendingTransport: () => undefined,
      clearPendingTransport: () => undefined,
    });

    it('oauth-marked SSE def (no headers) → SSE ctor receives the OAuth authProvider', async () => {
      const mgr = new (ExternalMcpManager as any)(
        { legacy: { url: 'https://legacy.example.com/sse', type: 'sse', auth: 'oauth' } },
        { log: vi.fn(), emit: vi.fn(), oauthSingleton: makeForwardingSingleton() },
      );
      const conn = await mgr.connect('legacy');

      expect(conn).not.toBeNull();
      expect(mocks.sseCtor).toHaveBeenCalledTimes(1);
      expect(mocks.httpCtor).not.toHaveBeenCalled();
      // P1a: the OAuth provider IS now forwarded to the SSE transport.
      const opts = mocks.sseCtor.mock.calls[0][1];
      expect(opts).toBeTruthy();
      expect(opts.authProvider).toBeTruthy();
      // No static headers on this def → no requestInit.
      expect(opts.requestInit).toBeUndefined();
    });

    it('oauth-marked SSE def WITH headers → options carry authProvider + requestInit/eventSourceInit', async () => {
      const mgr = new (ExternalMcpManager as any)(
        {
          legacy: {
            url: 'https://legacy.example.com/sse',
            transport: 'sse',
            auth: 'oauth',
            headers: { 'X-Api-Key': 'key-p1a' },
          },
        },
        { log: vi.fn(), emit: vi.fn(), oauthSingleton: makeForwardingSingleton() },
      );
      await mgr.connect('legacy');

      expect(mocks.sseCtor).toHaveBeenCalledTimes(1);
      const opts = mocks.sseCtor.mock.calls[0][1];
      expect(opts.authProvider).toBeTruthy();
      expect(opts.requestInit).toEqual({ headers: { 'X-Api-Key': 'key-p1a' } });
      expect(typeof opts.eventSourceInit?.fetch).toBe('function');
    });
  });

  // ---------------------------------------------------------------------------
  // callTool()
  // ---------------------------------------------------------------------------

  describe('callTool', () => {
    it('calls client.callTool with correct name and arguments', async () => {
      const mgr = makeManager();
      await mgr.connect('filesystem');

      await mgr.callTool('filesystem', 'read_file', { path: '/tmp/test' });

      expect(mocks.mockCallTool).toHaveBeenCalledWith({
        name: 'read_file',
        arguments: { path: '/tmp/test' },
      });
    });

    it('lazy-connects if server not yet connected', async () => {
      const mgr = makeManager();
      // Don't connect first — callTool should auto-connect
      const result = await mgr.callTool('filesystem', 'read_file', {});

      expect(result.content[0].text).toBe('tool result');
    });

    it('throws McpToolError if server unavailable (G1)', async () => {
      mocks.mockConnect.mockRejectedValue(new Error('spawn ENOENT'));

      const mgr = makeManager();

      await expect(() => mgr.callTool('filesystem', 'read_file', {})).rejects.toThrow(McpToolError);
      await expect(() => mgr.callTool('filesystem', 'read_file', {})).rejects.toMatchObject({
        code: 'SERVER_UNAVAILABLE',
        retryable: true,
        source: 'external-mcp',
      });
    });

    it('throws McpToolError on tool call failure (G1)', async () => {
      const mgr = makeManager();
      await mgr.connect('filesystem');

      mocks.mockCallTool.mockRejectedValue(new Error('Tool crashed'));

      await expect(() => mgr.callTool('filesystem', 'read_file', {})).rejects.toThrow(McpToolError);
      await expect(() => mgr.callTool('filesystem', 'read_file', {})).rejects.toMatchObject({
        source: 'external-mcp',
        retryable: false,
        cause: expect.any(Error),
      });
    });
  });

  // ---------------------------------------------------------------------------
  // searchTools()
  // ---------------------------------------------------------------------------

  describe('searchTools', () => {
    it('finds tools by name match (case-insensitive)', async () => {
      const mgr = makeManager();
      await mgr.connect('filesystem');

      const results = mgr.searchTools('READ');
      expect(results).toHaveLength(1);
      expect(results[0].name).toBe('read_file');
      expect(results[0].server).toBe('filesystem');
    });

    it('finds tools by description match', async () => {
      const mgr = makeManager();
      await mgr.connect('filesystem');

      const results = mgr.searchTools('repository');
      expect(results).toHaveLength(1);
      expect(results[0].name).toBe('search_code');
    });

    it('returns empty array when no matches', async () => {
      const mgr = makeManager();
      await mgr.connect('filesystem');

      const results = mgr.searchTools('zzz_no_match');
      expect(results).toEqual([]);
    });

    it('only searches connected servers', () => {
      const mgr = makeManager();
      // Don't connect either server
      const results = mgr.searchTools('read');
      expect(results).toEqual([]);
    });
  });

  // ---------------------------------------------------------------------------
  // describeTool()
  // ---------------------------------------------------------------------------

  describe('describeTool', () => {
    it('returns tool with server name when found', async () => {
      const mgr = makeManager();
      await mgr.connect('filesystem');

      const info = mgr.describeTool('read_file');
      expect(info).not.toBeNull();
      expect(info.name).toBe('read_file');
      expect(info.server).toBe('filesystem');
      expect(info.description).toBe('Read a file from disk');
    });

    it('returns null when tool not found', async () => {
      const mgr = makeManager();
      await mgr.connect('filesystem');

      const info = mgr.describeTool('nonexistent_tool');
      expect(info).toBeNull();
    });
  });

  // ---------------------------------------------------------------------------
  // findToolServer()
  // ---------------------------------------------------------------------------

  describe('findToolServer', () => {
    it('returns server name when tool found', async () => {
      const mgr = makeManager();
      await mgr.connect('filesystem');

      const server = mgr.findToolServer('read_file');
      expect(server).toBe('filesystem');
    });

    it('returns null when tool not found', async () => {
      const mgr = makeManager();
      await mgr.connect('filesystem');

      const server = mgr.findToolServer('nonexistent');
      expect(server).toBeNull();
    });
  });

  // ---------------------------------------------------------------------------
  // closeAll()
  // ---------------------------------------------------------------------------

  describe('closeAll', () => {
    it('closes all connections', async () => {
      const mgr = makeManager();
      await mgr.connect('filesystem');
      await mgr.connect('github');

      await mgr.closeAll();

      // After closeAll, getStatus should show not_connected
      const status = mgr.getStatus();
      expect(status.filesystem.status).toBe('not_connected');
      expect(status.github.status).toBe('not_connected');
    });

    it('handles close errors gracefully (no throw)', async () => {
      const mgr = makeManager();
      await mgr.connect('filesystem');

      mocks.mockClose.mockRejectedValueOnce(new Error('close failed'));

      // Should not throw
      await expect(mgr.closeAll()).resolves.not.toThrow();
    });

    it('clears internal maps (search returns empty)', async () => {
      const mgr = makeManager();
      await mgr.connect('filesystem');
      await mgr.closeAll();

      // After clear, search on disconnected should return empty
      const results = mgr.searchTools('read');
      expect(results).toEqual([]);
    });
  });

  // ---------------------------------------------------------------------------
  // getStatus()
  // ---------------------------------------------------------------------------

  describe('getStatus', () => {
    it('returns status for all configured servers', () => {
      const mgr = makeManager();
      const status = mgr.getStatus();

      expect(Object.keys(status)).toEqual(['filesystem', 'github']);
    });

    it('shows not_connected for unconnected servers', () => {
      const mgr = makeManager();
      const status = mgr.getStatus();

      expect(status.filesystem.status).toBe('not_connected');
      expect(status.filesystem.tools).toBe(0);
    });

    it('shows connected with tool count for connected servers', async () => {
      const mgr = makeManager();
      await mgr.connect('filesystem');

      const status = mgr.getStatus();
      expect(status.filesystem.status).toBe('connected');
      expect(status.filesystem.tools).toBe(2);
      expect(status.filesystem.idle).toBeDefined();
    });
  });

  // ---------------------------------------------------------------------------
  // IMPL-005 P0-13 — getOAuthStatus + server-scoped events
  //
  // The OAuthSingleton emits mcpOAuthSuccess / mcpOAuthError on its own (with
  // server-scoped payloads — verified by oauth-singleton.spec.ts). The manager
  // additionally tracks per-server status for Settings UI and emits
  // mcpOAuthError { code: 'needs_reauth' } when an UnauthorizedError surfaces
  // on a server that was previously connected (refresh-token failure path).
  // ---------------------------------------------------------------------------

  describe('getOAuthStatus + needs_reauth (P0-11/P0-13)', () => {
    it('returns "unknown" status for servers never attempted', () => {
      const mgr = makeManager({
        oauth_server: { url: 'https://api.example.com', auth: 'oauth' },
      });
      expect(mgr.getOAuthStatus('oauth_server')).toEqual({
        server: 'oauth_server',
        status: 'unknown',
        lastError: null,
      });
    });

    it('returns "connected" status for OAuth server after successful connect', async () => {
      const mgr = new (ExternalMcpManager as any)(
        { oauth_server: { url: 'https://api.example.com', auth: 'oauth' } },
        {
          log: vi.fn(),
          oauthSingleton: {
            registerProvider: async () => ({
              setVaultRoot: () => undefined,
            }),
            trackPendingTransport: () => undefined,
            clearPendingTransport: () => undefined,
          },
        },
      );

      await mgr.connect('oauth_server');

      expect(mgr.getOAuthStatus('oauth_server')).toEqual({
        server: 'oauth_server',
        status: 'connected',
        lastError: null,
      });
    });

    it('emits mcpOAuthError { code: "needs_reauth" } when refresh fails after a prior success', async () => {
      const emit = vi.fn();
      const mgr = new (ExternalMcpManager as any)(
        { oauth_server: { url: 'https://api.example.com', auth: 'oauth' } },
        {
          log: vi.fn(),
          emit,
          oauthSingleton: {
            registerProvider: async () => ({
              setVaultRoot: () => undefined,
            }),
            trackPendingTransport: () => undefined,
            clearPendingTransport: () => undefined,
          },
        },
      );

      // First connect succeeds → status 'connected'
      await mgr.connect('oauth_server');
      expect(mgr.getOAuthStatus('oauth_server').status).toBe('connected');
      // Drop cached connection so the next call goes through #doConnect again.
      // (closeAll is heavy; just clear the connection map directly via reset hook.)
      // Simulate post-success refresh failure on next attempt.
      const unauthorizedErr = Object.assign(new Error('refresh failed'), {
        name: 'UnauthorizedError',
      });
      mocks.mockConnect.mockRejectedValueOnce(unauthorizedErr);

      // Force re-connect path: clear the connections map by closing.
      await mgr.closeAll();

      // Re-attempt — UnauthorizedError surfaces → manager classifies as
      // refresh-failure and emits needs_reauth (because previous status was 'connected').
      await mgr.connect('oauth_server');

      expect(emit).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'mcpOAuthError',
          server: 'oauth_server',
          code: 'needs_reauth',
        }),
      );
      expect(mgr.getOAuthStatus('oauth_server').status).toBe('needs_auth');
    });

    it('emits "authenticating" status (NOT needs_reauth) on first-time UnauthorizedError', async () => {
      const emit = vi.fn();
      const mgr = new (ExternalMcpManager as any)(
        { oauth_server: { url: 'https://api.example.com', auth: 'oauth' } },
        {
          log: vi.fn(),
          emit,
          oauthSingleton: {
            registerProvider: async () => ({
              setVaultRoot: () => undefined,
            }),
            trackPendingTransport: () => undefined,
            clearPendingTransport: () => undefined,
          },
        },
      );

      // First call sees UnauthorizedError → SDK is starting OAuth flow.
      const unauthorizedErr = Object.assign(new Error('first auth'), {
        name: 'UnauthorizedError',
      });
      mocks.mockConnect.mockRejectedValueOnce(unauthorizedErr);

      await mgr.connect('oauth_server');

      // Status should be 'authenticating' — NOT 'needs_auth'
      expect(mgr.getOAuthStatus('oauth_server').status).toBe('authenticating');

      // emit should NOT have been called with needs_reauth (singleton handles
      // mcpOAuthSuccess/Error after the actual browser flow completes).
      const needsReauthCalls = emit.mock.calls.filter(
        (c: any[]) => c[0]?.type === 'mcpOAuthError' && c[0]?.code === 'needs_reauth',
      );
      expect(needsReauthCalls).toHaveLength(0);
    });

    it('does NOT call tokenStorage.clear*() on refresh failure (P0-15 — provider owns cleanup)', async () => {
      // P0-15 contract: Manager catches errors and emits UX events, but
      // credential cleanup is owned by provider.invalidateCredentials (which
      // SDK's auth.js auto-fires before re-throwing). Manager must NOT touch
      // tokenStorage directly.
      //
      // We assert this indirectly by spying on the provider — manager should
      // never invoke provider.invalidateCredentials directly from connect()
      // either; that's the SDK's job. The manager's role is purely UX (status
      // flip + event emission).
      const invalidateCredentials = vi.fn();
      const mgr = new (ExternalMcpManager as any)(
        { oauth_server: { url: 'https://api.example.com', auth: 'oauth' } },
        {
          log: vi.fn(),
          emit: vi.fn(),
          oauthSingleton: {
            registerProvider: async () => ({
              setVaultRoot: () => undefined,
              invalidateCredentials,
            }),
            trackPendingTransport: () => undefined,
            clearPendingTransport: () => undefined,
          },
        },
      );

      // Connect succeeds first
      await mgr.connect('oauth_server');
      // Then refresh fails
      const err = Object.assign(new Error('invalid_grant'), {
        name: 'UnauthorizedError',
      });
      mocks.mockConnect.mockRejectedValueOnce(err);
      await mgr.closeAll();
      await mgr.connect('oauth_server');

      // Manager MUST NOT have called provider.invalidateCredentials — that's
      // the SDK's responsibility (auth.js:153 auto-fires on InvalidGrantError).
      expect(invalidateCredentials).not.toHaveBeenCalled();
    });

    it('returns full status map when called without serverName', () => {
      const mgr = makeManager({
        a: { url: 'https://a', auth: 'oauth' },
        b: { url: 'https://b', auth: 'oauth' },
      });
      const status = mgr.getOAuthStatus();
      expect(status).toEqual({}); // empty because no connect attempts yet
    });
  });

  // ---------------------------------------------------------------------------
  // OAuth retry double-browser guard (P3.4 G21)
  // ---------------------------------------------------------------------------

  describe('OAuth retry double-browser guard (P3.4 G21)', () => {
    function makeOAuthSetup() {
      const emit = vi.fn();
      // Mutable flag standing in for the singleton's pending-state registry:
      // flipped true when the simulated SDK auth flow starts, false when the
      // callback completes (state consumed).
      const flow = { active: false };
      const singleton = {
        registerProvider: async () => ({ setVaultRoot: () => undefined }),
        trackPendingTransport: () => undefined,
        clearPendingTransport: () => undefined,
        hasActiveFlow: vi.fn((name: string) => name === 'oauth_server' && flow.active),
      };
      const mgr = new (ExternalMcpManager as any)(
        { oauth_server: { url: 'https://api.example.com', auth: 'oauth' } },
        { log: vi.fn(), emit, oauthSingleton: singleton },
      );

      // Simulate the SDK driving the OAuth flow on first connect: the
      // provider emits exactly ONE mcpOAuthRedirect, the singleton registers
      // the pending state (flow.active), then the SDK throws UnauthorizedError
      // so the manager flips status to 'authenticating' and returns null.
      const unauthorizedErr = Object.assign(new Error('first auth'), {
        name: 'UnauthorizedError',
      });
      mocks.mockConnect.mockImplementationOnce(async () => {
        emit({
          type: 'mcpOAuthRedirect',
          server: 'oauth_server',
          authUrl: 'https://auth.example.com/authorize',
        });
        flow.active = true;
        throw unauthorizedErr;
      });

      return { mgr, emit, flow, singleton };
    }

    function redirectCount(emit: ReturnType<typeof vi.fn>) {
      return emit.mock.calls.filter((c: any[]) => c[0]?.type === 'mcpOAuthRedirect').length;
    }

    it('second connect() during a pending flow → null, ONE redirect, no failureTracker entry', async () => {
      const { mgr, emit, singleton } = makeOAuthSetup();

      // First connect starts the flow.
      expect(await mgr.connect('oauth_server')).toBeNull();
      expect(mgr.getOAuthStatus('oauth_server').status).toBe('authenticating');
      expect(redirectCount(emit)).toBe(1);

      // Retry while the browser tab is open — short-circuits BEFORE #doConnect.
      const second = await mgr.connect('oauth_server');
      expect(second).toBeNull();
      expect(singleton.hasActiveFlow).toHaveBeenCalledWith('oauth_server');
      // The SDK connect was never re-driven → no second browser window.
      expect(mocks.mockConnect).toHaveBeenCalledTimes(1);
      expect(redirectCount(emit)).toBe(1);
      // NO failure-backoff entry — the guard is not a failure.
      expect(mgr.getFailureAgeSeconds('oauth_server')).toBeNull();
      // Status stays 'authenticating' (not error/unreachable).
      expect(mgr.getOAuthStatus('oauth_server').status).toBe('authenticating');
    });

    it('flow completes → subsequent connect() succeeds', async () => {
      const { mgr, emit, flow } = makeOAuthSetup();

      expect(await mgr.connect('oauth_server')).toBeNull();
      expect(await mgr.connect('oauth_server')).toBeNull(); // guarded retry

      // Callback consumed the pending state; tokens now valid — the default
      // mockConnect resolves, so the next connect performs a real handshake.
      flow.active = false;
      const conn = await mgr.connect('oauth_server');
      expect(conn).not.toBeNull();
      expect(conn.tools).toHaveLength(2);
      expect(mgr.getOAuthStatus('oauth_server').status).toBe('connected');
      // Still exactly one redirect across the whole sequence.
      expect(redirectCount(emit)).toBe(1);
    });

    it('does NOT guard when status is authenticating but the singleton has no active flow (tab closed / state expired)', async () => {
      const { mgr, flow } = makeOAuthSetup();

      expect(await mgr.connect('oauth_server')).toBeNull();
      expect(mgr.getOAuthStatus('oauth_server').status).toBe('authenticating');

      // State expired (TTL sweep) or consumed without success — the user must
      // be able to re-drive the flow from a plain retry (never locked out).
      flow.active = false;
      const conn = await mgr.connect('oauth_server');
      // Default mockConnect resolves → a fresh handshake ran (not guarded).
      expect(conn).not.toBeNull();
      expect(mocks.mockConnect).toHaveBeenCalledTimes(2);
    });
  });
});

// =============================================================================
// MCP Proxy Tool (createMcpProxyTool)
//
// Uses a mock manager object implementing the same public interface.
// This avoids MCP SDK mocking entirely — we test the routing/formatting logic.
// =============================================================================

describe('MCP proxy tool (createMcpProxyTool)', () => {
  const mockLog = vi.fn();

  /** Build a mock manager with the ExternalMcpManager public interface. */
  function makeMockManager() {
    const connectedTools = [
      {
        name: 'read_file',
        description: 'Read a file from disk',
        inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
      },
      { name: 'search_code', description: 'Search code in repository' },
    ];

    return {
      serverNames: ['filesystem', 'github'],
      connect: vi.fn().mockResolvedValue({ status: 'connected', tools: connectedTools }),
      callTool: vi.fn().mockResolvedValue({ content: [{ type: 'text', text: 'tool result' }] }),
      searchTools: vi
        .fn()
        .mockReturnValue([
          { server: 'filesystem', name: 'read_file', description: 'Read a file from disk' },
        ]),
      describeTool: vi.fn().mockReturnValue({
        server: 'filesystem',
        name: 'read_file',
        description: 'Read a file from disk',
        inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
      }),
      findToolServer: vi.fn().mockReturnValue('filesystem'),
      getStatus: vi.fn().mockReturnValue({
        filesystem: { status: 'connected', tools: 2, idle: 100 },
        github: { status: 'not_connected', tools: 0 },
      }),
    };
  }

  let mcpTool: any;
  let mockManager: ReturnType<typeof makeMockManager>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockManager = makeMockManager();

    const { tools } = createOrionTools({
      invoke: null,
      log: mockLog,
      mcpManager: mockManager as any,
      // These assertions cover proxy routing rather than permission prompts.
      // Use the explicit unrestricted profile so the route reaches the mock.
      accessMode: 'unrestricted',
    } as any);
    mcpTool = tools.find((t: any) => t.name === 'mcp');
  });

  // ---------------------------------------------------------------------------
  // Tool shape
  // ---------------------------------------------------------------------------

  describe('tool definition', () => {
    it('has correct name, label, and description', () => {
      expect(mcpTool).toBeDefined();
      expect(mcpTool.name).toBe('mcp');
      expect(mcpTool.label).toBe('MCP');
      expect(mcpTool.description).toContain('Gateway');
    });

    it('description includes server names from manager', () => {
      expect(mcpTool.description).toContain('filesystem');
      expect(mcpTool.description).toContain('github');
    });
  });

  // ---------------------------------------------------------------------------
  // Routing
  // ---------------------------------------------------------------------------

  describe('execute routing', () => {
    it('routes to status when no params provided', async () => {
      const result = await mcpTool.execute('tc_1', {});

      expect(result.content[0].text).toContain('MCP Server Status');
      expect(result.content[0].text).toContain('filesystem');
      expect(mockManager.getStatus).toHaveBeenCalled();
    });

    it('routes to search when search param present', async () => {
      const result = await mcpTool.execute('tc_2', { search: 'read' });

      expect(result.content[0].text).toContain('read_file');
      expect(mockManager.searchTools).toHaveBeenCalledWith('read');
    });

    it('routes to describe when describe param present', async () => {
      const result = await mcpTool.execute('tc_3', { describe: 'read_file' });

      expect(result.content[0].text).toContain('read_file');
      expect(result.content[0].text).toContain('Parameters');
      expect(mockManager.describeTool).toHaveBeenCalledWith('read_file');
    });

    it('routes to call when tool param present', async () => {
      const result = await mcpTool.execute('tc_4', {
        tool: 'read_file',
        args: '{"path": "/tmp/test"}',
      });

      expect(result.content[0].text).toBe('tool result');
      expect(mockManager.callTool).toHaveBeenCalledWith('filesystem', 'read_file', {
        path: '/tmp/test',
      });
    });

    it('routes to connect when connect param present', async () => {
      const result = await mcpTool.execute('tc_5', { connect: 'filesystem' });

      expect(result.content[0].text).toContain('Connected');
      expect(result.content[0].text).toContain('filesystem');
      expect(result.content[0].text).toContain('2 tools');
      expect(mockManager.connect).toHaveBeenCalledWith('filesystem');
    });

    it('returns not-found when calling unknown tool and servers have no match', async () => {
      mockManager.findToolServer.mockReturnValue(null);

      const result = await mcpTool.execute('tc_6', {
        tool: 'nonexistent_tool',
      });

      expect(result.content[0].text).toContain('not found');
    });

    it('returns error for invalid JSON in args', async () => {
      const result = await mcpTool.execute('tc_7', {
        tool: 'read_file',
        args: '{invalid json',
      });

      expect(result.content[0].text).toContain('Invalid JSON');
    });

    it('search returns helpful message when no matches', async () => {
      mockManager.searchTools.mockReturnValue([]);

      const result = await mcpTool.execute('tc_8', { search: 'zzz_no_match' });

      expect(result.content[0].text).toContain('No tools matching');
    });

    it('describe returns not-found for unknown tool', async () => {
      mockManager.describeTool.mockReturnValue(null);

      const result = await mcpTool.execute('tc_9', { describe: 'unknown_tool' });

      expect(result.content[0].text).toContain('not found');
    });

    it('connect returns failure message when connect fails', async () => {
      mockManager.connect.mockResolvedValue(null);

      const result = await mcpTool.execute('tc_10', { connect: 'filesystem' });

      expect(result.content[0].text).toContain('Failed to connect');
    });

    it('uses server param to route tool call directly', async () => {
      const result = await mcpTool.execute('tc_11', {
        tool: 'read_file',
        server: 'github',
      });

      expect(mockManager.callTool).toHaveBeenCalledWith('github', 'read_file', {});
    });
  });
});

// ---------------------------------------------------------------------------
// Post-helper-refactor regression fence for #requiresOAuth
// (lite-plan mcp-oauth-eligibility-shared-helper-2026-05-11)
//
// #requiresOAuth is private; we observe its outcome via the oauthSingleton
// .registerProvider mock — it's called exactly when #requiresOAuth returns
// true. Cases (a)/(b)/(c) are zero-behavior-change fences; case (d) pins the
// INTENDED R1 behavior change (divergence-row 3 config no longer wraps OAuth).
// ---------------------------------------------------------------------------
describe('#requiresOAuth — post-helper-refactor regression fence', () => {
  const makeSingletonMock = () => {
    const registerProvider = vi.fn(async () => ({
      setVaultRoot: () => undefined,
    }));
    return {
      registerProvider,
      trackPendingTransport: () => undefined,
      clearPendingTransport: () => undefined,
    };
  };

  it('(a) stdio { command: "node" } returns false (transport-level stdio-skip preserved)', async () => {
    const singleton = makeSingletonMock();
    const mgr = new (ExternalMcpManager as any)(
      { local: { command: 'node', args: ['server.mjs'] } },
      { log: vi.fn(), oauthSingleton: singleton },
    );
    await mgr.connect('local');
    expect(singleton.registerProvider).not.toHaveBeenCalled();
  });

  it('(b) { url, auth: "oauth" } returns true (OAuth wrap via shared helper)', async () => {
    const singleton = makeSingletonMock();
    const mgr = new (ExternalMcpManager as any)(
      { api: { url: 'https://api.example.com', auth: 'oauth' } },
      { log: vi.fn(), oauthSingleton: singleton },
    );
    await mgr.connect('api');
    expect(singleton.registerProvider).toHaveBeenCalledTimes(1);
  });

  it('(c) { url, oauth: false } returns false (explicit opt-out wins)', async () => {
    const singleton = makeSingletonMock();
    const mgr = new (ExternalMcpManager as any)(
      { api: { url: 'https://api.example.com', oauth: false } },
      { log: vi.fn(), oauthSingleton: singleton },
    );
    await mgr.connect('api');
    expect(singleton.registerProvider).not.toHaveBeenCalled();
  });

  // INTENDED behavior change per R1 in planning-context.md:
  // pre-refactor, external-mcp-manager treated { oauth: { enabled: undefined } }
  // as OAuth-eligible (permissive `enabled !== false`). Post-refactor, the
  // shared helper uses the strict semantic (`enabled === true`) so this config
  // no longer wraps the transport in OAuth — aligns with sdk-runner's prior
  // strict semantic, resolving the silent half-bug.
  it('(d) R1: { url, oauth: { enabled: undefined } } returns false post-refactor (intended behavior change)', async () => {
    const singleton = makeSingletonMock();
    const mgr = new (ExternalMcpManager as any)(
      {
        ambiguous: {
          url: 'https://api.example.com',
          oauth: { enabled: undefined },
        },
      },
      { log: vi.fn(), oauthSingleton: singleton },
    );
    await mgr.connect('ambiguous');
    expect(singleton.registerProvider).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// VAL-002 — #getOAuthProvider must build OrionOAuthProvider with the SINGLETON's
// forwarded (translating) emit, NOT the per-turn manager emit.
//
// The translating emit (mcpOAuthRedirect -> mcpOAuthLaunchBrowser) is owned by
// the singleton and forwarded to the provider factory via registerProvider's
// args object (oauth-singleton EDIT 1). The manager's #getOAuthProvider factory
// must destructure that forwarded `emit` and pass it to OrionOAuthProvider
// (manager EDIT 2), falling back to the manager emit ONLY when absent — with a
// loud WARN log (premortem-3 item B regression alarm).
//
// We mock OrionOAuthProvider (hoisted mocks.oauthProviderFactory) to capture
// the constructor's `emit`. The singleton mock here INVOKES the factory (unlike
// the plain-object mocks elsewhere) so the provider is actually constructed.
// ---------------------------------------------------------------------------
describe('#getOAuthProvider — singleton emit forwarding (VAL-002)', () => {
  // This is a TOP-LEVEL describe — the ExternalMcpManager describe's beforeEach
  // does not run here, so reset the captured provider ctor locally.
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.providerCtor.mockReset();
    mocks.mockConnect.mockResolvedValue(undefined);
    mocks.mockListTools.mockResolvedValue({
      tools: [{ name: 'read_file', description: 'Read a file from disk' }],
    });
  });

  // A singleton mock whose registerProvider INVOKES the factory, forwarding the
  // given singletonEmit. Awaits the factory result so OrionOAuthProvider is
  // constructed before connect() resolves.
  const makeForwardingSingleton = (singletonEmit: unknown) => ({
    registerProvider: vi.fn(async (_name: string, factory: any) => {
      const provider = await factory({
        serverName: _name,
        vaultRoot: '/tmp/val002-vault',
        registerState: () => undefined,
        emit: singletonEmit,
      });
      return provider;
    }),
    trackPendingTransport: () => undefined,
    clearPendingTransport: () => undefined,
  });

  it('(b) builds OrionOAuthProvider with the forwarded singleton emit, NOT the manager emit', async () => {
    const singletonEmit = vi.fn();
    (singletonEmit as any).__tag = 'singleton-emit';
    const managerEmit = vi.fn();
    (managerEmit as any).__tag = 'manager-emit';

    const mgr = new (ExternalMcpManager as any)(
      { oauth_server: { url: 'https://api.example.com', auth: 'oauth' } },
      {
        log: vi.fn(),
        emit: managerEmit,
        oauthSingleton: makeForwardingSingleton(singletonEmit),
      },
    );

    await mgr.connect('oauth_server');

    expect(mocks.providerCtor).toHaveBeenCalledTimes(1);
    const ctorArgs = mocks.providerCtor.mock.calls[0][0] as any;
    expect(ctorArgs.emit).toBe(singletonEmit);
    expect(ctorArgs.emit).not.toBe(managerEmit);
  });

  it('(c) falls back to the manager emit AND logs a loud WARN when the singleton emit is absent', async () => {
    const managerEmit = vi.fn();
    (managerEmit as any).__tag = 'manager-emit';
    const log = vi.fn();

    const mgr = new (ExternalMcpManager as any)(
      { oauth_server: { url: 'https://api.example.com', auth: 'oauth' } },
      {
        log,
        emit: managerEmit,
        // forwarded emit is undefined → fallback path + WARN
        oauthSingleton: makeForwardingSingleton(undefined),
      },
    );

    await mgr.connect('oauth_server');

    // Provider built with the manager-emit fallback.
    expect(mocks.providerCtor).toHaveBeenCalledTimes(1);
    const ctorArgs = mocks.providerCtor.mock.calls[0][0] as any;
    expect(ctorArgs.emit).toBe(managerEmit);

    // Loud WARN regression alarm fired.
    const warned = log.mock.calls.some(
      (c: any[]) =>
        typeof c[0] === 'string' &&
        c[0].includes('WARN') &&
        c[0].includes('#getOAuthProvider') &&
        c[0].includes('mcpOAuthLaunchBrowser'),
    );
    expect(warned).toBe(true);
  });
});

// =============================================================================
// F-004 IMPL-005 (G8) — NEW describes for IMPL-001/002/003 behavior.
//
// These 7 top-level describes cover: G2 (in-flight counter broad scope),
// G4 (idle-sweep timer schedule), G5 (closeAll / closeIdle / disconnect
// ordering + race), G6 (getFailureAgeSeconds), and a G1+G2 3-failure-mode
// integration. G3 (#lifecycleGeneration races) lives EXCLUSIVELY in the
// sibling spec mcp-lifecycle-generation.spec.ts — not duplicated here.
//
// All time-dependent tests use vi.useFakeTimers() + vi.advanceTimersByTime().
// The @modelcontextprotocol/sdk Client + transport mocks are the hoisted
// `mocks` object above — no real stdio spawn.
// =============================================================================

/**
 * Build a controllable deferred Promise — used to pin exact await ordering for
 * the in-flight / close-race tests below. resolve()/reject() are exposed so a
 * test can release the SDK boundary at a precise point.
 */
function makeDeferred<T = void>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// ---------------------------------------------------------------------------
// 1. G2 — inFlight + closeIdle interaction, broad scope (all entry points)
// ---------------------------------------------------------------------------

describe('inFlight + closeIdle interaction — broad scope (G2)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mocks.mockConnect.mockResolvedValue(undefined);
    mocks.mockListTools.mockResolvedValue({
      tools: [{ name: 'read_file', description: 'Read a file from disk' }],
    });
    mocks.mockCallTool.mockResolvedValue({ content: [{ type: 'text', text: 'tool result' }] });
    mocks.mockClose.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('(a) callTool path: increments before client.callTool, decrements after; closeIdle skips while inFlight>0 even with stale lastUsedAt', async () => {
    const mgr = makeManager();
    await mgr.connect('filesystem');
    expect(mgr.getInFlight('filesystem')).toBe(0);

    // Hang the actual tool call so inFlight stays held open.
    const callGate = makeDeferred<{ content: unknown[] }>();
    mocks.mockCallTool.mockReturnValueOnce(callGate.promise);

    const callP = mgr.callTool('filesystem', 'read_file', {});
    await Promise.resolve(); // let callTool reach the client.callTool await

    // callTool bumped inFlight; the hung client.callTool holds it.
    expect(mgr.getInFlight('filesystem')).toBe(1);

    // Advance well past IDLE_TIMEOUT_MS (10 min) so conn.lastUsedAt is stale.
    vi.advanceTimersByTime(11 * 60_000);

    // closeIdle MUST skip filesystem — inFlight>0 guard wins over stale age.
    await mgr.closeIdle();
    expect(mgr.getStatus().filesystem.status).toBe('connected');
    expect(mgr.getInFlight('filesystem')).toBe(1);

    // Release the call; inFlight returns to 0 after the finally.
    callGate.resolve({ content: [{ type: 'text', text: 'done' }] });
    await callP;
    expect(mgr.getInFlight('filesystem')).toBe(0);
  });

  it('(b) connect path: increments at connect() entry; closeAll mid-connect leaves inFlight=0 after finally fires', async () => {
    const mgr = makeManager();

    // Hang client.connect so the connect() body is parked inside #doConnect.
    const connectGate = makeDeferred();
    mocks.mockConnect.mockReturnValueOnce(connectGate.promise);

    const connectP = mgr.connect('filesystem');
    await Promise.resolve(); // reach the client.connect await inside #doConnect

    // connect() bumped inFlight before #doConnect started.
    expect(mgr.getInFlight('filesystem')).toBe(1);

    // closeAll clears maps + bumps generation while the connect is parked.
    await mgr.closeAll();

    // Release client.connect — the stale #doConnect completes and connect()'s
    // finally runs #decInFlight regardless of the closeAll.
    connectGate.resolve();
    await connectP;
    expect(mgr.getInFlight('filesystem')).toBe(0);
  });

  it('(c) listTools(name) path: nests with internal connect() — counter reaches 2 mid-call, back to 0 after', async () => {
    const mgr = makeManager();

    // Hang client.connect so listTools(name) is parked inside its lazy connect.
    const connectGate = makeDeferred();
    mocks.mockConnect.mockReturnValueOnce(connectGate.promise);

    const listP = mgr.listTools('filesystem');
    await Promise.resolve(); // reach the client.connect await

    // listTools(name) bumped once, the internal connect() bumped again → 2.
    expect(mgr.getInFlight('filesystem')).toBe(2);

    connectGate.resolve();
    const tools = await listP;
    expect(tools).toHaveLength(1);
    expect(mgr.getInFlight('filesystem')).toBe(0);
  });

  it('(d) listTools(no-arg) path: pure cached read — inFlight never bumped', async () => {
    const mgr = makeManager();
    await mgr.connect('filesystem');
    expect(mgr.getInFlight('filesystem')).toBe(0);

    const all = await mgr.listTools(); // no arg → cached read
    expect(Array.isArray(all)).toBe(true);
    // No bump at any point for the no-arg branch.
    expect(mgr.getInFlight('filesystem')).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// 2. G4 — setInterval(closeIdle).unref() schedule
// ---------------------------------------------------------------------------

describe('setInterval(closeIdle).unref() schedule (G4)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mocks.mockConnect.mockResolvedValue(undefined);
    mocks.mockListTools.mockResolvedValue({
      tools: [{ name: 'read_file', description: 'Read a file from disk' }],
    });
    mocks.mockClose.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('creates an idle-sweep interval on first successful connect and .unref()s it', async () => {
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
    const mgr = makeManager();
    await mgr.connect('filesystem');

    expect(setIntervalSpy).toHaveBeenCalledTimes(1);
    // 60s sweep cadence.
    expect(setIntervalSpy.mock.calls[0][1]).toBe(60_000);

    // The returned handle is unref()'d so it never blocks process exit.
    const handle = setIntervalSpy.mock.results[0].value as ReturnType<typeof setInterval>;
    expect(handle.hasRef()).toBe(false);
  });

  it('does not create a second interval on a subsequent connect (idempotent)', async () => {
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
    const mgr = makeManager();
    await mgr.connect('filesystem');
    await mgr.connect('github');

    expect(setIntervalSpy).toHaveBeenCalledTimes(1);
  });

  it('the scheduled interval invokes closeIdle and reaps an idle connection', async () => {
    const mgr = makeManager();
    await mgr.connect('filesystem');
    // Fresh connection — a single 60s tick must NOT reap it (not idle yet).
    expect(mgr.getStatus().filesystem.status).toBe('connected');

    await vi.advanceTimersByTimeAsync(60_001);
    expect(mgr.getStatus().filesystem.status).toBe('connected');

    // Advance well past IDLE_TIMEOUT_MS (10 min): the scheduled 60s interval
    // fires repeatedly across the span and one tick reaps the now-idle conn.
    // No manual closeIdle() call — the timer is the sole driver here.
    await vi.advanceTimersByTimeAsync(11 * 60_000);
    expect(mgr.getStatus().filesystem.status).toBe('not_connected');
  });

  it('closeAll clears the interval via clearInterval', async () => {
    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval');
    const mgr = makeManager();
    await mgr.connect('filesystem');

    await mgr.closeAll();
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// 3. G5 sub — closeAll ordering (map cleared BEFORE awaiting close ops)
// ---------------------------------------------------------------------------

describe('closeAll ordering (G5 sub)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mocks.mockConnect.mockResolvedValue(undefined);
    mocks.mockListTools.mockResolvedValue({
      tools: [{ name: 'read_file', description: 'Read a file from disk' }],
    });
    mocks.mockClose.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('clears #connections BEFORE Promise.allSettled awaits the slow close ops', async () => {
    const mgr = makeManager();
    await mgr.connect('filesystem');
    await mgr.connect('github');

    // Slow close — never resolves during the synchronous portion of closeAll.
    const closeGate = makeDeferred();
    mocks.mockClose.mockReturnValue(closeGate.promise);

    const closeAllP = mgr.closeAll();
    // Yield once: closeAll's synchronous prologue (map clear) has run, but the
    // awaited Promise.allSettled has NOT settled (close ops still pending).
    await Promise.resolve();

    // Map was cleared up-front — a concurrent observer sees all servers gone.
    const status = mgr.getStatus();
    expect(status.filesystem.status).toBe('not_connected');
    expect(status.github.status).toBe('not_connected');

    // Release the close ops and let closeAll finish cleanly.
    closeGate.resolve();
    await closeAllP;
  });

  it('a concurrent connect during a slow closeAll sees an empty map and rebuilds cleanly', async () => {
    const mgr = makeManager();
    await mgr.connect('filesystem');

    const closeGate = makeDeferred();
    mocks.mockClose.mockReturnValueOnce(closeGate.promise);

    const closeAllP = mgr.closeAll();
    await Promise.resolve(); // map already cleared

    // Concurrent connect while closeAll's close op is still pending — the map
    // is empty, so this builds a fresh connection with no orphaned state.
    mocks.mockClose.mockResolvedValue(undefined);
    const reconn = await mgr.connect('filesystem');
    expect(reconn).not.toBeNull();
    expect(reconn.status).toBe('connected');

    closeGate.resolve();
    await closeAllP;
  });
});

// ---------------------------------------------------------------------------
// 4. G5 sub — closeIdle ordering (map entry deleted BEFORE awaiting close)
// ---------------------------------------------------------------------------

describe('closeIdle ordering (G5 sub)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mocks.mockConnect.mockResolvedValue(undefined);
    mocks.mockListTools.mockResolvedValue({
      tools: [{ name: 'read_file', description: 'Read a file from disk' }],
    });
    mocks.mockClose.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('deletes the #connections entry BEFORE awaiting client.close() (race-safe)', async () => {
    const mgr = makeManager();
    await mgr.connect('filesystem');

    // Make it idle-eligible.
    vi.advanceTimersByTime(11 * 60_000);

    // Slow close so we can observe the map state mid-closeIdle.
    const closeGate = makeDeferred();
    mocks.mockClose.mockReturnValueOnce(closeGate.promise);

    const idleP = mgr.closeIdle();
    // Yield once: closeIdle deleted the entry, then parked on client.close().
    await Promise.resolve();

    // Entry already gone from getStatus even though client.close() is pending.
    expect(mgr.getStatus().filesystem.status).toBe('not_connected');

    closeGate.resolve();
    await idleP;
  });

  it('does not reap a freshly-used connection (lastUsedAt within IDLE_TIMEOUT_MS)', async () => {
    const mgr = makeManager();
    await mgr.connect('filesystem');

    // Only 1 minute elapses — well under the 10-minute idle window.
    vi.advanceTimersByTime(60_000);

    await mgr.closeIdle();
    expect(mgr.getStatus().filesystem.status).toBe('connected');
  });
});

// ---------------------------------------------------------------------------
// 5. G5 main — disconnect(name) race
// ---------------------------------------------------------------------------

describe('disconnect(name) race (G5 main)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mocks.mockConnect.mockResolvedValue(undefined);
    mocks.mockListTools.mockResolvedValue({
      tools: [{ name: 'read_file', description: 'Read a file from disk' }],
    });
    mocks.mockCallTool.mockResolvedValue({ content: [{ type: 'text', text: 'tool result' }] });
    mocks.mockClose.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('deletes the entry from the map BEFORE awaiting client/transport close', async () => {
    const mgr = makeManager();
    await mgr.connect('github');

    const closeGate = makeDeferred();
    mocks.mockClose.mockReturnValueOnce(closeGate.promise);

    const disconnectP = mgr.disconnect('github');
    // Yield once: disconnect deleted the entry, then parked on client.close().
    await Promise.resolve();

    // The entry is already gone from the map mid-await.
    expect(mgr.getStatus().github.status).toBe('not_connected');

    closeGate.resolve();
    await disconnectP;
  });

  it('a concurrent connect during disconnect finds an absent entry and builds a new connection', async () => {
    const mgr = makeManager();
    const firstConn = await mgr.connect('github');

    const closeGate = makeDeferred();
    mocks.mockClose.mockReturnValueOnce(closeGate.promise);

    const disconnectP = mgr.disconnect('github');
    await Promise.resolve(); // entry already deleted

    // Concurrent connect while disconnect's close is still pending: the entry
    // is absent, so this creates a brand-new connection (no orphaned state).
    mocks.mockClose.mockResolvedValue(undefined);
    const secondConn = await mgr.connect('github');
    expect(secondConn).not.toBeNull();
    expect(secondConn.status).toBe('connected');
    expect(secondConn).not.toBe(firstConn);

    closeGate.resolve();
    await disconnectP;
    // The new connection survives — disconnect only closed the old handle.
    expect(mgr.getStatus().github.status).toBe('connected');
  });

  it('disconnect on an unknown / unconnected server is a no-op (no throw)', async () => {
    const mgr = makeManager();
    await expect(mgr.disconnect('github')).resolves.toBeUndefined();
    expect(mocks.mockClose).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 6. G6 — getFailureAgeSeconds
// ---------------------------------------------------------------------------

describe('getFailureAgeSeconds (G6)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mocks.mockConnect.mockResolvedValue(undefined);
    mocks.mockListTools.mockResolvedValue({
      tools: [{ name: 'read_file', description: 'Read a file from disk' }],
    });
    mocks.mockClose.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns null (not undefined, not 0) for a server with no tracked failure', () => {
    const mgr = makeManager();
    const age = mgr.getFailureAgeSeconds('filesystem');
    expect(age).toBeNull();
  });

  it('returns null for an entirely unknown server name', () => {
    const mgr = makeManager();
    expect(mgr.getFailureAgeSeconds('totally-unknown')).toBeNull();
  });

  it('returns a positive integer after a recorded connection failure', async () => {
    mocks.mockConnect.mockRejectedValueOnce(new Error('spawn ENOENT'));
    const mgr = makeManager();

    const conn = await mgr.connect('filesystem');
    expect(conn).toBeNull(); // failure recorded in #failureTracker

    const age = mgr.getFailureAgeSeconds('filesystem');
    expect(typeof age).toBe('number');
    expect(age).toBeGreaterThanOrEqual(0);
    expect(Number.isInteger(age)).toBe(true);
  });

  it('advances with wall-clock: 5s after failure → 5, +10s more → 15', async () => {
    mocks.mockConnect.mockRejectedValueOnce(new Error('Connection refused'));
    const mgr = makeManager();
    await mgr.connect('filesystem'); // records failure at t0

    vi.advanceTimersByTime(5_000);
    expect(mgr.getFailureAgeSeconds('filesystem')).toBe(5);

    vi.advanceTimersByTime(10_000);
    expect(mgr.getFailureAgeSeconds('filesystem')).toBe(15);
  });

  it('returns null again after a successful reconnect clears the failure', async () => {
    mocks.mockConnect.mockRejectedValueOnce(new Error('transient'));
    const mgr = makeManager();
    await mgr.connect('filesystem'); // failure recorded
    expect(mgr.getFailureAgeSeconds('filesystem')).not.toBeNull();

    // Move past the 60s failure-backoff window so the retry actually runs.
    vi.advanceTimersByTime(61_000);
    mocks.mockConnect.mockResolvedValue(undefined);
    const conn = await mgr.connect('filesystem');
    expect(conn).not.toBeNull();

    // #doConnect deletes the failure tracker entry on success.
    expect(mgr.getFailureAgeSeconds('filesystem')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 7. G1 + G2 — 3 failure modes integration
// ---------------------------------------------------------------------------

describe('3 failure modes (G1 + G2 integration)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mocks.mockConnect.mockResolvedValue(undefined);
    mocks.mockListTools.mockResolvedValue({
      tools: [{ name: 'read_file', description: 'Read a file from disk' }],
    });
    mocks.mockCallTool.mockResolvedValue({ content: [{ type: 'text', text: 'tool result' }] });
    mocks.mockClose.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('(a) spawn fails (ENOENT) → callTool throws McpToolError { code: SERVER_UNAVAILABLE, retryable: true }', async () => {
    // client.connect rejects → #doConnect returns null → callTool sees no conn.
    mocks.mockConnect.mockRejectedValue(new Error('spawn npx ENOENT'));
    const mgr = makeManager();

    await expect(() => mgr.callTool('filesystem', 'read_file', {})).rejects.toThrow(McpToolError);
    await expect(() => mgr.callTool('filesystem', 'read_file', {})).rejects.toMatchObject({
      code: 'SERVER_UNAVAILABLE',
      retryable: true,
      source: 'external-mcp',
    });
    // inFlight fully released after the throw propagates through the finally.
    expect(mgr.getInFlight('filesystem')).toBe(0);
  });

  it('(b) mid-call hang: closeIdle does NOT drop the in-flight conn; drops cleanly once resolved', async () => {
    const mgr = makeManager();
    await mgr.connect('filesystem');

    // Never-resolving tool call holds the connection open.
    const callGate = makeDeferred<{ content: unknown[] }>();
    mocks.mockCallTool.mockReturnValueOnce(callGate.promise);

    const callP = mgr.callTool('filesystem', 'read_file', {});
    await Promise.resolve(); // reach the hung client.callTool

    // Age the connection past IDLE_TIMEOUT_MS while the call is in-flight.
    vi.advanceTimersByTime(11 * 60_000);
    await mgr.closeIdle();
    // inFlight guard prevents the reap.
    expect(mgr.getStatus().filesystem.status).toBe('connected');

    // Resolve the call → inFlight drops to 0; callTool refreshes lastUsedAt.
    callGate.resolve({ content: [{ type: 'text', text: 'late' }] });
    await callP;
    expect(mgr.getInFlight('filesystem')).toBe(0);

    // Age it again with no in-flight work — closeIdle now reaps it cleanly.
    vi.advanceTimersByTime(11 * 60_000);
    await mgr.closeIdle();
    expect(mgr.getStatus().filesystem.status).toBe('not_connected');
  });

  it('(c) mid-call transport error → callTool throws McpToolError { retryable: false }, cause preserved, source external-mcp', async () => {
    const mgr = makeManager();
    await mgr.connect('filesystem');

    const transportErr = new Error('transport closed unexpectedly');
    mocks.mockCallTool.mockRejectedValue(transportErr);

    let caught: any;
    try {
      await mgr.callTool('filesystem', 'read_file', {});
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(McpToolError);
    expect(caught.retryable).toBe(false);
    expect(caught.source).toBe('external-mcp');
    expect(caught.cause).toBe(transportErr);
    // inFlight released even though callTool threw.
    expect(mgr.getInFlight('filesystem')).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// 8. Connect deadline — defensive isolation hardening (TASK-001)
//
// Bounds client.connect + the initial listTools discovery loop with a
// per-server abort deadline so a hung external MCP server can never starve the
// single-threaded sidecar event loop. Uses a SHORT connectTimeoutMs override so
// the fake-timer advance is unambiguous, and never-resolving connect promises
// to model a dead/hung server.
// ---------------------------------------------------------------------------

describe('connect deadline (isolation hardening, TASK-001)', () => {
  const DEADLINE_MS = 8000;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mocks.mockConnect.mockResolvedValue(undefined);
    mocks.mockListTools.mockResolvedValue({
      tools: [{ name: 'read_file', description: 'Read a file from disk' }],
    });
    mocks.mockClose.mockResolvedValue(undefined);
    mocks.mockTransportClose.mockResolvedValue(undefined);
    mocks.providerCtor.mockReset();
    mocks.mockCheckPackageForMalware.mockReset();
    mocks.mockCheckPackageForMalware.mockResolvedValue(null); // default: allow
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // (a) A connect that never resolves → null within ~deadline, transport.close
  //     called, and 60s failure backoff engaged so an immediate 2nd connect
  //     short-circuits WITHOUT a new SDK connect attempt.
  it('(a) dead/hung connect resolves null at the deadline, closes transport, and engages 60s backoff', async () => {
    // Hung server: client.connect never resolves.
    mocks.mockConnect.mockReturnValue(new Promise<void>(() => {}));

    const mgr = new (ExternalMcpManager as any)(
      { hung: { command: 'npx', args: ['-y', '@mcp/hung'] } },
      { log: vi.fn(), connectTimeoutMs: DEADLINE_MS },
    );

    const connectP = mgr.connect('hung');
    // Drive past the deadline so the abort branch fires.
    await vi.advanceTimersByTimeAsync(DEADLINE_MS + 1);

    const conn = await connectP;
    expect(conn).toBeNull();

    // Transport was torn down on the deadline path.
    expect(mocks.mockTransportClose).toHaveBeenCalledTimes(1);

    // First connect made exactly one SDK connect attempt.
    expect(mocks.mockConnect).toHaveBeenCalledTimes(1);

    // Immediate 2nd connect is short-circuited by the 60s failure backoff —
    // NO new SDK connect attempt.
    const second = await mgr.connect('hung');
    expect(second).toBeNull();
    expect(mocks.mockConnect).toHaveBeenCalledTimes(1); // still 1 — no retry
  });

  // (b) A fast healthy connect still returns a connected conn AND the deadline
  //     timer is cleared (no false failure, no dangling timer).
  it('(b) healthy connect returns a connected conn and clears the deadline timer', async () => {
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');

    const mgr = new (ExternalMcpManager as any)(
      { fs: { command: 'npx', args: ['-y', '@mcp/filesystem'] } },
      { log: vi.fn(), connectTimeoutMs: DEADLINE_MS },
    );

    const conn = await mgr.connect('fs');
    expect(conn).not.toBeNull();
    expect(conn.status).toBe('connected');
    expect(conn.tools).toHaveLength(1);

    // The deadline timer was cleared on the healthy path (no dangling timer).
    expect(clearTimeoutSpy).toHaveBeenCalled();

    // No false failure recorded.
    expect(mgr.getFailureAgeSeconds('fs')).toBeNull();

    // Advancing past the deadline must NOT abort the live connection.
    await vi.advanceTimersByTimeAsync(DEADLINE_MS + 1000);
    expect(mgr.getStatus().fs.status).toBe('connected');
  });

  // (c) The OAuth in-progress path (OAUTH_FLOW_IN_PROGRESS → 'authenticating'
  //     → null) short-circuits BEFORE the deadline helper and is NOT treated as
  //     a deadline failure (no transport.close, no failure backoff).
  it('(c) OAuth in-progress (OAUTH_FLOW_IN_PROGRESS) is preserved, not a deadline failure', async () => {
    const inProgressErr = Object.assign(new Error('flow already pending'), {
      code: 'OAUTH_FLOW_IN_PROGRESS',
    });
    const mgr = new (ExternalMcpManager as any)(
      { oauth_server: { url: 'https://api.example.com', auth: 'oauth' } },
      {
        log: vi.fn(),
        connectTimeoutMs: DEADLINE_MS,
        oauthSingleton: {
          registerProvider: async () => ({ setVaultRoot: () => undefined }),
          // trackPendingTransport throws OAUTH_FLOW_IN_PROGRESS → short-circuit.
          trackPendingTransport: () => {
            throw inProgressErr;
          },
          clearPendingTransport: () => undefined,
        },
      },
    );

    const conn = await mgr.connect('oauth_server');
    expect(conn).toBeNull();

    // Surfaced as 'authenticating' — NOT a deadline 'error'.
    expect(mgr.getOAuthStatus('oauth_server').status).toBe('authenticating');

    // The deadline helper was never reached: no SDK connect, no transport
    // teardown, no failure backoff engaged.
    expect(mocks.mockConnect).not.toHaveBeenCalled();
    expect(mocks.mockTransportClose).not.toHaveBeenCalled();
    expect(mgr.getFailureAgeSeconds('oauth_server')).toBeNull();
  });

  // (d) F-005: on a deadline abort for an OAuth-eligible server (singleton +
  //     OAuth provider present), #oauthSingleton.clearPendingTransport(name) is
  //     invoked exactly once so the per-flow pending transport is not orphaned.
  it('(d) F-005: deadline abort for an OAuth-eligible server clears the singleton pending transport', async () => {
    // Hung OAuth-HTTP connect: client.connect never resolves.
    mocks.mockConnect.mockReturnValue(new Promise<void>(() => {}));

    const clearPendingTransport = vi.fn();
    const mgr = new (ExternalMcpManager as any)(
      { oauth_server: { url: 'https://api.example.com', auth: 'oauth' } },
      {
        log: vi.fn(),
        connectTimeoutMs: DEADLINE_MS,
        oauthSingleton: {
          registerProvider: async () => ({ setVaultRoot: () => undefined }),
          trackPendingTransport: () => undefined,
          clearPendingTransport,
        },
      },
    );

    const connectP = mgr.connect('oauth_server');
    await vi.advanceTimersByTimeAsync(DEADLINE_MS + 1);

    const conn = await connectP;
    expect(conn).toBeNull();

    // F-005 — the per-flow pending transport was released exactly once.
    expect(clearPendingTransport).toHaveBeenCalledTimes(1);
    expect(clearPendingTransport).toHaveBeenCalledWith('oauth_server');

    // OAuth-flagged server surfaces an 'error' status on the deadline abort.
    expect(mgr.getOAuthStatus('oauth_server').status).toBe('error');

    // Failure backoff engaged.
    expect(mgr.getFailureAgeSeconds('oauth_server')).not.toBeNull();
  });

  // (e) P5.1 (G7) task 2 — the deadline branch now EMITS so the overlay +
  //     both UIs hear about the timeout (previously map-state only). Plain
  //     url server → mcpOAuthError { code: 'unreachable' }.
  it('(e) P5.1: deadline abort for a plain url server emits mcpOAuthError { code: "unreachable" }', async () => {
    mocks.mockConnect.mockReturnValue(new Promise<void>(() => {}));
    const emit = vi.fn();
    const mgr = new (ExternalMcpManager as any)(
      { remote: { url: 'https://api.example.com' } },
      { log: vi.fn(), emit, connectTimeoutMs: DEADLINE_MS },
    );

    const connectP = mgr.connect('remote');
    await vi.advanceTimersByTimeAsync(DEADLINE_MS + 1);
    expect(await connectP).toBeNull();

    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'mcpOAuthError',
        server: 'remote',
        code: 'unreachable',
      }),
    );
    expect(mgr.getOAuthStatus('remote').status).toBe('unreachable');
  });

  // (f) P5.1 (G7) task 1 — every #setOAuthStatus transition is forwarded into
  //     the process-scoped singleton overlay (noteStatus) so the Settings
  //     snapshot sees it after this per-turn manager is gone.
  it('(f) P5.1: deadline abort forwards the status into the singleton overlay via noteStatus', async () => {
    mocks.mockConnect.mockReturnValue(new Promise<void>(() => {}));

    const noteStatus = vi.fn();
    const mgr = new (ExternalMcpManager as any)(
      { oauth_server: { url: 'https://api.example.com', auth: 'oauth' } },
      {
        log: vi.fn(),
        emit: vi.fn(),
        connectTimeoutMs: DEADLINE_MS,
        oauthSingleton: {
          registerProvider: async () => ({ setVaultRoot: () => undefined }),
          trackPendingTransport: () => undefined,
          clearPendingTransport: () => undefined,
          noteStatus,
        },
      },
    );

    const connectP = mgr.connect('oauth_server');
    await vi.advanceTimersByTimeAsync(DEADLINE_MS + 1);
    expect(await connectP).toBeNull();

    expect(noteStatus).toHaveBeenCalledWith(
      'oauth_server',
      'error',
      expect.stringContaining('timed out'),
    );
  });
});

// ---------------------------------------------------------------------------
// P2.2 (G5, PLAN-mcp-dual-engine-alignment-2026-06-12) — session-scoped
// manager support: updateServerDefs (per-turn def refresh) + the closeIdle
// interval-leak fix (timer cleared when the connection map empties).
// ---------------------------------------------------------------------------

describe('updateServerDefs (P2.2 G5 — session-scoped def refresh)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mocks.mockConnect.mockResolvedValue(undefined);
    mocks.mockListTools.mockResolvedValue({
      tools: [{ name: 'read_file', description: 'Read a file from disk' }],
    });
    mocks.mockClose.mockResolvedValue(undefined);
    mocks.mockTransportClose.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('a server added to the config after turn 1 is connectable on turn 2', async () => {
    const mgr = makeManager({
      filesystem: { command: 'npx', args: ['-y', '@mcp/filesystem'] },
    });
    // Unknown server before the refresh.
    expect(await mgr.connect('github')).toBeNull();

    mgr.updateServerDefs({
      filesystem: { command: 'npx', args: ['-y', '@mcp/filesystem'] },
      github: { command: 'npx', args: ['-y', '@mcp/github'] },
    });

    expect(mgr.serverNames).toEqual(['filesystem', 'github']);
    const conn = await mgr.connect('github');
    expect(conn).not.toBeNull();
    expect(conn.status).toBe('connected');
  });

  it('an UNCHANGED connected server keeps its live connection across a refresh', async () => {
    const mgr = makeManager({
      filesystem: { command: 'npx', args: ['-y', '@mcp/filesystem'] },
    });
    await mgr.connect('filesystem');
    expect(mgr.getStatus().filesystem.status).toBe('connected');

    mgr.updateServerDefs({
      filesystem: { command: 'npx', args: ['-y', '@mcp/filesystem'] },
    });

    expect(mgr.getStatus().filesystem.status).toBe('connected');
    expect(mocks.mockClose).not.toHaveBeenCalled();
  });

  it('a CHANGED connected server is disconnected (reconnect-on-next-call uses the new def)', async () => {
    const mgr = makeManager({
      filesystem: { command: 'npx', args: ['-y', '@mcp/filesystem'] },
    });
    await mgr.connect('filesystem');
    mocks.stdioCtor.mockClear();

    mgr.updateServerDefs({
      filesystem: { command: 'npx', args: ['-y', '@mcp/filesystem-v2'] },
    });
    // disconnect() deletes the map entry synchronously (race-safe).
    expect(mgr.getStatus().filesystem.status).toBe('not_connected');

    // Next call reconnects with the NEW def.
    const conn = await mgr.connect('filesystem');
    expect(conn).not.toBeNull();
    expect(mocks.stdioCtor).toHaveBeenCalledTimes(1);
    expect(mocks.stdioCtor.mock.calls[0][0].args).toEqual(['-y', '@mcp/filesystem-v2']);
  });

  it('a server REMOVED from the config is disconnected and no longer connectable', async () => {
    const mgr = makeManager({
      filesystem: { command: 'npx', args: ['-y', '@mcp/filesystem'] },
      github: { command: 'npx', args: ['-y', '@mcp/github'] },
    });
    await mgr.connect('github');

    mgr.updateServerDefs({
      filesystem: { command: 'npx', args: ['-y', '@mcp/filesystem'] },
    });

    expect(mgr.serverNames).toEqual(['filesystem']);
    expect(mgr.getStatus().github).toBeUndefined();
    expect(await mgr.connect('github')).toBeNull();
  });

  it('a CHANGED def clears the 60s failure backoff (config edit = explicit fix attempt)', async () => {
    const mgr = makeManager({
      filesystem: { command: 'npx', args: ['-y', '@mcp/filesystem'] },
    });
    // Fail the first connect → backoff engaged.
    mocks.mockConnect.mockRejectedValueOnce(new Error('spawn failed'));
    expect(await mgr.connect('filesystem')).toBeNull();
    expect(mgr.getFailureAgeSeconds('filesystem')).not.toBeNull();

    // Within the backoff window a retry is refused...
    mocks.mockConnect.mockResolvedValue(undefined);
    expect(await mgr.connect('filesystem')).toBeNull();

    // ...but a def CHANGE clears the backoff and the next call connects.
    mgr.updateServerDefs({
      filesystem: { command: 'npx', args: ['-y', '@mcp/filesystem-fixed'] },
    });
    expect(mgr.getFailureAgeSeconds('filesystem')).toBeNull();
    const conn = await mgr.connect('filesystem');
    expect(conn).not.toBeNull();
    expect(conn.status).toBe('connected');
  });
});

describe('closeIdle interval-leak fix (P2.2 G5)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    mocks.mockConnect.mockResolvedValue(undefined);
    mocks.mockListTools.mockResolvedValue({
      tools: [{ name: 'read_file', description: 'Read a file from disk' }],
    });
    mocks.mockClose.mockResolvedValue(undefined);
    mocks.mockTransportClose.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('closeIdle clears the 60s sweep interval when the connection map empties', async () => {
    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval');
    const mgr = makeManager({
      filesystem: { command: 'npx', args: ['-y', '@mcp/filesystem'] },
    });
    await mgr.connect('filesystem');

    // Age the sole connection past IDLE_TIMEOUT_MS and sweep it.
    vi.advanceTimersByTime(11 * 60_000);
    await mgr.closeIdle();

    expect(mgr.getStatus().filesystem.status).toBe('not_connected');
    // The interval was cleared — a session-scoped manager with no live
    // connections must not keep ticking past cache eviction.
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1);
  });

  it('closeIdle keeps the interval while ANY connection remains', async () => {
    const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval');
    mocks.mockCallTool.mockResolvedValue({
      content: [{ type: 'text', text: 'tool result' }],
    });
    const mgr = makeManager();
    await mgr.connect('filesystem');
    await mgr.connect('github');

    // Keep github fresh at t=6min so only filesystem is idle-eligible when
    // the sweep crosses the 10-minute threshold.
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    await mgr.callTool('github', 'read_file', {});
    await vi.advanceTimersByTimeAsync(5 * 60_000);

    expect(mgr.getStatus().filesystem.status).toBe('not_connected');
    expect(mgr.getStatus().github.status).toBe('connected');
    // Map is non-empty — the sweep interval must keep running.
    expect(clearIntervalSpy).not.toHaveBeenCalled();
  });

  it('a connect AFTER the sweep emptied the map restarts the interval', async () => {
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
    const mgr = makeManager({
      filesystem: { command: 'npx', args: ['-y', '@mcp/filesystem'] },
    });
    await mgr.connect('filesystem');
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(11 * 60_000);
    await mgr.closeIdle(); // empties map → interval cleared

    const conn = await mgr.connect('filesystem');
    expect(conn).not.toBeNull();
    // #startIdleTimer bootstrapped a fresh interval.
    expect(setIntervalSpy).toHaveBeenCalledTimes(2);
  });
});
