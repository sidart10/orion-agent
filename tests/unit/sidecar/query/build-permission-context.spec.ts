/**
 * Tests for buildPermissionContext — per-query permission closure factory
 * extracted from handleQueryInternal in WFS-handler-decompose step 9.
 *
 * Coverage targets (helper inventory: docs/architecture/query-helper-inventory.md):
 *   C1 — createCanUseTool is a FACTORY. Two concurrent calls produce
 *        distinct boundCanUseTool closures (no global mutable state cross-leak).
 *   C2 — boundCanUseTool wrapper flips registry state to 'blocked' for
 *        the duration of the prompt and reverts to the prior state in
 *        the finally — even when the inner canUseTool throws.
 *   C3 — internalServers Set is forwarded by reference to createCanUseTool
 *        so the auto-trust list is the same Set the orchestrator built.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const logMock = vi.fn();
const createCanUseToolMock = vi.fn<(...a: unknown[]) => unknown>();
const assertRunPolicyContextMock = vi.fn((context) => {
  if (!context) throw new Error('Invalid RunPolicyContext: context is not trusted');
  return context;
});

vi.mock('../../../../src-tauri/sidecar/protocol/emit.mjs', () => ({
  emit: vi.fn(),
  log: (...a: unknown[]) => logMock(...a),
}));
vi.mock('../../../../src-tauri/sidecar/permissions/canUseTool.mjs', () => ({
  createCanUseTool: (...a: unknown[]) => createCanUseToolMock(...(a as [])),
}));
vi.mock('../../../../src-tauri/sidecar/permissions/run-policy-context.mjs', () => ({
  assertTrustedRunPolicyContext: (context: unknown) => assertRunPolicyContextMock(context),
}));

import { buildPermissionContext } from '../../../../src-tauri/sidecar/query/build-permission-context.mjs';

function makeRegistry() {
  return {
    state: { state: 'running' } as { state?: string } | null,
    get: vi.fn(function (this: { state: { state?: string } | null }) {
      return this.state;
    }),
    updateState: vi.fn(function (
      this: { state: { state?: string } | null },
      _id: string,
      newState: string,
    ) {
      if (this.state) this.state.state = newState;
    }),
  };
}

const baseInternalServers = new Set(['orion', 'canvas']);

const baseCtx: Parameters<typeof buildPermissionContext>[0] = {
  id: 'req_1',
  conversationId: 'conv_x',
  effectiveCwd: '/work',
  timeoutTier: 'standard',
  activeSessionsRegistry: makeRegistry() as unknown as Parameters<
    typeof buildPermissionContext
  >[0]['activeSessionsRegistry'],
  registrySessionId: 'sess_id',
  runPolicyContext: {
    accessMode: 'sandboxed',
    projectPath: '/work',
    containmentRoot: '/work',
    executionCwd: '/work',
    activeRules: [],
    userAvailable: true,
  },
};

let savedEnv: NodeJS.ProcessEnv;
beforeEach(() => {
  savedEnv = { ...process.env };
  logMock.mockReset();
  assertRunPolicyContextMock.mockClear();
  assertRunPolicyContextMock.mockImplementation((context) => {
    if (!context) throw new Error('Invalid RunPolicyContext: context is not trusted');
    return context;
  });
  createCanUseToolMock.mockReset();
  createCanUseToolMock.mockReturnValue(vi.fn(async () => ({ behavior: 'allow' })));
});
afterEach(() => {
  for (const k of Object.keys(process.env)) {
    if (!(k in savedEnv)) delete process.env[k];
  }
  Object.assign(process.env, savedEnv);
});

// ---------------------------------------------------------------------------
// 1. C1 — factory closure isolation
// ---------------------------------------------------------------------------
describe('buildPermissionContext (C1 factory closure isolation)', () => {
  it('two calls produce distinct boundCanUseTool closures only', () => {
    const a = buildPermissionContext(baseCtx, {
      internalServers: baseInternalServers,
    });
    const b = buildPermissionContext(baseCtx, {
      internalServers: baseInternalServers,
    });
    expect(a.boundCanUseTool).not.toBe(b.boundCanUseTool);
    expect(a).not.toHaveProperty('bypassCanUseTool');
    expect(b).not.toHaveProperty('bypassCanUseTool');
    expect(a.runPolicyContext).toBe(baseCtx.runPolicyContext);
    expect(b.runPolicyContext).toBe(baseCtx.runPolicyContext);
  });

  it('createCanUseTool is invoked with the per-query context', () => {
    buildPermissionContext(
      {
        ...baseCtx,
        id: 'req_factory_1',
        conversationId: 'conv_factory_1',
        timeoutTier: 'extended',
      },
      { internalServers: baseInternalServers },
    );
    expect(createCanUseToolMock).toHaveBeenCalledWith({
      requestId: 'req_factory_1',
      conversationId: 'conv_factory_1',
      projectPath: '/work',
      containmentRoot: '/work',
      timeoutTier: 'extended',
      internalServers: baseInternalServers,
      accessMode: 'sandboxed',
      activeRules: [],
      pathGrants: [],
      userAvailable: true,
    });
    expect(assertRunPolicyContextMock).toHaveBeenCalledWith(baseCtx.runPolicyContext);
  });

  it('rejects an execution cwd that diverges from the immutable authority', () => {
    expect(() =>
      buildPermissionContext(
        { ...baseCtx, effectiveCwd: '/work/other' },
        { internalServers: baseInternalServers },
      ),
    ).toThrow(/execution cwd/i);
    expect(createCanUseToolMock).not.toHaveBeenCalled();
  });

  it("defaults timeoutTier to 'standard' when omitted", () => {
    buildPermissionContext(
      { ...baseCtx, timeoutTier: undefined },
      { internalServers: baseInternalServers },
    );
    expect(createCanUseToolMock).toHaveBeenCalledWith(
      expect.objectContaining({ timeoutTier: 'standard' }),
    );
  });
});

// ---------------------------------------------------------------------------
// 2. C2 — registry blocked-state wrap
// ---------------------------------------------------------------------------
describe('buildPermissionContext (C2 registry wrap)', () => {
  it("flips registry state to 'blocked' before raw canUseTool, restores after", async () => {
    const inner = vi.fn(async () => ({ behavior: 'allow' }));
    createCanUseToolMock.mockReturnValue(inner);
    const registry = makeRegistry();
    const { boundCanUseTool } = buildPermissionContext(
      {
        ...baseCtx,
        activeSessionsRegistry: registry as unknown as typeof baseCtx.activeSessionsRegistry,
      },
      { internalServers: baseInternalServers },
    );
    await boundCanUseTool('Bash', { command: 'ls' });
    // updateState called twice: blocked → running
    expect(registry.updateState).toHaveBeenCalledTimes(2);
    expect(registry.updateState.mock.calls[0]?.[1]).toBe('blocked');
    expect(registry.updateState.mock.calls[1]?.[1]).toBe('running');
  });

  it('restores prior state EVEN when the inner canUseTool throws', async () => {
    const inner = vi.fn(async () => {
      throw new Error('denied');
    });
    createCanUseToolMock.mockReturnValue(inner);
    const registry = makeRegistry();
    const { boundCanUseTool } = buildPermissionContext(
      {
        ...baseCtx,
        activeSessionsRegistry: registry as unknown as typeof baseCtx.activeSessionsRegistry,
      },
      { internalServers: baseInternalServers },
    );
    await expect(boundCanUseTool('Bash', { command: 'rm -rf /' })).rejects.toThrow('denied');
    // updateState called twice: blocked → running (revert)
    expect(registry.updateState).toHaveBeenCalledTimes(2);
    expect(registry.updateState.mock.calls[1]?.[1]).toBe('running');
  });

  it('registry.updateState throw is non-fatal — wrapper still calls inner canUseTool', async () => {
    const inner = vi.fn(async () => ({ behavior: 'allow' }));
    createCanUseToolMock.mockReturnValue(inner);
    const explodingRegistry = {
      get: vi.fn(() => ({ state: 'running' })),
      updateState: vi.fn(() => {
        throw new Error('registry oops');
      }),
    };
    const { boundCanUseTool } = buildPermissionContext(
      {
        ...baseCtx,
        activeSessionsRegistry:
          explodingRegistry as unknown as typeof baseCtx.activeSessionsRegistry,
      },
      { internalServers: baseInternalServers },
    );
    const result = await boundCanUseTool('Bash', { command: 'ls' });
    expect(result).toEqual({ behavior: 'allow' });
    expect(inner).toHaveBeenCalledTimes(1);
    expect(logMock).toHaveBeenCalledWith(expect.stringMatching(/blocked-state set failed/));
  });
});

// ---------------------------------------------------------------------------
// 3. C3 — internalServers forwarded by reference (auto-trust list)
// ---------------------------------------------------------------------------
describe('buildPermissionContext (C3 internalServers reference)', () => {
  it('createCanUseTool receives the SAME Set instance the orchestrator built', () => {
    const internalServers = new Set(['orion', 'canvas', 'orion-tools']);
    buildPermissionContext(baseCtx, { internalServers });
    const call = createCanUseToolMock.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(call.internalServers).toBe(internalServers);
  });
});

// ---------------------------------------------------------------------------
// 4. Access profile authority
// ---------------------------------------------------------------------------
describe('buildPermissionContext (access profile)', () => {
  it('rejects a production context that omits immutable authority', () => {
    const { runPolicyContext: _runPolicyContext, ...incomplete } = baseCtx;
    expect(() =>
      buildPermissionContext(
        incomplete as Parameters<typeof buildPermissionContext>[0],
        { internalServers: baseInternalServers },
      ),
    ).toThrow(/context is not trusted/i);
  });

  it('rejects any context that the authority validator does not trust', () => {
    assertRunPolicyContextMock.mockImplementationOnce(() => {
      throw new Error('Invalid RunPolicyContext: ruleGeneration mismatch');
    });
    expect(() =>
      buildPermissionContext(
        baseCtx,
        { internalServers: baseInternalServers },
      ),
    ).toThrow(/ruleGeneration mismatch/i);
    expect(createCanUseToolMock).not.toHaveBeenCalled();
  });

  it('threads the exact rule snapshot and non-interactive availability', () => {
    const rule = {
      toolKey: 'builtin::Bash',
      decision: 'block',
      scopeKind: 'global',
      projectPath: '__global__',
    };
    buildPermissionContext(
      {
        ...baseCtx,
        runPolicyContext: {
          ...baseCtx.runPolicyContext,
          accessMode: 'unrestricted',
          activeRules: [rule],
          userAvailable: false,
        },
      },
      {
        internalServers: baseInternalServers,
      },
    );
    expect(createCanUseToolMock).toHaveBeenCalledWith(
      expect.objectContaining({
        accessMode: 'unrestricted',
        activeRules: [rule],
        userAvailable: false,
      }),
    );
  });

  it('does not expose a legacy bypass alias', () => {
    const result = buildPermissionContext(baseCtx, {
      internalServers: baseInternalServers,
    });
    expect(result).toEqual({
      boundCanUseTool: expect.any(Function),
      runPolicyContext: baseCtx.runPolicyContext,
    });
  });
});

// ---------------------------------------------------------------------------
// 5. Third-argument forwarding — the sandbox prompt bridge, the MCP proxy
//    gate and the package adapter pass `{ toolCallId, resourceObligations }`
//    as the THIRD canUseTool argument. The registry wrapper must forward it,
//    or interactive prompts lose their tool card (toolId null) and the
//    bridge-assessed obligation.
// ---------------------------------------------------------------------------
describe('buildPermissionContext (options forwarding)', () => {
  it('forwards the third options argument to the inner canUseTool unchanged', async () => {
    const inner = vi.fn(async () => ({ behavior: 'allow' }));
    createCanUseToolMock.mockReturnValue(inner);
    const { boundCanUseTool } = buildPermissionContext(baseCtx, {
      internalServers: baseInternalServers,
    });
    const options = {
      toolCallId: 'call_abc',
      resourceObligations: [
        { capability: 'write', presentedPath: 'a.txt', resolvedPath: '/outside/a.txt', scopes: ['once', 'project', 'global'] },
      ],
    };
    const input = { filePath: '/outside/a.txt', reason: 'path not in allowWrite' };
    await boundCanUseTool('pi-sandbox-write', input, options);
    expect(inner).toHaveBeenCalledTimes(1);
    expect(inner).toHaveBeenCalledWith('pi-sandbox-write', input, options);
  });
});
