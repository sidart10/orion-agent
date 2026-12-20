/**
 * MCP Config Snapshot (P4.2, G16)
 *
 * Process-scoped snapshot of the merged MCP server config, extracted from
 * sdk-runner.mjs so the refresh behavior is unit-testable WITHOUT loading
 * sdk-runner.mjs's full transitive import chain (handler.mjs →
 * build-query-context.mjs eventually pull in `node:sqlite` consumers that
 * Vitest cannot bundle — same precedent as cleanup-conversation.mjs).
 * sdk-runner.mjs re-exports `refreshMcpConfigSnapshot`, so production
 * behaviour is identical.
 *
 * The startup snapshot goes stale the moment the user adds/edits a server in
 * Studio/Settings (the UI writes the vault `.mcp.json` via Rust). The OAuth
 * command handlers (`mcp_oauth_*`) are user-triggered and cheap, so they
 * refresh the snapshot on every call — otherwise a freshly added server can't
 * sign in until sidecar restart ("Unknown MCP server").
 */

import { loadMcpConfig } from "./mcp-loader.mjs";

let snapshot = { mcpServers: {}, allowedTools: [] };

/**
 * Re-read MCP config from disk (app-root `.mcp.json` + `.claude/mcp_config.json`
 * + vault `.mcp.json` merge-last) and refresh the process-scoped snapshot.
 *
 * @returns {{ mcpServers: object, allowedTools: string[] }}
 */
export function refreshMcpConfigSnapshot() {
  snapshot = loadMcpConfig(process.env.CLAUDE_PROJECT_DIR || process.cwd());
  return snapshot;
}

/**
 * Current snapshot WITHOUT re-reading disk (boot value until first refresh).
 *
 * @returns {{ mcpServers: object, allowedTools: string[] }}
 */
export function getMcpConfigSnapshot() {
  return snapshot;
}
