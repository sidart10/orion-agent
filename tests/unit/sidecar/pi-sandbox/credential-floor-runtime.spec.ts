import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import {
  isCredentialFloorAvailable,
  wrapWithCredentialFloor,
} from '../../../../src-tauri/sidecar/engine/pi-sandbox/sandbox-runtime.mjs';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

// Runs on every platform: the bash wrapper relies on this predicate to refuse
// BEFORE prompting wherever the floor would throw.
describe('credential floor availability', () => {
  it('is reported available exactly where wrapWithCredentialFloor can wrap', () => {
    if (isCredentialFloorAvailable()) {
      expect(process.platform).toBe('darwin');
      expect(() => wrapWithCredentialFloor('true')).not.toThrow();
    } else {
      expect(() => wrapWithCredentialFloor('true')).toThrow(/credential floor unavailable/);
    }
  });
});

describe.skipIf(process.platform !== 'darwin')('mandatory Pi shell credential floor', () => {
  it.each([
    ['shell quote concatenation', (root: string) => `cat ${join(root, '.s""sh', 'id_rsa')}`],
    ['variable expansion', (root: string) => `TARGET=${join(root, '.ssh', 'id_rsa')}; cat "$TARGET"`],
    ['glob expansion', (root: string) => `cat ${join(root, '.s?h', 'id_rsa')}`],
    ['Python indirect open', (root: string) => `python3 -c 'open("${join(root, '.ssh', 'id_rsa')}").read()'`],
    ['Node indirect open', (root: string) => `node -e 'require("fs").readFileSync("${join(root, '.ssh', 'id_rsa')}")'`],
  ])('denies an actual synthetic file open after %s', (_label, commandForRoot) => {
    const root = mkdtempSync(join(tmpdir(), 'orion-shell-floor-'));
    roots.push(root);
    mkdirSync(join(root, '.ssh'));
    writeFileSync(join(root, '.ssh', 'id_rsa'), 'SYNTHETIC-NOT-A-SECRET');
    const wrapped = wrapWithCredentialFloor(commandForRoot(root));
    expect(() => execFileSync('/bin/sh', ['-c', wrapped], { stdio: 'pipe' })).toThrow();
  });

  it('denies a benignly named symlink into a credential-shaped target', () => {
    const root = mkdtempSync(join(tmpdir(), 'orion-shell-floor-'));
    roots.push(root);
    mkdirSync(join(root, '.ssh'));
    const target = join(root, '.ssh', 'id_rsa');
    const link = join(root, 'ordinary-link.txt');
    writeFileSync(target, 'SYNTHETIC-NOT-A-SECRET');
    symlinkSync(target, link);
    const wrapped = wrapWithCredentialFloor(`cat ${link}`);
    expect(() => execFileSync('/bin/sh', ['-c', wrapped], { stdio: 'pipe' })).toThrow();
  });

  it('allows an ordinary neighboring synthetic file', () => {
    const root = mkdtempSync(join(tmpdir(), 'orion-shell-floor-'));
    roots.push(root);
    const ordinary = join(root, 'notes.txt');
    writeFileSync(ordinary, 'ordinary');
    const output = execFileSync('/bin/sh', ['-c', wrapWithCredentialFloor(`cat ${ordinary}`)], {
      encoding: 'utf8',
    });
    expect(output).toBe('ordinary');
  });
});
