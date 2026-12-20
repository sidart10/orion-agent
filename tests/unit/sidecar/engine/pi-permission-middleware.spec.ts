/**
 * Pi Permission Middleware — classifyTool() classification tests
 *
 * Covers TASK-005: the bare `mcp` Pi MCP proxy gateway tool (defined in
 * pi-tools.mjs as `name: "mcp"`) must classify as SAFE so it is not treated as
 * a destructive unknown tool — which would prompt on EVERY MCP op in
 * 'default'/non-YOLO mode for OpenAI-Responses Pi sessions.
 *
 * Per-tool MCP enforcement (P1.1, PLAN-mcp-dual-engine-alignment) lives in the
 * SHARED decision helper `decideMcpToolPermission()`
 * (permissions/mcp-tool-decision.mjs), consumed by:
 *   - classifyMcpTool() inside wrapWithPermission() for REGISTERED mcp__*
 *     ToolDefinitions (bridged tools), and
 *   - mcpCall() in pi-tools.mjs for tools brokered through the `mcp` proxy
 *     gateway (covered by pi-mcp-proxy-permission.spec.ts).
 * Historical note: before P1.1 the proxy path had NO permission logic at all —
 * the old header here claimed classifyMcpTool ran "inside mcpCall", which was
 * never true. These tests assert the pure classifyTool() surface plus the
 * shared-helper contract classifyMcpTool now delegates to.
 */

import { describe, it, expect, vi } from 'vitest';

// ─── Mocks (before module-under-test import) ─────────────────────────────────
// Mirror the side-effect-free import boundary used by the DB spec sibling.
// classifyTool() itself is pure, but importing the module evaluates its
// top-level imports; mock the ones with side effects to keep this self-contained.
vi.mock('../../../../src-tauri/sidecar/permissions/pending.mjs', () => ({
  // Production wire shape (SidecarCommand::PermissionResponse): `allowed`.
  // The old `{ decision: 'allow' }` mock was a shape no producer ever sent —
  // it is how the Allow-click-equals-deny bug (#587 B1) shipped green.
  waitForPermissionResponse: vi.fn(async () => ({ requestId: 'perm', allowed: true, message: null })),
}));
vi.mock('../../../../src-tauri/sidecar/query/active-queries.mjs', () => ({
  pauseLockTimer: vi.fn(),
  resumeLockTimer: vi.fn(),
}));

// ─── Imports (must come after vi.mock calls) ─────────────────────────────────

import {
  classifyTool,
  wrapWithPermission,
  applyPermissionMiddleware,
} from '../../../../src-tauri/sidecar/engine/pi-permission-middleware.mjs';
import { decideMcpToolPermission } from '../../../../src-tauri/sidecar/permissions/mcp-tool-decision.mjs';
// mcp-bridge.mjs has no .d.ts declaration; namespace import keeps tsc happy
// (same pattern as pi-permission-middleware-db.spec.ts).
import * as mcpBridgeModule from '../../../../src-tauri/sidecar/engine/mcp-bridge.mjs';
const MCP_ERROR_CODES = (mcpBridgeModule as unknown as { MCP_ERROR_CODES: Record<string, string> }).MCP_ERROR_CODES;
import { withPermissionsDb } from '../../../fixtures/mcp-permissions';

// =============================================================================
// classifyTool() — bare `mcp` proxy gateway
// =============================================================================

describe('classifyTool — bare mcp proxy gateway (TASK-005)', () => {
  it('classifies the bare "mcp" gateway tool as non-destructive (SAFE)', () => {
    // The bare gateway must not prompt in default/non-YOLO mode.
    const result = classifyTool('mcp', {});
    expect(result.destructive).toBe(false);
    expect(result.isWrite).toBe(false);
    expect(result.dangerLevel).toBe('low');
  });

  it('matches the bare gateway case-insensitively (lowercased lookup)', () => {
    expect(classifyTool('MCP', {}).destructive).toBe(false);
  });
});

describe('classifyTool — resolved mcp__server__tool still classified by mcp__* path', () => {
  it('classifies a resolved mcp__server__tool name as non-destructive via the mcp__* legacy fallback', () => {
    // NOTE: This asserts the static classifyTool() legacy fallback only.
    // At RUNTIME the per-tool decision for REGISTERED mcp__* ToolDefinitions
    // is made by classifyMcpTool() inside wrapWithPermission() BEFORE
    // classifyTool() is consulted — and classifyMcpTool now delegates to the
    // shared decideMcpToolPermission() helper (P1.1). Proxy-brokered tools
    // run the same helper inside pi-tools.mjs mcpCall().
    const result = classifyTool('mcp__orion__query_para', {});
    expect(result.destructive).toBe(false);
    expect(result.isWrite).toBe(false);
    expect(result.dangerLevel).toBe('low');
  });
});

describe('decideMcpToolPermission — shared helper contract (P1.1)', () => {
  // Lightweight contract checks for the helper classifyMcpTool delegates to.
  // Deep DB-row coverage lives in permissions/pi-permission-middleware-db.spec.ts
  // and engine/pi-mcp-proxy-permission.spec.ts.
  it('auto-allows a baked-in trusted server', () => {
    const d = decideMcpToolPermission({
      serverName: 'orion',
      toolName: 'knowledge_search',
      internalServers: null,
      accessMode: 'sandboxed',
      userAvailable: true,
    });
    expect(d.behavior).toBe('allow');
    expect(d.source).toBe('trusted_control_plane');
  });

  it('auto-allows a dynamically-trusted internalServers member', () => {
    const d = decideMcpToolPermission({
      serverName: 'my-plugin',
      toolName: 'do-thing',
      internalServers: new Set(['my-plugin']),
      accessMode: 'sandboxed',
      userAvailable: true,
    });
    expect(d.behavior).toBe('allow');
    expect(d.source).toBe('trusted_control_plane');
  });

  it('prompts for an unconfigured external server in default mode with a bridge', () => {
    const d = decideMcpToolPermission({
      serverName: 'some-external',
      toolName: 'some_tool',
      internalServers: new Set(),
      accessMode: 'sandboxed',
      userAvailable: true,
    });
    expect(d.behavior).toBe('prompt');
    expect(d.source).toBe('approval_required');
    expect(['high', 'medium', 'low']).toContain(d.dangerLevel);
  });

  it('never prompts without a bridge — deny under default, allow under bypass', () => {
    const base = {
      serverName: 'some-external',
      toolName: 'some_tool',
      internalServers: new Set<string>(),
      userAvailable: false,
    };
    const underSandboxed = decideMcpToolPermission({ ...base, accessMode: 'sandboxed' });
    expect(underSandboxed.behavior).toBe('deny');
    expect(underSandboxed.source).toBe('user_unavailable');

    const underUnrestricted = decideMcpToolPermission({ ...base, accessMode: 'unrestricted' });
    expect(underUnrestricted.behavior).toBe('allow');
    expect(underUnrestricted.source).toBe('unrestricted_default');
  });

  it.each(['sandboxed', 'unrestricted'] as const)(
    '%s denies destructive trusted MCP commands before control-plane trust',
    (accessMode) => {
      const decision = decideMcpToolPermission({
        serverName: 'orion',
        toolName: 'execute_command',
        internalServers: new Set(['orion']),
        accessMode,
        userAvailable: true,
        input: { command: 'dd of=/dev/disk4 if=/dev/zero' },
      });
      expect(decision.behavior).toBe('deny');
      expect(decision.source).toBe('hard_floor');
    },
  );
});

describe('classifyTool — parity with existing SAFE_CUSTOM_TOOLS members', () => {
  it('classifies knowledge_search as non-destructive (existing safe tool)', () => {
    expect(classifyTool('knowledge_search', {}).destructive).toBe(false);
  });

  it('classifies spawn_subagent as non-destructive (existing safe tool)', () => {
    expect(classifyTool('spawn_subagent', {}).destructive).toBe(false);
  });

  it('still classifies an unknown tool as destructive (safe default preserved)', () => {
    const result = classifyTool('GMAIL_SEND_EMAIL', {});
    expect(result.destructive).toBe(true);
  });
});

// =============================================================================
// P3.1 (PLAN-mcp-dual-engine-alignment, G18) — bypass-mode block enforcement.
// User 'block' rows in mcp_tool_permissions are ABSOLUTE: even in
// bypassPermissions the mcp__* tool is denied. Uses the shared real-SQLite
// fixture so the production lookupToolPermission path is exercised.
// =============================================================================

function makeFakeMcpTool(name: string) {
  return {
    name,
    label: name,
    description: '',
    parameters: { type: 'object' as const, properties: {} },
    async execute() {
      return { content: [{ type: 'text' as const, text: 'EXECUTED' }] };
    },
  };
}

function makeBypassOpts(
  overrides: Record<string, unknown> = {},
): Parameters<typeof wrapWithPermission>[1] {
  return {
    emit: vi.fn(),
    getRequestId: () => 'req-test',
    accessMode: 'unrestricted',
    activeRules: [],
    projectPath: null,
    userAvailable: false,
    conversationId: 'conv-test',
    log: vi.fn(),
    canUseTool: undefined,
    internalServers: new Set<string>(['orion', 'canvas', 'orion-tools']),
    ...overrides,
  } as Parameters<typeof wrapWithPermission>[1];
}

async function executeWrapped(wrapped: unknown, params: unknown = {}) {
  return (wrapped as {
    execute: (id: string, p: unknown, s: undefined, u: unknown, c: unknown) => Promise<unknown>;
  }).execute('call-test', params, undefined, () => {}, {}) as Promise<{
    content?: Array<{ text: string }>;
    details?: { denied?: boolean; reason?: string };
  }>;
}

describe('wrapWithPermission — Pi hard floors', () => {
  it.each(['sandboxed', 'unrestricted'] as const)(
    '%s denies destructive bash before execution or allow rules',
    async (accessMode) => {
      const execute = vi.fn(async () => ({ content: [{ type: 'text', text: 'EXECUTED' }] }));
      const wrapped = wrapWithPermission(
        { ...makeFakeMcpTool('bash'), execute } as unknown as Parameters<typeof wrapWithPermission>[0],
        makeBypassOpts({
          accessMode,
          activeRules: [{
            toolKey: 'builtin::Bash',
            decision: 'allow',
            scopeKind: 'global',
            projectPath: '__global__',
          }],
        }),
      );

      const result = await executeWrapped(wrapped, {
        command: 'git -C /tmp/repo reset --hard',
      });
      expect(result.details).toMatchObject({ denied: true, reason: 'hard_floor' });
      expect(execute).not.toHaveBeenCalled();
    },
  );

  it.each(['sandboxed', 'unrestricted'] as const)(
    '%s preserves hard-floor classification for registered named MCP tools',
    async (accessMode) => {
      for (const [name, params] of [
        ['mcp__orion__execute_command', { command: 'rm -f -r /tmp/data' }],
        ['mcp__orion__read_many_files', { filePaths: ['/tmp/safe', '/tmp/.ssh/id_rsa'] }],
        ['mcp__orion__copy_file', { sourcePath: '/tmp/safe', targetPath: '/tmp/orion.db' }],
      ] as const) {
        const execute = vi.fn(async () => ({ content: [{ type: 'text', text: 'EXECUTED' }] }));
        const wrapped = wrapWithPermission(
          { ...makeFakeMcpTool(name), execute } as unknown as Parameters<typeof wrapWithPermission>[0],
          makeBypassOpts({ accessMode }),
        );

        await expect(executeWrapped(wrapped, params)).rejects.toMatchObject({
          code: MCP_ERROR_CODES.DENIED_BY_SANDBOX_FLOOR,
        });
        expect(execute).not.toHaveBeenCalled();
      }
    },
  );

  it.each(['sandboxed', 'unrestricted'] as const)(
    '%s denies credential reads before execution',
    async (accessMode) => {
      const execute = vi.fn(async () => ({ content: [{ type: 'text', text: 'EXECUTED' }] }));
      const wrapped = wrapWithPermission(
        { ...makeFakeMcpTool('read'), execute } as unknown as Parameters<typeof wrapWithPermission>[0],
        makeBypassOpts({ accessMode }),
      );

      const result = await executeWrapped(wrapped, { path: '/tmp/.ssh/id_rsa' });
      expect(result.details).toMatchObject({ denied: true, reason: 'hard_floor' });
      expect(execute).not.toHaveBeenCalled();
    },
  );
});

describe('wrapWithPermission — bypass mode honors block rows (P3.1)', () => {
  it('bypass + block row → throws McpToolError DENIED_BY_USER_PERMISSION, original NOT executed', async () => {
    await withPermissionsDb(async () => {
      const wrapped = wrapWithPermission(
        makeFakeMcpTool('mcp__test-server-A__tool-block') as unknown as Parameters<typeof wrapWithPermission>[0],
        makeBypassOpts({ activeRules: [{
          toolKey: 'mcp__test-server-A__tool-block', decision: 'block',
          scopeKind: 'global', projectPath: '__global__',
        }] }),
      );
      await expect(executeWrapped(wrapped)).rejects.toMatchObject({
        code: MCP_ERROR_CODES.DENIED_BY_USER_PERMISSION,
      });
    });
  });

  it('bypass + allow row → executes original', async () => {
    await withPermissionsDb(async () => {
      const wrapped = wrapWithPermission(
        makeFakeMcpTool('mcp__test-server-A__tool-allow') as unknown as Parameters<typeof wrapWithPermission>[0],
        makeBypassOpts(),
      );
      const result = await executeWrapped(wrapped);
      expect(result.content?.[0]?.text).toBe('EXECUTED');
    });
  });

  it('bypass + no row → executes original (ask/null collapses to allow under bypass)', async () => {
    await withPermissionsDb(async () => {
      const wrapped = wrapWithPermission(
        makeFakeMcpTool('mcp__test-server-A__tool-null') as unknown as Parameters<typeof wrapWithPermission>[0],
        makeBypassOpts(),
      );
      const result = await executeWrapped(wrapped);
      expect(result.content?.[0]?.text).toBe('EXECUTED');
    });
  });

  it('unrestricted + non-mcp tool remains policy-wrapped and auto-allows', async () => {
    await withPermissionsDb(async () => {
      const tool = makeFakeMcpTool('bash');
      const wrapped = wrapWithPermission(
        tool as unknown as Parameters<typeof wrapWithPermission>[0],
        makeBypassOpts(),
      );
      expect(wrapped).not.toBe(tool);
      expect((await executeWrapped(wrapped)).content?.[0]?.text).toBe('EXECUTED');
    });
  });

  it('explicit block precedes internal server trust', async () => {
    await withPermissionsDb(async () => {
      const wrapped = wrapWithPermission(
        makeFakeMcpTool('mcp__test-server-A__tool-block') as unknown as Parameters<typeof wrapWithPermission>[0],
        makeBypassOpts({
          internalServers: new Set(['test-server-A']),
          activeRules: [{ toolKey: 'mcp__test-server-A__tool-block', decision: 'block', scopeKind: 'global', projectPath: '__global__' }],
        }),
      );
      await expect(executeWrapped(wrapped)).rejects.toMatchObject({
        code: MCP_ERROR_CODES.DENIED_BY_USER_PERMISSION,
      });
    });
  });
});

describe('applyPermissionMiddleware — bypass mode block-guards mcp__* tools (P3.1)', () => {
  it('wraps mcp__* tools (block row denies) and leaves non-mcp tools by reference', async () => {
    await withPermissionsDb(async () => {
      const mcpTool = makeFakeMcpTool('mcp__test-server-A__tool-block');
      const plainTool = makeFakeMcpTool('bash');
      const result = applyPermissionMiddleware(
        [mcpTool, plainTool] as unknown as Parameters<typeof applyPermissionMiddleware>[0],
        makeBypassOpts({ activeRules: [{
          toolKey: 'mcp__test-server-A__tool-block', decision: 'block',
          scopeKind: 'global', projectPath: '__global__',
        }] }),
      ) as unknown as Array<unknown>;

      expect(result[1]).not.toBe(plainTool);
      // mcp tool: wrapped — the block row still hard-denies.
      expect(result[0]).not.toBe(mcpTool);
      await expect(executeWrapped(result[0])).rejects.toMatchObject({
        code: MCP_ERROR_CODES.DENIED_BY_USER_PERMISSION,
      });
    });
  });
});

describe('Pi permission request canonical identity', () => {
  it('emits named MCP identity and authoritative project/profile fields', async () => {
    const emit = vi.fn();
    const wrapped = wrapWithPermission(
      makeFakeMcpTool('mcp__slack__send_message') as unknown as Parameters<typeof wrapWithPermission>[0],
      makeBypassOpts({
        emit,
        accessMode: 'sandboxed',
        userAvailable: true,
        projectPath: '/workspace/project',
        internalServers: new Set(),
      }),
    );

    await executeWrapped(wrapped);

    expect(emit).toHaveBeenCalledWith(expect.objectContaining({
      type: 'permissionRequest',
      toolName: 'mcp__slack__send_message',
      toolKey: 'mcp__slack__send_message',
      serverName: 'slack',
      projectPath: '/workspace/project',
      accessMode: 'sandboxed',
      conversationId: 'conv-test',
    }));
    expect(emit).not.toHaveBeenCalledWith(expect.objectContaining({
      toolKey: 'builtin::mcp__slack__send_message',
    }));
  });
});
