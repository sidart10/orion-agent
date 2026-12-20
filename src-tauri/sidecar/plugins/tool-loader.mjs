/**
 * Plugin Tool Loader (Phase 7)
 *
 * Reads `tools/_registry.yaml` from installed plugins and wraps each declared
 * Python script as an MCP tool via the SDK `tool()` factory.
 *
 * Script execution convention:
 * - Scripts receive input as `--json '{"key":"value"}'` CLI arg
 * - Scripts write results to stdout (JSON or plain text)
 * - Scripts must be self-contained (no cross-file imports outside their tools/ dir)
 *
 * Security (v1):
 * - Stripped env: only PATH, HOME, PYTHONPATH, UV_CACHE_DIR, UV_PYTHON_INSTALL_DIR
 * - No API keys, no ANTHROPIC_* env vars leak to scripts
 * - sandbox-exec skipped for v1 (stripped env is sufficient)
 *
 * Uses process.env.ORION_UV_PATH for uv binary (matches code-executor.mjs pattern).
 * UV_CACHE_DIR and UV_PYTHON_INSTALL_DIR forwarded to subprocess to avoid
 * uv redownloading Python on every tool call (~60s delay).
 */

import { existsSync, readFileSync } from 'fs';
import path, { join, resolve } from 'path';
import { homedir } from 'node:os';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

/**
 * Convert a YAML input_schema to a Zod z.object schema.
 *
 * Supports types: string, number, boolean.
 * Supports modifiers: enum (via z.enum), default values, required/optional.
 * Unknown types fall back to z.string().
 *
 * @param {Record<string, { type?: string, description?: string, enum?: string[], default?: any, required?: boolean }>} inputSchema
 * @returns {import('zod').ZodObject<any>}
 */
export function yamlSchemaToZod(inputSchema) {
  const shape = {};
  for (const [key, spec] of Object.entries(inputSchema)) {
    let field;

    // Base type
    switch (spec.type) {
      case 'number':
        field = z.number();
        break;
      case 'boolean':
        field = z.boolean();
        break;
      case 'string':
      default:
        field = z.string();
        break;
    }

    // Enum overrides the base type (always string-based in YAML manifests)
    if (spec.enum && Array.isArray(spec.enum)) {
      field = z.enum(spec.enum);
    }

    // Description (must come before .default/.optional which wrap the type)
    if (spec.description) {
      field = field.describe(spec.description);
    }

    // Default + Optional: a field with .default() is already optional (absent → default value).
    // Calling .default().optional() in Zod v4 wraps in ZodOptional<ZodDefault<T>> which
    // short-circuits before the default runs, returning undefined instead of the default.
    if (spec.default !== undefined) {
      field = field.default(spec.default);
    } else if (!spec.required) {
      field = field.optional();
    }

    shape[key] = field;
  }
  return z.object(shape);
}

/**
 * Path-traversal guard: is `scriptPath` strictly inside `toolsDir`?
 *
 * Uses `relative()` instead of a `startsWith(toolsDir + '/')` prefix test so it
 * works with both path flavours (on Windows `resolve()` returns backslash paths,
 * so a hard-coded `/` never matched and every tool was rejected — issue #678).
 * Rejects the directory itself, anything that climbs out (`..`), and a target
 * on another root/drive (`relative()` returns an absolute path then).
 *
 * @param {string} toolsDir - Resolved absolute tools/ directory
 * @param {string} scriptPath - Resolved absolute script path
 * @param {typeof import('path')} [pathMod=path] - Path module (inject `path.win32` / `path.posix` in tests)
 * @returns {boolean}
 */
export function isScriptInsideToolsDir(toolsDir, scriptPath, pathMod = path) {
  const rel = pathMod.relative(toolsDir, scriptPath);
  if (rel === '' || pathMod.isAbsolute(rel)) return false;
  return rel !== '..' && !rel.startsWith('..' + pathMod.sep);
}

/**
 * Load script-backed tools from all installed plugins that have a `tools/_registry.yaml`.
 *
 * For each plugin, reads the registry YAML, validates script existence, converts
 * the YAML input_schema to a Zod schema, and creates a tool wrapper that executes
 * the script via `uv run`.
 *
 * @param {Array<{ name: string, path: string }>} plugins - Installed plugin entries
 * @param {{ log: Function, tool: Function, cwd: string, orionDir: string }} deps - Injected dependencies
 * @returns {Map<string, Array>} Map of pluginName to SdkMcpToolDefinition[]
 */
export function loadPluginTools(plugins, { log, tool, cwd, orionDir }) {
  const uvBinary = process.env.ORION_UV_PATH || 'uv';
  const pluginToolMap = new Map();

  for (const plugin of plugins) {
    const registryPath = join(plugin.path, 'tools', '_registry.yaml');
    if (!existsSync(registryPath)) continue;

    let registry;
    try {
      registry = parseYaml(readFileSync(registryPath, 'utf-8'));
    } catch (err) {
      log(`[plugin-tools] Failed to parse ${plugin.name}/tools/_registry.yaml: ${err.message}`);
      continue;
    }

    const tools = [];
    const toolsDir = resolve(join(plugin.path, 'tools'));
    for (const [toolName, spec] of Object.entries(registry.tools || {})) {
      // Null guard: YAML entries like `tool_name: ~` parse to null
      if (!spec || typeof spec !== 'object') {
        log(`[plugin-tools] ${plugin.name}: tool "${toolName}" spec is not an object — skipping`);
        continue;
      }

      const scriptPath = resolve(join(plugin.path, 'tools', spec.entry_point));
      // Security: prevent path traversal (e.g., entry_point: "../../../evil.py")
      if (!isScriptInsideToolsDir(toolsDir, scriptPath)) {
        log(`[plugin-tools] ${plugin.name}: entry_point "${spec.entry_point}" escapes tools/ directory — skipping`);
        continue;
      }
      if (!existsSync(scriptPath)) {
        log(`[plugin-tools] ${plugin.name}: script not found: ${spec.entry_point}`);
        continue;
      }

      const zodSchema = yamlSchemaToZod(spec.input_schema || {});
      const timeout = (spec.timeout || 60) * 1000;

      const t = tool(toolName, spec.description || toolName, zodSchema, async (input) => {
        try {
          const { stdout, stderr } = await execFileAsync(
            uvBinary, ['run', scriptPath, '--json', JSON.stringify(input)],
            {
              cwd: join(plugin.path, 'tools'),
              timeout,
              env: {
                PATH: process.env.PATH,
                HOME: process.env.HOME || process.env.USERPROFILE || homedir(),
                PYTHONPATH: join(plugin.path, 'tools'),
                // [PRE-MORTEM v3 FIX] uv needs these to find cached Python + packages
                // Without them, uv redownloads Python on every tool call (~60s delay)
                ...(process.env.UV_CACHE_DIR && { UV_CACHE_DIR: process.env.UV_CACHE_DIR }),
                ...(process.env.UV_PYTHON_INSTALL_DIR && { UV_PYTHON_INSTALL_DIR: process.env.UV_PYTHON_INSTALL_DIR }),
              },
              maxBuffer: 1024 * 1024, // 1MB
            }
          );
          return { content: [{ type: 'text', text: stdout || stderr || '(no output)' }] };
        } catch (err) {
          return {
            content: [{ type: 'text', text: JSON.stringify({ error: err.message }) }],
            isError: true,
          };
        }
      });

      tools.push(t);
    }

    if (tools.length > 0) {
      pluginToolMap.set(plugin.name, tools);
      log(`[plugin-tools] ${plugin.name}: loaded ${tools.length} tools: ${Object.keys(registry.tools).join(', ')}`);
    }
  }

  return pluginToolMap;
}
