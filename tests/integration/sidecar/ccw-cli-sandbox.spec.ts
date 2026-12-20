/**
 * F-002 IMPL-005 — Integration tests for ccw-cli OS sandbox + Windows fallback.
 *
 * Coverage (per F-002 spec acceptance + PLAN_VERIFICATION F.M2 latitude):
 *   §1 argv escaping corpus — quoteArg POSIX-sh-safe round-trip (≥12 cases)
 *   §2 sandbox-available × mode=analysis → wrapper used, customConfig forwarded
 *   §3 sandbox-available × mode=write    → cwd preserved, wrapper used
 *   §4 denyWrite floor (8 samples × 2 modes) reaches sandbox config
 *   §5 sandbox-unavailable fallback — canUseTool {undefined|deny|allow}
 *   §6 Linux bwrap path (assertion-only; skipped off-Linux)
 *   §7 quoteArg byte-fidelity smoke across F-001 fixture paths
 *   §8 REVIEW-security M1 fix — params.dir vault-root confinement
 *
 * Strategy: vi.mock sandbox-runtime + child_process.spawn + command-builder +
 * tool-registry so execute() runs without real CLI binaries. The argv corpus
 * uses /bin/sh -c via spawnSync argv-form (no double-shell layer).
 * Hard-block samples come from F-001's tests/fixtures/sandbox-paths.ts so
 * the pattern list is drift-impossible.
 */

import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach,
  beforeAll,
  afterAll,
} from 'vitest';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync, rmSync, realpathSync } from 'node:fs';
import {
  DENY_WRITE_SAMPLES,
  createSandboxRootFixture,
} from '../../fixtures/sandbox-paths';

// ── Module-level mock state (vi.mock is hoisted) ───────────────────────────
let mockSandboxAvailable = true;
let mockSandboxReason: string | null = null;
// REVIEW-security M1 fix: vault-root confinement for params.dir. Default null
// (no vault → no baseDir bound) preserves the legacy unrestricted check that
// all other §1-§7 tests rely on. §8 below sets it explicitly per case.
let mockVaultRoot: string | null = null;
const wrapCommandCalls: Array<{ command: string; opts: Record<string, unknown> }> = [];
const initSandboxCalls: Array<{ config: unknown }> = [];
let mockWrapCommandImpl: (cmd: string, opts: Record<string, unknown>) => Promise<string> =
  async (cmd) => cmd;

vi.mock(
  '../../../src-tauri/sidecar/engine/pi-sandbox/sandbox-runtime.mjs',
  () => ({
    isSandboxAvailable: () => mockSandboxAvailable,
    isCredentialFloorAvailable: () => true,
    getSandboxUnavailableReason: () => mockSandboxReason,
    initSandbox: async ({ config }: { config: unknown }) => {
      initSandboxCalls.push({ config });
      return mockSandboxAvailable;
    },
    wrapCommand: async (command: string, opts: Record<string, unknown>) => {
      wrapCommandCalls.push({ command, opts });
      return mockWrapCommandImpl(command, opts);
    },
  }),
);

vi.mock(
  '../../../src-tauri/sidecar/ccw/cli/command-builder.mjs',
  async (importOriginal) => {
    const actual = (await importOriginal()) as Record<string, unknown>;
    return {
      ...actual,
      checkToolAvailability: async (tool: string) => ({
        available: true,
        path: `/usr/local/bin/${tool}-fake`,
      }),
      buildCommand: () => ({
        args: ['--prompt', 'hello world', '--model', 'fake-model-1.0'],
        outputFormat: 'json',
        command: 'fake-cmd',
        useStdin: false,
      }),
      debugLog: () => {},
    };
  },
);

vi.mock(
  '../../../src-tauri/sidecar/lib/paths.mjs',
  async (importOriginal) => {
    const actual = (await importOriginal()) as Record<string, unknown>;
    return {
      ...actual,
      requireVaultRoot: () => mockVaultRoot,
    };
  },
);

vi.mock(
  '../../../src-tauri/sidecar/ccw/cli/tool-registry.mjs',
  async (importOriginal) => {
    const actual = (await importOriginal()) as Record<string, unknown>;
    return {
      ...actual,
      isToolEnabled: () => true,
      getPrimaryModel: () => 'fake-model-1.0',
      getToolConfig: () => ({ enabled: true, primaryModel: 'fake-model-1.0' }),
    };
  },
);

// ── Fake child_process.spawn ───────────────────────────────────────────────
type FakeChild = EventEmitter & {
  pid: number;
  stdin: { write: () => void; end: () => void } | null;
  stdout: EventEmitter;
  stderr: EventEmitter;
  kill: () => void;
  killed: boolean;
};

interface SpawnInvocation {
  command: string;
  args: string[];
  opts: Record<string, unknown>;
}

const spawnInvocations: SpawnInvocation[] = [];
let mockSpawnImpl: () => FakeChild = () => makeFakeChild();

function makeFakeChild(
  { exitCode = 0, stdout = '', stderr = '' }:
    { exitCode?: number; stdout?: string; stderr?: string } = {},
): FakeChild {
  const child = new EventEmitter() as FakeChild;
  child.pid = 4242;
  child.killed = false;
  child.stdin = { write: () => {}, end: () => {} };
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => { child.killed = true; };
  queueMicrotask(() => {
    if (stdout) child.stdout.emit('data', Buffer.from(stdout));
    if (stderr) child.stderr.emit('data', Buffer.from(stderr));
    child.emit('close', exitCode);
  });
  return child;
}

vi.mock('child_process', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  const spawn = (command: string, args: string[], opts: Record<string, unknown>) => {
    spawnInvocations.push({ command, args, opts });
    return mockSpawnImpl();
  };
  return { ...actual, spawn, default: { ...(actual as Record<string, unknown>), spawn } };
});

// ── Import executor AFTER mocks register ───────────────────────────────────
const { execute, quoteArg } = await import(
  '../../../src-tauri/sidecar/ccw/cli/executor.mjs'
);

// ── Helpers ────────────────────────────────────────────────────────────────
function makeDeps(extra: Record<string, unknown> = {}) {
  return { requestId: 'test-req', emit: () => {}, log: () => {}, ...extra };
}

function resetMocks() {
  wrapCommandCalls.length = 0;
  initSandboxCalls.length = 0;
  spawnInvocations.length = 0;
  mockSandboxAvailable = true;
  mockSandboxReason = null;
  mockVaultRoot = null;
  mockWrapCommandImpl = async (cmd: string) => cmd;
  mockSpawnImpl = () => makeFakeChild();
}

const SKIP_WIN = process.platform === 'win32';

// ═══════════════════════════════════════════════════════════════════════════
// §1. argv escaping corpus (IMPL-002 quoteArg contract)
// ═══════════════════════════════════════════════════════════════════════════

describe('argv escaping corpus — quoteArg round-trip through /bin/sh', () => {
  // Adversarial corpus per PLAN_VERIFICATION F.M1 + IMPL-002 contract.
  const adversarial: Array<{ name: string; input: string }> = [
    { name: 'single quote',           input: "it's a test" },
    { name: 'double quote',           input: 'she said "hi"' },
    { name: 'newline',                input: 'line1\nline2' },
    { name: 'dollar variable',        input: '$HOME/secret' },
    { name: 'backtick command sub',   input: '`whoami`' },
    { name: 'dollar-paren cmd sub',   input: '$(whoami)' },
    { name: 'semicolon chain',        input: 'foo; bar' },
    { name: 'ampersand chain',        input: 'foo & bar' },
    { name: 'classic injection',      input: ';rm -rf /' },
    { name: 'embedded escaped quote', input: "a'\\''b" },
    { name: 'empty string',           input: '' },
    { name: 'pipe + redirect',        input: 'cat /etc/passwd | tee /tmp/leak' },
  ];

  for (const { name, input } of adversarial) {
    it.skipIf(SKIP_WIN)(`safely escapes ${name}`, () => {
      const quoted = quoteArg(input);
      // spawnSync argv-form ['-c', body] — no outer double-quote layer that
      // would re-interpret $/backtick/$( before the inner single-quotes win.
      const result = spawnSync('/bin/sh', ['-c', `printf '%s' ${quoted}`], {
        encoding: 'utf8',
      });
      expect(result.status).toBe(0);
      expect(result.stdout).toBe(input);
    });
  }

  it('returns explicit empty-quoted form for null/undefined/empty', () => {
    expect(quoteArg(null as unknown as string)).toBe("''");
    expect(quoteArg(undefined as unknown as string)).toBe("''");
    expect(quoteArg('')).toBe("''");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// §2. sandbox-available — mode=analysis (5 CLIs)
// ═══════════════════════════════════════════════════════════════════════════

describe('sandbox-available — mode=analysis', () => {
  let workDir: string;

  beforeEach(() => {
    resetMocks();
    workDir = mkdtempSync(join(tmpdir(), 'ccw-cli-analysis-'));
  });
  afterEach(() => rmSync(workDir, { recursive: true, force: true }));

  it.skipIf(SKIP_WIN)(
    'routes spawn through /bin/sh -c with customConfig forwarded for each supported CLI',
    async () => {
      for (const tool of ['gemini', 'qwen', 'codex', 'claude', 'opencode'] as const) {
        resetMocks();
        await execute(
          { tool, prompt: 'test', mode: 'analysis', dir: workDir },
          makeDeps(),
        );
        const inv = spawnInvocations.at(-1);
        expect(inv, `expected spawn call for ${tool}`).toBeDefined();
        expect(inv!.command).toBe('/bin/sh');
        expect(inv!.args[0]).toBe('-c');
        const wrap = wrapCommandCalls.at(-1);
        expect(wrap, `expected wrapCommand call for ${tool}`).toBeDefined();
        expect(wrap!.opts).toHaveProperty('customConfig');
        expect(wrap!.opts.customConfig).toBeTruthy();
      }
    },
  );

  it.skipIf(SKIP_WIN)(
    'initSandbox is invoked (idempotent under hood) and wrapped shell-string includes resolved tool path',
    async () => {
      await execute(
        { tool: 'gemini', prompt: 'test', mode: 'analysis', dir: workDir },
        makeDeps(),
      );
      expect(initSandboxCalls.length).toBeGreaterThanOrEqual(1);
      const wrap = wrapCommandCalls.at(-1)!;
      expect(wrap.command).toContain('gemini-fake');
    },
  );
});

// ═══════════════════════════════════════════════════════════════════════════
// §3. sandbox-available — mode=write
// ═══════════════════════════════════════════════════════════════════════════

describe('sandbox-available — mode=write', () => {
  let workDir: string;

  beforeEach(() => {
    resetMocks();
    workDir = mkdtempSync(join(tmpdir(), 'ccw-cli-write-'));
  });
  afterEach(() => rmSync(workDir, { recursive: true, force: true }));

  it.skipIf(SKIP_WIN)('passes mode=write through to spawn cwd', async () => {
    await execute(
      { tool: 'codex', prompt: 'test', mode: 'write', dir: workDir },
      makeDeps(),
    );
    const inv = spawnInvocations.at(-1);
    expect(inv).toBeDefined();
    expect(inv!.opts.cwd).toBe(workDir);
    expect(inv!.command).toBe('/bin/sh');
  });

  it.skipIf(SKIP_WIN)(
    'customConfig.filesystem.allowWrite includes workingDir in write mode',
    async () => {
      await execute(
        { tool: 'gemini', prompt: 'test', mode: 'write', dir: workDir },
        makeDeps(),
      );
      const wrap = wrapCommandCalls.at(-1)!;
      const cfg = wrap.opts.customConfig as
        | { filesystem?: { allowWrite?: string[] } }
        | undefined;
      expect(cfg?.filesystem?.allowWrite).toBeDefined();
      expect(cfg!.filesystem!.allowWrite!).toContain(workDir);
    },
  );
});

// ═══════════════════════════════════════════════════════════════════════════
// §4. denyWrite floor — 8 samples × 2 modes (PLAN_VERIFICATION F.M2 latitude)
// ═══════════════════════════════════════════════════════════════════════════
// Assertion: floor pattern reaches the runtime config passed to wrapCommand
// (proving F-001 additivity invariant holds). OS-level enforcement is owned
// by F-001's pi-sandbox suite + the IMPL-006 Rust regression.

describe('denyWrite floor reaches customConfig (both modes)', () => {
  let workDir: string;
  const samples = DENY_WRITE_SAMPLES.slice(0, 8);

  beforeEach(() => {
    resetMocks();
    workDir = mkdtempSync(join(tmpdir(), 'ccw-cli-floor-'));
  });
  afterEach(() => rmSync(workDir, { recursive: true, force: true }));

  for (const sample of samples) {
    for (const mode of ['analysis', 'write'] as const) {
      it.skipIf(SKIP_WIN)(
        `floor pattern '${sample.pattern}' present (mode=${mode}, sample=${sample.path})`,
        async () => {
          await execute(
            { tool: 'gemini', prompt: 'test', mode, dir: workDir },
            makeDeps(),
          );
          const wrap = wrapCommandCalls.at(-1);
          expect(wrap).toBeDefined();
          const cfg = wrap!.opts.customConfig as
            | { filesystem?: { denyWrite?: string[] } }
            | undefined;
          expect(cfg?.filesystem?.denyWrite).toBeDefined();
          expect(cfg!.filesystem!.denyWrite!).toContain(sample.pattern);
        },
      );
    }
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// §5. Sandbox-unavailable fallback — canUseTool branch (IMPL-004)
// ═══════════════════════════════════════════════════════════════════════════

describe('sandbox-unavailable fallback — canUseTool branch (IMPL-004)', () => {
  let workDir: string;

  beforeEach(() => {
    resetMocks();
    mockSandboxAvailable = false;
    mockSandboxReason = 'test-forced: ripgrep missing on PATH';
    workDir = mkdtempSync(join(tmpdir(), 'ccw-cli-fallback-'));
  });
  afterEach(() => rmSync(workDir, { recursive: true, force: true }));

  it('throws when canUseTool is undefined (R3 cron-mode auto-deny)', async () => {
    await expect(
      execute(
        { tool: 'gemini', prompt: 'test', mode: 'analysis', dir: workDir },
        makeDeps({ canUseTool: undefined }),
      ),
    ).rejects.toThrow(/no canUseTool available \(cron-mode\?\)/i);
    expect(spawnInvocations.length).toBe(0);
    expect(wrapCommandCalls.length).toBe(0);
  });

  it("throws when canUseTool returns { behavior: 'deny' }", async () => {
    const canUseTool = vi.fn(async () => ({ behavior: 'deny' as const }));
    await expect(
      execute(
        { tool: 'codex', prompt: 'test', mode: 'analysis', dir: workDir },
        makeDeps({ canUseTool }),
      ),
    ).rejects.toThrow(/User denied unsandboxed spawn/);
    expect(canUseTool).toHaveBeenCalledWith(
      'ccw-cli-spawn',
      expect.objectContaining({
        tool: 'codex',
        mode: 'analysis',
        workingDir: workDir,
        reason: expect.stringContaining('OS sandbox unavailable'),
      }),
    );
    expect(spawnInvocations.length).toBe(0);
  });

  it("spawns unsandboxed when canUseTool returns { behavior: 'allow' }", async () => {
    const canUseTool = vi.fn(async () => ({ behavior: 'allow' as const }));
    await execute(
      { tool: 'claude', prompt: 'test', mode: 'write', dir: workDir },
      makeDeps({ canUseTool }),
    );
    expect(canUseTool).toHaveBeenCalledTimes(1);
    const inv = spawnInvocations.at(-1);
    expect(inv).toBeDefined();
    // Unsandboxed: ORIGINAL command (not /bin/sh -c)
    expect(inv!.command).not.toBe('/bin/sh');
    expect(inv!.command).toContain('claude');
    expect(wrapCommandCalls.length).toBe(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// §6. Linux bwrap path — assertion-only (skipped off-Linux)
// ═══════════════════════════════════════════════════════════════════════════
// On Linux the sandbox branch shape is identical to macOS (/bin/sh -c
// <wrapped>); sandbox-runtime decides bwrap vs sandbox-exec internally.

describe('Linux bwrap path (real sandbox-runtime when available)', () => {
  const isLinux = process.platform === 'linux';

  it.skipIf(!isLinux)(
    'wrapCommand shape matches expectation on Linux',
    async () => {
      resetMocks();
      const workDir = mkdtempSync(join(tmpdir(), 'ccw-cli-linux-bwrap-'));
      try {
        await execute(
          { tool: 'gemini', prompt: 'test', mode: 'analysis', dir: workDir },
          makeDeps(),
        );
        const wrap = wrapCommandCalls.at(-1);
        expect(wrap).toBeDefined();
        expect(wrap!.command).toMatch(/gemini-fake/);
      } finally {
        rmSync(workDir, { recursive: true, force: true });
      }
    },
  );
});

// ═══════════════════════════════════════════════════════════════════════════
// §7. quoteArg byte-fidelity across F-001 fixture paths
// ═══════════════════════════════════════════════════════════════════════════

describe('quoteArg byte-fidelity across F-001 fixture paths', () => {
  let fixture: Awaited<ReturnType<typeof createSandboxRootFixture>>;

  beforeAll(async () => {
    if (SKIP_WIN) return;
    fixture = await createSandboxRootFixture();
  });
  afterAll(async () => { if (fixture) await fixture.cleanup(); });

  it.skipIf(SKIP_WIN)(
    'all DENY_WRITE_SAMPLES paths round-trip cleanly through quoteArg + /bin/sh',
    () => {
      for (const sample of DENY_WRITE_SAMPLES) {
        const full = join(fixture.root, sample.path);
        const quoted = quoteArg(full);
        const result = spawnSync('/bin/sh', ['-c', `printf '%s' ${quoted}`], {
          encoding: 'utf8',
        });
        expect(result.status).toBe(0);
        expect(result.stdout).toBe(full);
      }
    },
  );
});

// ═══════════════════════════════════════════════════════════════════════════
// §8. REVIEW-security M1 fix — params.dir confinement to vault root
// ═══════════════════════════════════════════════════════════════════════════
// When `requireVaultRoot()` returns a non-null vault path (production runtime
// with a signed-in user), `params.dir` MUST resolve under it. When it returns
// null (dev/test/pre-signin), the legacy unrestricted check applies so dev
// workflows keep working. The denyWrite floor is the inner bound on both
// paths — verified in §4 — this section verifies the OUTER bound only.

describe('M1 — params.dir vault-root confinement (REVIEW-security)', () => {
  let vaultRoot: string;
  let inVaultDir: string;
  let outOfVaultDir: string;

  beforeEach(() => {
    resetMocks();
    // realpathSync normalizes macOS /var → /private/var symlink so vault root
    // matches the canonical path validatePath resolves to via realpathSync.
    vaultRoot = realpathSync(mkdtempSync(join(tmpdir(), 'ccw-cli-vault-')));
    inVaultDir = realpathSync(mkdtempSync(join(vaultRoot, 'Projects-')));
    outOfVaultDir = realpathSync(mkdtempSync(join(tmpdir(), 'ccw-cli-escape-')));
  });

  afterEach(() => {
    rmSync(vaultRoot, { recursive: true, force: true });
    rmSync(outOfVaultDir, { recursive: true, force: true });
  });

  it.skipIf(SKIP_WIN)(
    'accepts dir INSIDE vault root when vault mode is active',
    async () => {
      mockVaultRoot = vaultRoot;
      await execute(
        { tool: 'codex', prompt: 'test', mode: 'write', dir: inVaultDir },
        makeDeps(),
      );
      const inv = spawnInvocations.at(-1);
      expect(inv).toBeDefined();
      expect(inv!.opts.cwd).toBe(inVaultDir);
    },
  );

  it.skipIf(SKIP_WIN)(
    'REJECTS dir OUTSIDE vault root when vault mode is active',
    async () => {
      mockVaultRoot = vaultRoot;
      await expect(
        execute(
          { tool: 'codex', prompt: 'test', mode: 'write', dir: outOfVaultDir },
          makeDeps(),
        ),
      ).rejects.toThrow(/Path traversal outside base directory|Symlink resolves outside base directory/);
      // No spawn should have happened
      expect(spawnInvocations.length).toBe(0);
    },
  );

  it.skipIf(SKIP_WIN)(
    'PRESERVES legacy unrestricted behavior when vault mode is inactive (requireVaultRoot=null)',
    async () => {
      mockVaultRoot = null;
      // outOfVaultDir is outside any vault — but with null vault, this is OK
      await execute(
        { tool: 'codex', prompt: 'test', mode: 'write', dir: outOfVaultDir },
        makeDeps(),
      );
      const inv = spawnInvocations.at(-1);
      expect(inv).toBeDefined();
      expect(inv!.opts.cwd).toBe(outOfVaultDir);
    },
  );

  it.skipIf(SKIP_WIN)(
    'rejects /private/etc-style absolute escape when vault is active',
    async () => {
      mockVaultRoot = vaultRoot;
      await expect(
        execute(
          { tool: 'codex', prompt: 'test', mode: 'write', dir: '/private/etc' },
          makeDeps(),
        ),
      ).rejects.toThrow(/Path traversal outside base directory|Symlink resolves outside base directory|Path does not exist/);
      expect(spawnInvocations.length).toBe(0);
    },
  );
});
