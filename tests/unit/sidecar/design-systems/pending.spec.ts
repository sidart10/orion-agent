/**
 * D.4 — review-gated authoring seam. Import stages a HIDDEN candidate under
 * `.orion/design-systems/.pending/<slug>/` (auto-skipped by the loader), the
 * user promotes (accept) or discards (reject). These lock the staging
 * mechanism + the auto-hidden invariant + accept/reject.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  mkdtempSync,
  rmSync,
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
} from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

import {
  stageDesignSystemPending,
  listPendingDesignSystems,
  acceptPendingDesignSystem,
  rejectPendingDesignSystem,
  pendingDesignSystemsDirFor,
} from '../../../../src-tauri/sidecar/design-systems/pending.mjs';
import { listDesignSystems } from '../../../../src-tauri/sidecar/design-systems/loader.mjs';

const SOURCE = [
  { name: '--accent', value: '#5b8cff' },
  { name: '--background', value: '#0b0d12' },
  { name: '--foreground', value: '#e8ecf4' },
];

const liveDesignSystemDir = (vault: string, slug: string) =>
  join(vault, '.orion', 'design-systems', slug);

let vault: string;
beforeEach(() => {
  vault = mkdtempSync(join(tmpdir(), 'orion-test-ds-pending-'));
});
afterEach(() => {
  rmSync(vault, { recursive: true, force: true });
});

describe('design-system pending (D.4 review seam)', () => {
  it('stages a candidate under .pending/ and NOT live', () => {
    const r = stageDesignSystemPending({
      name: 'Acme',
      sourceTokens: SOURCE,
      source: { type: 'local', origin: 'acme.css' },
      vaultRoot: vault,
    });
    expect(r.slug).toBe('acme');
    expect(
      existsSync(join(pendingDesignSystemsDirFor(vault), 'acme', 'DESIGN.md')),
    ).toBe(true);
    // The whole point: it is NOT written live.
    expect(existsSync(join(liveDesignSystemDir(vault, 'acme'), 'DESIGN.md'))).toBe(
      false,
    );
  });

  it('a staged candidate is INVISIBLE to the loader (picker + prompt injection)', () => {
    stageDesignSystemPending({ name: 'Acme', sourceTokens: SOURCE, vaultRoot: vault });
    const slugs = listDesignSystems({ vaultRoot: vault }).map((s) => s.slug);
    expect(slugs).not.toContain('acme');
    // and the `.pending` dir itself never resolves as a system
    expect(slugs).not.toContain('.pending');
  });

  it('listPendingDesignSystems returns the candidate with provenance + self-check', () => {
    stageDesignSystemPending({
      name: 'Acme',
      sourceTokens: SOURCE,
      source: { type: 'local', origin: 'acme.css' },
      vaultRoot: vault,
    });
    const pending = listPendingDesignSystems(vault);
    expect(pending).toHaveLength(1);
    expect(pending[0].slug).toBe('acme');
    expect(pending[0].name).toBe('Acme');
    expect(pending[0].source).toEqual({ type: 'local', origin: 'acme.css' });
    expect(pending[0].report?.grade).toBeTruthy();
    expect(typeof pending[0].selfCheck?.errorCount).toBe('number');
    expect(typeof pending[0].selfCheck?.warnCount).toBe('number');
  });

  it('stamps the staged manifest importMode:pending + a staged provenance block', () => {
    stageDesignSystemPending({ name: 'Acme', sourceTokens: SOURCE, vaultRoot: vault });
    const m = JSON.parse(
      readFileSync(
        join(pendingDesignSystemsDirFor(vault), 'acme', 'manifest.json'),
        'utf8',
      ),
    );
    expect(m.importMode).toBe('pending');
    expect(m.staged).toBeTruthy();
    expect(m.staged.stagedAt).toBeTruthy();
    expect(m.staged.report?.grade).toBeTruthy();
    expect(m.staged.selfCheck).toBeTruthy();
  });

  it('accept promotes to live, clears pending, flips importMode→imported', () => {
    stageDesignSystemPending({ name: 'Acme', sourceTokens: SOURCE, vaultRoot: vault });
    const res = acceptPendingDesignSystem(vault, 'acme');
    expect(existsSync(join(liveDesignSystemDir(vault, 'acme'), 'DESIGN.md'))).toBe(
      true,
    );
    expect(existsSync(join(pendingDesignSystemsDirFor(vault), 'acme'))).toBe(false);
    expect(listDesignSystems({ vaultRoot: vault }).map((s) => s.slug)).toContain(
      'acme',
    );
    const m = JSON.parse(readFileSync(join(res.dir, 'manifest.json'), 'utf8'));
    expect(m.importMode).toBe('imported');
  });

  it('reject discards the candidate; nothing is promoted', () => {
    stageDesignSystemPending({ name: 'Acme', sourceTokens: SOURCE, vaultRoot: vault });
    const res = rejectPendingDesignSystem(vault, 'acme');
    expect(res.removed).toBe(true);
    expect(existsSync(join(pendingDesignSystemsDirFor(vault), 'acme'))).toBe(false);
    expect(existsSync(liveDesignSystemDir(vault, 'acme'))).toBe(false);
    expect(listPendingDesignSystems(vault)).toHaveLength(0);
  });

  it('accept refuses to clobber an existing live system unless forced', () => {
    const liveDir = liveDesignSystemDir(vault, 'acme');
    mkdirSync(liveDir, { recursive: true });
    writeFileSync(join(liveDir, 'DESIGN.md'), '# existing live', 'utf8');
    stageDesignSystemPending({ name: 'Acme', sourceTokens: SOURCE, vaultRoot: vault });
    expect(() => acceptPendingDesignSystem(vault, 'acme')).toThrow(/already exists/i);
    const res = acceptPendingDesignSystem(vault, 'acme', { force: true });
    expect(readFileSync(join(res.dir, 'DESIGN.md'), 'utf8')).not.toBe(
      '# existing live',
    );
  });

  it('re-staging the same slug replaces the prior candidate (no duplicate)', () => {
    stageDesignSystemPending({ name: 'Acme', sourceTokens: SOURCE, vaultRoot: vault });
    stageDesignSystemPending({
      name: 'Acme',
      slug: 'acme',
      sourceTokens: [{ name: '--accent', value: '#ff0000' }],
      vaultRoot: vault,
    });
    expect(listPendingDesignSystems(vault)).toHaveLength(1);
  });

  it('requires a vault root', () => {
    expect(() =>
      stageDesignSystemPending({ name: 'X', sourceTokens: SOURCE }),
    ).toThrow(/vault/i);
  });
});
