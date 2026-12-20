/**
 * Tests for project `kind` field — Plan I Phase 1
 *
 * Validates:
 * - CLAUDE.md template selection per kind
 * - Default/fallback behavior for null kind
 * - buildMetaYaml includes kind
 */
import { describe, it, expect, beforeAll } from 'vitest';

let operations: any;

beforeAll(async () => {
  operations = await import('../../../../src-tauri/sidecar/para/operations.mjs');
});

describe('scaffoldClaudeMd — kind-aware templates', () => {
  const kinds = ['software', 'writing', 'business', 'learning', 'creative', 'event', 'research', 'general'] as const;

  it('returns different CLAUDE.md content for each kind', () => {
    const templates = new Set<string>();
    for (const kind of kinds) {
      const result = operations.scaffoldClaudeMd('project', 'Test Project', { kind });
      templates.add(result);
      expect(result).toContain('# Test Project');
      expect(result).toContain('## Goal');
    }
    // Each kind should produce unique content
    expect(templates.size).toBe(kinds.length);
  });

  it('software kind includes Tech Stack section', () => {
    const result = operations.scaffoldClaudeMd('project', 'My App', { kind: 'software' });
    expect(result).toContain('## Tech Stack');
    expect(result).toContain('## Architecture');
    expect(result).toContain('## Key Files');
  });

  it('writing kind includes Genre & Audience section', () => {
    const result = operations.scaffoldClaudeMd('project', 'My Book', { kind: 'writing' });
    expect(result).toContain('## Genre & Audience');
    expect(result).toContain('## Structure');
    expect(result).toContain('## Voice & Style');
    expect(result).not.toContain('## Tech Stack');
  });

  it('business kind includes Market section', () => {
    const result = operations.scaffoldClaudeMd('project', 'My Startup', { kind: 'business' });
    expect(result).toContain('## Market');
    expect(result).toContain('## Revenue Model');
    expect(result).toContain('## Key Metrics');
  });

  it('learning kind includes Curriculum section', () => {
    const result = operations.scaffoldClaudeMd('project', 'Learn Rust', { kind: 'learning' });
    expect(result).toContain('## Prerequisites');
    expect(result).toContain('## Curriculum');
    expect(result).toContain('## Assessment Criteria');
  });

  it('creative kind includes Medium & Tools section', () => {
    const result = operations.scaffoldClaudeMd('project', 'Art Series', { kind: 'creative' });
    expect(result).toContain('## Medium & Tools');
    expect(result).toContain('## Style References');
    expect(result).toContain('## Production Pipeline');
  });

  it('event kind includes Date & Location section', () => {
    const result = operations.scaffoldClaudeMd('project', 'Conference 2026', { kind: 'event' });
    expect(result).toContain('## Date & Location');
    expect(result).toContain('## Timeline');
    expect(result).toContain('## Budget');
    expect(result).toContain('## Guest Management');
  });

  it('research kind includes Research Question section', () => {
    const result = operations.scaffoldClaudeMd('project', 'ML Study', { kind: 'research' });
    expect(result).toContain('## Research Question');
    expect(result).toContain('## Methodology');
    expect(result).toContain('## Literature');
  });

  it('general kind uses minimal template', () => {
    const result = operations.scaffoldClaudeMd('project', 'Misc', { kind: 'general' });
    expect(result).toContain('## Key Information');
    expect(result).not.toContain('## Tech Stack');
    expect(result).not.toContain('## Genre & Audience');
  });

  it('null kind defaults to general template', () => {
    const result = operations.scaffoldClaudeMd('project', 'No Kind', {});
    const generalResult = operations.scaffoldClaudeMd('project', 'No Kind', { kind: 'general' });
    expect(result).toBe(generalResult);
  });

  it('includes goal from metadata when provided', () => {
    const result = operations.scaffoldClaudeMd('project', 'With Goal', { kind: 'software', goal: 'Build a CLI tool' });
    expect(result).toContain('Build a CLI tool');
  });

  it('area and resource types are not affected by kind', () => {
    const areaResult = operations.scaffoldClaudeMd('area', 'Health', { kind: 'learning' });
    expect(areaResult).toContain('## Responsibility');
    expect(areaResult).not.toContain('## Curriculum');

    const resourceResult = operations.scaffoldClaudeMd('resource', 'Notes', { kind: 'writing' });
    expect(resourceResult).toContain('## Purpose');
    expect(resourceResult).not.toContain('## Genre & Audience');
  });
});

describe('buildMetaYaml — kind field', () => {
  it('includes kind in project YAML when provided', () => {
    const yaml = operations.buildMetaYaml('project', {
      id: 'proj_test',
      name: 'Test',
      slug: 'test',
      kind: 'writing',
    });
    expect(yaml).toContain('kind: writing');
  });

  it('omits kind when not provided', () => {
    const yaml = operations.buildMetaYaml('project', {
      id: 'proj_test',
      name: 'Test',
      slug: 'test',
    });
    expect(yaml).not.toContain('kind:');
  });

  it('does not include kind for area type', () => {
    const yaml = operations.buildMetaYaml('area', {
      id: 'area_test',
      name: 'Test Area',
      slug: 'test-area',
      kind: 'learning',
    });
    expect(yaml).not.toContain('kind:');
  });
});
