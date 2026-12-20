/**
 * Graph Tool
 * Read-only SQLite access to CodexLens code graph index databases.
 *
 * Subcommands:
 *   ccw graph nodes <path>          — Get code symbols as graph nodes
 *   ccw graph edges <path>          — Get dependency relationships as graph edges
 *   ccw graph files <path>          — List indexed files
 *   ccw graph impact <symbol>       — Impact analysis: who depends on this symbol?
 *
 * Database resolution:
 *   CodexLens stores indexes at:
 *     <CODEXLENS_INDEX_DIR>/<normalized-project-path>/_index.db
 *   Default CODEXLENS_INDEX_DIR: ~/.codexlens/indexes
 *
 * Uses node:sqlite (DatabaseSync) — zero npm deps.
 */

import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { createRequire } from 'node:module';

const _require = createRequire(import.meta.url);

// ── Index root resolution ───────────────────────────────────────────

/**
 * Get the CodexLens index root directory.
 * Priority:
 *   1. CODEXLENS_INDEX_DIR env var
 *   2. CODEXLENS_DATA_DIR/indexes
 *   3. ~/.codexlens/indexes
 * @returns {string}
 */
function getIndexRoot() {
  const indexDir = process.env.CODEXLENS_INDEX_DIR;
  if (indexDir) return indexDir;

  const dataDir = process.env.CODEXLENS_DATA_DIR;
  if (dataDir) return join(dataDir, 'indexes');

  return join(homedir(), '.codexlens', 'indexes');
}

// ── Path mapping ────────────────────────────────────────────────────

/**
 * Normalize a source path to cross-platform storage format.
 * Windows: D:\path\to\dir -> D/path/to/dir
 * Unix:    /home/user/path -> home/user/path
 * @param {string} sourcePath
 * @returns {string}
 */
function normalizePath(sourcePath) {
  const resolved = sourcePath.replace(/\\/g, '/');

  // Handle Windows paths with drive letters
  if (process.platform === 'win32' && /^[A-Za-z]:/.test(resolved)) {
    const drive = resolved[0];
    const rest = resolved.slice(2);
    return `${drive}${rest}`.replace(/^\//, '');
  }

  // Unix: remove leading slash
  return resolved.replace(/^\//, '');
}

/**
 * Convert source path to the index DB directory.
 * @param {string} sourcePath - Absolute project path
 * @returns {string} Path to the index directory (contains _index.db)
 */
function sourceToIndexDir(sourcePath) {
  const indexRoot = getIndexRoot();
  const normalized = normalizePath(sourcePath);
  return join(indexRoot, normalized);
}

/**
 * Open a read-only DatabaseSync connection.
 * @param {string} dbPath
 * @returns {import('node:sqlite').DatabaseSync|null}
 */
function openDb(dbPath) {
  if (!dbPath || !existsSync(dbPath)) return null;
  try {
    const { DatabaseSync } = _require('node:sqlite');
    return new DatabaseSync(dbPath, { readOnly: true });
  } catch (err) {
    if (err?.code === 'ERR_MODULE_NOT_FOUND' || err?.code === 'MODULE_NOT_FOUND' ||
        (err?.message && err.message.includes('node:sqlite'))) {
      process.stderr.write(`[graph] node:sqlite unavailable (requires Node >= 22.5): ${err.message}\n`);
    }
    return null;
  }
}

// ── Recursive DB discovery ──────────────────────────────────────────

/**
 * Find all _index.db files recursively in a directory.
 * @param {string} dir
 * @returns {string[]} Array of absolute paths to _index.db files
 */
function findAllIndexDbs(dir) {
  const dbs = [];

  function traverse(currentDir) {
    const dbPath = join(currentDir, '_index.db');
    if (existsSync(dbPath)) {
      dbs.push(dbPath);
    }

    try {
      const entries = readdirSync(currentDir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory()) {
          traverse(join(currentDir, entry.name));
        }
      }
    } catch {
      // Skip directories we can't read
    }
  }

  traverse(dir);
  return dbs;
}

// ── Symbol kind / relationship type mapping ─────────────────────────

/**
 * Map codex-lens symbol kinds to graph node types.
 * Returns null for non-code symbols (markdown headings, etc.)
 * @param {string} kind
 * @returns {string|null}
 */
function mapSymbolKind(kind) {
  const kindLower = kind.toLowerCase();

  // Exclude markdown headings
  if (/^h[1-6]$/.test(kindLower)) return null;

  const kindMap = {
    'function': 'FUNCTION',
    'class': 'CLASS',
    'method': 'METHOD',
    'variable': 'VARIABLE',
    'module': 'MODULE',
    'interface': 'CLASS',
    'type': 'CLASS',
    'constant': 'VARIABLE',
    'property': 'VARIABLE',
    'parameter': 'VARIABLE',
    'import': 'MODULE',
    'export': 'MODULE',
  };
  return kindMap[kindLower] || 'VARIABLE';
}

/**
 * Map codex-lens relationship types to graph edge types.
 * @param {string} relType
 * @returns {string}
 */
function mapRelationType(relType) {
  const typeMap = {
    'call': 'CALLS',
    'import': 'IMPORTS',
    'inherits': 'INHERITS',
    'uses': 'CALLS',
  };
  return typeMap[relType.toLowerCase()] || 'CALLS';
}

/**
 * Sanitize a string for use in SQL LIKE patterns.
 * Escapes special characters: %, _, [, ]
 * @param {string} input
 * @returns {string}
 */
function sanitizeForLike(input) {
  return input
    .replace(/\[/g, '[[]')
    .replace(/%/g, '[%]')
    .replace(/_/g, '[_]');
}

/**
 * Parse a symbol ID format.
 * Expected: file:name:line or just symbolName
 * @param {string} symbolId
 * @returns {string|null} Sanitized symbol name or null if invalid
 */
function parseSymbolId(symbolId) {
  if (!symbolId || symbolId.length > 500) return null;

  // Remove potentially dangerous characters
  const sanitized = symbolId.replace(/[<>'";&|`$\\]/g, '');

  // Parse format: file:name:line
  const parts = sanitized.split(':');
  if (parts.length >= 2) {
    const name = parts[1].trim();
    return name.length > 0 ? name : null;
  }

  return sanitized.trim() || null;
}

// ── Subcommand: nodes ───────────────────────────────────────────────

/**
 * Get code symbols as graph nodes for a project path.
 * @param {string} projectPath - Absolute project path
 * @param {object} [opts]
 * @param {string} [opts.file] - Filter by file path (LIKE %filter%)
 * @param {string} [opts.module] - Filter by module/directory prefix
 * @param {number} [opts.limit=1000] - Max nodes to return
 * @returns {object}
 */
export function getGraphNodes(projectPath, opts = {}) {
  const resolved = resolve(projectPath);
  const indexDir = sourceToIndexDir(resolved);

  if (!existsSync(indexDir)) {
    return { nodes: [], total: 0, message: `No CodexLens index found for: ${projectPath}` };
  }

  const dbPaths = findAllIndexDbs(indexDir);
  if (dbPaths.length === 0) {
    return { nodes: [], total: 0, message: `No index databases found under: ${indexDir}` };
  }

  const limit = Math.min(opts.limit || 1000, 5000);
  const allNodes = [];
  let remaining = limit;
  let hasMore = false;

  for (const dbPath of dbPaths) {
    if (remaining <= 0) break;

    const db = openDb(dbPath);
    if (!db) continue;

    try {
      let whereClause = '';
      const params = [];

      if (opts.file) {
        const sanitized = sanitizeForLike(opts.file);
        whereClause = 'WHERE f.full_path LIKE ?';
        params.push(`%${sanitized}%`);
      } else if (opts.module) {
        const sanitized = sanitizeForLike(opts.module);
        whereClause = 'WHERE f.full_path LIKE ?';
        params.push(`${sanitized}%`);
      }

      // Request remaining + 1 to detect hasMore
      params.push(remaining + 1);

      const query = `
        SELECT s.id, s.name, s.kind, s.start_line, f.full_path as file
        FROM symbols s
        JOIN files f ON s.file_id = f.id
        ${whereClause}
        ORDER BY f.full_path, s.start_line
        LIMIT ?
      `;

      const rows = db.prepare(query).all(...params);

      let addedCount = 0;
      for (const row of rows) {
        if (addedCount >= remaining) {
          hasMore = true;
          break;
        }
        const type = mapSymbolKind(row.kind);
        if (type !== null) {
          allNodes.push({
            id: `${row.file}:${row.name}:${row.start_line}`,
            name: row.name,
            type,
            file: row.file,
            line: row.start_line,
          });
          addedCount++;
        }
      }

      // If we got more rows than remaining, there are more results
      if (rows.length > remaining) {
        hasMore = true;
      }

      remaining -= addedCount;
    } catch (err) {
      // Continue with other databases
    } finally {
      try { db.close(); } catch { /* ignore */ }
    }
  }

  return {
    nodes: allNodes,
    total: allNodes.length,
    limit,
    hasMore,
    filters: { file: opts.file || null, module: opts.module || null },
  };
}

// ── Subcommand: edges ───────────────────────────────────────────────

/**
 * Get dependency relationships as graph edges for a project path.
 * @param {string} projectPath - Absolute project path
 * @param {object} [opts]
 * @param {string} [opts.file] - Filter by source file path
 * @param {string} [opts.module] - Filter by module/directory prefix
 * @param {number} [opts.limit=2000] - Max edges to return
 * @returns {object}
 */
export function getGraphEdges(projectPath, opts = {}) {
  const resolved = resolve(projectPath);
  const indexDir = sourceToIndexDir(resolved);

  if (!existsSync(indexDir)) {
    return { edges: [], total: 0, message: `No CodexLens index found for: ${projectPath}` };
  }

  const dbPaths = findAllIndexDbs(indexDir);
  if (dbPaths.length === 0) {
    return { edges: [], total: 0, message: `No index databases found under: ${indexDir}` };
  }

  const limit = Math.min(opts.limit || 2000, 10000);
  const allEdges = [];
  let remaining = limit;
  let hasMore = false;

  for (const dbPath of dbPaths) {
    if (remaining <= 0) break;

    const db = openDb(dbPath);
    if (!db) continue;

    try {
      let whereClause = '';
      const params = [];

      if (opts.file) {
        const sanitized = sanitizeForLike(opts.file);
        whereClause = 'WHERE f.full_path LIKE ?';
        params.push(`%${sanitized}%`);
      } else if (opts.module) {
        const sanitized = sanitizeForLike(opts.module);
        whereClause = 'WHERE f.full_path LIKE ?';
        params.push(`${sanitized}%`);
      }

      // Request remaining + 1 to detect hasMore
      params.push(remaining + 1);

      const query = `
        SELECT
          s.name as source_name,
          s.start_line as source_line,
          f.full_path as source_file,
          r.target_qualified_name,
          r.relationship_type,
          r.target_file
        FROM code_relationships r
        JOIN symbols s ON r.source_symbol_id = s.id
        JOIN files f ON s.file_id = f.id
        ${whereClause}
        ORDER BY f.full_path, s.start_line
        LIMIT ?
      `;

      const rows = db.prepare(query).all(...params);

      let addedCount = 0;
      for (const row of rows) {
        if (addedCount >= remaining) {
          hasMore = true;
          break;
        }
        allEdges.push({
          source: `${row.source_file}:${row.source_name}:${row.source_line}`,
          target: row.target_qualified_name,
          type: mapRelationType(row.relationship_type),
          sourceLine: row.source_line,
          sourceFile: row.source_file,
        });
        addedCount++;
      }

      // If we got more rows than remaining, there are more results
      if (rows.length > remaining) {
        hasMore = true;
      }

      remaining -= addedCount;
    } catch (err) {
      // Continue with other databases
    } finally {
      try { db.close(); } catch { /* ignore */ }
    }
  }

  return {
    edges: allEdges,
    total: allEdges.length,
    limit,
    hasMore,
    filters: { file: opts.file || null, module: opts.module || null },
  };
}

// ── Subcommand: files ───────────────────────────────────────────────

/**
 * List all indexed files and modules for a project path.
 * @param {string} projectPath - Absolute project path
 * @returns {object} { files, modules }
 */
export function getGraphFiles(projectPath) {
  const resolved = resolve(projectPath);
  const indexDir = sourceToIndexDir(resolved);

  if (!existsSync(indexDir)) {
    return { files: [], modules: [], message: `No CodexLens index found for: ${projectPath}` };
  }

  const dbPaths = findAllIndexDbs(indexDir);
  if (dbPaths.length === 0) {
    return { files: [], modules: [], message: `No index databases found under: ${indexDir}` };
  }

  const filesSet = new Set();
  const modulesSet = new Set();

  for (const dbPath of dbPaths) {
    const db = openDb(dbPath);
    if (!db) continue;

    try {
      const rows = db.prepare('SELECT DISTINCT full_path FROM files').all();
      for (const row of rows) {
        const filePath = row.full_path;
        filesSet.add(filePath);

        // Extract module path (directory)
        const lastSlash = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
        if (lastSlash > 0) {
          modulesSet.add(filePath.substring(0, lastSlash));
        }
      }
    } catch (err) {
      // Continue with other databases
    } finally {
      try { db.close(); } catch { /* ignore */ }
    }
  }

  return {
    files: Array.from(filesSet).sort(),
    modules: Array.from(modulesSet).sort(),
    fileCount: filesSet.size,
    moduleCount: modulesSet.size,
  };
}

// ── Subcommand: impact ──────────────────────────────────────────────

/**
 * Impact analysis: find all symbols that depend on a given symbol.
 * @param {string} symbolId - Symbol identifier (file:name:line or just name)
 * @param {object} [opts]
 * @param {string} [opts.projectPath] - Project root to search in
 * @returns {object} { directDependents, affectedFiles }
 */
export function analyzeImpact(symbolId, opts = {}) {
  const projectPath = opts.projectPath || process.cwd();
  const resolved = resolve(projectPath);
  const indexDir = sourceToIndexDir(resolved);
  const rootDbPath = join(indexDir, '_index.db');

  if (!existsSync(rootDbPath)) {
    return {
      directDependents: [],
      affectedFiles: [],
      message: `No CodexLens index database found at: ${rootDbPath}`,
    };
  }

  const symbolName = parseSymbolId(symbolId);
  if (!symbolName) {
    return { error: `Invalid symbol ID format: ${symbolId}` };
  }

  const db = openDb(rootDbPath);
  if (!db) {
    return { error: `Failed to open index database: ${rootDbPath}` };
  }

  try {
    const sanitizedName = sanitizeForLike(symbolName);

    const rows = db.prepare(`
      SELECT DISTINCT
        s.name as dependent_name,
        f.full_path as dependent_file,
        s.start_line as dependent_line
      FROM code_relationships r
      JOIN symbols s ON r.source_symbol_id = s.id
      JOIN files f ON s.file_id = f.id
      WHERE r.target_qualified_name LIKE ?
    `).all(`%${sanitizedName}%`);

    const directDependents = rows.map(row =>
      `${row.dependent_file}:${row.dependent_name}:${row.dependent_line}`
    );

    const affectedFiles = [...new Set(rows.map(row => row.dependent_file))];

    return {
      symbol: symbolId,
      resolvedName: symbolName,
      directDependents,
      affectedFiles,
      dependentCount: directDependents.length,
      affectedFileCount: affectedFiles.length,
    };
  } catch (err) {
    return { error: `Impact analysis failed: ${err.message}` };
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}
