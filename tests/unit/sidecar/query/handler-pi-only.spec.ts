// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const h = vi.hoisted(() => ({
  runPiEngine: vi.fn(),
  unlock: vi.fn(),
  registerBridge: vi.fn(),
  unregisterBridge: vi.fn(),
  handleEngineError: vi.fn(),
  queryContexts: new Map<string, Record<string, unknown>>(),
}));

vi.mock('../../../../src-tauri/sidecar/permissions/run-policy-context.mjs', () => ({
  bindRunPolicyContextOptions: vi.fn(() => ({
    policyIdentity: 'test-policy',
    userAvailable: true,
  })),
}));

vi.mock('../../../../src-tauri/sidecar/query/active-queries.mjs', () => ({
  setActiveQuery: vi.fn(),
  getActiveQuery: vi.fn(),
  deleteActiveQuery: vi.fn(),
  acquireConversationLock: vi.fn(async () => h.unlock),
  safeCloseQuery: vi.fn(),
  unwrapActiveQueryHandle: vi.fn((value) => value),
}));

vi.mock('../../../../src-tauri/sidecar/query/build-query-context.mjs', () => ({
  buildQueryContext: vi.fn(async (command: { id: string }) => h.queryContexts.get(command.id)),
  buildPostMcpContext: vi.fn((_ctx, _catalog, command: { id: string }, options) => ({
    activeSessionsRegistry: {},
    registrySessionId: options.conversationId || command.id,
    nativeCliSlugs: [],
    route: { engine: 'pi', provider: 'orion-anthropic', modelId: options.model },
    subagentWriter: null,
  })),
}));

vi.mock('../../../../src-tauri/sidecar/query/neutral-mcp-catalog.mjs', () => ({
  buildNeutralMcpCatalog: vi.fn(async () => ({
    internalServerNames: new Set(['orion']),
    externallyDefinedServerNames: new Set(),
    installedPlugins: [],
    webServersEnabled: false,
    webServers: {},
    externalConfig: {},
    enabledCliExclusions: [],
    internalToolGroups: new Map(),
    surfaceDigest: 'test-surface',
  })),
}));

vi.mock('../../../../src-tauri/sidecar/query/build-permission-context.mjs', () => ({
  buildPermissionContext: vi.fn(() => ({
    boundCanUseTool: vi.fn(),
    runPolicyContext: { policyIdentity: 'test-policy', userAvailable: true },
  })),
}));

vi.mock('../../../../src-tauri/sidecar/canvas/canvas-bridge-tool-call.mjs', () => ({
  registerBridgeCanUseTool: (...args: unknown[]) => h.registerBridge(...args),
  unregisterBridgeCanUseTool: (...args: unknown[]) => h.unregisterBridge(...args),
}));

vi.mock('../../../../src-tauri/sidecar/query/handle-engine-error.mjs', () => ({
  handleEngineError: (...args: unknown[]) => h.handleEngineError(...args),
}));

vi.mock('../../../../src-tauri/sidecar/query/run-pi-engine.mjs', () => ({
  runPiEngine: (...args: unknown[]) => h.runPiEngine(...args),
}));

import { handleQuery } from '../../../../src-tauri/sidecar/query/handler.mjs';

let root = '';

function command(id: string, model: string) {
  const cliConfigPath = join(root, `${id}-cli.json`);
  const mediaCredsPath = join(root, `${id}-media.json`);
  writeFileSync(cliConfigPath, '{}');
  writeFileSync(mediaCredsPath, '{}');
  h.queryContexts.set(id, {
    orionDir: root,
    orionHome: root,
    effectiveCwd: root,
    cliConfigPath,
    mediaCredsPath,
    registryCliSlugs: [],
    disabledCliTools: new Set(),
    langfuseEnabled: false,
    startObs: null,
    activeToolSpans: new Map(),
    oauthSingleton: null,
  });
  return {
    id,
    prompt: 'hello',
    options: { conversationId: id, model },
  };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orion-handler-pi-only-'));
  h.queryContexts.clear();
  h.runPiEngine.mockReset().mockResolvedValue({ responseText: 'ok' });
  h.unlock.mockClear();
  h.registerBridge.mockClear();
  h.unregisterBridge.mockClear();
  h.handleEngineError.mockClear();
});

afterEach(() => {
  delete process.env.ORION_BOT_SESSION;
  rmSync(root, { recursive: true, force: true });
});

describe('interactive handler Pi-only dispatch', () => {
  it('dispatches bare Claude, provider, [1m], and bot queries once each with no Claude runtime present', async () => {
    const rows = [
      command('conv-claude', 'claude'),
      command('conv-provider', 'google/gemini-3-pro-preview'),
      command('conv-1m', 'claude-opus-4-6[1m]'),
      command('bot_telegram_c1_u1', 'claude-haiku-4-5-20251001'),
    ];

    for (const row of rows) {
      if (row.id.startsWith('bot_')) process.env.ORION_BOT_SESSION = '1';
      await handleQuery(row, { enabled: false });
    }

    expect(h.runPiEngine).toHaveBeenCalledTimes(rows.length);
    // Spec 9 Task 12: this used to mock query/run-claude-engine.mjs and assert
    // the factory never ran. With the module deleted that mock could never
    // fire, making the assertion vacuously true — assert the stronger fact.
    expect(
      existsSync(join(__dirname, '../../../../src-tauri/sidecar/query/run-claude-engine.mjs')),
    ).toBe(false);
    expect(h.unlock).toHaveBeenCalledTimes(rows.length);
    expect(h.unregisterBridge).toHaveBeenCalledTimes(rows.length);
    for (const row of rows) {
      const ctx = h.queryContexts.get(row.id)!;
      expect(existsSync(ctx.cliConfigPath as string)).toBe(false);
      expect(existsSync(ctx.mediaCredsPath as string)).toBe(false);
    }
  });

  // #587 Phase B (D4): the persisted capability preferences Rust ships must
  // reach the Pi capability channel on the interactive chat path. Before
  // this, `file_edit_mode: read_only` / `code_execution_mode: disabled` were
  // enforced only on cron / autopilot / CCW paths.
  it('normalizes options.preferences into options.capabilities before Pi dispatch', async () => {
    const row = command('conv-caps', 'claude');
    row.options = {
      ...row.options,
      preferences: {
        file_edit_mode: 'read_only',
        code_execution_mode: 'disabled',
        web_search_enabled: 'enabled',
        telemetry_opt_out: 'true',
      },
    } as typeof row.options;

    await handleQuery(row, { enabled: false });

    expect(h.runPiEngine).toHaveBeenCalledTimes(1);
    expect((row.options as Record<string, unknown>).capabilities).toEqual({
      file_edit_mode: 'read_only',
      code_execution_mode: 'disabled',
    });
  });

  it('defaults the capability channel to Editable / Enabled and keeps explicit keys', async () => {
    const row = command('conv-caps-default', 'claude');
    row.options = {
      ...row.options,
      capabilities: { pi_sandbox: { fileRoot: '/x' } },
    } as typeof row.options;

    await handleQuery(row, { enabled: false });

    expect((row.options as Record<string, unknown>).capabilities).toEqual({
      pi_sandbox: { fileRoot: '/x' },
      file_edit_mode: 'auto_accept',
      code_execution_mode: 'sandboxed',
    });
  });

  it('preserves bridge, temp-file, and lock cleanup when Pi dispatch throws', async () => {
    const row = command('conv-error', 'claude');
    h.runPiEngine.mockRejectedValueOnce(new Error('provider exploded'));

    await handleQuery(row, { enabled: false });

    const ctx = h.queryContexts.get(row.id)!;
    expect(h.handleEngineError).toHaveBeenCalledTimes(1);
    expect(h.unregisterBridge).toHaveBeenCalledWith(row.id);
    expect(h.unlock).toHaveBeenCalledTimes(1);
    expect(existsSync(ctx.cliConfigPath as string)).toBe(false);
    expect(existsSync(ctx.mediaCredsPath as string)).toBe(false);
  });
});
