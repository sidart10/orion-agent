/**
 * Permission IPC Wrappers
 *
 * Frontend functions for permission system IPC calls.
 * Handles bidirectional flow: sidecar -> Rust -> frontend -> Rust -> sidecar
 *
 * Phase 0 Permission Infrastructure
 */

import { invoke } from '@tauri-apps/api/core';

// =============================================================================
// Types
// =============================================================================

export interface PermissionRequest {
  requestId: string;
  toolName: string;
  input: Record<string, unknown>;
  dangerLevel: 'low' | 'medium' | 'high';
  dangerPatterns: string[];
  conversationId: string;
}

/**
 * #587 Phase C2 (D2): for a local-filesystem prompt the durable scope also
 * names the grant TARGET — `file` (the exact resolved path) or `directory`
 * (its parent, recursive). Rust derives the actual path from the pending
 * record; the renderer never supplies one. Omitted for tool-rule prompts.
 */
export type PathGrantTarget = 'file' | 'directory';

export type PermissionScope =
  | { kind: 'project'; projectPath: string; target?: PathGrantTarget }
  | { kind: 'global'; target?: PathGrantTarget };

export type PermissionResponse = {
  conversationId: string;
  requestId: string;
  decision: 'allow' | 'deny';
  persistence: 'once' | 'always';
  scope?: PermissionScope;
  message?: string;
};

/** One durable, operation-bound path grant (Settings → Access rules). */
export interface PathAccessGrant {
  id: number;
  resourcePath: string;
  capability: 'read' | 'write' | 'delete';
  kind: 'file' | 'directory';
  recursive: boolean;
  scopeKind: 'project' | 'global';
  projectPath: string;
  state: 'pending' | 'active' | 'disabled';
  requestId: string | null;
  source: 'prompt' | 'settings';
  createdAt: string;
  updatedAt: string;
}

export interface PathAccessGrantPage {
  items: PathAccessGrant[];
  total: number;
  limit: number;
  offset: number;
}

export async function queryPathGrants(
  query: { filter?: string; limit?: number; offset?: number } = {},
): Promise<PathAccessGrantPage> {
  return invoke<PathAccessGrantPage>('query_path_grants', {
    filter: query.filter,
    limit: query.limit,
    offset: query.offset,
  });
}

export async function revokePathGrant(id: number): Promise<boolean> {
  return invoke<boolean>('revoke_path_grant', { id });
}

export interface ToolAccessRule {
  id: number;
  toolKey: string;
  decision: 'allow' | 'block';
  scopeKind: 'project' | 'global';
  projectPath: string;
  state: 'pending' | 'active' | 'disabled';
  requestId: string | null;
  source?: 'migrated' | 'prompt' | 'settings';
  createdAt: string;
  updatedAt: string;
}

export interface ToolAccessRulePage {
  items: ToolAccessRule[];
  total: number;
  limit: number;
  offset: number;
}

export interface ToolAccessRuleQuery {
  filter?: string;
  decision?: 'allow' | 'block';
  limit?: number;
  offset?: number;
}

export async function getToolAccessRules(): Promise<ToolAccessRule[]> {
  return invoke<ToolAccessRule[]>('get_tool_access_rules');
}

export async function revokeToolAccessRule(id: number): Promise<boolean> {
  return invoke<boolean>('revoke_tool_access_rule', { id });
}

export async function queryToolAccessRules(
  query: ToolAccessRuleQuery = {},
): Promise<ToolAccessRulePage> {
  return invoke<ToolAccessRulePage>('query_tool_access_rules', {
    filter: query.filter,
    decision: query.decision,
    limit: query.limit,
    offset: query.offset,
  });
}

export async function saveToolAccessBlock(input: {
  id?: number;
  toolKey: string;
  scopeKind: 'project' | 'global';
  projectPath?: string;
}): Promise<ToolAccessRule> {
  return invoke<ToolAccessRule>('save_tool_access_block', {
    id: input.id,
    toolKey: input.toolKey,
    scopeKind: input.scopeKind,
    projectPath: input.projectPath,
  });
}

// =============================================================================
// Bidirectional IPC Commands (sidecar responses)
// =============================================================================

/**
 * Send permission response to SDK runner (user clicked Allow/Deny)
 *
 * IMPORTANT: Must include conversationId for multi-session routing
 *
 * @param params - Permission response parameters
 * @throws Error if session not found or IPC fails
 */
export async function respondToPermission(params: PermissionResponse): Promise<void> {
  await invoke('respond_to_permission', {
    conversationId: params.conversationId,
    requestId: params.requestId,
    decision: params.decision,
    persistence: params.persistence,
    scope: params.scope,
    message: params.message,
  });
}

// =============================================================================
// MCP Server Permissions (A4 Phase 4)
// =============================================================================

/**
 * MCP server trust levels
 *
 * - user_connected: Full trust, user added via settings
 * - project_approved: Full trust, from .mcp.json + user approved
 * - denied: Blocked, all tools from this server denied
 */
export type McpServerTrust = 'user_connected' | 'project_approved' | 'denied';

export interface McpServerPermission {
  id: number;
  serverName: string;
  trust: McpServerTrust;
  projectPath: string | null;
  reason: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * Check if an MCP server is trusted
 *
 * Returns trust level if explicitly set, null if unknown
 * Unknown servers will go through per-tool permission flow
 *
 * @param params - Query parameters
 * @returns Trust level or null
 */
export async function checkMcpServerTrust(params: {
  serverName: string;
  projectPath?: string;
}): Promise<McpServerTrust | null> {
  return invoke('check_mcp_server_trust', {
    serverName: params.serverName,
    projectPath: params.projectPath,
  });
}

/**
 * Set trust level for an MCP server
 *
 * Use this when user approves a server for the first time,
 * or when connecting a new server via settings.
 *
 * @param params - Permission parameters
 * @returns The database row ID of the created/updated permission
 */
export async function setMcpServerTrust(params: {
  serverName: string;
  trust: McpServerTrust;
  projectPath?: string;
  reason?: string;
}): Promise<number> {
  return invoke('set_mcp_server_trust', {
    serverName: params.serverName,
    trust: params.trust,
    projectPath: params.projectPath,
    reason: params.reason,
  });
}

/**
 * Get all MCP server permissions (for settings UI)
 *
 * @returns Array of server permissions
 */
export async function getMcpServerPermissions(): Promise<McpServerPermission[]> {
  return invoke('get_mcp_server_permissions');
}

/**
 * Delete an MCP server permission
 *
 * @param id - Permission ID to delete
 * @returns true if a row was deleted, false if ID not found
 */
export async function deleteMcpServerPermission(id: number): Promise<boolean> {
  return invoke('delete_mcp_server_permission', { id });
}

/**
 * Bulk approve MCP servers (for first-time setup)
 *
 * Used when user wants to trust all servers from a project config.
 * Uses atomic transaction - all succeed or none.
 *
 * @param params - Bulk approval parameters
 * @returns Number of servers approved
 */
export async function bulkApproveMcpServers(params: {
  serverNames: string[];
  projectPath: string;
  reason?: string;
}): Promise<number> {
  return invoke('bulk_approve_mcp_servers', {
    serverNames: params.serverNames,
    projectPath: params.projectPath,
    reason: params.reason || 'Bulk approved from project config',
  });
}

/**
 * Send server trust response to SDK runner (after DB lookup)
 *
 * Called by frontend when it receives a serverTrustQuery event
 *
 * @param params - Server trust response parameters
 */
export async function sendServerTrustResponse(params: {
  conversationId: string;
  queryId: string;
  trust: McpServerTrust | null;
}): Promise<void> {
  await invoke('send_server_trust_response', {
    conversationId: params.conversationId,
    queryId: params.queryId,
    trust: params.trust,
  });
}
