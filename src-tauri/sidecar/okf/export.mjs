import { mkdirSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { scanVault } from '../vault-index/scanner.mjs';

function isInsideOrSame(parent, child) {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

export function planStrictOkfExport({ vaultRoot, outDir }) {
  if (!vaultRoot) throw new Error('vaultRoot is required');
  if (!outDir) throw new Error('outDir is required');
  const scans = scanVault(vaultRoot);
  return {
    liveVaultMutated: false,
    vaultRoot: resolve(vaultRoot),
    outDir: resolve(outDir),
    bundleCount: scans.length,
    bundles: scans.map((scan) => ({
      sourcePath: scan.bundle.path,
      conceptId: scan.bundle.id,
      name: scan.bundle.name,
      entityType: scan.bundle.entityType,
    })),
  };
}

export function exportStrictOkf({ vaultRoot, outDir, dryRun = true }) {
  const plan = planStrictOkfExport({ vaultRoot, outDir });
  if (dryRun) return { ...plan, dryRun, written: [] };
  const manifestPath = join(plan.outDir, 'okf-export-manifest.json');
  if (isInsideOrSame(resolve(vaultRoot), resolve(manifestPath))) {
    throw new Error('Refusing to write strict OKF export inside the live vault');
  }
  mkdirSync(plan.outDir, { recursive: true });
  writeFileSync(manifestPath, JSON.stringify(plan, null, 2), 'utf-8');
  return { ...plan, dryRun, written: [manifestPath] };
}
