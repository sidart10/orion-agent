import { describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { exportStrictOkf } from '../../../../src-tauri/sidecar/okf/export.mjs';

const root = join(process.cwd(), 'tests', 'fixtures', 'vault-index-maintenance', 'resources-vault');

describe('strict OKF export stub', () => {
  it('plans a separate export without mutating the live vault', () => {
    const outDir = mkdtempSync(join(tmpdir(), 'okf-export-'));
    try {
      const result = exportStrictOkf({ vaultRoot: root, outDir, dryRun: true });
      expect(result.liveVaultMutated).toBe(false);
      expect(result.bundleCount).toBeGreaterThan(0);
      expect(existsSync(join(root, 'okf-export-manifest.json'))).toBe(false);
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  });

  it('writes outside the live vault and refuses in-vault exports before creating output', () => {
    const outDir = mkdtempSync(join(tmpdir(), 'okf-export-write-'));
    const insideVaultOutDir = join(root, 'okf-export');
    try {
      const result = exportStrictOkf({ vaultRoot: root, outDir, dryRun: false });
      expect(result.written).toHaveLength(1);
      expect(existsSync(join(outDir, 'okf-export-manifest.json'))).toBe(true);

      expect(() => exportStrictOkf({ vaultRoot: root, outDir: insideVaultOutDir, dryRun: false }))
        .toThrow('inside the live vault');
      expect(existsSync(insideVaultOutDir)).toBe(false);
    } finally {
      rmSync(outDir, { recursive: true, force: true });
      rmSync(insideVaultOutDir, { recursive: true, force: true });
    }
  });

  it('refuses in-vault export paths even when the vault root is not on disk', () => {
    const missingRoot = join(tmpdir(), `missing-okf-vault-${process.pid}-${Date.now()}`);
    const insideMissingRoot = join(missingRoot, 'exports');
    expect(() => exportStrictOkf({ vaultRoot: missingRoot, outDir: insideMissingRoot, dryRun: false }))
      .toThrow('inside the live vault');
    expect(existsSync(insideMissingRoot)).toBe(false);
  });
});
