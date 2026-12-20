/**
 * PARA Entity Enrichment Sync Tests
 * Verifies that enrichment fields (Phase 2+3) flow through Zod schemas
 * and produce correct SQL column values in upsert logic.
 *
 * Tests the updated schemas and upsert SQL generation for:
 * - ProjectExtraSchema (7 new fields)
 * - AreaExtraSchema (4 new fields)
 * - ResourceExtraSchema (new schema, 4 fields)
 * - Schema dispatch chain (resource case added)
 * - SQL column coverage for INSERT/UPDATE
 *
 * Test ID Convention: PARA-ENR-{SEQ}
 */

import { describe, it, expect } from 'vitest';
import { z } from 'zod';

// =============================================================================
// Schema Definitions (must match the UPDATED validation layer in useParaSync)
// We re-define them here to test independently, then verify parity with source.
// =============================================================================

const safeString = z.union([z.string(), z.number(), z.boolean()]).transform(String).optional();

// Updated ProjectExtraSchema with Phase 2 enrichment fields
const ProjectExtraSchema = z.object({
  priority: z.enum(['low', 'medium', 'high', 'urgent']).optional(),
  deadline: safeString,
  area_id: safeString,
  tags: z.array(z.string()).optional(),
  slug: z.string().optional(),
  stakeholders: z.array(z.union([z.string(), z.object({}).passthrough()])).optional(),
  // Phase 2 enrichment
  description: z.string().optional(),
  owner: z.string().optional(),
  goal: z.string().optional(),
  start_date: safeString,
  estimated_completion: safeString,
  progress: z.number().optional(),
  heartbeat_cadence: z.string().optional(),
}).passthrough();

// Updated AreaExtraSchema with Phase 3 enrichment fields
const AreaExtraSchema = z.object({
  slug: z.string().optional(),
  review_cadence: z.string().optional(),
  tags: z.array(z.string()).optional(),
  // Phase 3 enrichment
  description: z.string().optional(),
  responsibility: z.string().optional(),
  goals: z.array(z.string()).optional(),
  heartbeat_cadence: z.string().optional(),
}).passthrough();

// NEW ResourceExtraSchema
const ResourceExtraSchema = z.object({
  category: z.string().optional(),
  related_projects: z.array(z.string()).optional(),
  related_areas: z.array(z.string()).optional(),
  tags: z.array(z.string()).optional(),
  // Phase 3 enrichment
  description: z.string().optional(),
  type: z.string().optional(),
  source_url: z.string().optional(),
}).passthrough();

// =============================================================================
// Tests: Schema Validation
// =============================================================================

describe('PARA Enrichment: Schema Validation', () => {

  // ===========================================================================
  // ProjectExtraSchema - Phase 2 enrichment fields
  // ===========================================================================

  describe('ProjectExtraSchema enrichment fields', () => {
    it('PARA-ENR-001: parses all Phase 2 enrichment fields', () => {
      const input = {
        priority: 'high',
        deadline: '2026-06-30',
        area_id: 'area_business',
        tags: ['web', 'frontend'],
        slug: 'website-redesign',
        stakeholders: ['Sid'],
        // Phase 2 fields
        description: 'Redesign the company website',
        owner: 'sid',
        goal: 'Launch new site by Q2',
        start_date: '2026-01-15',
        estimated_completion: '2026-06-30',
        progress: 35,
        heartbeat_cadence: 'weekly',
      };
      const result = ProjectExtraSchema.safeParse(input);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.description).toBe('Redesign the company website');
        expect(result.data.owner).toBe('sid');
        expect(result.data.goal).toBe('Launch new site by Q2');
        expect(result.data.start_date).toBe('2026-01-15');
        expect(result.data.estimated_completion).toBe('2026-06-30');
        expect(result.data.progress).toBe(35);
        expect(result.data.heartbeat_cadence).toBe('weekly');
      }
    });

    it('PARA-ENR-002: numeric start_date coerced to string via safeString', () => {
      const input = { start_date: 20260115 };
      const result = ProjectExtraSchema.safeParse(input);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.start_date).toBe('20260115');
      }
    });

    it('PARA-ENR-003: progress accepts zero', () => {
      const input = { progress: 0 };
      const result = ProjectExtraSchema.safeParse(input);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.progress).toBe(0);
      }
    });

    it('PARA-ENR-004: all enrichment fields are optional', () => {
      const input = { priority: 'low' };
      const result = ProjectExtraSchema.safeParse(input);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.description).toBeUndefined();
        expect(result.data.owner).toBeUndefined();
        expect(result.data.goal).toBeUndefined();
        expect(result.data.start_date).toBeUndefined();
        expect(result.data.estimated_completion).toBeUndefined();
        expect(result.data.progress).toBeUndefined();
        expect(result.data.heartbeat_cadence).toBeUndefined();
      }
    });
  });

  // ===========================================================================
  // AreaExtraSchema - Phase 3 enrichment fields
  // ===========================================================================

  describe('AreaExtraSchema enrichment fields', () => {
    it('PARA-ENR-005: parses all Phase 3 enrichment fields', () => {
      const input = {
        slug: 'health',
        review_cadence: 'monthly',
        tags: ['wellness'],
        // Phase 3 fields
        description: 'Physical and mental health maintenance',
        responsibility: 'Track fitness goals and health metrics',
        goals: ['Run 5K by March', 'Daily meditation'],
        heartbeat_cadence: 'biweekly',
      };
      const result = AreaExtraSchema.safeParse(input);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.description).toBe('Physical and mental health maintenance');
        expect(result.data.responsibility).toBe('Track fitness goals and health metrics');
        expect(result.data.goals).toEqual(['Run 5K by March', 'Daily meditation']);
        expect(result.data.heartbeat_cadence).toBe('biweekly');
      }
    });

    it('PARA-ENR-006: empty goals array accepted', () => {
      const input = { goals: [] };
      const result = AreaExtraSchema.safeParse(input);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.goals).toEqual([]);
      }
    });

    it('PARA-ENR-007: all enrichment fields are optional', () => {
      const input = { slug: 'finances' };
      const result = AreaExtraSchema.safeParse(input);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.description).toBeUndefined();
        expect(result.data.responsibility).toBeUndefined();
        expect(result.data.goals).toBeUndefined();
        expect(result.data.heartbeat_cadence).toBeUndefined();
      }
    });
  });

  // ===========================================================================
  // ResourceExtraSchema - NEW schema
  // ===========================================================================

  describe('ResourceExtraSchema (new)', () => {
    it('PARA-ENR-008: parses all resource enrichment fields', () => {
      const input = {
        category: 'reference',
        related_projects: ['proj_abc'],
        related_areas: ['area_learning'],
        tags: ['typescript', 'patterns'],
        description: 'TypeScript design patterns reference',
        type: 'document',
        source_url: 'https://example.com/ts-patterns',
      };
      const result = ResourceExtraSchema.safeParse(input);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.description).toBe('TypeScript design patterns reference');
        expect(result.data.type).toBe('document');
        expect(result.data.source_url).toBe('https://example.com/ts-patterns');
        expect(result.data.category).toBe('reference');
        expect(result.data.related_projects).toEqual(['proj_abc']);
        expect(result.data.related_areas).toEqual(['area_learning']);
        expect(result.data.tags).toEqual(['typescript', 'patterns']);
      }
    });

    it('PARA-ENR-009: all fields are optional', () => {
      const result = ResourceExtraSchema.safeParse({});
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.description).toBeUndefined();
        expect(result.data.type).toBeUndefined();
        expect(result.data.source_url).toBeUndefined();
      }
    });

    it('PARA-ENR-010: allows passthrough of unknown fields', () => {
      const input = { custom_metadata: { key: 'value' } };
      const result = ResourceExtraSchema.safeParse(input);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.custom_metadata).toEqual({ key: 'value' });
      }
    });
  });

  // ===========================================================================
  // Schema dispatch chain
  // ===========================================================================

  describe('Schema dispatch chain', () => {
    // Helper to simulate the dispatch chain from useParaSync
    function dispatchSchema(entityType: string, rawExtra: Record<string, unknown>) {
      const InboxExtraSchema = z.object({
        type: z.string().optional(),
        source: z.string().optional(),
        priority_score: z.number().optional(),
        target_project: safeString,
        target_area: safeString,
        content: z.string().optional(),
        tags: z.array(z.string()).optional(),
      }).passthrough();

      const ContactExtraSchema = z.object({
        type: z.string().optional(),
        email: z.string().optional(),
        relationship: z.string().optional(),
        projects: z.array(z.string()).optional(),
        tags: z.array(z.string()).optional(),
      }).passthrough();

      const extraResult = entityType === 'project' ? ProjectExtraSchema.safeParse(rawExtra)
        : entityType === 'area' ? AreaExtraSchema.safeParse(rawExtra)
        : entityType === 'resource' ? ResourceExtraSchema.safeParse(rawExtra)
        : entityType === 'inbox' ? InboxExtraSchema.safeParse(rawExtra)
        : entityType === 'contact' ? ContactExtraSchema.safeParse(rawExtra)
        : { success: true as const, data: rawExtra };

      return extraResult;
    }

    it('PARA-ENR-011: resource type dispatches to ResourceExtraSchema', () => {
      const result = dispatchSchema('resource', {
        type: 'bookmark',
        source_url: 'https://example.com',
        description: 'A useful bookmark',
      });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.type).toBe('bookmark');
        expect(result.data.source_url).toBe('https://example.com');
        expect(result.data.description).toBe('A useful bookmark');
      }
    });

    it('PARA-ENR-012: project dispatch includes enrichment fields', () => {
      const result = dispatchSchema('project', {
        priority: 'high',
        owner: 'sid',
        goal: 'Ship v2',
        progress: 80,
      });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.owner).toBe('sid');
        expect(result.data.goal).toBe('Ship v2');
        expect(result.data.progress).toBe(80);
      }
    });

    it('PARA-ENR-013: area dispatch includes enrichment fields', () => {
      const result = dispatchSchema('area', {
        responsibility: 'Maintain fitness routine',
        goals: ['Run 10K', 'Yoga 3x/week'],
        heartbeat_cadence: 'weekly',
      });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.responsibility).toBe('Maintain fitness routine');
        expect(result.data.goals).toEqual(['Run 10K', 'Yoga 3x/week']);
        expect(result.data.heartbeat_cadence).toBe('weekly');
      }
    });
  });
});

// =============================================================================
// Tests: Upsert SQL Column Coverage
// =============================================================================

describe('PARA Enrichment: SQL Column Coverage', () => {

  // These tests read the actual source file to verify column coverage.
  // We import the file as text and check the SQL strings.

  describe('Project upsert SQL', () => {
    it('PARA-ENR-014: project INSERT includes all enrichment columns', async () => {
      const source = await import('fs').then(fs =>
        fs.readFileSync(`${process.cwd()}/src/hooks/useParaSync.ts`, 'utf-8')
      );

      // Find the project INSERT statement
      const projectInsertMatch = source.match(/INSERT INTO \$\{tableName\}.*?project.*?\)/s);
      // Alternative: look for the project block
      const projectBlock = source.slice(
        source.indexOf("if (entityType === 'project')"),
        source.indexOf("} else if (entityType === 'area')")
      );

      // All enrichment columns must be in the INSERT
      expect(projectBlock).toContain('description');
      expect(projectBlock).toContain('tags');
      expect(projectBlock).toContain('owner');
      expect(projectBlock).toContain('goal');
      expect(projectBlock).toContain('start_date');
      expect(projectBlock).toContain('estimated_completion');
      expect(projectBlock).toContain('progress');
      expect(projectBlock).toContain('heartbeat_cadence');
    });

    it('PARA-ENR-015: project ON CONFLICT updates enrichment columns', async () => {
      const source = await import('fs').then(fs =>
        fs.readFileSync(`${process.cwd()}/src/hooks/useParaSync.ts`, 'utf-8')
      );

      const projectBlock = source.slice(
        source.indexOf("if (entityType === 'project')"),
        source.indexOf("} else if (entityType === 'area')")
      );

      // ON CONFLICT UPDATE must include all enrichment columns
      expect(projectBlock).toContain('description = excluded.description');
      expect(projectBlock).toContain('tags = excluded.tags');
      expect(projectBlock).toContain('owner = excluded.owner');
      expect(projectBlock).toContain('goal = excluded.goal');
      expect(projectBlock).toContain('start_date = excluded.start_date');
      expect(projectBlock).toContain('estimated_completion = excluded.estimated_completion');
      expect(projectBlock).toContain('progress = excluded.progress');
      expect(projectBlock).toContain('heartbeat_cadence = excluded.heartbeat_cadence');
    });

    it('PARA-ENR-016: project metadata does NOT contain tags (promoted out)', async () => {
      const source = await import('fs').then(fs =>
        fs.readFileSync(`${process.cwd()}/src/hooks/useParaSync.ts`, 'utf-8')
      );

      const projectBlock = source.slice(
        source.indexOf("if (entityType === 'project')"),
        source.indexOf("} else if (entityType === 'area')")
      );

      // Find the metadata JSON.stringify block for projects
      const metadataMatch = projectBlock.match(/const metadata = JSON\.stringify\(\{[\s\S]*?\}\)/);
      expect(metadataMatch).not.toBeNull();
      const metadataStr = metadataMatch![0];

      // tags should NOT be in the metadata object (promoted to own column)
      expect(metadataStr).not.toContain('tags:');
      // stakeholders and slug should still be there
      expect(metadataStr).toContain('stakeholders');
      expect(metadataStr).toContain('slug');
    });
  });

  describe('Area upsert SQL', () => {
    it('PARA-ENR-017: area INSERT includes all enrichment columns', async () => {
      const source = await import('fs').then(fs =>
        fs.readFileSync(`${process.cwd()}/src/hooks/useParaSync.ts`, 'utf-8')
      );

      const areaBlock = source.slice(
        source.indexOf("} else if (entityType === 'area')"),
        source.indexOf("} else if (entityType === 'resource')")
      );

      expect(areaBlock).toContain('description');
      expect(areaBlock).toContain('tags');
      expect(areaBlock).toContain('responsibility');
      expect(areaBlock).toContain('goals');
      expect(areaBlock).toContain('heartbeat_cadence');
    });

    it('PARA-ENR-018: area ON CONFLICT updates enrichment columns', async () => {
      const source = await import('fs').then(fs =>
        fs.readFileSync(`${process.cwd()}/src/hooks/useParaSync.ts`, 'utf-8')
      );

      const areaBlock = source.slice(
        source.indexOf("} else if (entityType === 'area')"),
        source.indexOf("} else if (entityType === 'resource')")
      );

      expect(areaBlock).toContain('description = excluded.description');
      expect(areaBlock).toContain('tags = excluded.tags');
      expect(areaBlock).toContain('responsibility = excluded.responsibility');
      expect(areaBlock).toContain('goals = excluded.goals');
      expect(areaBlock).toContain('heartbeat_cadence = excluded.heartbeat_cadence');
    });

    it('PARA-ENR-019: area metadata does NOT contain tags (promoted out)', async () => {
      const source = await import('fs').then(fs =>
        fs.readFileSync(`${process.cwd()}/src/hooks/useParaSync.ts`, 'utf-8')
      );

      const areaBlock = source.slice(
        source.indexOf("} else if (entityType === 'area')"),
        source.indexOf("} else if (entityType === 'resource')")
      );

      const metadataMatch = areaBlock.match(/const metadata = JSON\.stringify\(\{[\s\S]*?\}\)/);
      expect(metadataMatch).not.toBeNull();
      const metadataStr = metadataMatch![0];

      expect(metadataStr).not.toContain('tags:');
      expect(metadataStr).toContain('slug');
    });
  });

  describe('Resource upsert SQL', () => {
    it('PARA-ENR-020: resource INSERT includes enrichment columns', async () => {
      const source = await import('fs').then(fs =>
        fs.readFileSync(`${process.cwd()}/src/hooks/useParaSync.ts`, 'utf-8')
      );

      const resourceBlock = source.slice(
        source.indexOf("} else if (entityType === 'resource')"),
        source.indexOf("} else if (entityType === 'inbox')")
      );

      expect(resourceBlock).toContain('description');
      expect(resourceBlock).toContain('tags');
      // 'type' column for resources
      expect(resourceBlock).toMatch(/['\s,]type['\s,]/);
      expect(resourceBlock).toContain('source_url');
    });

    it('PARA-ENR-021: resource ON CONFLICT updates enrichment columns', async () => {
      const source = await import('fs').then(fs =>
        fs.readFileSync(`${process.cwd()}/src/hooks/useParaSync.ts`, 'utf-8')
      );

      const resourceBlock = source.slice(
        source.indexOf("} else if (entityType === 'resource')"),
        source.indexOf("} else if (entityType === 'inbox')")
      );

      expect(resourceBlock).toContain('description = excluded.description');
      expect(resourceBlock).toContain('tags = excluded.tags');
      expect(resourceBlock).toContain('type = excluded.type');
      expect(resourceBlock).toContain('source_url = excluded.source_url');
    });

    it('PARA-ENR-022: resource metadata does NOT contain tags (promoted out)', async () => {
      const source = await import('fs').then(fs =>
        fs.readFileSync(`${process.cwd()}/src/hooks/useParaSync.ts`, 'utf-8')
      );

      const resourceBlock = source.slice(
        source.indexOf("} else if (entityType === 'resource')"),
        source.indexOf("} else if (entityType === 'inbox')")
      );

      const metadataMatch = resourceBlock.match(/const metadata = JSON\.stringify\(\{[\s\S]*?\}\)/);
      expect(metadataMatch).not.toBeNull();
      const metadataStr = metadataMatch![0];

      // tags promoted out of metadata
      expect(metadataStr).not.toContain('tags:');
      // category, related_projects, related_areas should remain
      expect(metadataStr).toContain('category');
      expect(metadataStr).toContain('related_projects');
      expect(metadataStr).toContain('related_areas');
    });
  });

  describe('Schema parity with source', () => {
    it('PARA-ENR-023: source file contains ResourceExtraSchema', async () => {
      const source = await import('fs').then(fs =>
        fs.readFileSync(`${process.cwd()}/src/hooks/useParaSync.ts`, 'utf-8')
      );
      expect(source).toContain('ResourceExtraSchema');
    });

    it('PARA-ENR-024: dispatch chain includes resource case', async () => {
      const source = await import('fs').then(fs =>
        fs.readFileSync(`${process.cwd()}/src/hooks/useParaSync.ts`, 'utf-8')
      );
      // The dispatch chain should have resource BEFORE inbox
      const dispatchBlock = source.slice(
        source.indexOf('const extraResult'),
        source.indexOf('if (!extraResult.success)')
      );
      expect(dispatchBlock).toContain("entityType === 'resource'");
      expect(dispatchBlock).toContain('ResourceExtraSchema');

      // Resource should come before inbox in the chain
      const resourceIdx = dispatchBlock.indexOf("entityType === 'resource'");
      const inboxIdx = dispatchBlock.indexOf("entityType === 'inbox'");
      expect(resourceIdx).toBeLessThan(inboxIdx);
    });

    it('PARA-ENR-025: project description extracted with entity.description fallback', async () => {
      const source = await import('fs').then(fs =>
        fs.readFileSync(`${process.cwd()}/src/hooks/useParaSync.ts`, 'utf-8')
      );

      const projectBlock = source.slice(
        source.indexOf("if (entityType === 'project')"),
        source.indexOf("} else if (entityType === 'area')")
      );

      // description should use entity.description ?? validExtra.description pattern
      expect(projectBlock).toMatch(/entity\.description.*validExtra\.description/s);
    });
  });
});
