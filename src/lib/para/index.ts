/**
 * PARA Filesystem Module
 * Epic 4: PARA-Based File Structure
 *
 * Provides filesystem operations for the Orion PARA structure.
 *
 * @example
 * import { initParaRoot, getOrionPaths } from '@/lib/para';
 *
 * // Initialize directories
 * const result = await initParaRoot();
 * if (result.isOk()) {
 *   // → PARA structure created
 * }
 *
 * // Get paths
 * const paths = getOrionPaths();
 * // paths.projects → 'Orion/Projects'
 */

// Unified error types (Stories 4.12, 4.13, 4.14)
export {
  type ParaReadError,
  type ParaReadErrorCode,
  type ParaWriteError,
  type ParaWriteErrorCode,
  type ParaWriteOperation,
  type PathResolveError,
  type PathResolveErrorCode,
  createReadError,
  createWriteError,
  createPathError,
} from './errors';

// Path constants and helpers (Story 4.1a)
export {
  ORION_ROOT,
  ORION_SYSTEM_DIR,
  PROJECTS_DIR,
  AREAS_DIR,
  RESOURCES_DIR,
  ARCHIVE_DIR,
  INBOX_DIR,
  getOrionPaths,
  buildOrionPath,
  type OrionPaths,
} from './paths';

// Path resolver (Story 4.14)
export {
  resolveParaPath,
} from './paths';

// Read access (Story 4.12)
export {
  readParaEntity,
  type ReadOptions,
} from './read';

// Write access (Story 4.13)
export {
  writeParaEntity,
  deleteParaEntity,
  type WriteOptions,
  type DeleteOptions,
} from './write';

// Entity type detection
export {
  type ParaEntityType,
} from './paths';

// Initialization
export { initParaRoot, type ParaInitResult, type ParaInitError } from './init';

// Projects
export {
  initProjectsDirectory,
  type ProjectsInitResult,
  type ProjectsInitError,
} from './projects';

// Areas
export {
  initAreasDirectory,
  type AreasInitResult,
  type AreasInitError,
} from './areas';

// Inbox
export {
  initInboxDirectory,
  INBOX_ITEMS_DIR,
  type InboxInitResult,
  type InboxInitError,
} from './inbox';

// Archive
export {
  initArchiveDirectory,
  loadArchiveIndex,
  getDefaultArchiveIndex,
  type ArchiveInitResult,
  type ArchiveError,
} from './archive';

// Resources
export {
  initResourcesDirectory,
  RESOURCES_CONTACTS_DIR,
  type ResourcesInitResult,
  type ResourcesInitError,
} from './resources';

// Contacts (subdirectory of Resources)
export {
  initContactsIndex,
  CONTACTS_INDEX_FILENAME,
  type ContactsIndexInitResult,
  type ContactsIndexInitError,
} from './contacts';

// Config
export {
  getDefaultConfig,
  initOrionConfig,
  loadConfig,
  CONFIG_FILENAME,
  type ConfigInitResult,
  type ConfigError,
} from './config';

// Schemas
export {
  OrionPreferencesSchema,
  OrionConfigSchema,
  type OrionPreferences,
  type OrionConfig,
} from './schemas/config';

export {
  InboxItemSchema,
  InboxStatsSchema,
  InboxQueueSchema,
  type InboxItem,
  type InboxStats,
  type InboxQueue,
} from './schemas/inbox';

export {
  ArchivedItemSchema,
  ArchiveStatsSchema,
  ArchiveIndexSchema,
  type ArchivedItem,
  type ArchiveStats,
  type ArchiveIndex,
} from './schemas/archive';

export {
  ContactsSubdirIndexSchema,
  ContactsSubdirStatsSchema,
  type ContactsSubdirIndex,
  type ContactsSubdirStats,
} from './schemas/contact';

// ID Utilities — canonical source: @/db/schema/id-generator
// (ids.ts removed in PARA Entity Relations Phase 0C — was dead code)

// Orchestration (Epic 4)
export {
  initializeParaFilesystem,
  type ParaOrchestrationResult,
  type ParaOrchestrationError,
} from './orchestrate';
