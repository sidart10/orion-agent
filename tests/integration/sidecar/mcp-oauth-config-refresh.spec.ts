// @vitest-environment node
/**
 * MCP OAuth — config snapshot refresh (P4.2, G16) — integration variant
 *
 * Scenario locked here: the user adds a remote OAuth server to the vault
 * `.mcp.json` MID-PROCESS (the Settings/Studio UI writes it via Rust), then
 * clicks "Sign in". Before the 2026-06-11 fix the sidecar resolved the server
 * against a boot-time snapshot and `mcp_oauth_start_flow` failed with
 * "Unknown MCP server" until restart. The handler now calls
 * `refreshMcpConfigSnapshot()` on every invocation, so the freshly written
 * server resolves and the OAuth flow starts.
 *
 * This spec drives the REAL pieces end-to-end:
 *   - real fs (temp project dir + temp vault root, mid-process disk write)
 *   - real `loadMcpConfig` via the real extracted snapshot module
 *     (`config/mcp-config-snapshot.mjs`, re-exported by sdk-runner.mjs)
 *   - real `OAuthSingleton.startFlow` (stub callback server + injected
 *     client/transport factories, same pattern as
 *     mcp-oauth-singleton-lifecycle.spec.ts)
 *
 * The `startFlowCommand` helper mirrors the sdk-runner.mjs
 * `case "mcp_oauth_start_flow"` body VERBATIM (resolution expression +
 * "Unknown MCP server" throw). The unit spec
 * (tests/unit/sidecar/config/mcp-config-snapshot.spec.ts) source-locks the
 * handler to that exact expression, so the mirror cannot silently drift.
 * (sdk-runner.mjs itself cannot be imported in tests — its module body calls
 * main() and its transitive chain pulls in node:sqlite consumers.)
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Stubs (same shapes as mcp-oauth-singleton-lifecycle.spec.ts)
// ---------------------------------------------------------------------------

class UnauthorizedError extends Error {
  constructor(message = 'Unauthorized') {
    super(message);
    this.name = 'UnauthorizedError';
  }
}

let stateCounter = 0;

/** MCP client stub: drives the provider redirect, then reports 401 (flow started). */
class StubClient {
  async connect(transport: any) {
    stateCounter += 1;
    await transport.__authProvider.redirectToAuthorization(
      new URL(`https://auth.example/authorize?state=state-${stateCounter}`),
    );
    throw new UnauthorizedError();
  }

  async close() {
    return undefined;
  }
}

class StubTransport {
  __url: URL;
  __authProvider: any;

  constructor(url: URL, opts: { authProvider?: any } = {}) {
    this.__url = url;
    this.__authProvider = opts.authProvider;
  }

  async finishAuth(_code: string) {
    return undefined;
  }
}

type StubCallbackServer = {
  isListening: boolean;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  waitForCallback: ReturnType<typeof vi.fn>;
  cancelWaiter: ReturnType<typeof vi.fn>;
  pendingStates: () => string[];
};

function makeStubCallbackServer(): StubCallbackServer {
  const pending = new Map<string, (v: { state: string; code: string }) => void>();
  return {
    isListening: false,
    start: vi.fn(async function (this: StubCallbackServer) {
      this.isListening = true;
      return 19876;
    }),
    stop: vi.fn(async function (this: StubCallbackServer) {
      this.isListening = false;
    }),
    waitForCallback: vi.fn(
      async (state: string) =>
        await new Promise<{ state: string; code: string }>((resolve) => {
          pending.set(state, resolve);
        }),
    ),
    cancelWaiter: vi.fn((state: string) => pending.delete(state)),
    pendingStates: () => [...pending.keys()],
  };
}

// ---------------------------------------------------------------------------
// Env + temp dirs
// ---------------------------------------------------------------------------

const ORIGINAL_PROJECT_DIR = process.env.CLAUDE_PROJECT_DIR;
const ORIGINAL_VAULT_ROOT = process.env.ORION_VAULT_ROOT;

let projectDir: string;
let vaultRoot: string;

beforeEach(() => {
  stateCounter = 0;
  projectDir = mkdtempSync(join(tmpdir(), 'orion-test-mcp-refresh-proj-'));
  vaultRoot = mkdtempSync(join(tmpdir(), 'orion-test-mcp-refresh-vault-'));
  // Point the loader at OUR temp dirs — never the repo's real .mcp.json or a
  // signed-in dev vault.
  process.env.CLAUDE_PROJECT_DIR = projectDir;
  process.env.ORION_VAULT_ROOT = vaultRoot;
});

afterEach(() => {
  rmSync(projectDir, { recursive: true, force: true });
  rmSync(vaultRoot, { recursive: true, force: true });
  if (ORIGINAL_PROJECT_DIR === undefined) delete process.env.CLAUDE_PROJECT_DIR;
  else process.env.CLAUDE_PROJECT_DIR = ORIGINAL_PROJECT_DIR;
  if (ORIGINAL_VAULT_ROOT === undefined) delete process.env.ORION_VAULT_ROOT;
  else process.env.ORION_VAULT_ROOT = ORIGINAL_VAULT_ROOT;
});

async function loadModules() {
  vi.resetModules();
  const snapshotMod = await import(
    '../../../src-tauri/sidecar/config/mcp-config-snapshot.mjs'
  );
  const singletonMod = await import(
    '../../../src-tauri/sidecar/engine/mcp-oauth/oauth-singleton.mjs'
  );
  return {
    refreshMcpConfigSnapshot: (snapshotMod as any).refreshMcpConfigSnapshot as () => {
      mcpServers: Record<string, any>;
      allowedTools: string[];
    },
    OAuthSingleton: (singletonMod as any).OAuthSingleton,
  };
}

/**
 * VERBATIM mirror of the sdk-runner.mjs `case "mcp_oauth_start_flow"`
 * resolution body (the unit spec source-locks the handler to this exact
 * expression). Returns the startFlow result or throws "Unknown MCP server".
 */
async function startFlowCommand(
  oauthSingleton: any,
  refreshMcpConfigSnapshot: () => { mcpServers: Record<string, any> },
  serverName: string,
) {
  const serverDef = refreshMcpConfigSnapshot()?.mcpServers?.[serverName];
  if (!serverDef) {
    throw new Error(`Unknown MCP server: ${serverName}`);
  }
  return await oauthSingleton.startFlow(serverName, serverDef);
}

// ---------------------------------------------------------------------------
// The mid-process write scenario
// ---------------------------------------------------------------------------

describe('mcp_oauth_start_flow after mid-process vault .mcp.json write (P4.2)', () => {
  it(
    'a server written to the vault .mcp.json AFTER boot starts an OAuth flow (no "Unknown MCP server")',
    async () => {
      const { refreshMcpConfigSnapshot, OAuthSingleton } = await loadModules();
      const callbackServer = makeStubCallbackServer();
      const singleton = new OAuthSingleton({
        vaultRoot,
        callbackServerFactory: () => callbackServer,
        clientFactory: () => new StubClient(),
        transportFactory: ({ url, provider }: any) =>
          new StubTransport(url, { authProvider: provider }),
      });

      try {
        // Boot: snapshot loaded with NO servers on disk.
        const boot = refreshMcpConfigSnapshot();
        expect(boot.mcpServers).toEqual({});

        // Pre-write: the handler rejects exactly like sdk-runner does.
        await expect(
          startFlowCommand(singleton, refreshMcpConfigSnapshot, 'linear'),
        ).rejects.toThrow('Unknown MCP server: linear');

        // MID-PROCESS: the Settings UI writes the canonical remote OAuth
        // entry to the vault .mcp.json (via Rust add_mcp_server_entry).
        writeFileSync(
          join(vaultRoot, '.mcp.json'),
          JSON.stringify({
            mcpServers: {
              linear: {
                type: 'http',
                url: 'https://mcp.example.test/mcp',
                auth: 'oauth',
              },
            },
          }),
        );

        // Same command, NO restart: the per-call refresh resolves the
        // freshly written server and the real flow starts.
        const result = await startFlowCommand(
          singleton,
          refreshMcpConfigSnapshot,
          'linear',
        );
        expect(result).toEqual({ status: 'started', server: 'linear' });
        expect(callbackServer.start).toHaveBeenCalledTimes(1);
        expect(callbackServer.pendingStates()).toHaveLength(1);
        expect(singleton.hasActiveFlow('linear')).toBe(true);
      } finally {
        await singleton.shutdown();
      }
    },
    30_000,
  );

  it(
    'a server present at boot but later REMOVED returns "Unknown MCP server" (refresh, not cache)',
    async () => {
      const { refreshMcpConfigSnapshot, OAuthSingleton } = await loadModules();
      const singleton = new OAuthSingleton({
        vaultRoot,
        callbackServerFactory: () => makeStubCallbackServer(),
        clientFactory: () => new StubClient(),
        transportFactory: ({ url, provider }: any) =>
          new StubTransport(url, { authProvider: provider }),
      });

      try {
        writeFileSync(
          join(vaultRoot, '.mcp.json'),
          JSON.stringify({
            mcpServers: {
              ghost: {
                type: 'http',
                url: 'https://mcp.example.test/mcp',
                auth: 'oauth',
              },
            },
          }),
        );
        // Boot sees the server.
        expect(refreshMcpConfigSnapshot().mcpServers).toHaveProperty('ghost');

        // Mid-process removal (user deletes the entry in Settings).
        writeFileSync(
          join(vaultRoot, '.mcp.json'),
          JSON.stringify({ mcpServers: {} }),
        );

        // The handler re-reads disk — no stale boot cache keeps it alive.
        await expect(
          startFlowCommand(singleton, refreshMcpConfigSnapshot, 'ghost'),
        ).rejects.toThrow('Unknown MCP server: ghost');
      } finally {
        await singleton.shutdown();
      }
    },
    30_000,
  );
});
