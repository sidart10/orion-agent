/**
 * Folder Permission Option
 * Smart Permission System - Phase 2
 *
 * Shows "Allow access to this folder" option when the permission
 * request is for a file-based tool (Read, Write, Edit, Grep, Glob).
 *
 * Features:
 * - Shows folder path extracted from file path
 * - Warning for broad paths (shallow depth)
 * - Option to allow for session or permanently
 */

'use client';

import { useState, useCallback, useMemo, useEffect } from 'react';
import { AlertTriangle } from 'lucide-react';
import {
  isBroadFolderPath,
  getParentFolder,
  isFileTool,
} from '@/lib/ipc/folderPermission';

export interface FolderPermissionOptionProps {
  /** The tool name from the permission request */
  toolName: string;
  /** The tool input containing the file path */
  input: Record<string, unknown>;
  /** Callback when folder permission option changes */
  onFolderPermissionChange?: (enabled: boolean, folderPath: string) => void;
}

/**
 * Result of file path extraction
 */
interface ExtractedPath {
  path: string;
  /** If true, the path is already a folder (don't apply getParentFolder) */
  isFolder: boolean;
}

/**
 * Extract file path from tool input based on tool type
 */
function extractFilePath(
  toolName: string,
  input: Record<string, unknown>
): ExtractedPath | null {
  if (!input) return null;

  // Direct file_path property (Read, Write, Edit)
  if (typeof input.file_path === 'string') {
    return { path: input.file_path, isFolder: false };
  }

  // Path property (Grep) - this is already a folder/directory
  if (typeof input.path === 'string') {
    return { path: input.path, isFolder: false };
  }

  // Glob uses pattern - extract base path before wildcard
  if (toolName === 'Glob' && typeof input.pattern === 'string') {
    const pattern = input.pattern;
    const firstWildcard = Math.min(
      pattern.includes('*') ? pattern.indexOf('*') : Infinity,
      pattern.includes('?') ? pattern.indexOf('?') : Infinity
    );
    if (firstWildcard !== Infinity && firstWildcard > 0) {
      // Find the last slash before the wildcard - this IS the folder
      const basePath = pattern.substring(
        0,
        pattern.lastIndexOf('/', firstWildcard)
      );
      return basePath ? { path: basePath, isFolder: true } : null;
    }
    // No wildcard, use pattern as-is (treat as file)
    if (firstWildcard === Infinity) {
      return { path: pattern, isFolder: false };
    }
  }

  return null;
}

export function FolderPermissionOption({
  toolName,
  input,
  onFolderPermissionChange,
}: FolderPermissionOptionProps) {
  const [allowFolder, setAllowFolder] = useState(false);
  const [isBroad, setIsBroad] = useState(false);

  // Check if this is a file tool
  const isFileToolType = isFileTool(toolName);

  // Extract folder path from input
  const folderPath = useMemo(() => {
    if (!isFileToolType) return null;
    const extracted = extractFilePath(toolName, input);
    if (!extracted) return null;
    // If the extracted path is already a folder, use it directly
    // Otherwise, get the parent folder of the file
    return extracted.isFolder ? extracted.path : getParentFolder(extracted.path);
  }, [toolName, input, isFileToolType]);

  // Check if folder is broad (async)
  useEffect(() => {
    if (!folderPath) return;

    isBroadFolderPath(folderPath)
      .then(setIsBroad)
      .catch(() => setIsBroad(false));
  }, [folderPath]);

  // Handle checkbox change
  const handleChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const checked = e.target.checked;
      setAllowFolder(checked);
      if (folderPath) {
        onFolderPermissionChange?.(checked, folderPath);
      }
    },
    [folderPath, onFolderPermissionChange]
  );

  // Don't render if not a file tool or no folder path
  if (!isFileToolType || !folderPath) {
    return null;
  }

  return (
    <div className="border-t border-orion-border pt-3 mt-3">
      <label className="flex items-start gap-2 text-sm cursor-pointer">
        <input
          type="checkbox"
          checked={allowFolder}
          onChange={handleChange}
          className="w-4 h-4 mt-0.5 border-orion-border text-orion-gold focus:ring-orion-gold"
        />
        <span className="text-orion-fg-muted">
          Allow all access to{' '}
          <code className="text-xs bg-orion-bg-tertiary px-1 py-0.5 font-mono">
            {folderPath}
          </code>
        </span>
      </label>

      {isBroad && allowFolder && (
        <div className="flex items-center gap-2 mt-2 text-orion-warning text-xs">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>
            This grants access to a broad folder. Consider allowing a more
            specific path.
          </span>
        </div>
      )}
    </div>
  );
}
