/**
 * Tests for parseMetaFields both-format routing (VAL-1B-HOOKS).
 *
 * parseMetaFields (hooks/context/para-snapshot.mjs) was re-routed through the
 * sidecar both-format reader (para/manifest-frontmatter.mjs). These tests prove
 * the both-format invariant:
 *  (a) a full index.md surfaces the right id/name/tags from the FENCE;
 *  (b) a body line `id:`/`name:`/`type:` is NEVER surfaced;
 *  (c) a legacy _meta.yaml parses identically;
 *  (d) the prior null-for-missing / []-for-missing-list contract is preserved.
 */

import { describe, it, expect } from 'vitest';

const { parseMetaFields } = await import(
  '../../../../src-tauri/sidecar/hooks/context/para-snapshot.mjs'
);

describe('parseMetaFields — both-format manifest routing', () => {
  // (c) legacy _meta.yaml parses identically -----------------------------

  describe('legacy _meta.yaml (whole-file YAML)', () => {
    it('surfaces scalar fields and snake_case → camelCase aliases', () => {
      const yaml = [
        'id: proj_legacy',
        'name: Legacy Project',
        'slug: legacy-project',
        'status: active',
        'priority: high',
        'deadline: 2026-12-31',
        'updated_at: 2026-06-01',
        'review_cadence: weekly',
        'area_id: area_parent',
      ].join('\n');
      const meta = parseMetaFields(yaml);
      expect(meta.id).toBe('proj_legacy');
      expect(meta.name).toBe('Legacy Project');
      expect(meta.slug).toBe('legacy-project');
      expect(meta.status).toBe('active');
      expect(meta.priority).toBe('high');
      expect(meta.deadline).toBe('2026-12-31');
      expect(meta.updatedAt).toBe('2026-06-01');
      expect(meta.reviewCadence).toBe('weekly');
      expect(meta.areaId).toBe('area_parent');
    });

    it('parses list fields (tags, external_paths) as arrays', () => {
      const yaml = [
        'name: Tagged',
        'tags:',
        '  - dev',
        '  - tool',
        'external_paths:',
        '  - /Users/example/code/app',
      ].join('\n');
      const meta = parseMetaFields(yaml);
      expect(meta.tags).toEqual(['dev', 'tool']);
      expect(meta.externalPaths).toEqual(['/Users/example/code/app']);
    });

    it('parses map fields (integrations, identifiers) as objects', () => {
      const yaml = [
        'name: Mapped',
        'integrations:',
        '  github: acme/app',
        '  linear: TEAM-1',
      ].join('\n');
      const meta = parseMetaFields(yaml);
      expect(meta.integrations).toEqual({ github: 'acme/app', linear: 'TEAM-1' });
    });
  });

  // (a) index.md surfaces from the fence ---------------------------------

  describe('new index.md (frontmatter fence + body)', () => {
    it('surfaces id/name/tags from the leading --- fence', () => {
      const doc = [
        '---',
        'id: proj_indexmd',
        'name: Index Project',
        'slug: index-project',
        'status: active',
        'tags:',
        '  - alpha',
        '  - beta',
        '---',
        '',
        '## Project notes',
        'Some markdown body here.',
      ].join('\n');
      const meta = parseMetaFields(doc);
      expect(meta.id).toBe('proj_indexmd');
      expect(meta.name).toBe('Index Project');
      expect(meta.slug).toBe('index-project');
      expect(meta.status).toBe('active');
      expect(meta.tags).toEqual(['alpha', 'beta']);
    });
  });

  // (b) a body line is NEVER surfaced ------------------------------------

  describe('body-line isolation (both-format invariant)', () => {
    it('NEVER surfaces id/name/status from the markdown body', () => {
      const doc = [
        '---',
        'id: proj_real',
        'name: Real Name',
        'status: active',
        '---',
        '',
        'Body follows. These look like frontmatter but must be ignored:',
        'id: proj_fake',
        'name: Fake Name',
        'status: archived',
        'type: not-a-field',
      ].join('\n');
      const meta = parseMetaFields(doc);
      expect(meta.id).toBe('proj_real');
      expect(meta.name).toBe('Real Name');
      expect(meta.status).toBe('active');
    });

    it('does not surface a list field that only appears in the body', () => {
      const doc = [
        '---',
        'name: No Tags In Fence',
        '---',
        '',
        'tags:',
        '  - body-tag-1',
        '  - body-tag-2',
      ].join('\n');
      const meta = parseMetaFields(doc);
      expect(meta.tags).toEqual([]);
      expect(meta.name).toBe('No Tags In Fence');
    });
  });

  // (d) null-for-missing contract preserved ------------------------------

  describe('missing-field contract', () => {
    it('returns null for missing scalars, [] for missing lists, null for missing maps', () => {
      const meta = parseMetaFields('name: Only Name\n');
      expect(meta.name).toBe('Only Name');
      expect(meta.id).toBeNull();
      expect(meta.status).toBeNull();
      expect(meta.areaId).toBeNull();
      expect(meta.tags).toEqual([]);
      expect(meta.externalPaths).toEqual([]);
      expect(meta.integrations).toBeNull();
      expect(meta.identifiers).toBeNull();
    });

    it('returns the all-null/empty shape for non-manifest content', () => {
      const meta = parseMetaFields('# Just a plain markdown heading\n\nNo frontmatter.');
      expect(meta.id).toBeNull();
      expect(meta.name).toBeNull();
      expect(meta.tags).toEqual([]);
      expect(meta.integrations).toBeNull();
    });
  });
});
