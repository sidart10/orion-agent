import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';

const ROOT = resolve(import.meta.dirname, '..', '..', '..');
const SCRIPT = join(ROOT, 'scripts', 'verify-test-paths.mjs');

describe('verify-test-paths', () => {
  it('accepts a requested test path that exists', () => {
    const fixtureRoot = mkdtempSync(join(tmpdir(), 'orion-test-path-preflight-'));
    const existingPath = join(fixtureRoot, 'present.spec.ts');
    writeFileSync(existingPath, 'export {};\n');

    try {
      const result = spawnSync(process.execPath, [SCRIPT, existingPath], {
        encoding: 'utf8',
      });

      expect(result.status).toBe(0);
      expect(result.stderr).toBe('');
    } finally {
      rmSync(fixtureRoot, { recursive: true, force: true });
    }
  });

  it('fails closed when a requested test path was renamed or removed', () => {
    const fixtureRoot = mkdtempSync(join(tmpdir(), 'orion-test-path-preflight-'));
    const existingPath = join(fixtureRoot, 'present.spec.ts');
    const missingPath = join(fixtureRoot, 'renamed.spec.ts');
    writeFileSync(existingPath, 'export {};\n');

    try {
      const result = spawnSync(process.execPath, [SCRIPT, existingPath, missingPath], {
        encoding: 'utf8',
      });

      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('renamed.spec.ts');
    } finally {
      rmSync(fixtureRoot, { recursive: true, force: true });
    }
  });

  it('preflights the one authoritative 33-spec CI list before invoking Vitest', () => {
    const workflow = parseYaml(
      readFileSync(join(ROOT, '.github', 'workflows', 'test.yml'), 'utf8'),
    );
    const contractJob = workflow.jobs?.['pi-runtime-contract'];
    const contractSpecs = String(contractJob?.env?.PI_RUNTIME_CONTRACT_SPECS ?? '')
      .split('\n')
      .filter(Boolean);
    expect(contractSpecs).toHaveLength(33);
    expect(new Set(contractSpecs).size).toBe(33);

    const matrixStep = contractJob?.steps?.find(
      (step: { name?: string }) => step.name === 'Run blocking Orion Pi tool-surface matrix',
    );
    const run = String(matrixStep?.run ?? '');
    expect(run).toContain('node scripts/verify-test-paths.mjs "${contract_specs[@]}"');
    expect(run).toContain('npx vitest run "${contract_specs[@]}"');
    expect(run.indexOf('verify-test-paths.mjs')).toBeLessThan(run.indexOf('npx vitest run'));
    expect(run).not.toContain('tests/');
  });
});
