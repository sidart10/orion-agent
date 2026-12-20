/**
 * Pi filesystem wrappers — prompt/tool-card correlation (#587 Phase A, B5).
 *
 * When a native Read/Write/Edit policy miss routes through the sandbox
 * prompt bridge, the wrapper must forward the Pi tool-call id so the
 * permissionRequest event can name the transcript card it blocks. The
 * bridge, in turn, must hand that id to canUseTool as `{ toolCallId }`.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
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
import { createSandboxPromptBridge } from '../../../../src-tauri/sidecar/engine/pi-sandbox/prompt-bridge.mjs';
import { buildPolicy } from '../../../../src-tauri/sidecar/engine/pi-sandbox/policy-loader.mjs';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  executeMocks.clear();
});

/**
 * A policy whose built-in allow roots are emptied so an in-root path is a
 * policy MISS (prompt) rather than a hard containment violation. The deny
 * floors are preserved untouched.
 */
function policyWithoutAllowRoots(root: string) {
  const base = buildPolicy({ fileRoot: root, log: vi.fn() });
  return {
    ...base,
    filesystem: { ...base.filesystem, allowRead: [], allowWrite: [] },
  };
}

function setup() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orion-pi-corr-')));
  roots.push(root);
  const promptBridge = {
    promptRead: vi.fn(async () => ({ allowed: true })),
    promptWrite: vi.fn(async () => ({ allowed: true })),
  };
  const tools = createSandboxedFsTools({
    cwd: root,
    policy: policyWithoutAllowRoots(root),
    accessMode: 'sandboxed',
    promptBridge,
    log: vi.fn(),
  });
  const tool = (name: string) => tools.find((t: { name: string }) => t.name === name) as {
    execute: (id: string, p: unknown, s?: unknown, u?: unknown) => Promise<unknown>;
  };
  return { root, tool, promptBridge };
}

describe('fs wrappers forward the tool-call id to the prompt bridge', () => {
  it('write policy miss → promptWrite(path, reason, { toolCallId })', async () => {
    const { root, tool, promptBridge } = setup();
    const file = join(root, 'note.txt');
    writeFileSync(file, 'seed');

    await tool('write').execute('call-42', { path: file, content: 'hello' });

    expect(promptBridge.promptWrite).toHaveBeenCalledTimes(1);
    // #587 Phase C: the context also carries the assessed obligation.
    expect(promptBridge.promptWrite).toHaveBeenCalledWith(
      file,
      expect.any(String),
      expect.objectContaining({ toolCallId: 'call-42' }),
    );
    expect(executeMocks.get('write')).toHaveBeenCalledWith(
      'call-42',
      { path: file, content: 'hello' },
      undefined,
      undefined,
    );
  });

  it('edit policy miss → promptWrite carries the edit call id', async () => {
    const { root, tool, promptBridge } = setup();
    const file = join(root, 'note.txt');
    writeFileSync(file, 'seed');

    await tool('edit').execute('call-edit', { path: file, edits: [] });

    expect(promptBridge.promptWrite).toHaveBeenCalledWith(
      file,
      expect.any(String),
      expect.objectContaining({ toolCallId: 'call-edit' }),
    );
  });

  it('read policy miss → promptRead(path, reason, { toolCallId })', async () => {
    const { root, tool, promptBridge } = setup();
    const file = join(root, 'note.txt');
    writeFileSync(file, 'seed');

    await tool('read').execute('call-read', { path: file });

    expect(promptBridge.promptRead).toHaveBeenCalledWith(
      file,
      expect.any(String),
      expect.objectContaining({ toolCallId: 'call-read' }),
    );
  });
});

describe('sandbox prompt bridge hands the id to canUseTool', () => {
  it('canUseTool receives { toolCallId } as its options argument', async () => {
    const canUseTool = vi.fn(async () => ({ behavior: 'allow' }));
    const bridge = createSandboxPromptBridge({ canUseTool, log: vi.fn() });

    await bridge.promptWrite('/x/y.txt', 'path not in allowWrite', { toolCallId: 'call-7' });
    await bridge.promptRead('/x/y.txt', 'path not in allowRead', { toolCallId: 'call-8' });
    await bridge.promptBash('ls', 'sandbox unavailable');

    // #587 Phase C: the bridge also forwards the assessed obligation (null
    // when the caller did not supply one).
    expect(canUseTool).toHaveBeenNthCalledWith(
      1,
      'pi-sandbox-write',
      { filePath: '/x/y.txt', reason: 'path not in allowWrite' },
      { toolCallId: 'call-7', resourceObligations: null },
    );
    expect(canUseTool).toHaveBeenNthCalledWith(
      2,
      'pi-sandbox-read',
      { filePath: '/x/y.txt', reason: 'path not in allowRead' },
      { toolCallId: 'call-8', resourceObligations: null },
    );
    // No id available → explicit null, never undefined.
    expect(canUseTool).toHaveBeenNthCalledWith(
      3,
      'pi-sandbox-bash',
      { command: 'ls', reason: 'sandbox unavailable' },
      { toolCallId: null, resourceObligations: null },
    );
  });
});
