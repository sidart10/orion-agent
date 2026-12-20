/**
 * CanonicalPathPolicy (#587 Phase C, D7) — adversarial containment cases on
 * a REAL filesystem (mkdtemp), mirroring path-policy.spec.ts.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os, { tmpdir } from 'node:os';
import path from 'node:path';

vi.mock('../../../../src-tauri/sidecar/protocol/emit.mjs', () => ({ log: vi.fn() }));

import {
  assessPathAccess,
  capabilityFor,
  containmentForObligations,
  enumerateResourceObligations,
  findContainingRoot,
  findMatchingPathGrant,
  isForbiddenGrantRoot,
  isWithinRoot,
  OFFERED_PATH_SCOPES,
  offeredGrantTargets,
  resolveCanonicalPath,
  toWireObligations,
} from '../../../../src-tauri/sidecar/engine/pi-sandbox/canonical-path-policy.mjs';

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

function scratch(prefix = 'orion-cpp-') {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  roots.push(dir);
  return dir;
}

/** A policy whose only allow roots are the ones the test names. */
function policy(fileRoot: string, extra: { allowRead?: string[]; allowWrite?: string[]; denyWrite?: string[] } = {}) {
  return {
    fileRoot,
    filesystem: {
      allowRead: [fileRoot, ...(extra.allowRead || [])],
      allowWrite: [fileRoot, ...(extra.allowWrite || [])],
      denyRead: [],
      hardDenyRead: ['**/.ssh/**', '**/id_rsa*'],
      denyWrite: ['.env', '*.pem', ...(extra.denyWrite || [])],
      hardDenyWrite: ['.env', '*.pem'],
    },
  };
}

describe('resolveCanonicalPath', () => {
  it('resolves relative paths against the containment root, never process.cwd()', () => {
    const root = scratch();
    const { resolved, presented } = resolveCanonicalPath('notes/todo.md', { containmentRoot: root });
    expect(presented).toBe('notes/todo.md');
    expect(resolved).toBe(path.join(root, 'notes', 'todo.md'));
    expect(resolved.startsWith(process.cwd())).toBe(false);
  });

  it('resolves a nonexistent write leaf through its longest existing ancestor and keeps the leaf', () => {
    const root = scratch();
    const real = path.join(root, 'real');
    mkdirSync(real);
    symlinkSync(real, path.join(root, 'link'));
    const { resolved } = resolveCanonicalPath(path.join(root, 'link', 'new', 'file.txt'), { containmentRoot: root });
    expect(resolved).toBe(path.join(real, 'new', 'file.txt'));
  });

  it('rejects empty input', () => {
    expect(() => resolveCanonicalPath('', { containmentRoot: '/x' })).toThrow(/invalid path/);
  });
});

describe('isWithinRoot / findContainingRoot', () => {
  it('is sibling-prefix safe', () => {
    const base = scratch();
    const repo = path.join(base, 'repo');
    const sibling = path.join(base, 'repo-backup');
    mkdirSync(repo);
    mkdirSync(sibling);
    expect(isWithinRoot(path.join(repo, 'a.txt'), repo)).toBe(true);
    expect(isWithinRoot(repo, repo)).toBe(true);
    expect(isWithinRoot(path.join(sibling, 'a.txt'), repo)).toBe(false);
    expect(findContainingRoot(path.join(sibling, 'a.txt'), [repo, '*.pem'])).toBeNull();
    expect(findContainingRoot(path.join(repo, 'x', 'y'), ['*.pem', repo])).toBe(repo);
  });
});

describe('assessPathAccess — order: floor → deny → containment → allow roots → prompt', () => {
  it('allows an in-root write (containment_root)', () => {
    const root = scratch();
    const a = assessPathAccess({ rawPath: 'out.txt', capability: 'write', policy: policy(root) });
    expect(a).toMatchObject({ decision: 'allow', reason: 'containment_root', containment: 'inside', hardFloor: false });
    expect(a.resolved).toBe(path.join(root, 'out.txt'));
  });

  it('hard floor beats every root and is never promptable (read + write)', () => {
    const root = scratch();
    mkdirSync(path.join(root, '.ssh'));
    writeFileSync(path.join(root, '.ssh', 'id_rsa'), 'SYNTHETIC');
    const read = assessPathAccess({ rawPath: '.ssh/id_rsa', capability: 'read', policy: policy(root) });
    expect(read).toMatchObject({ decision: 'deny', hardFloor: true });
    const write = assessPathAccess({ rawPath: path.join(root, '.env'), capability: 'write', policy: policy(root) });
    expect(write).toMatchObject({ decision: 'deny', hardFloor: true });
    // user-added denyWrite is a hard block too
    const denied = assessPathAccess({
      rawPath: path.join(root, 'secrets', 'x.txt'),
      capability: 'write',
      policy: policy(root, { denyWrite: [path.join(root, 'secrets')] }),
    });
    expect(denied).toMatchObject({ decision: 'deny', hardFloor: true });
  });

  it('a symlink inside the root pointing outside is OUTSIDE → prompt, not allow', () => {
    const base = scratch();
    const root = path.join(base, 'root');
    const outside = path.join(base, 'outside');
    mkdirSync(root);
    mkdirSync(outside);
    writeFileSync(path.join(outside, 'target.txt'), 'x');
    symlinkSync(path.join(outside, 'target.txt'), path.join(root, 'innocent.txt'));
    const a = assessPathAccess({ rawPath: path.join(root, 'innocent.txt'), capability: 'write', policy: policy(root) });
    expect(a.decision).toBe('prompt');
    expect(a.containment).toBe('outside');
    expect(a.resolved).toBe(path.join(outside, 'target.txt'));
  });

  it('a symlink whose target matches the floor is denied even from inside the root', () => {
    const base = scratch();
    const root = path.join(base, 'root');
    mkdirSync(root);
    mkdirSync(path.join(base, '.ssh'));
    writeFileSync(path.join(base, '.ssh', 'id_rsa'), 'SYNTHETIC');
    symlinkSync(path.join(base, '.ssh', 'id_rsa'), path.join(root, 'ordinary.txt'));
    expect(assessPathAccess({ rawPath: path.join(root, 'ordinary.txt'), capability: 'read', policy: policy(root) }))
      .toMatchObject({ decision: 'deny', hardFloor: true });
  });

  it('a path under a built-in root (e.g. Documents) is allowed without a prompt (builtin_root)', () => {
    const base = scratch();
    const root = path.join(base, 'project');
    const documents = path.join(base, 'Documents');
    mkdirSync(root);
    mkdirSync(documents);
    const a = assessPathAccess({
      rawPath: path.join(documents, 'report.md'),
      capability: 'write',
      policy: policy(root, { allowWrite: [documents] }),
    });
    expect(a).toMatchObject({ decision: 'allow', reason: 'builtin_root', containment: 'outside', allowedRoot: documents });
  });

  it('a sibling of a built-in root is NOT covered by it', () => {
    const base = scratch();
    const root = path.join(base, 'project');
    const documents = path.join(base, 'Documents');
    mkdirSync(root);
    mkdirSync(documents);
    mkdirSync(path.join(base, 'Documents-old'));
    const a = assessPathAccess({
      rawPath: path.join(base, 'Documents-old', 'x.md'),
      capability: 'write',
      policy: policy(root, { allowWrite: [documents] }),
    });
    expect(a).toMatchObject({ decision: 'prompt', containment: 'outside', allowedRoot: null });
  });

  it('a nonexistent write leaf beneath a symlinked ancestor is judged by the REAL location', () => {
    const base = scratch();
    const root = path.join(base, 'root');
    const elsewhere = path.join(base, 'elsewhere');
    mkdirSync(root);
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, path.join(root, 'linkdir'));
    const a = assessPathAccess({ rawPath: path.join(root, 'linkdir', 'new.txt'), capability: 'write', policy: policy(root) });
    expect(a.resolved).toBe(path.join(elsewhere, 'new.txt'));
    expect(a.decision).toBe('prompt');
    expect(a.containment).toBe('outside');
  });

  it('outside every root → prompt with an explicit reason', () => {
    const base = scratch();
    const root = path.join(base, 'root');
    mkdirSync(root);
    const a = assessPathAccess({ rawPath: path.join(base, 'random.txt'), capability: 'write', policy: policy(root) });
    expect(a).toMatchObject({ decision: 'prompt', reason: 'path outside the Sandboxed access roots', containment: 'outside' });
  });

  it('inside an UNLISTED containment root still prompts (buildPolicy lists the project cwd; this pins the resolver)', () => {
    const base = scratch();
    const root = path.join(base, 'root');
    mkdirSync(root);
    const p = policy(root);
    p.filesystem.allowRead = ['/nowhere'];
    const a = assessPathAccess({ rawPath: 'file.txt', capability: 'read', policy: p });
    expect(a).toMatchObject({ decision: 'prompt', reason: 'path not in allowRead', containment: 'inside' });
  });

  it('rejects an unknown capability', () => {
    expect(() => assessPathAccess({ rawPath: '/x', capability: 'execute' as never, policy: policy('/x') })).toThrow(/unknown capability/);
  });
});

describe('enumerateResourceObligations — every path argument, with capability', () => {
  it('copy = source read + destination write', () => {
    const root = scratch();
    const obligations = enumerateResourceObligations(
      'copy_file',
      { sourcePath: 'a.txt', targetPath: '/elsewhere/b.txt' },
      { containmentRoot: root },
    );
    expect(obligations).toEqual([
      { capability: 'read', role: 'source', presentedPath: 'a.txt', resolvedPath: path.join(root, 'a.txt'), kind: 'file' },
      { capability: 'write', role: 'destination', presentedPath: '/elsewhere/b.txt', resolvedPath: '/elsewhere/b.txt', kind: 'file' },
    ]);
  });

  it('move/rename = source delete + source read + destination write', () => {
    const root = scratch();
    const obligations = enumerateResourceObligations('move_file', { from: 'a.txt', to: 'b.txt' }, { containmentRoot: root });
    expect(obligations.map((o) => `${o.role}:${o.capability}`)).toEqual([
      'source:delete',
      'source:read',
      'destination:write',
    ]);
  });

  it('a plain path argument is read for read-like tools, write for write-like, delete for delete-like', () => {
    const root = scratch();
    expect(enumerateResourceObligations('read_file', { path: 'x' }, { containmentRoot: root })[0].capability).toBe('read');
    expect(enumerateResourceObligations('write_file', { path: 'x' }, { containmentRoot: root })[0].capability).toBe('write');
    expect(enumerateResourceObligations('delete_file', { path: 'x' }, { containmentRoot: root })[0].capability).toBe('delete');
  });

  it.each(['deletefile', 'removeall', 'filedelete', 'unlinkfile', 'rmdirall', 'trashfile'])(
    'keeps compound destructive tool %s outside a write-only grant', (name) => {
      const root = scratch();
      const obligations = enumerateResourceObligations(name, { path: path.join(root, 'x') }, { containmentRoot: null });
      expect(obligations[0].capability).toBe('delete');
      expect(containmentForObligations(obligations, null, { pathGrants: [{
        resourcePath: root, capability: 'write', kind: 'directory', recursive: true,
      }] })).toBe('outside');
    },
  );

  it.each(['movefile', 'filerename'])(
    'requires delete access to the source of compound move tool %s', (name) => {
      const root = scratch();
      const obligations = enumerateResourceObligations(name, { source: path.join(root, 'x'), destination: path.join(root, 'y') }, { containmentRoot: root });
      expect(obligations.some((o) => o.capability === 'delete')).toBe(true);
    },
  );

  it('array arguments produce one obligation per path; unknown keys produce none', () => {
    const root = scratch();
    expect(enumerateResourceObligations('read_many_files', { filePaths: ['a', 'b'] }, { containmentRoot: root })).toHaveLength(2);
    expect(enumerateResourceObligations('send_message', { channel: 'general' }, { containmentRoot: root })).toEqual([]);
  });
});

describe('containmentForObligations + wire shape', () => {
  it('not_applicable with no obligations, inside only when EVERY obligation is inside', () => {
    const root = scratch();
    expect(containmentForObligations([], root)).toBe('not_applicable');
    const inside = enumerateResourceObligations('copy_file', { sourcePath: 'a', targetPath: 'b' }, { containmentRoot: root });
    expect(containmentForObligations(inside, root)).toBe('inside');
    const mixed = enumerateResourceObligations('copy_file', { sourcePath: 'a', targetPath: '/elsewhere/b' }, { containmentRoot: root });
    expect(containmentForObligations(mixed, root)).toBe('outside');
    expect(containmentForObligations(inside, null)).toBe('outside');
  });

  it('wire obligations default to once-only (tool prompts) and carry kind + no targets; null for none', () => {
    expect(OFFERED_PATH_SCOPES).toEqual(['once', 'project', 'global']);
    expect(toWireObligations([])).toBeNull();
    expect(
      toWireObligations([{ capability: 'write', role: 'path', presentedPath: 'x', resolvedPath: '/r/x' }]),
    ).toEqual([{ capability: 'write', presentedPath: 'x', resolvedPath: '/r/x', kind: 'file', scopes: ['once'], targets: [] }]);
  });

  it('native prompts offer the durable scopes and the concrete grant targets per resource', () => {
    const outside = scratch();
    const file = path.join(outside, 'out.png');
    const [asFile] = toWireObligations(
      [{ capability: 'write', presentedPath: file, resolvedPath: file }],
      { scopes: OFFERED_PATH_SCOPES },
    )!;
    expect(asFile).toEqual({
      capability: 'write', presentedPath: file, resolvedPath: file, kind: 'file',
      scopes: ['once', 'project', 'global'], targets: ['file', 'directory'],
    });
    // A folder is only ever granted as itself.
    const [asDir] = toWireObligations(
      [{ capability: 'read', presentedPath: outside, resolvedPath: outside }],
      { scopes: OFFERED_PATH_SCOPES },
    )!;
    expect(asDir).toMatchObject({ kind: 'directory', targets: ['directory'], scopes: ['once', 'project', 'global'] });
  });

  it('never offers the home directory (or a filesystem root) as a grant root', () => {
    const home = realpathSync(os.homedir());
    const underHome = path.join(home, 'todo.md');
    expect(isForbiddenGrantRoot(home)).toBe(true);
    for (let ancestor = path.dirname(home); ancestor !== path.dirname(ancestor); ancestor = path.dirname(ancestor)) {
      expect(isForbiddenGrantRoot(ancestor)).toBe(true);
      expect(offeredGrantTargets({ resolvedPath: ancestor, kind: 'directory' })).toEqual([]);
      expect(offeredGrantTargets({ resolvedPath: path.join(ancestor, 'file.txt'), kind: 'file' })).toEqual(['file']);
    }
    expect(isForbiddenGrantRoot(home + '-other')).toBe(false);
    expect(isForbiddenGrantRoot(path.parse(home).root)).toBe(true);
    expect(isForbiddenGrantRoot(path.join(home, 'Pictures'))).toBe(false);
    expect(offeredGrantTargets({ resolvedPath: underHome, kind: 'file' })).toEqual(['file']);
    expect(offeredGrantTargets({ resolvedPath: home, kind: 'directory' })).toEqual([]);
    // …and a resource with no grantable target falls back to once-only.
    const [entry] = toWireObligations(
      [{ capability: 'read', presentedPath: home, resolvedPath: home, kind: 'directory' }],
      { scopes: OFFERED_PATH_SCOPES },
    )!;
    expect(entry).toMatchObject({ scopes: ['once'], targets: [] });
  });
});

describe('capabilityFor — explicit vocabulary, unknown verbs are mutations', () => {
  it.each([
    ['read_file', 'read'], ['list_directory', 'read'], ['get_file_info', 'read'], ['search_files', 'read'],
    ['write_file', 'write'], ['create_directory', 'write'], ['edit_file', 'write'], ['patch', 'write'],
    ['delete_file', 'delete'], ['rm_file', 'delete'], ['truncate', 'delete'], ['wipe_folder', 'delete'],
    // outside every regex → assume a mutation; a READ grant can never contain it
    ['frobnicate', 'write'], ['chmod', 'write'], ['sync', 'write'],
  ])('%s → %s', (name, expected) => {
    expect(capabilityFor(name, 'path')).toBe(expected);
  });
});

// ─── #587 Phase C2 (D2): durable, operation-bound path grants ────────────────
describe('path grants', () => {
  const grant = (resourcePath: string, overrides: Record<string, unknown> = {}) => ({
    resourcePath,
    capability: 'write',
    kind: 'directory',
    recursive: true,
    scopeKind: 'global',
    projectPath: '__global__',
    ...overrides,
  });

  it('findMatchingPathGrant: exact capability, file = identical path, directory = children (recursive or direct)', () => {
    const outside = scratch();
    const nested = path.join(outside, 'a', 'b');
    mkdirSync(nested, { recursive: true });
    const file = path.join(outside, 'x.md');
    writeFileSync(file, '');

    expect(findMatchingPathGrant(file, 'write', [])).toBeNull();
    expect(findMatchingPathGrant(file, 'write', [grant(outside)])).toEqual(grant(outside));
    // capabilities never imply one another
    expect(findMatchingPathGrant(file, 'read', [grant(outside)])).toBeNull();
    expect(findMatchingPathGrant(file, 'delete', [grant(outside)])).toBeNull();
    // file grant = the identical canonical path only
    const fileGrant = grant(file, { kind: 'file', recursive: false });
    expect(findMatchingPathGrant(file, 'write', [fileGrant])).toEqual(fileGrant);
    expect(findMatchingPathGrant(path.join(outside, 'y.md'), 'write', [fileGrant])).toBeNull();
    // non-recursive directory grant = the dir itself + direct children
    const shallow = grant(outside, { recursive: false });
    expect(findMatchingPathGrant(outside, 'write', [shallow])).toEqual(shallow);
    expect(findMatchingPathGrant(file, 'write', [shallow])).toEqual(shallow);
    expect(findMatchingPathGrant(path.join(nested, 'deep.md'), 'write', [shallow])).toBeNull();
    expect(findMatchingPathGrant(path.join(nested, 'deep.md'), 'write', [grant(outside)])).toEqual(grant(outside));
    // sibling-prefix safe
    expect(findMatchingPathGrant(`${outside}-sibling/x.md`, 'write', [grant(outside)])).toBeNull();
    // junk grants are ignored, never matched
    expect(findMatchingPathGrant(file, 'write', [null, {}, { capability: 'write' }] as never)).toBeNull();
  });

  it('assessPathAccess: a grant covers a path INSIDE the containment root that no allow list names (a project outside the vault)', () => {
    const root = scratch();
    const p = policy(root);
    p.filesystem.allowWrite = ['/nowhere'];
    const target = path.join(root, 'src', 'x.ts');
    expect(assessPathAccess({ rawPath: target, capability: 'write', policy: p })).toMatchObject({
      decision: 'prompt', reason: 'path not in allowWrite', containment: 'inside',
    });
    const granted = assessPathAccess({ rawPath: target, capability: 'write', policy: p, pathGrants: [grant(root)] });
    expect(granted).toMatchObject({ decision: 'allow', reason: 'path_grant', containment: 'inside', allowedRoot: root });
  });

  it('findMatchingPathGrant is lexical on canonical paths: a grant root replaced by a symlink stops matching (no-follow)', () => {
    const base = scratch();
    const elsewhere = scratch();
    const granted = path.join(base, 'granted');
    symlinkSync(elsewhere, granted); // the "granted" folder is now a link elsewhere
    // A write resolved through the link lands under `elsewhere`, which the
    // grant on `granted` does not cover lexically.
    const resolved = path.join(elsewhere, 'victim.md');
    expect(findMatchingPathGrant(resolved, 'write', [grant(granted)])).toBeNull();
    const root = scratch();
    expect(
      assessPathAccess({ rawPath: path.join(granted, 'victim.md'), capability: 'write', policy: policy(root), pathGrants: [grant(granted)] }).decision,
    ).toBe('prompt');
  });

  it('assessPathAccess: a matching grant allows an outside path AFTER the built-in roots and BEFORE prompting', () => {
    const root = scratch();
    const outside = scratch();
    const target = path.join(outside, 'out.png');
    const pathGrants = [grant(outside)];

    const without = assessPathAccess({ rawPath: target, capability: 'write', policy: policy(root), containmentRoot: root });
    expect(without.decision).toBe('prompt');

    const withGrant = assessPathAccess({ rawPath: target, capability: 'write', policy: policy(root), containmentRoot: root, pathGrants });
    expect(withGrant).toMatchObject({ decision: 'allow', reason: 'path_grant', containment: 'outside', allowedRoot: outside, resolved: target });

    // exact capability only
    expect(
      assessPathAccess({ rawPath: target, capability: 'read', policy: policy(root), containmentRoot: root, pathGrants }).decision,
    ).toBe('prompt');
  });

  it('assessPathAccess: a grant never overrides a hard floor or a deny-write pattern', () => {
    const root = scratch();
    const outside = scratch();
    const secret = path.join(outside, '.ssh', 'id_rsa');
    mkdirSync(path.dirname(secret), { recursive: true });
    writeFileSync(secret, '');
    const pathGrants = [grant(outside), grant(outside, { capability: 'read' })];

    expect(
      assessPathAccess({ rawPath: secret, capability: 'read', policy: policy(root), containmentRoot: root, pathGrants }),
    ).toMatchObject({ decision: 'deny', hardFloor: true });
    expect(
      assessPathAccess({ rawPath: path.join(outside, 'cert.pem'), capability: 'write', policy: policy(root), containmentRoot: root, pathGrants }),
    ).toMatchObject({ decision: 'deny' });
  });

  it('assessPathAccess: a planted symlink inside a granted folder cannot escape it', () => {
    const root = scratch();
    const granted = scratch();
    const elsewhere = scratch();
    symlinkSync(elsewhere, path.join(granted, 'escape'));
    const pathGrants = [grant(granted)];

    const assessment = assessPathAccess({
      rawPath: path.join(granted, 'escape', 'victim.txt'),
      capability: 'write',
      policy: policy(root),
      containmentRoot: root,
      pathGrants,
    });
    expect(assessment.decision).toBe('prompt');
    expect(assessment.resolved).toBe(path.join(elsewhere, 'victim.txt'));
  });

  it('containmentForObligations: a covering grant counts as contained, per obligation and capability', () => {
    const root = scratch();
    const outside = scratch();
    const copyOut = enumerateResourceObligations('copy_file', { sourcePath: 'a', targetPath: path.join(outside, 'b') }, { containmentRoot: root });
    expect(containmentForObligations(copyOut, root)).toBe('outside');
    expect(containmentForObligations(copyOut, root, { pathGrants: [grant(outside)] })).toBe('inside');
    // the destination needs WRITE; a read grant on the folder is not enough
    expect(containmentForObligations(copyOut, root, { pathGrants: [grant(outside, { capability: 'read' })] })).toBe('outside');
    // no containment root at all: only grants can contain
    expect(containmentForObligations(copyOut, null, { pathGrants: [grant(outside)] })).toBe('outside');
    const readOut = enumerateResourceObligations('read_file', { path: path.join(outside, 'r.md') }, { containmentRoot: root });
    expect(containmentForObligations(readOut, null, { pathGrants: [grant(outside, { capability: 'read' })] })).toBe('inside');
  });
});
