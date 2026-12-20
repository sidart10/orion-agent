/**
 * Detect Changed Modules
 *
 * Find modules affected by git changes or recent file modifications.
 * Features:
 *   - Git-aware: detects staged, unstaged, or last commit changes
 *   - Fallback: finds files modified in last 24 hours
 *   - Excludes common system/build directories
 *
 * Ported from CCW tools/detect-changed-modules.ts (343 LOC).
 */

import { readdirSync, statSync, existsSync } from 'node:fs';
import { join, resolve, dirname, extname, relative } from 'node:path';
import { execFileSync } from 'node:child_process';

// Timeout constants (inlined from CCW exec-constants.ts)
const EXEC_TIMEOUTS = {
  GIT_QUICK: 5_000,
  GIT_DIFF: 10_000,
};

// Source file extensions to track
const SOURCE_EXTENSIONS = [
  '.md', '.js', '.ts', '.jsx', '.tsx',
  '.py', '.go', '.rs', '.java', '.cpp', '.c', '.h',
  '.sh', '.ps1', '.json', '.yaml', '.yml',
];

// Directories to exclude
const EXCLUDE_DIRS = [
  '.git', '__pycache__', 'node_modules', '.venv', 'venv', 'env',
  'dist', 'build', '.cache', '.pytest_cache', '.mypy_cache',
  'coverage', '.nyc_output', 'logs', 'tmp', 'temp',
];

/**
 * Check if an error is a timeout error.
 * @param {unknown} error
 * @returns {boolean}
 */
function isExecTimeoutError(error) {
  const code = error?.code ?? error?.errno;
  if (code === 'ETIMEDOUT') return true;
  const message = typeof error?.message === 'string' ? error.message : '';
  return message.includes('ETIMEDOUT');
}

/**
 * Check if git is available and we're in a repo.
 * @param {string} basePath
 * @returns {boolean}
 */
function isGitRepo(basePath) {
  try {
    execFileSync('git', ['rev-parse', '--git-dir'], {
      cwd: basePath,
      stdio: 'pipe',
      timeout: EXEC_TIMEOUTS.GIT_QUICK,
    });
    return true;
  } catch (e) {
    if (isExecTimeoutError(e)) {
      console.warn(`[detect_changed_modules] git rev-parse timed out after ${EXEC_TIMEOUTS.GIT_QUICK}ms`);
    }
    return false;
  }
}

/**
 * Get changed files from git (staged + unstaged + last commit fallback).
 * @param {string} basePath
 * @returns {string[]}
 */
function getGitChangedFiles(basePath) {
  try {
    // Get staged + unstaged changes
    let output = execFileSync('git', ['diff', '--name-only', 'HEAD'], {
      cwd: basePath,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: EXEC_TIMEOUTS.GIT_DIFF,
    }).trim();

    const cachedOutput = execFileSync('git', ['diff', '--name-only', '--cached'], {
      cwd: basePath,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: EXEC_TIMEOUTS.GIT_DIFF,
    }).trim();

    if (cachedOutput) {
      output = output ? `${output}\n${cachedOutput}` : cachedOutput;
    }

    // If no working changes, check last commit
    if (!output) {
      output = execFileSync('git', ['diff', '--name-only', 'HEAD~1', 'HEAD'], {
        cwd: basePath,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
        timeout: EXEC_TIMEOUTS.GIT_DIFF,
      }).trim();
    }

    return output ? output.split('\n').filter(f => f.trim()) : [];
  } catch (e) {
    if (isExecTimeoutError(e)) {
      console.warn(`[detect_changed_modules] git diff timed out after ${EXEC_TIMEOUTS.GIT_DIFF}ms`);
    }
    return [];
  }
}

/**
 * Find recently modified files (fallback when no git changes).
 * @param {string} basePath
 * @param {number} [hoursAgo=24]
 * @returns {string[]}
 */
function findRecentlyModified(basePath, hoursAgo = 24) {
  const results = [];
  const cutoffTime = Date.now() - (hoursAgo * 60 * 60 * 1000);

  function scan(dirPath) {
    try {
      const entries = readdirSync(dirPath, { withFileTypes: true });

      for (const entry of entries) {
        if (entry.isDirectory()) {
          if (EXCLUDE_DIRS.includes(entry.name)) continue;
          scan(join(dirPath, entry.name));
        } else if (entry.isFile()) {
          const ext = extname(entry.name).toLowerCase();
          if (!SOURCE_EXTENSIONS.includes(ext)) continue;

          const fullPath = join(dirPath, entry.name);
          try {
            const stat = statSync(fullPath);
            if (stat.mtimeMs > cutoffTime) {
              results.push(relative(basePath, fullPath));
            }
          } catch {
            // Skip files we can't stat
          }
        }
      }
    } catch {
      // Ignore permission errors
    }
  }

  scan(basePath);
  return results;
}

/**
 * Extract unique parent directories from file list.
 * @param {string[]} files
 * @returns {string[]}
 */
function extractDirectories(files) {
  const dirs = new Set();

  for (const file of files) {
    const dir = dirname(file);
    if (dir === '.' || dir === '') {
      dirs.add('.');
    } else {
      dirs.add('./' + dir.replace(/\\/g, '/'));
    }
  }

  return Array.from(dirs).sort();
}

/**
 * Count files in directory.
 * @param {string} dirPath
 * @returns {number}
 */
function countFiles(dirPath) {
  try {
    const entries = readdirSync(dirPath, { withFileTypes: true });
    return entries.filter(e => e.isFile()).length;
  } catch {
    return 0;
  }
}

/**
 * Get file types in directory.
 * @param {string} dirPath
 * @returns {string[]}
 */
function getFileTypes(dirPath) {
  const types = new Set();
  try {
    const entries = readdirSync(dirPath, { withFileTypes: true });
    entries.forEach(entry => {
      if (entry.isFile()) {
        const ext = extname(entry.name).slice(1);
        if (ext) types.add(ext);
      }
    });
  } catch {
    // Ignore
  }
  return Array.from(types);
}

/**
 * Detect modules affected by git changes or recent file modifications.
 *
 * @param {object} params
 * @param {string} [params.format='paths'] - Output format: list, grouped, paths
 * @param {string} [params.path='.'] - Target directory path
 * @returns {object} Result with format, change_source, changed_files_count, affected_modules_count, results, output
 */
export function detectChangedModules(params = {}) {
  const format = params.format || 'paths';
  const targetPath = params.path || '.';

  try {
    const basePath = resolve(process.cwd(), targetPath);

    if (!existsSync(basePath)) {
      return { error: `Directory not found: ${basePath}` };
    }

    // Get changed files
    let changedFiles = [];
    let changeSource = 'none';

    if (isGitRepo(basePath)) {
      changedFiles = getGitChangedFiles(basePath);
      changeSource = changedFiles.length > 0 ? 'git' : 'none';
    }

    // Fallback to recently modified files
    if (changedFiles.length === 0) {
      changedFiles = findRecentlyModified(basePath);
      changeSource = changedFiles.length > 0 ? 'mtime' : 'none';
    }

    // Extract affected directories
    const affectedDirs = extractDirectories(changedFiles);

    // Build module results
    const results = [];

    for (const dir of affectedDirs) {
      const fullPath = dir === '.' ? basePath : resolve(basePath, dir);
      if (!existsSync(fullPath) || !statSync(fullPath).isDirectory()) continue;

      const fileCount = countFiles(fullPath);
      const types = getFileTypes(fullPath);
      const depth = dir === '.' ? 0 : (dir.match(/\//g) || []).length;
      const hasClaude = existsSync(join(fullPath, 'CLAUDE.md'));

      results.push({
        depth,
        path: dir,
        files: fileCount,
        types,
        has_claude: hasClaude,
      });
    }

    // Format output
    let output;
    switch (format) {
      case 'list':
        output = results.map(r =>
          `depth:${r.depth}|path:${r.path}|files:${r.files}|types:[${r.types.join(',')}]|has_claude:${r.has_claude ? 'yes' : 'no'}|status:changed`
        ).join('\n');
        break;

      case 'grouped': {
        const maxDepth = results.length > 0 ? Math.max(...results.map(r => r.depth)) : 0;
        const lines = ['Affected modules by changes:'];

        for (let d = 0; d <= maxDepth; d++) {
          const atDepth = results.filter(r => r.depth === d);
          if (atDepth.length > 0) {
            lines.push(`  Depth ${d}:`);
            atDepth.forEach(r => {
              const claudeIndicator = r.has_claude ? ' [OK]' : '';
              lines.push(`    - ${r.path}${claudeIndicator} (changed)`);
            });
          }
        }

        if (results.length === 0) {
          lines.push('  No recent changes detected');
        }

        output = lines.join('\n');
        break;
      }

      case 'paths':
      default:
        output = affectedDirs.join('\n');
        break;
    }

    return {
      format,
      change_source: changeSource,
      changed_files_count: changedFiles.length,
      affected_modules_count: results.length,
      results,
      output,
    };
  } catch (err) {
    return { error: `Failed to detect changed modules: ${err.message}` };
  }
}
