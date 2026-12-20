/**
 * PermissionHeader Component
 *
 * Header section of the expanded permission block.
 * Shows title, tool badge, and collapse toggle.
 */

'use client';

import { ChevronUp, AlertTriangle } from 'lucide-react';
import { permissionToolLabel, type PermissionRequest } from './types';

export interface PermissionHeaderProps {
  request: PermissionRequest;
  onCollapse: () => void;
}

export function PermissionHeader({
  request,
  onCollapse,
}: PermissionHeaderProps) {
  const isHighDanger = request.dangerLevel === 'high';

  return (
    <div
      data-testid="permission-header"
      className="flex items-center justify-between border-b border-orion-border/60 px-4 py-3"
    >
      <div className="flex items-center gap-2.5">
        {/* Warning icon for high danger */}
        {isHighDanger && (
          <div data-testid="permission-danger-icon" className="text-orion-error">
            <AlertTriangle size={16} />
          </div>
        )}

        {/* Title */}
        <span
          id="permission-header-title"
          className="text-sm font-medium text-orion-fg"
        >
          Permission needed
        </span>

        {/* Tool badge */}
        <span
          data-testid="permission-tool-badge"
          className="px-2 py-0.5 text-[11px] font-medium bg-orion-fg-muted/8 text-orion-fg-muted tracking-wide"
        >
          {permissionToolLabel(request.toolName)}
        </span>

        {/* Access profile — why the session is asking (B6, #587) */}
        {request.accessMode && (
          <span
            data-testid="permission-access-profile"
            className="px-2 py-0.5 text-[11px] font-medium bg-orion-fg-muted/8 text-orion-fg-muted tracking-wide"
          >
            {request.accessMode === 'unrestricted' ? 'Unrestricted' : 'Sandboxed'}
          </span>
        )}
      </div>

      <div className="flex items-center gap-2.5">
        {/* Collapse toggle */}
        <button
          data-testid="permission-collapse-toggle"
          onClick={onCollapse}
          aria-expanded="true"
          aria-label="Collapse permission details"
          className="p-1 hover:bg-orion-fg-muted/10 transition-colors text-orion-fg-muted"
        >
          <ChevronUp size={16} />
        </button>
      </div>
    </div>
  );
}
