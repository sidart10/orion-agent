/**
 * Tests for PARA Filesystem Orchestration
 * Epic 4: PARA Filesystem Wiring
 *
 * TDD Phase: RED - Write failing tests first
 *
 * The orchestrate.ts module will coordinate initialization of all PARA
 * directories in the correct dependency order:
 *   Phase 1: initParaRoot (creates ~/Orion/ and ~/Orion/.orion/)
 *   Phase 2: initOrionConfig (requires .orion/ to exist)
 *   Phase 3: PARALLEL - initProjectsDirectory, initAreasDirectory,
 *            initResourcesDirectory, initArchiveDirectory, initInboxDirectory
 *   Phase 4: initContactsIndex (requires Resources dir)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ok, err } from 'neverthrow';

// =============================================================================
// Mock all PARA init functions BEFORE importing
// =============================================================================

vi.mock('@/lib/para/init', () => ({
  initParaRoot: vi.fn(),
}));

vi.mock('@/lib/para/config', () => ({
  initOrionConfig: vi.fn(),
}));

vi.mock('@/lib/para/projects', () => ({
  initProjectsDirectory: vi.fn(),
}));

vi.mock('@/lib/para/areas', () => ({
  initAreasDirectory: vi.fn(),
}));

vi.mock('@/lib/para/resources', () => ({
  initResourcesDirectory: vi.fn(),
}));

vi.mock('@/lib/para/archive', () => ({
  initArchiveDirectory: vi.fn(),
}));

vi.mock('@/lib/para/inbox', () => ({
  initInboxDirectory: vi.fn(),
}));

vi.mock('@/lib/para/contacts', () => ({
  initContactsIndex: vi.fn(),
}));

// Import mocked modules
import { initParaRoot } from '@/lib/para/init';
import { initOrionConfig } from '@/lib/para/config';
import { initProjectsDirectory } from '@/lib/para/projects';
import { initAreasDirectory } from '@/lib/para/areas';
import { initResourcesDirectory } from '@/lib/para/resources';
import { initArchiveDirectory } from '@/lib/para/archive';
import { initInboxDirectory } from '@/lib/para/inbox';
import { initContactsIndex } from '@/lib/para/contacts';

// Import the module under test (DOES NOT EXIST YET - tests will fail)
import {
  initializeParaFilesystem,
  type ParaOrchestrationResult,
  type ParaOrchestrationError,
} from '@/lib/para/orchestrate';

// =============================================================================
// Test Data Factories
// =============================================================================

function createRootInitResult() {
  return {
    created: ['Orion', 'Orion/.orion'],
    skipped: [],
  };
}

function createConfigInitResult() {
  return {
    created: true,
    path: 'Orion/.orion/config.yaml',
  };
}

function createProjectsInitResult() {
  return {
    created: ['Orion/Projects', 'Orion/Projects/_index.yaml'],
    skipped: [],
  };
}

function createAreasInitResult() {
  return {
    created: ['Orion/Areas', 'Orion/Areas/_index.yaml'],
    skipped: [],
  };
}

function createResourcesInitResult() {
  return {
    created: ['Orion/Resources', 'Orion/Resources/contacts'],
    skipped: [],
    indexPath: 'Orion/Resources/_index.yaml',
  };
}

function createArchiveInitResult() {
  return {
    created: ['Orion/Archive', 'Orion/Archive/projects', 'Orion/Archive/areas'],
    skipped: [],
    indexCreated: true,
  };
}

function createInboxInitResult() {
  return {
    created: ['Orion/Inbox', 'Orion/Inbox/items'],
    skipped: [],
  };
}

function createContactsInitResult() {
  return {
    created: true,
    indexPath: 'Orion/Resources/contacts/_index.yaml',
  };
}

function setupAllMocksSuccess() {
  vi.mocked(initParaRoot).mockResolvedValue(ok(createRootInitResult()));
  vi.mocked(initOrionConfig).mockResolvedValue(ok(createConfigInitResult()));
  vi.mocked(initProjectsDirectory).mockResolvedValue(ok(createProjectsInitResult()));
  vi.mocked(initAreasDirectory).mockResolvedValue(ok(createAreasInitResult()));
  vi.mocked(initResourcesDirectory).mockResolvedValue(ok(createResourcesInitResult()));
  vi.mocked(initArchiveDirectory).mockResolvedValue(ok(createArchiveInitResult()));
  vi.mocked(initInboxDirectory).mockResolvedValue(ok(createInboxInitResult()));
  vi.mocked(initContactsIndex).mockResolvedValue(ok(createContactsInitResult()));
}

// =============================================================================
// Tests
// =============================================================================

describe('PARA Filesystem Orchestration (Epic 4)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Default: all init functions succeed
    setupAllMocksSuccess();
  });

  afterEach(() => {
    vi.resetAllMocks();
  });

  describe('initializeParaFilesystem', () => {
    describe('Return Type', () => {
      it('should return a Result type', async () => {
        const result = await initializeParaFilesystem();

        // Result should have isOk/isErr methods (neverthrow pattern)
        expect(typeof result.isOk).toBe('function');
        expect(typeof result.isErr).toBe('function');
      });

      it('should return Ok with ParaOrchestrationResult on success', async () => {
        const result = await initializeParaFilesystem();

        expect(result.isOk()).toBe(true);
        if (result.isOk()) {
          const value: ParaOrchestrationResult = result.value;
          expect(value).toBeDefined();
          expect(value.root).toBeDefined();
          expect(value.config).toBeDefined();
          expect(value.projects).toBeDefined();
          expect(value.areas).toBeDefined();
          expect(value.resources).toBeDefined();
          expect(value.archive).toBeDefined();
          expect(value.inbox).toBeDefined();
          expect(value.contacts).toBeDefined();
        }
      });
    });

    describe('Fail-Fast Behavior', () => {
      it('should fail fast on root init failure', async () => {
        const rootError = {
          code: 'FS_ERROR' as const,
          message: 'Permission denied: ~/Orion',
          cause: new Error('EACCES'),
        };
        vi.mocked(initParaRoot).mockResolvedValue(err(rootError));

        const result = await initializeParaFilesystem();

        expect(result.isErr()).toBe(true);
        if (result.isErr()) {
          const error: ParaOrchestrationError = result.error;
          expect(error.phase).toBe('root');
          expect(error.code).toBe('FS_ERROR');
          expect(error.message).toContain('Permission denied');
        }
      });

      it('should not call config init if root init fails', async () => {
        vi.mocked(initParaRoot).mockResolvedValue(
          err({ code: 'FS_ERROR' as const, message: 'Root failed' })
        );

        await initializeParaFilesystem();

        expect(initOrionConfig).not.toHaveBeenCalled();
      });

      it('should fail fast on config init failure', async () => {
        const configError = {
          code: 'WRITE_ERROR' as const,
          message: 'Cannot write config.yaml',
          cause: new Error('Disk full'),
        };
        vi.mocked(initOrionConfig).mockResolvedValue(err(configError));

        const result = await initializeParaFilesystem();

        expect(result.isErr()).toBe(true);
        if (result.isErr()) {
          const error: ParaOrchestrationError = result.error;
          expect(error.phase).toBe('config');
          expect(error.code).toBe('WRITE_ERROR');
        }
      });

      it('should not call Phase 3 if config init fails', async () => {
        vi.mocked(initOrionConfig).mockResolvedValue(
          err({ code: 'WRITE_ERROR' as const, message: 'Config failed' })
        );

        await initializeParaFilesystem();

        expect(initProjectsDirectory).not.toHaveBeenCalled();
        expect(initAreasDirectory).not.toHaveBeenCalled();
        expect(initResourcesDirectory).not.toHaveBeenCalled();
        expect(initArchiveDirectory).not.toHaveBeenCalled();
        expect(initInboxDirectory).not.toHaveBeenCalled();
      });

      it('should fail fast on Phase 3 failure (projects)', async () => {
        const projectsError = {
          code: 'FS_ERROR' as const,
          message: 'Cannot create Projects directory',
        };
        vi.mocked(initProjectsDirectory).mockResolvedValue(err(projectsError));

        const result = await initializeParaFilesystem();

        expect(result.isErr()).toBe(true);
        if (result.isErr()) {
          expect(result.error.phase).toBe('directories');
          expect(result.error.message).toContain('Projects');
        }
      });

      it('should not call Phase 4 if any Phase 3 init fails', async () => {
        vi.mocked(initAreasDirectory).mockResolvedValue(
          err({ code: 'FS_ERROR' as const, message: 'Areas failed' })
        );

        await initializeParaFilesystem();

        expect(initContactsIndex).not.toHaveBeenCalled();
      });

      it('should fail fast on Phase 4 failure (contacts)', async () => {
        const contactsError = {
          code: 'WRITE_ERROR' as const,
          message: 'Cannot write contacts index',
        };
        vi.mocked(initContactsIndex).mockResolvedValue(err(contactsError));

        const result = await initializeParaFilesystem();

        expect(result.isErr()).toBe(true);
        if (result.isErr()) {
          expect(result.error.phase).toBe('subdirectories');
          expect(result.error.message).toContain('contacts');
        }
      });
    });

    describe('Execution Order', () => {
      it('should call initParaRoot first (Phase 1)', async () => {
        const callOrder: string[] = [];

        vi.mocked(initParaRoot).mockImplementation(async () => {
          callOrder.push('root');
          return ok(createRootInitResult());
        });
        vi.mocked(initOrionConfig).mockImplementation(async () => {
          callOrder.push('config');
          return ok(createConfigInitResult());
        });
        vi.mocked(initProjectsDirectory).mockImplementation(async () => {
          callOrder.push('projects');
          return ok(createProjectsInitResult());
        });

        await initializeParaFilesystem();

        expect(callOrder[0]).toBe('root');
      });

      it('should call initOrionConfig after root (Phase 2)', async () => {
        const callOrder: string[] = [];

        vi.mocked(initParaRoot).mockImplementation(async () => {
          callOrder.push('root');
          return ok(createRootInitResult());
        });
        vi.mocked(initOrionConfig).mockImplementation(async () => {
          callOrder.push('config');
          return ok(createConfigInitResult());
        });
        vi.mocked(initProjectsDirectory).mockImplementation(async () => {
          callOrder.push('projects');
          return ok(createProjectsInitResult());
        });

        await initializeParaFilesystem();

        expect(callOrder.indexOf('root')).toBeLessThan(callOrder.indexOf('config'));
      });

      it('should call Phase 3 directories after config (Phase 2)', async () => {
        const callOrder: string[] = [];

        vi.mocked(initOrionConfig).mockImplementation(async () => {
          callOrder.push('config');
          return ok(createConfigInitResult());
        });
        vi.mocked(initProjectsDirectory).mockImplementation(async () => {
          callOrder.push('projects');
          return ok(createProjectsInitResult());
        });
        vi.mocked(initAreasDirectory).mockImplementation(async () => {
          callOrder.push('areas');
          return ok(createAreasInitResult());
        });

        await initializeParaFilesystem();

        const configIndex = callOrder.indexOf('config');
        const projectsIndex = callOrder.indexOf('projects');
        const areasIndex = callOrder.indexOf('areas');

        expect(configIndex).toBeLessThan(projectsIndex);
        expect(configIndex).toBeLessThan(areasIndex);
      });

      it('should call Phase 4 subdirectories after Phase 3', async () => {
        const callOrder: string[] = [];

        vi.mocked(initResourcesDirectory).mockImplementation(async () => {
          callOrder.push('resources');
          return ok(createResourcesInitResult());
        });
        vi.mocked(initContactsIndex).mockImplementation(async () => {
          callOrder.push('contacts');
          return ok(createContactsInitResult());
        });

        await initializeParaFilesystem();

        const resourcesIndex = callOrder.indexOf('resources');
        const contactsIndex = callOrder.indexOf('contacts');

        expect(resourcesIndex).toBeLessThan(contactsIndex);
      });
    });

    describe('Parallel Execution', () => {
      it('should call Phase 3 directories in parallel', async () => {
        const startTimes: Record<string, number> = {};
        const endTimes: Record<string, number> = {};

        // Each Phase 3 call takes 50ms - if parallel, total should be ~50ms, not 250ms
        vi.mocked(initProjectsDirectory).mockImplementation(async () => {
          startTimes.projects = Date.now();
          await new Promise((r) => setTimeout(r, 50));
          endTimes.projects = Date.now();
          return ok(createProjectsInitResult());
        });
        vi.mocked(initAreasDirectory).mockImplementation(async () => {
          startTimes.areas = Date.now();
          await new Promise((r) => setTimeout(r, 50));
          endTimes.areas = Date.now();
          return ok(createAreasInitResult());
        });
        vi.mocked(initResourcesDirectory).mockImplementation(async () => {
          startTimes.resources = Date.now();
          await new Promise((r) => setTimeout(r, 50));
          endTimes.resources = Date.now();
          return ok(createResourcesInitResult());
        });
        vi.mocked(initArchiveDirectory).mockImplementation(async () => {
          startTimes.archive = Date.now();
          await new Promise((r) => setTimeout(r, 50));
          endTimes.archive = Date.now();
          return ok(createArchiveInitResult());
        });
        vi.mocked(initInboxDirectory).mockImplementation(async () => {
          startTimes.inbox = Date.now();
          await new Promise((r) => setTimeout(r, 50));
          endTimes.inbox = Date.now();
          return ok(createInboxInitResult());
        });

        const startTime = Date.now();
        await initializeParaFilesystem();
        const totalTime = Date.now() - startTime;

        // If parallel, all should start within ~10ms of each other
        const starts = Object.values(startTimes);
        const maxStartDiff = Math.max(...starts) - Math.min(...starts);

        // Parallel execution: all starts within 20ms, total time < 150ms
        // Sequential would be: starts spread over 200ms, total time > 250ms
        expect(maxStartDiff).toBeLessThan(30); // All started around the same time
        expect(totalTime).toBeLessThan(200); // Much faster than sequential (5 * 50ms = 250ms)
      });

      it('should call Phase 4 contacts init', async () => {
        await initializeParaFilesystem();

        expect(initContactsIndex).toHaveBeenCalled();
      });
    });

    describe('Complete Result', () => {
      it('should return complete result with all fields populated', async () => {
        const result = await initializeParaFilesystem();

        expect(result.isOk()).toBe(true);
        if (result.isOk()) {
          const value = result.value;

          // Root result
          expect(value.root.created).toContain('Orion');
          expect(value.root.skipped).toEqual([]);

          // Config result
          expect(value.config.created).toBe(true);
          expect(value.config.path).toBe('Orion/.orion/config.yaml');

          // Projects result
          expect(value.projects.created).toContain('Orion/Projects');
          expect(value.projects.skipped).toEqual([]);

          // Areas result
          expect(value.areas.created).toContain('Orion/Areas');
          expect(value.areas.skipped).toEqual([]);

          // Resources result
          expect(value.resources.created).toContain('Orion/Resources');
          expect(value.resources.indexPath).toBe('Orion/Resources/_index.yaml');

          // Archive result
          expect(value.archive.created).toContain('Orion/Archive');
          expect(value.archive.indexCreated).toBe(true);

          // Inbox result
          expect(value.inbox.created).toContain('Orion/Inbox');

          // Contacts result
          expect(value.contacts.created).toBe(true);
          expect(value.contacts.indexPath).toBe('Orion/Resources/contacts/_index.yaml');
        }
      });

      it('should aggregate skipped items when directories already exist', async () => {
        vi.mocked(initParaRoot).mockResolvedValue(
          ok({
            created: [],
            skipped: ['Orion', 'Orion/.orion'],
          })
        );
        vi.mocked(initProjectsDirectory).mockResolvedValue(
          ok({
            created: [],
            skipped: ['Orion/Projects', 'Orion/Projects/_index.yaml'],
          })
        );

        const result = await initializeParaFilesystem();

        expect(result.isOk()).toBe(true);
        if (result.isOk()) {
          expect(result.value.root.skipped).toContain('Orion');
          expect(result.value.projects.skipped).toContain('Orion/Projects');
        }
      });
    });

    describe('Error Reporting', () => {
      it('should include phase in error for root failure', async () => {
        vi.mocked(initParaRoot).mockResolvedValue(
          err({ code: 'FS_ERROR' as const, message: 'Root failed' })
        );

        const result = await initializeParaFilesystem();

        expect(result.isErr()).toBe(true);
        if (result.isErr()) {
          expect(result.error.phase).toBe('root');
        }
      });

      it('should include phase in error for config failure', async () => {
        vi.mocked(initOrionConfig).mockResolvedValue(
          err({ code: 'WRITE_ERROR' as const, message: 'Config failed' })
        );

        const result = await initializeParaFilesystem();

        expect(result.isErr()).toBe(true);
        if (result.isErr()) {
          expect(result.error.phase).toBe('config');
        }
      });

      it('should include phase in error for directories failure', async () => {
        vi.mocked(initInboxDirectory).mockResolvedValue(
          err({ code: 'FS_ERROR' as const, message: 'Inbox failed' })
        );

        const result = await initializeParaFilesystem();

        expect(result.isErr()).toBe(true);
        if (result.isErr()) {
          expect(result.error.phase).toBe('directories');
        }
      });

      it('should include phase in error for subdirectories failure', async () => {
        vi.mocked(initContactsIndex).mockResolvedValue(
          err({ code: 'WRITE_ERROR' as const, message: 'Contacts failed' })
        );

        const result = await initializeParaFilesystem();

        expect(result.isErr()).toBe(true);
        if (result.isErr()) {
          expect(result.error.phase).toBe('subdirectories');
        }
      });

      it('should preserve original error cause', async () => {
        const originalError = new Error('ENOENT: no such file');
        vi.mocked(initParaRoot).mockResolvedValue(
          err({
            code: 'FS_ERROR' as const,
            message: 'Failed to create root',
            cause: originalError,
          })
        );

        const result = await initializeParaFilesystem();

        expect(result.isErr()).toBe(true);
        if (result.isErr()) {
          expect(result.error.cause).toBe(originalError);
        }
      });
    });

    describe('Idempotency', () => {
      it('should be safe to call multiple times', async () => {
        const result1 = await initializeParaFilesystem();
        const result2 = await initializeParaFilesystem();

        expect(result1.isOk()).toBe(true);
        expect(result2.isOk()).toBe(true);
      });

      it('should succeed when all directories already exist', async () => {
        // All functions return success with skipped items
        vi.mocked(initParaRoot).mockResolvedValue(
          ok({ created: [], skipped: ['Orion', 'Orion/.orion'] })
        );
        vi.mocked(initOrionConfig).mockResolvedValue(
          ok({ created: false, path: 'Orion/.orion/config.yaml' })
        );
        vi.mocked(initProjectsDirectory).mockResolvedValue(
          ok({ created: [], skipped: ['Orion/Projects'] })
        );
        vi.mocked(initAreasDirectory).mockResolvedValue(
          ok({ created: [], skipped: ['Orion/Areas'] })
        );
        vi.mocked(initResourcesDirectory).mockResolvedValue(
          ok({ created: [], skipped: ['Orion/Resources'], indexPath: 'Orion/Resources/_index.yaml' })
        );
        vi.mocked(initArchiveDirectory).mockResolvedValue(
          ok({ created: [], skipped: ['Orion/Archive'], indexCreated: false })
        );
        vi.mocked(initInboxDirectory).mockResolvedValue(
          ok({ created: [], skipped: ['Orion/Inbox'] })
        );
        vi.mocked(initContactsIndex).mockResolvedValue(
          ok({ created: false, indexPath: 'Orion/Resources/contacts/_index.yaml' })
        );

        const result = await initializeParaFilesystem();

        expect(result.isOk()).toBe(true);
      });
    });
  });
});
