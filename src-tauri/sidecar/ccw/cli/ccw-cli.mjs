/**
 * CCW CLI Entry Point
 *
 * Node.js CLI script mirroring original CCW's `ccw` binary interface.
 * All output is JSON to stdout, errors to stderr with exit code 1.
 *
 * Subcommands:
 *   ccw cli -p <prompt> --tool <name> [--mode analysis|write|auto] [--model <m>] [--dir <d>] [--session-id <id>]
 *   ccw status [--json]
 *   ccw executions [--tool <name>] [--status <s>] [--limit <n>]
 *   ccw transcript <execution-id>
 *   ccw session list|get|create|archive [args...]
 *   ccw team log|read|status|broadcast|list|delete|clear|get_state [args...]
 *   ccw stats [--session-id <id>]
 *   ccw modules [--format list|grouped|json] [--path <dir>]
 *   ccw classify [--input <pipe>] [--path <dir>]
 *   ccw changes [--format list|grouped|paths] [--path <dir>]
 *   ccw outline <file-path> [--language <hint>]
 *   ccw context pack|smart|keywords [args...]
 *   ccw index init|sync|search|status|models|download-model|delete-model|rebuild|env [args...]
 *   ccw deepwiki symbols|stale [args...]
 *   ccw graph nodes|edges|files|impact [args...]
 *
 * Runtime config: Reads ORION_CLI_CONFIG (JSON file written by handler.mjs)
 * to get vaultRoot, dbPath, etc. This survives the env isolation hook which
 * strips ORION_VAULT_ROOT from Bash commands.
 */

import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { readFileSync } from 'fs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// ── Bootstrap vault root from CLI config file ────────────────────────
// The env isolation hook strips ORION_VAULT_ROOT from Bash commands.
// The orion CLI uses ORION_CLI_CONFIG (a temp JSON file) to pass runtime
// config through the isolation boundary. We do the same.
function loadCliConfig() {
  const configPath = process.env.ORION_CLI_CONFIG;
  if (!configPath) return {};
  try {
    return JSON.parse(readFileSync(configPath, 'utf-8'));
  } catch { return {}; }
}

const cliConfig = loadCliConfig();
// Restore vault root into process.env so lib/paths.mjs getOrionHome() works
if (cliConfig.vaultRoot && !process.env.ORION_VAULT_ROOT) {
  process.env.ORION_VAULT_ROOT = cliConfig.vaultRoot;
}

// ── Output helpers ────────────────────────────────────────────────────

function jsonOut(data) {
  process.stdout.write(JSON.stringify(data, null, 2) + '\n');
}

function jsonErr(message, details) {
  const err = { error: message };
  if (details) err.details = details;
  process.stderr.write(JSON.stringify(err) + '\n');
  process.exitCode = 1;
}

function parseJsonArg(name, value) {
  if (!value) return undefined;
  try { return JSON.parse(value); }
  catch { jsonErr(`Invalid JSON for --${name}: ${value.slice(0, 80)}`); return undefined; }
}

// ── Arg parsing (zero deps) ──────────────────────────────────────────

function parseArgs(argv) {
  const args = {};
  const positional = [];
  let i = 0;

  while (i < argv.length) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        args[key] = next;
        i += 2;
      } else {
        args[key] = true;
        i++;
      }
    } else if (arg.startsWith('-') && arg.length === 2) {
      // Short flags: -p <value>, -t <value>
      const key = arg.slice(1);
      const next = argv[i + 1];
      if (next && !next.startsWith('-')) {
        args[key] = next;
        i += 2;
      } else {
        args[key] = true;
        i++;
      }
    } else {
      positional.push(arg);
      i++;
    }
  }

  return { args, positional };
}

// ── Subcommand: cli ──────────────────────────────────────────────────

async function cmdCli(argv) {
  const { args } = parseArgs(argv);
  const prompt = args.p || args.prompt;
  const tool = args.tool || args.t;

  if (!prompt) {
    jsonErr('Missing required: -p <prompt>');
    return;
  }
  if (!tool) {
    jsonErr('Missing required: --tool <name>');
    return;
  }

  const { execute } = await import('./executor.mjs');

  const requestId = `ccw-cli-${Date.now()}`;
  const noopEmit = () => {};
  const log = (msg) => process.stderr.write(`[ccw] ${msg}\n`);

  const result = await execute(
    {
      tool,
      prompt,
      mode: args.mode || 'analysis',
      model: args.model,
      dir: args.dir || process.cwd(),
      include: args.include,
      sessionId: args['session-id'] || args.sessionId,
    },
    { requestId, emit: noopEmit, log }
  );

  jsonOut(result);
}

// ── Subcommand: status ───────────────────────────────────────────────

async function cmdStatus() {
  const { getCliStatus } = await import('./executor.mjs');
  const status = await getCliStatus();
  jsonOut(status);
}

// ── Subcommand: executions ───────────────────────────────────────────

async function cmdExecutions(argv) {
  const { args } = parseArgs(argv);
  const { listExecutions } = await import('./state.mjs');

  const executions = listExecutions({
    tool: args.tool,
    status: args.status,
    limit: args.limit ? parseInt(args.limit, 10) : 20,
  });

  jsonOut({ executions, count: executions.length });
}

// ── Subcommand: transcript ───────────────────────────────────────────

async function cmdTranscript(argv) {
  const { positional } = parseArgs(argv);
  const executionId = positional[0];

  if (!executionId) {
    jsonErr('Missing required: <execution-id>');
    return;
  }

  const { getExecution } = await import('./state.mjs');
  const { discoverSession } = await import('./session-discovery.mjs');
  const { parseSession } = await import('./session-parsers.mjs');
  const { selectResumeStrategy } = await import('./resume-strategy.mjs');

  const execution = getExecution(executionId);
  if (!execution) {
    jsonErr(`Execution not found: ${executionId}`);
    return;
  }

  const discovered = discoverSession(execution);
  let messages = null;
  if (discovered) {
    try {
      messages = parseSession(discovered.filePath, execution.tool);
    } catch { /* fallback to execution record */ }
  }

  let resumeInfo = null;
  try {
    resumeInfo = selectResumeStrategy(execution, { preDiscovered: discovered });
  } catch { /* ignore */ }

  const result = {
    executionId: execution.id,
    tool: execution.tool,
    timestamp: execution.timestamp,
    status: execution.status,
    prompt: execution.prompt,
  };

  if (messages && messages.length > 0) {
    result.transcript = messages;
    result.messageCount = messages.length;
    result.source = 'native_session';
  } else {
    result.transcript = null;
    result.source = 'execution_record';
    result.fallbackOutput = execution.output?.stdout || '';
  }

  if (resumeInfo) {
    result.resume = {
      strategy: resumeInfo.strategy,
      sessionId: resumeInfo.sessionId,
      flag: resumeInfo.resumeFlag?.flag,
    };
  }

  jsonOut(result);
}

// ── Subcommand: session ──────────────────────────────────────────────

async function cmdSession(argv) {
  const { positional, args } = parseArgs(argv);
  const operation = positional[0];

  if (!operation) {
    jsonErr('Missing subcommand: list|get|create|archive');
    return;
  }

  const { sessionManager } = await import('../services/session-manager.mjs');
  const projectPath = args.dir || process.env.ORION_VAULT_ROOT || process.cwd();

  const result = await sessionManager({
    operation,
    session_id: args['session-id'] || args.sessionId || positional[1],
    content_type: args['content-type'] || args.contentType,
    content: parseJsonArg('content', args.content),
    path_params: parseJsonArg('path-params', args['path-params']),
    metadata: parseJsonArg('metadata', args.metadata),
    location: args.location,
    include_metadata: args['include-metadata'] === 'true' || args['include-metadata'] === true,
  }, { projectPath });

  jsonOut(result);
}

// ── Subcommand: team ─────────────────────────────────────────────────

async function cmdTeam(argv) {
  const { positional, args } = parseArgs(argv);
  const operation = positional[0];

  if (!operation) {
    jsonErr('Missing subcommand: log|read|list|status|delete|clear|broadcast|get_state');
    return;
  }

  const { teamMsg } = await import('../services/team-msg.mjs');
  const projectPath = args.dir || process.env.ORION_VAULT_ROOT || process.cwd();

  const result = await teamMsg({
    operation,
    session_id: args['session-id'] || args.sessionId,
    from: args.from,
    to: args.to,
    type: args.type,
    summary: args.summary,
    data: parseJsonArg('data', args.data),
    id: args.id || positional[1],
    last: args.last ? parseInt(args.last, 10) : undefined,
    role: args.role,
  }, { projectPath });

  jsonOut(result);
}

// ── Subcommand: modules ──────────────────────────────────────────────

async function cmdModules(argv) {
  const { args } = parseArgs(argv);
  const { getModulesByDepth } = await import('../tools/get-modules-by-depth.mjs');

  const result = getModulesByDepth({
    format: args.format || 'list',
    path: args.path || args.dir || '.',
  });

  if (result.error) {
    jsonErr(result.error);
  } else {
    jsonOut(result);
  }
}

// ── Subcommand: classify ─────────────────────────────────────────────

async function cmdClassify(argv) {
  const { args } = parseArgs(argv);
  const { classifyFolders } = await import('../tools/classify-folders.mjs');

  const result = classifyFolders({
    input: args.input,
    path: args.path || args.dir,
  });

  if (result.error) {
    jsonErr(result.error);
  } else {
    jsonOut(result);
  }
}

// ── Subcommand: changes ──────────────────────────────────────────────

async function cmdChanges(argv) {
  const { args } = parseArgs(argv);
  const { detectChangedModules } = await import('../tools/detect-changed-modules.mjs');

  const result = detectChangedModules({
    format: args.format || 'paths',
    path: args.path || args.dir || '.',
  });

  if (result.error) {
    jsonErr(result.error);
  } else {
    jsonOut(result);
  }
}

// ── Subcommand: stats ────────────────────────────────────────────────

async function cmdStats(argv) {
  const { args } = parseArgs(argv);
  const { sessionStats } = await import('../services/session-stats.mjs');
  const projectPath = args.dir || process.env.ORION_VAULT_ROOT || process.cwd();
  const result = await sessionStats({}, { projectPath });
  jsonOut(result);
}

// ── Subcommand: edit ─────────────────────────────────────────────────

async function cmdEdit(argv) {
  const { args } = parseArgs(argv);
  const { editFile } = await import('../tools/edit-file.mjs');

  // Build params from CLI args
  const params = { path: args.path || args.p };
  if (args.mode) params.mode = args.mode;
  if (args.dryRun === true || args['dry-run'] === true) params.dryRun = true;

  // Update mode params
  if (args.oldText || args['old-text']) params.oldText = args.oldText || args['old-text'];
  if (args.newText || args['new-text']) params.newText = args.newText || args['new-text'];
  if (args.edits) params.edits = parseJsonArg('edits', args.edits);
  if (args.replaceAll === true || args['replace-all'] === true) params.replaceAll = true;

  // Line mode params
  if (args.operation) params.operation = args.operation;
  if (args.line) params.line = parseInt(args.line, 10);
  if (args.end_line || args['end-line']) params.end_line = parseInt(args.end_line || args['end-line'], 10);
  if (args.text) params.text = args.text;

  if (!params.path) {
    jsonErr('Missing required: --path <file>');
    return;
  }

  const result = editFile(params);
  if (result.success) {
    jsonOut(result.result);
  } else {
    jsonErr(result.error);
  }
}

// ── Subcommand: write ────────────────────────────────────────────────

async function cmdWrite(argv) {
  const { args } = parseArgs(argv);
  const { writeFile } = await import('../tools/write-file.mjs');

  const params = {
    path: args.path || args.p,
    content: args.content || args.c,
  };
  if (args.backup === true) params.backup = true;
  if (args.encoding) params.encoding = args.encoding;
  if (args.createDirectories === 'false' || args['create-directories'] === 'false') {
    params.createDirectories = false;
  }

  if (!params.path) {
    jsonErr('Missing required: --path <file>');
    return;
  }
  if (params.content === undefined) {
    jsonErr('Missing required: --content <text>');
    return;
  }

  const result = writeFile(params);
  if (result.success) {
    jsonOut(result.result);
  } else {
    jsonErr(result.error);
  }
}

// ── Subcommand: read-many ────────────────────────────────────────────

async function cmdReadMany(argv) {
  const { args, positional } = parseArgs(argv);
  const { readManyFiles } = await import('../tools/read-many-files.mjs');

  // Accept paths as --paths (JSON array) or remaining positional args
  let paths = args.paths;
  if (paths) {
    // Try parsing as JSON array first
    try {
      const parsed = JSON.parse(paths);
      if (Array.isArray(parsed)) paths = parsed;
    } catch {
      // Single path string — fine as-is
    }
  } else if (positional.length > 0) {
    paths = positional;
  }

  if (!paths) {
    jsonErr('Missing required: --paths <path(s)> or positional paths');
    return;
  }

  const params = { paths };
  if (args.pattern) params.pattern = args.pattern;
  if (args.contentPattern || args['content-pattern']) {
    params.contentPattern = args.contentPattern || args['content-pattern'];
  }
  if (args.maxDepth || args['max-depth']) {
    params.maxDepth = parseInt(args.maxDepth || args['max-depth'], 10);
  }
  if (args.maxFiles || args['max-files']) {
    params.maxFiles = parseInt(args.maxFiles || args['max-files'], 10);
  }
  if (args.includeContent === 'false' || args['include-content'] === 'false') {
    params.includeContent = false;
  }

  const result = readManyFiles(params);
  if (result.success) {
    jsonOut(result.result);
  } else {
    jsonErr(result.error);
  }
}

// ── Subcommand: spec ────────────────────────────────────────────────
// Sub-router: load|init|index|keywords

async function cmdSpec(argv) {
  const { positional, args } = parseArgs(argv);
  const operation = positional[0];

  if (!operation) {
    jsonErr('Missing subcommand: load|init|index|keywords', {
      usage: [
        'ccw spec load [query] [--category <cat>] [--dimension <dim>] [--format cli|hook] [--debug]',
        'ccw spec init [--dir <path>]',
        'ccw spec index [--force] [--dir <path>]',
        'ccw spec keywords <text>',
      ],
    });
    return;
  }

  const projectPath = args.dir || process.env.ORION_VAULT_ROOT || process.cwd();

  switch (operation) {
    case 'load': {
      const { loadSpecs } = await import('../tools/spec-loader-tool.mjs');
      const keywords = positional.slice(1);
      const result = await loadSpecs({
        projectPath,
        keywords: keywords.length > 0 ? keywords : undefined,
        category: args.category,
        dimension: args.dimension,
        outputFormat: args.format || 'cli',
        debug: args.debug === true || args.debug === 'true',
        maxLength: args['max-length'] ? parseInt(args['max-length'], 10) : undefined,
      });
      jsonOut(result);
      break;
    }

    case 'init': {
      const { initSpecSystem } = await import('../tools/spec-init.mjs');
      const result = initSpecSystem(projectPath);
      jsonOut(result);
      break;
    }

    case 'index': {
      const { buildAllIndices, buildDimensionIndex } = await import('../tools/spec-index-builder.mjs');
      const dimension = args.dimension;
      if (dimension) {
        const index = await buildDimensionIndex(projectPath, dimension);
        jsonOut(index);
      } else {
        await buildAllIndices(projectPath);
        jsonOut({ success: true, message: 'All indices rebuilt', projectPath });
      }
      break;
    }

    case 'keywords': {
      const text = positional.slice(1).join(' ') || args.text;
      if (!text) {
        jsonErr('Missing text argument. Usage: ccw spec keywords <text>');
        return;
      }
      const { extractKeywords } = await import('../tools/spec-keyword-extractor.mjs');
      const keywords = extractKeywords(text);
      jsonOut({ keywords, count: keywords.length });
      break;
    }

    default:
      jsonErr(`Unknown spec subcommand: ${operation}`, {
        valid: ['load', 'init', 'index', 'keywords'],
      });
  }
}

// ── Subcommand: docs ────────────────────────────────────────────────
// Sub-router: generate|ddd

async function cmdDocs(argv) {
  const { positional, args } = parseArgs(argv);
  const operation = positional[0];

  if (!operation) {
    jsonErr('Missing subcommand: generate|ddd', {
      usage: [
        'ccw docs generate --strategy <s> --source <path> --project <name> [--tool gemini|qwen|codex] [--model <m>]',
        'ccw docs ddd --strategy <s> [--entity <id>] [--doc-index <path>] [--tool gemini|qwen|codex] [--model <m>]',
      ],
    });
    return;
  }

  switch (operation) {
    case 'generate': {
      const { handler } = await import('../tools/generate-module-docs.mjs');
      const result = await handler({
        strategy: args.strategy || positional[1],
        sourcePath: args.source || args.sourcePath || positional[2],
        projectName: args.project || args.projectName || positional[3],
        tool: args.tool || 'gemini',
        model: args.model,
        dir: args.dir || process.cwd(),
      });
      if (result.error) {
        jsonErr(result.error, result);
      } else {
        jsonOut(result);
      }
      break;
    }

    case 'ddd': {
      const { handler } = await import('../tools/generate-ddd-docs.mjs');
      const result = await handler({
        strategy: args.strategy || positional[1],
        entityId: args.entity || args.entityId || positional[2],
        docIndexPath: args['doc-index'] || args.docIndexPath,
        tool: args.tool || 'gemini',
        model: args.model,
        dir: args.dir || process.cwd(),
      });
      if (result.error) {
        jsonErr(result.error, result);
      } else {
        jsonOut(result);
      }
      break;
    }

    default:
      jsonErr(`Unknown docs subcommand: ${operation}`, {
        valid: ['generate', 'ddd'],
      });
  }
}

// ── Subcommand: outline ────────────────────────────────────────────

async function cmdOutline(argv) {
  const { positional, args } = parseArgs(argv);
  const filePath = positional[0] || args.path || args.p;

  if (!filePath) {
    jsonErr('Missing required: <file-path>', {
      usage: 'ccw outline <file-path> [--language <hint>]',
      description: 'Parse code file into structured symbol outline (functions, classes, methods, etc.)',
      supported: 'TypeScript, TSX, JavaScript, Python, Go, Rust, Java, C#, C, C++, Ruby',
    });
    return;
  }

  const { existsSync, statSync, readFileSync } = await import('node:fs');
  const { resolve, relative, extname } = await import('node:path');

  const resolved = resolve(filePath);
  if (!existsSync(resolved)) {
    jsonErr(`File not found: ${filePath}`);
    return;
  }

  const stat = statSync(resolved);
  if (!stat.isFile()) {
    jsonErr(`Not a file: ${filePath}`);
    return;
  }

  // Check for binary files
  const { BINARY_EXTENSIONS } = await import('../tools/file-reader.mjs');
  const ext = extname(resolved).toLowerCase();
  if (BINARY_EXTENSIONS.has(ext)) {
    jsonErr(`Binary file not supported: ${filePath}`);
    return;
  }

  // Detect language
  const { detectLanguage } = await import('../tools/outline-queries.mjs');
  const langHint = args.language || args.lang || args.l;
  const config = detectLanguage(resolved, langHint);
  if (!config) {
    const supported = 'TypeScript, TSX, JavaScript, Python, Go, Rust, Java, C#, C, C++, Ruby';
    jsonErr(`Unsupported language for "${ext}" extension. Supported: ${supported}`);
    return;
  }

  // Read and parse
  const content = readFileSync(resolved, 'utf-8');
  const { parseOutline } = await import('../tools/outline-parser.mjs');

  try {
    const cwd = process.cwd();
    const displayPath = relative(cwd, resolved) || filePath;
    const result = await parseOutline(displayPath, content, config);
    jsonOut(result);
  } catch (err) {
    jsonErr(`Outline parsing failed: ${err.message}`);
  }
}

// ── Subcommand: context ─────────────────────────────────────────────
// Sub-router: pack|smart|keywords

async function cmdContext(argv) {
  const { positional, args } = parseArgs(argv);
  const operation = positional[0];

  if (!operation) {
    jsonErr('Missing subcommand: pack|smart|keywords', {
      usage: [
        'ccw context pack "@src/**/*.ts" "@CLAUDE.md" [--dir <path>] [--no-metadata] [--max-file-size <bytes>]',
        'ccw context smart <entity-path> [--dir <path>] [--max-files <n>]',
        'ccw context keywords <text>',
      ],
    });
    return;
  }

  const projectPath = args.dir || process.env.ORION_VAULT_ROOT || process.cwd();

  switch (operation) {
    case 'pack': {
      const { handlePack } = await import('../tools/context-packer.mjs');
      const patterns = positional.slice(1);
      const result = handlePack(patterns, {
        cwd: projectPath,
        includeDirs: args['include-dirs'] ? args['include-dirs'].split(',') : undefined,
        metadata: args['no-metadata'] !== true && args['no-metadata'] !== 'true',
        maxFileSize: args['max-file-size'] ? parseInt(args['max-file-size'], 10) : undefined,
        maxFiles: args['max-files'] ? parseInt(args['max-files'], 10) : undefined,
      });
      if (result.error) {
        jsonErr(result.error);
      } else {
        jsonOut(result);
      }
      break;
    }

    case 'smart': {
      const { handleSmart } = await import('../tools/context-packer.mjs');
      const entityPath = positional[1] || args.path || args.p;
      if (!entityPath) {
        jsonErr('Missing entity path. Usage: ccw context smart <entity-path>');
        return;
      }
      const result = handleSmart(entityPath, {
        cwd: projectPath,
        maxFiles: args['max-files'] ? parseInt(args['max-files'], 10) : undefined,
      });
      if (result.error) {
        jsonErr(result.error);
      } else {
        jsonOut(result);
      }
      break;
    }

    case 'keywords': {
      const { handleKeywords } = await import('../tools/context-packer.mjs');
      const text = positional.slice(1).join(' ') || args.text;
      if (!text) {
        jsonErr('Missing text argument. Usage: ccw context keywords <text>');
        return;
      }
      const result = handleKeywords(text);
      jsonOut(result);
      break;
    }

    default:
      jsonErr(`Unknown context subcommand: ${operation}`, {
        valid: ['pack', 'smart', 'keywords'],
      });
  }
}

// ── Subcommand: index (CodexLens) ───────────────────────────────────
// Sub-router: init|sync|search|status|models|download-model|delete-model|rebuild|env

async function cmdIndexRouter(argv) {
  const { cmdIndex } = await import('../tools/codexlens-cli.mjs');
  const result = await cmdIndex(argv);

  if (result.error) {
    jsonErr(result.error, result.usage ? { usage: result.usage } : result.valid ? { valid: result.valid } : undefined);
  } else {
    jsonOut(result);
  }
}

// ── Subcommand: deepwiki ────────────────────────────────────────────
// Sub-router: symbols|stale

async function cmdDeepwiki(argv) {
  const { positional, args } = parseArgs(argv);
  const operation = positional[0];

  if (!operation) {
    jsonErr('Missing subcommand: symbols|stale', {
      usage: [
        'ccw deepwiki symbols <paths...> [--dir <project-path>]',
        'ccw deepwiki stale <path> [--dir <project-path>]',
      ],
    });
    return;
  }

  const projectPath = args.dir || process.env.ORION_VAULT_ROOT || process.cwd();

  switch (operation) {
    case 'symbols': {
      const paths = positional.slice(1);
      if (paths.length === 0) {
        jsonErr('Missing required: <paths...>', {
          usage: 'ccw deepwiki symbols <path1> [path2] ... [--dir <project-path>]',
        });
        return;
      }
      const { getSymbolsForPaths } = await import('../tools/deepwiki.mjs');
      const result = getSymbolsForPaths(paths, { projectPath });
      if (result.error) {
        jsonErr(result.error);
      } else {
        jsonOut(result);
      }
      break;
    }

    case 'stale': {
      const targetPath = positional[1] || args.path || args.p;
      if (!targetPath) {
        jsonErr('Missing required: <path>', {
          usage: 'ccw deepwiki stale <path> [--dir <project-path>]',
        });
        return;
      }
      const { findStaleFiles } = await import('../tools/deepwiki.mjs');
      const result = findStaleFiles(targetPath, { projectPath });
      if (result.error) {
        jsonErr(result.error);
      } else {
        jsonOut(result);
      }
      break;
    }

    default:
      jsonErr(`Unknown deepwiki subcommand: ${operation}`, {
        valid: ['symbols', 'stale'],
      });
  }
}

// ── Subcommand: graph ──────────────────────────────────────────────
// Sub-router: nodes|edges|files|impact

async function cmdGraph(argv) {
  const { positional, args } = parseArgs(argv);
  const operation = positional[0];

  if (!operation) {
    jsonErr('Missing subcommand: nodes|edges|files|impact', {
      usage: [
        'ccw graph nodes <path> [--file <filter>] [--module <filter>] [--limit <n>]',
        'ccw graph edges <path> [--file <filter>] [--module <filter>] [--limit <n>]',
        'ccw graph files <path>',
        'ccw graph impact <symbol> [--dir <project-path>]',
      ],
    });
    return;
  }

  switch (operation) {
    case 'nodes': {
      const projectPath = positional[1] || args.path || args.p || args.dir || process.cwd();
      const { getGraphNodes } = await import('../tools/graph.mjs');
      const result = getGraphNodes(projectPath, {
        file: args.file,
        module: args.module,
        limit: args.limit ? parseInt(args.limit, 10) : undefined,
      });
      if (result.error) {
        jsonErr(result.error);
      } else {
        jsonOut(result);
      }
      break;
    }

    case 'edges': {
      const projectPath = positional[1] || args.path || args.p || args.dir || process.cwd();
      const { getGraphEdges } = await import('../tools/graph.mjs');
      const result = getGraphEdges(projectPath, {
        file: args.file,
        module: args.module,
        limit: args.limit ? parseInt(args.limit, 10) : undefined,
      });
      if (result.error) {
        jsonErr(result.error);
      } else {
        jsonOut(result);
      }
      break;
    }

    case 'files': {
      const projectPath = positional[1] || args.path || args.p || args.dir || process.cwd();
      const { getGraphFiles } = await import('../tools/graph.mjs');
      const result = getGraphFiles(projectPath);
      if (result.error) {
        jsonErr(result.error);
      } else {
        jsonOut(result);
      }
      break;
    }

    case 'impact': {
      const symbolId = positional[1] || args.symbol || args.s;
      if (!symbolId) {
        jsonErr('Missing required: <symbol>', {
          usage: 'ccw graph impact <symbol> [--dir <project-path>]',
          description: 'Symbol can be "file:name:line" format or just a name',
        });
        return;
      }
      const projectPath = args.dir || args.path || args.p || process.cwd();
      const { analyzeImpact } = await import('../tools/graph.mjs');
      const result = analyzeImpact(symbolId, { projectPath });
      if (result.error) {
        jsonErr(result.error);
      } else {
        jsonOut(result);
      }
      break;
    }

    default:
      jsonErr(`Unknown graph subcommand: ${operation}`, {
        valid: ['nodes', 'edges', 'files', 'impact'],
      });
  }
}

// ── Main router ──────────────────────────────────────────────────────

async function main() {
  const argv = process.argv.slice(2);
  const command = argv[0];
  const rest = argv.slice(1);

  if (!command) {
    jsonErr('Usage: ccw <command> [args...]', {
      commands: ['cli', 'status', 'executions', 'transcript', 'session', 'team', 'stats', 'modules', 'classify', 'changes', 'edit', 'write', 'read-many', 'spec', 'docs', 'outline', 'context', 'index', 'deepwiki', 'graph'],
    });
    return;
  }

  try {
    switch (command) {
      case 'cli':
        await cmdCli(rest);
        break;
      case 'status':
        await cmdStatus();
        break;
      case 'executions':
        await cmdExecutions(rest);
        break;
      case 'transcript':
        await cmdTranscript(rest);
        break;
      case 'session':
        await cmdSession(rest);
        break;
      case 'team':
        await cmdTeam(rest);
        break;
      case 'stats':
        await cmdStats(rest);
        break;
      case 'modules':
        await cmdModules(rest);
        break;
      case 'classify':
        await cmdClassify(rest);
        break;
      case 'changes':
        await cmdChanges(rest);
        break;
      case 'edit':
        await cmdEdit(rest);
        break;
      case 'write':
        await cmdWrite(rest);
        break;
      case 'read-many':
        await cmdReadMany(rest);
        break;
      case 'spec':
        await cmdSpec(rest);
        break;
      case 'docs':
        await cmdDocs(rest);
        break;
      case 'outline':
        await cmdOutline(rest);
        break;
      case 'context':
        await cmdContext(rest);
        break;
      case 'index':
        await cmdIndexRouter(rest);
        break;
      case 'deepwiki':
        await cmdDeepwiki(rest);
        break;
      case 'graph':
        await cmdGraph(rest);
        break;
      default:
        jsonErr(`Unknown command: ${command}`, {
          commands: ['cli', 'status', 'executions', 'transcript', 'session', 'team', 'stats', 'modules', 'classify', 'changes', 'edit', 'write', 'read-many', 'spec', 'docs', 'outline', 'context', 'index', 'deepwiki', 'graph'],
        });
    }
  } catch (err) {
    jsonErr(err.message, { stack: err.stack?.split('\n').slice(0, 3) });
  }
}

main();
