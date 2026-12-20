/**
 * Tests for PARA Conflict Detection Module
 *
 * TDD Phase: RED - Write failing tests first
 *
 * This module implements file-wins conflict detection for PARA filesystem sync.
 * When both the filesystem and DB have been modified, the file always wins
 * (source of truth), but we log a warning when the DB is newer.
 *
 * Module location: src/lib/para/conflict-detection.ts
 *
 * NOTE: The implementation file does NOT exist yet. All tests should FAIL
 * with import errors until conflict-detection.ts is implemented.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// =============================================================================
// Import from non-existent module (will cause import error in RED phase)
// =============================================================================

import {
  checkConflict,
  type ConflictCheckResult,
} from '@/lib/para/conflict-detection';

// =============================================================================
// Test Data Fixtures
// =============================================================================

/** Unix timestamps in milliseconds for testing */
const TIMESTAMPS = {
  /** File was modified at 12:00:00 */
  fileNewer: 1706875200000, // 2024-02-02T12:00:00.000Z
  /** DB was synced at 11:00:00 (1 hour earlier) */
  dbOlder: 1706871600000, // 2024-02-02T11:00:00.000Z
  /** DB was synced at 13:00:00 (1 hour later) */
  dbNewer: 1706878800000, // 2024-02-02T13:00:00.000Z
};

// =============================================================================
// Test Suites
// =============================================================================

describe('PARA Conflict Detection (Phase 4)', () => {
  let consoleWarnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    // Spy on console.warn to verify logging behavior
    consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleWarnSpy.mockRestore();
    vi.clearAllMocks();
  });

  // ===========================================================================
  // Test 4.1: File is newer than DB - Normal sync case
  // ===========================================================================

  describe('checkConflict() - file newer than DB', () => {
    it('should sync when file is newer than DB', () => {
      const result = checkConflict(TIMESTAMPS.fileNewer, TIMESTAMPS.dbOlder);

      expect(result.shouldSync).toBe(true);
      expect(result.hasConflict).toBe(false);
      expect(result.fileMtime).toBe(TIMESTAMPS.fileNewer);
      expect(result.dbSyncedAt).toBe(TIMESTAMPS.dbOlder);
    });

    it('should not log warning when file is newer', () => {
      checkConflict(TIMESTAMPS.fileNewer, TIMESTAMPS.dbOlder);

      expect(consoleWarnSpy).not.toHaveBeenCalled();
    });
  });

  // ===========================================================================
  // Test 4.2: DB is newer than file - File-wins policy with warning
  // ===========================================================================

  describe('checkConflict() - DB newer than file (conflict)', () => {
    it('should warn but still sync when DB is newer (file-wins policy)', () => {
      const result = checkConflict(TIMESTAMPS.fileNewer, TIMESTAMPS.dbNewer);

      // File-wins policy: always sync from file
      expect(result.shouldSync).toBe(true);
      // But mark it as a conflict
      expect(result.hasConflict).toBe(true);
      expect(result.fileMtime).toBe(TIMESTAMPS.fileNewer);
      expect(result.dbSyncedAt).toBe(TIMESTAMPS.dbNewer);
    });

    it('should log warning when DB is newer than file', () => {
      checkConflict(TIMESTAMPS.fileNewer, TIMESTAMPS.dbNewer);

      expect(consoleWarnSpy).toHaveBeenCalledTimes(1);
      expect(consoleWarnSpy).toHaveBeenCalledWith(
        expect.stringContaining('conflict'),
      );
    });

    it('should include timestamps in warning message', () => {
      checkConflict(TIMESTAMPS.fileNewer, TIMESTAMPS.dbNewer);

      const warnCall = consoleWarnSpy.mock.calls[0][0];
      // Warning should mention both timestamps for debugging
      expect(warnCall).toMatch(/file.*mtime|mtime.*file/i);
      expect(warnCall).toMatch(/db.*sync|sync.*db/i);
    });
  });

  // ===========================================================================
  // Test 4.3: DB has no previous sync - First-time sync
  // ===========================================================================

  describe('checkConflict() - no previous DB sync', () => {
    it('should sync when DB has no previous sync (dbSyncedAt is null)', () => {
      const result = checkConflict(TIMESTAMPS.fileNewer, null);

      expect(result.shouldSync).toBe(true);
      expect(result.hasConflict).toBe(false);
      expect(result.fileMtime).toBe(TIMESTAMPS.fileNewer);
      expect(result.dbSyncedAt).toBeNull();
    });

    it('should not log warning for first-time sync', () => {
      checkConflict(TIMESTAMPS.fileNewer, null);

      expect(consoleWarnSpy).not.toHaveBeenCalled();
    });
  });

  // ===========================================================================
  // Test 4.4: Result structure includes all conflict info
  // ===========================================================================

  describe('checkConflict() - result structure', () => {
    it('should include conflict info in result', () => {
      const result = checkConflict(TIMESTAMPS.fileNewer, TIMESTAMPS.dbOlder);

      // Type assertion to verify structure
      expect(result).toMatchObject({
        shouldSync: expect.any(Boolean),
        hasConflict: expect.any(Boolean),
        fileMtime: expect.any(Number),
        dbSyncedAt: expect.any(Number),
      });
    });

    it('should return ConflictCheckResult type with all required fields', () => {
      const result = checkConflict(TIMESTAMPS.fileNewer, TIMESTAMPS.dbOlder);

      // Type guard assertion - verify TypeScript types at compile time
      const _shouldSync: boolean = result.shouldSync;
      const _hasConflict: boolean = result.hasConflict;
      const _fileMtime: number = result.fileMtime;
      const _dbSyncedAt: number | null = result.dbSyncedAt;

      expect(typeof _shouldSync).toBe('boolean');
      expect(typeof _hasConflict).toBe('boolean');
      expect(typeof _fileMtime).toBe('number');
      // dbSyncedAt can be number or null
      expect(_dbSyncedAt === null || typeof _dbSyncedAt === 'number').toBe(true);
    });

    it('should preserve exact timestamps in result', () => {
      const fileMtime = 1706875200123; // With milliseconds
      const dbSyncedAt = 1706871600456;

      const result = checkConflict(fileMtime, dbSyncedAt);

      expect(result.fileMtime).toBe(fileMtime);
      expect(result.dbSyncedAt).toBe(dbSyncedAt);
    });
  });

  // ===========================================================================
  // Test 4.5: Edge cases
  // ===========================================================================

  describe('checkConflict() - edge cases', () => {
    it('should handle equal timestamps (no conflict)', () => {
      const sameTime = TIMESTAMPS.fileNewer;
      const result = checkConflict(sameTime, sameTime);

      // When timestamps are equal, file "wins" (no conflict)
      expect(result.shouldSync).toBe(true);
      expect(result.hasConflict).toBe(false);
      expect(consoleWarnSpy).not.toHaveBeenCalled();
    });

    it('should handle very old file timestamp', () => {
      const veryOld = 0; // Unix epoch
      const result = checkConflict(veryOld, TIMESTAMPS.dbNewer);

      // File-wins policy still applies
      expect(result.shouldSync).toBe(true);
      expect(result.hasConflict).toBe(true);
    });

    it('should handle very large timestamp', () => {
      const farFuture = 9999999999999; // Year 2286
      const result = checkConflict(farFuture, TIMESTAMPS.dbOlder);

      expect(result.shouldSync).toBe(true);
      expect(result.hasConflict).toBe(false);
    });

    it('should handle dbSyncedAt of 0 as valid timestamp (not null)', () => {
      // dbSyncedAt = 0 means synced at Unix epoch, not "never synced"
      const result = checkConflict(TIMESTAMPS.fileNewer, 0);

      expect(result.shouldSync).toBe(true);
      expect(result.hasConflict).toBe(false); // File is newer than epoch
      expect(result.dbSyncedAt).toBe(0);
    });
  });

  // ===========================================================================
  // Test 4.6: Logging behavior validation
  // ===========================================================================

  describe('checkConflict() - logging validation', () => {
    it('should only log once per conflict check', () => {
      // Multiple calls should each log once
      checkConflict(TIMESTAMPS.fileNewer, TIMESTAMPS.dbNewer);
      checkConflict(TIMESTAMPS.fileNewer, TIMESTAMPS.dbNewer);
      checkConflict(TIMESTAMPS.fileNewer, TIMESTAMPS.dbNewer);

      expect(consoleWarnSpy).toHaveBeenCalledTimes(3);
    });

    it('should not log for non-conflict scenarios', () => {
      // File newer than DB
      checkConflict(TIMESTAMPS.fileNewer, TIMESTAMPS.dbOlder);
      // First-time sync
      checkConflict(TIMESTAMPS.fileNewer, null);
      // Equal timestamps
      checkConflict(TIMESTAMPS.fileNewer, TIMESTAMPS.fileNewer);

      expect(consoleWarnSpy).not.toHaveBeenCalled();
    });

    it('should include PARA in warning for context', () => {
      checkConflict(TIMESTAMPS.fileNewer, TIMESTAMPS.dbNewer);

      const warnCall = consoleWarnSpy.mock.calls[0][0];
      // Warning should mention PARA for log filtering
      expect(warnCall).toMatch(/para/i);
    });
  });
});
