/**
 * DeepWiki Tool
 * Read-only SQLite access to CodexLens DeepWiki documentation index.
 *
 * Subcommands:
 *   ccw deepwiki symbols <paths...>  — Get LLM-generated symbol documentation for source files
 *   ccw deepwiki stale <path>        — Find files that need re-documentation
 *
 * Database resolution:
 *   1. <project>/.codexlens/deepwiki_index.db  (project-local)
 *   2. ~/.codexlens/deepwiki_index.db          (global fallback)
 *
 * Uses node:sqlite (DatabaseSync) — zero npm deps.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';

const _require = createRequire(import.meta.url);

// ── DB path resolution ──────────────────────────────────────────────

/**
 * Resolve the deepwiki_index.db path.
 * Priority:
 *   1. <projectPath>/.codexlens/deepwiki_index.db
 *   2. ~/.codexlens/deepwiki_index.db
 * @param {string} [projectPath] - Project directory to check first
 * @returns {string|null} Absolute path to DB, or null if not found
 */
function resolveDbPath(projectPath) {
  if (projectPath) {
    const projectDb = join(resolve(projectPath), '.codexlens', 'deepwiki_index.db');
    if (existsSync(projectDb)) return projectDb;
  }
  const globalDb = join(homedir(), '.codexlens', 'deepwiki_index.db');
  if (existsSync(globalDb)) return globalDb;
  return null;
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
      process.stderr.write(`[deepwiki] node:sqlite unavailable (requires Node >= 22.5): ${err.message}\n`);
    }
    return null;
  }
}

// ── Subcommand: symbols ─────────────────────────────────────────────

/**
 * Get symbol documentation for one or more source file paths.
 * @param {string[]} paths - Source file paths to look up
 * @param {object} [opts]
 * @param {string} [opts.projectPath] - Project root for DB resolution
 * @returns {object} { symbols: Record<string, SymbolInfo[]>, dbPath, queriedPaths }
 */
export function getSymbolsForPaths(paths, opts = {}) {
  const dbPath = resolveDbPath(opts.projectPath);
  if (!dbPath) {
    return { error: 'DeepWiki database not found. Run codex-lens deepwiki indexing first.' };
  }

  const db = openDb(dbPath);
  if (!db) {
    return { error: `Failed to open DeepWiki database at ${dbPath}` };
  }

  try {
    if (!paths || paths.length === 0) {
      return { symbols: {}, dbPath, queriedPaths: [] };
    }

    const normalizedPaths = paths.map(p => p.replace(/\\/g, '/'));
    const result = {};

    // Query symbols for each path individually (node:sqlite doesn't support
    // dynamic IN-clause placeholder expansion in the same way as better-sqlite3,
    // so we use a per-path query — acceptable for typical batch sizes of 1-20).
    const stmt = db.prepare(`
      SELECT source_file, name, type, doc_file, anchor, start_line, end_line, staleness_score
      FROM deepwiki_symbols
      WHERE source_file = ?
      ORDER BY start_line
    `);

    for (const np of normalizedPaths) {
      const rows = stmt.all(np);
      if (rows.length > 0) {
        result[np] = rows.map(r => ({
          name: r.name,
          type: r.type,
          doc_file: r.doc_file,
          anchor: r.anchor,
          start_line: r.start_line,
          end_line: r.end_line,
          staleness_score: r.staleness_score,
        }));
      }
    }

    // Also get doc metadata (generated_at, llm_tool) for each file
    const docStmt = db.prepare(`
      SELECT doc_file FROM deepwiki_symbols WHERE source_file = ? LIMIT 1
    `);
    const metaStmt = db.prepare(`
      SELECT generated_at, llm_tool FROM deepwiki_docs WHERE path = ?
    `);

    const metadata = {};
    for (const np of normalizedPaths) {
      if (!result[np]) continue;
      const docRow = docStmt.get(np);
      if (docRow) {
        const meta = metaStmt.get(docRow.doc_file);
        if (meta) {
          metadata[np] = {
            generated_at: meta.generated_at ? new Date(meta.generated_at * 1000).toISOString() : null,
            llm_tool: meta.llm_tool || null,
          };
        }
      }
    }

    return {
      symbols: result,
      metadata,
      dbPath,
      queriedPaths: normalizedPaths,
      matchedFiles: Object.keys(result).length,
      totalSymbols: Object.values(result).reduce((sum, arr) => sum + arr.length, 0),
    };
  } catch (err) {
    return { error: `DeepWiki query failed: ${err.message}` };
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}

// ── SQL LIKE sanitization ────────────────────────────────────────────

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

// ── Subcommand: stale ───────────────────────────────────────────────

/**
 * Find files under a path that have stale or missing documentation.
 * Computes SHA-256 of current file content and compares with stored hash.
 * @param {string} targetPath - Directory or file to check
 * @param {object} [opts]
 * @param {string} [opts.projectPath] - Project root for DB resolution
 * @returns {object} { staleFiles, checkedCount, staleCount }
 */
export function findStaleFiles(targetPath, opts = {}) {
  const dbPath = resolveDbPath(opts.projectPath);
  if (!dbPath) {
    return { error: 'DeepWiki database not found. Run codex-lens deepwiki indexing first.' };
  }

  const db = openDb(dbPath);
  if (!db) {
    return { error: `Failed to open DeepWiki database at ${dbPath}` };
  }

  try {
    const resolved = resolve(targetPath).replace(/\\/g, '/');

    // Get all indexed files that match the target path prefix
    const rows = db.prepare(`
      SELECT path, content_hash FROM deepwiki_files
      WHERE path LIKE ?
      ORDER BY path
    `).all(`${resolved}%`);

    if (rows.length === 0) {
      // Also try without the leading slash for relative paths stored in DB
      const withoutSlash = resolved.replace(/^\//, '');
      const rows2 = db.prepare(`
        SELECT path, content_hash FROM deepwiki_files
        WHERE path LIKE ?
        ORDER BY path
      `).all(`%${sanitizeForLike(withoutSlash)}%`);

      if (rows2.length === 0) {
        return {
          staleFiles: [],
          checkedCount: 0,
          staleCount: 0,
          message: `No indexed files found matching: ${targetPath}`,
          dbPath,
        };
      }
      // Use these rows instead
      return checkStaleness(rows2, dbPath);
    }

    return checkStaleness(rows, dbPath);
  } catch (err) {
    return { error: `Stale check failed: ${err.message}` };
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}

/**
 * Check staleness of indexed files by comparing content hashes.
 * @param {Array<{path: string, content_hash: string}>} rows
 * @param {string} dbPath
 * @returns {object}
 */
function checkStaleness(rows, dbPath) {
  const staleFiles = [];

  for (const row of rows) {
    const filePath = row.path;
    if (!existsSync(filePath)) {
      // File was deleted — it's stale
      staleFiles.push({
        path: filePath,
        reason: 'deleted',
        stored_hash: row.content_hash,
        current_hash: null,
      });
      continue;
    }

    try {
      const content = readFileSync(filePath, 'utf-8');
      const currentHash = createHash('sha256').update(content).digest('hex');

      if (currentHash !== row.content_hash) {
        staleFiles.push({
          path: filePath,
          reason: 'modified',
          stored_hash: row.content_hash,
          current_hash: currentHash,
        });
      }
    } catch {
      // Can't read file — mark as stale
      staleFiles.push({
        path: filePath,
        reason: 'unreadable',
        stored_hash: row.content_hash,
        current_hash: null,
      });
    }
  }

  return {
    staleFiles,
    checkedCount: rows.length,
    staleCount: staleFiles.length,
    freshCount: rows.length - staleFiles.length,
    dbPath,
  };
}
