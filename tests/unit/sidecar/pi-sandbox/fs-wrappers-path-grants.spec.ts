/**
 * Pi filesystem wrappers — durable path grants (#587 Phase C2, D2).
 *
 * A grant the user saved from an earlier prompt ("Always allow this file /
 * folder") arrives ONLY through the trusted RunPolicyContext (`pathGrants`).
 * It allows exactly the granted operation on exactly the granted resource
 * without a prompt; it never widens a hard floor, never implies another
 * capability, and a planted symlink inside a granted folder cannot escape it.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const executeMocks = new Map<string, ReturnType<typeof vi.fn>>();

vi.mock('@earendil-works/pi-coding-agent', () => {
  const make = (name: string) => () => {
    const execute = vi.fn(async () => ({ ok: true }));
    executeMocks.set(name, execute);
    return { name, execute };
  };
  return {
    createReadTool: make('read'),
    createWriteTool: make('write'),
    createEditTool: make('edit'),
    createGrepTool: make('grep'),
    createFindTool: make('find'),
    createLsTool: make('ls'),
  };
});
vi.mock('../../../../src-tauri/sidecar/protocol/emit.mjs', () => ({ log: vi.fn() }));

import { createSandboxedFsTools } from '../../../../src-tauri/sidecar/engine/pi-sandbox/fs-wrappers.mjs';
import { createNoUserBridge } from '../../../../src-tauri/sidecar/engine/pi-sandbox/prompt-bridge.mjs';
import { buildPolicy } from '../../../../src-tauri/sidecar/engine/pi-sandbox/policy-loader.mjs';

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
  executeMocks.clear();
});

function scratch() {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'orion-grants-')));
  roots.push(dir);
  return dir;
}

/** Only the project root is an allow root — the OS temp built-in is stripped. */
function policyFor(root: string) {
  const base = buildPolicy({ fileRoot: root, log: vi.fn() });
  return { ...base, filesystem: { ...base.filesystem, allowRead: [root], allowWrite: [root] } };
}

function grant(resourcePath: string, overrides: Record<string, unknown> = {}) {
  return {
    resourcePath,
    capability: 'write',
    kind: 'directory',
    recursive: true,
    scopeKind: 'global',
    projectPath: '__global__',
    ...overrides,
  };
}

function setup(pathGrants: unknown[], bridge?: ReturnType<typeof createNoUserBridge>) {
  const base = scratch();
  const root = path.join(base, 'project');
  const outside = path.join(base, 'elsewhere');
  mkdirSync(root);
  mkdirSync(outside);
  const promptBridge = bridge ?? {
    promptRead: vi.fn(async () => ({ allowed: true })),
    promptWrite: vi.fn(async () => ({ allowed: true })),
  };
  const tools = createSandboxedFsTools({
    cwd: root,
    policy: policyFor(root),
    accessMode: 'sandboxed',
    promptBridge,
    pathGrants,
    log: vi.fn(),
  });
  const tool = (name: string) => tools.find((t: { name: string }) => t.name === name) as {
    execute: (id: string, p: unknown) => Promise<unknown>;
  };
  return { base, root, outside, tool, promptBridge };
}

describe('fs wrappers honour durable path grants from the trusted authority', () => {
  it('a recursive folder WRITE grant allows an outside write without a prompt', async () => {
    const base = scratch();
    const outside = path.join(base, 'elsewhere');
    mkdirSync(outside);
    const { tool, promptBridge } = setup([grant(outside)]);
    const target = path.join(outside, 'nested', 'out.png');

    await tool('write').execute('call-1', { path: target, content: 'x' });

    expect(promptBridge.promptWrite).not.toHaveBeenCalled();
    expect(executeMocks.get('write')).toHaveBeenCalledWith('call-1', { path: target, content: 'x' }, undefined, undefined);
  });

  it('a WRITE grant is not a READ grant: reading the same folder still prompts', async () => {
    const base = scratch();
    const outside = path.join(base, 'elsewhere');
    mkdirSync(outside);
    writeFileSync(path.join(outside, 'a.md'), '');
    const { tool, promptBridge } = setup([grant(outside)]);

    await tool('read').execute('call-2', { path: path.join(outside, 'a.md') });
    expect(promptBridge.promptRead).toHaveBeenCalledTimes(1);

    await tool('write').execute('call-3', { path: path.join(outside, 'b.md'), content: 'x' });
    expect(promptBridge.promptWrite).not.toHaveBeenCalled();
  });

  it('a FILE grant covers that exact path only; a sibling prompts', async () => {
    const base = scratch();
    const outside = path.join(base, 'elsewhere');
    mkdirSync(outside);
    const granted = path.join(outside, 'granted.md');
    const { tool, promptBridge } = setup([grant(granted, { kind: 'file', recursive: false })]);

    await tool('write').execute('call-4', { path: granted, content: 'x' });
    expect(promptBridge.promptWrite).not.toHaveBeenCalled();

    await tool('write').execute('call-5', { path: path.join(outside, 'sibling.md'), content: 'x' });
    expect(promptBridge.promptWrite).toHaveBeenCalledTimes(1);
  });

  it('a non-recursive folder grant covers direct children only', async () => {
    const base = scratch();
    const outside = path.join(base, 'elsewhere');
    mkdirSync(path.join(outside, 'deep'), { recursive: true });
    const { tool, promptBridge } = setup([grant(outside, { recursive: false })]);

    await tool('write').execute('call-6', { path: path.join(outside, 'direct.md'), content: 'x' });
    expect(promptBridge.promptWrite).not.toHaveBeenCalled();

    await tool('write').execute('call-7', { path: path.join(outside, 'deep', 'nested.md'), content: 'x' });
    expect(promptBridge.promptWrite).toHaveBeenCalledTimes(1);
  });

  it('a symlink planted inside a granted folder pointing elsewhere still prompts (judged by the real location)', async () => {
    const base = scratch();
    const outside = path.join(base, 'elsewhere');
    const victim = path.join(base, 'victim');
    mkdirSync(outside);
    mkdirSync(victim);
    symlinkSync(victim, path.join(outside, 'escape'));
    const { tool, promptBridge } = setup([grant(outside)]);

    await tool('write').execute('call-8', { path: path.join(outside, 'escape', 'pwned.md'), content: 'x' });

    expect(promptBridge.promptWrite).toHaveBeenCalledTimes(1);
    const [resolved] = (promptBridge.promptWrite as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(resolved).toBe(path.join(victim, 'pwned.md'));
  });

  it('a grant never overrides the hard floor', async () => {
    const base = scratch();
    const outside = path.join(base, 'elsewhere');
    mkdirSync(outside);
    const { tool, promptBridge } = setup([grant(outside), grant(outside, { capability: 'read' })]);

    await expect(tool('write').execute('call-9', { path: path.join(outside, '.env'), content: 'x' })).rejects.toThrow();
    expect(promptBridge.promptWrite).not.toHaveBeenCalled();
    expect(executeMocks.get('write')).not.toHaveBeenCalled();
  });

  it('a background session (no user) executes a granted write instead of denying', async () => {
    const base = scratch();
    const outside = path.join(base, 'elsewhere');
    mkdirSync(outside);
    const bridge = createNoUserBridge();
    const { tool } = setup([grant(outside)], bridge);
    const target = path.join(outside, 'report.md');

    await expect(tool('write').execute('call-10', { path: target, content: 'x' })).resolves.toBeDefined();
    expect(executeMocks.get('write')).toHaveBeenCalledTimes(1);

    // …but an ungranted sibling folder is still denied without a prompt.
    await expect(
      tool('write').execute('call-11', { path: path.join(base, 'other', 'x.md'), content: 'x' }),
    ).rejects.toThrow(/write denied by policy/);
  });
});
