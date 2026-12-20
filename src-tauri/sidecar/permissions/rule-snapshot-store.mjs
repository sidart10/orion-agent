import { createRequire } from 'module';

const require_ = createRequire(import.meta.url);

function openReadOnly(dbPath) {
  if (!dbPath) {
    throw new Error('ORION_DB_PATH is required for authoritative background access rules');
  }
  const { DatabaseSync } = require_('node:sqlite');
  return new DatabaseSync(dbPath, { readOnly: true });
}

/**
 * Load the exact active project/global snapshot used by a background run.
 * @param {{db?: any, dbPath?: string|null, projectPath?: string|null}} [options]
 */
export function loadActiveRuleSnapshot({ db = null, dbPath = process.env.ORION_DB_PATH, projectPath = null } = {}) {
  const owned = !db;
  const connection = db || openReadOnly(dbPath);
  try {
    const exact = projectPath || '__no_project__';
    return connection.prepare(
      `SELECT tool_key AS toolKey, decision, scope_kind AS scopeKind, project_path AS projectPath
       FROM tool_access_rules
       WHERE state = 'active' AND (project_path = ? OR project_path = '__global__')
       ORDER BY CASE WHEN project_path = ? THEN 0 ELSE 1 END, tool_key`,
    ).all(exact, exact);
  } catch (error) {
    throw new Error(`Could not load authoritative background access rules: ${error?.message || error}`);
  } finally {
    if (owned) connection.close();
  }
}

/**
 * Runtime wrapper. Production remains fail-closed; unit harnesses that do not
 * model a profile database get an explicit empty snapshot instead of masking
 * the behavior under test.
 * @param {{db?: any, dbPath?: string|null, projectPath?: string|null}} [options]
 */
export function loadBackgroundRuleSnapshot(options = {}) {
  const dbPath = options.dbPath ?? process.env.ORION_DB_PATH;
  if (!options.db && !dbPath && (process.env.NODE_ENV === 'test' || process.env.VITEST)) return [];
  return loadActiveRuleSnapshot({ ...options, dbPath });
}

/**
 * #587 Phase C2: the exact active path-grant snapshot for a background run —
 * same SQL and ordering as Rust `path_grants::load_active_grants`.
 * @param {{db?: any, dbPath?: string|null, projectPath?: string|null}} [options]
 */
export function loadActivePathGrantSnapshot({ db = null, dbPath = process.env.ORION_DB_PATH, projectPath = null } = {}) {
  const owned = !db;
  const connection = db || openReadOnly(dbPath);
  try {
    const exact = projectPath || '__no_project__';
    return connection
      .prepare(
        `SELECT resource_path AS resourcePath, capability, kind, recursive, scope_kind AS scopeKind, project_path AS projectPath
         FROM path_access_grants
         WHERE state = 'active' AND (project_path = ? OR project_path = '__global__')
         ORDER BY CASE WHEN project_path = ? THEN 0 ELSE 1 END, resource_path, capability`,
      )
      .all(exact, exact)
      .map((row) => ({ ...row, recursive: row.recursive === 1 || row.recursive === true }));
  } catch (error) {
    // A profile database that predates migration 0065 has no grants yet.
    if (/no such table/i.test(String(error?.message || error))) return [];
    throw new Error(`Could not load authoritative background path grants: ${error?.message || error}`);
  } finally {
    if (owned) connection.close();
  }
}

/** Runtime wrapper mirroring loadBackgroundRuleSnapshot (fail-closed in prod). */
export function loadBackgroundPathGrantSnapshot(options = {}) {
  const dbPath = options.dbPath ?? process.env.ORION_DB_PATH;
  if (!options.db && !dbPath && (process.env.NODE_ENV === 'test' || process.env.VITEST)) return [];
  return loadActivePathGrantSnapshot({ ...options, dbPath });
}

/** Authoritative rows replace synthesized preapprovals for the same scope. */
export function mergeRuleSnapshots(preapproved = [], authoritative = []) {
  const merged = new Map();
  for (const rule of [...preapproved, ...authoritative]) {
    if (!rule?.toolKey || !rule?.projectPath) continue;
    merged.set(`${rule.toolKey}\0${rule.projectPath}`, rule);
  }
  return [...merged.values()];
}
