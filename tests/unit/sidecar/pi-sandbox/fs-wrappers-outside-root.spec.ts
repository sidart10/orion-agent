/**
 * Pi filesystem wrappers — outside-root behaviour (#587 Phase C, B8 / D2).
 *
 * Before: a write or read outside the containment root threw
 * "Switch to Unrestricted access…" without ever reaching the prompt bridge.
 * Now: hard floors still throw; built-in roots (Desktop, Documents,
 * Downloads, OS temp) allow without a prompt; anything else PROMPTS for an
 * invocation-scoped approval (Allow once) and carries the exact resource
 * obligation; background sessions (no-user bridge) deny without a prompt.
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
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'orion-outside-')));
  roots.push(dir);
  return dir;
}

/**
 * A policy whose only allow roots are the project root plus the given
 * "built-in" roots (stand-ins for Desktop/Documents/Downloads), with the
 * real deny floors preserved.
 */
function policyFor(root: string, builtInRoots: string[]) {
  const base = buildPolicy({ fileRoot: root, log: vi.fn() });
  return {
    ...base,
    filesystem: { ...base.filesystem, allowRead: [root, ...builtInRoots], allowWrite: [root, ...builtInRoots] },
  };
}

function setup({
  builtInRoots = [] as string[],
  accessMode = 'sandboxed' as 'sandboxed' | 'unrestricted',
  bridge = undefined as undefined | ReturnType<typeof createNoUserBridge>,
} = {}) {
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
    policy: policyFor(root, builtInRoots),
    accessMode,
    promptBridge,
    log: vi.fn(),
  });
  const tool = (name: string) => tools.find((t: { name: string }) => t.name === name) as {
    execute: (id: string, p: unknown) => Promise<unknown>;
  };
  return { base, root, outside, tool, promptBridge };
}

describe('outside-root write → PROMPT (Allow once), never "switch to Unrestricted"', () => {
  it('prompts with the exact resource obligation and executes on allow', async () => {
    const { outside, tool, promptBridge } = setup();
    const target = path.join(outside, 'note.md');

    await tool('write').execute('call-1', { path: target, content: 'hi' });

    expect(promptBridge.promptWrite).toHaveBeenCalledTimes(1);
    const [resolved, reason, context] = (promptBridge.promptWrite as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(resolved).toBe(target);
    expect(reason).toBe('path outside the Sandboxed access roots');
    expect(context).toEqual({
      toolCallId: 'call-1',
      obligation: { capability: 'write', presentedPath: target, resolvedPath: target, kind: 'file', scopes: ['once', 'project', 'global'], targets: ['file', 'directory'] },
    });
    expect(executeMocks.get('write')).toHaveBeenCalledWith('call-1', { path: target, content: 'hi' }, undefined, undefined);
  });

  it('denies with a policy message (not a mode hint) when the user declines', async () => {
    const { outside, tool, promptBridge } = setup();
    (promptBridge.promptWrite as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ allowed: false });
    const target = path.join(outside, 'note.md');

    await expect(tool('write').execute('call-2', { path: target, content: 'hi' })).rejects.toThrow(
      /write denied by policy/,
    );
    await expect(tool('write').execute('call-2b', { path: target, content: 'hi' })).resolves.toBeDefined();
    expect(executeMocks.get('write')).toHaveBeenCalledTimes(1);
  });

  it('a relative path resolves against the containment root (in-root → no prompt)', async () => {
    const { root, tool, promptBridge } = setup();
    await tool('write').execute('call-3', { path: 'notes/new.md', content: 'x' });
    expect(promptBridge.promptWrite).not.toHaveBeenCalled();
    expect(executeMocks.get('write')).toHaveBeenCalledWith(
      'call-3',
      { path: path.join(root, 'notes', 'new.md'), content: 'x' },
      undefined,
      undefined,
    );
  });

  it('a write under a built-in root (Documents stand-in) is allowed without a prompt', async () => {
    const base = scratch();
    const documents = path.join(base, 'Documents');
    mkdirSync(documents);
    const { tool, promptBridge } = setup({ builtInRoots: [documents] });
    const target = path.join(documents, 'report.md');

    await tool('write').execute('call-4', { path: target, content: 'x' });

    expect(promptBridge.promptWrite).not.toHaveBeenCalled();
    expect(executeMocks.get('write')).toHaveBeenCalledTimes(1);
  });

  it('a sibling of a built-in root still prompts', async () => {
    const base = scratch();
    const documents = path.join(base, 'Documents');
    const sibling = path.join(base, 'Documents-old');
    mkdirSync(documents);
    mkdirSync(sibling);
    const { tool, promptBridge } = setup({ builtInRoots: [documents] });

    await tool('write').execute('call-5', { path: path.join(sibling, 'x.md'), content: 'x' });

    expect(promptBridge.promptWrite).toHaveBeenCalledTimes(1);
  });

  it('the secret floor is NEVER promptable, even outside the root', async () => {
    const { outside, tool, promptBridge } = setup();
    await expect(tool('write').execute('call-6', { path: path.join(outside, '.env'), content: 'x' })).rejects.toThrow(
      /denyWrite/,
    );
    expect(promptBridge.promptWrite).not.toHaveBeenCalled();
    expect(executeMocks.get('write')).not.toHaveBeenCalled();
  });

  it('a symlink inside the root pointing outside prompts (not allowed silently)', async () => {
    const { root, outside, tool, promptBridge } = setup();
    writeFileSync(path.join(outside, 'target.txt'), 'x');
    symlinkSync(path.join(outside, 'target.txt'), path.join(root, 'innocent.txt'));

    await tool('write').execute('call-7', { path: path.join(root, 'innocent.txt'), content: 'y' });

    expect(promptBridge.promptWrite).toHaveBeenCalledTimes(1);
    expect((promptBridge.promptWrite as ReturnType<typeof vi.fn>).mock.calls[0][0]).toBe(path.join(outside, 'target.txt'));
  });

  it('edit goes through the same write prompt with the edit call id', async () => {
    const { outside, tool, promptBridge } = setup();
    const target = path.join(outside, 'note.md');
    writeFileSync(target, 'seed');
    await tool('edit').execute('call-8', { path: target, edits: [] });
    expect(promptBridge.promptWrite).toHaveBeenCalledWith(target, expect.any(String), expect.objectContaining({ toolCallId: 'call-8' }));
  });
});

describe('outside-root read → PROMPT', () => {
  it('prompts with a read obligation and executes on allow', async () => {
    const { outside, tool, promptBridge } = setup();
    const target = path.join(outside, 'data.txt');
    writeFileSync(target, 'x');

    await tool('read').execute('call-9', { path: target });

    expect(promptBridge.promptRead).toHaveBeenCalledWith(target, 'path outside the Sandboxed access roots', {
      toolCallId: 'call-9',
      obligation: { capability: 'read', presentedPath: target, resolvedPath: target, kind: 'file', scopes: ['once', 'project', 'global'], targets: ['file', 'directory'] },
    });
    expect(executeMocks.get('read')).toHaveBeenCalledTimes(1);
  });

  it('grep / find / ls on an outside directory prompt too', async () => {
    const { outside, tool, promptBridge } = setup();
    await tool('grep').execute('call-10', { pattern: 'x', path: outside });
    await tool('find').execute('call-11', { pattern: '*', path: outside });
    await tool('ls').execute('call-12', { path: outside });
    expect(promptBridge.promptRead).toHaveBeenCalledTimes(3);
  });
});

describe('background sessions (no user) deny without a prompt', () => {
  it('the no-user bridge denies an outside-root write with a policy error, never hangs', async () => {
    const { outside, tool } = setup({ bridge: createNoUserBridge() });
    await expect(
      tool('write').execute('call-13', { path: path.join(outside, 'x.md'), content: 'x' }),
    ).rejects.toThrow(/write denied by policy/);
    expect(executeMocks.get('write')).not.toHaveBeenCalled();
  });
});

describe('Unrestricted keeps the floor and skips containment', () => {
  it('writes outside the root without a prompt, still refuses the secret floor', async () => {
    const { outside, tool, promptBridge } = setup({ accessMode: 'unrestricted' });
    await tool('write').execute('call-14', { path: path.join(outside, 'x.md'), content: 'x' });
    expect(promptBridge.promptWrite).not.toHaveBeenCalled();
    await expect(tool('write').execute('call-15', { path: path.join(outside, 'id_rsa.pem'), content: 'x' })).rejects.toThrow(
      /denyWrite/,
    );
  });
});
