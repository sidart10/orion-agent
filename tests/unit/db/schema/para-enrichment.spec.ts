/**
 * Tests for PARA Entity Enrichment Drizzle Schema Columns
 *
 * Verifies that the new enrichment columns exist on paraProjects,
 * paraAreas, and paraResources, and that the inferred types include them.
 */
import { describe, it, expect } from 'vitest';
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core';

import {
  paraProjects,
  paraAreas,
  paraResources,
  type ParaProject,
  type ParaArea,
  type ParaResource,
} from '@/db/schema/para';

function getColumnName(column: SQLiteColumn): string {
  return column.name;
}

// =============================================================================
// paraProjects enrichment columns
// =============================================================================

describe('paraProjects enrichment columns', () => {
  it('should have description column (text, optional)', () => {
    expect(paraProjects.description).toBeDefined();
    expect(getColumnName(paraProjects.description)).toBe('description');
    expect(paraProjects.description.notNull).toBe(false);
  });

  it('should have tags column (text, optional)', () => {
    expect(paraProjects.tags).toBeDefined();
    expect(getColumnName(paraProjects.tags)).toBe('tags');
    expect(paraProjects.tags.notNull).toBe(false);
  });

  it('should have owner column (text, optional)', () => {
    expect(paraProjects.owner).toBeDefined();
    expect(getColumnName(paraProjects.owner)).toBe('owner');
    expect(paraProjects.owner.notNull).toBe(false);
  });

  it('should have goal column (text, optional)', () => {
    expect(paraProjects.goal).toBeDefined();
    expect(getColumnName(paraProjects.goal)).toBe('goal');
    expect(paraProjects.goal.notNull).toBe(false);
  });

  it('should have startDate column (text, optional)', () => {
    expect(paraProjects.startDate).toBeDefined();
    expect(getColumnName(paraProjects.startDate)).toBe('start_date');
    expect(paraProjects.startDate.notNull).toBe(false);
  });

  it('should have estimatedCompletion column (text, optional)', () => {
    expect(paraProjects.estimatedCompletion).toBeDefined();
    expect(getColumnName(paraProjects.estimatedCompletion)).toBe('estimated_completion');
    expect(paraProjects.estimatedCompletion.notNull).toBe(false);
  });

  it('should have progress column (integer, optional)', () => {
    expect(paraProjects.progress).toBeDefined();
    expect(getColumnName(paraProjects.progress)).toBe('progress');
    expect(paraProjects.progress.notNull).toBe(false);
  });

  it('should include enrichment columns in ParaProject type', () => {
    const project: ParaProject = {
      id: 'proj_enrich_test',
      name: 'Enriched Project',
      status: 'active',
      priority: 'high',
      deadline: null,
      areaId: null,
      path: '/Projects/enriched',
      metadata: null,
      createdAt: '2026-02-25T00:00:00Z',
      updatedAt: '2026-02-25T00:00:00Z',
      heartbeatCadence: null,
      fileMtime: null,
      syncedAt: null,
      // Enrichment columns
      description: 'A test enriched project',
      tags: 'test,enrichment',
      owner: 'sid',
      goal: 'Validate enrichment schema',
      startDate: '2026-02-25',
      estimatedCompletion: '2026-03-01',
      progress: 42,
      externalPath: null,
      externalType: null,
      kind: null,
    };
    expect(project.description).toBe('A test enriched project');
    expect(project.progress).toBe(42);
  });
});

// =============================================================================
// paraAreas enrichment columns
// =============================================================================

describe('paraAreas enrichment columns', () => {
  it('should have description column (text, optional)', () => {
    expect(paraAreas.description).toBeDefined();
    expect(getColumnName(paraAreas.description)).toBe('description');
    expect(paraAreas.description.notNull).toBe(false);
  });

  it('should have tags column (text, optional)', () => {
    expect(paraAreas.tags).toBeDefined();
    expect(getColumnName(paraAreas.tags)).toBe('tags');
    expect(paraAreas.tags.notNull).toBe(false);
  });

  it('should have responsibility column (text, optional)', () => {
    expect(paraAreas.responsibility).toBeDefined();
    expect(getColumnName(paraAreas.responsibility)).toBe('responsibility');
    expect(paraAreas.responsibility.notNull).toBe(false);
  });

  it('should have goals column (text, optional)', () => {
    expect(paraAreas.goals).toBeDefined();
    expect(getColumnName(paraAreas.goals)).toBe('goals');
    expect(paraAreas.goals.notNull).toBe(false);
  });

  it('should include enrichment columns in ParaArea type', () => {
    const area: ParaArea = {
      id: 'area_enrich_test',
      name: 'Enriched Area',
      status: 'active',
      reviewCadence: 'weekly',
      path: '/Areas/enriched',
      metadata: null,
      createdAt: '2026-02-25T00:00:00Z',
      updatedAt: '2026-02-25T00:00:00Z',
      heartbeatCadence: null,
      fileMtime: null,
      syncedAt: null,
      // Enrichment columns
      description: 'An enriched area',
      tags: 'area,enrichment',
      responsibility: 'Testing enrichment',
      goals: 'Ensure schema correctness',
    };
    expect(area.description).toBe('An enriched area');
    expect(area.responsibility).toBe('Testing enrichment');
  });
});

// =============================================================================
// paraResources enrichment columns
// =============================================================================

describe('paraResources enrichment columns', () => {
  it('should have description column (text, optional)', () => {
    expect(paraResources.description).toBeDefined();
    expect(getColumnName(paraResources.description)).toBe('description');
    expect(paraResources.description.notNull).toBe(false);
  });

  it('should have tags column (text, optional)', () => {
    expect(paraResources.tags).toBeDefined();
    expect(getColumnName(paraResources.tags)).toBe('tags');
    expect(paraResources.tags.notNull).toBe(false);
  });

  it('should have type column (text, optional, no $type constraint)', () => {
    expect(paraResources.type).toBeDefined();
    expect(getColumnName(paraResources.type)).toBe('type');
    expect(paraResources.type.notNull).toBe(false);
  });

  it('should have sourceUrl column (text, optional)', () => {
    expect(paraResources.sourceUrl).toBeDefined();
    expect(getColumnName(paraResources.sourceUrl)).toBe('source_url');
    expect(paraResources.sourceUrl.notNull).toBe(false);
  });

  it('should include enrichment columns in ParaResource type', () => {
    const resource: ParaResource = {
      id: 'res_enrich_test',
      name: 'Enriched Resource',
      status: 'active',
      category: 'testing',
      path: '/Resources/enriched',
      metadata: null,
      createdAt: '2026-02-25T00:00:00Z',
      updatedAt: '2026-02-25T00:00:00Z',
      fileMtime: null,
      syncedAt: null,
      // Enrichment columns
      description: 'An enriched resource',
      tags: 'resource,enrichment',
      type: 'article',
      sourceUrl: 'https://example.com/article',
    };
    expect(resource.description).toBe('An enriched resource');
    expect(resource.sourceUrl).toBe('https://example.com/article');
  });
});
