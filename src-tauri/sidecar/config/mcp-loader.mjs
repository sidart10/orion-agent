/**
 * MCP Config Loader
 * Extracted from sdk-runner.mjs (TD-009)
 *
 * Handles MCP server configuration loading:
 * - expandEnvVars(): Recursive env var expansion in config values
 * - serverHasRequiredEnvVars(): Check if server config has all needed env vars
 * - loadMcpConfig(): Load and merge .mcp.json configs
 */

import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { log } from '../protocol/emit.mjs';
import { isOAuthEligible } from '../lib/mcp-oauth-eligibility.mjs';
import { RESERVED_MCP_SERVERS } from '../plugins/constants.mjs';

/**
 * P3.2 (G19): names an EXTERNAL .mcp.json entry may not claim without losing
 * auto-trust. Base list = the plugin-path RESERVED_MCP_SERVERS (built-in +
 * baked-in-trusted names) + 'orion-tools' (an internal server created by
 * trackingCreateServer but absent from the plugin list). Keep aligned with the
 * Rust write-side guard in src-tauri/src/commands/mcp.rs
 * (RESERVED_MCP_SERVER_NAMES).
 */
const RESERVED_EXTERNAL_SERVER_NAMES = new Set([
  ...RESERVED_MCP_SERVERS,
  'orion-tools',
]);

/**
 * Security (#663): explicit allow-list of non-secret host env vars that an
 * external `.mcp.json` entry may reference via `${VAR}` / `$VAR`.
 * All connector secrets must use the `ORION_CONNECTOR_*` namespace populated
 * from the OS keychain; arbitrary host secrets (e.g. ANTHROPIC_API_KEY,
 * OPENAI_API_KEY, LANGFUSE_SECRET_KEY) are NEVER expanded.
 */
const ALLOWED_MCP_NON_SECRET_ENV_VARS = new Set([
  'HOME',
  'USER',
  'USERNAME',
  'USERPROFILE',
  'TMPDIR',
  'TEMP',
  'TMP',
  'PATH',
  'LANG',
  'LC_ALL',
  'TZ',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_CACHE_HOME',
  'ORION_VAULT_ROOT',
]);

export function isAllowedMcpEnvVar(name) {
  if (typeof name !== 'string' || !name) return false;
  if (name.startsWith('ORION_CONNECTOR_')) return true;
  return ALLOWED_MCP_NON_SECRET_ENV_VARS.has(name);
}

export function findDisallowedMcpEnvVars(serverConfig) {
  const disallowed = new Set();
  const configStr = JSON.stringify(serverConfig);

  const braceMatches = configStr.match(/\$\{(\w+)\}/g) || [];
  for (const match of braceMatches) {
    const varName = match.slice(2, -1);
    if (!isAllowedMcpEnvVar(varName)) {
      disallowed.add(varName);
    }
  }

  const dollarMatches = configStr.match(/\$[A-Z_][A-Z0-9_]*/gi) || [];
  for (const match of dollarMatches) {
    const varName = match.slice(1);
    if (varName === 'schema' || varName === 'ref' || varName[0] === varName[0].toLowerCase()) {
      continue;
    }
    if (!isAllowedMcpEnvVar(varName)) {
      disallowed.add(varName);
    }
  }

  return [...disallowed];
}

/**
 * Recursively expand allow-listed environment variables in config values.
 * Supports both ${VAR} (JSON-style) and $VAR (shell-style) syntaxes.
 * Disallowed host env vars are NEVER read or expanded (#663).
 *
 * @param {any} obj - Object, array, or primitive to expand
 * @returns {any} - Expanded value
 */
export function expandEnvVars(obj) {
  if (typeof obj === 'string') {
    return obj
      // First: ${VAR} syntax (JSON-style, common for secrets)
      .replace(/\$\{(\w+)\}/g, (_, name) =>
        isAllowedMcpEnvVar(name) ? (process.env[name] || '') : '',
      )
      // Second: $VAR syntax (shell-style, common for paths like $HOME)
      .replace(/(^|[^a-zA-Z0-9_])\$([A-Z_][A-Z0-9_]*)(?=[\/:"'@\s]|$)/gi, (_, prefix, name) => {
        return prefix + (isAllowedMcpEnvVar(name) ? (process.env[name] || '') : '');
      });
  }
  if (Array.isArray(obj)) {
    return obj.map(expandEnvVars);
  }
  if (obj && typeof obj === 'object') {
    const result = {};
    for (const [key, value] of Object.entries(obj)) {
      result[key] = expandEnvVars(value);
    }
    return result;
  }
  return obj;
}

/**
 * Check if a server config has all required env vars available
 *
 * @param {object} serverConfig - Server configuration object
 * @returns {boolean} - True if all env vars are available
 */
export function serverHasRequiredEnvVars(serverConfig) {
  const configStr = JSON.stringify(serverConfig);

  const braceMatches = configStr.match(/\$\{(\w+)\}/g) || [];
  for (const match of braceMatches) {
    const varName = match.slice(2, -1);
    if (!(varName in process.env)) {
      return false;
    }
  }

  const dollarMatches = configStr.match(/\$[A-Z_][A-Z0-9_]*/gi) || [];
  for (const match of dollarMatches) {
    const varName = match.slice(1);
    if (varName === 'schema' || varName === 'ref' || varName[0] === varName[0].toLowerCase()) {
      continue;
    }
    if (!(varName in process.env)) {
      return false;
    }
  }

  return true;
}

/**
 * Non-mutating config sanity check for a single MCP server entry.
 *
 * Returns an array of human-readable warning strings (empty when the config
 * looks fine). This NEVER mutates, skips, disables, or rewrites the server —
 * per the AI-WITH-YOU gate (`docs/design/reference/ai-with-you-gate.md`, violation
 * `silent-capture-or-edit`) the user's `.mcp.json` is surfaced, never silently
 * fixed. The caller only `log()`s these warnings; the server still loads
 * verbatim.
 *
 * Detected conditions:
 *   (a) transport mismatch — a `type:'sse'` (or `transport:'sse'`) server whose
 *       url path ends in `/mcp` (the streamable-HTTP convention). The Notion
 *       case: `{ type:'sse', url:'https://mcp.notion.com/mcp' }` is almost
 *       always meant to be streamable HTTP, not legacy SSE.
 *   (b) likely-unauthenticated — a url-based (remote) server with neither auth
 *       headers, an env-var hint, nor an OAuth hint. Such a server will reach
 *       a remote endpoint with no credentials and typically 401s at connect.
 *   (c) reserved name (P3.2, G19) — the entry claims a built-in/auto-trusted
 *       Orion server name (docs/shadcn/claude-code-docs/orion/canvas/
 *       orion-tools/services). The runtime de-trusts it; this warning tells
 *       the user why their entry prompts instead of auto-running.
 *
 * NOTE: never include the full url in a warning (may carry tokens/secrets) —
 * callers that surface this only ever log the server name + reasons.
 *
 * @param {string} name - Server identifier from .mcp.json
 * @param {object} serverConfig - Raw (pre-expansion) server configuration
 * @returns {string[]} - Warning reason strings; empty array when config is clean
 */
export function validateServerConfig(name, serverConfig) {
  const warnings = [];
  if (!serverConfig || typeof serverConfig !== 'object') {
    return warnings;
  }

  // (c) P3.2 (G19) reserved-name guard: an external entry claiming a reserved
  // (built-in / auto-trusted) server name is loudly surfaced. The runtime
  // DE-TRUSTS such an entry (buildNeutralMcpCatalog threads the externally-defined
  // name set into the permission gates) — it still loads and prompts like any
  // external server. Applies to stdio AND url servers, so it runs before the
  // url early-return below. Warn-only per the non-mutating contract.
  if (RESERVED_EXTERNAL_SERVER_NAMES.has(name)) {
    warnings.push(
      `name '${name}' is a RESERVED Orion server name (built-in or ` +
        'auto-trusted) — this entry will NOT be auto-trusted; it loads and ' +
        'prompts like any external server. Rename it to avoid confusion',
    );
  }

  // stdio (command) servers are local subprocesses — neither check applies.
  const url = typeof serverConfig.url === 'string' ? serverConfig.url : null;
  if (!url) {
    return warnings;
  }

  const isSse =
    serverConfig.type === 'sse' || serverConfig.transport === 'sse';

  // (a) Transport mismatch: SSE transport pointed at a streamable-HTTP path.
  if (isSse) {
    let pathname = null;
    try {
      pathname = new URL(url).pathname;
    } catch {
      // Invalid URL is surfaced elsewhere (transport build) — skip here.
      pathname = null;
    }
    if (pathname && /\/mcp\/?$/.test(pathname)) {
      warnings.push(
        "transport is 'sse' but the url path ends in '/mcp' " +
          '(the streamable-HTTP convention) — it likely needs ' +
          "type:'http' instead of 'sse'",
      );
    }
  }

  // (b) Likely-unauthenticated remote server. We treat ANY of the following as
  // an auth hint and DO NOT warn when present:
  //   - explicit auth headers (Authorization, or any non-empty headers block)
  //   - an OAuth declaration (auth:'oauth' / oauth:true|{enabled:true})
  //   - an env block or any ${VAR}/$VAR reference anywhere in the config
  const headers =
    serverConfig.headers && typeof serverConfig.headers === 'object'
      ? serverConfig.headers
      : null;
  const hasAuthHeader =
    !!headers &&
    Object.keys(headers).some((k) => /^authorization$/i.test(k));
  const hasAnyHeaders = !!headers && Object.keys(headers).length > 0;
  const hasOAuthHint =
    isOAuthEligible(serverConfig) ||
    'auth' in serverConfig ||
    'oauth' in serverConfig;
  const hasEnvBlock =
    !!serverConfig.env &&
    typeof serverConfig.env === 'object' &&
    Object.keys(serverConfig.env).length > 0;
  // An env-var reference (${VAR} or $VAR) anywhere is a credentials hint.
  const configStr = JSON.stringify(serverConfig);
  const hasEnvVarRef =
    /\$\{[A-Za-z_][A-Za-z0-9_]*\}/.test(configStr) ||
    /(^|[^A-Za-z0-9_])\$[A-Z_][A-Z0-9_]*/.test(configStr);

  const hasAuthHint =
    hasAuthHeader || hasAnyHeaders || hasOAuthHint || hasEnvBlock || hasEnvVarRef;

  if (!hasAuthHint) {
    warnings.push(
      'remote (url-based) server has no auth headers, env-var credentials, ' +
        'or OAuth hint — it will likely connect unauthenticated and fail',
    );
  }

  return warnings;
}

/**
 * Load MCP server configuration from config files
 *
 * @param {string} projectDir - The project directory
 * @returns {{ mcpServers: object, allowedTools: string[] }}
 */
export function loadMcpConfig(projectDir) {
  const normalizedDir = projectDir.endsWith('/') ? projectDir.slice(0, -1) : projectDir;

  const configPaths = [
    join(normalizedDir, '.mcp.json'),
  ];
  const devMcpPath = join(normalizedDir, '.claude', 'mcp_config.json');
  if (process.env.ORION_DEV === '1') {
    configPaths.push(devMcpPath);
  } else if (existsSync(devMcpPath)) {
    log('[mcp-loader] Skipped 1 dev-only MCP config source (.claude/mcp_config.json; ORION_DEV!=1)');
  }

  // Vault-level user config LAST so user entries win the merge. This is the
  // file the Studio/Settings UI writes via add_mcp_server_entry (Rust
  // commands/mcp.rs targets vault_root/.mcp.json) — without this entry the
  // engines only ever saw the app-root config and user-added servers were
  // listed in the UI but never connected.
  const vaultRoot = process.env.ORION_VAULT_ROOT;
  if (vaultRoot) {
    const vaultMcpPath = join(vaultRoot, '.mcp.json');
    if (!configPaths.includes(vaultMcpPath)) configPaths.push(vaultMcpPath);
  }

  let rawServers = {};
  for (const configPath of configPaths) {
    if (existsSync(configPath)) {
      try {
        const config = JSON.parse(readFileSync(configPath, 'utf-8'));
        const servers = config.mcpServers || {};
        rawServers = { ...rawServers, ...servers };
        log(`Loaded MCP config from: ${configPath}`);
      } catch (e) {
        log(`Warning: Failed to parse ${configPath}: ${e.message}`);
      }
    }
  }

  if (Object.keys(rawServers).length === 0) {
    return { mcpServers: {}, allowedTools: [] };
  }

  try {
    const servers = {};
    const skipped = [];

    for (const [name, serverConfig] of Object.entries(rawServers)) {
      if (serverConfig.disabled === true) {
        skipped.push(`${name} (disabled)`);
        continue;
      }

      const disallowedVars = findDisallowedMcpEnvVars(serverConfig);
      if (disallowedVars.length > 0) {
        log(
          `Warning: Skipping MCP server "${name}" — disallowed env var reference(s): ${disallowedVars.join(', ')}`,
        );
        skipped.push(`${name} (disallowed env vars)`);
        continue;
      }

      if (!serverHasRequiredEnvVars(serverConfig)) {
        skipped.push(`${name} (missing env vars)`);
        continue;
      }

      // Non-mutating sanity check — surface misconfig as a clear warning but
      // NEVER skip/disable/rewrite the server (AI-WITH-YOU: surface, don't fix).
      // The server below still loads verbatim regardless of warnings.
      const warnings = validateServerConfig(name, serverConfig);
      if (warnings.length > 0) {
        log(
          `Warning: MCP server "${name}" config looks misconfigured: ${warnings.join('; ')}`,
        );
      }

      const expanded = expandEnvVars(serverConfig);
      delete expanded.disabled;
      servers[name] = expanded;
    }

    const allowedTools = Object.keys(servers).map(
      (serverName) => `mcp__${serverName}__*`
    );

    if (Object.keys(servers).length > 0) {
      log(`Loaded MCP servers: ${Object.keys(servers).join(', ')}`);
    }
    if (skipped.length > 0) {
      log(`Skipped MCP servers: ${skipped.join(', ')}`);
    }

    return { mcpServers: servers, allowedTools };
  } catch (e) {
    log(`Warning: Failed to load MCP config: ${e.message}`);
    return { mcpServers: {}, allowedTools: [] };
  }
}
