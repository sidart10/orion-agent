/**
 * ChatHeader Component
 * Phase 1: UI Design Template Match - Chat Header
 *
 * Header for the chat column displaying conversation title and actions.
 */

'use client';

import { useState } from 'react';
import { cn } from '@/lib/utils';
import {
  Frame,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  MoreHorizontal,
  Pencil,
  Archive,
  FileText,
  Braces,
} from 'lucide-react';
import { useLayoutStore } from '@/stores/layoutStore';
import { useBreakpoint } from '@/hooks';
import { useSessionStore } from '@/stores/sessionStore';
import { useCanvasStore } from '@/stores/canvasStore';
import { DropdownMenu } from '@/components/ui/dropdown-menu';
import { InlineSessionRename } from '@/components/session/InlineSessionRename';
import type { SessionExportFormat } from '@/lib/chat/session-export';

export interface ChatHeaderProps {
  /** Conversation/thread title to display */
  title: string;
  /** CSS class overrides */
  className?: string;
  /** Callback when rename is requested */
  onRename?: (newTitle: string) => void;
  /** Callback when archive is requested */
  onArchive?: () => void;
  /** Callback when a local session export is requested (#636) */
  onExport?: (format: SessionExportFormat) => void;
}

export function ChatHeader({ title, className, onRename, onArchive, onExport }: ChatHeaderProps) {
  const { isSidebarOverlay } = useBreakpoint();
  const isSidebarManuallyCollapsed = useLayoutStore((s) => s.isSidebarManuallyCollapsed);
  const toggleSidebar = useLayoutStore((s) => s.toggleSidebar);
  const isContextSidebarCollapsed = useLayoutStore((s) => s.isContextSidebarCollapsed);
  const toggleContextSidebar = useLayoutStore((s) => s.toggleContextSidebar);
  const activeSession = useSessionStore((state) => state.activeSession);
  const [isRenaming, setIsRenaming] = useState(false);

  // Canvas open/close toggle (ISS-20260612-003) — the ONE chat-header canvas
  // affordance. CanvasSwitcher (Canvas N pills) exists but is not mounted.
  const isCanvasOpen = useCanvasStore((state) => state.isCanvasOpen);
  const openCanvas = useCanvasStore((state) => state.openCanvas);
  const closeCanvas = useCanvasStore((state) => state.closeCanvas);

  // Icon button styles
  const iconButtonClass = cn(
    'p-2 min-w-[44px] min-h-[44px] flex items-center justify-center',
    'text-orion-fg-muted hover:text-orion-gold',
    'focus:outline-hidden focus-visible:outline focus-visible:outline-2 focus-visible:outline-orion-gold focus-visible:outline-offset-2',
    'transition-colors',
  );

  const displayTitle = (activeSession?.title || activeSession?.displayName) ?? title;

  return (
    <header
      className={cn(
        // Layout: fixed height, flex with space between
        'h-header px-4 flex items-center justify-between',
        // Background: cream with transparency
        'bg-orion-bg/50',
        // NO_LINES (S4, chat-v3-subagent-streaming): the bottom hairline is
        // removed — sections separate via whitespace, not a divider.
        // Don't shrink
        'shrink-0',
        className,
      )}
    >
      {/* Left section: Sidebar toggle + Title */}
      <div className="flex items-center gap-2">
        {/* Left sidebar toggle - hidden at tablet (hamburger menu handles it) */}
        {!isSidebarOverlay && (
          <button
            type="button"
            onClick={toggleSidebar}
            aria-label={isSidebarManuallyCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-expanded={!isSidebarManuallyCollapsed}
            className={iconButtonClass}
            data-testid="toggle-left-sidebar"
          >
            {isSidebarManuallyCollapsed ? (
              <PanelLeftOpen className="w-5 h-5" />
            ) : (
              <PanelLeftClose className="w-5 h-5" />
            )}
          </button>
        )}

        {/* Title - with inline rename support */}
        {isRenaming ? (
          <InlineSessionRename
            currentTitle={displayTitle}
            onSave={(newTitle) => {
              onRename?.(newTitle);
              setIsRenaming(false);
            }}
            onCancel={() => setIsRenaming(false)}
          />
        ) : (
          <h2
            key={displayTitle}
            className="text-sm font-bold tracking-luxury small-caps animate-title-in"
          >
            {displayTitle}
          </h2>
        )}

        {/* Three-dot session actions menu */}
        {activeSession && !isRenaming && (onRename || onArchive || onExport) && (
          <DropdownMenu
            trigger={
              <button type="button" aria-label="Session actions" className={iconButtonClass}>
                <MoreHorizontal className="w-4 h-4" />
              </button>
            }
            items={[
              ...(onRename
                ? [{ label: 'Rename', icon: Pencil, onClick: () => setIsRenaming(true) }]
                : []),
              ...(onArchive
                ? [{ label: 'Archive', icon: Archive, onClick: () => onArchive() }]
                : []),
              ...(onExport
                ? [
                    {
                      label: 'Export as Markdown',
                      icon: FileText,
                      onClick: () => onExport('markdown'),
                      separator: Boolean(onRename || onArchive),
                    },
                    { label: 'Export as JSON', icon: Braces, onClick: () => onExport('json') },
                  ]
                : []),
            ]}
            align="left"
          />
        )}
      </div>

      {/* Center: empty spacer — canvas chrome moved into the canvas panel
          itself (ISS-20260612-003). */}
      <div className="flex-1" />

      {/* Right section: Canvas toggle + Context toggle */}
      <div className="flex items-center gap-2">
        {/* Canvas open/close toggle — sits with the other panel toggles so it
            reads as "show/hide the canvas component" (Codex-style), not a
            floating status chip. */}
        <button
          type="button"
          onClick={isCanvasOpen ? closeCanvas : openCanvas}
          aria-label={isCanvasOpen ? 'Close canvas' : 'Open canvas'}
          aria-pressed={isCanvasOpen}
          title={isCanvasOpen ? 'Close canvas' : 'Open canvas'}
          data-testid="toggle-canvas"
          className={cn(iconButtonClass, isCanvasOpen && 'text-orion-gold')}
        >
          <Frame className="w-5 h-5" />
        </button>

        {/* Right sidebar (context) toggle */}
        <button
          type="button"
          onClick={toggleContextSidebar}
          aria-label={isContextSidebarCollapsed ? 'Expand context panel' : 'Collapse context panel'}
          aria-expanded={!isContextSidebarCollapsed}
          className={iconButtonClass}
          data-testid="toggle-right-sidebar"
        >
          {isContextSidebarCollapsed ? (
            <PanelRightOpen className="w-5 h-5" />
          ) : (
            <PanelRightClose className="w-5 h-5" />
          )}
        </button>
      </div>
    </header>
  );
}
