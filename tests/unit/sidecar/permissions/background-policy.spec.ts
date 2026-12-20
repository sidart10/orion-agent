/**
 * Spec 6 (B2) — fail-closed background authority minting (brief M14).
 *
 * permissions/background-policy.mjs:
 *   - mintBackgroundRunPolicyContext({containmentRoot, projectPath,
 *     sessionType, entrypoint}) mints a REAL branded RunPolicyContext in the
 *     trusted sidecar parent process (createRunPolicyContext — minted,
 *     branded, frozen, in-process; never serialized — Contract 3). Fields
 *     derive ONLY from Rust-persisted job/agent rows +
 *     buildPiInternalAccessProfile(); the input surface REJECTS anything
 *     else (payload-derived fields cannot reach the mint).
 *   - buildBackgroundCanUseTool(policy, opts) returns the typed no-user
 *     closure: sandbox-safe allows flow through the shared deny-first
 *     resolver; anything requiring an interactive prompt returns the
 *     EXISTING typed unavailable-user result (never auto-allow, never
 *     hang).
 *
 * OQ2 disposition: sidecar-minted now; the Rust attestation token is
 * Spec 7 (no new Rust IPC in Spec 6).
 */

import { describe, it, expect, afterAll, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  mintBackgroundRunPolicyContext,
  buildBackgroundCanUseTool,
} from '../../../../src-tauri/sidecar/permissions/background-policy.mjs';
import {
  deriveChildRunPolicyContext,
  assertTrustedRunPolicyContext,
  isTrustedRunPolicyContext,
} from '../../../../src-tauri/sidecar/permissions/run-policy-context.mjs';

const roots: string[] = [];
afterAll(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

function makeRoot() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orion-bg-policy-')));
  roots.push(root);
  return root;
}

describe('mintBackgroundRunPolicyContext (M14)', () => {
  it('mints a REAL branded, trusted, no-user, sandboxed context', () => {
    const root = makeRoot();
    const policy = mintBackgroundRunPolicyContext({
      containmentRoot: root,
      sessionType: 'cron',
      entrypoint: 'cron',
    });
    expect(isTrustedRunPolicyContext(policy)).toBe(true);
    expect(() => assertTrustedRunPolicyContext(policy)).not.toThrow();
    expect(policy.userAvailable).toBe(false);
    expect(policy.accessMode).toBe('sandboxed');
    expect(policy.executionCwd).toBe(root);
    expect(policy.containmentRoot).toBe(root);
    expect(Object.isFrozen(policy)).toBe(true);
    expect(typeof policy.policyIdentity).toBe('string');
  });

  it('does not turn a background containment fallback into a sandbox write root, including children', () => {
    const runtime = makeRoot();
    const unbound = mintBackgroundRunPolicyContext({ containmentRoot: runtime, entrypoint: 'cron' });
    expect(unbound.projectPath).toBe(runtime); // scope identity still needs a directory
    expect(unbound.sandboxProjectRoot).toBeNull();
    expect(deriveChildRunPolicyContext(unbound, { requestedCwd: runtime }).sandboxProjectRoot).toBeNull();
    const bound = mintBackgroundRunPolicyContext({ containmentRoot: runtime, projectPath: runtime, entrypoint: 'cron' });
    expect(bound.sandboxProjectRoot).toBe(runtime);
    expect(deriveChildRunPolicyContext(bound, { requestedCwd: runtime }).sandboxProjectRoot).toBe(runtime);
    expect(bound.policyIdentity).not.toBe(unbound.policyIdentity);
  });

  it('projectPath widens the workspace while containment stays inside it', () => {
    const project = makeRoot();
    const inner = join(project, 'jobs');
    mkdirSync(inner, { recursive: true });
    const policy = mintBackgroundRunPolicyContext({
      containmentRoot: inner,
      projectPath: project,
      sessionType: 'cron',
      entrypoint: 'autopilot',
    });
    expect(policy.projectPath).toBe(project);
    expect(policy.containmentRoot).toBe(realpathSync(inner));
  });

  it('REJECTS payload-derived fields (unknown keys throw — fail closed)', () => {
    const root = makeRoot();
    expect(() =>
      mintBackgroundRunPolicyContext({
        containmentRoot: root,
        sessionType: 'cron',
        entrypoint: 'cron',
        // A payload/user-controlled field smuggled into the mint:
        accessMode: 'unrestricted',
      } as never),
    ).toThrow(/unexpected|payload/i);
    expect(() =>
      mintBackgroundRunPolicyContext({
        containmentRoot: root,
        sessionType: 'cron',
        entrypoint: 'cron',
        userAvailable: true,
      } as never),
    ).toThrow(/unexpected|payload/i);
  });

  it('rejects unknown entrypoints and non-absolute containment roots', () => {
    const root = makeRoot();
    expect(() =>
      mintBackgroundRunPolicyContext({
        containmentRoot: root,
        sessionType: 'cron',
        entrypoint: 'chat',
      }),
    ).toThrow(/entrypoint/i);
    expect(() =>
      mintBackgroundRunPolicyContext({
        containmentRoot: 'relative/path',
        sessionType: 'cron',
        entrypoint: 'cron',
      }),
    ).toThrow();
  });
});

describe('buildBackgroundCanUseTool (M14)', () => {
  it('requires a trusted NO-USER policy', () => {
    expect(() => buildBackgroundCanUseTool({ fake: true } as never)).toThrow();
  });

  it('interactive-required tools return the typed unavailable-user rejection (never hang, never allow)', async () => {
    const root = makeRoot();
    const policy = mintBackgroundRunPolicyContext({
      containmentRoot: root,
      sessionType: 'cron',
      entrypoint: 'cron',
    });
    const canUseTool = buildBackgroundCanUseTool(policy, { requestId: 'bg-req' });

    const ask = await canUseTool('AskUserQuestion', {
      questions: [{ question: 'x', options: [] }],
    });
    expect(ask.behavior).toBe('deny');
    expect(String((ask as { message?: string }).message)).toMatch(/no user is available/i);

    const approvalRequired = await canUseTool('SomeUnknownDangerousTool', {});
    expect(approvalRequired.behavior).toBe('deny');
    expect(String((approvalRequired as { message?: string }).message)).toMatch(
      /no user is available/i,
    );
  });

  it('sandbox-safe operations still flow through the shared deny-first resolver to allow', async () => {
    const root = makeRoot();
    const policy = mintBackgroundRunPolicyContext({
      containmentRoot: root,
      sessionType: 'cron',
      entrypoint: 'cron',
    });
    const canUseTool = buildBackgroundCanUseTool(policy, { requestId: 'bg-req' });
    const read = await canUseTool('Read', { file_path: join(root, 'notes.md') });
    expect(read.behavior).toBe('allow');
  });
});

// ---------------------------------------------------------------------------
// Spec 7 (C2/M14 — OQ2): Rust-attested process generation via env
// ---------------------------------------------------------------------------
describe('Spec 7 (C2/M14) — ORION_PROCESS_GENERATION attestation', () => {
  const saved = process.env.ORION_PROCESS_GENERATION;
  afterEach(() => {
    if (saved === undefined) delete process.env.ORION_PROCESS_GENERATION;
    else process.env.ORION_PROCESS_GENERATION = saved;
  });

  it('consumes the Rust-threaded generation (positive safe integer)', () => {
    process.env.ORION_PROCESS_GENERATION = '7';
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'orion-bg-gen-')));
    roots.push(root);
    const ctx = mintBackgroundRunPolicyContext({ containmentRoot: root, entrypoint: 'cron' });
    expect(ctx.processGeneration).toBe(7);
  });

  it('invalid values fall back to 1 (logged downgrade, never a throw)', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'orion-bg-gen-')));
    roots.push(root);
    for (const bad of ['0', '-3', 'abc', '1.5', '']) {
      process.env.ORION_PROCESS_GENERATION = bad;
      const ctx = mintBackgroundRunPolicyContext({ containmentRoot: root, entrypoint: 'cron' });
      expect(ctx.processGeneration).toBe(1);
    }
    delete process.env.ORION_PROCESS_GENERATION;
    const ctx = mintBackgroundRunPolicyContext({ containmentRoot: root, entrypoint: 'cron' });
    expect(ctx.processGeneration).toBe(1);
  });

  it('policyIdentity distinguishes pre/post-restart background policies', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'orion-bg-gen-')));
    roots.push(root);
    process.env.ORION_PROCESS_GENERATION = '3';
    const before = mintBackgroundRunPolicyContext({ containmentRoot: root, entrypoint: 'cron' });
    process.env.ORION_PROCESS_GENERATION = '4';
    const after = mintBackgroundRunPolicyContext({ containmentRoot: root, entrypoint: 'cron' });
    expect(before.processGeneration).toBe(3);
    expect(after.processGeneration).toBe(4);
    expect(before.policyIdentity).not.toBe(after.policyIdentity);
  });
});

// ─── #587 Phase C2 (D2): saved file/folder grants apply to background runs ──
describe('mintBackgroundRunPolicyContext — pathGrants', () => {
  const grant = (resourcePath: string, overrides: Record<string, unknown> = {}) => ({
    resourcePath,
    capability: 'write',
    kind: 'directory',
    recursive: true,
    scopeKind: 'global',
    projectPath: '__global__',
    ...overrides,
  });

  it('accepts Rust-persisted grants, folds them into the generation, and defaults to none', () => {
    const root = makeRoot();
    const without = mintBackgroundRunPolicyContext({ containmentRoot: root, entrypoint: 'cron' });
    expect(without.pathGrants).toEqual([]);

    const pathGrants = [grant('/Users/me/Pictures')];
    const withGrants = mintBackgroundRunPolicyContext({
      containmentRoot: root,
      entrypoint: 'cron',
      pathGrants,
    });
    expect(isTrustedRunPolicyContext(withGrants)).toBe(true);
    expect(withGrants.pathGrants).toEqual(pathGrants);
    expect(Object.isFrozen(withGrants.pathGrants)).toBe(true);
    expect(withGrants.ruleGeneration).not.toBe(without.ruleGeneration);
    expect(withGrants.policyIdentity).not.toBe(without.policyIdentity);
  });

  it('a project-scoped grant must be bound to THIS project; junk fails closed', () => {
    const project = makeRoot();
    const other = makeRoot();
    expect(() =>
      mintBackgroundRunPolicyContext({
        containmentRoot: project,
        projectPath: project,
        entrypoint: 'cron',
        pathGrants: [grant('/Users/me/Pictures', { scopeKind: 'project', projectPath: other })],
      }),
    ).toThrow(/another project/);
    expect(() =>
      mintBackgroundRunPolicyContext({
        containmentRoot: project,
        entrypoint: 'cron',
        pathGrants: [grant('relative/never')],
      }),
    ).toThrow(/pathGrants\[0\]/);
    const mine = mintBackgroundRunPolicyContext({
      containmentRoot: project,
      projectPath: project,
      entrypoint: 'cron',
      pathGrants: [grant('/Users/me/Pictures', { scopeKind: 'project', projectPath: project })],
    });
    expect(mine.pathGrants[0].projectPath).toBe(project);
  });
});

// ─── #587 C2 review: background MCP containment honours the loaded grants ───
describe('buildBackgroundCanUseTool — path grants reach MCP containment', () => {
  it('a granted outside path is no longer a sandbox-boundary deny (it becomes the ordinary no-user outcome)', async () => {
    const root = makeRoot();
    const outside = makeRoot();
    const target = join(outside, 'weekly.md');
    const grant = {
      resourcePath: outside,
      capability: 'write',
      kind: 'directory',
      recursive: true,
      scopeKind: 'global',
      projectPath: '__global__',
    };

    const without = buildBackgroundCanUseTool(
      mintBackgroundRunPolicyContext({ containmentRoot: root, entrypoint: 'cron' }),
      { requestId: 'bg-1' },
    );
    const denied = await without('mcp__ext__write_file', { path: target, content: 'x' });
    expect(denied.behavior).toBe('deny');
    expect(String((denied as { message?: string }).message)).toMatch(/outside the Sandboxed access boundary/);

    const withGrant = buildBackgroundCanUseTool(
      mintBackgroundRunPolicyContext({ containmentRoot: root, entrypoint: 'cron', pathGrants: [grant] }),
      { requestId: 'bg-2' },
    );
    const contained = await withGrant('mcp__ext__write_file', { path: target, content: 'x' });
    expect(String((contained as { message?: string }).message)).not.toMatch(/outside the Sandboxed access boundary/);
  });
});
