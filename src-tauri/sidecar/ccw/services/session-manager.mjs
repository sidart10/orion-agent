/**
 * CCW Session Manager Service
 *
 * Vault-aware port of CCW's original session-manager.ts (~1000 LOC).
 * Manages workflow session lifecycle: init, list, read, write, update,
 * archive, mkdir, delete, stats.
 *
 * This is a pure service module — NOT an MCP tool. It exports a single
 * `sessionManager(params, deps)` function that returns plain objects.
 *
 * Storage paths use Orion's vault-aware path resolution:
 *   - getCcwRoot() / getCcwRootForRead() for base paths
 *   - getCcwProjectPaths() / getCcwProjectPathsForRead() for project-scoped paths
 *
 * Ported from: Claude-Code-Workflow-main/ccw/src/tools/session-manager.ts
 */

import {
  readFileSync,
  writeFileSync,
  existsSync,
  readdirSync,
  mkdirSync,
  renameSync,
  rmSync,
} from 'fs';
import { resolve, join, dirname } from 'path';
import {
  getCcwProjectPaths,
  getCcwProjectPathsForRead,
  ensureCcwDir,
} from '../config/paths.mjs';

// ── Constants ─────────────────────────────────────────────────────────────

/** Base subdirectory names relative to the project sessions root. */
const ACTIVE_BASE = 'active';
const ARCHIVE_BASE = 'archives';
const LITE_PLAN_BASE = 'lite-plan';
const LITE_FIX_BASE = 'lite-fix';

/** Session ID validation: alphanumeric, hyphens, underscores. */
export const SESSION_ID_PATTERN = /^[a-zA-Z0-9_-]+$/;

/** Valid operations. */
const VALID_OPERATIONS = [
  'init', 'list', 'read', 'write', 'update', 'archive', 'mkdir', 'delete', 'stats',
];

/**
 * Content type to file path routing.
 * `{base}` is replaced with the session base directory.
 * Dynamic params: `{task_id}`, `{filename}`, `{dimension}`, `{iteration}`, `{angle}`.
 *
 * @type {Record<string, string>}
 */
const PATH_ROUTES = {
  // Standard WFS content types
  session:            '{base}/workflow-session.json',
  plan:               '{base}/IMPL_PLAN.md',
  task:               '{base}/.task/{task_id}.json',
  summary:            '{base}/.summaries/{task_id}-summary.md',
  process:            '{base}/.process/{filename}',
  chat:               '{base}/.chat/{filename}',
  brainstorm:         '{base}/.brainstorming/{filename}',
  'review-dim':       '{base}/.review/dimensions/{dimension}.json',
  'review-iter':      '{base}/.review/iterations/{iteration}.json',
  'review-fix':       '{base}/.review/fixes/{filename}',
  todo:               '{base}/TODO_LIST.md',
  context:            '{base}/context-package.json',
  // Lite-specific content types
  'lite-plan':              '{base}/plan.json',
  'lite-fix-plan':          '{base}/fix-plan.json',
  'exploration':            '{base}/exploration-{angle}.json',
  'explorations-manifest':  '{base}/explorations-manifest.json',
  'diagnosis':              '{base}/diagnosis-{angle}.json',
  'diagnoses-manifest':     '{base}/diagnoses-manifest.json',
  'clarifications':         '{base}/clarifications.json',
  'execution-context':      '{base}/execution-context.json',
  'session-metadata':       '{base}/session-metadata.json',
};

// ── Validation ────────────────────────────────────────────────────────────

/**
 * Validate session ID format.
 * @param {string} sessionId
 * @throws {Error} if invalid
 */
export function validateSessionId(sessionId) {
  if (!sessionId || typeof sessionId !== 'string') {
    throw new Error('session_id must be a non-empty string');
  }
  if (!SESSION_ID_PATTERN.test(sessionId)) {
    throw new Error(
      `Invalid session_id format: "${sessionId}". Only alphanumeric, hyphen, and underscore allowed.`
    );
  }
  if (sessionId.length > 100) {
    throw new Error('session_id must be 100 characters or less');
  }
}

/**
 * Validate path_params to prevent path traversal.
 * @param {Record<string, unknown>} pathParams
 * @throws {Error} if traversal characters detected
 */
function validatePathParams(pathParams) {
  for (const [key, value] of Object.entries(pathParams)) {
    if (typeof value !== 'string') continue;
    if (value.includes('..') || value.includes('/') || value.includes('\\')) {
      throw new Error(
        `Invalid path_params.${key}: path traversal characters not allowed`
      );
    }
  }
}

// ── Path Resolution ───────────────────────────────────────────────────────

/**
 * Get the sessions root directory for a project (WRITE path).
 * Returns null when no vault is active.
 *
 * @param {string} projectPath
 * @returns {string|null}
 */
function getSessionsRoot(projectPath) {
  const paths = getCcwProjectPaths(projectPath);
  if (!paths) return null;
  return paths.sessions;
}

/**
 * Get the sessions root directory for a project (READ path, with fallback).
 *
 * @param {string} projectPath
 * @returns {string}
 */
function getSessionsRootForRead(projectPath) {
  const paths = getCcwProjectPathsForRead(projectPath);
  return paths.sessions;
}

/**
 * Get session base path within a specific location.
 *
 * @param {string} sessionsRoot - Sessions root directory
 * @param {string} sessionId
 * @param {'active'|'archived'|'lite-plan'|'lite-fix'} location
 * @returns {string}
 */
function getSessionBase(sessionsRoot, sessionId, location = 'active') {
  const locationMap = {
    active: ACTIVE_BASE,
    archived: ARCHIVE_BASE,
    'lite-plan': LITE_PLAN_BASE,
    'lite-fix': LITE_FIX_BASE,
  };
  const basePath = locationMap[location] || ACTIVE_BASE;
  return join(sessionsRoot, basePath, sessionId);
}

/**
 * Auto-detect session location by searching all known paths.
 * Search order: active, archives, lite-plan, lite-fix.
 *
 * @param {string} sessionsRoot
 * @param {string} sessionId
 * @returns {{ path: string, location: string } | null}
 */
function findSession(sessionsRoot, sessionId) {
  const searchPaths = [
    { path: join(sessionsRoot, ACTIVE_BASE, sessionId), location: 'active' },
    { path: join(sessionsRoot, ARCHIVE_BASE, sessionId), location: 'archived' },
    { path: join(sessionsRoot, LITE_PLAN_BASE, sessionId), location: 'lite-plan' },
    { path: join(sessionsRoot, LITE_FIX_BASE, sessionId), location: 'lite-fix' },
  ];

  for (const { path, location } of searchPaths) {
    if (existsSync(path)) {
      return { path, location };
    }
  }
  return null;
}

/**
 * Resolve content type to file path using PATH_ROUTES.
 *
 * @param {string} base - Session base directory (absolute)
 * @param {string} contentType
 * @param {Record<string, string>} pathParams
 * @returns {string} Absolute file path
 * @throws {Error} if content type is unknown or params are missing
 */
function resolvePath(base, contentType, pathParams = {}) {
  const template = PATH_ROUTES[contentType];
  if (!template) {
    throw new Error(
      `Unknown content_type: ${contentType}. Valid types: ${Object.keys(PATH_ROUTES).join(', ')}`
    );
  }

  let path = template.replace('{base}', base);

  // Replace dynamic parameters
  for (const [key, value] of Object.entries(pathParams)) {
    path = path.replace(`{${key}}`, value);
  }

  // Check for unreplaced placeholders
  const unreplaced = path.match(/\{[^}]+\}/g);
  if (unreplaced) {
    throw new Error(
      `Missing path_params: ${unreplaced.join(', ')} for content_type "${contentType}"`
    );
  }

  return resolve(path);
}

// ── File Helpers ──────────────────────────────────────────────────────────

/**
 * Ensure directory exists (creates recursively).
 * @param {string} dirPath
 */
function ensureDir(dirPath) {
  if (!existsSync(dirPath)) {
    mkdirSync(dirPath, { recursive: true });
  }
}

/**
 * Read and parse a JSON file.
 * @param {string} filePath
 * @returns {any}
 * @throws {Error}
 */
function readJsonFile(filePath) {
  if (!existsSync(filePath)) {
    throw new Error(`File not found: ${filePath}`);
  }
  try {
    const content = readFileSync(filePath, 'utf8');
    return JSON.parse(content);
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new Error(`Invalid JSON in ${filePath}: ${error.message}`);
    }
    throw new Error(`Failed to read ${filePath}: ${error.message}`);
  }
}

/**
 * Write JSON data to file with formatting.
 * @param {string} filePath
 * @param {any} data
 */
function writeJsonFile(filePath, data) {
  ensureDir(dirname(filePath));
  const content = JSON.stringify(data, null, 2);
  writeFileSync(filePath, content, 'utf8');
}

/**
 * Write text content to file.
 * @param {string} filePath
 * @param {string} content
 */
function writeTextFile(filePath, content) {
  ensureDir(dirname(filePath));
  writeFileSync(filePath, content, 'utf8');
}

// ── List Helper ───────────────────────────────────────────────────────────

/**
 * List sessions in a specific directory.
 *
 * @param {string} dirPath
 * @param {string} location - Location identifier for returned sessions
 * @param {string|null} prefix - Optional prefix filter (e.g. 'WFS-'), null = no filter
 * @param {boolean} includeMetadata
 * @returns {Array<{ session_id: string, location: string, metadata?: any }>}
 */
function listSessionsInDir(dirPath, location, prefix, includeMetadata) {
  if (!existsSync(dirPath)) return [];

  try {
    const entries = readdirSync(dirPath, { withFileTypes: true });
    return entries
      .filter(e => e.isDirectory() && (prefix === null || e.name.startsWith(prefix)))
      .map(e => {
        const sessionInfo = { session_id: e.name, location };
        if (includeMetadata) {
          const metaPaths = [
            join(dirPath, e.name, 'workflow-session.json'),
            join(dirPath, e.name, 'session-metadata.json'),
            join(dirPath, e.name, 'explorations-manifest.json'),
            join(dirPath, e.name, 'diagnoses-manifest.json'),
          ];
          for (const metaPath of metaPaths) {
            if (existsSync(metaPath)) {
              try {
                sessionInfo.metadata = readJsonFile(metaPath);
                break;
              } catch { /* continue */ }
            }
          }
        }
        return sessionInfo;
      });
  } catch {
    return [];
  }
}

// ── Operation Handlers ────────────────────────────────────────────────────

/**
 * Operation: init — Create a new session with directory structure.
 */
function executeInit(params, sessionsRoot) {
  const { session_id, metadata, location } = params;

  if (!session_id) {
    throw new Error('Parameter "session_id" is required for init');
  }
  validateSessionId(session_id);

  // Auto-infer location: explicit location > metadata.type > default 'active'
  const sessionLocation =
    (location === 'active' || location === 'archived' || location === 'lite-plan' || location === 'lite-fix')
      ? location
      : (metadata?.type === 'lite-plan' ? 'lite-plan'
        : metadata?.type === 'lite-fix' ? 'lite-fix'
        : 'active');

  // Check for duplicates across all locations
  const existing = findSession(sessionsRoot, session_id);
  if (existing) {
    throw new Error(`Session "${session_id}" already exists in ${existing.location}`);
  }

  const sessionPath = getSessionBase(sessionsRoot, session_id, sessionLocation);
  ensureCcwDir(sessionPath);

  let directoriesCreated = [];
  if (sessionLocation === 'lite-plan' || sessionLocation === 'lite-fix') {
    directoriesCreated = [];
  } else {
    ensureDir(join(sessionPath, '.task'));
    ensureDir(join(sessionPath, '.summaries'));
    ensureDir(join(sessionPath, '.process'));
    directoriesCreated = ['.task', '.summaries', '.process'];
  }

  let sessionMetadata = null;
  if (metadata) {
    const sessionFile = sessionLocation.startsWith('lite-')
      ? join(sessionPath, 'session-metadata.json')
      : join(sessionPath, 'workflow-session.json');

    const sessionData = {
      session_id,
      type: metadata?.type || sessionLocation,
      status: 'initialized',
      created_at: new Date().toISOString(),
      ...metadata,
    };
    writeJsonFile(sessionFile, sessionData);
    sessionMetadata = sessionData;
  }

  return {
    operation: 'init',
    session_id,
    location: sessionLocation,
    path: sessionPath,
    directories_created: directoriesCreated,
    metadata: sessionMetadata,
    message: `Session "${session_id}" initialized in ${sessionLocation}`,
  };
}

/**
 * Operation: list — List sessions across locations.
 */
function executeList(params, sessionsRoot) {
  const { location = 'both', include_metadata = false } = params;

  const result = {
    operation: 'list',
    active: [],
    archived: [],
    litePlan: [],
    liteFix: [],
    total: 0,
  };

  const shouldInclude = (loc) =>
    location === 'all' || location === 'both' || location === loc;

  if (shouldInclude('active')) {
    result.active = listSessionsInDir(
      join(sessionsRoot, ACTIVE_BASE),
      'active',
      null,
      include_metadata
    );
  }

  if (shouldInclude('archived')) {
    result.archived = listSessionsInDir(
      join(sessionsRoot, ARCHIVE_BASE),
      'archived',
      null,
      include_metadata
    );
  }

  if (location === 'all' || location === 'lite-plan') {
    result.litePlan = listSessionsInDir(
      join(sessionsRoot, LITE_PLAN_BASE),
      'lite-plan',
      null,
      include_metadata
    );
  }

  if (location === 'all' || location === 'lite-fix') {
    result.liteFix = listSessionsInDir(
      join(sessionsRoot, LITE_FIX_BASE),
      'lite-fix',
      null,
      include_metadata
    );
  }

  result.total =
    result.active.length + result.archived.length +
    result.litePlan.length + result.liteFix.length;

  return result;
}

/**
 * Operation: read — Read file content by content_type.
 */
function executeRead(params, sessionsRoot) {
  const { session_id, content_type, path_params = {} } = params;

  if (!session_id) {
    throw new Error('Parameter "session_id" is required for read');
  }
  if (!content_type) {
    throw new Error('Parameter "content_type" is required for read');
  }

  validateSessionId(session_id);
  validatePathParams(path_params);

  const session = findSession(sessionsRoot, session_id);
  if (!session) {
    throw new Error(`Session "${session_id}" not found`);
  }

  const filePath = resolvePath(session.path, content_type, path_params);

  if (!existsSync(filePath)) {
    throw new Error(`File not found: ${filePath}`);
  }

  const rawContent = readFileSync(filePath, 'utf8');
  const isJson = filePath.endsWith('.json');
  const content = isJson ? JSON.parse(rawContent) : rawContent;

  return {
    operation: 'read',
    session_id,
    content_type,
    path: filePath,
    location: session.location,
    content,
    is_json: isJson,
  };
}

/**
 * Operation: write — Write content to file by content_type.
 */
function executeWrite(params, sessionsRoot) {
  const { session_id, content_type, content, path_params = {} } = params;

  if (!session_id) {
    throw new Error('Parameter "session_id" is required for write');
  }
  if (!content_type) {
    throw new Error('Parameter "content_type" is required for write');
  }
  if (content === undefined) {
    throw new Error('Parameter "content" is required for write');
  }

  validateSessionId(session_id);
  validatePathParams(path_params);

  const session = findSession(sessionsRoot, session_id);
  if (!session) {
    throw new Error(`Session "${session_id}" not found. Use init operation first.`);
  }

  const filePath = resolvePath(session.path, content_type, path_params);
  const isJson = filePath.endsWith('.json');

  if (isJson) {
    writeJsonFile(filePath, content);
  } else {
    writeTextFile(
      filePath,
      typeof content === 'string' ? content : JSON.stringify(content, null, 2)
    );
  }

  const returnContent =
    content_type === 'task' || content_type === 'summary' ? content : undefined;

  return {
    operation: 'write',
    session_id,
    content_type,
    written_content: returnContent,
    path: filePath,
    location: session.location,
    message: 'File written successfully',
  };
}

/**
 * Operation: update — Shallow-merge into existing JSON file.
 */
function executeUpdate(params, sessionsRoot) {
  const { session_id, content_type, content, path_params = {} } = params;

  if (!session_id) {
    throw new Error('Parameter "session_id" is required for update');
  }
  if (!content_type) {
    throw new Error('Parameter "content_type" is required for update');
  }
  if (!content || typeof content !== 'object') {
    throw new Error('Parameter "content" must be an object for update');
  }

  const session = findSession(sessionsRoot, session_id);
  if (!session) {
    throw new Error(`Session "${session_id}" not found`);
  }

  const filePath = resolvePath(session.path, content_type, path_params);

  if (!filePath.endsWith('.json')) {
    throw new Error('Update operation only supports JSON files');
  }

  let existing = {};
  if (existsSync(filePath)) {
    existing = readJsonFile(filePath);
  }

  const merged = { ...existing, ...content };
  writeJsonFile(filePath, merged);

  return {
    operation: 'update',
    session_id,
    content_type,
    path: filePath,
    location: session.location,
    fields_updated: Object.keys(content),
    merged_data: merged,
    message: 'File updated successfully',
  };
}

/**
 * Operation: archive — Move session from active to archives.
 * Uses verify-then-delete pattern for safety.
 */
function executeArchive(params, sessionsRoot) {
  const { session_id, update_status = true } = params;

  if (!session_id) {
    throw new Error('Parameter "session_id" is required for archive');
  }

  const session = findSession(sessionsRoot, session_id);
  if (!session) {
    throw new Error(`Session "${session_id}" not found`);
  }

  // Lite sessions do not support archiving
  if (session.location === 'lite-plan' || session.location === 'lite-fix') {
    throw new Error(
      `Lite sessions (${session.location}) do not support archiving. Use delete operation instead.`
    );
  }

  // Already archived?
  if (session.location !== 'active') {
    return {
      operation: 'archive',
      session_id,
      status: 'already_archived',
      path: session.path,
      location: session.location,
      message: `Session "${session_id}" is already archived`,
    };
  }

  const archivePath = getSessionBase(sessionsRoot, session_id, 'archived');

  // Update status before archiving
  if (update_status) {
    const metadataFiles = [
      join(session.path, 'workflow-session.json'),
      join(session.path, 'session-metadata.json'),
      join(session.path, 'explorations-manifest.json'),
    ];
    for (const metaFile of metadataFiles) {
      if (existsSync(metaFile)) {
        try {
          const data = readJsonFile(metaFile);
          data.status = 'completed';
          data.archived_at = new Date().toISOString();
          writeJsonFile(metaFile, data);
          break;
        } catch { /* continue */ }
      }
    }

    // Update all task JSONs to completed status
    const taskDir = join(session.path, '.task');
    if (existsSync(taskDir)) {
      const taskFiles = readdirSync(taskDir).filter(f => f.endsWith('.json'));
      for (const taskFile of taskFiles) {
        try {
          const taskPath = join(taskDir, taskFile);
          const taskData = readJsonFile(taskPath);
          if (taskData.status && taskData.status !== 'completed') {
            taskData.status = 'completed';
            taskData.completed_at = new Date().toISOString();
            writeJsonFile(taskPath, taskData);
          }
        } catch { /* skip invalid task files */ }
      }
    }
  }

  // Ensure archive directory exists and move
  ensureDir(dirname(archivePath));
  renameSync(session.path, archivePath);

  // Read metadata after archiving
  let sessionMetadata = null;
  const metadataFiles = [
    join(archivePath, 'workflow-session.json'),
    join(archivePath, 'session-metadata.json'),
    join(archivePath, 'explorations-manifest.json'),
  ];
  for (const metaFile of metadataFiles) {
    if (existsSync(metaFile)) {
      try {
        sessionMetadata = readJsonFile(metaFile);
        break;
      } catch { /* continue */ }
    }
  }

  // Update development index (best-effort)
  if (sessionMetadata) {
    try {
      updateDevelopmentIndex(sessionsRoot, sessionMetadata);
    } catch { /* non-fatal */ }
  }

  return {
    operation: 'archive',
    session_id,
    status: 'archived',
    source: session.path,
    source_location: session.location,
    destination: archivePath,
    metadata: sessionMetadata,
    message: `Session "${session_id}" archived from ${session.location}`,
  };
}

/**
 * Operation: mkdir — Create directories within a session.
 */
function executeMkdir(params, sessionsRoot) {
  const { session_id, dirs } = params;

  if (!session_id) {
    throw new Error('Parameter "session_id" is required for mkdir');
  }
  if (!dirs || !Array.isArray(dirs) || dirs.length === 0) {
    throw new Error('Parameter "dirs" must be a non-empty array');
  }

  const session = findSession(sessionsRoot, session_id);
  if (!session) {
    throw new Error(`Session "${session_id}" not found`);
  }

  const created = [];
  for (const dir of dirs) {
    // Security: prevent path traversal in dir names
    if (typeof dir !== 'string' || dir.includes('..') || dir.includes('/') || dir.includes('\\')) {
      throw new Error(`Invalid directory name: "${dir}". Path traversal characters not allowed.`);
    }
    const dirPath = join(session.path, dir);
    ensureDir(dirPath);
    created.push(dir);
  }

  return {
    operation: 'mkdir',
    session_id,
    location: session.location,
    directories_created: created,
    message: `Created ${created.length} directories`,
  };
}

/**
 * Operation: delete — Delete a file within a session (with path traversal prevention).
 */
function executeDelete(params, sessionsRoot) {
  const { session_id, file_path } = params;

  if (!session_id) {
    throw new Error('Parameter "session_id" is required for delete');
  }
  if (!file_path) {
    throw new Error('Parameter "file_path" is required for delete');
  }

  const session = findSession(sessionsRoot, session_id);
  if (!session) {
    throw new Error(`Session "${session_id}" not found`);
  }

  // Security: Prevent path traversal
  if (file_path.includes('..') || file_path.includes('\\')) {
    throw new Error('Invalid file_path: path traversal characters not allowed');
  }

  const absolutePath = resolve(session.path, file_path);

  // Security: Verify path is within session directory (trailing separator prevents prefix collision)
  const sessionBase = session.path.endsWith('/') ? session.path : session.path + '/';
  if (!absolutePath.startsWith(sessionBase) && absolutePath !== session.path) {
    throw new Error('Security error: file_path must be within session directory');
  }

  if (!existsSync(absolutePath)) {
    throw new Error(`File not found: ${file_path}`);
  }

  rmSync(absolutePath, { force: true });

  return {
    operation: 'delete',
    session_id,
    deleted: file_path,
    absolute_path: absolutePath,
    message: 'File deleted successfully',
  };
}

/**
 * Operation: stats — Get session statistics (tasks, summaries, plan).
 */
function executeStats(params, sessionsRoot) {
  const { session_id } = params;

  if (!session_id) {
    throw new Error('Parameter "session_id" is required for stats');
  }

  const session = findSession(sessionsRoot, session_id);
  if (!session) {
    throw new Error(`Session "${session_id}" not found`);
  }

  const taskDir = join(session.path, '.task');
  const summariesDir = join(session.path, '.summaries');
  const planFile = join(session.path, 'IMPL_PLAN.md');

  const taskStats = {
    total: 0,
    pending: 0,
    in_progress: 0,
    completed: 0,
    blocked: 0,
    cancelled: 0,
  };

  if (existsSync(taskDir)) {
    const taskFiles = readdirSync(taskDir).filter(f => f.endsWith('.json'));
    taskStats.total = taskFiles.length;

    for (const taskFile of taskFiles) {
      try {
        const taskPath = join(taskDir, taskFile);
        const taskData = readJsonFile(taskPath);
        const status = taskData.status || 'unknown';
        if (status in taskStats) {
          taskStats[status]++;
        }
      } catch {
        // Skip invalid task files
      }
    }
  }

  let summariesCount = 0;
  if (existsSync(summariesDir)) {
    summariesCount = readdirSync(summariesDir).filter(f => f.endsWith('.md')).length;
  }

  const hasPlan = existsSync(planFile);

  return {
    operation: 'stats',
    session_id,
    location: session.location,
    tasks: taskStats,
    summaries: summariesCount,
    has_plan: hasPlan,
    message: 'Session statistics retrieved',
  };
}

// ── Development Index ─────────────────────────────────────────────────────

/**
 * Update the project's development index when a session is archived.
 * Best-effort — errors are non-fatal.
 *
 * @param {string} sessionsRoot
 * @param {any} sessionMetadata
 */
function updateDevelopmentIndex(sessionsRoot, sessionMetadata) {
  if (!sessionMetadata || !sessionMetadata.session_id) return;

  // project-tech.json lives at the CCW project root (parent of sessions/)
  const projectRoot = dirname(sessionsRoot);
  const projectTechFile = join(projectRoot, 'project-tech.json');

  if (!existsSync(projectTechFile)) return;

  try {
    const projectData = readJsonFile(projectTechFile);

    if (!projectData.development_index) {
      projectData.development_index = {
        feature: [], enhancement: [], bugfix: [], refactor: [], docs: [],
      };
    }

    const description = (sessionMetadata.description || '').toLowerCase();
    let devType = 'enhancement';

    if (sessionMetadata.type === 'docs') {
      devType = 'docs';
    } else if (/\b(fix|bug|resolve)\b/.test(description)) {
      devType = 'bugfix';
    } else if (/\b(feature|implement|add|create)\b/.test(description)) {
      devType = 'feature';
    } else if (/\b(refactor|restructure|cleanup)\b/.test(description)) {
      devType = 'refactor';
    }

    const entry = {
      title: sessionMetadata.description || sessionMetadata.project || sessionMetadata.session_id,
      sessionId: sessionMetadata.session_id,
      type: devType,
      tags: sessionMetadata.tags || [],
      archivedAt: sessionMetadata.archived_at || new Date().toISOString(),
    };

    if (!projectData.development_index[devType]) {
      projectData.development_index[devType] = [];
    }
    projectData.development_index[devType].push(entry);

    writeJsonFile(projectTechFile, projectData);
  } catch {
    // Non-fatal
  }
}

// ── Main Entry Point ──────────────────────────────────────────────────────

/**
 * Session manager service entry point.
 *
 * @param {object} params
 * @param {string} params.operation - One of: init, list, read, write, update, archive, mkdir, delete, stats
 * @param {string} [params.session_id] - Session identifier
 * @param {string} [params.content_type] - Content type for read/write/update
 * @param {string|object} [params.content] - Content to write/update
 * @param {Record<string, string>} [params.path_params] - Dynamic path parameters
 * @param {object} [params.metadata] - Session metadata (for init)
 * @param {string} [params.location] - Location filter
 * @param {boolean} [params.include_metadata] - Include metadata in list
 * @param {string[]} [params.dirs] - Directories to create (for mkdir)
 * @param {boolean} [params.update_status] - Update status on archive (default true)
 * @param {string} [params.file_path] - Relative file path (for delete)
 *
 * @param {object} deps
 * @param {string} deps.projectPath - Absolute path to the user's project
 *
 * @returns {{ success: true, result: any } | { success: false, error: string }}
 */
export function sessionManager(params, deps) {
  try {
    const { operation } = params || {};
    const { projectPath } = deps || {};

    if (!operation) {
      return {
        success: false,
        error: 'Parameter "operation" is required. Valid operations: ' + VALID_OPERATIONS.join(', '),
      };
    }

    if (!VALID_OPERATIONS.includes(operation)) {
      return {
        success: false,
        error: `Unknown operation: ${operation}. Valid operations: ${VALID_OPERATIONS.join(', ')}`,
      };
    }

    // For write operations (init, write, update, archive, mkdir, delete), we
    // need the write-path sessions root (vault required).
    // For read operations (list, read, stats), we use the read-path (with fallback).
    const needsWrite = ['init', 'write', 'update', 'archive', 'mkdir', 'delete'].includes(operation);

    let sessionsRoot;
    if (needsWrite) {
      sessionsRoot = getSessionsRoot(projectPath);
      if (!sessionsRoot) {
        return {
          success: false,
          error: 'No vault active — cannot perform write operation.',
        };
      }
    } else {
      sessionsRoot = getSessionsRootForRead(projectPath);
    }

    let result;
    switch (operation) {
      case 'init':
        result = executeInit(params, sessionsRoot);
        break;
      case 'list':
        result = executeList(params, sessionsRoot);
        break;
      case 'read':
        result = executeRead(params, sessionsRoot);
        break;
      case 'write':
        result = executeWrite(params, sessionsRoot);
        break;
      case 'update':
        result = executeUpdate(params, sessionsRoot);
        break;
      case 'archive':
        result = executeArchive(params, sessionsRoot);
        break;
      case 'mkdir':
        result = executeMkdir(params, sessionsRoot);
        break;
      case 'delete':
        result = executeDelete(params, sessionsRoot);
        break;
      case 'stats':
        result = executeStats(params, sessionsRoot);
        break;
      default:
        return {
          success: false,
          error: `Unknown operation: ${operation}`,
        };
    }

    return { success: true, result };
  } catch (err) {
    return {
      success: false,
      error: err?.message || String(err),
    };
  }
}
