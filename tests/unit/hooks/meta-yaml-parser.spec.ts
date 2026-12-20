import { describe, it, expect } from 'vitest';

// Import the EXPORTED parser from butler/lib/para.mjs
// (parseMetaFields in para-context-hook.mjs is identical but not exported)
const { parseMetaYaml } = await import(
  '../../../src-tauri/sidecar/scripts/butler/lib/para.mjs'
);

describe('parseMetaYaml — extended field types', () => {
  const FULL_META = `id: proj_abc123
name: Website Redesign
slug: website-redesign
status: active
priority: high
deadline: 2026-03-15
area_id: area_def456
stakeholders:
  - John Smith
  - Jane Doe
external_paths:
  - ~/Desktop/website-redesign
  - ~/Desktop/design-assets
integrations:
  github: https://github.com/user/website-redesign
  jira: WEB-142
  figma: https://figma.com/file/abc123
identifiers:
  domain_registrar_account: GD-12345678
  uscis_receipt: MSC-123-456-7890
tags:
  - web
  - design
created_at: 2026-01-15
updated_at: 2026-02-01
`;

  it('extracts integrations as key-value map', () => {
    const meta = parseMetaYaml(FULL_META);
    expect(meta.integrations).toEqual({
      github: 'https://github.com/user/website-redesign',
      jira: 'WEB-142',
      figma: 'https://figma.com/file/abc123',
    });
  });

  it('extracts identifiers as key-value map', () => {
    const meta = parseMetaYaml(FULL_META);
    expect(meta.identifiers).toEqual({
      domain_registrar_account: 'GD-12345678',
      uscis_receipt: 'MSC-123-456-7890',
    });
  });

  it('extracts external_paths as list', () => {
    const meta = parseMetaYaml(FULL_META);
    expect(meta.externalPaths).toEqual([
      '~/Desktop/website-redesign',
      '~/Desktop/design-assets',
    ]);
  });

  it('extracts area_id as scalar', () => {
    const meta = parseMetaYaml(FULL_META);
    expect(meta.areaId).toBe('area_def456');
  });

  it('returns null for missing map fields', () => {
    const minimal = `id: proj_min\nname: Minimal\nslug: minimal\nstatus: active\n`;
    const meta = parseMetaYaml(minimal);
    expect(meta.integrations).toBeNull();
    expect(meta.identifiers).toBeNull();
    expect(meta.areaId).toBeNull();
  });

  it('returns empty array for missing list fields', () => {
    const minimal = `id: proj_min\nname: Minimal\nslug: minimal\nstatus: active\n`;
    const meta = parseMetaYaml(minimal);
    expect(meta.externalPaths).toEqual([]);
  });

  it('handles map values with colons (URLs)', () => {
    const yaml = `integrations:\n  figma: https://figma.com/file/abc?node-id=123:456\n`;
    const meta = parseMetaYaml(yaml);
    expect(meta.integrations).toEqual({
      figma: 'https://figma.com/file/abc?node-id=123:456',
    });
  });

  it('handles empty map block (field present, no entries)', () => {
    const yaml = `integrations:\nname: foo\nstatus: active\n`;
    const meta = parseMetaYaml(yaml);
    expect(meta.integrations).toBeNull();
  });

  it('preserves all existing fields alongside new ones', () => {
    const meta = parseMetaYaml(FULL_META);
    expect(meta.id).toBe('proj_abc123');
    expect(meta.name).toBe('Website Redesign');
    expect(meta.slug).toBe('website-redesign');
    expect(meta.status).toBe('active');
    expect(meta.priority).toBe('high');
    expect(meta.deadline).toBe('2026-03-15');
    expect(meta.updatedAt).toBe('2026-02-01');
    expect(meta.reviewCadence).toBeNull();
    expect(meta.tags).toEqual(['web', 'design']);
  });
});
