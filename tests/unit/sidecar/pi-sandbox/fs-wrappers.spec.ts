import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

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
import { buildPolicy } from '../../../../src-tauri/sidecar/engine/pi-sandbox/policy-loader.mjs';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  executeMocks.clear();
});

describe('Pi direct filesystem credential floor', () => {
  it.each(['sandboxed', 'unrestricted'] as const)(
    '%s denies a real synthetic .ssh/id_rsa before the vendor Read tool opens it',
    async (accessMode) => {
      const root = mkdtempSync(join(tmpdir(), 'orion-pi-floor-'));
      roots.push(root);
      const sshDir = join(root, '.ssh');
      mkdirSync(sshDir);
      const syntheticKey = join(sshDir, 'id_rsa');
      writeFileSync(syntheticKey, 'SYNTHETIC-NOT-A-SECRET');
      const policy = buildPolicy({ fileRoot: root, log: vi.fn() });
      const tools = createSandboxedFsTools({
        cwd: root,
        policy,
        accessMode,
        promptBridge: {
          promptRead: vi.fn(async () => ({ allowed: true })),
          promptWrite: vi.fn(async () => ({ allowed: true })),
        },
        log: vi.fn(),
      });
      const read = tools.find((tool: any) => tool.name === 'read') as any;
      await expect(read.execute('call', { path: syntheticKey }))
        .rejects.toThrow(/protected credential path/i);
      expect(executeMocks.get('read')).not.toHaveBeenCalled();
    },
  );

  it('denies a benignly named symlink whose canonical target is protected', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orion-pi-floor-'));
    roots.push(root);
    const sshDir = join(root, '.ssh');
    mkdirSync(sshDir);
    const syntheticKey = join(sshDir, 'id_rsa');
    writeFileSync(syntheticKey, 'SYNTHETIC-NOT-A-SECRET');
    const link = join(root, 'ordinary.txt');
    symlinkSync(syntheticKey, link);
    const tools = createSandboxedFsTools({
      cwd: root,
      policy: buildPolicy({ fileRoot: root, log: vi.fn() }),
      accessMode: 'unrestricted',
      promptBridge: { promptRead: vi.fn(), promptWrite: vi.fn() },
      log: vi.fn(),
    });
    const read = tools.find((tool: any) => tool.name === 'read') as any;
    await expect(read.execute('call', { path: link })).rejects.toThrow(/protected credential path/i);
    expect(executeMocks.get('read')).not.toHaveBeenCalled();
  });
});

describe('Pi fs wrapper argument preservation', () => {
  function setup() {
    // realpathSync so the canonical path the precheck injects equals the path
    // the test constructs (macOS tmpdir is a symlink into /private).
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'orion-pi-args-')));
    roots.push(root);
    const tools = createSandboxedFsTools({
      cwd: root,
      policy: buildPolicy({ fileRoot: root, log: vi.fn() }),
      accessMode: 'sandboxed',
      promptBridge: {
        promptRead: vi.fn(async () => ({ allowed: true })),
        promptWrite: vi.fn(async () => ({ allowed: true })),
      },
      log: vi.fn(),
    });
    const tool = (name: string) => tools.find((t: any) => t.name === name) as any;
    return { root, tool };
  }

  const signal = new AbortController().signal;
  const onUpdate = () => {};

  it('write receives the canonical path PLUS the original content', async () => {
    const { root, tool } = setup();
    const file = join(root, 'proof.txt');
    writeFileSync(file, 'seed');
    await tool('write').execute('call-1', { path: file, content: 'hello' }, signal, onUpdate);
    expect(executeMocks.get('write')).toHaveBeenCalledWith(
      'call-1',
      { path: file, content: 'hello' },
      signal,
      onUpdate,
    );
  });

  it('edit receives the canonical path PLUS the original edits array', async () => {
    const { root, tool } = setup();
    const file = join(root, 'proof.txt');
    writeFileSync(file, 'hello');
    await tool('edit').execute(
      'call-2',
      { path: file, edits: [{ oldText: 'hello', newText: 'goodbye' }] },
      signal,
      onUpdate,
    );
    expect(executeMocks.get('edit')).toHaveBeenCalledWith(
      'call-2',
      { path: file, edits: [{ oldText: 'hello', newText: 'goodbye' }] },
      signal,
      onUpdate,
    );
  });

  it('read receives the canonical path PLUS offset and limit', async () => {
    const { root, tool } = setup();
    const file = join(root, 'proof.txt');
    writeFileSync(file, 'l1\nl2\nl3\nl4\nl5\n');
    await tool('read').execute('call-3', { path: file, offset: 2, limit: 4 }, signal, onUpdate);
    expect(executeMocks.get('read')).toHaveBeenCalledWith(
      'call-3',
      { path: file, offset: 2, limit: 4 },
      signal,
      onUpdate,
    );
  });

  it('grep receives the canonical root PLUS pattern and glob', async () => {
    const { root, tool } = setup();
    await tool('grep').execute(
      'call-4',
      { path: root, pattern: 'needle', glob: '*.md' },
      signal,
      onUpdate,
    );
    expect(executeMocks.get('grep')).toHaveBeenCalledWith(
      'call-4',
      { path: root, pattern: 'needle', glob: '*.md' },
      signal,
      onUpdate,
    );
  });
});
