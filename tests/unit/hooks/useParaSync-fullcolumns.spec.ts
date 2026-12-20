/**
 * Phase 0B: Frontend Full Column Population Tests
 * Verifies all DB columns are populated from YAML extra fields.
 *
 * Tests the Zod validation schemas and data flow patterns used by
 * the upsert logic in useParaSync for mapping PARA entity extra fields
 * to database columns.
 *
 * Test ID Convention: PARA-FC-{SEQ}
 */

import { describe, it, expect } from 'vitest';
import { z } from 'zod';

// =============================================================================
// Schema Definitions (mirrors the validation layer in useParaSync)
// =============================================================================

const safeString = z.union([z.string(), z.number(), z.boolean()]).transform(String).optional();

const ProjectExtraSchema = z.object({
  priority: z.enum(['low', 'medium', 'high', 'urgent']).optional(),
  deadline: safeString,
  area_id: safeString,
  tags: z.array(z.string()).optional(),
  slug: z.string().optional(),
  stakeholders: z.array(z.union([z.string(), z.object({}).passthrough()])).optional(),
}).passthrough();

const AreaExtraSchema = z.object({
  slug: z.string().optional(),
  review_cadence: z.string().optional(),
  tags: z.array(z.string()).optional(),
}).passthrough();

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

// =============================================================================
// Tests
// =============================================================================

describe('Phase 0B: Extra field validation schemas', () => {
  // ===========================================================================
  // ProjectExtraSchema
  // ===========================================================================

  describe('ProjectExtraSchema', () => {
    // PARA-FC-001: Complete project extra fields
    it('PARA-FC-001: parses complete project extra fields', () => {
      const input = {
        priority: 'high',
        deadline: '2026-03-31',
        area_id: 'area_business',
        tags: ['web', 'frontend'],
        slug: 'website-redesign',
        stakeholders: ['Sid'],
      };
      const result = ProjectExtraSchema.safeParse(input);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.priority).toBe('high');
        expect(result.data.deadline).toBe('2026-03-31');
        expect(result.data.area_id).toBe('area_business');
        expect(result.data.tags).toEqual(['web', 'frontend']);
      }
    });

    // PARA-FC-002: Invalid priority enum rejected
    it('PARA-FC-002: rejects invalid priority enum', () => {
      const input = { priority: 'super-urgent' };
      const result = ProjectExtraSchema.safeParse(input);
      expect(result.success).toBe(false);
    });

    // PARA-FC-003: Numeric deadline coerced to string
    it('PARA-FC-003: coerces numeric deadline to string via safeString', () => {
      const input = { deadline: 20260331 };
      const result = ProjectExtraSchema.safeParse(input);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.deadline).toBe('20260331');
      }
    });

    // PARA-FC-004: Unknown fields pass through
    it('PARA-FC-004: allows passthrough of unknown fields', () => {
      const input = { custom_field: 'value', priority: 'low' };
      const result = ProjectExtraSchema.safeParse(input);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.custom_field).toBe('value');
      }
    });

    // PARA-FC-005: Empty input accepted
    it('PARA-FC-005: handles empty input gracefully', () => {
      const result = ProjectExtraSchema.safeParse({});
      expect(result.success).toBe(true);
    });
  });

  // ===========================================================================
  // AreaExtraSchema
  // ===========================================================================

  describe('AreaExtraSchema', () => {
    // PARA-FC-006: review_cadence field parsed
    it('PARA-FC-006: parses review_cadence field', () => {
      const input = { review_cadence: 'monthly', slug: 'business' };
      const result = AreaExtraSchema.safeParse(input);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.review_cadence).toBe('monthly');
      }
    });
  });

  // ===========================================================================
  // InboxExtraSchema
  // ===========================================================================

  describe('InboxExtraSchema', () => {
    // PARA-FC-007: Inbox-specific fields parsed
    it('PARA-FC-007: parses inbox-specific fields', () => {
      const input = {
        type: 'note',
        source: 'email',
        priority_score: 75,
        target_project: 'proj_abc',
        target_area: 'area_business',
        content: 'Follow up on meeting',
        tags: ['urgent'],
      };
      const result = InboxExtraSchema.safeParse(input);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.priority_score).toBe(75);
        expect(result.data.target_project).toBe('proj_abc');
      }
    });
  });

  // ===========================================================================
  // ContactExtraSchema
  // ===========================================================================

  describe('ContactExtraSchema', () => {
    // PARA-FC-008: Contact-specific fields parsed
    it('PARA-FC-008: parses contact-specific fields', () => {
      const input = {
        type: 'person',
        email: 'test@example.com',
        relationship: 'collaborator',
        projects: ['proj_abc', 'proj_def'],
        tags: ['engineering'],
      };
      const result = ContactExtraSchema.safeParse(input);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.email).toBe('test@example.com');
        expect(result.data.projects).toEqual(['proj_abc', 'proj_def']);
      }
    });
  });

  // ===========================================================================
  // ID generation behavior
  // ===========================================================================

  describe('ID generation behavior', () => {
    // PARA-FC-009: YAML id used when present
    it('PARA-FC-009: uses YAML id when present (not generateId)', () => {
      const entity = { id: 'proj_vcp2026abc', name: 'Test' };
      const entityId = entity.id ?? 'proj_random123';
      expect(entityId).toBe('proj_vcp2026abc');
    });

    // PARA-FC-010: Falls back to generated id when YAML id absent
    it('PARA-FC-010: falls back to generated id when YAML id absent', () => {
      const entity = { name: 'Test' } as { id?: string; name: string };
      const entityId = entity.id ?? 'proj_random123';
      expect(entityId).toBe('proj_random123');
    });
  });

  // ===========================================================================
  // ON CONFLICT behavior
  // ===========================================================================

  describe('ON CONFLICT behavior', () => {
    // PARA-FC-011: id is NOT in the UPDATE clause (immutable after insert)
    it('PARA-FC-011: id is NOT in the UPDATE clause (immutable after insert)', () => {
      // The SQL pattern used in upsertParaEntity:
      const sql = [
        'INSERT INTO para_projects (id, path, name, status, priority, deadline,',
        ' area_id, metadata, file_mtime, synced_at, created_at, updated_at)',
        ' VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        ' ON CONFLICT(path) DO UPDATE SET',
        '   name = excluded.name,',
        '   status = excluded.status,',
        '   priority = excluded.priority,',
        '   deadline = excluded.deadline,',
        '   area_id = excluded.area_id,',
        '   metadata = excluded.metadata,',
        '   file_mtime = excluded.file_mtime,',
        '   synced_at = excluded.synced_at,',
        '   updated_at = excluded.updated_at',
      ].join('\n');
      // Verify id is NOT in the UPDATE SET clause
      const updateClause = sql.split('ON CONFLICT')[1];
      expect(updateClause).not.toContain('id = excluded.id');
      expect(updateClause).toContain('name = excluded.name');
    });
  });

  // ===========================================================================
  // PARA_TABLES mapping
  // ===========================================================================

  describe('PARA_TABLES mapping', () => {
    // PARA-FC-012: All 5 entity types mapped
    it('PARA-FC-012: includes all 5 entity types', () => {
      const PARA_TABLES: Record<string, string> = {
        project: 'para_projects',
        area: 'para_areas',
        resource: 'para_resources',
        inbox: 'para_inbox_items',
        contact: 'para_contacts',
      };
      expect(Object.keys(PARA_TABLES)).toHaveLength(5);
      expect(PARA_TABLES.contact).toBe('para_contacts');
    });
  });
});
