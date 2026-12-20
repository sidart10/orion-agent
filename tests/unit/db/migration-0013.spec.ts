/**
 * Phase 2: Migration 0013 -- Junction Tables Tests
 *
 * Tests for the migration SQL schema structure, link/unlink operations,
 * and safe deletion helpers.
 *
 * Source: src/db/migrations/0013_add_para_relations_up.sql
 * Source: src/lib/para/queries.ts (link/unlink + canDeleteEntity + deleteEntityWithCleanup)
 *
 * Test ID Convention: MIG-0013-{SEQ}
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

vi.mock('@/db', () => ({
  db: {
    select: vi.fn(),
    execute: vi.fn(),
  },
}));

vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

import { db } from '@/db';
import {
  canDeleteEntity,
  deleteEntityWithCleanup,
  linkResourceToProject,
  unlinkResourceFromProject,
  linkResourceToArea,
  unlinkResourceFromArea,
} from '@/lib/para/queries';

const mockSelect = vi.mocked(db.select);
const mockExecute = vi.mocked(db.execute);

// =============================================================================
// Migration SQL Structure Tests
// =============================================================================

describe('Migration 0013: Junction Tables', () => {
  let migrationSql: string;

  beforeEach(() => {
    try {
      migrationSql = readFileSync(
        join(process.cwd(), 'src/db/migrations/0013_add_para_relations_up.sql'),
        'utf-8'
      );
    } catch {
      migrationSql = '';
    }
  });

  describe('Junction table structure', () => {
    it('MIG-0013-001: para_resource_projects has composite PK', () => {
      expect(migrationSql).toContain('PRIMARY KEY (resource_id, project_id)');
    });

    it('MIG-0013-002: para_resource_areas has composite PK', () => {
      expect(migrationSql).toContain('PRIMARY KEY (resource_id, area_id)');
    });

    it('MIG-0013-003: uses ON DELETE RESTRICT (not CASCADE)', () => {
      expect(migrationSql).toContain('ON DELETE RESTRICT');
      expect(migrationSql).not.toContain('ON DELETE CASCADE');
    });

    it('MIG-0013-004: uses ON UPDATE CASCADE', () => {
      expect(migrationSql).toContain('ON UPDATE CASCADE');
    });

    it('MIG-0013-005: has source column with yaml default', () => {
      expect(migrationSql).toContain("source TEXT NOT NULL DEFAULT 'yaml'");
    });

    it('MIG-0013-006: has last_synced_at for stale link cleanup', () => {
      expect(migrationSql).toContain('last_synced_at TEXT');
    });

    it('MIG-0013-007: creates resource indexes', () => {
      expect(migrationSql).toContain('idx_res_proj_resource');
      expect(migrationSql).toContain('idx_res_area_resource');
    });

    it('MIG-0013-008: creates FK target indexes', () => {
      expect(migrationSql).toContain('idx_res_proj_project');
      expect(migrationSql).toContain('idx_res_area_area');
    });

    it('MIG-0013-009: creates source indexes', () => {
      expect(migrationSql).toContain('idx_res_proj_source');
      expect(migrationSql).toContain('idx_res_area_source');
    });

    it('MIG-0013-010: uses IF NOT EXISTS for idempotent creation', () => {
      expect(migrationSql).toContain('CREATE TABLE IF NOT EXISTS para_resource_projects');
      expect(migrationSql).toContain('CREATE TABLE IF NOT EXISTS para_resource_areas');
    });

    it("MIG-0013-011: has created_at with datetime default", () => {
      expect(migrationSql).toContain("created_at TEXT NOT NULL DEFAULT (datetime('now'))");
    });

    it('MIG-0013-012: references correct parent tables', () => {
      expect(migrationSql).toContain('REFERENCES para_resources(id)');
      expect(migrationSql).toContain('REFERENCES para_projects(id)');
      expect(migrationSql).toContain('REFERENCES para_areas(id)');
    });
  });
});

// =============================================================================
// Link/Unlink Operations
// =============================================================================

describe('Link/Unlink Operations', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  describe('linkResourceToProject', () => {
    it('MIG-0013-020: inserts with explicit source', async () => {
      await linkResourceToProject('res_abc', 'proj_abc', 'yaml');
      expect(mockExecute).toHaveBeenCalledTimes(2);
      const [sql, params] = mockExecute.mock.calls[0];
      expect(sql).toContain('para_resource_projects');
      expect(sql).toContain('INSERT OR IGNORE');
      expect(params).toContain('res_abc');
      expect(params).toContain('proj_abc');
      expect(params).toContain('yaml');
      // Second write: structural memory_edges mirror (efd58f34e)
      const [edgeSql, edgeParams] = mockExecute.mock.calls[1] as [string, unknown[]];
      expect(edgeSql).toContain('INSERT INTO memory_edges');
      expect(edgeSql).toContain('ON CONFLICT(from_id, to_id, edge_type)');
      expect(edgeParams.slice(0, 4)).toEqual(['res_abc', 'proj_abc', 'uses', 'yaml_sync']);
    });

    it('MIG-0013-021: defaults source to user', async () => {
      await linkResourceToProject('res_abc', 'proj_abc');
      const [, params] = mockExecute.mock.calls[0];
      expect(params).toContain('user');
    });

    it('MIG-0013-022: uses INSERT OR IGNORE (idempotent)', async () => {
      await linkResourceToProject('res_abc', 'proj_abc');
      const [sql] = mockExecute.mock.calls[0];
      expect(sql).toContain('INSERT OR IGNORE');
    });

    it('MIG-0013-023: yaml source sets last_synced_at', async () => {
      await linkResourceToProject('res_abc', 'proj_abc', 'yaml');
      const [, params] = mockExecute.mock.calls[0] as [string, unknown[]];
      const lastSyncedAt = params[3];
      expect(lastSyncedAt).not.toBeNull();
      expect(typeof lastSyncedAt).toBe('string');
    });

    it('MIG-0013-024: user source sets last_synced_at to null', async () => {
      await linkResourceToProject('res_abc', 'proj_abc', 'user');
      const [, params] = mockExecute.mock.calls[0] as [string, unknown[]];
      expect(params[3]).toBeNull();
    });
  });

  describe('unlinkResourceFromProject', () => {
    it('MIG-0013-025: deletes junction row', async () => {
      await unlinkResourceFromProject('res_abc', 'proj_abc');
      expect(mockExecute).toHaveBeenCalledTimes(2);
      const [sql, params] = mockExecute.mock.calls[0];
      expect(sql).toContain('DELETE FROM para_resource_projects');
      expect(params).toContain('res_abc');
      expect(params).toContain('proj_abc');
      const [edgeSql, edgeParams] = mockExecute.mock.calls[1];
      expect(edgeSql).toContain('DELETE FROM memory_edges');
      expect(edgeParams).toEqual(['res_abc', 'proj_abc', 'uses']);
    });
  });

  describe('linkResourceToArea', () => {
    it('MIG-0013-026: inserts into para_resource_areas', async () => {
      await linkResourceToArea('res_abc', 'area_business');
      expect(mockExecute).toHaveBeenCalledTimes(2);
      const [sql, params] = mockExecute.mock.calls[0];
      expect(sql).toContain('para_resource_areas');
      expect(sql).toContain('INSERT OR IGNORE');
      expect(params).toContain('res_abc');
      expect(params).toContain('area_business');
      // Second write: structural memory_edges mirror; default 'user' source stays 'user'
      const [edgeSql, edgeParams] = mockExecute.mock.calls[1] as [string, unknown[]];
      expect(edgeSql).toContain('INSERT INTO memory_edges');
      expect(edgeParams.slice(0, 4)).toEqual(['res_abc', 'area_business', 'references', 'user']);
    });

    it('MIG-0013-027: defaults source to user', async () => {
      await linkResourceToArea('res_abc', 'area_business');
      const [, params] = mockExecute.mock.calls[0];
      expect(params).toContain('user');
    });

    it('MIG-0013-028: accepts explicit yaml source', async () => {
      await linkResourceToArea('res_abc', 'area_business', 'yaml');
      const [, params] = mockExecute.mock.calls[0];
      expect(params).toContain('yaml');
    });
  });

  describe('unlinkResourceFromArea', () => {
    it('MIG-0013-029: deletes from para_resource_areas', async () => {
      await unlinkResourceFromArea('res_abc', 'area_business');
      expect(mockExecute).toHaveBeenCalledTimes(2);
      const [sql, params] = mockExecute.mock.calls[0];
      expect(sql).toContain('DELETE FROM para_resource_areas');
      expect(params).toContain('res_abc');
      expect(params).toContain('area_business');
      const [edgeSql, edgeParams] = mockExecute.mock.calls[1];
      expect(edgeSql).toContain('DELETE FROM memory_edges');
      expect(edgeParams).toEqual(['res_abc', 'area_business', 'references']);
    });
  });
});

// =============================================================================
// Safe Deletion Helpers
// =============================================================================

describe('Safe Deletion Helpers', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  describe('canDeleteEntity', () => {
    it('MIG-0013-030: allows project deletion when no user links', async () => {
      mockSelect.mockResolvedValueOnce([{ count: 0 }]);
      const result = await canDeleteEntity('project', 'proj_abc');
      expect(result.canDelete).toBe(true);
      expect(result.blockers).toEqual([]);
    });

    it('MIG-0013-031: blocks project deletion when user links exist', async () => {
      mockSelect.mockResolvedValueOnce([{ count: 2 }]);
      const result = await canDeleteEntity('project', 'proj_abc');
      expect(result.canDelete).toBe(false);
      expect(result.blockers).toHaveLength(1);
      expect(result.blockers[0]).toContain('user-created');
    });

    it('MIG-0013-032: blocks area deletion when projects reference it', async () => {
      mockSelect.mockResolvedValueOnce([{ count: 0 }]);
      mockSelect.mockResolvedValueOnce([{ count: 3 }]);
      const result = await canDeleteEntity('area', 'area_business');
      expect(result.canDelete).toBe(false);
      expect(result.blockers.some((b: string) => b.includes('project'))).toBe(true);
    });

    it('MIG-0013-033: area with no links and no projects is deletable', async () => {
      mockSelect.mockResolvedValueOnce([{ count: 0 }]);
      mockSelect.mockResolvedValueOnce([{ count: 0 }]);
      const result = await canDeleteEntity('area', 'area_business');
      expect(result.canDelete).toBe(true);
    });

    it('MIG-0013-034: checks both junction tables for resource', async () => {
      mockSelect.mockResolvedValueOnce([{ count: 0 }]);
      mockSelect.mockResolvedValueOnce([{ count: 0 }]);
      const result = await canDeleteEntity('resource', 'res_abc');
      expect(result.canDelete).toBe(true);
      expect(mockSelect).toHaveBeenCalledTimes(2);
    });

    it('MIG-0013-035: blocks resource when user links in project junction', async () => {
      mockSelect.mockResolvedValueOnce([{ count: 1 }]);
      mockSelect.mockResolvedValueOnce([{ count: 0 }]);
      const result = await canDeleteEntity('resource', 'res_abc');
      expect(result.canDelete).toBe(false);
    });

    it('MIG-0013-036: blocks resource when user links in area junction', async () => {
      mockSelect.mockResolvedValueOnce([{ count: 0 }]);
      mockSelect.mockResolvedValueOnce([{ count: 3 }]);
      const result = await canDeleteEntity('resource', 'res_abc');
      expect(result.canDelete).toBe(false);
    });

    it('MIG-0013-037: handles DB errors gracefully', async () => {
      mockSelect.mockRejectedValue(new Error('DB error'));
      const result = await canDeleteEntity('project', 'proj_abc');
      expect(result.canDelete).toBe(false);
      expect(result.blockers[0]).toContain('Unable to verify');
    });
  });

  describe('deleteEntityWithCleanup', () => {
    it('MIG-0013-040: throws when user-created links exist', async () => {
      mockSelect.mockResolvedValueOnce([{ count: 1 }]);
      await expect(deleteEntityWithCleanup('project', 'proj_abc'))
        .rejects.toThrow('Cannot delete');
    });

    it('MIG-0013-041: removes yaml junction rows before resource entity', async () => {
      mockSelect.mockResolvedValueOnce([{ count: 0 }]);
      mockSelect.mockResolvedValueOnce([{ count: 0 }]);
      await deleteEntityWithCleanup('resource', 'res_abc');
      const deleteCalls = mockExecute.mock.calls.filter(
        (c) => typeof c[0] === 'string' && (c[0] as string).includes('DELETE')
      );
      expect(deleteCalls.length).toBeGreaterThanOrEqual(3);
    });

    it('MIG-0013-042: uses para_projects table for project deletion', async () => {
      mockSelect.mockResolvedValueOnce([{ count: 0 }]);
      await deleteEntityWithCleanup('project', 'proj_abc');
      const entityDelete = mockExecute.mock.calls.find(
        (c) => typeof c[0] === 'string' &&
          (c[0] as string).includes('para_projects') &&
          (c[0] as string).includes('DELETE')
      );
      expect(entityDelete).toBeDefined();
    });

    it('MIG-0013-043: uses para_areas table for area deletion', async () => {
      mockSelect.mockResolvedValueOnce([{ count: 0 }]);
      mockSelect.mockResolvedValueOnce([{ count: 0 }]);
      await deleteEntityWithCleanup('area', 'area_business');
      const entityDelete = mockExecute.mock.calls.find(
        (c) => typeof c[0] === 'string' &&
          (c[0] as string).includes('para_areas') &&
          (c[0] as string).includes('DELETE')
      );
      expect(entityDelete).toBeDefined();
    });

    it('MIG-0013-044: cleans project junction yaml rows first', async () => {
      mockSelect.mockResolvedValueOnce([{ count: 0 }]);
      await deleteEntityWithCleanup('project', 'proj_abc');
      const junctionDelete = mockExecute.mock.calls.find(
        (c) => typeof c[0] === 'string' &&
          (c[0] as string).includes('para_resource_projects') &&
          (c[0] as string).includes('yaml')
      );
      expect(junctionDelete).toBeDefined();
    });

    it('MIG-0013-045: cleans area junction yaml rows first', async () => {
      mockSelect.mockResolvedValueOnce([{ count: 0 }]);
      mockSelect.mockResolvedValueOnce([{ count: 0 }]);
      await deleteEntityWithCleanup('area', 'area_business');
      const junctionDelete = mockExecute.mock.calls.find(
        (c) => typeof c[0] === 'string' &&
          (c[0] as string).includes('para_resource_areas') &&
          (c[0] as string).includes('yaml')
      );
      expect(junctionDelete).toBeDefined();
    });
  });
});
