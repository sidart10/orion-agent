/**
 * canUseTool — sandbox path prompts + uniform MCP containment (#587 Phase C).
 *
 *  - A sandbox-bridge prompt (`pi-sandbox-write` etc.) carries the supplied
 *    resource obligation into the permissionRequest event.
 *  - A saved tool-wide allow rule can NEVER suppress that prompt (D2: a tool
 *    rule is not a path grant).
 *  - MCP containment is computed from EVERY declared path argument
 *    (copy = source + destination) relative to the containment root; an
 *    outside path in Sandboxed denies with `sandbox_boundary` before any
 *    prompt, exactly as the middleware and the proxy gate decide.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const emitMock = vi.fn();
vi.mock('../../../../src-tauri/sidecar/protocol/emit.mjs', () => ({
  emit: (...args: unknown[]) => emitMock(...args),
  log: vi.fn(),
  debugLog: vi.fn(),
}));
vi.mock('../../../../src-tauri/sidecar/query/active-queries.mjs', () => ({
  pauseLockTimer: vi.fn(),
  resumeLockTimer: vi.fn(),
}));
vi.mock('../../../../src-tauri/sidecar/permissions/pending.mjs', () => ({
  waitForPermissionResponse: vi.fn(async () => ({ requestId: 'perm', allowed: true, message: null })),
  waitForQuestionResponse: vi.fn(async () => ({ answered: true, answers: {} })),
}));

import { createCanUseTool } from '../../../../src-tauri/sidecar/permissions/canUseTool.mjs';

let root = '';
let outside = '';

beforeEach(() => {
  emitMock.mockClear();
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'orion-cut-')));
  root = path.join(base, 'project');
  outside = path.join(base, 'elsewhere');
  mkdirSync(root);
  mkdirSync(outside);
  return () => rmSync(base, { recursive: true, force: true });
});

function bound(overrides: Record<string, unknown> = {}) {
  return createCanUseTool({
    requestId: 'query-1',
    conversationId: 'conv-1',
    projectPath: root,
    internalServers: new Set<string>(['orion']),
    externallyDefinedServers: new Set<string>(['ext']),
    accessMode: 'sandboxed',
    activeRules: [],
    userAvailable: true,
    ...overrides,
  });
}

function lastRequest() {
  const calls = emitMock.mock.calls.filter(([e]) => e?.type === 'permissionRequest');
  return calls[calls.length - 1]?.[0];
}

describe('sandbox path prompts', () => {
  it('carries the supplied obligation into the permissionRequest event with its offered scopes', async () => {
    const canUseTool = bound();
    const obligation = { capability: 'write', presentedPath: '~/x.md', resolvedPath: '/Users/me/x.md', scopes: ['once', 'project', 'global'] };

    const decision = await canUseTool(
      'pi-sandbox-write',
      { filePath: '/Users/me/x.md', reason: 'path outside the Sandboxed access roots' },
      { toolCallId: 'call-1', resourceObligations: [obligation] },
    );

    expect(decision.behavior).toBe('allow');
    expect(lastRequest()).toMatchObject({
      toolName: 'pi-sandbox-write',
      toolKey: 'builtin::pi-sandbox-write',
      toolId: 'call-1',
      resourceObligations: [obligation],
    });
  });

  it('a saved tool-wide allow rule does NOT suppress a sandbox path prompt', async () => {
    const canUseTool = bound({
      activeRules: [
        { toolKey: 'builtin::pi-sandbox-write', decision: 'allow', scopeKind: 'global', projectPath: '__global__' },
      ],
    });
    await canUseTool('pi-sandbox-write', { filePath: '/Users/me/x.md', reason: 'r' }, { toolCallId: 'c' });
    expect(lastRequest()).toBeDefined();
  });

  it('a sandbox path prompt with no user available denies without emitting', async () => {
    const canUseTool = bound({ userAvailable: false });
    const decision = await canUseTool('pi-sandbox-write', { filePath: '/Users/me/x.md', reason: 'r' });
    expect(decision.behavior).toBe('deny');
    expect(lastRequest()).toBeUndefined();
  });
});

describe('uniform MCP containment (every declared path, relative to the root)', () => {
  it('an external MCP tool with an in-root path prompts and names the obligation', async () => {
    const canUseTool = bound();
    await canUseTool('mcp__ext__write_file', { path: 'notes/a.md', content: 'x' }, { toolCallId: 'c1' });
    expect(lastRequest()).toMatchObject({
      toolName: 'mcp__ext__write_file',
      resourceObligations: [
        // A TOOL prompt: paths are named, but persistence is a tool rule — no durable path scope, no grant targets.
        { capability: 'write', presentedPath: 'notes/a.md', resolvedPath: path.join(root, 'notes', 'a.md'), kind: 'file', scopes: ['once'], targets: [] },
      ],
    });
  });

  it('an external MCP tool with an OUTSIDE path is denied at the sandbox boundary before any prompt', async () => {
    const canUseTool = bound();
    const decision = await canUseTool('mcp__ext__write_file', { path: path.join(outside, 'a.md'), content: 'x' });
    expect(decision.behavior).toBe('deny');
    expect(decision.message).toMatch(/outside the Sandboxed access boundary/);
    expect(lastRequest()).toBeUndefined();
  });

  it('copy: an outside DESTINATION is outside even when the source is inside', async () => {
    const canUseTool = bound();
    const decision = await canUseTool('mcp__ext__copy_file', {
      sourcePath: 'a.md',
      targetPath: path.join(outside, 'b.md'),
    });
    expect(decision.behavior).toBe('deny');
    expect(decision.message).toMatch(/outside the Sandboxed access boundary/);
  });

  it('a tool with no path arguments is not_applicable → prompts normally', async () => {
    const canUseTool = bound();
    const decision = await canUseTool('mcp__ext__send_message', { channel: 'general' });
    expect(decision.behavior).toBe('allow');
    expect(lastRequest()).toMatchObject({ toolName: 'mcp__ext__send_message', resourceObligations: null });
  });

  it('Unrestricted ignores containment for MCP tools (floors still apply)', async () => {
    const canUseTool = bound({ accessMode: 'unrestricted' });
    const decision = await canUseTool('mcp__ext__write_file', { path: path.join(outside, 'a.md'), content: 'x' });
    expect(decision.behavior).toBe('allow');
    const floor = await canUseTool('mcp__ext__write_file', { path: path.join(outside, '.env'), content: 'x' });
    expect(floor.behavior).toBe('deny');
  });
});
