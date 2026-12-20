/**
 * FloatingPermissionOverlay Component
 *
 * Floating overlay that displays permission requests above ChatInput.
 * Shows one permission at a time with a queue badge for additional pending requests.
 *
 * Features:
 * - Priority sorting: high > medium > low danger levels
 * - FIFO ordering within same danger level
 * - Session isolation: filters by activeConversationId (TIGER-2)
 * - Slide-up animation with reduced motion support
 * - Accessible: aria-live for queue updates
 */

'use client';

import { useMemo } from 'react';
import { cn } from '@/lib/utils';
import { PermissionBlock } from './PermissionBlock';
import { useSessionStore } from '@/stores/sessionStore';
import type { PermissionRequest, PermissionResponse } from './types';

/**
 * Priority values for danger levels (higher = show first)
 */
const DANGER_PRIORITY: Record<string, number> = {
  high: 3,
  medium: 2,
  low: 1,
};

export interface FloatingPermissionOverlayProps {
  /** Array of pending permission requests from streaming machine */
  pendingPermissions: PermissionRequest[];
  /** Callback when user responds to a permission request */
  onRespond: (response: PermissionResponse) => Promise<void>;
  /** Optional CSS class overrides */
  className?: string;
}

/**
 * Sort permissions by priority (high danger first), then by original order (FIFO)
 */
function sortByPriority(permissions: PermissionRequest[]): PermissionRequest[] {
  // Create array with original indices for stable sort
  const indexed = permissions.map((p, i) => ({ permission: p, index: i }));

  // Sort by danger level (descending), then by original index (ascending)
  indexed.sort((a, b) => {
    const priorityA = DANGER_PRIORITY[a.permission.dangerLevel] || 0;
    const priorityB = DANGER_PRIORITY[b.permission.dangerLevel] || 0;

    if (priorityB !== priorityA) {
      return priorityB - priorityA; // Higher priority first
    }
    return a.index - b.index; // FIFO for same priority
  });

  return indexed.map((item) => item.permission);
}

/**
 * Filter permissions by active conversation ID
 * TIGER-2: Session isolation - only show permissions for current conversation
 *
 * @param permissions - All pending permissions
 * @param activeConversationId - Current active conversation ID
 * @returns Permissions belonging to the active conversation (or legacy permissions without conversationId)
 */
function filterByConversation(
  permissions: PermissionRequest[],
  activeConversationId: string | undefined,
): PermissionRequest[] {
  if (!activeConversationId) {
    // No active session - show all (fallback)
    return permissions;
  }

  return permissions.filter((p) => {
    // TIGER-2-003: Include legacy permissions without conversationId (backward compat)
    if (!p.conversationId) {
      return true;
    }
    return p.conversationId === activeConversationId;
  });
}

export function FloatingPermissionOverlay({
  pendingPermissions,
  onRespond,
  className,
}: FloatingPermissionOverlayProps) {
  // Get active session for conversation filtering (TIGER-2)
  const activeConversationId = useSessionStore((s) => s.activeSession?.conversationId);

  // Filter and sort permissions
  const sortedPermissions = useMemo(() => {
    // TIGER-2: Filter by active conversation
    const filtered = filterByConversation(pendingPermissions, activeConversationId);
    // Sort by priority (high danger first)
    return sortByPriority(filtered);
  }, [pendingPermissions, activeConversationId]);

  // Don't render if no permissions for this conversation
  if (sortedPermissions.length === 0) {
    return null;
  }

  // Show only the first (highest priority) permission
  const currentPermission = sortedPermissions[0];
  const queueCount = sortedPermissions.length - 1;

  // Build aria-label with queue count
  const ariaLabel =
    queueCount > 0 ? `Permission request, ${queueCount} more pending` : 'Permission request';

  return (
    <div
      data-testid="floating-permission-overlay"
      role="region"
      aria-label={ariaLabel}
      aria-live="polite"
      className={cn(
        // Positioning: absolute, above ChatInput (88px from bottom)
        'absolute bottom-[88px] left-4 right-4 z-[45]',
        // Animation: slide up from bottom
        'animate-[slideInUp_200ms_ease-out]',
        // Reduced motion support
        'motion-reduce:animate-none',
        // Flexbox for centering content
        'flex flex-col items-center',
        className,
      )}
    >
      {/* Queue Badge - shows count of remaining permissions */}
      {queueCount > 0 && (
        <div
          data-testid="permission-queue-badge"
          aria-live="polite"
          className={cn(
            'mb-2 px-3 py-1 rounded-full text-xs font-medium',
            'bg-orion-bg-elevated text-orion-fg-muted',
            'shadow-xs border border-orion-border',
          )}
        >
          {queueCount} more pending
        </div>
      )}

      {/* Permission Block - reuses existing PermissionBlock component */}
      <PermissionBlock
        key={currentPermission.requestId}
        request={currentPermission}
        onRespond={onRespond}
      />
    </div>
  );
}
