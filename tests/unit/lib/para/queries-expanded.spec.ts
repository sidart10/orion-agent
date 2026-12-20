/**
 * Phase 1+2: Expanded Query Layer Tests
 *
 * Tests for all query functions added in Phase 1 (areas, resources, inbox,
 * contacts, cross-entity) and Phase 2 (junction-based queries).
 *
 * Source: src/lib/para/queries.ts
 *
 * Test ID Convention: PARA-QUERY-{SEQ}
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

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
  getActiveAreas,
  getAreaById,
  findAreaByPath,
  getActiveResources,
  getResourceById,

  getUnprocessedInboxItems,
  getInboxItemById,
  getContacts,
  getContactById,
  getProjectsByArea,
  getProjectWithArea,
  getProjectsWithoutArea,
  getResourcesForProject,
  getResourcesForArea,
  getProjectsForResource,
  getAreasForResource,
  getAllProjects,
  getProjectsByStatus,
  getAllAreas,
  getAreasByStatus,
  getArchivedEntities,
} from '@/lib/para/queries';

const mockSelect = vi.mocked(db.select);

// =============================================================================
// Test Fixtures
// =============================================================================

const mockArea1 = {
  id: 'area_business',
  name: 'Business',
  status: 'active',
  reviewCadence: null,
  path: '~/Orion/areas/business',
  metadata: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-02-01T00:00:00.000Z',
  fileMtime: 1706745600,
  syncedAt: '2026-02-01T00:00:00.000Z',
};

const mockArea2 = {
  id: 'area_career',
  name: 'Career',
  status: 'active',
  reviewCadence: null,
  path: '~/Orion/areas/career',
  metadata: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-02-01T00:00:00.000Z',
  fileMtime: 1706745600,
  syncedAt: '2026-02-01T00:00:00.000Z',
};

const mockResource1 = {
  id: 'res_docs',
  name: 'Documentation',
  status: 'active',
  category: 'documentation',
  path: '~/Orion/resources/documentation',
  metadata: null,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-02-01T00:00:00.000Z',
  file_mtime: 1706745600,
  synced_at: '2026-02-01T00:00:00.000Z',
};

const mockInboxItem1 = {
  id: 'inbox_001',
  type: 'capture',
  source: 'quick-add',
  priorityScore: 50,
  processed: 0,
  path: '~/Orion/inbox/capture-001',
  metadata: null,
  createdAt: '2026-02-08T00:00:00.000Z',
  updatedAt: '2026-02-08T00:00:00.000Z',
  fileMtime: 1707350400,
  syncedAt: '2026-02-08T00:00:00.000Z',
};

const mockContact1 = {
  id: 'cont_abc',
  name: 'John Doe',
  type: 'person',
  email: 'john@example.com',
  relationship: 'colleague',
  path: '~/Orion/contacts/john-doe',
  metadata: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-02-01T00:00:00.000Z',
  fileMtime: 1706745600,
  syncedAt: '2026-02-01T00:00:00.000Z',
};

const mockProject1 = {
  id: 'proj_abc',
  name: 'Website Redesign',
  status: 'active',
  priority: 'high',
  deadline: '2026-06-01',
  areaId: 'area_business',
  path: '~/Orion/projects/website-redesign',
  metadata: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-02-01T00:00:00.000Z',
  fileMtime: 1706745600,
  syncedAt: '2026-02-01T00:00:00.000Z',
};

describe('Phase 1: Expanded Query Layer', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  describe('getActiveAreas', () => {
    it('PARA-QUERY-001: returns active areas ordered by name', async () => {
      mockSelect.mockResolvedValueOnce([mockArea1, mockArea2]);
      const areas = await getActiveAreas();
      expect(areas).toHaveLength(2);
      expect(areas[0]).toEqual(mockArea1);
      const sql = mockSelect.mock.calls[0][0] as string;
      expect(sql).toContain('para_areas');
      expect(sql).toContain('active');
      expect(sql).toContain('ORDER BY');
      expect(sql).toContain('name');
    });
    it('PARA-QUERY-002: returns empty array on error', async () => {
      mockSelect.mockRejectedValueOnce(new Error('DB error'));
      expect(await getActiveAreas()).toEqual([]);
    });
    it('PARA-QUERY-003: returns empty array when no active areas', async () => {
      mockSelect.mockResolvedValueOnce([]);
      expect(await getActiveAreas()).toEqual([]);
    });
  });

  describe('getAreaById', () => {
    it('PARA-QUERY-004: returns area when found', async () => {
      mockSelect.mockResolvedValueOnce([mockArea1]);
      const area = await getAreaById('area_business');
      expect(area).not.toBeNull();
      expect(area!.id).toBe('area_business');
      expect(mockSelect).toHaveBeenCalledWith(expect.stringContaining('para_areas'), ['area_business']);
    });
    it('PARA-QUERY-005: returns null when not found', async () => {
      mockSelect.mockResolvedValueOnce([]);
      expect(await getAreaById('area_nonexistent')).toBeNull();
    });
    it('PARA-QUERY-006: returns null on database error', async () => {
      mockSelect.mockRejectedValueOnce(new Error('DB error'));
      expect(await getAreaById('area_business')).toBeNull();
    });
  });

  describe('findAreaByPath', () => {
    it('PARA-QUERY-007: returns area when path matches', async () => {
      mockSelect.mockResolvedValueOnce([mockArea1]);
      const area = await findAreaByPath('~/Orion/areas/business');
      expect(area).not.toBeNull();
      expect(mockSelect).toHaveBeenCalledWith(expect.stringContaining('path'), ['~/Orion/areas/business']);
    });
    it('PARA-QUERY-008: returns null when path not found', async () => {
      mockSelect.mockResolvedValueOnce([]);
      expect(await findAreaByPath('~/Orion/areas/nonexistent')).toBeNull();
    });
    it('PARA-QUERY-009: returns null on database error', async () => {
      mockSelect.mockRejectedValueOnce(new Error('DB error'));
      expect(await findAreaByPath('~/Orion/areas/business')).toBeNull();
    });
  });

  describe('getActiveResources', () => {
    it('PARA-QUERY-010: returns empty array when no resources', async () => {
      mockSelect.mockResolvedValueOnce([]);
      expect(await getActiveResources()).toEqual([]);
    });
    it('PARA-QUERY-011: returns active resources', async () => {
      mockSelect.mockResolvedValueOnce([mockResource1]);
      const resources = await getActiveResources();
      expect(resources).toHaveLength(1);
      const sql = mockSelect.mock.calls[0][0] as string;
      expect(sql).toContain('para_resources');
      expect(sql).toContain('active');
    });
    it('PARA-QUERY-012: returns empty array on error', async () => {
      mockSelect.mockRejectedValueOnce(new Error('DB error'));
      expect(await getActiveResources()).toEqual([]);
    });
  });

  describe('getResourceById', () => {
    it('PARA-QUERY-013: returns null for non-existent', async () => {
      mockSelect.mockResolvedValueOnce([]);
      expect(await getResourceById('res_nonexistent')).toBeNull();
    });
    it('PARA-QUERY-014: returns resource when found', async () => {
      mockSelect.mockResolvedValueOnce([mockResource1]);
      const r = await getResourceById('res_docs');
      expect(r!.id).toBe('res_docs');
      expect(mockSelect).toHaveBeenCalledWith(expect.stringContaining('para_resources'), ['res_docs']);
    });
    it('PARA-QUERY-015: returns null on error', async () => {
      mockSelect.mockRejectedValueOnce(new Error('DB error'));
      expect(await getResourceById('res_docs')).toBeNull();
    });
  });


  describe('getUnprocessedInboxItems', () => {
    it('PARA-QUERY-020: returns unprocessed items', async () => {
      mockSelect.mockResolvedValueOnce([mockInboxItem1]);
      const items = await getUnprocessedInboxItems();
      expect(items).toHaveLength(1);
      const sql = mockSelect.mock.calls[0][0] as string;
      expect(sql).toContain('para_inbox_items');
      expect(sql).toContain('processed = 0');
    });
    it('PARA-QUERY-021: returns empty when all processed', async () => {
      mockSelect.mockResolvedValueOnce([]);
      expect(await getUnprocessedInboxItems()).toEqual([]);
    });
    it('PARA-QUERY-022: returns empty on error', async () => {
      mockSelect.mockRejectedValueOnce(new Error('DB error'));
      expect(await getUnprocessedInboxItems()).toEqual([]);
    });
  });

  describe('getInboxItemById', () => {
    it('PARA-QUERY-023: returns null when not found', async () => {
      mockSelect.mockResolvedValueOnce([]);
      expect(await getInboxItemById('inbox_nonexistent')).toBeNull();
    });
    it('PARA-QUERY-024: returns item when found', async () => {
      mockSelect.mockResolvedValueOnce([mockInboxItem1]);
      const item = await getInboxItemById('inbox_001');
      expect(item!.id).toBe('inbox_001');
      expect(mockSelect).toHaveBeenCalledWith(expect.stringContaining('para_inbox_items'), ['inbox_001']);
    });
    it('PARA-QUERY-025: returns null on error', async () => {
      mockSelect.mockRejectedValueOnce(new Error('DB error'));
      expect(await getInboxItemById('inbox_001')).toBeNull();
    });
  });

  describe('getContacts', () => {
    it('PARA-QUERY-030: returns all contacts', async () => {
      mockSelect.mockResolvedValueOnce([mockContact1]);
      const contacts = await getContacts();
      expect(contacts).toHaveLength(1);
      const sql = mockSelect.mock.calls[0][0] as string;
      expect(sql).toContain('para_contacts');
      expect(sql).toContain('ORDER BY');
    });
    it('PARA-QUERY-031: returns empty when none', async () => {
      mockSelect.mockResolvedValueOnce([]);
      expect(await getContacts()).toEqual([]);
    });
    it('PARA-QUERY-032: returns empty on error', async () => {
      mockSelect.mockRejectedValueOnce(new Error('DB error'));
      expect(await getContacts()).toEqual([]);
    });
  });

  describe('getContactById', () => {
    it('PARA-QUERY-033: returns null when not found', async () => {
      mockSelect.mockResolvedValueOnce([]);
      expect(await getContactById('cont_nonexistent')).toBeNull();
    });
    it('PARA-QUERY-034: returns contact when found', async () => {
      mockSelect.mockResolvedValueOnce([mockContact1]);
      const c = await getContactById('cont_abc');
      expect(c!.id).toBe('cont_abc');
      expect(mockSelect).toHaveBeenCalledWith(expect.stringContaining('para_contacts'), ['cont_abc']);
    });
    it('PARA-QUERY-035: returns null on error', async () => {
      mockSelect.mockRejectedValueOnce(new Error('DB error'));
      expect(await getContactById('cont_abc')).toBeNull();
    });
  });

  describe('getProjectsByArea', () => {
    it('PARA-QUERY-040: returns projects linked to area', async () => {
      mockSelect.mockResolvedValueOnce([mockProject1]);
      const projects = await getProjectsByArea('area_business');
      expect(projects).toHaveLength(1);
      expect(mockSelect).toHaveBeenCalledWith(expect.stringContaining('area_id'), ['area_business']);
    });
    it('PARA-QUERY-041: returns empty when none', async () => {
      mockSelect.mockResolvedValueOnce([]);
      expect(await getProjectsByArea('area_empty')).toEqual([]);
    });
    it('PARA-QUERY-042: returns empty on error', async () => {
      mockSelect.mockRejectedValueOnce(new Error('DB error'));
      expect(await getProjectsByArea('area_business')).toEqual([]);
    });
  });

  describe('getProjectWithArea', () => {
    it('PARA-QUERY-043: returns project with joined area name', async () => {
      mockSelect.mockResolvedValueOnce([{ ...mockProject1, areaName: 'Business' }]);
      const p = await getProjectWithArea('proj_abc');
      expect(p!.areaName).toBe('Business');
      const sql = mockSelect.mock.calls[0][0] as string;
      expect(sql).toContain('LEFT JOIN');
      expect(sql).toContain('para_areas');
      expect(sql).toContain('areaName');
    });
    it('PARA-QUERY-044: returns null areaName when no area', async () => {
      mockSelect.mockResolvedValueOnce([{ ...mockProject1, areaId: null, areaName: null }]);
      const p = await getProjectWithArea('proj_abc');
      expect(p!.areaName).toBeNull();
    });
    it('PARA-QUERY-045: returns null when not found', async () => {
      mockSelect.mockResolvedValueOnce([]);
      expect(await getProjectWithArea('proj_nonexistent')).toBeNull();
    });
    it('PARA-QUERY-046: returns null on error', async () => {
      mockSelect.mockRejectedValueOnce(new Error('DB error'));
      expect(await getProjectWithArea('proj_abc')).toBeNull();
    });
  });

  describe('getProjectsWithoutArea', () => {
    it('PARA-QUERY-047: returns unlinked projects', async () => {
      mockSelect.mockResolvedValueOnce([{ ...mockProject1, id: 'proj_orphan', areaId: null }]);
      const projects = await getProjectsWithoutArea();
      expect(projects).toHaveLength(1);
      const sql = mockSelect.mock.calls[0][0] as string;
      expect(sql).toContain('area_id IS NULL');
      expect(sql).toContain('active');
    });
    it('PARA-QUERY-048: returns empty when all have areas', async () => {
      mockSelect.mockResolvedValueOnce([]);
      expect(await getProjectsWithoutArea()).toEqual([]);
    });
    it('PARA-QUERY-049: returns empty on error', async () => {
      mockSelect.mockRejectedValueOnce(new Error('DB error'));
      expect(await getProjectsWithoutArea()).toEqual([]);
    });
  });
});

describe('Phase 2: Junction Table Queries', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  describe('getResourcesForProject', () => {
    it('PARA-QUERY-050: returns resources via junction table', async () => {
      mockSelect.mockResolvedValueOnce([mockResource1]);
      const r = await getResourcesForProject('proj_abc');
      expect(r).toHaveLength(1);
      const sql = mockSelect.mock.calls[0][0] as string;
      expect(sql).toContain('para_resource_projects');
      expect(sql).toContain('JOIN');
      expect(mockSelect).toHaveBeenCalledWith(expect.stringContaining('para_resource_projects'), ['proj_abc']);
    });
    it('PARA-QUERY-051: returns empty when none linked', async () => {
      mockSelect.mockResolvedValueOnce([]);
      expect(await getResourcesForProject('proj_lonely')).toEqual([]);
    });
    it('PARA-QUERY-052: returns empty on error', async () => {
      mockSelect.mockRejectedValueOnce(new Error('DB error'));
      expect(await getResourcesForProject('proj_abc')).toEqual([]);
    });
  });

  describe('getResourcesForArea', () => {
    it('PARA-QUERY-053: queries via para_resource_areas junction', async () => {
      mockSelect.mockResolvedValueOnce([mockResource1]);
      const r = await getResourcesForArea('area_business');
      expect(r).toHaveLength(1);
      const sql = mockSelect.mock.calls[0][0] as string;
      expect(sql).toContain('para_resource_areas');
      expect(sql).toContain('JOIN');
      expect(mockSelect).toHaveBeenCalledWith(expect.stringContaining('para_resource_areas'), ['area_business']);
    });
    it('PARA-QUERY-054: returns empty when none linked', async () => {
      mockSelect.mockResolvedValueOnce([]);
      expect(await getResourcesForArea('area_empty')).toEqual([]);
    });
    it('PARA-QUERY-055: returns empty on error', async () => {
      mockSelect.mockRejectedValueOnce(new Error('DB error'));
      expect(await getResourcesForArea('area_business')).toEqual([]);
    });
  });

  describe('getProjectsForResource (reverse lookup)', () => {
    it('PARA-QUERY-056: returns projects for a resource', async () => {
      mockSelect.mockResolvedValueOnce([mockProject1]);
      const p = await getProjectsForResource('res_docs');
      expect(p).toHaveLength(1);
      expect(p[0].id).toBe('proj_abc');
      const sql = mockSelect.mock.calls[0][0] as string;
      expect(sql).toContain('para_resource_projects');
      expect(sql).toContain('resource_id');
      expect(mockSelect).toHaveBeenCalledWith(expect.stringContaining('para_resource_projects'), ['res_docs']);
    });
    it('PARA-QUERY-057: returns empty when no projects', async () => {
      mockSelect.mockResolvedValueOnce([]);
      expect(await getProjectsForResource('res_orphan')).toEqual([]);
    });
    it('PARA-QUERY-058: returns empty on error', async () => {
      mockSelect.mockRejectedValueOnce(new Error('DB error'));
      expect(await getProjectsForResource('res_docs')).toEqual([]);
    });
  });

  describe('getAreasForResource (reverse lookup)', () => {
    it('PARA-QUERY-059: returns areas for a resource', async () => {
      mockSelect.mockResolvedValueOnce([mockArea1]);
      const a = await getAreasForResource('res_docs');
      expect(a).toHaveLength(1);
      expect(a[0].id).toBe('area_business');
      const sql = mockSelect.mock.calls[0][0] as string;
      expect(sql).toContain('para_resource_areas');
      expect(sql).toContain('resource_id');
      expect(mockSelect).toHaveBeenCalledWith(expect.stringContaining('para_resource_areas'), ['res_docs']);
    });
    it('PARA-QUERY-060: returns empty when no areas', async () => {
      mockSelect.mockResolvedValueOnce([]);
      expect(await getAreasForResource('res_orphan')).toEqual([]);
    });
    it('PARA-QUERY-061: returns empty on error', async () => {
      mockSelect.mockRejectedValueOnce(new Error('DB error'));
      expect(await getAreasForResource('res_docs')).toEqual([]);
    });
  });
});

// =============================================================================
// Phase 1 PARA Infrastructure: Status-Filtered Queries
// =============================================================================

const mockCompletedProject = {
  ...mockProject1,
  id: 'proj_done',
  name: 'Completed Project',
  status: 'completed',
};

const mockArchivedProject = {
  ...mockProject1,
  id: 'proj_archived',
  name: 'Archived Project',
  status: 'archived',
};

const mockDormantArea = {
  ...mockArea1,
  id: 'area_dormant',
  name: 'Dormant Area',
  status: 'dormant',
};

const mockArchivedArea = {
  ...mockArea1,
  id: 'area_archived',
  name: 'Archived Area',
  status: 'archived',
};

describe('PARA Infrastructure Fixes: Status-Filtered Queries', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  describe('getAllProjects', () => {
    it('PARA-INFRA-001: returns all projects regardless of status', async () => {
      mockSelect.mockResolvedValueOnce([mockProject1, mockCompletedProject, mockArchivedProject]);
      const projects = await getAllProjects();
      expect(projects).toHaveLength(3);
      const sql = mockSelect.mock.calls[0][0] as string;
      expect(sql).toContain('para_projects');
      expect(sql).not.toContain('WHERE');
      expect(sql).toContain('ORDER BY');
      expect(sql).toContain('updated_at');
      expect(sql).toContain('DESC');
    });
    it('PARA-INFRA-002: returns empty array when no projects', async () => {
      mockSelect.mockResolvedValueOnce([]);
      expect(await getAllProjects()).toEqual([]);
    });
    it('PARA-INFRA-003: returns empty array on error', async () => {
      mockSelect.mockRejectedValueOnce(new Error('DB error'));
      expect(await getAllProjects()).toEqual([]);
    });
  });

  describe('getProjectsByStatus', () => {
    it('PARA-INFRA-004: returns projects with matching status', async () => {
      mockSelect.mockResolvedValueOnce([mockCompletedProject]);
      const projects = await getProjectsByStatus('completed');
      expect(projects).toHaveLength(1);
      expect(projects[0].status).toBe('completed');
      expect(mockSelect).toHaveBeenCalledWith(
        expect.stringContaining('WHERE status = ?'),
        ['completed']
      );
    });
    it('PARA-INFRA-005: returns archived projects', async () => {
      mockSelect.mockResolvedValueOnce([mockArchivedProject]);
      const projects = await getProjectsByStatus('archived');
      expect(projects).toHaveLength(1);
      expect(mockSelect).toHaveBeenCalledWith(
        expect.stringContaining('status'),
        ['archived']
      );
    });
    it('PARA-INFRA-006: returns empty array when no match', async () => {
      mockSelect.mockResolvedValueOnce([]);
      expect(await getProjectsByStatus('cancelled')).toEqual([]);
    });
    it('PARA-INFRA-007: returns empty array on error', async () => {
      mockSelect.mockRejectedValueOnce(new Error('DB error'));
      expect(await getProjectsByStatus('active')).toEqual([]);
    });
  });

  describe('getAllAreas', () => {
    it('PARA-INFRA-008: returns all areas regardless of status', async () => {
      mockSelect.mockResolvedValueOnce([mockArea1, mockDormantArea, mockArchivedArea]);
      const areas = await getAllAreas();
      expect(areas).toHaveLength(3);
      const sql = mockSelect.mock.calls[0][0] as string;
      expect(sql).toContain('para_areas');
      expect(sql).not.toContain('WHERE');
      expect(sql).toContain('ORDER BY');
      expect(sql).toContain('name');
      expect(sql).toContain('ASC');
    });
    it('PARA-INFRA-009: returns empty array when no areas', async () => {
      mockSelect.mockResolvedValueOnce([]);
      expect(await getAllAreas()).toEqual([]);
    });
    it('PARA-INFRA-010: returns empty array on error', async () => {
      mockSelect.mockRejectedValueOnce(new Error('DB error'));
      expect(await getAllAreas()).toEqual([]);
    });
  });

  describe('getAreasByStatus', () => {
    it('PARA-INFRA-011: returns areas with matching status', async () => {
      mockSelect.mockResolvedValueOnce([mockDormantArea]);
      const areas = await getAreasByStatus('dormant');
      expect(areas).toHaveLength(1);
      expect(areas[0].status).toBe('dormant');
      expect(mockSelect).toHaveBeenCalledWith(
        expect.stringContaining('WHERE status = ?'),
        ['dormant']
      );
    });
    it('PARA-INFRA-012: returns archived areas', async () => {
      mockSelect.mockResolvedValueOnce([mockArchivedArea]);
      const areas = await getAreasByStatus('archived');
      expect(areas).toHaveLength(1);
      expect(mockSelect).toHaveBeenCalledWith(
        expect.stringContaining('status'),
        ['archived']
      );
    });
    it('PARA-INFRA-013: returns empty array on error', async () => {
      mockSelect.mockRejectedValueOnce(new Error('DB error'));
      expect(await getAreasByStatus('active')).toEqual([]);
    });
  });

  describe('getArchivedEntities', () => {
    it('PARA-INFRA-014: returns both archived projects and areas', async () => {
      mockSelect
        .mockResolvedValueOnce([mockArchivedProject])  // getProjectsByStatus('archived')
        .mockResolvedValueOnce([mockArchivedArea]);     // getAreasByStatus('archived')
      const result = await getArchivedEntities();
      expect(result.projects).toHaveLength(1);
      expect(result.projects[0].id).toBe('proj_archived');
      expect(result.areas).toHaveLength(1);
      expect(result.areas[0].id).toBe('area_archived');
    });
    it('PARA-INFRA-015: returns empty arrays when nothing archived', async () => {
      mockSelect
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]);
      const result = await getArchivedEntities();
      expect(result.projects).toEqual([]);
      expect(result.areas).toEqual([]);
    });
    it('PARA-INFRA-016: handles partial failures gracefully', async () => {
      mockSelect
        .mockRejectedValueOnce(new Error('DB error'))
        .mockResolvedValueOnce([mockArchivedArea]);
      const result = await getArchivedEntities();
      expect(result.projects).toEqual([]);
      expect(result.areas).toHaveLength(1);
    });
  });
});
