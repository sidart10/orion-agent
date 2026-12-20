/**
 * Folder Permission IPC
 *
 * Frontend wrappers for folder permission Tauri commands.
 * Smart Permission System - Phase 2: Folder-Level Permissions
 */

import { invoke } from '@tauri-apps/api/core';

// =============================================================================
// Types
// =============================================================================

export interface FolderPermissionRule {
  id: number;
  folderPath: string;
  permission: 'allow' | 'deny';
  scope: 'session' | 'permanent';
  sessionId: string | null;
  tools: string | null; // JSON array string
  createdAt: string;
  updatedAt: string;
}

export interface SaveFolderPermissionInput {
  folderPath: string;
  permission: 'allow' | 'deny';
  scope: 'session' | 'permanent';
  sessionId?: string;
  tools?: string[]; // e.g., ['Read', 'Write', 'Edit'] or null for all
}

// File tools that can have folder permissions
export const FILE_TOOLS = ['Read', 'Write', 'Edit', 'Grep', 'Glob'] as const;
export type FileTool = (typeof FILE_TOOLS)[number];

// =============================================================================
// IPC Functions
// =============================================================================

/**
 * Check if a file path is covered by a folder permission
 *
 * Returns the most specific (deepest) matching permission decision.
 *
 * @param filePath - The file path to check
 * @param toolName - The tool being used (e.g., 'Read', 'Write')
 * @param sessionId - Optional session ID for session-scoped rules
 * @returns 'allow' | 'deny' | null (null = no matching rule)
 */
export async function checkFolderPermission(
  filePath: string,
  toolName: string,
  sessionId?: string
): Promise<'allow' | 'deny' | null> {
  return invoke<'allow' | 'deny' | null>('check_folder_permission', {
    filePath,
    toolName,
    sessionId,
  });
}

/**
 * Save a folder permission rule (creates or updates)
 *
 * @param input - Folder permission parameters
 * @returns The ID of the saved rule
 */
export async function saveFolderPermission(
  input: SaveFolderPermissionInput
): Promise<number> {
  return invoke<number>('save_folder_permission', {
    folderPath: input.folderPath,
    permission: input.permission,
    scope: input.scope,
    sessionId: input.sessionId,
    tools: input.tools,
  });
}

/**
 * Get all folder permission rules
 *
 * @returns Array of all folder permission rules
 */
export async function getFolderPermissions(): Promise<FolderPermissionRule[]> {
  return invoke<FolderPermissionRule[]>('get_folder_permissions');
}

/**
 * Delete a folder permission rule by ID
 *
 * @param id - The rule ID to delete
 * @returns true if deleted, false if not found
 */
export async function deleteFolderPermission(id: number): Promise<boolean> {
  return invoke<boolean>('delete_folder_permission', { id });
}

/**
 * Check if a folder path is "broad" and should show a warning
 *
 * Returns true for shallow paths like /Users or paths with <= 3 components.
 *
 * @param folderPath - The folder path to check
 * @returns true if the path is broad and should show a warning
 */
export async function isBroadFolderPath(folderPath: string): Promise<boolean> {
  return invoke<boolean>('is_broad_folder_path', { folderPath });
}

/**
 * Send folder permission response to SDK runner
 *
 * Called by frontend when it receives a folderPermissionQuery event
 * (for hierarchical permission checks during canUseTool).
 *
 * @param conversationId - The conversation ID for routing
 * @param queryId - The query ID from the event
 * @param decision - The permission decision or null if not found
 */
export async function sendFolderPermissionResponse(
  conversationId: string,
  queryId: string,
  decision: 'allow' | 'deny' | null
): Promise<void> {
  return invoke('send_folder_permission_response', {
    conversationId,
    queryId,
    decision,
  });
}

// =============================================================================
// Helper Functions
// =============================================================================

/**
 * Extract the parent folder from a file path
 *
 * @param filePath - The full file path
 * @returns The parent directory path
 */
export function getParentFolder(filePath: string): string {
  // Handle both forward and back slashes
  const lastSlash = Math.max(
    filePath.lastIndexOf('/'),
    filePath.lastIndexOf('\\')
  );
  if (lastSlash <= 0) {
    return '/';
  }
  return filePath.substring(0, lastSlash);
}

/**
 * Check if a tool is a file tool that supports folder permissions
 *
 * @param toolName - The tool name to check
 * @returns true if the tool is a file tool
 */
export function isFileTool(toolName: string): boolean {
  return (FILE_TOOLS as readonly string[]).includes(toolName);
}
