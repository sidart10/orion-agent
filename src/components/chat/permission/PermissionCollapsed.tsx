/**
 * PermissionCollapsed Component
 *
 * Collapsed view of the permission block (single-line summary).
 * Shows tool name and quick action buttons.
 */

'use client';

import { ChevronDown, AlertTriangle, Shield, Check, X } from 'lucide-react';
import { permissionToolLabel, type PermissionRequest } from './types';

export interface PermissionCollapsedProps {
  request: PermissionRequest;
  onExpand: () => void;
  onAllow: () => void;
  onDeny: () => void;
}

/**
 * Truncate a string with ellipsis if it exceeds maxLength.
 */
function truncate(str: string, maxLength: number): string {
  if (str.length <= maxLength) return str;
  return str.slice(0, maxLength - 3) + '...';
}

/**
 * Extract displayable context from request.input based on tool type.
 * Returns file path for Read/Write/Edit, command for Bash, pattern for Grep, etc.
 */
function getToolContext(toolName: string, input: unknown): string | null {
  if (!input || typeof input !== 'object') return null;
  const obj = input as Record<string, unknown>;

  // #587 Phase C: sandbox path prompts carry the resource as `filePath`.
  if (toolName.startsWith('pi-sandbox-') && typeof obj.filePath === 'string') {
    return obj.filePath;
  }

  // Edit tool: show file path with diff summary
  if (toolName === 'Edit' && obj.file_path && typeof obj.file_path === 'string') {
    const filePath = obj.file_path;
    const oldStr = obj.old_string;
    const newStr = obj.new_string;

    // If we have diff info, show a compact summary
    if (typeof oldStr === 'string' && typeof newStr === 'string') {
      const oldPreview = truncate(oldStr.split('\n')[0], 20);
      const newPreview = truncate(newStr.split('\n')[0], 20);
      return `${filePath} (${oldPreview} → ${newPreview})`;
    }
    return filePath;
  }

  // Write tool: show file path with content preview
  if (toolName === 'Write' && obj.file_path && typeof obj.file_path === 'string') {
    const filePath = obj.file_path;
    const content = obj.content;

    if (typeof content === 'string' && content.length > 0) {
      const lineCount = content.split('\n').length;
      const firstLine = truncate(content.split('\n')[0], 25);
      return `${filePath} (${firstLine}${lineCount > 1 ? ` +${lineCount - 1} lines` : ''})`;
    }
    return filePath;
  }

  // File-based tools: Read
  if (obj.file_path && typeof obj.file_path === 'string') {
    return obj.file_path;
  }

  // Notebook tools: NotebookEdit
  if (obj.notebook_path && typeof obj.notebook_path === 'string') {
    return obj.notebook_path;
  }

  // Bash tool: show command
  if (toolName === 'Bash' && obj.command && typeof obj.command === 'string') {
    const cmd = obj.command;
    // Truncate long commands
    return cmd.length > 60 ? cmd.slice(0, 57) + '...' : cmd;
  }

  // Grep tool: show pattern
  if (toolName === 'Grep' && obj.pattern && typeof obj.pattern === 'string') {
    return `"${obj.pattern}"`;
  }

  // Glob tool: show pattern
  if (toolName === 'Glob' && obj.pattern && typeof obj.pattern === 'string') {
    return obj.pattern;
  }

  // WebFetch tool: show URL
  if (toolName === 'WebFetch' && obj.url && typeof obj.url === 'string') {
    const url = obj.url;
    // Truncate long URLs
    return url.length > 60 ? url.slice(0, 57) + '...' : url;
  }

  // WebSearch tool: show query
  if (toolName === 'WebSearch' && obj.query && typeof obj.query === 'string') {
    return `"${obj.query}"`;
  }

  // Task tool: show description
  if ((toolName === 'Task' || toolName === 'Agent') && obj.description && typeof obj.description === 'string') {
    return obj.description;
  }

  return null;
}

export function PermissionCollapsed({
  request,
  onExpand,
  onAllow,
  onDeny,
}: PermissionCollapsedProps) {
  const isHighDanger = request.dangerLevel === 'high';
  const toolContext = getToolContext(request.toolName, request.input);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onExpand();
    }
  };

  const handleQuickAllow = (e: React.MouseEvent) => {
    e.stopPropagation();
    onAllow();
  };

  const handleQuickDeny = (e: React.MouseEvent) => {
    e.stopPropagation();
    onDeny();
  };

  return (
    <div
      data-testid="permission-collapsed"
      role="button"
      tabIndex={0}
      onClick={onExpand}
      onKeyDown={handleKeyDown}
      className="flex items-center justify-between h-[48px] px-4 cursor-pointer hover:bg-orion-fg-muted/5 transition-colors duration-150 overflow-hidden"
    >
      <div className="flex items-center gap-2 min-w-0 flex-1">
        {/* Danger/Safe icon */}
        {isHighDanger ? (
          <div data-testid="permission-danger-icon" className="text-orion-error shrink-0">
            <AlertTriangle size={16} />
          </div>
        ) : (
          <div data-testid="permission-safe-icon" className="text-orion-gold shrink-0">
            <Shield size={16} />
          </div>
        )}

        {/* Tool badge with context */}
        <span
          data-testid="permission-tool-badge"
          className="px-2 py-0.5 text-[11px] font-medium bg-orion-gold/10 text-orion-gold-accessible shrink-0"
        >
          {permissionToolLabel(request.toolName)}
        </span>

        {/* File path or command context - truncate to fit */}
        {toolContext && (
          <span
            data-testid="permission-tool-context"
            className="text-sm text-orion-fg-muted truncate min-w-0"
            title={toolContext}
          >
            {toolContext}
          </span>
        )}
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {/* Quick action buttons */}
        <button
          data-testid="permission-quick-deny"
          onClick={handleQuickDeny}
          aria-label="Deny permission"
          className="p-1.5 hover:bg-orion-error/10 transition-colors duration-150 text-orion-fg-muted hover:text-orion-error"
        >
          <X size={15} />
        </button>
        <button
          data-testid="permission-quick-allow"
          onClick={handleQuickAllow}
          aria-label="Allow permission"
          className="p-1.5 hover:bg-orion-success/10 transition-colors duration-150 text-orion-fg-muted hover:text-orion-success"
        >
          <Check size={15} />
        </button>

        {/* Expand chevron */}
        <div
          data-testid="permission-expand-chevron"
          className="text-orion-fg-muted"
        >
          <ChevronDown size={16} />
        </div>
      </div>
    </div>
  );
}
