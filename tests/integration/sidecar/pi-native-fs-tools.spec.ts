/**
 * Real-effect integration proof for the sandboxed native Pi filesystem tools.
 *
 * Spec 1 (Pi-only roadmap) / mega-plan Task 1 Step 3: uses the ACTUAL
 * @earendil-works/pi-coding-agent tool implementations (no mocks) through
 * createSandboxedFsTools() and proves on-disk effects — the write/edit path
 * must succeed natively with no Orion Write fallback.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { createSandboxedFsTools } from '../../../src-tauri/sidecar/engine/pi-sandbox/fs-wrappers.mjs';
import { createNoUserBridge } from '../../../src-tauri/sidecar/engine/pi-sandbox/prompt-bridge.mjs';
import { buildPolicy } from '../../../src-tauri/sidecar/engine/pi-sandbox/policy-loader.mjs';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/**
 * @param stripAllowRoots - keep ONLY the workspace root as an allow root so a
 *   real on-disk sibling counts as "outside every root" (the OS temp dir is a
 *   built-in root since #587 Phase C).
 * @param noUser - use the background (no-user) bridge, which auto-denies.
 */
function makeWorkspace({ stripAllowRoots = false, noUser = false } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orion-pi-fs-int-')));
  roots.push(root);
  const outside = realpathSync(mkdtempSync(join(tmpdir(), 'orion-pi-fs-out-')));
  roots.push(outside);
  const base = buildPolicy({ fileRoot: root, log: vi.fn() });
  const policy = stripAllowRoots
    ? { ...base, filesystem: { ...base.filesystem, allowRead: [root], allowWrite: [root] } }
    : base;
  const promptBridge = noUser
    ? createNoUserBridge()
    : {
        promptRead: vi.fn(async () => ({ allowed: true })),
        promptWrite: vi.fn(async () => ({ allowed: true })),
      };
  const tools = createSandboxedFsTools({
    cwd: root,
    policy,
    accessMode: 'sandboxed',
    promptBridge,
    log: vi.fn(),
  });
  const tool = (name: string) => tools.find((t: any) => t.name === name) as any;
  return { root, outside, tool, promptBridge };
}

const signal = new AbortController().signal;
const onUpdate = () => {};

describe('native Pi filesystem tools — real on-disk effects', () => {
  it('write persists the exact UTF-8 bytes', async () => {
    const { root, tool } = makeWorkspace();
    const file = join(root, 'proof.txt');
    await tool('write').execute('c1', { path: file, content: 'hello pi — ünïcode\n' }, signal, onUpdate);
    expect(readFileSync(file, 'utf8')).toBe('hello pi — ünïcode\n');
  });

  it('edit changes only the requested occurrence', async () => {
    const { root, tool } = makeWorkspace();
    const file = join(root, 'edit.txt');
    writeFileSync(file, 'alpha beta gamma\nbeta stays here? no: only the unique target moves\n');
    await tool('edit').execute(
      'c2',
      { path: file, edits: [{ oldText: 'alpha beta gamma', newText: 'alpha BETA gamma' }] },
      signal,
      onUpdate,
    );
    expect(readFileSync(file, 'utf8')).toBe(
      'alpha BETA gamma\nbeta stays here? no: only the unique target moves\n',
    );
  });

  it('read honors offset and limit', async () => {
    const { root, tool } = makeWorkspace();
    const file = join(root, 'lines.txt');
    writeFileSync(file, 'line1\nline2\nline3\nline4\nline5\nline6\nline7\n');
    const result = await tool('read').execute('c3', { path: file, offset: 2, limit: 2 }, signal, onUpdate);
    const text = JSON.stringify(result);
    expect(text).toContain('line3');
    expect(text).not.toContain('line1');
    expect(text).not.toContain('line6');
  });

  it('grep preserves pattern and glob options and returns the expected match', async () => {
    const { root, tool } = makeWorkspace();
    writeFileSync(join(root, 'a.md'), 'a needle in markdown\n');
    writeFileSync(join(root, 'b.txt'), 'a needle in text\n');
    const result = await tool('grep').execute(
      'c4',
      { path: root, pattern: 'needle', glob: '*.md' },
      signal,
      onUpdate,
    );
    const text = JSON.stringify(result);
    expect(text).toContain('a.md');
    expect(text).not.toContain('b.txt');
  });

  it('find preserves its pattern options and returns the expected path', async () => {
    const { root, tool } = makeWorkspace();
    writeFileSync(join(root, 'target.md'), 'x\n');
    writeFileSync(join(root, 'other.txt'), 'x\n');
    const result = await tool('find').execute('c5', { pattern: '*.md', path: root }, signal, onUpdate);
    const text = JSON.stringify(result);
    expect(text).toContain('target.md');
    expect(text).not.toContain('other.txt');
  });

  it('ls lists the expected directory entry', async () => {
    const { root, tool } = makeWorkspace();
    writeFileSync(join(root, 'visible.txt'), 'x\n');
    const result = await tool('ls').execute('c6', { path: root }, signal, onUpdate);
    expect(JSON.stringify(result)).toContain('visible.txt');
  });

  // #587 Phase C (D2): the OS temp dir is a BUILT-IN writable root, so a
  // sibling temp directory is not "outside" any more — it writes without a
  // prompt. A path outside EVERY root prompts (Allow once) instead of failing
  // with a mode hint; with no user it is denied and creates nothing.
  it('a write under the OS temp root is allowed without a prompt (built-in root)', async () => {
    const { tool, promptBridge } = makeWorkspace();
    const sibling = realpathSync(mkdtempSync(join(tmpdir(), 'orion-pi-fs-out-')));
    roots.push(sibling);
    const target = join(sibling, 'temp-note.txt');
    await tool('write').execute('c7', { path: target, content: 'temp ok' }, signal, onUpdate);
    expect(readFileSync(target, 'utf8')).toBe('temp ok');
    expect(promptBridge.promptWrite).not.toHaveBeenCalled();
  });

  it('a write outside every root with no user is denied and creates nothing', async () => {
    const { tool, outside } = makeWorkspace({ stripAllowRoots: true, noUser: true });
    const escape = join(outside, 'escape.txt');
    await expect(
      tool('write').execute('c8', { path: escape, content: 'nope' }, signal, onUpdate),
    ).rejects.toThrow(/write denied by policy/);
    expect(existsSync(escape)).toBe(false);
  });

  it('a write outside every root prompts once and, when allowed, really writes', async () => {
    const { tool, outside, promptBridge } = makeWorkspace({ stripAllowRoots: true });
    const target = join(outside, 'approved.txt');
    await tool('write').execute('c9', { path: target, content: 'approved' }, signal, onUpdate);
    expect(promptBridge.promptWrite).toHaveBeenCalledTimes(1);
    expect(promptBridge.promptWrite).toHaveBeenCalledWith(
      target,
      'path outside the Sandboxed access roots',
      expect.objectContaining({
        toolCallId: 'c9',
        obligation: { capability: 'write', presentedPath: target, resolvedPath: target, kind: 'file', scopes: ['once', 'project', 'global'], targets: ['file', 'directory'] },
      }),
    );
    expect(readFileSync(target, 'utf8')).toBe('approved');
  });

  it('the secret floor stays a hard block in every case and creates nothing', async () => {
    const { root, tool, promptBridge } = makeWorkspace();
    const secret = join(root, '.env');
    await expect(
      tool('write').execute('c10', { path: secret, content: 'KEY=x' }, signal, onUpdate),
    ).rejects.toThrow(/denyWrite/);
    expect(existsSync(secret)).toBe(false);
    expect(promptBridge.promptWrite).not.toHaveBeenCalled();
  });
});
