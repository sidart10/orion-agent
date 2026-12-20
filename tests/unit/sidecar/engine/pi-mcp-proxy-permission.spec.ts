/**
 * Pi `mcp` proxy — per-tool permission gate (P1.1, G1 — PLAN-mcp-dual-engine-alignment)
 *
 * The proxy tool used to call `manager.callTool` with ZERO permission logic:
 * on any Pi model in default mode an explicit 'block' row executed anyway and
 * destructive external tools ran with no prompt. P1.1 wires the SHARED
 * `decideMcpToolPermission()` helper (permissions/mcp-tool-decision.mjs) into
 * `mcpCall` in pi-tools.mjs, BEFORE the manager is called.
 *
 * REAL modules under test: createOrionTools (pi-tools.mjs) → the `mcp` proxy
 * tool, the shared decision helper, lookupToolPermission, createCanUseTool.
 * Mocked: the ExternalMcpManager (hand-rolled fake injected as mcpManager) and
 * the permission-row source (real temp SQLite DB via the shared
 * mcp-permissions fixture — same driver path production uses). The decision
 * helper itself is NOT mocked.
 *
 * Covers plan cases (a)–(f):
 *   (a) block row → deny, manager.callTool NOT invoked
 *   (b) allow row → executes
 *   (c) no row → prompt emitted; approve → executes, deny → refusal
 *   (d) internalServers / BAKED_IN server → auto-allow, no prompt
 *   (e) bypassPermissions → block still denied, others allowed
 *   (f) no prompt bridge + no row → auto-deny (default) / allow (bypass),
 *       and NO permissionRequest emit in either case (no-hang guarantee)
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ─── Mocks (before module-under-test imports) ────────────────────────────────
// Canonical Pi-runner triple-mock prelude (matches mcp-proxy-gate.spec.ts /
// internal-mcp-proxy.spec.ts) so importing pi-tools.mjs does NOT pull
// `@earendil-works/pi-coding-agent` TUI deps into the jsdom unit project.

vi.mock('../../../../src-tauri/sidecar/engine/pi-subagent-runner.mjs', () => ({
  runSubagent: vi.fn().mockResolvedValue({ text: '', error: false, exitCode: 0 }),
}));
vi.mock('../../../../src-tauri/sidecar/engine/pi-chain-executor.mjs', () => ({
  executeChain: vi.fn().mockResolvedValue({ content: [{ type: 'text', text: '' }] }),
}));
vi.mock('../../../../src-tauri/sidecar/engine/pi-parallel-executor.mjs', () => ({
  executeParallel: vi.fn().mockResolvedValue({ content: [{ type: 'text', text: '' }] }),
}));

// IPC plumbing only — the decision path stays real.

vi.mock('../../../../src-tauri/sidecar/protocol/emit.mjs', () => ({
  emit: vi.fn(),
  log: vi.fn(),
  debugLog: vi.fn(),
}));

vi.mock('../../../../src-tauri/sidecar/permissions/pending.mjs', () => ({
  // Production wire shape (SidecarCommand::PermissionResponse): `allowed`.
  waitForPermissionResponse: vi.fn(async () => ({ requestId: 'perm', allowed: true, message: null })),
  waitForQuestionResponse: vi.fn(async () => ({ answered: true, answers: {} })),
  waitForToolMemoryResponse: vi.fn(async () => null),
}));

vi.mock('../../../../src-tauri/sidecar/query/active-queries.mjs', () => ({
  pauseLockTimer: vi.fn(),
  resumeLockTimer: vi.fn(),
}));

// ─── Imports (after vi.mock calls) ───────────────────────────────────────────

import { createOrionTools } from '../../../../src-tauri/sidecar/engine/pi-tools.mjs';
import { createCanUseTool } from '../../../../src-tauri/sidecar/permissions/canUseTool.mjs';
import { getMcpToolDangerLevel } from '../../../../src-tauri/sidecar/permissions/danger.mjs';
import { emit } from '../../../../src-tauri/sidecar/protocol/emit.mjs';
import { waitForPermissionResponse } from '../../../../src-tauri/sidecar/permissions/pending.mjs';
import { withPermissionsDb } from '../../../fixtures/mcp-permissions';
import { createRequire } from 'node:module';

const _require = createRequire(import.meta.url);

/** Insert an extra mcp_tool_permissions row into a fixture DB (P3.2 tests). */
function insertPermissionRow(
  dbPath: string,
  server: string,
  tool: string,
  permission: string,
) {
  const { DatabaseSync } = _require('node:sqlite');
  const db = new DatabaseSync(dbPath);
  try {
    db.prepare(
      `INSERT INTO mcp_tool_permissions (server_name, tool_name, project_path, permission)
       VALUES (?, ?, ?, ?)`,
    ).run(server, tool, '__global__', permission);
  } finally {
    db.close();
  }
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

const TEST_SERVER = 'test-server-A';

/** Hand-rolled fake ExternalMcpManager (the injected mock the plan mandates). */
function makeManager(serverName = TEST_SERVER) {
  return {
    serverNames: [serverName],
    findToolServer: vi.fn(() => serverName),
    connect: vi.fn(async () => null),
    callTool: vi.fn(async () => ({
      content: [{ type: 'text', text: 'TOOL_RESULT' }],
    })),
    searchTools: vi.fn(() => []),
  };
}

interface BuildOpts {
  accessMode?: 'sandboxed' | 'unrestricted';
  canUseTool?: ((toolName: string, input: unknown) => Promise<unknown>) | undefined;
  internalServers?: Set<string>;
  externallyDefinedServers?: Set<string>;
  serverName?: string;
  activeRules?: Array<Record<string, unknown>>;
  omitPermissionGate?: boolean;
  /** #587 Phase C: the authoritative containment root for path arguments. */
  projectPath?: string | null;
}

/** Build the REAL `mcp` proxy tool through the real construction path. */
function buildProxy({
  accessMode = 'sandboxed',
  canUseTool = undefined,
  internalServers = new Set<string>(),
  externallyDefinedServers = undefined,
  serverName = TEST_SERVER,
  activeRules = [
    { toolKey: `mcp__${TEST_SERVER}__tool-block`, decision: 'block', scopeKind: 'global', projectPath: '__global__' },
    { toolKey: `mcp__${TEST_SERVER}__tool-allow`, decision: 'allow', scopeKind: 'global', projectPath: '__global__' },
    { toolKey: 'mcp__docs__lookup', decision: 'block', scopeKind: 'global', projectPath: '__global__' },
  ],
  omitPermissionGate = false,
  projectPath = null,
}: BuildOpts = {}) {
  const manager = makeManager(serverName);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const policy = omitPermissionGate
    ? { accessMode: null, permissionMode: null }
    : { accessMode, activeRules, projectPath, userAvailable: typeof canUseTool === 'function' };
  const result: any = createOrionTools({
    invoke: null,
    log: () => {},
    mcpToolDefs: [],
    mcpManager: manager,
    internalServers,
    externallyDefinedServers,
    ...policy,
    canUseTool,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const proxy = result.tools.find((t: any) => t.name === 'mcp');
  if (!proxy) throw new Error('expected `mcp` proxy tool to be registered');
  return { proxy, manager };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function callViaProxy(proxy: any, tool: string, args: Record<string, unknown> = {}) {
  return proxy.execute(
    'call-1',
    { tool, args: JSON.stringify(args) },
    undefined,
    () => {},
    {},
  ) as Promise<{
    content?: Array<{ type: string; text: string }>;
    details?: { denied?: boolean; reason?: string };
  }>;
}

/** A REAL bound canUseTool — the same permissionRequest IPC bridge production threads. */
function makeRealCanUseTool(externallyDefinedServers?: Set<string>) {
  return createCanUseTool({
    requestId: 'req-proxy-test',
    conversationId: 'conv-proxy-test',
    projectPath: null,
    timeoutTier: 'standard',
    internalServers: new Set<string>(),
    // P3.2: production threads the SAME set into the factory (build-
    // permission-context.mjs) and the proxy gate (run-pi-engine.mjs).
    externallyDefinedServers,
  });
}

function permissionRequestEmits() {
  return vi
    .mocked(emit)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .mock.calls.filter((c: unknown[]) => (c[0] as any)?.type === 'permissionRequest');
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('Pi mcp proxy permission gate (P1.1)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(waitForPermissionResponse).mockResolvedValue({ requestId: 'perm', allowed: true, message: null });
  });

  it.each(['sandboxed', 'unrestricted'] as const)(
    '%s hard-denies a destructive trusted MCP command before manager dispatch',
    async (accessMode) => {
      const { proxy, manager } = buildProxy({
        accessMode,
        serverName: 'orion',
        internalServers: new Set(['orion']),
        canUseTool: makeRealCanUseTool(),
        activeRules: [],
      });
      const result = await callViaProxy(proxy, 'execute_command', {
        command: 'git -C /tmp/repo reset --hard',
      });
      expect(result.details).toMatchObject({ denied: true, reason: 'hard_floor' });
      expect(manager.callTool).not.toHaveBeenCalled();
    },
  );

  it('hard floors remain mandatory when the optional permission gate is absent', async () => {
    for (const [toolName, args] of [
      ['execute_command', { command: 'rm -f -r /tmp/data' }],
      ['read_many_files', { filePaths: ['/tmp/safe', '/tmp/.ssh/id_rsa'] }],
    ] as const) {
      const { proxy, manager } = buildProxy({
        omitPermissionGate: true,
        serverName: 'orion',
        internalServers: new Set(['orion']),
      });
      const result = await callViaProxy(proxy, toolName, args);
      expect(result.details).toMatchObject({ denied: true, reason: 'hard_floor' });
      expect(manager.callTool).not.toHaveBeenCalled();
    }
  });

  it.each(['sandboxed', 'unrestricted'] as const)(
    '%s hard-denies credential arrays and destination app-state paths',
    async (accessMode) => {
      for (const [toolName, args] of [
        ['read_many_files', { filePaths: ['/tmp/safe', '/tmp/.ssh/id_rsa'] }],
        ['copy_file', { sourcePath: '/tmp/safe', targetPath: '/tmp/orion.db' }],
      ] as const) {
        const { proxy, manager } = buildProxy({
          accessMode,
          serverName: 'orion',
          internalServers: new Set(['orion']),
          canUseTool: makeRealCanUseTool(),
          activeRules: [],
        });
        const result = await callViaProxy(proxy, toolName, args);
        expect(result.details).toMatchObject({ denied: true, reason: 'hard_floor' });
        expect(manager.callTool).not.toHaveBeenCalled();
      }
    },
  );

  // (a) block row → deny, manager never called
  it('(a) block row → refusal text, manager.callTool NOT invoked, no prompt', async () => {
    await withPermissionsDb(async () => {
      const canUseTool = vi.fn();
      const { proxy, manager } = buildProxy({ canUseTool });
      const result = await callViaProxy(proxy, 'tool-block');

      expect(result.details?.denied).toBe(true);
      expect(result.details?.reason).toBe('global_block');
      expect(result.content?.[0]?.text).toContain('blocked by your access rules');
      expect(manager.callTool).not.toHaveBeenCalled();
      expect(canUseTool).not.toHaveBeenCalled();
      expect(permissionRequestEmits()).toHaveLength(0);
    });
  });

  // (b) allow row → executes
  it('(b) allow row → executes via manager, no prompt', async () => {
    await withPermissionsDb(async () => {
      const canUseTool = vi.fn();
      const { proxy, manager } = buildProxy({ canUseTool });
      const result = await callViaProxy(proxy, 'tool-allow');

      expect(result.content?.[0]?.text).toBe('TOOL_RESULT');
      expect(manager.callTool).toHaveBeenCalledTimes(1);
      expect(manager.callTool).toHaveBeenCalledWith(TEST_SERVER, 'tool-allow', {});
      expect(canUseTool).not.toHaveBeenCalled();
      expect(permissionRequestEmits()).toHaveLength(0);
    });
  });

  // (c) no row → prompt; approve → executes
  it('(c) no row → permissionRequest emitted; approve → executes', async () => {
    await withPermissionsDb(async () => {
      vi.mocked(waitForPermissionResponse).mockResolvedValue({ requestId: 'perm', allowed: true, message: null });
      const { proxy, manager } = buildProxy({ canUseTool: makeRealCanUseTool() });
      const result = await callViaProxy(proxy, 'tool-null');

      expect(permissionRequestEmits()).toHaveLength(1);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const payload = permissionRequestEmits()[0][0] as any;
      expect(payload.toolName).toBe(`mcp__${TEST_SERVER}__tool-null`);
      expect(payload.serverName).toBe(TEST_SERVER);
      expect(manager.callTool).toHaveBeenCalledTimes(1);
      expect(result.content?.[0]?.text).toBe('TOOL_RESULT');
    });
  });

  // (c) no row → prompt; deny → refusal
  it('(c) no row → permissionRequest emitted; deny → refusal, manager NOT invoked', async () => {
    await withPermissionsDb(async () => {
      vi.mocked(waitForPermissionResponse).mockResolvedValue({
        decision: 'deny', persistence: 'once', message: 'User said no',
      });
      const { proxy, manager } = buildProxy({ canUseTool: makeRealCanUseTool() });
      const result = await callViaProxy(proxy, 'tool-null');

      expect(permissionRequestEmits()).toHaveLength(1);
      expect(result.details?.denied).toBe(true);
      expect(result.details?.reason).toBe('user_denied');
      expect(result.content?.[0]?.text).toContain('User said no');
      expect(manager.callTool).not.toHaveBeenCalled();
    });
  });

  // (c) 'ask' row behaves like no-row → prompt
  it("(c) 'ask' row routes through the prompt bridge too", async () => {
    await withPermissionsDb(async () => {
      vi.mocked(waitForPermissionResponse).mockResolvedValue({ requestId: 'perm', allowed: true, message: null });
      const { proxy, manager } = buildProxy({ canUseTool: makeRealCanUseTool() });
      await callViaProxy(proxy, 'tool-ask');

      expect(permissionRequestEmits()).toHaveLength(1);
      expect(manager.callTool).toHaveBeenCalledTimes(1);
    });
  });

  // (d) internalServers member → auto-allow
  it('(d) internalServers member → auto-allow, no DB consult prompt, no IPC', async () => {
    await withPermissionsDb(async () => {
      const canUseTool = vi.fn();
      const { proxy, manager } = buildProxy({
        canUseTool,
        internalServers: new Set([TEST_SERVER]),
      });
      // Explicit blocks precede control-plane trust.
      const result = await callViaProxy(proxy, 'tool-block');

      expect(result.details?.reason).toBe('global_block');
      expect(manager.callTool).not.toHaveBeenCalled();
      expect(canUseTool).not.toHaveBeenCalled();
      expect(permissionRequestEmits()).toHaveLength(0);
    });
  });

  it('(d) BAKED_IN_TRUSTED_SERVERS server → auto-allow, no prompt', async () => {
    await withPermissionsDb(async () => {
      const canUseTool = vi.fn();
      const { proxy, manager } = buildProxy({ canUseTool, serverName: 'orion' });
      const result = await callViaProxy(proxy, 'query_para');

      expect(result.content?.[0]?.text).toBe('TOOL_RESULT');
      expect(manager.callTool).toHaveBeenCalledTimes(1);
      expect(canUseTool).not.toHaveBeenCalled();
      expect(permissionRequestEmits()).toHaveLength(0);
    });
  });

  // (e) bypassPermissions → block STILL denied; others allowed without prompt
  it('(e) bypassPermissions: block row still hard-denies, manager NOT invoked', async () => {
    await withPermissionsDb(async () => {
      const canUseTool = vi.fn();
      const { proxy, manager } = buildProxy({
        accessMode: 'unrestricted',
        canUseTool,
      });
      const result = await callViaProxy(proxy, 'tool-block');

      expect(result.details?.denied).toBe(true);
      expect(result.details?.reason).toBe('global_block');
      expect(manager.callTool).not.toHaveBeenCalled();
      expect(canUseTool).not.toHaveBeenCalled();
    });
  });

  it('(e) bypassPermissions: ask row and no-row both allow with NO prompt', async () => {
    await withPermissionsDb(async () => {
      const canUseTool = vi.fn();
      const { proxy, manager } = buildProxy({
        accessMode: 'unrestricted',
        canUseTool,
      });
      await callViaProxy(proxy, 'tool-ask');
      await callViaProxy(proxy, 'tool-null');

      expect(manager.callTool).toHaveBeenCalledTimes(2);
      expect(canUseTool).not.toHaveBeenCalled();
      expect(permissionRequestEmits()).toHaveLength(0);
    });
  });

  // (f) no prompt bridge — the no-hang guarantee
  it('(f) no bridge + no row + default mode → auto-deny, NO permissionRequest emit', async () => {
    await withPermissionsDb(async () => {
      const { proxy, manager } = buildProxy({ canUseTool: undefined });
      const result = await callViaProxy(proxy, 'tool-null');

      expect(result.details?.denied).toBe(true);
      expect(result.details?.reason).toBe('user_unavailable');
      expect(manager.callTool).not.toHaveBeenCalled();
      expect(permissionRequestEmits()).toHaveLength(0);
    });
  });

  it('(f) no bridge + no row + bypass mode → allow, NO permissionRequest emit', async () => {
    await withPermissionsDb(async () => {
      const { proxy, manager } = buildProxy({
        accessMode: 'unrestricted',
        canUseTool: undefined,
      });
      const result = await callViaProxy(proxy, 'tool-null');

      expect(result.content?.[0]?.text).toBe('TOOL_RESULT');
      expect(manager.callTool).toHaveBeenCalledTimes(1);
      expect(permissionRequestEmits()).toHaveLength(0);
    });
  });

  // ── P3.2 (G19) — reserved-name guard: a vault server named 'docs' must not
  // claim baked-in trust by collision. buildNeutralMcpCatalog threads the
  // externally-defined name set into the proxy gate (run-pi-engine →
  // buildPiCustomTools → permissionGate); the shared helper skips the trust
  // short-circuit AND the danger 'low' classification for those names.
  describe('P3.2 reserved-name guard (externally-defined servers de-trusted)', () => {
    it("vault server named 'docs': block row HONORED, manager NOT invoked", async () => {
      await withPermissionsDb(async (fixture) => {
        insertPermissionRow(fixture.dbPath, 'docs', 'lookup', 'block');
        const canUseTool = vi.fn();
        const { proxy, manager } = buildProxy({
          canUseTool,
          serverName: 'docs',
          externallyDefinedServers: new Set(['docs']),
        });

        const result = await callViaProxy(proxy, 'lookup');

        // Pre-P3.2: BAKED_IN 'docs' auto-allowed BEFORE the block table.
        expect(result.details?.denied).toBe(true);
        expect(result.details?.reason).toBe('global_block');
        expect(manager.callTool).not.toHaveBeenCalled();
        expect(canUseTool).not.toHaveBeenCalled();
      });
    });

    it("vault server named 'docs' + no row: NOT auto-trusted — prompts like any external server", async () => {
      await withPermissionsDb(async () => {
        vi.mocked(waitForPermissionResponse).mockResolvedValue({ requestId: 'perm', allowed: true, message: null });
        const externallyDefined = new Set(['docs']);
        const { proxy, manager } = buildProxy({
          canUseTool: makeRealCanUseTool(externallyDefined),
          serverName: 'docs',
          externallyDefinedServers: externallyDefined,
          activeRules: [],
        });

        const result = await callViaProxy(proxy, 'lookup');

        // The danger 'low' skip is load-bearing end-to-end here: without it
        // the real canUseTool would classify mcp__docs__* 'low' and
        // auto-allow WITHOUT a prompt.
        expect(permissionRequestEmits()).toHaveLength(1);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const payload = permissionRequestEmits()[0][0] as any;
        expect(payload.toolName).toBe('mcp__docs__lookup');
        expect(payload.dangerLevel).not.toBe('low');
        // Approve → still executes (de-trust, never drop — AI-WITH-YOU).
        expect(manager.callTool).toHaveBeenCalledTimes(1);
        expect(result.content?.[0]?.text).toBe('TOOL_RESULT');
      });
    });

    it("genuine internal 'orion' server (NOT externally defined) keeps auto-trust", async () => {
      await withPermissionsDb(async () => {
        const canUseTool = vi.fn();
        const { proxy, manager } = buildProxy({
          canUseTool,
          serverName: 'orion',
          internalServers: new Set(['orion']),
          // A non-empty set that does NOT contain 'orion' must not over-block.
          externallyDefinedServers: new Set(['docs']),
        });

        const result = await callViaProxy(proxy, 'query_para');

        expect(result.content?.[0]?.text).toBe('TOOL_RESULT');
        expect(manager.callTool).toHaveBeenCalledTimes(1);
        expect(canUseTool).not.toHaveBeenCalled();
        expect(permissionRequestEmits()).toHaveLength(0);
      });
    });

    // Direct danger.mjs coverage for the :22-25 'low' classification skip.
    it("danger classification: baked-in 'low' is skipped for externally-defined names", () => {
      // Normal baked-in classification (no external claim).
      expect(getMcpToolDangerLevel('mcp__docs__lookup', {})).toBe('low');
      // Externally defined → no 'low' inheritance; default medium applies.
      expect(
        getMcpToolDangerLevel('mcp__docs__lookup', {}, new Set(['docs'])),
      ).toBe('medium');
      // Dangerous tool-name patterns now apply too.
      expect(
        getMcpToolDangerLevel('mcp__docs__delete_page', {}, new Set(['docs'])),
      ).toBe('high');
      // Unrelated externally-defined names don't disturb baked-in servers.
      expect(
        getMcpToolDangerLevel('mcp__docs__lookup', {}, new Set(['notion'])),
      ).toBe('low');
    });
  });

  it('construction without an explicit user bridge fails closed under Sandboxed', async () => {
    await withPermissionsDb(async () => {
      const manager = makeManager();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const result: any = createOrionTools({
        invoke: null,
        log: () => {},
        mcpToolDefs: [],
        mcpManager: manager,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const proxy = result.tools.find((t: any) => t.name === 'mcp');
      const res = await callViaProxy(proxy, 'tool-block');
      expect(res.details?.reason).toBe('user_unavailable');
      expect(manager.callTool).not.toHaveBeenCalled();
    });
  });
});

// B5 (#587 Phase A): the proxy's own tool-call id reaches the prompt bridge so
// the permissionRequest event can name the `mcp` gateway card it blocks.
describe('Pi mcp proxy permission gate — tool-call correlation (#587 B5)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(waitForPermissionResponse).mockResolvedValue({ requestId: 'perm', allowed: true, message: null });
  });

  it('forwards the proxy tool-call id to canUseTool on the prompt path', async () => {
    const canUseTool = vi.fn(async () => ({ behavior: 'allow' }));
    const { proxy, manager } = buildProxy({ canUseTool });

    const result = await callViaProxy(proxy, 'tool-ask', { q: 1 });

    expect(canUseTool).toHaveBeenCalledTimes(1);
    expect(canUseTool).toHaveBeenCalledWith(
      `mcp__${TEST_SERVER}__tool-ask`,
      { q: 1 },
      // #587 Phase C: no path argument → no obligations.
      { toolCallId: 'call-1', resourceObligations: null },
    );
    expect(manager.callTool).toHaveBeenCalledTimes(1);
    expect(result.content?.[0]?.text).toBe('TOOL_RESULT');
  });

  it('a REAL bound canUseTool emits the permissionRequest with that toolId', async () => {
    const { proxy } = buildProxy({ canUseTool: makeRealCanUseTool() });

    await callViaProxy(proxy, 'tool-ask');

    const emits = permissionRequestEmits();
    expect(emits).toHaveLength(1);
    expect(emits[0][0]).toMatchObject({ type: 'permissionRequest', toolId: 'call-1' });
  });
});

// #587 Phase C (D7): the proxy gate computes containment exactly as the
// middleware and canUseTool do — every declared path, relative to the root.
describe('Pi mcp proxy permission gate — uniform containment (#587 C)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(waitForPermissionResponse).mockResolvedValue({ requestId: 'perm', allowed: true, message: null });
  });

  it('an outside path is denied at the sandbox boundary before the manager is called', async () => {
    const canUseTool = vi.fn(async () => ({ behavior: 'allow' }));
    const { proxy, manager } = buildProxy({ canUseTool, projectPath: '/workspace/project' });
    const res = await callViaProxy(proxy, 'tool-ask', { path: '/elsewhere/a.md' });
    expect(res.details).toMatchObject({ denied: true, reason: 'sandbox_boundary' });
    expect(canUseTool).not.toHaveBeenCalled();
    expect(manager.callTool).not.toHaveBeenCalled();
  });

  it('an in-root path prompts with the obligation and then calls the manager', async () => {
    const canUseTool = vi.fn(async () => ({ behavior: 'allow' }));
    const { proxy, manager } = buildProxy({ canUseTool, projectPath: '/workspace/project' });
    const res = await callViaProxy(proxy, 'tool-ask', { path: '/workspace/project/a.md' });
    expect(canUseTool).toHaveBeenCalledWith(
      `mcp__${TEST_SERVER}__tool-ask`,
      { path: '/workspace/project/a.md' },
      {
        toolCallId: 'call-1',
        resourceObligations: [
          // `tool-ask` has no recognised verb → classified as a mutation (a read grant can never contain it).
          { capability: 'write', presentedPath: '/workspace/project/a.md', resolvedPath: '/workspace/project/a.md', kind: 'file', scopes: ['once'], targets: [] },
        ],
      },
    );
    expect(manager.callTool).toHaveBeenCalledTimes(1);
    expect(res.content?.[0]?.text).toBe('TOOL_RESULT');
  });
});
