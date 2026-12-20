/**
 * PARA Query Functions Unit Tests
 * Right Sidebar Phase 1: Data Layer
 *
 * TDD Phase: RED - Tests written FIRST, expected to FAIL until implementation.
 *
 * Tests for database query functions:
 * - getActiveProjects()
 * - getProjectById()
 * - findProjectByPath()
 *
 * Test ID Convention: SIDEBAR-P1-QUERY-{SEQ}
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock the @/db module before importing the module under test
vi.mock('@/db', () => ({
  db: {
    select: vi.fn(),
  },
}));

// These imports will fail until we implement the module
import {
  getActiveProjects,
  getProjectById,
  findProjectByPath,
} from '@/lib/para/queries';
import { db } from '@/db';
import {
  mockProject1,
  mockProject2,
  mockProject3,
  mockProjectSpecialChars,
} from '../../../fixtures/projects';

// Cast to mock for type safety
const mockSelect = vi.mocked(db.select);

// =============================================================================
// Test Setup
// =============================================================================

describe('PARA Query Functions (Phase 1)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ===========================================================================
  // getActiveProjects() Tests
  // ===========================================================================

  describe('getActiveProjects()', () => {
    // SIDEBAR-P1-QUERY-001: Returns active projects ordered by updatedAt DESC
    it('SIDEBAR-P1-QUERY-001: returns active projects ordered by updatedAt DESC', async () => {
      // Arrange: Mock returns 3 active projects
      mockSelect.mockResolvedValue([mockProject1, mockProject2, mockProject3]);

      // Act
      const result = await getActiveProjects();

      // Assert: Verify query was called with correct SQL
      expect(mockSelect).toHaveBeenCalledTimes(1);
      const callArgs = mockSelect.mock.calls[0];
      expect(callArgs[0]).toContain('WHERE');
      expect(callArgs[0]).toContain('status');
      expect(callArgs[0]).toContain('ORDER BY');
      expect(callArgs[0].toLowerCase()).toContain('updated_at');
      expect(callArgs[0]).toContain('DESC');
      expect(callArgs[1]).toEqual(['active']);

      // Assert: Returns the array
      expect(result).toHaveLength(3);
      expect(result[0]).toEqual(mockProject1);
    });

    // SIDEBAR-P1-QUERY-002: Returns empty array when no active projects exist
    it('SIDEBAR-P1-QUERY-002: returns empty array when no active projects exist', async () => {
      // Arrange: Mock returns empty result
      mockSelect.mockResolvedValue([]);

      // Act
      const result = await getActiveProjects();

      // Assert
      expect(result).toEqual([]);
      expect(result).toHaveLength(0);
    });

    // SIDEBAR-P1-QUERY-003: Returns empty array on database error (graceful degradation)
    it('SIDEBAR-P1-QUERY-003: returns empty array and logs error on database failure', async () => {
      // Arrange: Mock rejects with error
      const dbError = new Error('DB connection failed');
      mockSelect.mockRejectedValue(dbError);

      // Act
      const result = await getActiveProjects();

      // Assert: Returns empty array, not thrown
      expect(result).toEqual([]);
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining('error'),
        expect.anything()
      );
    });

    // SIDEBAR-P1-QUERY-004: Query uses element type ParaProject (TypeScript compile check)
    it('SIDEBAR-P1-QUERY-004: result is typed as ParaProject array', async () => {
      // Arrange
      mockSelect.mockResolvedValue([mockProject1]);

      // Act
      const result = await getActiveProjects();

      // Assert: Type check - accessing ParaProject fields should work
      if (result.length > 0) {
        expect(result[0].id).toBe('proj_abc123');
        expect(result[0].status).toBe('active');
        expect(result[0].priority).toBe('high');
        expect(result[0].path).toBe('Orion/projects/website-redesign');
      }
    });
  });

  // ===========================================================================
  // getProjectById() Tests
  // ===========================================================================

  describe('getProjectById()', () => {
    // SIDEBAR-P1-QUERY-010: Returns project when ID exists
    it('SIDEBAR-P1-QUERY-010: returns project when ID exists', async () => {
      // Arrange
      mockSelect.mockResolvedValue([mockProject1]);

      // Act
      const result = await getProjectById('proj_abc123');

      // Assert: Query called with correct parameters
      expect(mockSelect).toHaveBeenCalledTimes(1);
      const callArgs = mockSelect.mock.calls[0];
      expect(callArgs[0]).toContain('WHERE');
      expect(callArgs[0]).toContain('id');
      expect(callArgs[1]).toEqual(['proj_abc123']);

      // Assert: Returns the project object
      expect(result).toEqual(mockProject1);
      expect(result?.id).toBe('proj_abc123');
    });

    // SIDEBAR-P1-QUERY-011: Returns null when ID does not exist
    it('SIDEBAR-P1-QUERY-011: returns null when ID does not exist', async () => {
      // Arrange: Empty result
      mockSelect.mockResolvedValue([]);

      // Act
      const result = await getProjectById('proj_nonexistent');

      // Assert
      expect(result).toBeNull();
    });

    // SIDEBAR-P1-QUERY-012: Returns null on database error
    it('SIDEBAR-P1-QUERY-012: returns null and logs error on database failure', async () => {
      // Arrange
      const dbError = new Error('Database timeout');
      mockSelect.mockRejectedValue(dbError);

      // Act
      const result = await getProjectById('proj_error');

      // Assert
      expect(result).toBeNull();
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining('error'),
        expect.anything()
      );
    });

    // SIDEBAR-P1-QUERY-013: Handles empty string ID
    it('SIDEBAR-P1-QUERY-013: handles empty string ID gracefully', async () => {
      // Arrange: Query returns nothing for empty ID
      mockSelect.mockResolvedValue([]);

      // Act
      const result = await getProjectById('');

      // Assert: Still executes query, returns null
      expect(mockSelect).toHaveBeenCalledTimes(1);
      expect(result).toBeNull();
    });
  });

  // ===========================================================================
  // findProjectByPath() Tests
  // ===========================================================================

  describe('findProjectByPath()', () => {
    // SIDEBAR-P1-QUERY-020: Returns project when path matches
    it('SIDEBAR-P1-QUERY-020: returns project when path matches', async () => {
      // Arrange
      mockSelect.mockResolvedValue([mockProject1]);

      // Act
      const result = await findProjectByPath('Orion/projects/website-redesign');

      // Assert: Query called with correct parameters
      expect(mockSelect).toHaveBeenCalledTimes(1);
      const callArgs = mockSelect.mock.calls[0];
      expect(callArgs[0]).toContain('WHERE');
      expect(callArgs[0]).toContain('path');
      expect(callArgs[1]).toEqual(['Orion/projects/website-redesign']);

      // Assert: Returns the project object
      expect(result).toEqual(mockProject1);
      expect(result?.path).toBe('Orion/projects/website-redesign');
    });

    // SIDEBAR-P1-QUERY-021: Returns null when path does not exist
    it('SIDEBAR-P1-QUERY-021: returns null when path does not exist', async () => {
      // Arrange
      mockSelect.mockResolvedValue([]);

      // Act
      const result = await findProjectByPath('Orion/projects/unknown');

      // Assert
      expect(result).toBeNull();
    });

    // SIDEBAR-P1-QUERY-022: Returns null on database error
    it('SIDEBAR-P1-QUERY-022: returns null and logs error on database failure', async () => {
      // Arrange
      const dbError = new Error('Query failed');
      mockSelect.mockRejectedValue(dbError);

      // Act
      const result = await findProjectByPath('some/path');

      // Assert
      expect(result).toBeNull();
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining('error'),
        expect.anything()
      );
    });

    // SIDEBAR-P1-QUERY-023: Handles paths with special characters
    it('SIDEBAR-P1-QUERY-023: handles paths with special characters', async () => {
      // Arrange
      mockSelect.mockResolvedValue([mockProjectSpecialChars]);

      // Act
      const result = await findProjectByPath('Orion/projects/My Project (2026)');

      // Assert: Query executes with exact path string
      expect(mockSelect).toHaveBeenCalledTimes(1);
      const callArgs = mockSelect.mock.calls[0];
      expect(callArgs[1]).toEqual(['Orion/projects/My Project (2026)']);
      expect(result).toEqual(mockProjectSpecialChars);
      expect(result?.name).toBe('My Project (2026)');
    });
  });
});
