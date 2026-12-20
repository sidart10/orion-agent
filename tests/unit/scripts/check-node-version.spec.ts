/**
 * Tests for the Node-version drift check.
 *
 * Validates that scripts/check-node-version.mjs warns (and only warns) when
 * the shell Node major differs from .nvmrc, and stays silent on a matching
 * major, a missing .nvmrc, or a non-numeric .nvmrc — always exit 0, so it can
 * never block dev startup.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'child_process';
import { writeFileSync, rmSync, mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const SCRIPT = join(ROOT, 'scripts', 'check-node-version.mjs');

const currentMajor = Number(process.version.match(/^v(\d+)/)![1]);

let tmpDir: string;

function runScript() {
  return spawnSync(process.execPath, [SCRIPT], { cwd: tmpDir, encoding: 'utf8' });
}

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'check-node-version-test-'));
});

afterEach(() => {
  rmSync(tmpDir, { recursive: true, force: true });
});

describe('check-node-version.mjs', () => {
  it('is silent and exits 0 when .nvmrc major matches the running Node', () => {
    writeFileSync(join(tmpDir, '.nvmrc'), `${currentMajor}\n`);
    const result = runScript();
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('');
  });

  it('warns once and still exits 0 when the major drifts', () => {
    writeFileSync(join(tmpDir, '.nvmrc'), `${currentMajor + 1}\n`);
    const result = runScript();
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('[check-node-version]');
    expect(result.stderr).toContain(`shell Node v${currentMajor}`);
    expect(result.stderr).toContain(`.nvmrc v${currentMajor + 1}`);
    expect(result.stderr).toContain('nvm use');
    // exactly one warn line — this is a quiet check, not a wall of noise
    expect(result.stderr.trim().split('\n')).toHaveLength(1);
  });

  it('is silent and exits 0 when .nvmrc is missing', () => {
    const result = runScript();
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('');
  });

  it('is silent and exits 0 on a non-numeric .nvmrc (e.g. "lts/*")', () => {
    writeFileSync(join(tmpDir, '.nvmrc'), 'lts/*\n');
    const result = runScript();
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('');
  });

  it('accepts a v-prefixed .nvmrc ("v22") as matching', () => {
    writeFileSync(join(tmpDir, '.nvmrc'), `v${currentMajor}\n`);
    const result = runScript();
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
  });
});
