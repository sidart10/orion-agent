/**
 * VAL-1B-CLICRON — behavior-preserving manifest-reader routing tests.
 *
 * Proves that the sidecar cli / cron / para / butler PARA-manifest READERS now
 * route through the both-format reader `src-tauri/sidecar/para/manifest-frontmatter.mjs`,
 * for THREE representative readers:
 *
 *   1. cron/stale-detection.mjs::resolveIdleMs (via readMetaField) — Class B
 *   2. cli/lib/para-entity.mjs::findEntityBySlugCli                — Class B
 *   3. scripts/butler/lib/para.mjs::scanProjects / parseMetaYaml   — Class A
 *
 * Each reader is exercised against the four invariant cases:
 *   (a) a full `index.md` surfaces the right fields FROM THE FENCE
 *   (b) a body line that looks like frontmatter is NEVER surfaced
 *   (c) a legacy `_meta.yaml` parses identically
 *   (d) manifest-path resolution prefers `index.md`, falls back to `_meta.yaml`
 *
 * Uses real tempdir fixtures (mirrors cron/stale-detection.spec.ts +
 * para/para-entity-cli.spec.ts conventions).
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

let tempDir: string;
let vaultRoot: string;
let prevVaultRoot: string | undefined;

const MS_PER_DAY = 86_400_000;

// --- module imports (sidecar .mjs) ---------------------------------------
let staleMod: any;
let entityMod: any;
let butlerMod: any;

/** ISO timestamp `days` ago. */
function isoDaysAgo(days: number): string {
  return new Date(Date.now() - days * MS_PER_DAY).toISOString();
}

/** Write an entity directory with an index.md manifest. */
function makeIndexEntity(
  category: string,
  name: string,
  frontmatter: string,
  body: string,
): string {
  const dir = join(vaultRoot, category, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'index.md'), `---\n${frontmatter}\n---\n${body}`, 'utf-8');
  return dir;
}

/** Write an entity directory with a legacy _meta.yaml manifest. */
function makeLegacyEntity(category: string, name: string, yaml: string): string {
  const dir = join(vaultRoot, category, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, '_meta.yaml'), yaml, 'utf-8');
  return dir;
}

beforeEach(async () => {
  tempDir = mkdtempSync(join(tmpdir(), 'orion-manifest-routing-test-'));
  vaultRoot = join(tempDir, 'vault');
  for (const c of ['Projects', 'Areas', 'Resources', 'Archive']) {
    mkdirSync(join(vaultRoot, c), { recursive: true });
  }
  prevVaultRoot = process.env.ORION_VAULT_ROOT;
  process.env.ORION_VAULT_ROOT = vaultRoot;

  staleMod = await import(
    '../../../../src-tauri/sidecar/cron/stale-detection.mjs'
  );
  entityMod = await import(
    '../../../../src-tauri/sidecar/cli/lib/para-entity.mjs'
  );
  butlerMod = await import(
    '../../../../src-tauri/sidecar/scripts/butler/lib/para.mjs'
  );
});

afterEach(() => {
  if (prevVaultRoot === undefined) delete process.env.ORION_VAULT_ROOT;
  else process.env.ORION_VAULT_ROOT = prevVaultRoot;
  rmSync(tempDir, { recursive: true, force: true });
});

// ===========================================================================
// 1. cron/stale-detection.mjs — resolveIdleMs (via readMetaField)
// ===========================================================================

describe('VAL-1B-CLICRON · stale-detection resolveIdleMs', () => {
  it('(a) reads updated_at from an index.md frontmatter fence', () => {
    const dir = makeIndexEntity(
      'Projects',
      'idx-proj',
      `id: proj_x\nname: Indexed Project\ntype: project\nupdated_at: ${isoDaysAgo(10)}`,
      '## Body\n\nSome notes.\n',
    );
    const idle = staleMod.resolveIdleMs(dir, Date.now());
    // ~10 days idle (allow generous tolerance for clock + parsing).
    expect(idle).toBeGreaterThan(9 * MS_PER_DAY);
    expect(idle).toBeLessThan(11 * MS_PER_DAY);
  });

  it('(b) a body line `updated_at:` is NEVER surfaced — only the fence wins', () => {
    // Fence updated_at = 2 days ago; a DECOY body line claims 500 days ago.
    const dir = makeIndexEntity(
      'Projects',
      'decoy-proj',
      `id: proj_d\nname: Decoy\ntype: project\nupdated_at: ${isoDaysAgo(2)}`,
      `## Body\n\nupdated_at: ${isoDaysAgo(500)}\n`,
    );
    // Push directory mtime back so the mtime fallback cannot rescue the test —
    // if the body line leaked, idle would be ~500d; the fence says ~2d.
    const recent = (Date.now() - 2 * MS_PER_DAY) / 1000;
    try {
      utimesSync(dir, recent, recent);
    } catch {
      /* best-effort */
    }
    const idle = staleMod.resolveIdleMs(dir, Date.now());
    expect(idle).toBeLessThan(5 * MS_PER_DAY);
  });

  it('(c) a legacy _meta.yaml parses identically', () => {
    const dir = makeLegacyEntity(
      'Projects',
      'legacy-proj',
      `id: proj_l\nname: Legacy\ntype: project\nupdated_at: ${isoDaysAgo(10)}\n`,
    );
    const idle = staleMod.resolveIdleMs(dir, Date.now());
    expect(idle).toBeGreaterThan(9 * MS_PER_DAY);
    expect(idle).toBeLessThan(11 * MS_PER_DAY);
  });

  it('(d) prefers index.md over _meta.yaml when both exist', () => {
    const dir = join(vaultRoot, 'Projects', 'both-proj');
    mkdirSync(dir, { recursive: true });
    // _meta.yaml claims 500d idle; index.md (preferred) claims 3d idle.
    writeFileSync(
      join(dir, '_meta.yaml'),
      `id: proj_b\nname: Both\nupdated_at: ${isoDaysAgo(500)}\n`,
      'utf-8',
    );
    writeFileSync(
      join(dir, 'index.md'),
      `---\nid: proj_b\nname: Both\nupdated_at: ${isoDaysAgo(3)}\n---\n## Body\n`,
      'utf-8',
    );
    const recent = (Date.now() - 3 * MS_PER_DAY) / 1000;
    try {
      utimesSync(dir, recent, recent);
    } catch {
      /* best-effort */
    }
    const idle = staleMod.resolveIdleMs(dir, Date.now());
    expect(idle).toBeLessThan(10 * MS_PER_DAY);
  });
});

// ===========================================================================
// 2. cli/lib/para-entity.mjs — findEntityBySlugCli
// ===========================================================================

describe('VAL-1B-CLICRON · para-entity findEntityBySlugCli', () => {
  it('(a) reads currentMeta from an index.md frontmatter fence', () => {
    makeIndexEntity(
      'Projects',
      'idx-slug',
      'id: proj_idx\nname: Indexed\nslug: idx-slug\nstatus: active',
      '## Notes\n\nbody text\n',
    );
    const res = entityMod.findEntityBySlugCli('idx-slug', vaultRoot);
    expect(res.type).toBe('project');
    expect(res.currentMeta.id).toBe('proj_idx');
    expect(res.currentMeta.name).toBe('Indexed');
    expect(res.currentMeta.status).toBe('active');
  });

  it('(b) a body line `id:` is NEVER surfaced into currentMeta', () => {
    makeIndexEntity(
      'Projects',
      'decoy-slug',
      'id: REAL\nname: Decoy\nslug: decoy-slug',
      '## Body\n\nid: NOT-this\nname: NOT-this-either\n',
    );
    const res = entityMod.findEntityBySlugCli('decoy-slug', vaultRoot);
    expect(res.currentMeta.id).toBe('REAL');
    expect(res.currentMeta.id).not.toBe('NOT-this');
    expect(res.currentMeta.name).toBe('Decoy');
  });

  it('(c) a legacy _meta.yaml parses identically', () => {
    makeLegacyEntity(
      'Areas',
      'legacy-area',
      'id: area_l\nname: Legacy Area\nslug: legacy-area\nstatus: active\n',
    );
    const res = entityMod.findEntityBySlugCli('legacy-area', vaultRoot);
    expect(res.type).toBe('area');
    expect(res.currentMeta.id).toBe('area_l');
    expect(res.currentMeta.name).toBe('Legacy Area');
  });

  it('(d) prefers index.md over _meta.yaml when both exist', () => {
    const dir = join(vaultRoot, 'Resources', 'both-res');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, '_meta.yaml'),
      'id: STALE\nname: Stale Legacy\nslug: both-res\n',
      'utf-8',
    );
    writeFileSync(
      join(dir, 'index.md'),
      '---\nid: FRESH\nname: Fresh Index\nslug: both-res\n---\n## Body\n',
      'utf-8',
    );
    const res = entityMod.findEntityBySlugCli('both-res', vaultRoot);
    expect(res.currentMeta.id).toBe('FRESH');
    expect(res.currentMeta.name).toBe('Fresh Index');
  });
});

// ===========================================================================
// 3. scripts/butler/lib/para.mjs — parseMetaYaml + scanProjects
// ===========================================================================

describe('VAL-1B-CLICRON · butler parseMetaYaml', () => {
  it('(a) surfaces fields from an index.md fence', () => {
    const indexMd = [
      '---',
      'id: proj_b',
      'name: Butler Project',
      'slug: butler-proj',
      'status: active',
      'priority: high',
      'tags:',
      '  - alpha',
      '  - beta',
      '---',
      '## Body',
      '',
      'Some markdown.',
    ].join('\n');
    const meta = butlerMod.parseMetaYaml(indexMd);
    expect(meta.id).toBe('proj_b');
    expect(meta.name).toBe('Butler Project');
    expect(meta.status).toBe('active');
    expect(meta.priority).toBe('high');
    expect(meta.tags).toEqual(['alpha', 'beta']);
  });

  it('(b) a body line is NEVER surfaced', () => {
    const indexMd = [
      '---',
      'id: REAL',
      'name: Real',
      '---',
      '## Body',
      '',
      'id: NOT-this',
      'name: NOT-this-either',
    ].join('\n');
    const meta = butlerMod.parseMetaYaml(indexMd);
    expect(meta.id).toBe('REAL');
    expect(meta.id).not.toBe('NOT-this');
    expect(meta.name).toBe('Real');
  });

  it('(c) a legacy _meta.yaml parses identically (same shape)', () => {
    const legacy = [
      'id: proj_l',
      'name: Legacy',
      'slug: legacy',
      'status: active',
      'updated_at: 2026-01-01T00:00:00.000Z',
      'review_cadence: weekly',
      'area_id: area_x',
      'tags:',
      '  - one',
      '  - two',
    ].join('\n');
    const meta = butlerMod.parseMetaYaml(legacy);
    expect(meta.id).toBe('proj_l');
    expect(meta.name).toBe('Legacy');
    expect(meta.status).toBe('active');
    expect(meta.updatedAt).toBe('2026-01-01T00:00:00.000Z');
    expect(meta.reviewCadence).toBe('weekly');
    expect(meta.areaId).toBe('area_x');
    expect(meta.tags).toEqual(['one', 'two']);
  });

  // NOTE: butler/para.mjs freezes ORION_DIR / PROJECTS_DIR at MODULE LOAD via
  // getOrionHome(). Across this test file the module is imported once, so its
  // PROJECTS_DIR points at the FIRST beforeEach's vault. We therefore write
  // scanProjects fixtures into the module's own PROJECTS_DIR (and clean them up)
  // rather than the per-test vaultRoot — exercising the real resolution path.
  it('scanProjects (d) prefers index.md over _meta.yaml when both exist', () => {
    const projectsDir: string = butlerMod.PROJECTS_DIR;
    const dir = join(projectsDir, 'both-butler');
    mkdirSync(dir, { recursive: true });
    try {
      writeFileSync(
        join(dir, '_meta.yaml'),
        'id: STALE\nname: Stale\nslug: both-butler\nstatus: active\n',
        'utf-8',
      );
      writeFileSync(
        join(dir, 'index.md'),
        '---\nid: FRESH\nname: Fresh\nslug: both-butler\nstatus: active\n---\n## Body\n',
        'utf-8',
      );
      const projects = butlerMod.scanProjects();
      const found = projects.find((p: any) => p.slug === 'both-butler');
      expect(found).toBeDefined();
      expect(found.name).toBe('Fresh');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('scanProjects reads an index.md-only entity and a legacy-only entity', () => {
    const projectsDir: string = butlerMod.PROJECTS_DIR;
    const idxDir = join(projectsDir, 'idx-only');
    const legacyDir = join(projectsDir, 'legacy-only');
    mkdirSync(idxDir, { recursive: true });
    mkdirSync(legacyDir, { recursive: true });
    try {
      writeFileSync(
        join(idxDir, 'index.md'),
        '---\nid: pi\nname: Index Only\nslug: idx-only\nstatus: active\n---\n## Body\n',
        'utf-8',
      );
      writeFileSync(
        join(legacyDir, '_meta.yaml'),
        'id: pl\nname: Legacy Only\nslug: legacy-only\nstatus: active\n',
        'utf-8',
      );
      const projects = butlerMod.scanProjects();
      const names = projects.map((p: any) => p.name).sort();
      expect(names).toContain('Index Only');
      expect(names).toContain('Legacy Only');
    } finally {
      rmSync(idxDir, { recursive: true, force: true });
      rmSync(legacyDir, { recursive: true, force: true });
    }
  });
});
