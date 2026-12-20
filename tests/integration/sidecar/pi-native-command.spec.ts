/**
 * Real-effect integration proof for the sandboxed native Pi command tool.
 *
 * Spec 1 (Pi-only roadmap) / mega-plan Task 2: drives the ACTUAL Pi bash tool
 * (no mocks) through createSandboxedBashTool() and proves workspace binding,
 * on-disk effects, env hardening in the child, typed cancellation, Sandboxed
 * containment, and Unrestricted ordinary-outside-path access.
 *
 * The credential/dangerous floor itself is contract-tested with real synthetic
 * files in tests/unit/sidecar/pi-sandbox/credential-floor-runtime.spec.ts.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { homedir, tmpdir } from 'node:os';

import { createSandboxedBashTool } from '../../../src-tauri/sidecar/engine/pi-sandbox/bash-wrapper.mjs';
import {
  buildPolicy,
  toSandboxRuntimeConfig,
} from '../../../src-tauri/sidecar/engine/pi-sandbox/policy-loader.mjs';
import {
  initSandbox,
  isSandboxAvailable,
  resetSandbox,
  wrapCommand,
} from '../../../src-tauri/sidecar/engine/pi-sandbox/sandbox-runtime.mjs';

const roots: string[] = [];
let savedPreload: string | undefined;

beforeEach(() => {
  savedPreload = process.env.LD_PRELOAD;
  process.env.LD_PRELOAD = '/tmp/evil.so';
});
afterEach(() => {
  if (savedPreload === undefined) delete process.env.LD_PRELOAD;
  else process.env.LD_PRELOAD = savedPreload;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function makeTool(accessMode: 'sandboxed' | 'unrestricted' = 'sandboxed') {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orion-pi-cmd-int-')));
  roots.push(root);
  // Mirror createSandboxedPiTools(): the OS sandbox must be initialized with
  // this workspace's runtime config before wrapCommand() may run.
  if (accessMode === 'sandboxed' && isSandboxAvailable()) {
    const policy = buildPolicy({ fileRoot: root, log: vi.fn() });
    await resetSandbox();
    await initSandbox({ config: toSandboxRuntimeConfig(policy), log: vi.fn() });
  }
  const tool = createSandboxedBashTool({
    cwd: root,
    accessMode,
    promptBridge: { promptBash: vi.fn(async () => ({ allowed: true })) },
    log: vi.fn(),
  }) as any;
  return { root, tool };
}

const onUpdate = () => {};

function textOf(result: unknown): string {
  return JSON.stringify(result);
}

/**
 * macOS seatbelt cannot nest: when this test process itself runs inside a
 * sandbox (agent harnesses do), sandbox-exec fails with sandbox_apply EPERM.
 * Probe once; sandbox-requiring cases skip loudly in that environment and run
 * fully in CI / a normal user shell. Mode-agnostic cases (env hardening,
 * cancellation) run everywhere via the unrestricted path, which shares
 * runSandboxed().
 */
async function sandboxCanApply(): Promise<boolean> {
  if (!isSandboxAvailable()) return false;
  // Faithful probe: initialize the REAL runtime config and run a trivial
  // command through the actual wrapCommand() profile — a permissive
  // hand-written profile can nest where the runtime's stricter one cannot.
  const probeRoot = realpathSync(mkdtempSync(join(tmpdir(), 'orion-pi-probe-')));
  try {
    const policy = buildPolicy({ fileRoot: probeRoot, log: vi.fn() });
    await resetSandbox();
    await initSandbox({ config: toSandboxRuntimeConfig(policy), log: vi.fn() });
    const wrapped = await wrapCommand('true');
    const { spawn } = await import('node:child_process');
    return await new Promise((resolve) => {
      const probe = spawn('/bin/sh', ['-c', wrapped]);
      probe.on('error', () => resolve(false));
      probe.on('close', (code) => resolve(code === 0));
    });
  } catch {
    return false;
  } finally {
    rmSync(probeRoot, { recursive: true, force: true });
  }
}
const sandboxApplies = await sandboxCanApply();

describe.skipIf(process.platform !== 'darwin')('native Pi command tool — real execution effects', () => {
  it.skipIf(isSandboxAvailable() && !sandboxApplies)(
    'pwd starts in the bound workspace',
    async () => {
      const { root, tool } = await makeTool();
      const signal = new AbortController().signal;
      const result = await tool.execute('c1', { command: 'pwd' }, signal, onUpdate);
      expect(textOf(result)).toContain(root);
    },
  );

  it.skipIf(isSandboxAvailable() && !sandboxApplies)(
    'a command write creates the file in the workspace',
    async () => {
      const { root, tool } = await makeTool();
      const signal = new AbortController().signal;
      await tool.execute('c2', { command: 'printf pi > command-proof.txt' }, signal, onUpdate);
      expect(readFileSync(join(root, 'command-proof.txt'), 'utf8')).toBe('pi');
    },
  );

  it('dangerous env vars are absent in the child', async () => {
    const { tool } = await makeTool('unrestricted');
    const signal = new AbortController().signal;
    const result = await tool.execute('c3', { command: 'env' }, signal, onUpdate);
    expect(textOf(result)).not.toContain('LD_PRELOAD');
  });

  it('an abort terminates a long-running child with a typed cancellation', async () => {
    const { tool } = await makeTool('unrestricted');
    const controller = new AbortController();
    const pending = tool.execute('c4', { command: 'sleep 30' }, controller.signal, onUpdate);
    setTimeout(() => controller.abort(), 300);
    await expect(pending).rejects.toMatchObject({ code: 'PI_COMMAND_CANCELLED' });
  }, 15_000);

  it.skipIf(!sandboxApplies)(
    'Sandboxed rejects a write outside the allowed boundary',
    async () => {
      const { tool } = await makeTool('sandboxed');
      // NOT under tmpdir — the runtime always allows the temp root. HOME is
      // outside every allowWrite entry, so this is a true containment probe.
      const outside = join(homedir(), `orion-pi-cmd-out-${Date.now()}`);
      mkdirSync(outside);
      roots.push(outside);
      const escape = join(outside, 'escape.txt');
      const signal = new AbortController().signal;
      await expect(
        tool.execute('c5', { command: `printf x > ${escape}` }, signal, onUpdate),
      ).rejects.toThrow(/exited with code/);
      expect(existsSync(escape)).toBe(false);
    },
    30_000,
  );

  it.skipIf(!sandboxApplies || !existsSync(join(homedir(), '.ssh')))(
    'Sandboxed denies reading ~/.ssh through the absolute-path floor',
    async () => {
      // The OS profile can only deny ABSOLUTE paths (allowRead precedence
      // makes glob floors inert there) — credentialFloorAbsolutePaths()
      // covers the well-known HOME credential dirs. Workspace-local
      // credential files remain a documented bash-only residual gap,
      // still glob-blocked in-process for the Read/Write/Edit tools.
      const { tool } = await makeTool('sandboxed');
      const signal = new AbortController().signal;
      let failed = false;
      let message = '';
      try {
        await tool.execute('c8', { command: `ls ${join(homedir(), '.ssh')}` }, signal, onUpdate);
      } catch (err: any) {
        failed = true;
        message = String(err?.message ?? err);
      }
      expect(failed).toBe(true);
      expect(message).toContain('exited with code');
    },
    30_000,
  );

  it('Unrestricted permits an ordinary outside-workspace temp path', async () => {
    const { tool } = await makeTool('unrestricted');
    const outside = realpathSync(mkdtempSync(join(tmpdir(), 'orion-pi-cmd-unr-')));
    roots.push(outside);
    const target = join(outside, 'allowed.txt');
    const signal = new AbortController().signal;
    await tool.execute('c6', { command: `printf ok > ${target}` }, signal, onUpdate);
    expect(readFileSync(target, 'utf8')).toBe('ok');
  });
});
