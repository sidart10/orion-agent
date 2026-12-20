/**
 * Named-tool middleware — uniform local-filesystem containment (#587 Phase C, D7).
 *
 * Before Phase C the middleware passed no containment at all for mcp__*
 * tools, so an explicit allow rule (or Unrestricted-style reasoning) could
 * let an external connector write outside the project while canUseTool
 * would have denied the same call. Now all three entry points compute
 * containment from EVERY declared path argument relative to the project root.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

vi.mock('../../../../src-tauri/sidecar/protocol/emit.mjs', () => ({
  emit: vi.fn(),
  log: vi.fn(),
  debugLog: vi.fn(),
}));
vi.mock('../../../../src-tauri/sidecar/query/active-queries.mjs', () => ({
  pauseLockTimer: vi.fn(),
  resumeLockTimer: vi.fn(),
}));
vi.mock('../../../../src-tauri/sidecar/permissions/pending.mjs', () => ({
  waitForPermissionResponse: vi.fn(async () => ({ requestId: 'perm', allowed: true, message: null })),
}));

import { wrapWithPermission } from '../../../../src-tauri/sidecar/engine/pi-permission-middleware.mjs';
import * as mcpBridgeModule from '../../../../src-tauri/sidecar/engine/mcp-bridge.mjs';

const MCP_ERROR_CODES = (mcpBridgeModule as unknown as { MCP_ERROR_CODES: Record<string, string> }).MCP_ERROR_CODES;

let root = '';
let outside = '';
beforeEach(() => {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'orion-mw-')));
  root = path.join(base, 'project');
  outside = path.join(base, 'elsewhere');
  mkdirSync(root);
  mkdirSync(outside);
  return () => rmSync(base, { recursive: true, force: true });
});

function wrap(name: string, opts: Record<string, unknown> = {}) {
  const emit = vi.fn();
  const execute = vi.fn(async () => ({ content: [{ type: 'text', text: 'EXECUTED' }] }));
  const wrapped = wrapWithPermission(
    { name, label: name, description: 'x', parameters: { type: 'object', properties: {} }, execute } as never,
    {
      emit,
      getRequestId: () => 'query-1',
      accessMode: 'sandboxed',
      activeRules: [],
      projectPath: root,
      userAvailable: true,
      conversationId: 'conv-1',
      log: vi.fn(),
      internalServers: new Set<string>(['orion']),
      externallyDefinedServers: new Set<string>(['ext']),
      ...opts,
    } as never,
  ) as { execute: (id: string, p: unknown, s: undefined, u: unknown, c: unknown) => Promise<unknown> };
  return { wrapped, execute, emit };
}

describe('mcp__* containment in the named-tool middleware', () => {
  it('an in-root path prompts and the event names the obligation', async () => {
    const { wrapped, execute, emit } = wrap('mcp__ext__write_file');
    await wrapped.execute('call-1', { path: 'a.md', content: 'x' }, undefined, () => {}, {});
    expect(execute).toHaveBeenCalledTimes(1);
    const event = emit.mock.calls.find(([e]) => e?.type === 'permissionRequest')?.[0];
    expect(event).toMatchObject({
      resourceObligations: [{ capability: 'write', resolvedPath: path.join(root, 'a.md'), scopes: ['once'] }],
    });
  });

  it('an OUTSIDE path is denied at the sandbox boundary even with a saved allow rule', async () => {
    const { wrapped, execute } = wrap('mcp__ext__write_file', {
      activeRules: [{ toolKey: 'mcp__ext__write_file', decision: 'allow', scopeKind: 'global', projectPath: '__global__' }],
    });
    await expect(
      wrapped.execute('call-2', { path: path.join(outside, 'a.md'), content: 'x' }, undefined, () => {}, {}),
    ).rejects.toMatchObject({ code: MCP_ERROR_CODES.DENIED_BY_USER_PERMISSION });
    expect(execute).not.toHaveBeenCalled();
  });

  it('move: an outside destination denies even when the source is inside', async () => {
    const { wrapped, execute } = wrap('mcp__ext__move_file');
    await expect(
      wrapped.execute('call-3', { from: 'a.md', to: path.join(outside, 'b.md') }, undefined, () => {}, {}),
    ).rejects.toMatchObject({ code: MCP_ERROR_CODES.DENIED_BY_USER_PERMISSION });
    expect(execute).not.toHaveBeenCalled();
  });

  it('Unrestricted honours an outside path (no containment) but keeps the secret floor', async () => {
    const ok = wrap('mcp__ext__write_file', { accessMode: 'unrestricted' });
    await ok.wrapped.execute('call-4', { path: path.join(outside, 'a.md'), content: 'x' }, undefined, () => {}, {});
    expect(ok.execute).toHaveBeenCalledTimes(1);

    const floor = wrap('mcp__ext__write_file', { accessMode: 'unrestricted' });
    await expect(
      floor.wrapped.execute('call-5', { path: path.join(outside, '.env'), content: 'x' }, undefined, () => {}, {}),
    ).rejects.toMatchObject({ code: MCP_ERROR_CODES.DENIED_BY_SANDBOX_FLOOR });
  });
});
