/**
 * Mock ParaProject Data Fixtures
 * Right Sidebar Phase 1: Data Layer
 *
 * Factory functions and constants for ParaProject test data.
 * Used by: queries.spec.ts, projectStore.spec.ts
 */

import type { ParaProject } from '@/db/schema/para';

// =============================================================================
// Mock Project Constants
// =============================================================================

/**
 * Mock project 1 - Active project with deadline and area
 */
export const mockProject1: ParaProject = {
  id: 'proj_abc123',
  name: 'Website Redesign',
  status: 'active',
  priority: 'high',
  deadline: '2026-03-15T00:00:00Z',
  areaId: 'area_work',
  path: 'Orion/projects/website-redesign',
  metadata: JSON.stringify({ stakeholders: ['Alice', 'Bob'] }),
  createdAt: '2026-01-15T10:00:00Z',
  updatedAt: '2026-02-01T14:30:00Z',
  fileMtime: 1706794200000,
  syncedAt: '2026-02-01T14:35:00Z',
  heartbeatCadence: null,
  description: null,
  tags: null,
  owner: null,
  goal: null,
  startDate: null,
  estimatedCompletion: null,
  progress: null,
  externalPath: null,
  externalType: null,
  kind: null,
};

/**
 * Mock project 2 - Active project without deadline
 */
export const mockProject2: ParaProject = {
  id: 'proj_def456',
  name: 'Mobile App v2',
  status: 'active',
  priority: 'medium',
  deadline: null,
  areaId: 'area_work',
  path: 'Orion/projects/mobile-app-v2',
  metadata: null,
  createdAt: '2026-01-20T09:00:00Z',
  updatedAt: '2026-01-28T16:00:00Z',
  fileMtime: 1706457600000,
  syncedAt: '2026-01-28T16:05:00Z',
  heartbeatCadence: null,
  description: null,
  tags: null,
  owner: null,
  goal: null,
  startDate: null,
  estimatedCompletion: null,
  progress: null,
  externalPath: null,
  externalType: null,
  kind: null,
};

/**
 * Mock project 3 - Active project with low priority
 */
export const mockProject3: ParaProject = {
  id: 'proj_ghi789',
  name: 'Documentation Update',
  status: 'active',
  priority: 'low',
  deadline: null,
  areaId: null,
  path: 'Orion/projects/documentation-update',
  metadata: JSON.stringify({ tags: ['docs'] }),
  createdAt: '2026-01-25T11:00:00Z',
  updatedAt: '2026-01-27T09:00:00Z',
  fileMtime: 1706346000000,
  syncedAt: '2026-01-27T09:05:00Z',
  heartbeatCadence: null,
  description: null,
  tags: null,
  owner: null,
  goal: null,
  startDate: null,
  estimatedCompletion: null,
  progress: null,
  externalPath: null,
  externalType: null,
  kind: null,
};

/**
 * Mock project - Paused (not active)
 */
export const mockProjectPaused: ParaProject = {
  id: 'proj_paused',
  name: 'On Hold Project',
  status: 'paused',
  priority: 'low',
  deadline: null,
  areaId: null,
  path: 'Orion/projects/on-hold',
  metadata: null,
  createdAt: '2025-12-01T00:00:00Z',
  updatedAt: '2025-12-15T00:00:00Z',
  fileMtime: null,
  syncedAt: null,
  heartbeatCadence: null,
  description: null,
  tags: null,
  owner: null,
  goal: null,
  startDate: null,
  estimatedCompletion: null,
  progress: null,
  externalPath: null,
  externalType: null,
  kind: null,
};

/**
 * Mock project - Completed (not active)
 */
export const mockProjectCompleted: ParaProject = {
  id: 'proj_completed',
  name: 'Finished Project',
  status: 'completed',
  priority: 'high',
  deadline: '2026-01-01T00:00:00Z',
  areaId: 'area_work',
  path: 'Orion/projects/finished',
  metadata: null,
  createdAt: '2025-10-01T00:00:00Z',
  updatedAt: '2026-01-02T00:00:00Z',
  fileMtime: 1704153600000,
  syncedAt: '2026-01-02T00:05:00Z',
  heartbeatCadence: null,
  description: null,
  tags: null,
  owner: null,
  goal: null,
  startDate: null,
  estimatedCompletion: null,
  progress: null,
  externalPath: null,
  externalType: null,
  kind: null,
};

/**
 * Mock project - With special characters in path
 */
export const mockProjectSpecialChars: ParaProject = {
  id: 'proj_special',
  name: 'My Project (2026)',
  status: 'active',
  priority: 'medium',
  deadline: null,
  areaId: null,
  path: 'Orion/projects/My Project (2026)',
  metadata: null,
  createdAt: '2026-02-01T00:00:00Z',
  updatedAt: '2026-02-01T12:00:00Z',
  fileMtime: 1706788800000,
  syncedAt: '2026-02-01T12:05:00Z',
  heartbeatCadence: null,
  description: null,
  tags: null,
  owner: null,
  goal: null,
  startDate: null,
  estimatedCompletion: null,
  progress: null,
  externalPath: null,
  externalType: null,
  kind: null,
};

// =============================================================================
// Factory Functions
// =============================================================================

/**
 * Creates a ParaProject with default values and optional overrides
 */
export function createMockProject(overrides: Partial<ParaProject> = {}): ParaProject {
  const now = new Date().toISOString();
  const id = `proj_${Date.now()}${Math.random().toString(36).slice(2, 8)}`;
  return {
    id,
    name: 'Test Project',
    status: 'active',
    priority: 'medium',
    deadline: null,
    areaId: null,
    path: `Orion/projects/test-${id}`,
    metadata: null,
    createdAt: now,
    updatedAt: now,
    fileMtime: Date.now(),
    syncedAt: now,
    heartbeatCadence: null,
    description: null,
    tags: null,
    owner: null,
    goal: null,
    startDate: null,
    estimatedCompletion: null,
    progress: null,
    externalPath: null,
    externalType: null,
    kind: null,
    ...overrides,
  };
}

/**
 * Creates an active project
 */
export function createActiveProject(overrides: Partial<ParaProject> = {}): ParaProject {
  return createMockProject({
    status: 'active',
    ...overrides,
  });
}

/**
 * Creates a paused project
 */
export function createPausedProject(overrides: Partial<ParaProject> = {}): ParaProject {
  return createMockProject({
    status: 'paused',
    ...overrides,
  });
}

/**
 * Creates a completed project
 */
export function createCompletedProject(overrides: Partial<ParaProject> = {}): ParaProject {
  return createMockProject({
    status: 'completed',
    ...overrides,
  });
}

/**
 * Creates a project with a deadline
 */
export function createProjectWithDeadline(
  deadline: string,
  overrides: Partial<ParaProject> = {}
): ParaProject {
  return createMockProject({
    deadline,
    priority: 'high',
    ...overrides,
  });
}

// =============================================================================
// Test ID Constants
// =============================================================================

export const TEST_PROJECT_IDS = {
  active1: 'proj_abc123',
  active2: 'proj_def456',
  active3: 'proj_ghi789',
  paused: 'proj_paused',
  completed: 'proj_completed',
  nonexistent: 'proj_nonexistent',
  special: 'proj_special',
} as const;

export const TEST_PROJECT_PATHS = {
  websiteRedesign: 'Orion/projects/website-redesign',
  mobileApp: 'Orion/projects/mobile-app-v2',
  documentation: 'Orion/projects/documentation-update',
  unknown: 'Orion/projects/unknown',
  specialChars: 'Orion/projects/My Project (2026)',
} as const;
