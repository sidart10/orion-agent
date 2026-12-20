/**
 * Tests for engine/pi-sandbox/bash-wrapper.mjs
 *
 * P1.5 (G14) + P5.4 (G13) — PLAN-mcp-dual-engine-alignment-2026-06-12:
 * first-token control flow BEFORE wrapCommand(), strictly in this order:
 *   (1) disabled slug  → hard deny ("disabled in Settings"), never executes
 *   (2) bypass prefix  → unsandboxed path WITH validateHostEnv hardening
 *                        (Claude excludedCommands parity)
 *   (3) everything else → wrapCommand() sandbox as before
 *
 * env-hardening.mjs is intentionally REAL here so the bypass-path assertions
 * prove validateHostEnv is actually applied (LD_PRELOAD stripped).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => {
  const spawnCalls: Array<{ cmd: string; args: string[]; opts: any }> = [];
  const spawn = vi.fn((cmd: string, args: string[], opts: any) => {
    spawnCalls.push({ cmd, args, opts });
    return {
      stdout: { on: vi.fn() },
      stderr: { on: vi.fn() },
      on: (event: string, cb: (code?: number) => void) => {
        if (event === 'close') setImmediate(() => cb(0));
      },
      kill: vi.fn(),
    };
  });
  const wrapCommand = vi.fn(async (command: string) => `WRAPPED::${command}`);
  const wrapWithCredentialFloor = vi.fn((command: string) => `FLOOR::${command}`);
  const isSandboxAvailable = vi.fn(() => true);
  const isCredentialFloorAvailable = vi.fn(() => true);
  // Capture the operations bag so tests can drive exec() directly.
  const createBashTool = vi.fn((cwd: string, opts: any) => ({
    name: 'bash',
    cwd,
    operations: opts.operations,
  }));
  return { spawnCalls, spawn, wrapCommand, wrapWithCredentialFloor, isSandboxAvailable, isCredentialFloorAvailable, createBashTool };
});

vi.mock('child_process', () => ({
  default: { spawn: mocks.spawn },
  spawn: mocks.spawn,
}));

// Bare specifier suffices: vitest.config.ts aliases pi-coding-agent to a single
// physical copy, so test-side and sidecar-side resolution share one module id.
vi.mock('@earendil-works/pi-coding-agent', () => ({
  createBashTool: mocks.createBashTool,
}));

vi.mock('../../../../src-tauri/sidecar/engine/pi-sandbox/sandbox-runtime.mjs', () => ({
  isSandboxAvailable: mocks.isSandboxAvailable,
  isCredentialFloorAvailable: mocks.isCredentialFloorAvailable,
  wrapCommand: mocks.wrapCommand,
  wrapWithCredentialFloor: mocks.wrapWithCredentialFloor,
  annotateStderr: vi.fn(() => ''),
  cleanupAfterCommand: vi.fn(),
}));
vi.mock('../../../../src-tauri/sidecar/protocol/emit.mjs', () => ({
  log: vi.fn(),
}));

import { createSandboxedBashTool } from '../../../../src-tauri/sidecar/engine/pi-sandbox/bash-wrapper.mjs';

function makeExec(opts: { bypass?: string[]; denied?: string[]; accessMode?: 'sandboxed' | 'unrestricted' } = {}) {
  const promptBridge = {
    promptBash: vi.fn(async () => ({ allowed: true })),
  };
  const tool: any = createSandboxedBashTool({
    cwd: '/tmp',
    promptBridge,
    deniedCommandPrefixes: opts.denied ?? [],
    accessMode: opts.accessMode ?? 'sandboxed',
  });
  return { exec: tool.operations.exec, promptBridge };
}

async function run(
  exec: (cmd: string, cwd: string, opts: any) => Promise<{ exitCode: number | null }>,
  command: string,
) {
  const chunks: string[] = [];
  const onData = (b: Buffer) => chunks.push(b.toString());
  // LD_PRELOAD is on the DANGEROUS_ENV_VARS strip list — the REAL
  // validateHostEnv must remove it on every executing path.
  const env = { SAFE: 'ok', LD_PRELOAD: '/tmp/evil.so', PATH: '/usr/bin:/bin' };
  const result = await exec(command, '/tmp/work', { onData, env });
  return { result, output: chunks.join('') };
}

describe('pi-sandbox bash-wrapper — mandatory floor + disabled deny', () => {
  beforeEach(() => {
    mocks.spawnCalls.length = 0;
    mocks.spawn.mockClear();
    mocks.wrapCommand.mockClear();
    mocks.wrapWithCredentialFloor.mockClear();
    mocks.isSandboxAvailable.mockClear();
    mocks.isSandboxAvailable.mockReturnValue(true);
    mocks.isCredentialFloorAvailable.mockClear();
    mocks.isCredentialFloorAvailable.mockReturnValue(true);
  });

  it('enabled native slug remains sandboxed, including compound shell suffixes', async () => {
    const { exec } = makeExec({ bypass: ['remindctl'] });
    const { result } = await run(exec, 'remindctl list today; touch /tmp/escaped');

    expect(result.exitCode).toBe(0);
    expect(mocks.wrapCommand).toHaveBeenCalledWith(
      'remindctl list today; touch /tmp/escaped',
      expect.anything(),
    );
    expect(mocks.spawnCalls).toHaveLength(1);
    const call = mocks.spawnCalls[0];
    expect(call.cmd).toBe('/bin/sh');
    expect(call.args).toEqual(['-c', 'WRAPPED::remindctl list today; touch /tmp/escaped']);
    expect(call.opts.env.LD_PRELOAD).toBeUndefined();
    expect(call.opts.env.SAFE).toBe('ok');
  });

  it('DISABLED slug → denied, even when the slug is ALSO in the bypass list (deny fires BEFORE bypass)', async () => {
    // Slug present in BOTH lists — post-P5.4 ordering invariant: the deny
    // must win or "disable" in Settings would be silently un-denied by the
    // P1.5 unsandboxed bypass.
    const { exec } = makeExec({ bypass: ['imsg'], denied: ['imsg'] });
    const { result, output } = await run(exec, 'imsg send "hi"');

    expect(result.exitCode).toBe(126);
    expect(output).toContain('disabled in Settings');
    // Never executed via ANY path.
    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(mocks.wrapCommand).not.toHaveBeenCalled();
  });

  it('disabled slug not in the bypass list is also denied', async () => {
    const { exec } = makeExec({ denied: ['peekaboo'] });
    const { result, output } = await run(exec, 'peekaboo capture');

    expect(result.exitCode).toBe(126);
    expect(output).toContain('disabled in Settings');
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it("'orion media ...' cannot bypass the sandbox", async () => {
    const { exec } = makeExec({ bypass: ['orion', 'ccw'] });
    const { result } = await run(exec, 'orion media image generate --prompt "sunset"');

    expect(result.exitCode).toBe(0);
    expect(mocks.wrapCommand).toHaveBeenCalledWith(
      'orion media image generate --prompt "sunset"',
      expect.anything(),
    );
    expect(mocks.spawnCalls).toHaveLength(1);
    expect(mocks.spawnCalls[0].args[1]).toBe('WRAPPED::orion media image generate --prompt "sunset"');
    expect(mocks.spawnCalls[0].opts.env.LD_PRELOAD).toBeUndefined();
  });

  it('unrelated command → sandboxed via wrapCommand as before', async () => {
    const { exec } = makeExec({ bypass: ['orion'], denied: ['imsg'] });
    const { result } = await run(exec, 'ls -la');

    expect(result.exitCode).toBe(0);
    expect(mocks.wrapCommand).toHaveBeenCalledWith('ls -la', expect.anything());
    expect(mocks.spawnCalls).toHaveLength(1);
    expect(mocks.spawnCalls[0].args[1]).toBe('WRAPPED::ls -la');
  });

  it('matches the FIRST TOKEN only — no prefix/substring leakage', async () => {
    const { exec } = makeExec({ bypass: ['orion'] });

    // 'orionx' starts with 'orion' but is a different first token → sandboxed.
    await run(exec, 'orionx --help');
    expect(mocks.wrapCommand).toHaveBeenCalledWith('orionx --help', expect.anything());

    mocks.wrapCommand.mockClear();
    mocks.spawnCalls.length = 0;

    // 'orion' appearing as an argument (not first token) → sandboxed.
    await run(exec, 'echo orion');
    expect(mocks.wrapCommand).toHaveBeenCalledWith('echo orion', expect.anything());
    expect(mocks.spawnCalls[0].args[1]).toBe('WRAPPED::echo orion');
  });

  it('empty lists preserve the legacy flow (everything sandboxed)', async () => {
    const { exec } = makeExec();
    await run(exec, 'remindctl list');
    expect(mocks.wrapCommand).toHaveBeenCalledWith('remindctl list', expect.anything());
  });

  it('an already-aborted signal rejects typed before any spawn', async () => {
    const { exec } = makeExec();
    const controller = new AbortController();
    controller.abort();
    await expect(
      exec('sleep 5', '/tmp/work', { onData: vi.fn(), env: { PATH: '/usr/bin' }, signal: controller.signal }),
    ).rejects.toMatchObject({ code: 'PI_COMMAND_CANCELLED', name: 'PiCommandCancelledError' });
    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(mocks.wrapCommand).not.toHaveBeenCalled();
  });

  it('Unrestricted runs ordinary commands without initializing the OS sandbox and keeps env hardening', async () => {
    const { exec, promptBridge } = makeExec({ accessMode: 'unrestricted' });
    const { result } = await run(exec, 'ls /Users');

    expect(result.exitCode).toBe(0);
    expect(mocks.isSandboxAvailable).not.toHaveBeenCalled();
    expect(mocks.wrapCommand).not.toHaveBeenCalled();
    expect(promptBridge.promptBash).not.toHaveBeenCalled();
    expect(mocks.spawnCalls[0].args).toEqual(['-c', 'FLOOR::ls /Users']);
    expect(mocks.spawnCalls[0].opts.env.LD_PRELOAD).toBeUndefined();
  });

  // Item 2 (2026-11 permission audit): the standalone credential floor is a
  // macOS sandbox-exec profile. Off macOS (Windows ships) it cannot be applied,
  // so every path that needs it must refuse up front — never ask the user to
  // approve a command that is then guaranteed to fail with "Sandbox wrap failed".
  describe('credential floor unavailable (non-macOS)', () => {
    it('Unrestricted refuses immediately with a clear message, no spawn', async () => {
      mocks.isCredentialFloorAvailable.mockReturnValue(false);
      const { exec, promptBridge } = makeExec({ accessMode: 'unrestricted' });
      const { result, output } = await run(exec, 'ls');

      expect(result.exitCode).toBe(126);
      expect(output).toMatch(/not available on this platform/i);
      expect(output).not.toContain('Sandbox wrap failed');
      expect(promptBridge.promptBash).not.toHaveBeenCalled();
      expect(mocks.wrapWithCredentialFloor).not.toHaveBeenCalled();
      expect(mocks.spawn).not.toHaveBeenCalled();
    });

    it('Sandboxed without an OS sandbox refuses WITHOUT prompting first', async () => {
      mocks.isSandboxAvailable.mockReturnValue(false);
      mocks.isCredentialFloorAvailable.mockReturnValue(false);
      const { exec, promptBridge } = makeExec();
      const { result, output } = await run(exec, 'ls');

      expect(result.exitCode).toBe(126);
      expect(output).toMatch(/not available on this platform/i);
      expect(promptBridge.promptBash).not.toHaveBeenCalled();
      expect(mocks.spawn).not.toHaveBeenCalled();
    });

    it('Sandboxed WITH an OS sandbox (Linux bwrap) still runs through wrapCommand', async () => {
      mocks.isCredentialFloorAvailable.mockReturnValue(false);
      const { exec, promptBridge } = makeExec();
      const { result } = await run(exec, 'ls');

      expect(result.exitCode).toBe(0);
      expect(mocks.wrapCommand).toHaveBeenCalledWith('ls', expect.anything());
      expect(promptBridge.promptBash).not.toHaveBeenCalled();
    });

    it('macOS without an OS sandbox keeps the prompt → credential-floor path', async () => {
      mocks.isSandboxAvailable.mockReturnValue(false);
      const { exec, promptBridge } = makeExec();
      const { result } = await run(exec, 'ls');

      expect(result.exitCode).toBe(0);
      expect(promptBridge.promptBash).toHaveBeenCalledTimes(1);
      expect(mocks.spawnCalls[0].args).toEqual(['-c', 'FLOOR::ls']);
    });
  });
});
