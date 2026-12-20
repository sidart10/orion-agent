/**
 * PARA Sync Relations Integration Tests
 *
 * End-to-end tests for the relation system: YAML sync → DB → queries → relations.
 * Verifies the full pipeline from entity sync to relation graph assembly.
 *
 * These tests mock the DB layer but test the actual query + relation logic.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Mock Setup
// =============================================================================

const selectResults: Map<string, unknown[]> = new Map();
let executeLog: Array<{ sql: string; params: unknown[] }> = [];

vi.mock('@/db', () => ({
  db: {
    select: vi.fn(async (sql: string, params?: unknown[]) => {
      // Check registered responses by pattern matching
      for (const [pattern, result] of selectResults.entries()) {
        if (sql.includes(pattern)) return result;
      }
      return [];
    }),
    execute: vi.fn(async (sql: string, params?: unknown[]) => {
      executeLog.push({ sql, params: params ?? [] });
    }),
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
  getProjectsByArea,
  getResourcesForProject,
  getProjectWithArea,
  getOrphanedResources,
  getAreaSummary,
  getProjectSummary,
  linkResourceToProject,
  unlinkResourceFromProject,
  canDeleteEntity,
} from '@/lib/para/queries';
import {
  getEntityRelations,
  linkProjectToArea,
  unlinkProjectFromArea,
  setInboxTarget,
} from '@/lib/para/relations';

// =============================================================================
// Test Fixtures
// =============================================================================

const projectRow = {
  id: 'proj_website',
  name: 'Website Redesign',
  status: 'active',
  priority: 'high',
  deadline: '2026-06-01',
  areaId: 'area_business',
  path: '~/Orion/projects/website-redesign',
  metadata: JSON.stringify({ tags: ['design', 'frontend'], stakeholders: ['Alice'] }),
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-02-01T00:00:00Z',
  fileMtime: 1706745600,
  syncedAt: '2026-02-01T00:00:00Z',
};

const areaRow = {
  id: 'area_business',
  name: 'Business',
  status: 'active',
  reviewCadence: 'monthly',
  path: '~/Orion/areas/business',
  metadata: null,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-02-01T00:00:00Z',
  fileMtime: 1706745600,
  syncedAt: '2026-02-01T00:00:00Z',
};

const resourceRow = {
  id: 'res_brand',
  name: 'Brand Guidelines',
  status: 'active',
  category: 'design',
  path: '~/Orion/resources/brand-guidelines',
  metadata: JSON.stringify({ related_projects: ['proj_website'], related_areas: ['area_business'] }),
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-02-01T00:00:00Z',
  file_mtime: 1706745600,
  synced_at: '2026-02-01T00:00:00Z',
};

const inboxRow = {
  id: 'inbox_task1',
  type: 'task',
  source: 'email',
  priorityScore: 80,
  processed: 0,
  path: '~/Orion/inbox/task-1',
  metadata: null,
  createdAt: '2026-02-08T00:00:00Z',
  updatedAt: '2026-02-08T00:00:00Z',
  fileMtime: 1707350400,
  syncedAt: '2026-02-08T00:00:00Z',
};

// =============================================================================
// Tests
// =============================================================================

describe('PARA Sync Relations Integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    selectResults.clear();
    executeLog = [];
  });

  // ---------------------------------------------------------------------------
  // Scenario 1: Project syncs with area_id → relation graph shows parent area
  // ---------------------------------------------------------------------------
  describe('project → area relation via belongs_to memory_edge (VAL-014)', () => {
    it('project with area_id resolves to parent area in relation graph', async () => {
      // VAL-014: parentArea is now resolved from the `belongs_to` memory_edge
      // (from_id=project, to_id=area), NOT the project.area_id FK. The edge
      // store is the single source of truth.
      const mockSelect = vi.mocked(db.select);
      mockSelect
        // loadEntity → getProjectById (first call for entity loading)
        .mockResolvedValueOnce([projectRow])
        // getParentAreaFromEdge (belongs_to edge → joined area row)
        .mockResolvedValueOnce([{ id: 'area_business', name: 'Business' }])
        // getLinkedResourcesForProject (junction query)
        .mockResolvedValueOnce([])
        // getInboxItemsForProject
        .mockResolvedValueOnce([])
        // getConversationsForProject
        .mockResolvedValueOnce([]);

      const graph = await getEntityRelations('project', 'proj_website');

      expect(graph).not.toBeNull();
      expect(graph!.parentArea).toEqual({ id: 'area_business', name: 'Business' });
      expect(graph!.entity.name).toBe('Website Redesign');
    });

    it('unlinking project from area sets area_id to NULL', async () => {
      const mockExecute = vi.mocked(db.execute);
      await unlinkProjectFromArea('proj_website');

      expect(mockExecute).toHaveBeenCalledTimes(1);
      const [sql] = mockExecute.mock.calls[0];
      expect(sql).toContain('area_id = NULL');
    });
  });

  // ---------------------------------------------------------------------------
  // Scenario 2: Resource syncs with related_projects → junction populated
  // ---------------------------------------------------------------------------
  describe('resource → project relation via junction table', () => {
    it('resource with linked project shows in relation graph', async () => {
      const mockSelect = vi.mocked(db.select);
      mockSelect
        // loadEntity → getResourceById
        .mockResolvedValueOnce([resourceRow])
        // getLinkedProjectsForResource (junction)
        .mockResolvedValueOnce([{
          id: 'proj_website', name: 'Website Redesign',
          source: 'yaml_sync', updatedAt: '2026-02-08T00:00:00Z',
        }])
        // getLinkedAreasForResource (junction)
        .mockResolvedValueOnce([{
          id: 'area_business', name: 'Business',
          source: 'user', updatedAt: null,
        }]);

      const graph = await getEntityRelations('resource', 'res_brand');

      expect(graph!.linkedProjects).toHaveLength(1);
      expect(graph!.linkedProjects[0].linkMeta.source).toBe('yaml');
      expect(graph!.linkedProjects[0].linkMeta.canUnlink).toBe(false);
      expect(graph!.linkedAreas).toHaveLength(1);
      expect(graph!.linkedAreas[0].linkMeta.source).toBe('user');
      expect(graph!.linkedAreas[0].linkMeta.canUnlink).toBe(true);
    });
  });

  // ---------------------------------------------------------------------------
  // Scenario 3: User-created links survive sync (source tracking)
  // ---------------------------------------------------------------------------
  describe('source tracking: yaml vs user links', () => {
    it('linkResourceToProject creates a user-sourced link + mirrors a uses edge (2g)', async () => {
      const mockExecute = vi.mocked(db.execute);
      await linkResourceToProject('res_brand', 'proj_website', 'user');

      // 2g dual-write: junction INSERT (call 0) + structural edge upsert (call 1).
      expect(mockExecute).toHaveBeenCalledTimes(2);
      const [sql, params] = mockExecute.mock.calls[0];
      expect(sql).toContain('INSERT OR IGNORE INTO para_resource_projects');
      expect(params).toContain('user');

      const [edgeSql, edgeParams] = mockExecute.mock.calls[1];
      expect(edgeSql).toContain('INTO memory_edges');
      expect(edgeParams).toContain('uses');
      expect(edgeParams).toContain('user'); // 'user' source maps through to the edge
    });

    it('yaml-sourced links have last_synced_at set', async () => {
      const mockExecute = vi.mocked(db.execute);
      await linkResourceToProject('res_brand', 'proj_website', 'yaml');

      const [, params] = mockExecute.mock.calls[0];
      expect(params).toContain('yaml');
      // last_synced_at should be set (not null) for yaml sources
      const lastSyncedAt = params![3];
      expect(lastSyncedAt).not.toBeNull();
    });

    it('user-sourced links have last_synced_at as null', async () => {
      const mockExecute = vi.mocked(db.execute);
      await linkResourceToProject('res_brand', 'proj_website', 'user');

      const [, params] = mockExecute.mock.calls[0];
      // last_synced_at should be null for user sources
      const lastSyncedAt = params![3];
      expect(lastSyncedAt).toBeNull();
    });
  });

  // ---------------------------------------------------------------------------
  // Scenario 4: RESTRICT FK prevents deleting entity with user links
  // ---------------------------------------------------------------------------
  describe('safe deletion with RESTRICT FKs', () => {
    it('canDeleteEntity reports blockers for project with user links', async () => {
      const mockSelect = vi.mocked(db.select);
      mockSelect.mockResolvedValueOnce([{ count: 2 }]); // 2 user-created resource links

      const result = await canDeleteEntity('project', 'proj_website');

      expect(result.canDelete).toBe(false);
      expect(result.blockers).toHaveLength(1);
      expect(result.blockers[0]).toContain('2 user-created resource link(s)');
    });

    it('canDeleteEntity allows deletion when no user links', async () => {
      const mockSelect = vi.mocked(db.select);
      mockSelect.mockResolvedValueOnce([{ count: 0 }]); // no user links

      const result = await canDeleteEntity('project', 'proj_website');

      expect(result.canDelete).toBe(true);
      expect(result.blockers).toHaveLength(0);
    });

    it('canDeleteEntity for area checks both resource links AND child projects', async () => {
      const mockSelect = vi.mocked(db.select);
      mockSelect
        .mockResolvedValueOnce([{ count: 1 }])  // 1 user-created resource link
        .mockResolvedValueOnce([{ count: 3 }]); // 3 projects in this area

      const result = await canDeleteEntity('area', 'area_business');

      expect(result.canDelete).toBe(false);
      expect(result.blockers).toHaveLength(2);
    });
  });

  // ---------------------------------------------------------------------------
  // Scenario 5: Inbox item targeting
  // ---------------------------------------------------------------------------
  describe('inbox item targeting', () => {
    it('setInboxTarget updates target_project_id and target_area_id', async () => {
      const mockSelect = vi.mocked(db.select);
      mockSelect.mockResolvedValueOnce([inboxRow]); // getInboxItemById

      const mockExecute = vi.mocked(db.execute);
      await setInboxTarget('inbox_task1', {
        projectId: 'proj_website',
        areaId: 'area_business',
      });

      expect(mockExecute).toHaveBeenCalledTimes(1);
      const [sql, params] = mockExecute.mock.calls[0];
      expect(sql).toContain('target_project_id');
      expect(sql).toContain('target_area_id');
      expect(params).toContain('proj_website');
      expect(params).toContain('area_business');
    });
  });

  // ---------------------------------------------------------------------------
  // Scenario 6: Area dashboard — full summary assembly
  // ---------------------------------------------------------------------------
  describe('area summary assembly', () => {
    it('getAreaSummary combines area, projects, resources, inbox', async () => {
      const mockSelect = vi.mocked(db.select);
      mockSelect
        // getAreaById
        .mockResolvedValueOnce([areaRow])
        // getProjectsByArea
        .mockResolvedValueOnce([projectRow])
        // COUNT projects
        .mockResolvedValueOnce([{ count: 1 }])
        // getResourcesForArea (junction)
        .mockResolvedValueOnce([resourceRow])
        // COUNT unprocessed inbox
        .mockResolvedValueOnce([{ count: 3 }]);

      const summary = await getAreaSummary('area_business');

      expect(summary).not.toBeNull();
      expect(summary!.area.name).toBe('Business');
      expect(summary!.projectCount).toBe(1);
      expect(summary!.activeProjects).toHaveLength(1);
      expect(summary!.resourceCount).toBe(1);
      expect(summary!.pendingInboxCount).toBe(3);
    });
  });

  // ---------------------------------------------------------------------------
  // Scenario 7: Orphan detection
  // ---------------------------------------------------------------------------
  describe('orphan detection', () => {
    it('getOrphanedResources finds resources with no links', async () => {
      const mockSelect = vi.mocked(db.select);
      mockSelect.mockResolvedValueOnce([resourceRow]);

      const orphans = await getOrphanedResources();

      expect(orphans).toHaveLength(1);
      expect(orphans[0].id).toBe('res_brand');
    });
  });

  // ---------------------------------------------------------------------------
  // Scenario 8: Link/unlink round-trip
  // ---------------------------------------------------------------------------
  describe('link/unlink round-trip', () => {
    it('link then unlink resource from project (2g dual-writes junction + edge)', async () => {
      const mockExecute = vi.mocked(db.execute);

      // Link → junction INSERT (call 0) + structural edge upsert (call 1)
      await linkResourceToProject('res_brand', 'proj_website', 'user');
      expect(mockExecute).toHaveBeenCalledTimes(2);
      expect(mockExecute.mock.calls[0][0]).toContain('INSERT OR IGNORE INTO para_resource_projects');
      expect(mockExecute.mock.calls[1][0]).toContain('INTO memory_edges');

      // Unlink → junction DELETE (call 2) + structural edge DELETE (call 3)
      await unlinkResourceFromProject('res_brand', 'proj_website');
      expect(mockExecute).toHaveBeenCalledTimes(4);
      expect(mockExecute.mock.calls[2][0]).toContain('DELETE FROM para_resource_projects');
      expect(mockExecute.mock.calls[3][0]).toContain('DELETE FROM memory_edges');
    });

    it('linkProjectToArea validates both entities exist', async () => {
      const mockSelect = vi.mocked(db.select);
      // getProjectById returns project
      mockSelect.mockResolvedValueOnce([projectRow]);
      // getAreaById returns area
      mockSelect.mockResolvedValueOnce([areaRow]);

      await linkProjectToArea('proj_website', 'area_business');

      const mockExecute = vi.mocked(db.execute);
      expect(mockExecute).toHaveBeenCalledTimes(1);
      expect(mockExecute.mock.calls[0][0]).toContain('UPDATE para_projects');
    });

    it('linkProjectToArea rejects non-existent project', async () => {
      const mockSelect = vi.mocked(db.select);
      mockSelect.mockResolvedValueOnce([]); // no project

      await expect(linkProjectToArea('proj_nonexistent', 'area_business'))
        .rejects.toThrow('Project not found');
    });
  });
});
