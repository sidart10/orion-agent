/**
 * PARA Relation Management Unit Tests
 * Phase 4: TypeScript API Layer
 *
 * Tests for relations.ts — the high-level, typed API for managing
 * cross-entity relations in the PARA system.
 *
 * Test ID Convention: PARA-REL-{SEQ}
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock @/db before importing module under test
vi.mock('@/db', () => ({
  db: {
    select: vi.fn(),
    execute: vi.fn(),
  },
}));

// Mock @/lib/logger
vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

// Mock queries.ts — relations.ts imports from it
vi.mock('@/lib/para/queries', () => ({
  getProjectById: vi.fn(),
  getAreaById: vi.fn(),
  getResourceById: vi.fn(),
  getInboxItemById: vi.fn(),
  getContactById: vi.fn(),
  getResourcesForProject: vi.fn(),
  getResourcesForArea: vi.fn(),
  getProjectsForResource: vi.fn(),
  getAreasForResource: vi.fn(),
  getInboxItemsForProject: vi.fn(),
  getInboxItemsForArea: vi.fn(),
  getProjectsByArea: vi.fn(),
  getConversationsForProject: vi.fn(),
}));

import {
  getEntityRelations,
  linkProjectToArea,
  unlinkProjectFromArea,
  setInboxTarget,
} from '@/lib/para/relations';
import type { RelationGraph, LinkedEntity } from '@/lib/para/relations';
import { db } from '@/db';
import {
  getProjectById,
  getAreaById,
  getResourceById,
  getInboxItemById,
  getContactById,
  getInboxItemsForProject,
  getInboxItemsForArea,
  getProjectsByArea,
  getConversationsForProject,
} from '@/lib/para/queries';

const mockSelect = vi.mocked(db.select);
const mockExecute = vi.mocked(db.execute);

// =============================================================================
// Test Fixtures
// =============================================================================

const mockProject = {
  id: 'proj_abc123',
  name: 'Website Redesign',
  status: 'active' as const,
  priority: 'high' as const,
  deadline: '2026-06-01',
  areaId: 'area_business',
  path: '~/Orion/projects/website-redesign',
  metadata: null,
  description: null,
  tags: null,
  owner: null,
  goal: null,
  startDate: null,
  estimatedCompletion: null,
  progress: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-02-01T00:00:00.000Z',
  heartbeatCadence: null as 'daily' | 'weekly' | 'monthly' | 'quarterly' | null,
  fileMtime: 1706745600,
  syncedAt: '2026-02-01T00:00:00.000Z',
  externalPath: null,
  externalType: null,
  kind: null as 'software' | 'writing' | 'business' | 'learning' | 'creative' | 'event' | 'research' | 'general' | null,
};

const mockArea = {
  id: 'area_business',
  name: 'Business',
  status: 'active' as const,
  reviewCadence: null as 'daily' | 'weekly' | 'monthly' | 'quarterly' | null,
  path: '~/Orion/areas/business',
  metadata: null,
  description: null,
  tags: null,
  responsibility: null,
  goals: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-02-01T00:00:00.000Z',
  heartbeatCadence: null as 'daily' | 'weekly' | 'monthly' | 'quarterly' | null,
  fileMtime: 1706745600,
  syncedAt: '2026-02-01T00:00:00.000Z',
};

const mockResource = {
  id: 'res_xyz789',
  name: 'Brand Guidelines',
  status: 'active' as const,
  category: 'design',
  path: '~/Orion/resources/brand-guidelines',
  metadata: null,
  description: null,
  tags: null,
  type: null,
  sourceUrl: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-02-01T00:00:00.000Z',
  fileMtime: 1706745600,
  syncedAt: '2026-02-01T00:00:00.000Z',
};

const mockInboxItem = {
  id: 'inbox_def456',
  type: 'task' as const,
  source: 'email',
  priorityScore: 75,
  processed: 0,
  path: '~/Orion/inbox/task-123',
  metadata: null,
  createdAt: '2026-02-08T00:00:00.000Z',
  updatedAt: '2026-02-08T00:00:00.000Z',
  fileMtime: 1707350400,
  syncedAt: '2026-02-08T00:00:00.000Z',
};

const mockContact = {
  id: 'cont_jsmith',
  name: 'John Smith',
  type: 'person' as const,
  email: 'john@example.com',
  relationship: 'client',
  path: '~/Orion/contacts/john-smith',
  metadata: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-02-01T00:00:00.000Z',
  fileMtime: 1706745600,
  syncedAt: '2026-02-01T00:00:00.000Z',
};

// =============================================================================
// Test Setup
// =============================================================================

describe('PARA Relation Management (Phase 4)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // ===========================================================================
  // getEntityRelations() — Project
  // ===========================================================================

  describe('getEntityRelations() — project', () => {
    // PARA-REL-001: Returns complete RelationGraph for a project
    // VAL-014: parentArea now resolves from a `belongs_to` memory_edges row
    // (from_id=project, to_id=area) — NOT from getProjectById().areaId.
    it('PARA-REL-001: returns complete RelationGraph for a project', async () => {
      vi.mocked(getProjectById).mockResolvedValue(mockProject);
      vi.mocked(getAreaById).mockResolvedValue(mockArea);
      // VAL-014 edge read #1: parentArea via belongs_to edge
      mockSelect.mockResolvedValueOnce([{ id: 'area_business', name: 'Business' }]);
      // Junction query: linked resources with metadata
      mockSelect.mockResolvedValueOnce([
        { id: 'res_xyz789', name: 'Brand Guidelines', source: 'yaml_sync', updatedAt: '2026-02-08T00:00:00.000Z' },
      ]);
      vi.mocked(getInboxItemsForProject).mockResolvedValue([mockInboxItem]);
      vi.mocked(getConversationsForProject).mockResolvedValue([
        { id: 'conv_1', title: 'Design discussion', startedAt: '2026-02-01' },
      ]);

      const graph = await getEntityRelations('project', 'proj_abc123');

      expect(graph).not.toBeNull();
      expect(graph!.entity).toEqual({ type: 'project', id: 'proj_abc123', name: 'Website Redesign' });
      expect(graph!.parentArea).toEqual({ id: 'area_business', name: 'Business' });
      expect(graph!.linkedResources).toHaveLength(1);
      expect(graph!.linkedResources[0].linkMeta.source).toBe('yaml');
      expect(graph!.linkedResources[0].linkMeta.canUnlink).toBe(false);
      expect(graph!.pendingInboxItems).toHaveLength(1);
      expect(graph!.conversations).toHaveLength(1);
    });

    // PARA-REL-002: Project without area returns null parentArea
    // VAL-014: no belongs_to edge → no parentArea (edge query returns []).
    it('PARA-REL-002: project without area returns null parentArea', async () => {
      vi.mocked(getProjectById).mockResolvedValue(mockProject);
      mockSelect.mockResolvedValueOnce([]); // VAL-014: no parentArea edge
      mockSelect.mockResolvedValueOnce([]); // no linked resources
      vi.mocked(getInboxItemsForProject).mockResolvedValue([]);
      vi.mocked(getConversationsForProject).mockResolvedValue([]);

      const graph = await getEntityRelations('project', 'proj_abc123');

      expect(graph!.parentArea).toBeNull();
    });

    // PARA-REL-003: Project with no linked entities returns empty arrays
    it('PARA-REL-003: project with no linked entities returns empty arrays', async () => {
      vi.mocked(getProjectById).mockResolvedValue(mockProject);
      mockSelect.mockResolvedValueOnce([]); // VAL-014: no parentArea edge
      mockSelect.mockResolvedValueOnce([]); // no resources
      vi.mocked(getInboxItemsForProject).mockResolvedValue([]);
      vi.mocked(getConversationsForProject).mockResolvedValue([]);

      const graph = await getEntityRelations('project', 'proj_abc123');

      expect(graph!.linkedResources).toEqual([]);
      expect(graph!.pendingInboxItems).toEqual([]);
      expect(graph!.conversations).toEqual([]);
      expect(graph!.linkedProjects).toEqual([]);
      expect(graph!.linkedAreas).toEqual([]);
    });

    // PARA-REL-004: Non-existent project returns null
    it('PARA-REL-004: non-existent project returns null', async () => {
      vi.mocked(getProjectById).mockResolvedValue(null);

      const graph = await getEntityRelations('project', 'proj_nonexistent');

      expect(graph).toBeNull();
    });
  });

  // ===========================================================================
  // getEntityRelations() — Area
  // ===========================================================================

  describe('getEntityRelations() — area', () => {
    // PARA-REL-005: Returns complete RelationGraph for an area
    // VAL-014: child projects now resolve from belongs_to memory_edges
    // (to_id=area, from_id=project) — NOT from getProjectsByArea().
    it('PARA-REL-005: returns complete RelationGraph for an area', async () => {
      vi.mocked(getAreaById).mockResolvedValue(mockArea);
      // VAL-014 edge read: child projects via belongs_to edges
      mockSelect.mockResolvedValueOnce([{ id: 'proj_abc123', name: 'Website Redesign' }]);
      // Junction query: linked resources
      mockSelect.mockResolvedValueOnce([
        { id: 'res_xyz789', name: 'Brand Guidelines', source: 'user', updatedAt: null },
      ]);
      vi.mocked(getInboxItemsForArea).mockResolvedValue([]);

      const graph = await getEntityRelations('area', 'area_business');

      expect(graph).not.toBeNull();
      expect(graph!.entity).toEqual({ type: 'area', id: 'area_business', name: 'Business' });
      expect(graph!.linkedProjects).toHaveLength(1);
      expect(graph!.linkedProjects[0].name).toBe('Website Redesign');
      expect(graph!.linkedResources).toHaveLength(1);
      expect(graph!.linkedResources[0].linkMeta.source).toBe('user');
      expect(graph!.linkedResources[0].linkMeta.canUnlink).toBe(true);
    });

    // PARA-REL-006: Area projects have canUnlink=true (FK-based, not junction)
    it('PARA-REL-006: area projects have canUnlink=true', async () => {
      vi.mocked(getAreaById).mockResolvedValue(mockArea);
      // VAL-014 edge read: child projects via belongs_to edges
      mockSelect.mockResolvedValueOnce([{ id: 'proj_abc123', name: 'Website Redesign' }]);
      mockSelect.mockResolvedValueOnce([]); // no resources
      vi.mocked(getInboxItemsForArea).mockResolvedValue([]);

      const graph = await getEntityRelations('area', 'area_business');

      expect(graph!.linkedProjects[0].linkMeta.canUnlink).toBe(true);
    });
  });

  // ===========================================================================
  // getEntityRelations() — Resource
  // ===========================================================================

  describe('getEntityRelations() — resource', () => {
    // PARA-REL-007: Returns linked projects and areas for a resource
    it('PARA-REL-007: returns linked projects and areas for a resource', async () => {
      vi.mocked(getResourceById).mockResolvedValue(mockResource as any);
      // Linked projects (junction query)
      mockSelect.mockResolvedValueOnce([
        { id: 'proj_abc123', name: 'Website Redesign', source: 'yaml_sync', updatedAt: '2026-02-08' },
      ]);
      // Linked areas (junction query)
      mockSelect.mockResolvedValueOnce([
        { id: 'area_business', name: 'Business', source: 'user', updatedAt: null },
      ]);

      const graph = await getEntityRelations('resource', 'res_xyz789');

      expect(graph).not.toBeNull();
      expect(graph!.linkedProjects).toHaveLength(1);
      expect(graph!.linkedProjects[0].linkMeta.source).toBe('yaml');
      expect(graph!.linkedProjects[0].linkMeta.canUnlink).toBe(false);
      expect(graph!.linkedAreas).toHaveLength(1);
      expect(graph!.linkedAreas[0].linkMeta.source).toBe('user');
      expect(graph!.linkedAreas[0].linkMeta.canUnlink).toBe(true);
    });
  });

  // ===========================================================================
  // VAL-014: project<->area + task<->project relations resolve from memory_edges
  //          (single source of truth) — matching reconcile_para_edges' shape:
  //          from_id=project, to_id=area, edge_type='belongs_to'
  //          from_id=task,    to_id=project, edge_type='belongs_to'
  // ===========================================================================

  describe('VAL-014: relations resolved from memory_edges (single truth)', () => {
    // VAL-014-A: project parentArea is read from a belongs_to edge, NOT the FK.
    // The edge query must filter from_id=project + edge_type='belongs_to' and
    // join para_areas on to_id (project->area direction per reconcile_para_edges).
    it('VAL-014-A: project parentArea resolves from belongs_to edge (from_id=project, to_id=area)', async () => {
      vi.mocked(getProjectById).mockResolvedValue(mockProject);
      // Edge-resolved parentArea (NOT getAreaById, NOT project.areaId)
      mockSelect.mockResolvedValueOnce([{ id: 'area_business', name: 'Business' }]);
      mockSelect.mockResolvedValueOnce([]); // no linked resources
      vi.mocked(getInboxItemsForProject).mockResolvedValue([]);
      vi.mocked(getConversationsForProject).mockResolvedValue([]);

      const graph = await getEntityRelations('project', 'proj_abc123');

      // Edge-resolved result matches what the FK read (areaId='area_business') would have returned
      expect(graph!.parentArea).toEqual({ id: 'area_business', name: 'Business' });

      // The FIRST db.select call is the edge read with the correct shape
      const [sql, params] = mockSelect.mock.calls[0];
      expect(sql).toContain('memory_edges');
      expect(sql).toContain("edge_type = 'belongs_to'");
      expect(sql).toContain('JOIN para_areas');
      expect(sql).toMatch(/e\.to_id/); // area joined on to_id (project->area)
      expect(sql).toMatch(/e\.from_id\s*=\s*\?/); // filtered by the project id
      expect(params).toEqual(['proj_abc123']);

      // parentArea no longer depends on the FK getAreaById helper
      expect(getAreaById).not.toHaveBeenCalled();
    });

    // VAL-014-B: area child projects are read from belongs_to edges, NOT getProjectsByArea.
    it('VAL-014-B: area linkedProjects resolve from belongs_to edges (to_id=area, from_id=project)', async () => {
      vi.mocked(getAreaById).mockResolvedValue(mockArea);
      mockSelect.mockResolvedValueOnce([
        { id: 'proj_abc123', name: 'Website Redesign' },
        { id: 'proj_def456', name: 'Marketing Campaign' },
      ]);
      mockSelect.mockResolvedValueOnce([]); // no resources
      vi.mocked(getInboxItemsForArea).mockResolvedValue([]);

      const graph = await getEntityRelations('area', 'area_business');

      // Edge-resolved set matches what getProjectsByArea would have returned
      expect(graph!.linkedProjects.map((p) => p.id)).toEqual(['proj_abc123', 'proj_def456']);
      expect(graph!.linkedProjects.every((p) => p.linkMeta.canUnlink === true)).toBe(true);

      const [sql, params] = mockSelect.mock.calls[0];
      expect(sql).toContain('memory_edges');
      expect(sql).toContain("edge_type = 'belongs_to'");
      expect(sql).toContain('JOIN para_projects');
      expect(sql).toMatch(/e\.from_id/); // project joined on from_id (project->area)
      expect(sql).toMatch(/e\.to_id\s*=\s*\?/); // filtered by the area id
      expect(params).toEqual(['area_business']);

      // linkedProjects no longer depends on the FK getProjectsByArea helper
      expect(getProjectsByArea).not.toHaveBeenCalled();
    });

    // VAL-014-C: edge-resolved parentArea PARITY with prior FK-derived behavior —
    // for a project whose belongs_to edge exists, the resolved area matches the
    // area the FK (project.areaId) pointed at.
    it('VAL-014-C: edge-resolved parentArea matches the FK-derived area', async () => {
      // FK truth: mockProject.areaId === 'area_business', getAreaById -> mockArea
      vi.mocked(getProjectById).mockResolvedValue(mockProject);
      // The belongs_to edge points project -> the SAME area the FK would have resolved
      mockSelect.mockResolvedValueOnce([{ id: mockProject.areaId!, name: mockArea.name }]);
      mockSelect.mockResolvedValueOnce([]);
      vi.mocked(getInboxItemsForProject).mockResolvedValue([]);
      vi.mocked(getConversationsForProject).mockResolvedValue([]);

      const graph = await getEntityRelations('project', 'proj_abc123');

      expect(graph!.parentArea).toEqual({ id: mockProject.areaId, name: mockArea.name });
    });

    // VAL-014-D: resource relations STAY on junctions (uses/references edges) —
    // unchanged by this migration. Two db.select edge reads, no belongs_to.
    it('VAL-014-D: resource reads stay on junction (uses/references) — unchanged', async () => {
      vi.mocked(getResourceById).mockResolvedValue(mockResource as any);
      // Linked projects via `uses` edges (junction mirror)
      mockSelect.mockResolvedValueOnce([
        { id: 'proj_abc123', name: 'Website Redesign', source: 'user', updatedAt: null },
      ]);
      // Linked areas via `references` edges (junction mirror)
      mockSelect.mockResolvedValueOnce([
        { id: 'area_business', name: 'Business', source: 'yaml_sync', updatedAt: '2026-02-08' },
      ]);

      const graph = await getEntityRelations('resource', 'res_xyz789');

      expect(graph!.linkedProjects).toHaveLength(1);
      expect(graph!.linkedAreas).toHaveLength(1);

      // Both resource reads use the junction edge types, NOT belongs_to
      const projSql = mockSelect.mock.calls[0][0];
      const areaSql = mockSelect.mock.calls[1][0];
      expect(projSql).toContain("edge_type = 'uses'");
      expect(projSql).not.toContain('belongs_to');
      expect(areaSql).toContain("edge_type = 'references'");
      expect(areaSql).not.toContain('belongs_to');
    });

    // VAL-014-E: inbox relations STAY on the inbox-item FK reads — unchanged.
    it('VAL-014-E: inbox reads stay junction/FK-resolved — no memory_edges query', async () => {
      vi.mocked(getInboxItemById).mockResolvedValue(mockInboxItem);

      const graph = await getEntityRelations('inbox', 'inbox_def456');

      expect(graph!.entity.type).toBe('inbox');
      // Inbox resolution never touches memory_edges
      expect(mockSelect).not.toHaveBeenCalled();
    });

    // VAL-014-F: camelCase gotcha — db.select camelCases column keys, so the
    // edge read aliases stay simple (id/name) and the resolved entity reads them
    // directly. A snake_case alias would silently come back undefined.
    it('VAL-014-F: edge-read result keys are camelCase-safe (id/name resolve, not undefined)', async () => {
      vi.mocked(getProjectById).mockResolvedValue(mockProject);
      // db.select returns camelCased keys; our query selects bare id/name columns.
      mockSelect.mockResolvedValueOnce([{ id: 'area_business', name: 'Business' }]);
      mockSelect.mockResolvedValueOnce([]);
      vi.mocked(getInboxItemsForProject).mockResolvedValue([]);
      vi.mocked(getConversationsForProject).mockResolvedValue([]);

      const graph = await getEntityRelations('project', 'proj_abc123');

      expect(graph!.parentArea!.id).toBe('area_business');
      expect(graph!.parentArea!.name).toBe('Business');
      expect(graph!.parentArea!.name).not.toBeUndefined();
    });
  });

  // ===========================================================================
  // getEntityRelations() — Inbox
  // ===========================================================================

  describe('getEntityRelations() — inbox', () => {
    // PARA-REL-008: Returns minimal graph for inbox item
    it('PARA-REL-008: returns minimal graph for inbox item', async () => {
      vi.mocked(getInboxItemById).mockResolvedValue(mockInboxItem);

      const graph = await getEntityRelations('inbox', 'inbox_def456');

      expect(graph).not.toBeNull();
      expect(graph!.entity.type).toBe('inbox');
      expect(graph!.entity.name).toBe('task'); // inbox uses type as name
      expect(graph!.linkedProjects).toEqual([]);
      expect(graph!.linkedAreas).toEqual([]);
      expect(graph!.linkedResources).toEqual([]);
    });
  });

  // ===========================================================================
  // getEntityRelations() — Contact
  // ===========================================================================

  describe('getEntityRelations() — contact', () => {
    // PARA-REL-009: Returns minimal graph for contact
    it('PARA-REL-009: returns minimal graph for contact', async () => {
      vi.mocked(getContactById).mockResolvedValue(mockContact);

      const graph = await getEntityRelations('contact', 'cont_jsmith');

      expect(graph).not.toBeNull();
      expect(graph!.entity).toEqual({ type: 'contact', id: 'cont_jsmith', name: 'John Smith' });
    });
  });

  // ===========================================================================
  // linkProjectToArea() / unlinkProjectFromArea()
  // ===========================================================================

  describe('linkProjectToArea()', () => {
    // PARA-REL-010: Updates project area_id in database
    it('PARA-REL-010: updates project area_id in database', async () => {
      vi.mocked(getProjectById).mockResolvedValue(mockProject);
      vi.mocked(getAreaById).mockResolvedValue(mockArea);

      await linkProjectToArea('proj_abc123', 'area_business');

      expect(mockExecute).toHaveBeenCalledTimes(1);
      const [sql, params] = mockExecute.mock.calls[0];
      expect(sql).toContain('UPDATE para_projects');
      expect(sql).toContain('area_id = ?');
      expect(params![0]).toBe('area_business');
      expect(params![2]).toBe('proj_abc123');
    });

    // PARA-REL-011: Throws when project not found
    it('PARA-REL-011: throws when project not found', async () => {
      vi.mocked(getProjectById).mockResolvedValue(null);

      await expect(linkProjectToArea('proj_nonexistent', 'area_business'))
        .rejects.toThrow('Project not found: proj_nonexistent');
    });

    // PARA-REL-012: Throws when area not found
    it('PARA-REL-012: throws when area not found', async () => {
      vi.mocked(getProjectById).mockResolvedValue(mockProject);
      vi.mocked(getAreaById).mockResolvedValue(null);

      await expect(linkProjectToArea('proj_abc123', 'area_nonexistent'))
        .rejects.toThrow('Area not found: area_nonexistent');
    });
  });

  describe('unlinkProjectFromArea()', () => {
    // PARA-REL-013: Sets area_id to NULL
    it('PARA-REL-013: sets area_id to NULL', async () => {
      await unlinkProjectFromArea('proj_abc123');

      expect(mockExecute).toHaveBeenCalledTimes(1);
      const [sql, params] = mockExecute.mock.calls[0];
      expect(sql).toContain('UPDATE para_projects');
      expect(sql).toContain('area_id = NULL');
      expect(params![1]).toBe('proj_abc123');
    });
  });

  // ===========================================================================
  // setInboxTarget()
  // ===========================================================================

  describe('setInboxTarget()', () => {
    // PARA-REL-014: Sets target project and area on inbox item
    it('PARA-REL-014: sets target project and area', async () => {
      vi.mocked(getInboxItemById).mockResolvedValue(mockInboxItem);

      await setInboxTarget('inbox_def456', {
        projectId: 'proj_abc123',
        areaId: 'area_business',
      });

      expect(mockExecute).toHaveBeenCalledTimes(1);
      const [sql, params] = mockExecute.mock.calls[0];
      expect(sql).toContain('UPDATE para_inbox_items');
      expect(sql).toContain('target_project_id');
      expect(sql).toContain('target_area_id');
      expect(params).toContain('proj_abc123');
      expect(params).toContain('area_business');
    });

    // PARA-REL-015: Clears target by passing null
    it('PARA-REL-015: clears target by passing null', async () => {
      vi.mocked(getInboxItemById).mockResolvedValue(mockInboxItem);

      await setInboxTarget('inbox_def456', { projectId: null });

      expect(mockExecute).toHaveBeenCalledTimes(1);
      const [, params] = mockExecute.mock.calls[0];
      expect(params![0]).toBeNull();
    });

    // PARA-REL-016: No-op when no targets specified
    it('PARA-REL-016: no-op when no targets specified', async () => {
      vi.mocked(getInboxItemById).mockResolvedValue(mockInboxItem);

      await setInboxTarget('inbox_def456', {});

      expect(mockExecute).not.toHaveBeenCalled();
    });

    // PARA-REL-017: Throws when inbox item not found
    it('PARA-REL-017: throws when inbox item not found', async () => {
      vi.mocked(getInboxItemById).mockResolvedValue(null);

      await expect(setInboxTarget('inbox_nonexistent', { projectId: 'proj_abc' }))
        .rejects.toThrow('Inbox item not found: inbox_nonexistent');
    });

    // PARA-REL-018: Sets only projectId when only projectId specified
    it('PARA-REL-018: sets only projectId when only projectId specified', async () => {
      vi.mocked(getInboxItemById).mockResolvedValue(mockInboxItem);

      await setInboxTarget('inbox_def456', { projectId: 'proj_abc123' });

      const [sql] = mockExecute.mock.calls[0];
      expect(sql).toContain('target_project_id');
      expect(sql).not.toContain('target_area_id');
    });
  });

  // ===========================================================================
  // LinkMeta behavior
  // ===========================================================================

  describe('LinkMeta behavior', () => {
    // PARA-REL-019: yaml-sourced links have canUnlink=false
    it('PARA-REL-019: yaml-sourced links have canUnlink=false', async () => {
      vi.mocked(getResourceById).mockResolvedValue(mockResource as any);
      mockSelect.mockResolvedValueOnce([
        { id: 'proj_abc123', name: 'Website Redesign', source: 'yaml_sync', updatedAt: '2026-02-08' },
      ]);
      mockSelect.mockResolvedValueOnce([]); // no areas

      const graph = await getEntityRelations('resource', 'res_xyz789');
      expect(graph!.linkedProjects[0].linkMeta).toEqual({
        source: 'yaml',
        lastSyncedAt: '2026-02-08',
        canUnlink: false,
      });
    });

    // PARA-REL-020: user-sourced links have canUnlink=true
    it('PARA-REL-020: user-sourced links have canUnlink=true', async () => {
      vi.mocked(getResourceById).mockResolvedValue(mockResource as any);
      mockSelect.mockResolvedValueOnce([
        { id: 'proj_abc123', name: 'Website Redesign', source: 'user', updatedAt: null },
      ]);
      mockSelect.mockResolvedValueOnce([]); // no areas

      const graph = await getEntityRelations('resource', 'res_xyz789');
      expect(graph!.linkedProjects[0].linkMeta).toEqual({
        source: 'user',
        lastSyncedAt: undefined,
        canUnlink: true,
      });
    });
  });

  // ===========================================================================
  // Error handling
  // ===========================================================================

  describe('error handling', () => {
    // PARA-REL-021: getEntityRelations returns null on DB errors
    it('PARA-REL-021: getEntityRelations returns null on DB errors', async () => {
      vi.mocked(getProjectById).mockRejectedValue(new Error('DB connection lost'));

      const graph = await getEntityRelations('project', 'proj_abc123');

      expect(graph).toBeNull();
    });
  });

  // ===========================================================================
  // Duplicate/idempotent link operations
  // ===========================================================================

  describe('idempotent operations', () => {
    // PARA-REL-022: linkProjectToArea is idempotent (re-linking same area)
    it('PARA-REL-022: linkProjectToArea is idempotent', async () => {
      vi.mocked(getProjectById).mockResolvedValue(mockProject);
      vi.mocked(getAreaById).mockResolvedValue(mockArea);

      // Link twice — both should succeed (UPDATE is inherently idempotent)
      await linkProjectToArea('proj_abc123', 'area_business');
      await linkProjectToArea('proj_abc123', 'area_business');

      expect(mockExecute).toHaveBeenCalledTimes(2);
    });
  });

  // ===========================================================================
  // FIX-4 (VAL-013/014): structural junction-backed reads MUST exclude
  // source='wikilink' edges. VAL-013 made reconcile_wikilink_edges write
  // resolved [[wikilinks]] into memory_edges as
  //   (from_id, to_id, edge_type='references', source='wikilink', strength=0.5)
  // (and the symmetric 'uses' surface). The four junction-backed structural
  // reads filter `edge_type` only — so a resource/project whose BODY contains
  // `[[Some Area]]` (resolving to a real area) would surface a PHANTOM
  // junction-backed link (no junction row, canUnlink:true → "unlink" a link
  // with nothing to delete that the next reindex re-creates). The reads MUST
  // constrain `e.source IN ('yaml_sync','yaml','user')` (the upsertStructuralEdge
  // write-set) and thereby EXCLUDE 'wikilink'. Genuine yaml_sync/user edges must
  // STILL be returned (no over-filtering).
  // ===========================================================================

  describe("FIX-4: structural reads exclude source='wikilink' edges (no phantom links)", () => {
    // The allowed structural sources — the exact set upsertStructuralEdge writes
    // (yaml→yaml_sync, user→user) plus the legacy 'yaml' literal.
    const ALLOWED_SOURCES = ['yaml_sync', 'yaml', 'user'];

    /** Assert a structural read's SQL constrains source to the allow-set and excludes 'wikilink'. */
    function expectSourceExclusion(sql: string, edgeType: 'uses' | 'references') {
      // Right edge type
      expect(sql).toContain(`edge_type = '${edgeType}'`);
      // The source allow-set is present (each allowed source appears in an IN clause)
      expect(sql).toMatch(/e\.source\s+IN\s*\(/);
      for (const s of ALLOWED_SOURCES) {
        expect(sql).toContain(`'${s}'`);
      }
      // 'wikilink' is EXCLUDED — it must never appear in the source allow-set
      expect(sql).not.toContain("'wikilink'");
    }

    // FIX-4-A: resource→area `references` read (getLinkedAreasForResource).
    // A wikilink-origin edge resolving to a real area must NOT surface as a
    // junction-backed structural area link; the SQL must exclude 'wikilink'.
    it("FIX-4-A: getLinkedAreasForResource (resource→area 'references') excludes source='wikilink'", async () => {
      vi.mocked(getResourceById).mockResolvedValue(mockResource as any);
      // Resource section reads: [0] linkedProjects (uses), [1] linkedAreas (references)
      mockSelect.mockResolvedValueOnce([]); // linked projects (uses)
      // Genuine references edges (yaml_sync + user) the DB would return AFTER excluding wikilink.
      mockSelect.mockResolvedValueOnce([
        { id: 'area_business', name: 'Business', source: 'yaml_sync', updatedAt: '2026-02-08' },
        { id: 'area_personal', name: 'Personal', source: 'user', updatedAt: null },
      ]);

      const graph = await getEntityRelations('resource', 'res_xyz789');

      // The references read (call index 1) is the area read; assert its source exclusion.
      const areaSql = mockSelect.mock.calls[1][0];
      expectSourceExclusion(areaSql, 'references');
      expect(mockSelect.mock.calls[1][1]).toEqual(['res_xyz789']);

      // Genuine yaml_sync/user edges ARE still returned (no over-filtering).
      expect(graph!.linkedAreas.map((a) => a.id)).toEqual(['area_business', 'area_personal']);
    });

    // FIX-4-B: area→resource `references` read (getLinkedResourcesForArea).
    it("FIX-4-B: getLinkedResourcesForArea (area→resource 'references') excludes source='wikilink'", async () => {
      vi.mocked(getAreaById).mockResolvedValue(mockArea);
      // Area section reads: [0] linkedProjects (belongs_to), [1] linkedResources (references)
      mockSelect.mockResolvedValueOnce([]); // child projects (belongs_to)
      mockSelect.mockResolvedValueOnce([
        { id: 'res_xyz789', name: 'Brand Guidelines', source: 'yaml_sync', updatedAt: '2026-02-08' },
        { id: 'res_abc456', name: 'Style Notes', source: 'user', updatedAt: null },
      ]);
      vi.mocked(getInboxItemsForArea).mockResolvedValue([]);

      const graph = await getEntityRelations('area', 'area_business');

      const resourceSql = mockSelect.mock.calls[1][0];
      expectSourceExclusion(resourceSql, 'references');
      expect(mockSelect.mock.calls[1][1]).toEqual(['area_business']);

      expect(graph!.linkedResources.map((r) => r.id)).toEqual(['res_xyz789', 'res_abc456']);
    });

    // FIX-4-C: resource→project `uses` read (getLinkedProjectsForResource).
    it("FIX-4-C: getLinkedProjectsForResource (resource→project 'uses') excludes source='wikilink'", async () => {
      vi.mocked(getResourceById).mockResolvedValue(mockResource as any);
      // Resource section reads: [0] linkedProjects (uses), [1] linkedAreas (references)
      mockSelect.mockResolvedValueOnce([
        { id: 'proj_abc123', name: 'Website Redesign', source: 'yaml_sync', updatedAt: '2026-02-08' },
        { id: 'proj_def456', name: 'Marketing', source: 'user', updatedAt: null },
      ]);
      mockSelect.mockResolvedValueOnce([]); // linked areas (references)

      const graph = await getEntityRelations('resource', 'res_xyz789');

      const projSql = mockSelect.mock.calls[0][0];
      expectSourceExclusion(projSql, 'uses');
      expect(mockSelect.mock.calls[0][1]).toEqual(['res_xyz789']);

      expect(graph!.linkedProjects.map((p) => p.id)).toEqual(['proj_abc123', 'proj_def456']);
    });

    // FIX-4-D: project→resource `uses` read (getLinkedResourcesForProject).
    it("FIX-4-D: getLinkedResourcesForProject (project→resource 'uses') excludes source='wikilink'", async () => {
      vi.mocked(getProjectById).mockResolvedValue(mockProject);
      // Project section reads: [0] parentArea (belongs_to), [1] linkedResources (uses)
      mockSelect.mockResolvedValueOnce([]); // parentArea (belongs_to)
      mockSelect.mockResolvedValueOnce([
        { id: 'res_xyz789', name: 'Brand Guidelines', source: 'yaml_sync', updatedAt: '2026-02-08' },
        { id: 'res_abc456', name: 'Style Notes', source: 'user', updatedAt: null },
      ]);
      vi.mocked(getInboxItemsForProject).mockResolvedValue([]);
      vi.mocked(getConversationsForProject).mockResolvedValue([]);

      const graph = await getEntityRelations('project', 'proj_abc123');

      const resourceSql = mockSelect.mock.calls[1][0];
      expectSourceExclusion(resourceSql, 'uses');
      expect(mockSelect.mock.calls[1][1]).toEqual(['proj_abc123']);

      expect(graph!.linkedResources.map((r) => r.id)).toEqual(['res_xyz789', 'res_abc456']);
    });
  });
});
