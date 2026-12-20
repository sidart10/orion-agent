import { describe, it, expect } from 'vitest';
import { join } from 'path';
// @ts-expect-error — .mjs sidecar module, no type declarations
import {
  planArchiveReconcile,
  buildCandidates,
  normalizeCategory,
  isYearMonthBucket,
} from '../../../../src-tauri/sidecar/cli/lib/para-reconcile.mjs';

const VAULT = '/v';
const YM = '2026-06';

describe('para-reconcile — pure helpers', () => {
  it('normalizeCategory accepts dir + type forms, rejects junk', () => {
    expect(normalizeCategory('Projects')).toBe('project');
    expect(normalizeCategory('project')).toBe('project');
    expect(normalizeCategory('Areas')).toBe('area');
    expect(normalizeCategory('resource')).toBe('resource');
    expect(normalizeCategory('inbox')).toBeNull();
    expect(normalizeCategory(null)).toBeNull();
    expect(normalizeCategory('')).toBeNull();
  });

  it('isYearMonthBucket matches YYYY-MM only', () => {
    expect(isYearMonthBucket('2026-06')).toBe(true);
    expect(isYearMonthBucket('2026-6')).toBe(false);
    expect(isYearMonthBucket('demo')).toBe(false);
    expect(isYearMonthBucket('Projects')).toBe(false);
  });
});

describe('para-reconcile — buildCandidates join', () => {
  it('resolves category from the DB row when manifest + path give nothing (Sid stale-row case)', () => {
    const archiveDirs = [
      { path: '/v/Archive/demo', slug: 'demo', layout: 'flat', categoryFromPath: null, archivedFrom: null, manifestId: null },
    ];
    const dbRows = [{ id: 'proj_1', type: 'project', status: 'active', path: '/v/Projects/demo' }];

    const [c] = buildCandidates({ vaultRoot: VAULT, archiveDirs, dbRows, yearMonth: YM });
    expect(c.category).toBe('project'); // recovered from the DB row's table
    expect(c.isCanonical).toBe(false);
    expect(c.canonicalPath).toBe(join(VAULT, 'Archive', 'Projects', YM, 'demo'));
    expect(c.dbRow).toMatchObject({ id: 'proj_1', table: 'para_projects', status: 'active' });
  });

  it('prefers an exact manifest-id match over a slug match', () => {
    const archiveDirs = [
      { path: '/v/Archive/x', slug: 'x', layout: 'flat', categoryFromPath: null, archivedFrom: 'area', manifestId: 'area_9' },
    ];
    const dbRows = [
      { id: 'area_9', type: 'area', status: 'archived', path: '/v/Archive/x' },
      { id: 'proj_x', type: 'project', status: 'active', path: '/v/Projects/x' }, // same slug, different id
    ];
    const [c] = buildCandidates({ vaultRoot: VAULT, archiveDirs, dbRows, yearMonth: YM });
    expect(c.dbRow.id).toBe('area_9');
    expect(c.category).toBe('area'); // manifest archived_from wins
  });

  it('flags ambiguous slug matches (no manifest id, >1 row with the same slug basename)', () => {
    const archiveDirs = [
      { path: '/v/Archive/dup', slug: 'dup', layout: 'flat', categoryFromPath: null, archivedFrom: null, manifestId: null },
    ];
    const dbRows = [
      { id: 'proj_1', type: 'project', status: 'active', path: '/v/Projects/dup' },
      { id: 'area_1', type: 'area', status: 'active', path: '/v/Areas/dup' },
    ];
    const [c] = buildCandidates({ vaultRoot: VAULT, archiveDirs, dbRows, yearMonth: YM });
    expect(c.ambiguous).toBe(true);
  });

  it('marks a canonical nested dir as already-canonical', () => {
    const archiveDirs = [
      {
        path: join(VAULT, 'Archive', 'Projects', YM, 'demo'),
        slug: 'demo',
        layout: 'canonical',
        categoryFromPath: 'project',
        archivedFrom: 'project',
        manifestId: 'proj_1',
      },
    ];
    const dbRows = [{ id: 'proj_1', type: 'project', status: 'archived', path: join(VAULT, 'Archive', 'Projects', YM, 'demo') }];
    const [c] = buildCandidates({ vaultRoot: VAULT, archiveDirs, dbRows, yearMonth: YM });
    expect(c.isCanonical).toBe(true);
  });
});

describe('para-reconcile — planArchiveReconcile', () => {
  it('plans move + db status flip + manifest fix for a stale flat orphan (Sid bug)', () => {
    const candidates = [
      {
        slug: 'demo',
        currentPath: '/v/Archive/demo',
        category: 'project',
        canonicalPath: join(VAULT, 'Archive', 'Projects', YM, 'demo'),
        isCanonical: false,
        archivedFrom: null,
        dbRow: { id: 'proj_1', type: 'project', table: 'para_projects', status: 'active', path: '/v/Projects/demo' },
        ambiguous: false,
      },
    ];
    const { actions, warnings, skipped } = planArchiveReconcile(candidates);
    expect(warnings).toEqual([]);
    expect(skipped).toBe(0);
    expect(actions).toHaveLength(1);
    const a = actions[0];
    expect(a.move).toEqual({ from: '/v/Archive/demo', to: join(VAULT, 'Archive', 'Projects', YM, 'demo') });
    expect(a.dbUpdate).toMatchObject({ id: 'proj_1', status: 'archived', fromStatus: 'active' });
    expect(a.dbUpdate.path).toBe(join(VAULT, 'Archive', 'Projects', YM, 'demo'));
    expect(a.manifestFix).toMatchObject({ category: 'project' });
  });

  it('skips an already-canonical entity whose DB row is correct (no-op)', () => {
    const finalPath = join(VAULT, 'Archive', 'Projects', YM, 'demo');
    const candidates = [
      {
        slug: 'demo',
        currentPath: finalPath,
        category: 'project',
        canonicalPath: finalPath,
        isCanonical: true,
        archivedFrom: 'project',
        dbRow: { id: 'proj_1', type: 'project', table: 'para_projects', status: 'archived', path: finalPath },
        ambiguous: false,
      },
    ];
    const { actions, skipped } = planArchiveReconcile(candidates);
    expect(actions).toEqual([]);
    expect(skipped).toBe(1);
  });

  it('relocates a non-canonical dir but only repoints path when status is already archived', () => {
    const finalPath = join(VAULT, 'Archive', 'Projects', YM, 'demo');
    const candidates = [
      {
        slug: 'demo',
        currentPath: '/v/Archive/demo',
        category: 'project',
        canonicalPath: finalPath,
        isCanonical: false,
        archivedFrom: 'project', // manifest already correct → no manifestFix
        dbRow: { id: 'proj_1', type: 'project', table: 'para_projects', status: 'archived', path: '/v/Archive/demo' },
        ambiguous: false,
      },
    ];
    const { actions } = planArchiveReconcile(candidates);
    expect(actions).toHaveLength(1);
    expect(actions[0].move.to).toBe(finalPath);
    expect(actions[0].dbUpdate).toMatchObject({ status: 'archived', path: finalPath, fromStatus: 'archived' });
    expect(actions[0].manifestFix).toBeNull();
  });

  it('warns + skips when category is undeterminable, and on ambiguity', () => {
    const candidates = [
      { slug: 'mystery', currentPath: '/v/Archive/mystery', category: null, canonicalPath: null, isCanonical: false, archivedFrom: null, dbRow: null, ambiguous: false },
      { slug: 'dup', currentPath: '/v/Archive/dup', category: 'project', canonicalPath: '/v/Archive/Projects/2026-06/dup', isCanonical: false, archivedFrom: null, dbRow: null, ambiguous: true },
    ];
    const { actions, warnings } = planArchiveReconcile(candidates);
    expect(actions).toEqual([]);
    expect(warnings).toHaveLength(2);
    // Warnings come in candidate order; assert both kinds are present.
    expect(warnings.some((w: string) => w.includes('ambiguous'))).toBe(true);
    expect(warnings.some((w: string) => w.includes('undeterminable'))).toBe(true);
  });
});
