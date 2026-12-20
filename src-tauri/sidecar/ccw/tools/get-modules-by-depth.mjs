/**
 * Get Modules by Depth
 *
 * Scan project structure and organize modules by directory depth (deepest first).
 * Respects .gitignore patterns and excludes common system directories.
 *
 * Ported from CCW tools/get-modules-by-depth.ts (349 LOC).
 */

import { readdirSync, statSync, existsSync, readFileSync } from 'node:fs';
import { join, resolve, relative, extname } from 'node:path';

// System/cache directories to always exclude
const SYSTEM_EXCLUDES = [
  // Version control and IDE
  '.git', '.gitignore', '.gitmodules', '.gitattributes',
  '.svn', '.hg', '.bzr',
  '.history', '.vscode', '.idea', '.vs', '.vscode-test',
  '.sublime-text', '.atom',
  // Python
  '__pycache__', '.pytest_cache', '.mypy_cache', '.tox',
  '.coverage', 'htmlcov', '.nox', '.venv', 'venv', 'env',
  '.egg-info', '.eggs', '.wheel',
  'site-packages', '.python-version',
  // Node.js/JavaScript
  'node_modules', '.npm', '.yarn', '.pnpm', 'yarn-error.log',
  '.nyc_output', 'coverage', '.next', '.nuxt',
  '.cache', '.parcel-cache', '.vite', 'dist', 'build',
  '.turbo', '.vercel', '.netlify',
  // Build/compile outputs
  'out', 'output', '_site', 'public',
  '.output', '.generated', 'generated', 'gen',
  'bin', 'obj', 'Debug', 'Release',
  // Testing
  'test-results', 'junit.xml', 'test_results',
  'cypress', 'playwright-report', '.playwright',
  // Logs and temp files
  'logs', 'log', 'tmp', 'temp', '.tmp', '.temp',
  // Documentation build outputs
  '_book', 'docs/_build', 'site', 'gh-pages',
  '.docusaurus', '.vuepress', '.gitbook',
  // Cloud and deployment
  '.serverless', '.terraform',
  '.aws', '.azure', '.gcp',
  // Mobile development
  '.gradle', '.expo', '.metro',
  'DerivedData',
  // Game development
  'Library', 'Temp', 'ProjectSettings',
  'MemoryCaptures', 'UserSettings',
];

/**
 * Parse .gitignore file and return patterns.
 * @param {string} basePath
 * @returns {string[]}
 */
function parseGitignore(basePath) {
  const gitignorePath = join(basePath, '.gitignore');
  const patterns = [];

  if (existsSync(gitignorePath)) {
    const content = readFileSync(gitignorePath, 'utf8');
    content.split('\n').forEach(line => {
      line = line.trim();
      // Skip empty lines and comments
      if (!line || line.startsWith('#')) return;
      // Remove trailing slash
      line = line.replace(/\/$/, '');
      patterns.push(line);
    });
  }

  return patterns;
}

/**
 * Check if a path should be excluded.
 * @param {string} name
 * @param {string[]} gitignorePatterns
 * @returns {boolean}
 */
function shouldExclude(name, gitignorePatterns) {
  // Check system excludes
  if (SYSTEM_EXCLUDES.includes(name)) return true;

  // Check gitignore patterns (simple matching)
  for (const pattern of gitignorePatterns) {
    if (name === pattern) return true;
    // Simple wildcard matching
    if (pattern.includes('*')) {
      const regex = new RegExp('^' + pattern.replace(/\*/g, '.*') + '$');
      if (regex.test(name)) return true;
    }
  }

  return false;
}

/**
 * Get file types in a directory.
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
    // Ignore errors
  }
  return Array.from(types);
}

/**
 * Count files in a directory (non-recursive).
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
 * Recursively scan directories and collect info.
 * @param {string} basePath
 * @param {string} currentPath
 * @param {number} depth
 * @param {string[]} gitignorePatterns
 * @param {Array<{depth: number, path: string, files: number, types: string[], has_claude: boolean}>} results
 */
function scanDirectories(basePath, currentPath, depth, gitignorePatterns, results) {
  try {
    const entries = readdirSync(currentPath, { withFileTypes: true });

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (shouldExclude(entry.name, gitignorePatterns)) continue;

      const fullPath = join(currentPath, entry.name);
      const relPath = './' + relative(basePath, fullPath).replace(/\\/g, '/');
      const fileCount = countFiles(fullPath);

      // Only include directories with files
      if (fileCount > 0) {
        const types = getFileTypes(fullPath);
        const hasClaude = existsSync(join(fullPath, 'CLAUDE.md'));

        results.push({
          depth: depth + 1,
          path: relPath,
          files: fileCount,
          types,
          has_claude: hasClaude,
        });
      }

      // Recurse into subdirectories
      scanDirectories(basePath, fullPath, depth + 1, gitignorePatterns, results);
    }
  } catch {
    // Ignore permission errors, etc.
  }
}

/**
 * Format output as list (default) — pipe-delimited, deepest first.
 * @param {Array} results
 * @returns {string}
 */
function formatList(results) {
  results.sort((a, b) => b.depth - a.depth);

  return results.map(r =>
    `depth:${r.depth}|path:${r.path}|files:${r.files}|types:[${r.types.join(',')}]|has_claude:${r.has_claude ? 'yes' : 'no'}`
  ).join('\n');
}

/**
 * Format output as grouped (human-readable).
 * @param {Array} results
 * @returns {string}
 */
function formatGrouped(results) {
  results.sort((a, b) => b.depth - a.depth);

  const maxDepth = results.length > 0 ? Math.max(...results.map(r => r.depth)) : 0;
  const lines = ['Modules by depth (deepest first):'];

  for (let d = maxDepth; d >= 0; d--) {
    const atDepth = results.filter(r => r.depth === d);
    if (atDepth.length > 0) {
      lines.push(`  Depth ${d}:`);
      atDepth.forEach(r => {
        const claudeIndicator = r.has_claude ? ' [OK]' : '';
        lines.push(`    - ${r.path}${claudeIndicator}`);
      });
    }
  }

  return lines.join('\n');
}

/**
 * Format output as JSON (structured depth→module map).
 * @param {Array} results
 * @returns {object}
 */
function formatJsonOutput(results) {
  results.sort((a, b) => b.depth - a.depth);

  const maxDepth = results.length > 0 ? Math.max(...results.map(r => r.depth)) : 0;
  const modules = {};

  for (let d = maxDepth; d >= 0; d--) {
    const atDepth = results.filter(r => r.depth === d);
    if (atDepth.length > 0) {
      modules[d] = atDepth.map(r => ({
        path: r.path,
        has_claude: r.has_claude,
      }));
    }
  }

  return { max_depth: maxDepth, modules };
}

/**
 * Scan project structure and organize modules by directory depth.
 *
 * @param {object} params
 * @param {string} [params.format='list'] - Output format: list, grouped, json
 * @param {string} [params.path='.'] - Target directory path
 * @returns {object} Result with format, total_modules, max_depth, output
 */
export function getModulesByDepth(params = {}) {
  const format = params.format || 'list';
  const targetPath = params.path || '.';

  try {
    const basePath = resolve(process.cwd(), targetPath);

    if (!existsSync(basePath)) {
      return { error: `Directory not found: ${basePath}` };
    }

    const stat = statSync(basePath);
    if (!stat.isDirectory()) {
      return { error: `Not a directory: ${basePath}` };
    }

    // Parse gitignore
    const gitignorePatterns = parseGitignore(basePath);

    // Collect results
    const results = [];

    // Check root directory
    const rootFileCount = countFiles(basePath);
    if (rootFileCount > 0) {
      results.push({
        depth: 0,
        path: '.',
        files: rootFileCount,
        types: getFileTypes(basePath),
        has_claude: existsSync(join(basePath, 'CLAUDE.md')),
      });
    }

    // Scan subdirectories
    scanDirectories(basePath, basePath, 0, gitignorePatterns, results);

    // Format output
    let output;
    switch (format) {
      case 'grouped':
        output = formatGrouped(results);
        break;
      case 'json':
        output = formatJsonOutput(results);
        break;
      case 'list':
      default:
        output = formatList(results);
        break;
    }

    return {
      format,
      total_modules: results.length,
      max_depth: results.length > 0 ? Math.max(...results.map(r => r.depth)) : 0,
      output,
    };
  } catch (err) {
    return { error: `Failed to scan modules: ${err.message}` };
  }
}
