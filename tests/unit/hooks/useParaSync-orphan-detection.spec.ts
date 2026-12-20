/**
 * useParaSync Orphan Detection Tests
 *
 * Phase 2+4: Detect PARA projects/areas in SQLite whose filesystem directories
 * no longer exist, and mark them as status='archived'.
 *
 * Tests cover:
 * - checkForOrphans() standalone function
 * - Safety guardrail (Phase 4): skip cleanup when <30% of DB entries found on disk
 * - Periodic timer in useParaSync() hook
 * - Startup orphan cleanup in performInitialSync()
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, cleanup, waitFor } from '@testing-library/react';

// =============================================================================
// Mocks Setup
// =============================================================================

const mockListen = vi.fn();
const mockInvoke = vi.fn();

vi.mock('@tauri-apps/api/event', () => ({
  listen: (...args: unknown[]) => mockListen(...args),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

// Mock filesystem APIs
const mockReadDir = vi.fn();
const mockGetHomeDir = vi.fn().mockReturnValue('/Users/test');

vi.mock('@tauri-apps/plugin-fs', () => ({
  readDir: (...args: unknown[]) => mockReadDir(...args),
  BaseDirectory: { Home: 'Home' },
}));

vi.mock('@tauri-apps/api/path', () => ({}));

vi.mock('@/lib/path-service', () => ({
  ORION_ROOT: 'Orion',
  PROJECTS_DIR: 'Projects',
  AREAS_DIR: 'Areas',
  RESOURCES_DIR: 'Resources',
  ARCHIVE_DIR: 'Archive',
  INBOX_DIR: 'Inbox',
  ORION_SYSTEM_DIR: '.orion',
  META_YAML: '_meta.yaml',
  CLAUDE_MD: 'CLAUDE.md',
  CONFIG_YAML: 'config.yaml',
  getHomeDir: () => mockGetHomeDir(),
  getOrionRoot: () => `${mockGetHomeDir()}/Orion`,
  getProjectsDir: () => `${mockGetHomeDir()}/Orion/Projects`,
  getAreasDir: () => `${mockGetHomeDir()}/Orion/Areas`,
  getResourcesDir: () => `${mockGetHomeDir()}/Orion/Resources`,
  getArchiveDir: () => `${mockGetHomeDir()}/Orion/Archive`,
  getInboxDir: () => `${mockGetHomeDir()}/Orion/Inbox`,
  resolve: vi.fn((...segs: string[]) => `${mockGetHomeDir()}/Orion/${segs.join('/')}`),
  resolveTilde: vi.fn((p: string) => p.startsWith('~/') ? `${mockGetHomeDir()}/${p.slice(2)}` : p),
  isPathServiceReady: vi.fn(() => true),
  initPathService: vi.fn().mockResolvedValue(undefined),
  _resetPathService: vi.fn(),
  _setHomeDir: vi.fn(),
  buildOrionPath: (...segments: string[]) => ['Orion', ...segments].join('/'),
}));

// Mock database
const mockDbSelect = vi.fn();
const mockDbExecute = vi.fn();

vi.mock('@/db', () => ({
  db: {
    select: (...args: unknown[]) => mockDbSelect(...args),
    execute: (...args: unknown[]) => mockDbExecute(...args),
  },
}));

vi.mock('@/db/schema', () => ({
  generateId: vi.fn((type: string) => `${type}_test123`),
}));

vi.mock('@/lib/para/conflict-detection', () => ({
  checkConflict: vi.fn(() => ({ shouldSync: true, hasConflict: false })),
}));

// Mock project store
const mockLoadAllProjects = vi.fn().mockResolvedValue(undefined);
vi.mock('@/stores/projectStore', () => ({
  useProjectStore: {
    getState: () => ({
      loadAllProjects: mockLoadAllProjects,
    }),
  },
}));

// Import after mocks
import { useParaSync } from '@/hooks/useParaSync';

// =============================================================================
// Test Helpers
// =============================================================================

/**
 * Helper to set up DB rows for active projects/areas
 */
function setupDbActiveEntries(
  projects: Array<{ id: string; path: string }>,
  areas: Array<{ id: string; path: string }>
) {
  mockDbSelect.mockImplementation((sql: string) => {
    if (sql.includes('para_projects') && sql.includes("status = 'active'")) {
      return Promise.resolve(projects);
    }
    if (sql.includes('para_areas') && sql.includes("status = 'active'")) {
      return Promise.resolve(areas);
    }
    // Default: return empty for other queries (e.g., synced_at checks)
    return Promise.resolve([]);
  });
}

/**
 * Helper to set up filesystem directory entries
 */
function setupFilesystem(
  projectDirs: string[],
  areaDirs: string[]
) {
  mockGetHomeDir.mockReturnValue('/Users/test');
  mockReadDir.mockImplementation((path: string) => {
    if (path === '/Users/test/Orion/Projects') {
      return Promise.resolve(
        projectDirs.map((name) => ({ name, isDirectory: true }))
      );
    }
    if (path === '/Users/test/Orion/Areas') {
      return Promise.resolve(
        areaDirs.map((name) => ({ name, isDirectory: true }))
      );
    }
    if (path === '/Users/test/Orion/Resources') {
      return Promise.resolve([]);
    }
    return Promise.resolve([]);
  });
}

// =============================================================================
// Tests
// =============================================================================

describe('useParaSync orphan detection', () => {
  let unlistenFn: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    unlistenFn = vi.fn();
    mockListen.mockResolvedValue(unlistenFn);
    mockInvoke.mockResolvedValue({ ok: true });
    mockDbSelect.mockResolvedValue([]);
    mockDbExecute.mockResolvedValue(undefined);
    mockGetHomeDir.mockReturnValue('/Users/test');
    mockReadDir.mockResolvedValue([]);
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  // =========================================================================
  // Core orphan detection
  // =========================================================================

  describe('checkForOrphans()', () => {
    it('should archive DB entries whose directories no longer exist on filesystem', async () => {
      // DB has 3 active projects
      setupDbActiveEntries(
        [
          { id: 'proj_1', path: '/Users/test/Orion/Projects/alpha/_meta.yaml' },
          { id: 'proj_2', path: '/Users/test/Orion/Projects/beta/_meta.yaml' },
          { id: 'proj_3', path: '/Users/test/Orion/Projects/gamma/_meta.yaml' },
        ],
        []
      );

      // Filesystem only has alpha and gamma (beta was deleted)
      setupFilesystem(['alpha', 'gamma'], []);

      renderHook(() => useParaSync());

      // Wait for initial sync + orphan check
      await vi.advanceTimersByTimeAsync(100);

      // Should archive beta (the orphan)
      await waitFor(() => {
        const archiveCalls = mockDbExecute.mock.calls.filter(
          (call: unknown[]) =>
            typeof call[0] === 'string' &&
            (call[0] as string).includes("status = 'archived'")
        );
        expect(archiveCalls.length).toBeGreaterThanOrEqual(1);

        // Verify it archived proj_2 (beta)
        const betaArchiveCall = archiveCalls.find(
          (call: unknown[]) =>
            Array.isArray(call[1]) && (call[1] as string[]).includes('proj_2')
        );
        expect(betaArchiveCall).toBeDefined();
      });
    });

    it('should archive orphaned areas as well as projects', async () => {
      setupDbActiveEntries(
        [{ id: 'proj_1', path: '/Users/test/Orion/Projects/alpha/_meta.yaml' }],
        [
          { id: 'area_1', path: '/Users/test/Orion/Areas/health/_meta.yaml' },
          { id: 'area_2', path: '/Users/test/Orion/Areas/finances/_meta.yaml' },
        ]
      );

      // Filesystem: alpha exists, health exists, finances deleted
      setupFilesystem(['alpha'], ['health']);

      renderHook(() => useParaSync());
      await vi.advanceTimersByTimeAsync(100);

      await waitFor(() => {
        const archiveCalls = mockDbExecute.mock.calls.filter(
          (call: unknown[]) =>
            typeof call[0] === 'string' &&
            (call[0] as string).includes("status = 'archived'")
        );
        expect(archiveCalls.length).toBeGreaterThanOrEqual(1);

        // Should archive area_2 (finances)
        const financesArchive = archiveCalls.find(
          (call: unknown[]) =>
            Array.isArray(call[1]) && (call[1] as string[]).includes('area_2')
        );
        expect(financesArchive).toBeDefined();
      });
    });

    it('should not archive entries that exist on filesystem', async () => {
      setupDbActiveEntries(
        [
          { id: 'proj_1', path: '/Users/test/Orion/Projects/alpha/_meta.yaml' },
          { id: 'proj_2', path: '/Users/test/Orion/Projects/beta/_meta.yaml' },
        ],
        []
      );

      // All directories exist
      setupFilesystem(['alpha', 'beta'], []);

      renderHook(() => useParaSync());
      await vi.advanceTimersByTimeAsync(100);

      // Wait for async operations
      await waitFor(() => {
        // No archive calls should have been made
        const archiveCalls = mockDbExecute.mock.calls.filter(
          (call: unknown[]) =>
            typeof call[0] === 'string' &&
            (call[0] as string).includes("status = 'archived'")
        );
        expect(archiveCalls).toHaveLength(0);
      });
    });

    it('should do nothing when DB has no active entries', async () => {
      setupDbActiveEntries([], []);
      setupFilesystem(['alpha'], ['health']);

      renderHook(() => useParaSync());
      await vi.advanceTimersByTimeAsync(100);

      await waitFor(() => {
        const archiveCalls = mockDbExecute.mock.calls.filter(
          (call: unknown[]) =>
            typeof call[0] === 'string' &&
            (call[0] as string).includes("status = 'archived'")
        );
        expect(archiveCalls).toHaveLength(0);
      });
    });

    it('should refresh project store after archiving orphans', async () => {
      setupDbActiveEntries(
        [
          { id: 'proj_1', path: '/Users/test/Orion/Projects/alpha/_meta.yaml' },
          { id: 'proj_2', path: '/Users/test/Orion/Projects/deleted/_meta.yaml' },
        ],
        []
      );

      // Only alpha exists
      setupFilesystem(['alpha'], []);

      renderHook(() => useParaSync());
      await vi.advanceTimersByTimeAsync(100);

      await waitFor(() => {
        expect(mockLoadAllProjects).toHaveBeenCalled();
      });
    });

    it('should handle readDir throwing (directory does not exist) as empty', async () => {
      setupDbActiveEntries(
        [{ id: 'proj_1', path: '/Users/test/Orion/Projects/alpha/_meta.yaml' }],
        [{ id: 'area_1', path: '/Users/test/Orion/Areas/health/_meta.yaml' }]
      );

      // readDir throws for Projects (dir missing), succeeds for Areas
      mockReadDir.mockImplementation((path: string) => {
        if (path === '/Users/test/Orion/Projects') {
          return Promise.reject(new Error('path not found'));
        }
        if (path === '/Users/test/Orion/Areas') {
          return Promise.resolve([
            { name: 'health', isDirectory: true },
          ]);
        }
        return Promise.resolve([]);
      });

      renderHook(() => useParaSync());
      await vi.advanceTimersByTimeAsync(100);

      // Should trigger safety guardrail or archive proj_1
      // With 2 DB entries and only 1 on disk (50% > 30%), no safety guardrail
      // proj_1 should be archived since Projects dir doesn't exist
      await waitFor(() => {
        const archiveCalls = mockDbExecute.mock.calls.filter(
          (call: unknown[]) =>
            typeof call[0] === 'string' &&
            (call[0] as string).includes("status = 'archived'")
        );
        expect(archiveCalls.length).toBeGreaterThanOrEqual(1);
      });
    });
  });

  // =========================================================================
  // Safety guardrail (Phase 4)
  // =========================================================================

  describe('safety guardrail', () => {
    it('should skip cleanup when <30% of entries found on filesystem (mount/permission issue)', async () => {
      const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      // DB has 10 active projects
      const dbProjects = Array.from({ length: 10 }, (_, i) => ({
        id: `proj_${i}`,
        path: `/Users/test/Orion/Projects/project-${i}/_meta.yaml`,
      }));
      setupDbActiveEntries(dbProjects, []);

      // Filesystem only has 2 (20% < 30% threshold)
      setupFilesystem(['project-0', 'project-1'], []);

      renderHook(() => useParaSync());
      await vi.advanceTimersByTimeAsync(100);

      await waitFor(() => {
        // Should NOT archive anything
        const archiveCalls = mockDbExecute.mock.calls.filter(
          (call: unknown[]) =>
            typeof call[0] === 'string' &&
            (call[0] as string).includes("status = 'archived'")
        );
        expect(archiveCalls).toHaveLength(0);

        // Should log a safety warning
        expect(consoleSpy).toHaveBeenCalledWith(
          expect.stringContaining('Safety check')
        );
      });

      consoleSpy.mockRestore();
    });

    it('should proceed with cleanup when >=30% of entries found on filesystem', async () => {
      // DB has 6 active projects
      const dbProjects = Array.from({ length: 6 }, (_, i) => ({
        id: `proj_${i}`,
        path: `/Users/test/Orion/Projects/project-${i}/_meta.yaml`,
      }));
      setupDbActiveEntries(dbProjects, []);

      // Filesystem has 4 (67% > 30%), 2 are orphans
      setupFilesystem(
        ['project-0', 'project-1', 'project-2', 'project-3'],
        []
      );

      renderHook(() => useParaSync());
      await vi.advanceTimersByTimeAsync(100);

      await waitFor(() => {
        // Should archive project-4 and project-5
        const archiveCalls = mockDbExecute.mock.calls.filter(
          (call: unknown[]) =>
            typeof call[0] === 'string' &&
            (call[0] as string).includes("status = 'archived'")
        );
        expect(archiveCalls.length).toBe(2);
      });
    });

    it('should skip cleanup when filesystem scan returns zero entries (regardless of DB count)', async () => {
      const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      // DB has 3 projects (<=5 threshold, but zero-check overrides)
      setupDbActiveEntries(
        [
          { id: 'proj_0', path: '/Users/test/Orion/Projects/project-0/_meta.yaml' },
          { id: 'proj_1', path: '/Users/test/Orion/Projects/project-1/_meta.yaml' },
          { id: 'proj_2', path: '/Users/test/Orion/Projects/project-2/_meta.yaml' },
        ],
        []
      );

      // Filesystem has 0 entries — zero-check should prevent archival
      setupFilesystem([], []);

      renderHook(() => useParaSync());
      await vi.advanceTimersByTimeAsync(100);

      await waitFor(() => {
        // Should NOT archive anything (zero-check guardrail protects)
        const archiveCalls = mockDbExecute.mock.calls.filter(
          (call: unknown[]) =>
            typeof call[0] === 'string' &&
            (call[0] as string).includes("status = 'archived'")
        );
        expect(archiveCalls).toHaveLength(0);

        // Should log a safety warning about 0 entities found
        expect(consoleSpy).toHaveBeenCalledWith(
          expect.stringContaining('0 entities found on disk')
        );
      });

      consoleSpy.mockRestore();
    });
  });

  // =========================================================================
  // Periodic timer
  // =========================================================================

  describe('periodic timer', () => {
    it('should run orphan check 60 seconds after mount', async () => {
      setupDbActiveEntries(
        [{ id: 'proj_1', path: '/Users/test/Orion/Projects/orphan/_meta.yaml' }],
        []
      );
      setupFilesystem([], []);

      renderHook(() => useParaSync());

      // Let initial sync complete
      await vi.advanceTimersByTimeAsync(100);

      // Clear mocks after initial sync (which also runs checkForOrphans)
      mockDbSelect.mockClear();
      mockDbExecute.mockClear();

      // Re-setup mocks for the periodic check
      setupDbActiveEntries(
        [{ id: 'proj_new', path: '/Users/test/Orion/Projects/new-orphan/_meta.yaml' }],
        []
      );
      setupFilesystem([], []);

      // Advance to 60s mark
      await vi.advanceTimersByTimeAsync(60_000);

      await waitFor(() => {
        // Should have queried for active entries again
        const selectCalls = mockDbSelect.mock.calls.filter(
          (call: unknown[]) =>
            typeof call[0] === 'string' &&
            (call[0] as string).includes("status = 'active'")
        );
        expect(selectCalls.length).toBeGreaterThanOrEqual(1);
      });
    });

    it('should run orphan check every 5 minutes after initial 60s delay', async () => {
      setupDbActiveEntries([], []);
      setupFilesystem([], []);

      renderHook(() => useParaSync());

      // Let initial sync + first periodic run complete
      await vi.advanceTimersByTimeAsync(100);
      mockDbSelect.mockClear();

      // Re-setup mocks
      setupDbActiveEntries([], []);

      // Advance past 60s delay
      await vi.advanceTimersByTimeAsync(60_000);
      const callsAfterFirst = mockDbSelect.mock.calls.filter(
        (call: unknown[]) =>
          typeof call[0] === 'string' &&
          (call[0] as string).includes("status = 'active'")
      ).length;

      // Advance another 5 minutes
      await vi.advanceTimersByTimeAsync(5 * 60_000);

      await waitFor(() => {
        const callsAfterSecond = mockDbSelect.mock.calls.filter(
          (call: unknown[]) =>
            typeof call[0] === 'string' &&
            (call[0] as string).includes("status = 'active'")
        ).length;
        expect(callsAfterSecond).toBeGreaterThan(callsAfterFirst);
      });
    });

    it('should clean up timers on unmount', async () => {
      setupDbActiveEntries([], []);
      setupFilesystem([], []);

      const { unmount } = renderHook(() => useParaSync());

      await vi.advanceTimersByTimeAsync(100);
      mockDbSelect.mockClear();

      unmount();

      // Re-setup to track future calls
      setupDbActiveEntries(
        [{ id: 'proj_late', path: '/Users/test/Orion/Projects/late/_meta.yaml' }],
        []
      );

      // Advance past when timers would fire
      await vi.advanceTimersByTimeAsync(60_000 + 5 * 60_000);

      // No orphan-related DB selects should have happened after unmount
      const orphanSelects = mockDbSelect.mock.calls.filter(
        (call: unknown[]) =>
          typeof call[0] === 'string' &&
          (call[0] as string).includes("status = 'active'")
      );
      expect(orphanSelects).toHaveLength(0);
    });
  });

  // =========================================================================
  // Startup integration
  // =========================================================================

  describe('startup orphan cleanup', () => {
    it('should run checkForOrphans at end of performInitialSync', async () => {
      // Set up initial sync to find some dirs (so performInitialSync runs readDir)
      mockReadDir.mockImplementation((path: string) => {
        if (path === '/Users/test/Orion/Projects') {
          return Promise.resolve([
            { name: 'alpha', isDirectory: true },
          ]);
        }
        if (path === '/Users/test/Orion/Areas') {
          return Promise.resolve([]);
        }
        if (path === '/Users/test/Orion/Resources') {
          return Promise.resolve([]);
        }
        return Promise.resolve([]);
      });

      // invoke for sync_para_entity returns ok
      mockInvoke.mockResolvedValue({
        ok: true,
        entity: {
          name: 'Alpha',
          status: 'active',
          path: '/Users/test/Orion/Projects/alpha/_meta.yaml',
          fileMtime: Date.now(),
          syncedAt: Date.now(),
        },
      });

      // DB has an orphan project
      mockDbSelect.mockImplementation((sql: string) => {
        if (sql.includes('para_projects') && sql.includes("status = 'active'")) {
          return Promise.resolve([
            { id: 'proj_1', path: '/Users/test/Orion/Projects/alpha/_meta.yaml' },
            { id: 'proj_2', path: '/Users/test/Orion/Projects/deleted-project/_meta.yaml' },
          ]);
        }
        if (sql.includes('para_areas') && sql.includes("status = 'active'")) {
          return Promise.resolve([]);
        }
        return Promise.resolve([]);
      });

      renderHook(() => useParaSync());
      await vi.advanceTimersByTimeAsync(100);

      // checkForOrphans should have archived deleted-project
      await waitFor(() => {
        const archiveCalls = mockDbExecute.mock.calls.filter(
          (call: unknown[]) =>
            typeof call[0] === 'string' &&
            (call[0] as string).includes("status = 'archived'")
        );
        expect(archiveCalls.length).toBeGreaterThanOrEqual(1);

        const deletedArchive = archiveCalls.find(
          (call: unknown[]) =>
            Array.isArray(call[1]) && (call[1] as string[]).includes('proj_2')
        );
        expect(deletedArchive).toBeDefined();
      });
    });
  });

  // =========================================================================
  // Logging
  // =========================================================================

  describe('logging', () => {
    it('should log each archived orphan', async () => {
      const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      setupDbActiveEntries(
        [
          { id: 'proj_1', path: '/Users/test/Orion/Projects/gone1/_meta.yaml' },
          { id: 'proj_2', path: '/Users/test/Orion/Projects/gone2/_meta.yaml' },
        ],
        []
      );
      setupFilesystem([], []);

      renderHook(() => useParaSync());
      await vi.advanceTimersByTimeAsync(100);

      await waitFor(() => {
        // Should log about archiving orphans
        const orphanLogs = consoleSpy.mock.calls.filter(
          (call: unknown[]) =>
            typeof call[0] === 'string' &&
            (call[0] as string).includes('Orphan')
        );
        expect(orphanLogs.length).toBeGreaterThanOrEqual(1);
      });

      consoleSpy.mockRestore();
    });
  });

  // =========================================================================
  // Path-format normalization (migration 0054 FILE->DIR regression)
  // =========================================================================

  describe('path-format normalization (migration 0054 regression)', () => {
    it('should NOT archive bundle-DIR-format paths whose dirs exist (the 0054 regression)', async () => {
      // Post-0054, DB `path` is the bundle DIR (no trailing /_meta.yaml). The old
      // code compared this against a `_meta.yaml`-format scan set, so EVERY active
      // project was a false orphan and got mass-archived. With normalization, the
      // dir-format rows match the dir-format scan set and survive.
      setupDbActiveEntries(
        [
          { id: 'proj_1', path: '/Users/test/Orion/Projects/alpha' },
          { id: 'proj_2', path: '/Users/test/Orion/Projects/beta' },
        ],
        []
      );
      setupFilesystem(['alpha', 'beta'], []);

      renderHook(() => useParaSync());
      await vi.advanceTimersByTimeAsync(100);

      await waitFor(() => {
        const archiveCalls = mockDbExecute.mock.calls.filter(
          (call: unknown[]) =>
            typeof call[0] === 'string' &&
            (call[0] as string).includes("status = 'archived'")
        );
        expect(archiveCalls).toHaveLength(0);
      });
    });

    it('should match BOTH dir-format and legacy _meta.yaml-format rows for the same dir', async () => {
      setupDbActiveEntries(
        [
          { id: 'proj_dir', path: '/Users/test/Orion/Projects/alpha' },
          { id: 'proj_file', path: '/Users/test/Orion/Projects/beta/_meta.yaml' },
        ],
        []
      );
      setupFilesystem(['alpha', 'beta'], []);

      renderHook(() => useParaSync());
      await vi.advanceTimersByTimeAsync(100);

      await waitFor(() => {
        const archiveCalls = mockDbExecute.mock.calls.filter(
          (call: unknown[]) =>
            typeof call[0] === 'string' &&
            (call[0] as string).includes("status = 'archived'")
        );
        expect(archiveCalls).toHaveLength(0);
      });
    });

    it('should ABORT (not mass-archive) when 100% of active rows are flagged orphan while dirs exist on disk', async () => {
      const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      // 3 active rows whose dirs do NOT exist; 3 unrelated dirs DO exist on disk.
      // fsFoundCount > 0 and orphans === dbActiveCount → format-mismatch guard fires.
      setupDbActiveEntries(
        [
          { id: 'proj_1', path: '/Users/test/Orion/Projects/alpha' },
          { id: 'proj_2', path: '/Users/test/Orion/Projects/beta' },
          { id: 'proj_3', path: '/Users/test/Orion/Projects/gamma' },
        ],
        []
      );
      setupFilesystem(['delta', 'epsilon', 'zeta'], []);

      renderHook(() => useParaSync());
      await vi.advanceTimersByTimeAsync(100);

      await waitFor(() => {
        const archiveCalls = mockDbExecute.mock.calls.filter(
          (call: unknown[]) =>
            typeof call[0] === 'string' &&
            (call[0] as string).includes("status = 'archived'")
        );
        expect(archiveCalls).toHaveLength(0);
        expect(consoleSpy).toHaveBeenCalledWith(
          expect.stringContaining('path-format mismatch')
        );
      });

      consoleSpy.mockRestore();
    });
  });
});
