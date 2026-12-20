/**
 * H1 — sessionMode='project' resolution + fail-open fallback tests
 *
 * Verifies that when a cron job is scheduled with `payload.sessionMode='project'`
 * the executor:
 *
 *   (a) HAPPY PATH: resolves `job.project_id` to a vault project directory,
 *       passes that directory as the child cwd to both engine paths, and
 *       appends the project's CLAUDE.md to the system prompt under a
 *       `<project-claude-md>` block.
 *   (b) NO project_id: logs a `[cron] sessionMode=project requested but
 *       project <none> did not resolve; falling back to isolated. reason=...`
 *       warning and proceeds with the default cwd (isolated semantics).
 *   (c) INVALID project_id: same fallback as (b) with reason mentioning the
 *       id that was not found.
 *   (d) VALID dir but NO CLAUDE.md: cwd still switches to the project dir,
 *       but no `<project-claude-md>` block is appended (claudeMd=null).
 *
 * These tests cover the pure resolver (`resolveProjectCwd`) with a real
 * synthetic vault on /tmp, plus the Pi engine path (`executeIsolated` →
 * `executePiIsolated`) via mocks.
 *
 * NOTE: the resolver is intentionally forgiving — it must NEVER throw. Cron
 * jobs should fail-open with a warning, never fail-closed on a misconfigured
 * project association. See docs/architecture/cron-engine-routing.md
 * (The Dispatch Contract).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdirSync, writeFileSync, rmSync, realpathSync, symlinkSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

// ---------------------------------------------------------------------------
// Hoisted mocks (pattern: matches session-modes.spec.ts + executor-routing.spec.ts)
// ---------------------------------------------------------------------------

const { mockSpawn, mockPiAgentQuery, mockRunPiSession } = vi.hoisted(() => ({
  mockRunPiSession: vi.fn(),
  mockSpawn: vi.fn(),
  mockPiAgentQuery: vi.fn(),
}));

vi.mock('child_process', () => ({
  spawn: mockSpawn,
  default: { spawn: mockSpawn },
}));

vi.mock('../../../src-tauri/sidecar/observability/langfuse-helpers.mjs', () => ({
  getDefaultSystemPrompt: vi.fn().mockReturnValue({
    type: 'preset',
    preset: 'claude_code',
    append: '',
  }),
  default: {
    getDefaultSystemPrompt: vi.fn().mockReturnValue({
      type: 'preset',
      preset: 'claude_code',
      append: '',
    }),
  },
}));
vi.mock('../../../src-tauri/sidecar/observability/index.mjs', () => ({
  isLangfuseEnabled: vi.fn().mockReturnValue(false),
  startObservation: vi.fn(),
}));

vi.mock('../../../src-tauri/sidecar/engine/pi-session.mjs', () => ({
  piAgentQuery: mockPiAgentQuery,
}));
// Spec 6 (B3): cron dispatches through the PiSessionHost. The H1 project
// resolution feeds input.cwd + ctx.systemPromptOverride.
vi.mock('../../../src-tauri/sidecar/engine/pi-session-host.mjs', () => ({
  runPiSession: mockRunPiSession,
}));
vi.mock('../../../src-tauri/sidecar/permissions/background-policy.mjs', () => ({
  mintBackgroundRunPolicyContext: vi.fn((input: any) => ({
    __minted: true,
    policyIdentity: 'bg-policy-1',
    executionCwd: input?.containmentRoot,
    userAvailable: false,
    accessMode: 'sandboxed',
  })),
  buildBackgroundCanUseTool: vi.fn(() => vi.fn(async () => ({ behavior: 'deny' }))),
}));

vi.mock('../../../src-tauri/sidecar/engine/pi-sandbox/index.mjs', () => ({
  createSandboxedPiTools: vi.fn().mockResolvedValue({
    tools: [],
    sandboxActive: false,
    policy: {},
  }),
  isSandboxAvailable: vi.fn().mockReturnValue(false),
}));

vi.mock('../../../src-tauri/sidecar/engine/mcp-bridge.mjs', () => ({
  buildPiCustomTools: vi.fn().mockResolvedValue({
    tools: [],
    toolsRef: { current: [] },
    sessionRef: { current: null },
  }),
  extractMcpToolDefs: vi.fn().mockReturnValue([]),
}));

vi.mock('../../../src-tauri/sidecar/prompts/loader.mjs', () => ({
  loadFullSystemPrompt: vi.fn().mockReturnValue('mock personality'),
  loadToolsDoc: vi.fn().mockReturnValue('mock tools'),
}));

vi.mock('../../../src-tauri/sidecar/engine/pi-system-prompt.mjs', () => ({
  buildOrionSystemPrompt: vi.fn().mockReturnValue('mock orion system prompt'),
}));

vi.mock('../../../src-tauri/sidecar/usage-reporter.mjs', () => ({
  reportPiUsage: vi.fn().mockResolvedValue(undefined),
}));

// ---------------------------------------------------------------------------
// SUT — imported AFTER hoisted mocks
// ---------------------------------------------------------------------------

import { executeIsolated, resolveProjectCwd } from '../../../src-tauri/sidecar/cron/executor.mjs';

// ---------------------------------------------------------------------------
// Synthetic vault on /tmp (real FS, cleaned up in afterEach)
// ---------------------------------------------------------------------------

let vaultRoot: string;
let prevVaultRootEnv: string | undefined;

beforeEach(() => {
  // Create a fresh tmp vault: {tmp}/orion-h1-<pid-rand>/Projects/...
  vaultRoot = join(tmpdir(), `orion-h1-${process.pid}-${Math.random().toString(36).slice(2, 10)}`);
  mkdirSync(join(vaultRoot, 'Projects'), { recursive: true });

  // Point getOrionHome() at this vault via ORION_VAULT_ROOT so the executor
  // picks up the synthetic tree (real paths.mjs, no need to mock).
  prevVaultRootEnv = process.env.ORION_VAULT_ROOT;
  process.env.ORION_VAULT_ROOT = vaultRoot;

  mockRunPiSession.mockResolvedValue({
    engine: 'pi-agent',
    responseText: 'ok',
    usage: { inputTokens: 1, outputTokens: 1 },
    cost: { totalUsd: 0 },
  });
  mockPiAgentQuery.mockResolvedValue({
    engine: 'pi-agent',
    provider: 'google',
    modelId: 'gemini-2.5-flash',
    text: 'pi reply',
    thinking: '',
    cancelled: false,
    piStopReason: 'stop',
    usage: { inputTokens: 10, outputTokens: 5 },
    cost: { totalUsd: 0.001 },
  });
});

afterEach(() => {
  try {
    rmSync(vaultRoot, { recursive: true, force: true });
  } catch {
    // ignore — tmpdir cleanup is best-effort
  }
  if (prevVaultRootEnv === undefined) {
    delete process.env.ORION_VAULT_ROOT;
  } else {
    process.env.ORION_VAULT_ROOT = prevVaultRootEnv;
  }
  vi.clearAllMocks();
});

// ---------------------------------------------------------------------------
// Synthetic-project helpers
// ---------------------------------------------------------------------------

/** Create a project directory with an optional CLAUDE.md + _meta.yaml. */
function makeProject(slug: string, opts: { id?: string; claudeMd?: string } = {}) {
  const dir = join(vaultRoot, 'Projects', slug);
  mkdirSync(dir, { recursive: true });
  const metaLines = [`slug: ${slug}`, `name: Test ${slug}`];
  if (opts.id) metaLines.push(`id: ${opts.id}`);
  writeFileSync(join(dir, '_meta.yaml'), metaLines.join('\n') + '\n', 'utf-8');
  if (opts.claudeMd !== undefined) {
    writeFileSync(join(dir, 'CLAUDE.md'), opts.claudeMd, 'utf-8');
  }
  return dir;
}

function makeJob(
  overrides: Record<string, unknown> = {},
  payloadOverrides: Record<string, unknown> = {},
) {
  return {
    id: 'job_h1_test',
    payload: JSON.stringify({
      message: 'hi',
      model: 'google/gemini-2.5-flash',
      sessionMode: 'project',
      ...payloadOverrides,
    }),
    permission_mode: 'sandbox',
    timeout_seconds: 10,
    project_id: null as string | null,
    ...overrides,
  };
}

function makeDeps() {
  return {
    log: vi.fn(),
    projectDir: '/mock/project',
    orionDir: '/mock/project',
    skillsPaths: [],
    buildSystemPrompt: vi.fn().mockResolvedValue('claude system prompt'),
  };
}

// ===========================================================================
// resolveProjectCwd — pure unit tests
// ===========================================================================

describe('H1: resolveProjectCwd pure resolver', () => {
  it('HAPPY (slug): resolves slug → vault cwd + loads CLAUDE.md', () => {
    const dir = makeProject('getting-started', {
      claudeMd: '# Project CLAUDE.md\nRules for this project.',
    });

    const res = resolveProjectCwd('getting-started', { vaultRoot });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.cwd).toBe(dir);
      expect(res.claudeMd).toContain('Rules for this project.');
    }
  });

  it('HAPPY (id-field): resolves proj_* id from _meta.yaml → vault cwd', () => {
    const dir = makeProject('my-project', {
      id: 'proj_my_project',
      claudeMd: '# Meta-indexed project',
    });

    const res = resolveProjectCwd('proj_my_project', { vaultRoot });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.cwd).toBe(dir);
      expect(res.claudeMd).toContain('Meta-indexed project');
    }
  });

  it('FALLBACK: missing projectId → { ok: false, reason contains "no project_id" }', () => {
    const res = resolveProjectCwd(null, { vaultRoot });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reason).toMatch(/no project_id/);
    }
  });

  it('FALLBACK: invalid projectId → { ok: false, reason mentions id }', () => {
    const res = resolveProjectCwd('nonexistent-project', { vaultRoot });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reason).toMatch(/nonexistent-project/);
      expect(res.reason).toMatch(/not found/);
    }
  });

  it('MISSING CLAUDE.md: dir exists but no CLAUDE.md → { ok: true, claudeMd: null }', () => {
    const dir = makeProject('bare-project', {/* no claudeMd */});

    const res = resolveProjectCwd('bare-project', { vaultRoot });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.cwd).toBe(dir);
      expect(res.claudeMd).toBeNull();
    }
  });

  it('BAD VAULT: empty projectId ("") → fallback with no-project_id reason', () => {
    const res = resolveProjectCwd('', { vaultRoot });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reason).toMatch(/no project_id/);
    }
  });

  it('FAIL-OPEN: never throws — even when vaultRoot is undefined', () => {
    // Simulate total vault-root failure — getOrionHome() falls back to ~/Orion/
    // internally, and if Projects/ also doesn't exist there we should still
    // return { ok: false } rather than crashing.
    expect(() =>
      resolveProjectCwd('whatever', {
        vaultRoot: '/nonexistent/path/that/does/not/exist',
      }),
    ).not.toThrow();

    const res = resolveProjectCwd('whatever', {
      vaultRoot: '/nonexistent/path/that/does/not/exist',
    });
    expect(res.ok).toBe(false);
  });
});

// ===========================================================================
// executeIsolated — Pi path — sessionMode='project' branch
// ===========================================================================

describe("H1: executeIsolated (Pi) — sessionMode='project' happy path", () => {
  it('resolves project_id → cwd passed to piAgentQuery + CLAUDE.md in systemPrompt', async () => {
    const dir = makeProject('getting-started', {
      claudeMd: 'Project brief: ship H1 by EOD.',
    });

    const job = makeJob({ project_id: 'getting-started' });
    const deps = makeDeps();

    await executeIsolated(job, deps);

    expect(mockRunPiSession).toHaveBeenCalledTimes(1);
    const hostInput = mockRunPiSession.mock.calls[0][0];
    const args = {
      cwd: hostInput.cwd,
      orionSystemPrompt: hostInput.deps.ctx.systemPromptOverride,
      isContinue: hostInput.deps.ctx.isContinue,
      conversationId: hostInput.deps.ctx.options.conversationId,
    };

    // cwd switched to the project directory (canonicalized — Spec 6 B3
    // realpaths before minting the background policy).
    expect(args.cwd).toBe(realpathSync(dir));

    // system prompt has the <project-claude-md> block with the file contents
    expect(args.orionSystemPrompt).toContain('<project-claude-md>');
    expect(args.orionSystemPrompt).toContain('ship H1 by EOD.');
    expect(args.orionSystemPrompt).toContain('</project-claude-md>');

    // conversation identity unchanged
    expect(args.conversationId).toBe(`cron_${job.id}`);

    // No warn log emitted on happy path — only the resolution info log
    const warnCalls = (deps.log as ReturnType<typeof vi.fn>).mock.calls.filter(
      (c) => typeof c[0] === 'string' && c[0].includes('falling back to isolated'),
    );
    expect(warnCalls.length).toBe(0);

    // Info log confirms the resolution
    const resolvedLogs = (deps.log as ReturnType<typeof vi.fn>).mock.calls.filter(
      (c) => typeof c[0] === 'string' && c[0].includes('sessionMode=project resolved'),
    );
    expect(resolvedLogs.length).toBe(1);
    expect(resolvedLogs[0][0]).toContain('claudeMd=loaded');
  });
});

describe('H1: executeIsolated (Pi) — fail-open fallbacks', () => {
  it('MISSING project_id → warn log + fallback to isolated cwd', async () => {
    const job = makeJob({ project_id: null });
    const deps = makeDeps();

    await executeIsolated(job, deps);

    expect(mockRunPiSession).toHaveBeenCalledTimes(1);
    const hostInput = mockRunPiSession.mock.calls[0][0];
    const args = {
      cwd: hostInput.cwd,
      orionSystemPrompt: hostInput.deps.ctx.systemPromptOverride,
      isContinue: hostInput.deps.ctx.isContinue,
    };

    // cwd stayed on default (deps.projectDir) — NOT the vault Projects/ dir
    expect(args.cwd).toBe('/mock/project');

    // System prompt has NO <project-claude-md> block
    expect(args.orionSystemPrompt).not.toContain('<project-claude-md>');

    // Warn log was emitted with the fail-open phrasing
    const warnCalls = (deps.log as ReturnType<typeof vi.fn>).mock.calls.filter(
      (c) =>
        typeof c[0] === 'string' &&
        c[0].includes('sessionMode=project requested') &&
        c[0].includes('falling back to isolated'),
    );
    expect(warnCalls.length).toBe(1);
    expect(warnCalls[0][0]).toContain('reason=');
  });

  it('INVALID project_id → warn log + fallback + reason contains the id', async () => {
    const job = makeJob({ project_id: 'ghost-project' });
    const deps = makeDeps();

    await executeIsolated(job, deps);

    const hostInput = mockRunPiSession.mock.calls[0][0];
    const args = {
      cwd: hostInput.cwd,
      orionSystemPrompt: hostInput.deps.ctx.systemPromptOverride,
      isContinue: hostInput.deps.ctx.isContinue,
    };
    expect(args.cwd).toBe('/mock/project');
    expect(args.orionSystemPrompt).not.toContain('<project-claude-md>');

    const warnCalls = (deps.log as ReturnType<typeof vi.fn>).mock.calls.filter(
      (c) => typeof c[0] === 'string' && c[0].includes('falling back to isolated'),
    );
    expect(warnCalls.length).toBe(1);
    expect(warnCalls[0][0]).toContain('ghost-project');
    expect(warnCalls[0][0]).toContain('not found');
  });

  it('MISSING CLAUDE.md: valid dir, no CLAUDE.md → cwd switches but no <project-claude-md> block', async () => {
    const dir = makeProject('bare-project'); // no CLAUDE.md

    const job = makeJob({ project_id: 'bare-project' });
    const deps = makeDeps();

    await executeIsolated(job, deps);

    const hostInput = mockRunPiSession.mock.calls[0][0];
    const args = {
      cwd: hostInput.cwd,
      orionSystemPrompt: hostInput.deps.ctx.systemPromptOverride,
      isContinue: hostInput.deps.ctx.isContinue,
    };

    // cwd switched successfully
    expect(args.cwd).toBe(realpathSync(dir));

    // System prompt does NOT have the <project-claude-md> block (no file to load)
    expect(args.orionSystemPrompt).not.toContain('<project-claude-md>');

    // No warn — resolution succeeded (claudeMd absence is not a failure)
    const warnCalls = (deps.log as ReturnType<typeof vi.fn>).mock.calls.filter(
      (c) => typeof c[0] === 'string' && c[0].includes('falling back to isolated'),
    );
    expect(warnCalls.length).toBe(0);

    // Info log has claudeMd=absent
    const resolvedLogs = (deps.log as ReturnType<typeof vi.fn>).mock.calls.filter(
      (c) => typeof c[0] === 'string' && c[0].includes('sessionMode=project resolved'),
    );
    expect(resolvedLogs.length).toBe(1);
    expect(resolvedLogs[0][0]).toContain('claudeMd=absent');
  });
});

// ===========================================================================
// Regression: other sessionModes + piCwd precedence should be unaffected
// ===========================================================================

describe('H1: regression — other sessionModes remain isolated-default', () => {
  it("sessionMode='isolated' → NO project resolution attempted even with project_id set", async () => {
    makeProject('getting-started', { claudeMd: 'should NOT be loaded' });

    const job = makeJob({ project_id: 'getting-started' }, { sessionMode: 'isolated' });
    const deps = makeDeps();

    await executeIsolated(job, deps);

    const hostInput = mockRunPiSession.mock.calls[0][0];
    const args = {
      cwd: hostInput.cwd,
      orionSystemPrompt: hostInput.deps.ctx.systemPromptOverride,
      isContinue: hostInput.deps.ctx.isContinue,
    };
    expect(args.cwd).toBe('/mock/project'); // unchanged default
    expect(args.orionSystemPrompt).not.toContain('<project-claude-md>');

    // No info log about sessionMode=project because we never took that branch
    const branchLogs = (deps.log as ReturnType<typeof vi.fn>).mock.calls.filter(
      (c) => typeof c[0] === 'string' && c[0].includes('sessionMode=project'),
    );
    expect(branchLogs.length).toBe(0);
  });

  it("sessionMode='persistent' + project_id set → no cwd swap, isContinue still true", async () => {
    makeProject('getting-started', { claudeMd: 'ignored in persistent' });

    const job = makeJob({ project_id: 'getting-started' }, { sessionMode: 'persistent' });

    await executeIsolated(job, makeDeps());

    const hostInput = mockRunPiSession.mock.calls[0][0];
    const args = {
      cwd: hostInput.cwd,
      orionSystemPrompt: hostInput.deps.ctx.systemPromptOverride,
      isContinue: hostInput.deps.ctx.isContinue,
    };
    expect(args.cwd).toBe('/mock/project'); // stayed on default
    expect(args.isContinue).toBe(true); // persistent flag preserved
    expect(args.orionSystemPrompt).not.toContain('<project-claude-md>');
  });

  it('heartbeat / memory-extractor override (piCwd) wins over project-mode resolution', async () => {
    // When piCwd is explicitly set (heartbeat, memory-extractor), we do NOT
    // switch to the project dir — those jobs need vault root for Read/Write.
    makeProject('ignored', { claudeMd: 'ignored in piCwd path' });

    const job = makeJob({ project_id: 'ignored' });
    const deps = {
      ...makeDeps(),
      piCwd: '/override/heartbeat/cwd',
    };

    await executeIsolated(job, deps);

    const hostInput = mockRunPiSession.mock.calls[0][0];
    const args = {
      cwd: hostInput.cwd,
      orionSystemPrompt: hostInput.deps.ctx.systemPromptOverride,
      isContinue: hostInput.deps.ctx.isContinue,
    };
    expect(args.cwd).toBe('/override/heartbeat/cwd');
    expect(args.orionSystemPrompt).not.toContain('<project-claude-md>');
  });
});

// ===========================================================================
// Spec 9: bare Claude labels share Pi project-path canonicalization
// ===========================================================================

describe('Spec 9: bare Claude label project cwd', () => {
  it('canonicalizes a symlinked project cwd before entering the Pi host', async () => {
    const target = join(vaultRoot, 'real-target');
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, '_meta.yaml'), 'slug: sym-proj\nname: Sym\n', 'utf-8');
    const symlinkDir = join(vaultRoot, 'Projects', 'sym-proj');
    symlinkSync(target, symlinkDir, 'dir');
    const canonicalTarget = realpathSync(symlinkDir);
    expect(canonicalTarget).not.toBe(symlinkDir);

    const job = makeJob(
      { project_id: 'sym-proj' },
      { model: 'claude-sonnet-4-6' },
    );

    await executeIsolated(job, makeDeps());

    expect(mockRunPiSession).toHaveBeenCalledTimes(1);
    expect(mockSpawn).not.toHaveBeenCalled();
    const [input] = mockRunPiSession.mock.calls[0];
    expect(input.route).toMatchObject({
      engine: 'pi',
      provider: 'orion-anthropic',
      modelId: 'claude-sonnet-4-6',
    });
    expect(input.cwd).toBe(canonicalTarget);
  });
});
