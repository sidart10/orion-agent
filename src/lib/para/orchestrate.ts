/**
 * PARA Filesystem Orchestration
 * Epic 4: PARA Filesystem Wiring
 *
 * Coordinates initialization of all PARA directories in dependency order:
 *   Phase 1: initParaRoot (creates ~/Orion/ and ~/Orion/.orion/)
 *   Phase 2: initOrionConfig (requires .orion/ to exist)
 *   Phase 3: PARALLEL - initProjectsDirectory, initAreasDirectory,
 *            initResourcesDirectory, initArchiveDirectory, initInboxDirectory
 *   Phase 4: initContactsIndex (requires Resources dir)
 */
import { ok, err, Result } from 'neverthrow';
import { logger } from '@/lib/logger';

import { initParaRoot, type ParaInitResult } from './init';
import { initOrionConfig, type ConfigInitResult } from './config';
import { initProjectsDirectory } from './projects';
import { initAreasDirectory } from './areas';
import { initResourcesDirectory } from './resources';
import { initArchiveDirectory } from './archive';
import { initInboxDirectory } from './inbox';
import { initContactsIndex } from './contacts';

// =============================================================================
// Types
// =============================================================================

export interface ParaOrchestrationResult {
  root: ParaInitResult;
  config: ConfigInitResult;
  projects: { created: string[]; skipped: string[] };
  areas: { created: string[]; skipped: string[] };
  resources: { created: string[]; skipped: string[]; indexPath: string };
  archive: { created: string[]; skipped: string[]; indexCreated: boolean };
  inbox: { created: string[]; skipped: string[] };
  contacts: { created: boolean; indexPath: string };
}

export interface ParaOrchestrationError {
  phase: string;
  code: string;
  message: string;
  cause?: unknown;
}

// =============================================================================
// Orchestration Function
// =============================================================================

export async function initializeParaFilesystem(): Promise<
  Result<ParaOrchestrationResult, ParaOrchestrationError>
> {
  logger.debug('[PARA] Starting filesystem initialization...');

  // -------------------------------------------------------------------------
  // Phase 1: Root directory (must complete before anything else)
  // -------------------------------------------------------------------------
  logger.debug('[PARA] Phase 1: Initializing root directory...');
  const rootResult = await initParaRoot();

  if (rootResult.isErr()) {
    logger.debug('[PARA] Phase 1 FAILED: Root initialization error');
    return err({
      phase: 'root',
      code: rootResult.error.code,
      message: rootResult.error.message,
      cause: rootResult.error.cause,
    });
  }
  logger.debug('[PARA] Phase 1 COMPLETE: Root directory ready');

  // -------------------------------------------------------------------------
  // Phase 2: Config file (requires .orion/ to exist)
  // -------------------------------------------------------------------------
  logger.debug('[PARA] Phase 2: Initializing config...');
  const configResult = await initOrionConfig();

  if (configResult.isErr()) {
    logger.debug('[PARA] Phase 2 FAILED: Config initialization error');
    return err({
      phase: 'config',
      code: configResult.error.code,
      message: configResult.error.message,
      cause: configResult.error.cause,
    });
  }
  logger.debug('[PARA] Phase 2 COMPLETE: Config ready');

  // -------------------------------------------------------------------------
  // Phase 3: Main directories (run in parallel)
  // -------------------------------------------------------------------------
  logger.debug('[PARA] Phase 3: Initializing main directories (parallel)...');
  const [projectsResult, areasResult, resourcesResult, archiveResult, inboxResult] =
    await Promise.all([
      initProjectsDirectory(),
      initAreasDirectory(),
      initResourcesDirectory(),
      initArchiveDirectory(),
      initInboxDirectory(),
    ]);

  // Check each result, fail-fast on any error
  if (projectsResult.isErr()) {
    logger.debug('[PARA] Phase 3 FAILED: Projects directory error');
    return err({
      phase: 'directories',
      code: projectsResult.error.code,
      message: projectsResult.error.message,
      cause: projectsResult.error.cause,
    });
  }

  if (areasResult.isErr()) {
    logger.debug('[PARA] Phase 3 FAILED: Areas directory error');
    return err({
      phase: 'directories',
      code: areasResult.error.code,
      message: areasResult.error.message,
      cause: areasResult.error.cause,
    });
  }

  if (resourcesResult.isErr()) {
    logger.debug('[PARA] Phase 3 FAILED: Resources directory error');
    return err({
      phase: 'directories',
      code: resourcesResult.error.code,
      message: resourcesResult.error.message,
      cause: resourcesResult.error.cause,
    });
  }

  if (archiveResult.isErr()) {
    logger.debug('[PARA] Phase 3 FAILED: Archive directory error');
    return err({
      phase: 'directories',
      code: archiveResult.error.code,
      message: archiveResult.error.message,
      cause: archiveResult.error.cause,
    });
  }

  if (inboxResult.isErr()) {
    logger.debug('[PARA] Phase 3 FAILED: Inbox directory error');
    return err({
      phase: 'directories',
      code: inboxResult.error.code,
      message: inboxResult.error.message,
      cause: inboxResult.error.cause,
    });
  }
  logger.debug('[PARA] Phase 3 COMPLETE: Main directories ready');

  // -------------------------------------------------------------------------
  // Phase 4: Subdirectories (requires resources dir)
  // -------------------------------------------------------------------------
  logger.debug('[PARA] Phase 4: Initializing subdirectories...');
  const contactsResult = await initContactsIndex();

  // Check each result, fail-fast on any error
  if (contactsResult.isErr()) {
    logger.debug('[PARA] Phase 4 FAILED: Contacts index error');
    return err({
      phase: 'subdirectories',
      code: contactsResult.error.code,
      message: contactsResult.error.message,
      cause: contactsResult.error.cause,
    });
  }

  logger.debug('[PARA] Phase 4 COMPLETE: Subdirectories ready');

  // -------------------------------------------------------------------------
  // Success: Return aggregated result
  // -------------------------------------------------------------------------
  logger.debug('[PARA] Filesystem initialization COMPLETE');

  return ok({
    root: rootResult.value,
    config: configResult.value,
    projects: {
      created: projectsResult.value.created,
      skipped: projectsResult.value.skipped,
    },
    areas: {
      created: areasResult.value.created,
      skipped: areasResult.value.skipped,
    },
    resources: {
      created: resourcesResult.value.created,
      skipped: resourcesResult.value.skipped,
      indexPath: resourcesResult.value.indexPath,
    },
    archive: {
      created: archiveResult.value.created,
      skipped: archiveResult.value.skipped,
      indexCreated: archiveResult.value.indexCreated,
    },
    inbox: {
      created: inboxResult.value.created,
      skipped: inboxResult.value.skipped,
    },
    contacts: {
      created: contactsResult.value.created,
      indexPath: contactsResult.value.indexPath,
    },
  });
}
