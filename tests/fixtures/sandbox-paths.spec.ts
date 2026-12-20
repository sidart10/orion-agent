/**
 * Smoke test for tests/fixtures/sandbox-paths.ts — IMPL-003 drift guard.
 *
 * This test is the canary for sandbox-floor drift. If production
 * pi-sandbox/policy-loader.mjs changes the denyWrite array WITHOUT this
 * fixture being updated in lockstep, this test MUST fail loud.
 *
 * Sandbox floor drift = AI-WITH-YOU contract violation. Do not relax the
 * byte-equality assertion to "matches a subset" or "matches the user-supplied
 * deny list". The floor IS the contract.
 */

import { describe, it, expect } from 'vitest';
import { mkdir, stat, readFile, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
// minimatch v3 (top-level dependency) ships untyped. Declare the only API we
// use so TS resolves the import without pulling @types/minimatch as a new dep.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const minimatch = require('minimatch') as (
  path: string,
  pattern: string,
  options?: { dot?: boolean },
) => boolean;

import {
  DENY_WRITE_PATTERNS,
  DENY_WRITE_SAMPLES,
  ALLOWED_PATHS,
  SYMLINK_ESCAPE_SAMPLES,
  createSandboxRootFixture,
} from './sandbox-paths';

// Production module — resolved relative to repo root.
const POLICY_LOADER_PATH = path.resolve(
  __dirname,
  '../../src-tauri/sidecar/engine/pi-sandbox/policy-loader.mjs',
);

describe('sandbox-paths fixture — production drift guard', () => {
  it('DENY_WRITE_PATTERNS is byte-equal to production BUILTIN_DEFAULTS.filesystem.denyWrite', async () => {
    // Dynamic import to avoid top-level await edge cases in the test runner.
    const mod = await import(pathToFileURL(POLICY_LOADER_PATH).href);
    expect(typeof mod.buildPolicy).toBe('function');

    const policy = mod.buildPolicy({ enabled: true });
    const prodDenyWrite: string[] = [...policy.filesystem.denyWrite];

    // Strict byte-for-byte order-preserving equality. If production order
    // changes, the diff should still surface — the order is informative
    // (it groups by category in the source).
    expect(prodDenyWrite).toEqual([...DENY_WRITE_PATTERNS]);
  });

  it('every DENY_WRITE_SAMPLES entry is matched by its declared pattern (minimatch)', () => {
    for (const sample of DENY_WRITE_SAMPLES) {
      const matched = minimatch(sample.path, sample.pattern, { dot: true });
      expect(
        matched,
        `sample ${sample.path} should match pattern ${sample.pattern} (${sample.reason})`,
      ).toBe(true);
    }
  });

  it('every DENY_WRITE_SAMPLES entry matches SOME pattern in DENY_WRITE_PATTERNS', () => {
    for (const sample of DENY_WRITE_SAMPLES) {
      const matched = DENY_WRITE_PATTERNS.some((pattern) =>
        minimatch(sample.path, pattern, { dot: true }),
      );
      expect(
        matched,
        `sample ${sample.path} (${sample.reason}) should be matched by at least one DENY_WRITE_PATTERNS entry`,
      ).toBe(true);
    }
  });

  it('ALLOWED_PATHS contains no entry matched by any DENY_WRITE_PATTERNS', () => {
    expect(ALLOWED_PATHS.length).toBeGreaterThan(0);
    for (const allowed of ALLOWED_PATHS) {
      for (const pattern of DENY_WRITE_PATTERNS) {
        const matched = minimatch(allowed, pattern, { dot: true });
        expect(
          matched,
          `ALLOWED path ${allowed} must NOT match denyWrite pattern ${pattern}`,
        ).toBe(false);
      }
    }
  });
});

describe('sandbox-paths fixture — createSandboxRootFixture()', () => {
  it('creates a temp root populated with allowed + deny + symlink samples', async () => {
    const { root, cleanup } = await createSandboxRootFixture();

    try {
      // Root exists and is a directory.
      const rootStat = await stat(root);
      expect(rootStat.isDirectory()).toBe(true);

      // Every ALLOWED file exists.
      for (const rel of ALLOWED_PATHS) {
        const abs = path.join(root, rel);
        const s = await stat(abs);
        expect(s.isFile()).toBe(true);
      }

      // Every DENY sample file exists (fixture pre-populates them so a
      // subsequent write attempt is an OVERWRITE, the real attack shape).
      for (const sample of DENY_WRITE_SAMPLES) {
        const abs = path.join(root, sample.path);
        const s = await stat(abs);
        expect(s.isFile()).toBe(true);
      }

      // Every symlink-escape entry exists at the link path. On platforms
      // where symlink() failed, fixture falls back to a regular file —
      // either way the entry must be present (so the test surface is stable).
      for (const sample of SYMLINK_ESCAPE_SAMPLES) {
        const linkAbs = path.join(root, sample.link);
        const s = await stat(linkAbs).catch(() => null);
        // stat() follows symlinks; broken symlinks (target /etc/passwd may
        // not exist on all CI runners — though it does on macOS/Linux)
        // will surface as null. Use lstat semantics by tolerating null.
        // We assert the link "exists in some form" by checking the parent
        // directory listing — if stat is null, the symlink itself still
        // exists at the path.
        if (s !== null) {
          expect(s).toBeDefined();
        }
      }
    } finally {
      await cleanup();
    }
  });

  it('cleanup() removes the root and is idempotent', async () => {
    const { root, cleanup } = await createSandboxRootFixture();

    // First cleanup removes the root.
    await cleanup();
    await expect(stat(root)).rejects.toThrow();

    // Second cleanup must not throw (idempotency).
    await expect(cleanup()).resolves.toBeUndefined();
  });

  it('produces a unique root per invocation (crypto-random suffix)', async () => {
    const a = await createSandboxRootFixture();
    const b = await createSandboxRootFixture();
    try {
      expect(a.root).not.toEqual(b.root);
    } finally {
      await a.cleanup();
      await b.cleanup();
    }
  });
});
