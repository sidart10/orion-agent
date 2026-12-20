/**
 * CodexLens CLI Tool
 *
 * Wraps the `codexlens-search` PyPI package (installed via uvx) to provide
 * semantic code indexing and search capabilities through the CCW CLI.
 *
 * Subcommands:
 *   index init <path>              - Initialize code index for a project
 *   index sync <path>              - Sync/rebuild code index
 *   index search <query> [--path]  - Semantic search across indexed code
 *   index status [--path]          - Get index status for a project
 *   index models                   - List available embedding models
 *   index download-model <name>    - Download an embedding model
 *   index delete-model <name>      - Delete an embedding model
 *   index rebuild <path>           - Destroy and rebuild index from scratch
 *
 * Source: Ported from CCW core/routes/codexlens-routes.ts (396 LOC)
 * Strips Express HTTP layer, keeps spawn() logic and argument formatting.
 */

import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { existsSync, readFileSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { validatePath } from '../cli/shell-utils.mjs';

// ── Env config persistence ──────────────────────────────────────────

const CODEXLENS_ENV_DEFAULTS = {
  CODEXLENS_EMBED_API_MODEL: 'text-embedding-3-small',
  CODEXLENS_EMBED_DIM: '1536',
  CODEXLENS_EMBED_BATCH_SIZE: '64',
  CODEXLENS_EMBED_API_CONCURRENCY: '4',
  CODEXLENS_BINARY_TOP_K: '200',
  CODEXLENS_ANN_TOP_K: '50',
  CODEXLENS_FTS_TOP_K: '50',
  CODEXLENS_FUSION_K: '60',
  CODEXLENS_RERANKER_TOP_K: '20',
  CODEXLENS_RERANKER_BATCH_SIZE: '32',
  CODEXLENS_INDEX_WORKERS: '2',
  CODEXLENS_CODE_AWARE_CHUNKING: 'true',
  CODEXLENS_AST_CHUNKING: 'true',
  CODEXLENS_MAX_FILE_SIZE: '1000000',
  CODEXLENS_AUTO_WATCH: 'false',
  CODEXLENS_WATCHER_DEBOUNCE_MS: '1000',
  CODEXLENS_HNSW_EF: '150',
  CODEXLENS_HNSW_M: '32',
};

const CODEXLENS_ENV_DENIED_KEYS = new Set([
  'PATH', 'HOME', 'USER', 'SHELL', 'TERM',
  'LD_PRELOAD', 'LD_LIBRARY_PATH',
  'DYLD_INSERT_LIBRARIES', 'DYLD_LIBRARY_PATH',
  'NODE_OPTIONS', 'NODE_PATH',
  'PYTHONPATH', 'PYTHONSTARTUP',
]);

function getEnvFilePath() {
  return join(homedir(), '.orion', 'codexlens-env.json');
}

function readEnvFile() {
  const filePath = getEnvFilePath();
  if (!existsSync(filePath)) return {};
  try {
    return JSON.parse(readFileSync(filePath, 'utf-8'));
  } catch {
    return {};
  }
}

function writeEnvFile(env) {
  const filePath = getEnvFilePath();
  const dir = join(homedir(), '.orion');
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(filePath, JSON.stringify(env, null, 2), 'utf-8');
}

function filterNonEmptyEnv(env) {
  const filtered = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === 'string' && value.trim() !== '') {
      filtered[key] = value;
    }
  }
  return filtered;
}

// ── CodexLens data dir ──────────────────────────────────────────────

function getCodexLensDataDir() {
  return process.env.CODEXLENS_DATA_DIR || join(homedir(), '.codexlens');
}

function getProjectDbPath(projectPath) {
  return join(projectPath, '.codexlens');
}

// ── Spawn helper ────────────────────────────────────────────────────

/**
 * Run codexlens-search via uvx.
 * Merges saved env config with process.env so that embedding API keys,
 * tuning knobs, etc. are forwarded to the subprocess.
 *
 * @param {string[]} args - Arguments to pass after `codexlens-search`
 * @param {object} [options]
 * @param {string} [options.cwd] - Working directory
 * @param {number} [options.timeout] - Timeout in ms (default 5 min)
 * @returns {Promise<{stdout: string, stderr: string, exitCode: number}>}
 */
function runCodexLens(args, options = {}) {
  return new Promise((resolve, reject) => {
    const savedEnv = readEnvFile();
    const filteredEnv = {};
    for (const [key, value] of Object.entries(savedEnv)) {
      if (!CODEXLENS_ENV_DENIED_KEYS.has(key)) {
        filteredEnv[key] = value;
      }
    }

    const proc = execFile('uvx', [
      '--from', 'codexlens-search[ast,watcher]',
      'codexlens-search',
      ...args,
    ], {
      cwd: options.cwd || process.cwd(),
      timeout: options.timeout || 300_000, // 5 min default
      maxBuffer: 10 * 1024 * 1024, // 10 MB
      env: {
        ...process.env,
        ...filteredEnv,
      },
    }, (error, stdout, stderr) => {
      if (error) {
        // Timeout or signal — still resolve with error info
        resolve({
          stdout: stdout || '',
          stderr: stderr || error.message,
          exitCode: error.code === 'ETIMEDOUT' ? 124 : (error.code || 1),
        });
      } else {
        resolve({
          stdout: stdout || '',
          stderr: stderr || '',
          exitCode: 0,
        });
      }
    });
  });
}

/**
 * Parse stdout as JSON, falling back to raw text wrapper.
 */
function parseOutput(stdout) {
  try {
    return JSON.parse(stdout);
  } catch {
    return { output: stdout.trim() };
  }
}

// ── Normalize index status ──────────────────────────────────────────

function normalizeIndexStatus(status) {
  if (!status || typeof status !== 'object') {
    return {
      status: 'unknown',
      files_tracked: 0,
      total_chunks: 0,
      deleted_chunks: 0,
      raw: status,
    };
  }

  const totalChunks = typeof status.total_chunks === 'number'
    ? status.total_chunks
    : typeof status.total_chunks_approx === 'number'
      ? status.total_chunks_approx
      : 0;

  return {
    ...status,
    files_tracked: typeof status.files_tracked === 'number' ? status.files_tracked : 0,
    total_chunks: totalChunks,
    deleted_chunks: typeof status.deleted_chunks === 'number' ? status.deleted_chunks : 0,
  };
}

// ── MCP config builder (for conditional activation) ─────────────────

// buildCodexLensMcpConfig() REMOVED 2026-05-28 — the agent-facing CodexLens MCP server
// was deleted. The `ccw index` CLI (cmdIndex) below is retained for indexing.

// ── Subcommand handlers ─────────────────────────────────────────────

/**
 * Initialize code index: `ccw index init <path>`
 */
async function handleInit(projectPath) {
  if (!projectPath) {
    return { error: 'Missing required: <path>. Usage: ccw index init <path>' };
  }

  const pathValidation = validatePath(projectPath, { mustExist: true });
  if (!pathValidation.valid) {
    return { error: `Invalid project path: ${pathValidation.error}` };
  }
  const resolvedPath = pathValidation.path;

  const dbPath = getProjectDbPath(resolvedPath);
  const result = await runCodexLens(['--db-path', dbPath, 'init'], { cwd: resolvedPath });

  if (result.exitCode !== 0) {
    return { error: result.stderr || 'Failed to initialize index', exitCode: result.exitCode };
  }

  return { success: true, projectPath: resolvedPath, dbPath, output: parseOutput(result.stdout) };
}

/**
 * Sync/rebuild code index: `ccw index sync <path>`
 */
async function handleSync(projectPath) {
  if (!projectPath) {
    return { error: 'Missing required: <path>. Usage: ccw index sync <path>' };
  }

  const pathValidation = validatePath(projectPath, { mustExist: true });
  if (!pathValidation.valid) {
    return { error: `Invalid project path: ${pathValidation.error}` };
  }
  const resolvedPath = pathValidation.path;

  const dbPath = getProjectDbPath(resolvedPath);
  const result = await runCodexLens(
    ['--db-path', dbPath, 'sync', '--root', resolvedPath],
    { cwd: resolvedPath }
  );

  if (result.exitCode !== 0) {
    return { error: result.stderr || 'Failed to sync index', exitCode: result.exitCode };
  }

  return { success: true, projectPath: resolvedPath, output: parseOutput(result.stdout) };
}

/**
 * Search indexed code: `ccw index search <query> [--path <project>] [--top-k <n>]`
 */
async function handleSearch(query, options = {}) {
  if (!query) {
    return { error: 'Missing required: <query>. Usage: ccw index search <query> [--path <project>]' };
  }

  const rawPath = options.path || process.cwd();
  const pathValidation = validatePath(rawPath, { mustExist: true });
  if (!pathValidation.valid) {
    return { error: `Invalid project path: ${pathValidation.error}` };
  }
  const resolvedPath = pathValidation.path;

  const dbPath = getProjectDbPath(resolvedPath);

  const args = ['--db-path', dbPath, 'search', query];
  if (options.topK) {
    args.push('--top-k', String(options.topK));
  }

  const result = await runCodexLens(args, { cwd: resolvedPath });

  if (result.exitCode !== 0) {
    return { error: result.stderr || 'Search failed', exitCode: result.exitCode };
  }

  return { success: true, query, projectPath: resolvedPath, results: parseOutput(result.stdout) };
}

/**
 * Get index status: `ccw index status [--path <project>]`
 */
async function handleStatus(projectPath) {
  if (!projectPath) {
    return { error: 'Missing required: --path <project>. Usage: ccw index status --path <project>' };
  }

  const pathValidation = validatePath(projectPath, { mustExist: true });
  if (!pathValidation.valid) {
    return { error: `Invalid project path: ${pathValidation.error}` };
  }
  const resolvedPath = pathValidation.path;

  const dbPath = getProjectDbPath(resolvedPath);
  const result = await runCodexLens(['--db-path', dbPath, 'status'], { cwd: resolvedPath });

  if (result.exitCode !== 0) {
    return { error: result.stderr || 'Failed to get index status', exitCode: result.exitCode };
  }

  const status = parseOutput(result.stdout);
  return { success: true, projectPath: resolvedPath, status: normalizeIndexStatus(status) };
}

/**
 * List available models: `ccw index models`
 */
async function handleModels() {
  const result = await runCodexLens(['list-models']);

  if (result.exitCode !== 0) {
    return { error: result.stderr || 'Failed to list models', exitCode: result.exitCode };
  }

  return { success: true, models: parseOutput(result.stdout) };
}

/**
 * Download an embedding model: `ccw index download-model <name>`
 */
async function handleDownloadModel(modelName) {
  if (!modelName) {
    return { error: 'Missing required: <name>. Usage: ccw index download-model <name>' };
  }

  const result = await runCodexLens(['download-model', modelName], { timeout: 600_000 }); // 10 min for downloads

  if (result.exitCode !== 0) {
    return { error: result.stderr || 'Failed to download model', exitCode: result.exitCode };
  }

  return { success: true, model: modelName, output: parseOutput(result.stdout) };
}

/**
 * Delete an embedding model: `ccw index delete-model <name>`
 */
async function handleDeleteModel(modelName) {
  if (!modelName) {
    return { error: 'Missing required: <name>. Usage: ccw index delete-model <name>' };
  }

  const result = await runCodexLens(['delete-model', modelName]);

  if (result.exitCode !== 0) {
    return { error: result.stderr || 'Failed to delete model', exitCode: result.exitCode };
  }

  return { success: true, model: modelName, output: parseOutput(result.stdout) };
}

/**
 * Rebuild index from scratch: `ccw index rebuild <path>`
 * Destroys existing .codexlens dir and re-initializes + syncs.
 */
async function handleRebuild(projectPath) {
  if (!projectPath) {
    return { error: 'Missing required: <path>. Usage: ccw index rebuild <path>' };
  }

  const pathValidation = validatePath(projectPath, { mustExist: true });
  if (!pathValidation.valid) {
    return { error: `Invalid project path: ${pathValidation.error}` };
  }
  const resolvedPath = pathValidation.path;

  const dbPath = getProjectDbPath(resolvedPath);

  // Remove stale index artifacts
  try {
    rmSync(dbPath, { recursive: true, force: true });
  } catch (err) {
    return { error: `Failed to remove old index: ${err.message}` };
  }

  // Re-initialize
  const initResult = await runCodexLens(['--db-path', dbPath, 'init'], { cwd: resolvedPath });
  if (initResult.exitCode !== 0) {
    return { error: initResult.stderr || 'Failed to init index during rebuild', exitCode: initResult.exitCode };
  }

  // Sync
  const syncResult = await runCodexLens(
    ['--db-path', dbPath, 'sync', '--root', resolvedPath],
    { cwd: resolvedPath }
  );
  if (syncResult.exitCode !== 0) {
    return { error: syncResult.stderr || 'Failed to sync after init during rebuild', exitCode: syncResult.exitCode };
  }

  return {
    success: true,
    projectPath: resolvedPath,
    initOutput: parseOutput(initResult.stdout),
    syncOutput: parseOutput(syncResult.stdout),
  };
}

/**
 * Get/save env config: `ccw index env [--save <json>]`
 */
async function handleEnv(options = {}) {
  if (options.save) {
    // Save env config
    let env;
    try {
      env = typeof options.save === 'string' ? JSON.parse(options.save) : options.save;
    } catch {
      return { error: 'Invalid JSON for --save' };
    }

    // Validate: reject denied keys
    for (const key of Object.keys(env)) {
      if (CODEXLENS_ENV_DENIED_KEYS.has(key)) {
        return { error: `Env key "${key}" is not allowed (security restriction)` };
      }
    }

    // Normalize: strip empty values
    const normalized = {};
    for (const [key, value] of Object.entries(env)) {
      if (typeof value === 'string' && value.trim()) {
        normalized[key] = value.trim();
      }
    }

    writeEnvFile(normalized);
    return { success: true, saved: Object.keys(normalized).length };
  }

  // Read env config
  return {
    success: true,
    env: readEnvFile(),
    defaults: { ...CODEXLENS_ENV_DEFAULTS },
  };
}

// ── Main command router ─────────────────────────────────────────────

/**
 * Route `ccw index <subcommand>` to the appropriate handler.
 *
 * @param {string[]} argv - Arguments after `index`
 * @returns {Promise<object>} - Result object for JSON output
 */
export async function cmdIndex(argv) {
  const operation = argv[0];
  const rest = argv.slice(1);

  if (!operation) {
    return {
      error: 'Missing subcommand',
      usage: [
        'ccw index init <path>',
        'ccw index sync <path>',
        'ccw index search <query> [--path <project>] [--top-k <n>]',
        'ccw index status --path <project>',
        'ccw index models',
        'ccw index download-model <name>',
        'ccw index delete-model <name>',
        'ccw index rebuild <path>',
        'ccw index env [--save <json>]',
      ],
    };
  }

  // Simple arg parser for index subcommands
  const positional = [];
  const flags = {};
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = rest[i + 1];
      if (next && !next.startsWith('--')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(arg);
    }
  }

  switch (operation) {
    case 'init':
      return handleInit(positional[0] || flags.path);

    case 'sync':
      return handleSync(positional[0] || flags.path);

    case 'search':
      return handleSearch(positional.join(' ') || flags.query, {
        path: flags.path,
        topK: flags['top-k'],
      });

    case 'status':
      return handleStatus(positional[0] || flags.path);

    case 'models':
      return handleModels();

    case 'download-model':
      return handleDownloadModel(positional[0] || flags.name);

    case 'delete-model':
      return handleDeleteModel(positional[0] || flags.name);

    case 'rebuild':
      return handleRebuild(positional[0] || flags.path);

    case 'env':
      return handleEnv({ save: flags.save });

    default:
      return {
        error: `Unknown index subcommand: ${operation}`,
        valid: ['init', 'sync', 'search', 'status', 'models', 'download-model', 'delete-model', 'rebuild', 'env'],
      };
  }
}

