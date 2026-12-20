import { createHash } from 'node:crypto';
import {
  mkdtempSync,
  mkdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  BACKGROUND_RUN_POLICY_UNAVAILABLE_CODE,
  BackgroundRunPolicyUnavailableError,
  bindRunPolicyContextOptions,
  createRunPolicyContext,
  deriveChildRunPolicyContext,
  isTrustedRunPolicyContext,
} from '../../../../src-tauri/sidecar/permissions/run-policy-context.mjs';
import * as runPolicyContextModule from '../../../../src-tauri/sidecar/permissions/run-policy-context.mjs';

const roots: string[] = [];

function makeRoot() {
  const root = mkdtempSync(join(tmpdir(), 'orion-policy-context-'));
  roots.push(root);
  return realpathSync(root);
}

/** The digest Rust computes: sha256(JSON(rules) + "\n" + JSON(grants)) (#587 C2). */
function digest(activeRules: unknown[], pathGrants: unknown[] = []) {
  return createHash('sha256')
    .update(JSON.stringify(activeRules))
    .update('\n')
    .update(JSON.stringify(pathGrants))
    .digest('hex');
}

function grantFor(resourcePath: string, overrides: Record<string, unknown> = {}) {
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

function rawContext(workspaceRoot: string, overrides: Record<string, unknown> = {}) {
  const activeRules = [
    {
      toolKey: 'builtin::Read',
      decision: 'block',
      scopeKind: 'global',
      projectPath: '__global__',
    },
  ];
  const pathGrants = Array.isArray(overrides.pathGrants) ? overrides.pathGrants : [];
  return {
    schemaVersion: 2,
    processGeneration: 42,
    accessMode: 'sandboxed',
    workspaceRoot,
    containmentRoot: workspaceRoot,
    projectPath: workspaceRoot,
    ruleRevision: 1,
    ruleGeneration: digest(activeRules, pathGrants),
    securityRevision: 2,
    activeRules,
    pathGrants,
    userAvailable: true,
    ...overrides,
  };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('RunPolicyContext', () => {
  it('validates Rust authority and deeply freezes the exact rules snapshot', () => {
    const root = makeRoot();
    const raw = rawContext(root);
    const context = createRunPolicyContext(raw);

    expect(context.processGeneration).toBe(42);
    expect(context.workspaceRoot).toBe(root);
    expect(context.policyIdentity).toMatch(/^[a-f0-9]{64}$/);
    expect(Object.isFrozen(context)).toBe(true);
    expect(Object.isFrozen(context.activeRules)).toBe(true);
    expect(Object.isFrozen(context.activeRules[0])).toBe(true);
    expect(() => {
      (context.activeRules[0] as { decision: string }).decision = 'allow';
    }).toThrow();
    (raw.activeRules[0] as { decision: string }).decision = 'allow';
    expect(context.activeRules[0].decision).toBe('block');
  });

  it('recognizes only validated context identities as trusted', () => {
    const root = makeRoot();
    const context = createRunPolicyContext(rawContext(root));

    expect(isTrustedRunPolicyContext(context)).toBe(true);
    expect(isTrustedRunPolicyContext({ ...context })).toBe(false);
    expect(isTrustedRunPolicyContext(undefined)).toBe(false);
  });

  it('binds legacy query scalars to the immutable authority instead of trusting overrides', () => {
    const root = makeRoot();
    const context = createRunPolicyContext(rawContext(root));
    const options = {
      runPolicyContext: context,
      accessMode: 'unrestricted',
      projectPath: '/tmp/outside',
      cwd: '/tmp/outside',
      toolAccessRules: [{ toolKey: 'builtin::Bash', decision: 'allow' }],
      userAvailable: false,
      permissionMode: 'bypassPermissions',
    };

    expect(bindRunPolicyContextOptions(options)).toBe(context);
    expect(options).toMatchObject({
      runPolicyContext: context,
      accessMode: 'sandboxed',
      projectPath: root,
      cwd: root,
      toolAccessRules: context.activeRules,
      userAvailable: true,
    });
    expect('permissionMode' in options).toBe(false);
  });

  it('rejects an unbound query before any scalar fallback can be used', () => {
    expect(() => bindRunPolicyContextOptions({ accessMode: 'sandboxed' })).toThrow(
      /authority is missing/i,
    );
  });

  it('returns a typed non-recoverable blocker for background queries without Rust authority', () => {
    const options = {
      sessionType: 'cron',
      runSource: 'autopilot',
      accessMode: 'sandboxed',
    };

    expect(() => bindRunPolicyContextOptions(options)).toThrowError(
      expect.objectContaining({
        name: 'BackgroundRunPolicyUnavailableError',
        code: BACKGROUND_RUN_POLICY_UNAVAILABLE_CODE,
        source: 'autopilot',
        recoverable: false,
      }),
    );
    expect(() => bindRunPolicyContextOptions(options)).toThrow(
      BackgroundRunPolicyUnavailableError,
    );
    expect(options).toEqual({
      sessionType: 'cron',
      runSource: 'autopilot',
      accessMode: 'sandboxed',
    });
  });

  it('accepts background queries when exact Rust authority is attached', () => {
    const root = makeRoot();
    const context = createRunPolicyContext(rawContext(root, { userAvailable: false }));
    const options = {
      sessionType: 'cron',
      runSource: 'autopilot',
      runPolicyContext: context,
    };

    expect(bindRunPolicyContextOptions(options)).toBe(context);
    expect(options).toMatchObject({
      runPolicyContext: context,
      accessMode: 'sandboxed',
      projectPath: root,
      cwd: root,
      userAvailable: false,
    });
  });

  it.each([
    ['missing process generation', { processGeneration: undefined }],
    ['zero process generation', { processGeneration: 0 }],
    ['wrong rule revision', { ruleRevision: 2 }],
    ['wrong security revision', { securityRevision: 999 }],
    ['forged rule generation', { ruleGeneration: '00'.repeat(32) }],
  ])('fails closed for %s', (_label, overrides) => {
    const root = makeRoot();
    expect(() => createRunPolicyContext(rawContext(root, overrides))).toThrow();
  });

  it.each(['sandboxed', 'unrestricted'] as const)(
    '%s children may only narrow to a canonical descendant workspace',
    (accessMode) => {
      const root = makeRoot();
      const childRoot = join(root, 'child');
      const outside = makeRoot();
      mkdirSync(childRoot);
      const parent = createRunPolicyContext(rawContext(root, { accessMode }));
      const child = deriveChildRunPolicyContext(parent, { requestedCwd: childRoot });

      expect(child.workspaceRoot).toBe(parent.workspaceRoot);
      expect(child.containmentRoot).toBe(parent.containmentRoot);
      expect(child.projectPath).toBe(parent.projectPath);
      expect(child.executionCwd).toBe(realpathSync(childRoot));
      expect(child.accessMode).toBe(parent.accessMode);
      expect(child.activeRules).toBe(parent.activeRules);
      expect(child.processGeneration).toBe(parent.processGeneration);
      expect(() => deriveChildRunPolicyContext(parent, { requestedCwd: outside })).toThrow();
    },
  );

  it('rejects sibling-prefix and symlink workspace escapes', () => {
    const root = makeRoot();
    const sibling = `${root}-sibling`;
    const outside = makeRoot();
    mkdirSync(sibling);
    roots.push(sibling);
    symlinkSync(outside, join(root, 'escape'));
    const parent = createRunPolicyContext(rawContext(root));

    expect(() => deriveChildRunPolicyContext(parent, { requestedCwd: sibling })).toThrow();
    expect(() => deriveChildRunPolicyContext(parent, { requestedCwd: join(root, 'escape') })).toThrow();
    expect(() =>
      deriveChildRunPolicyContext(parent, { requestedCwd: join(root, 'missing') }),
    ).toThrow();
  });

  it('allows an in-workspace directory whose name begins with two dots', () => {
    const root = makeRoot();
    const unusualChild = join(root, '..safe');
    mkdirSync(unusualChild);
    const parent = createRunPolicyContext(rawContext(root));

    expect(deriveChildRunPolicyContext(parent, { requestedCwd: unusualChild }).executionCwd)
      .toBe(realpathSync(unusualChild));
  });

  it('prevents a grandchild from widening beyond its parent execution cwd', () => {
    const root = makeRoot();
    const childRoot = join(root, 'child');
    const grandchildRoot = join(childRoot, 'grandchild');
    const siblingRoot = join(root, 'sibling');
    mkdirSync(childRoot);
    mkdirSync(grandchildRoot);
    mkdirSync(siblingRoot);
    const parent = createRunPolicyContext(rawContext(root));
    const child = deriveChildRunPolicyContext(parent, { requestedCwd: childRoot });

    expect(deriveChildRunPolicyContext(child, { requestedCwd: grandchildRoot }).executionCwd)
      .toBe(realpathSync(grandchildRoot));
    expect(() => deriveChildRunPolicyContext(child, { requestedCwd: siblingRoot })).toThrow();
  });

  it.each(['containmentRoot', 'projectPath'])(
    'rejects a top-level %s outside the workspace',
    (field) => {
      const root = makeRoot();
      const outside = makeRoot();
      expect(() => createRunPolicyContext(rawContext(root, { [field]: outside }))).toThrow();
    },
  );

  it('rejects a containment root that is a sibling of the authoritative project', () => {
    const root = makeRoot();
    const projectPath = join(root, 'project');
    const containmentRoot = join(root, 'sibling');
    mkdirSync(projectPath);
    mkdirSync(containmentRoot);
    expect(() =>
      createRunPolicyContext(rawContext(root, { projectPath, containmentRoot })),
    ).toThrow();
  });

  it('rejects a project-scoped rule bound to any other project', () => {
    const root = makeRoot();
    const otherProject = makeRoot();
    const activeRules = [{
      toolKey: 'builtin::Read',
      decision: 'allow',
      scopeKind: 'project',
      projectPath: otherProject,
    }];
    expect(() =>
      createRunPolicyContext(rawContext(root, {
        activeRules,
        ruleGeneration: digest(activeRules),
      })),
    ).toThrow();
  });

  // ─── #587 Phase C2 (D2): operation-bound path grants ride in the authority ───
  describe('pathGrants (schema v2)', () => {
    it('is schema v2 and rejects the v1 shape', () => {
      const root = makeRoot();
      expect(runPolicyContextModule.RUN_POLICY_CONTEXT_SCHEMA_VERSION).toBe(2);
      const v1 = rawContext(root, { schemaVersion: 1 });
      expect(() => createRunPolicyContext(v1)).toThrow(/schemaVersion/);
      const { pathGrants: _dropped, ...withoutGrants } = rawContext(root);
      expect(() => createRunPolicyContext(withoutGrants)).toThrow(/pathGrants/);
    });

    it('accepts and deeply freezes Rust-shipped grants; the digest covers them', () => {
      const root = makeRoot();
      const pathGrants = [grantFor('/Users/me/Pictures'), grantFor('/Users/me/notes.md', { capability: 'read', kind: 'file', recursive: false })];
      const context = createRunPolicyContext(rawContext(root, { pathGrants }));
      expect(context.pathGrants).toEqual(pathGrants);
      expect(Object.isFrozen(context.pathGrants)).toBe(true);
      expect(Object.isFrozen(context.pathGrants[0])).toBe(true);
      expect(context.ruleGeneration).toBe(digest(context.activeRules as unknown[], pathGrants));
      // Same rules, no grants → a different generation (cache eviction on grant).
      expect(context.ruleGeneration).not.toBe(digest(context.activeRules as unknown[]));
    });

    it('fails closed when the shipped generation omits the grants', () => {
      const root = makeRoot();
      const pathGrants = [grantFor('/Users/me/Pictures')];
      const raw = rawContext(root, { pathGrants });
      raw.ruleGeneration = digest(raw.activeRules);
      expect(() => createRunPolicyContext(raw)).toThrow(/ruleGeneration/);
    });

    it.each([
      ['relative path', { resourcePath: 'Pictures' }],
      ['unknown capability', { capability: 'execute' }],
      ['unknown kind', { kind: 'symlink' }],
      ['non-boolean recursive', { recursive: 1 }],
      ['global scope with a project path', { projectPath: '/vault/p' }],
      ['unexpected field', { decision: 'allow' }],
    ])('rejects a grant with %s', (_label, bad) => {
      const root = makeRoot();
      const pathGrants = [grantFor('/Users/me/Pictures', bad)];
      expect(() => createRunPolicyContext(rawContext(root, { pathGrants }))).toThrow(/pathGrants\[0\]/);
    });

    it('rejects a project-scoped grant bound to any other project', () => {
      const root = makeRoot();
      const other = makeRoot();
      const pathGrants = [grantFor('/Users/me/Pictures', { scopeKind: 'project', projectPath: other })];
      expect(() => createRunPolicyContext(rawContext(root, { pathGrants }))).toThrow(/another project/);
      const mine = [grantFor('/Users/me/Pictures', { scopeKind: 'project', projectPath: root })];
      expect(createRunPolicyContext(rawContext(root, { pathGrants: mine })).pathGrants).toEqual(mine);
    });

    it('binds grants onto the query options from the authority, never the payload', () => {
      const root = makeRoot();
      const pathGrants = [grantFor('/Users/me/Pictures')];
      const context = createRunPolicyContext(rawContext(root, { pathGrants }));
      const options: Record<string, unknown> = {
        runPolicyContext: context,
        pathGrants: [grantFor('/etc')],
      };
      bindRunPolicyContextOptions(options);
      expect(options.pathGrants).toBe(context.pathGrants);
    });

    it('children retain the parent grants by reference and can never add one', () => {
      const root = makeRoot();
      const child = join(root, 'child');
      mkdirSync(child);
      const pathGrants = [grantFor('/Users/me/Pictures')];
      const parent = createRunPolicyContext(rawContext(root, { pathGrants }));
      const derived = deriveChildRunPolicyContext(parent, { requestedCwd: child });
      expect(derived.pathGrants).toBe(parent.pathGrants);
      expect(() =>
        deriveChildRunPolicyContext(parent, { requestedCwd: child, pathGrants: [grantFor('/etc')] }),
      ).toThrow();
      expect(() =>
        deriveChildRunPolicyContext(parent, { requestedCwd: child, pathGrants: [] }),
      ).toThrow();
    });
  });

  it('rejects all scalar or rule override attempts at child derivation', () => {
    const root = makeRoot();
    const parent = createRunPolicyContext(rawContext(root));
    for (const key of [
      'schemaVersion',
      'processGeneration',
      'accessMode',
      'workspaceRoot',
      'containmentRoot',
      'projectPath',
      'ruleRevision',
      'ruleGeneration',
      'securityRevision',
      'activeRules',
      'pathGrants',
      'userAvailable',
      'policyIdentity',
    ]) {
      expect(() =>
        deriveChildRunPolicyContext(parent, {
          requestedCwd: root,
          [key]: key === 'activeRules' || key === 'pathGrants' ? [] : 'unrestricted',
        }),
      ).toThrow();
    }
  });

  it('advertises the descendant-environment floor now that spawn sites consume it', () => {
    // The former orphan-guard asserted buildSafeChildEnv was ABSENT because
    // #486 landed the foundation without a consumer. pi-hook-adapter and the
    // sandboxed bash wrapper now consume it (see pi-hook-environment-floor and
    // environment-floor-runtime specs), so the surface contract flips: the
    // helper and its grant issuer exist; the private grant registry does not.
    expect(runPolicyContextModule).toHaveProperty('buildSafeChildEnv');
    expect(runPolicyContextModule).toHaveProperty('issueTrustedCredentialGrant');
    expect(runPolicyContextModule).toHaveProperty('isTrustedCredentialGrant');
    expect(runPolicyContextModule).not.toHaveProperty('TRUSTED_GRANTS');
  });
});
