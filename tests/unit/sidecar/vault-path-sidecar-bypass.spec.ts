/**
 * Vault Path Centralization -- Phase 2 Sidecar Bypass Audit
 *
 * Verifies that NO sidecar .mjs file directly constructs ~/Orion/ paths
 * using join(homedir(), 'Orion', ...) or join(home, 'Orion', ...).
 * All such paths should use getOrionHome() from lib/paths.mjs.
 *
 * The ONLY file allowed to call join(homedir(), 'Orion') is lib/paths.mjs
 * itself (the canonical fallback).
 */
import { describe, it, expect } from 'vitest';
import { execSync } from 'child_process';
import { join } from 'path';

const SIDECAR_DIR = join(__dirname, '..', '..', '..', 'src-tauri', 'sidecar');

describe('vault-path-sidecar-bypass-audit', () => {
  it('no sidecar files use join(homedir(), "Orion", ...) directly (only allowed files exempt)', () => {
    // Pattern 1: join(homedir(), 'Orion' ...
    const result1 = execSync(
      `grep -rn "join(homedir(), 'Orion'" "${SIDECAR_DIR}" --include="*.mjs" || true`,
      { encoding: 'utf-8' },
    ).trim();

    // Allowed files:
    // - paths.mjs: canonical fallback definition
    // - memory/tools.mjs: legacy path migration/remapping (normalizeMemoryPath)
    // - query/handler.mjs exemption REMOVED (Spec 9): its vault-mode detection
    //   comparison moved to query/build-query-context.mjs, and handler.mjs now
    //   has zero vault-path references. Dropping the exemption tightens the
    //   audit — a future vault path added to handler.mjs is now a violation.
    const violations1 = result1
      .split('\n')
      .filter((line) => line.length > 0)
      .filter((line) => !line.includes('paths.mjs'))
      .filter((line) => !line.includes('memory/tools.mjs'))
      .filter((line) => !line.includes('query/session-config.mjs'))
      .filter((line) => !line.includes('node_modules'));

    expect(
      violations1,
      `Found ${violations1.length} file(s) bypassing getOrionHome():\n${violations1.join('\n')}`,
    ).toHaveLength(0);
  });

  it('no sidecar files use join(home, "Orion", ...) pattern', () => {
    // Pattern 2: join(home, 'Orion' ... (variable alias for homedir())
    const result2 = execSync(
      `grep -rn "join(home, 'Orion'" "${SIDECAR_DIR}" --include="*.mjs" || true`,
      { encoding: 'utf-8' },
    ).trim();

    const violations2 = result2
      .split('\n')
      .filter((line) => line.length > 0)
      .filter((line) => !line.includes('node_modules'));

    expect(
      violations2,
      `Found ${violations2.length} file(s) using join(home, 'Orion'):\n${violations2.join('\n')}`,
    ).toHaveLength(0);
  });

  it('key sidecar modules import getOrionHome or requireVaultRoot from lib/paths.mjs', () => {
    const expectedFiles = [
      'hooks/context/constants.mjs',
      // query/handler.mjs replaced by query/build-query-context.mjs (Spec 9):
      // the F-007 decomposition moved vault-mode detection out of handler.mjs,
      // which now resolves no vault paths at all. Asserting the import on the
      // module that actually does the resolution keeps the guarantee anchored
      // to live code instead of to a file that merely used to hold it.
      'query/build-query-context.mjs',
      // cron/session-log-writer.mjs removed in e081fc77 (fresh-start session-log machinery removal)
      // cron/heartbeat.mjs removed in WFS-remove-ambient-background-services-2026-05-27 IMPL-005
      'cron/executor.mjs',
      'hooks/project-auto-detect-hook.mjs',
      'scripts/butler/checkpoint.mjs',
    ];

    for (const relPath of expectedFiles) {
      const fullPath = join(SIDECAR_DIR, relPath);
      const content = require('fs').readFileSync(fullPath, 'utf-8');
      expect(
        content.includes('getOrionHome') || content.includes('requireVaultRoot'),
        `${relPath} should import getOrionHome or requireVaultRoot from lib/paths.mjs`,
      ).toBe(true);
    }
  });

  it('key sidecar write modules import requireVaultRoot from lib/paths.mjs', () => {
    const writeModules = [
      'para/operations.mjs',
      // cron/session-log-writer.mjs removed in e081fc77 (fresh-start session-log machinery removal)
      // media/output-resolver.mjs removed in Phase 6 (migrated to CLI)
      // cron/memory-extractor.mjs removed in Phase B IMPL-002 (service deleted)
    ];
    for (const relPath of writeModules) {
      const fullPath = join(SIDECAR_DIR, relPath);
      const content = require('fs').readFileSync(fullPath, 'utf-8');
      expect(
        content.includes('requireVaultRoot'),
        `${relPath} should import requireVaultRoot from lib/paths.mjs`,
      ).toBe(true);
    }
  });
});
