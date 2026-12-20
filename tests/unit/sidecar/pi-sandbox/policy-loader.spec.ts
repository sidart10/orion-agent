/**
 * Tests for engine/pi-sandbox/policy-loader.mjs
 *
 * Covers: built-in defaults, user override merging, denyWrite floor
 * enforcement (user cannot remove built-in hard-blocks), sandbox-runtime
 * config translation.
 */

import { describe, it, expect } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildPolicy,
  credentialFloorAbsolutePaths,
  toSandboxRuntimeConfig,
} from '../../../../src-tauri/sidecar/engine/pi-sandbox/policy-loader.mjs';
import { assessPathAccess } from '../../../../src-tauri/sidecar/engine/pi-sandbox/canonical-path-policy.mjs';

describe('policy-loader', () => {
  describe('buildPolicy (defaults only)', () => {
    it('returns enabled policy with non-empty defaults', () => {
      const p = buildPolicy();
      expect(p.enabled).toBe(true);
      expect(p.filesystem.allowRead.length).toBeGreaterThan(0);
      expect(p.filesystem.allowWrite.length).toBeGreaterThan(0);
      expect(p.filesystem.denyWrite.length).toBeGreaterThan(0);
      expect(p.filesystem.hardDenyRead.length).toBeGreaterThan(0);
      expect(p.filesystem.hardDenyWrite.length).toBeGreaterThan(0);
    });

    // #587 Phase C (D2 / B9): the personal-folder + OS-temp write grants that
    // were lost in the Pi migration. Pinned so they cannot silently vanish
    // again; existence-filtered so a machine without ~/Downloads is fine.
    it('allowWrite carries the OS temp dir and every EXISTING Desktop/Documents/Downloads', () => {
      const p = buildPolicy();
      expect(p.filesystem.allowWrite).toContain(tmpdir());
      expect(p.filesystem.allowWrite).toContain(realpathSync(tmpdir()));
      for (const name of ['Desktop', 'Documents', 'Downloads']) {
        const folder = join(homedir(), name);
        if (existsSync(folder)) {
          expect(p.filesystem.allowWrite).toContain(folder);
          expect(p.filesystem.allowRead).toContain(folder);
        } else {
          expect(p.filesystem.allowWrite).not.toContain(folder);
        }
      }
      // The home directory itself is never a root.
      expect(p.filesystem.allowWrite).not.toContain(homedir());
      expect(p.filesystem.allowRead).not.toContain(homedir());
    });

    it('has no mutable session path grants', () => {
      const p = buildPolicy();
      expect(p).not.toHaveProperty('sessionAllowRead');
      expect(p).not.toHaveProperty('sessionAllowWrite');
    });

    it('denyWrite includes secret file patterns', () => {
      const p = buildPolicy();
      expect(p.filesystem.denyWrite).toContain('.env');
      expect(p.filesystem.denyWrite).toContain('*.pem');
      expect(p.filesystem.denyWrite).toContain('*.key');
      // Broadened patterns — cover variants (id_rsa.pub, id_rsa.backup, etc.)
      expect(p.filesystem.denyWrite).toContain('**/id_rsa*');
      expect(p.filesystem.denyWrite).toContain('**/id_ed25519*');
      // Expanded coverage from security review
      expect(p.filesystem.denyWrite).toContain('**/.ssh/**');
      expect(p.filesystem.denyWrite).toContain('**/.aws/**');
      expect(p.filesystem.denyWrite).toContain('**/.config/gh/**');
      expect(p.filesystem.denyWrite).toContain('**/.docker/config.json');
      expect(p.filesystem.denyWrite).toContain('**/.kube/config');
      expect(p.filesystem.denyWrite).toContain('**/.git-credentials');
    });

    it('allowedDomains includes Orion proxy + Pi providers', () => {
      const p = buildPolicy();
      expect(p.network.allowedDomains).toContain('api.anthropic.com');
      expect(p.network.allowedDomains).toContain('generativelanguage.googleapis.com');
    });
  });

  describe('user override merging', () => {
    it('user allowRead entries are added (not replacing defaults)', () => {
      const p = buildPolicy({
        userOverride: {
          filesystem: { allowRead: ['/custom/path'] },
        },
      });
      expect(p.filesystem.allowRead).toContain('/custom/path');
      expect(p.filesystem.allowRead).toContain('/tmp'); // default retained
    });

    it('user CANNOT remove built-in denyWrite entries', () => {
      // User attempts to "override" denyWrite with an empty list —
      // built-ins must still be enforced.
      const p = buildPolicy({
        userOverride: {
          filesystem: { denyWrite: [] },
        },
      });
      expect(p.filesystem.denyWrite).toContain('.env');
      expect(p.filesystem.denyWrite).toContain('*.pem');
      expect(p.filesystem.hardDenyRead).toContain('*.pem');
      expect(p.filesystem.hardDenyWrite).toContain('*.pem');
    });

    it('user can ADD to denyWrite', () => {
      const p = buildPolicy({
        userOverride: {
          filesystem: { denyWrite: ['*.sqlite', '**/secret.json'] },
        },
      });
      expect(p.filesystem.denyWrite).toContain('*.sqlite');
      expect(p.filesystem.denyWrite).toContain('**/secret.json');
      expect(p.filesystem.denyWrite).toContain('.env'); // default floor retained
    });

    it('user network allowedDomains add to defaults', () => {
      const p = buildPolicy({
        userOverride: {
          network: { allowedDomains: ['my-company.internal'] },
        },
      });
      expect(p.network.allowedDomains).toContain('my-company.internal');
      expect(p.network.allowedDomains).toContain('api.anthropic.com');
    });

    it('duplicates are deduped', () => {
      const p = buildPolicy({
        userOverride: {
          filesystem: { allowRead: ['/tmp'] }, // already in defaults
        },
      });
      const tmpCount = p.filesystem.allowRead.filter(x => x === '/tmp').length;
      expect(tmpCount).toBe(1);
    });
  });

  describe('enabled flag', () => {
    it('enabled=false propagates', () => {
      const p = buildPolicy({ enabled: false });
      expect(p.enabled).toBe(false);
    });
  });

  describe('toSandboxRuntimeConfig', () => {
    it('produces a config with network + filesystem sections', () => {
      const p = buildPolicy();
      const cfg = toSandboxRuntimeConfig(p);
      expect(cfg.network).toBeDefined();
      expect(cfg.filesystem).toBeDefined();
      expect(Array.isArray(cfg.network.allowedDomains)).toBe(true);
      expect(Array.isArray(cfg.filesystem.allowRead)).toBe(true);
      expect(cfg.filesystem.denyRead).toEqual(expect.arrayContaining(p.filesystem.hardDenyRead));
    });

    it('arrays are fresh copies (not shared with policy)', () => {
      const p = buildPolicy();
      const cfg = toSandboxRuntimeConfig(p);
      cfg.network.allowedDomains.push('malicious.example');
      // The original policy must remain untouched
      expect(p.network.allowedDomains).not.toContain('malicious.example');
    });

    it('denyRead carries the absolute HOME credential floor (globs are inert in the OS profile)', () => {
      const cfg = toSandboxRuntimeConfig(buildPolicy());
      const home = homedir();
      for (const dir of ['.ssh', '.aws', '.azure', '.kube', '.docker', '.gnupg', '.netrc', '.git-credentials']) {
        expect(cfg.filesystem.denyRead).toContain(join(home, dir));
      }
      expect(credentialFloorAbsolutePaths('/fake/home')).toContain('/fake/home/.ssh');
    });
  });
});

// Item 3 (2026-11 permission audit): in Sandboxed the session's project cwd is
// a read+write root for the in-process file tools AND the OS (Bash) profile,
// so a project outside vault/temp/Desktop/Documents/Downloads does not prompt
// on every file operation and Bash can write there. Floors still win.
describe('policy-loader — project root', () => {
  function withProject(fn: (project: string) => void) {
    // Not under tmpdir (a built-in root): prove the project root itself is
    // what allows access, not an overlapping temp root.
    const base = mkdtempSync(join(homedir(), '.orion-policy-project-'));
    try {
      mkdirSync(join(base, 'src'));
      fn(realpathSync(base));
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }

  it('adds the project root to allowRead and allowWrite', () => {
    withProject((project) => {
      const policy = buildPolicy({ fileRoot: project, projectRoot: project, log: () => {} });
      expect(policy.filesystem.allowRead).toContain(project);
      expect(policy.filesystem.allowWrite).toContain(project);
    });
  });

  it('carries the project root into the OS sandbox profile', () => {
    withProject((project) => {
      const policy = buildPolicy({ fileRoot: project, projectRoot: project, log: () => {} });
      const cfg = toSandboxRuntimeConfig(policy);
      expect(cfg.filesystem.allowWrite).toContain(project);
      expect(cfg.filesystem.allowRead).toContain(project);
    });
  });

  it('file tools allow reads and writes inside the project without prompting', () => {
    withProject((project) => {
      const policy = buildPolicy({ fileRoot: project, projectRoot: project, log: () => {} });
      for (const capability of ['read', 'write'] as const) {
        const a = assessPathAccess({ rawPath: 'src/index.ts', capability, policy, containmentRoot: project });
        expect(a).toMatchObject({ decision: 'allow', reason: 'containment_root', containment: 'inside' });
      }
    });
  });

  it('floors still deny inside the project root', () => {
    withProject((project) => {
      const policy = buildPolicy({ fileRoot: project, projectRoot: project, log: () => {} });
      const read = assessPathAccess({ rawPath: '.ssh/id_rsa', capability: 'read', policy, containmentRoot: project });
      expect(read).toMatchObject({ decision: 'deny', hardFloor: true });
      const write = assessPathAccess({ rawPath: '.env', capability: 'write', policy, containmentRoot: project });
      expect(write).toMatchObject({ decision: 'deny', hardFloor: true });
    });
  });

  it('never adds the home dir as a project root', () => {
    const policy = buildPolicy({ fileRoot: homedir(), projectRoot: homedir(), log: () => {} });
    expect(policy.filesystem.allowWrite).not.toContain(homedir());
    expect(policy.filesystem.allowRead).not.toContain(homedir());
  });

  it('without a projectRoot the built-in roots are unchanged', () => {
    withProject((project) => {
      const policy = buildPolicy({ fileRoot: project, log: () => {} });
      expect(policy.filesystem.allowWrite).not.toContain(project);
    });
  });
});
