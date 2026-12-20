import { describe, it, expect, vi } from 'vitest';
// @ts-expect-error — .mjs sidecar module, no type declarations
import {
  resolveEntityCandidate,
  listGraphEntities,
} from '../../../../src-tauri/sidecar/memory/tools.mjs';

const CANDS = [
  { id: 'proj_orion-launch-2026', name: 'Orion Launch 2026', slug: 'orion-launch-2026' },
  { id: 'proj_YiEtUJ6wvwBO', name: 'Crochet', slug: 'crochet-2026' },
  { id: 'area_health', name: 'Health', slug: 'health' },
];

describe('resolveEntityCandidate', () => {
  it('matches an exact id', () => {
    expect(resolveEntityCandidate(CANDS, 'proj_YiEtUJ6wvwBO')?.id).toBe('proj_YiEtUJ6wvwBO');
  });

  it('matches an exact slug', () => {
    expect(resolveEntityCandidate(CANDS, 'orion-launch-2026')?.id).toBe('proj_orion-launch-2026');
  });

  it('matches an exact name (case-insensitive)', () => {
    expect(resolveEntityCandidate(CANDS, 'health')?.id).toBe('area_health');
    expect(resolveEntityCandidate(CANDS, 'ORION LAUNCH 2026')?.id).toBe('proj_orion-launch-2026');
  });

  it('falls back to a substring match on slug/name (the guessed-id case)', () => {
    // "orion" is not an exact id/slug/name, but substrings the slug/name.
    expect(resolveEntityCandidate(CANDS, 'orion')?.id).toBe('proj_orion-launch-2026');
  });

  it('prefers exact id over a substring of another entity', () => {
    const cands = [
      { id: 'health', name: 'Decoy', slug: 'decoy' },
      { id: 'area_health', name: 'Health Area', slug: 'health-area' },
    ];
    // 'health' is an exact id of the first → must win over the substring matches.
    expect(resolveEntityCandidate(cands, 'health')?.id).toBe('health');
  });

  it('returns null on no match / bad input', () => {
    expect(resolveEntityCandidate(CANDS, 'nonexistent-xyz')).toBeNull();
    expect(resolveEntityCandidate(CANDS, '')).toBeNull();
    expect(resolveEntityCandidate(CANDS, null)).toBeNull();
    expect(resolveEntityCandidate(null, 'orion')).toBeNull();
  });
});

describe('listGraphEntities', () => {
  it('flattens all three types into {id,name,slug} (slug = path basename)', async () => {
    const invoke = vi.fn(async (_cmd: string, args: { type: string }) => {
      if (args.type === 'project')
        return { entities: [{ id: 'proj_1', name: 'P1', path: '/v/Projects/p-one' }] };
      if (args.type === 'area')
        return { entities: [{ id: 'area_1', name: 'A1', path: '/v/Areas/a-one' }] };
      return { entities: [] }; // resource
    });
    const out = await listGraphEntities(invoke, () => {});
    expect(invoke).toHaveBeenCalledTimes(3);
    expect(out).toEqual([
      { id: 'proj_1', name: 'P1', slug: 'p-one' },
      { id: 'area_1', name: 'A1', slug: 'a-one' },
    ]);
  });

  it('is fail-soft: a throwing type is logged + skipped, others still returned', async () => {
    const invoke = vi.fn(async (_cmd: string, args: { type: string }) => {
      if (args.type === 'project') throw new Error('boom');
      if (args.type === 'area')
        return { entities: [{ id: 'area_1', name: 'A1', path: '/v/Areas/a-one' }] };
      return { entities: [] };
    });
    const log = vi.fn();
    const out = await listGraphEntities(invoke, log);
    expect(out).toEqual([{ id: 'area_1', name: 'A1', slug: 'a-one' }]);
    expect(log).toHaveBeenCalled();
  });
});
