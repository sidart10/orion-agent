/**
 * Sidebar Component
 * Story 1.4: Sidebar Column
 * Story 1.11: Laptop Breakpoint
 * Story 1.12: Tablet Breakpoint
 *
 * Left sidebar for GTD navigation.
 *
 * Structure:
 * - Header: "ORION" branding
 * - GTD Nav: Inbox (new conversation), Next, Waiting, Someday
 * - Divider
 * - Recent: Recent conversations
 * - Projects: Collapsible project list
 * - Footer: Settings
 */

'use client';

import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { SidebarNavItem } from './SidebarNavItem';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Plus } from 'lucide-react';
import { SessionSelector } from '@/components/session/SessionSelector';
import { PinnedSection } from './PinnedSection';
import { ProjectsSection } from './ProjectsSection';
import { GettingStartedPill } from './GettingStartedPill';
import { useLayoutStore, SIDEBAR_WIDTH_DEFAULT, clampSidebarWidth } from '@/stores/layoutStore';
import { useProjectStore } from '@/stores/projectStore';
import { useSidebarPinStore } from '@/stores/sidebarPinStore';
import { SidebarProfileBar } from './SidebarProfileBar';
import { useComposerQueueStore } from '@/stores/composerQueueStore';

export interface SidebarProps {
  /** Whether sidebar is collapsed to icon-only mode (laptop breakpoint) */
  isCollapsed?: boolean;
  /** Whether sidebar is in overlay mode (tablet breakpoint) */
  isOverlay?: boolean;
  /** Whether sidebar overlay is open (tablet breakpoint) */
  isOverlayOpen?: boolean;
  /** Callback to close sidebar overlay */
  onCloseOverlay?: () => void;
  /** Callback when New Session button is clicked */
  onNewSession?: () => void;
}

/**
 * Sidebar - Left navigation panel
 */
export const Sidebar = memo(function Sidebar({
  isCollapsed = false,
  isOverlay = false,
  isOverlayOpen = false,
  onCloseOverlay,
  onNewSession,
}: SidebarProps) {
  const sidebarRef = useRef<HTMLElement>(null);
  const viewMode = useLayoutStore((s) => s.viewMode);
  const sidebarWidth = useLayoutStore((s) => s.sidebarWidth);
  const setSidebarWidth = useLayoutStore((s) => s.setSidebarWidth);

  // Drag-to-resize the expanded sidebar (desktop only). Width follows the
  // cursor instantly via inline style (transition suppressed while dragging);
  // the store write (clamp + localStorage persist) happens once on pointerup.
  const [isResizing, setIsResizing] = useState(false);
  const startResize = useCallback(
    (e: React.PointerEvent) => {
      e.preventDefault();
      const aside = sidebarRef.current;
      if (!aside) return;
      const left = aside.getBoundingClientRect().left;
      setIsResizing(true);
      document.body.style.userSelect = 'none';
      document.body.style.cursor = 'col-resize';

      let draggedWidth = clampSidebarWidth(aside.getBoundingClientRect().width);
      const onMove = (ev: PointerEvent) => {
        draggedWidth = clampSidebarWidth(ev.clientX - left);
        aside.style.width = `${draggedWidth}px`;
      };
      const onUp = () => {
        setIsResizing(false);
        document.body.style.userSelect = '';
        document.body.style.cursor = '';
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        setSidebarWidth(draggedWidth);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    },
    [setSidebarWidth],
  );
  // Handle ESC key to close overlay
  useEffect(() => {
    if (!isOverlay || !isOverlayOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && onCloseOverlay) {
        onCloseOverlay();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOverlay, isOverlayOpen, onCloseOverlay]);

  // Focus trap: Focus sidebar when overlay opens
  useEffect(() => {
    if (isOverlay && isOverlayOpen && sidebarRef.current) {
      const focusableElements = sidebarRef.current.querySelectorAll(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
      );
      if (focusableElements.length > 0) {
        (focusableElements[0] as HTMLElement).focus();
      }
    }
  }, [isOverlay, isOverlayOpen]);

  // Warm the sidebar pin registry once on mount (Phase 2 — Pinned group reads
  // from this store). No UI yet; this only loads the data.
  const pinsLoaded = useSidebarPinStore((s) => s.pinsLoaded);
  const loadPins = useSidebarPinStore((s) => s.loadPins);
  useEffect(() => {
    if (!pinsLoaded) void loadPins();
  }, [pinsLoaded, loadPins]);

  // Sidebar content - shared between overlay and desktop modes
  const sidebarContent = (
    <nav aria-label="Main navigation" className="flex flex-col h-full">
      {/* Brand wordmark — Cardo "Orion" with gold O (mockup .brand:
          padding 18px 16px 16px, 16px serif, tracking .3px, NO leading dot) */}
      <div
        data-testid="sidebar-header"
        className={cn(
          'flex items-center font-serif text-orion-fg',
          isCollapsed
            ? 'pt-[18px] pb-4 justify-center'
            : 'pt-[18px] px-4 pb-4 text-base tracking-[0.3px]',
        )}
      >
        {isCollapsed ? (
          <span className="text-base font-serif text-orion-gold">O</span>
        ) : (
          <>
            <span className="text-orion-gold">O</span>rion
          </>
        )}
      </div>

      {/* New Session Button (mockup .new-btn: mx 10px, mb 4px, gold bg,
          #1A1A1A text, 12px/500, 8px 14px padding, 6px radius -> rounded-card) */}
      <div className={cn(isCollapsed ? 'px-space-2 pb-1' : 'mx-[10px] mb-1')}>
        {isCollapsed ? (
          <Tooltip delayDuration={300}>
            <TooltipTrigger asChild>
              <button
                type="button"
                data-testid="new-session-button"
                onClick={onNewSession}
                className={cn(
                  'w-full flex items-center justify-center',
                  'min-h-[44px] py-space-2',
                  'bg-orion-primary-muted border border-transparent text-orion-gold-accessible',
                  'hover:bg-orion-gold/20 hover:border-orion-gold/30 hover:text-orion-gold',
                  'focus:outline-hidden focus-visible:outline focus-visible:outline-2 focus-visible:outline-orion-gold focus-visible:outline-offset-2',
                  'transition-all duration-200',
                )}
                aria-label="New Session"
              >
                <Plus className="w-5 h-5" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="right" className="ml-2">
              New Session
            </TooltipContent>
          </Tooltip>
        ) : (
          <button
            type="button"
            data-testid="new-session-button"
            onClick={onNewSession}
            className={cn(
              'w-full text-center',
              'bg-orion-gold text-[#1A1A1A] text-[12px] font-medium py-2 px-[14px]',
              'rounded-card hover:opacity-[0.88] transition-opacity',
              'focus:outline-hidden focus-visible:outline focus-visible:outline-2 focus-visible:outline-orion-gold focus-visible:outline-offset-2',
            )}
          >
            New Session
          </button>
        )}
      </div>

      {/* Primary nav (mockup .nav: padding 4px 0 2px; items inset 6px) */}
      <nav className={cn(isCollapsed ? 'px-space-2 pt-1 pb-0.5' : 'px-[6px] pt-1 pb-0.5')}>
        {/* (The separate Command Center page was removed 2026-06-10 — the
            New Session launchpad IS the home now: greeting + composer +
            "Needs you today" strip. One surface, not two twins.) */}

        {/* Library — the Resources cabinet (LibraryColumn) */}
        <SidebarNavItem
          label="Library"
          isActive={viewMode === 'resources'}
          isCollapsed={isCollapsed}
          onClick={() => {
            useLayoutStore.getState().setViewMode('resources');
            useProjectStore.getState().exitProjectView();
          }}
        />

        {/* Explore — the memory graph (ExploreView) */}
        <SidebarNavItem
          label="Explore"
          isActive={viewMode === 'explore'}
          isCollapsed={isCollapsed}
          onClick={() => {
            useLayoutStore.getState().setViewMode('explore');
            useProjectStore.getState().exitProjectView();
          }}
        />

        {/* Studio — the capabilities surface (Agents / Skills / Hooks / Tools / Teams) */}
        <SidebarNavItem
          label="Studio"
          isActive={viewMode === 'studio'}
          isCollapsed={isCollapsed}
          onClick={() => {
            useLayoutStore.getState().setViewMode('studio');
            useProjectStore.getState().exitProjectView();
          }}
        />

        {/* Automations - scheduled AI tasks & event triggers */}
        <SidebarNavItem
          label="Automations"
          isActive={viewMode === 'automations'}
          isCollapsed={isCollapsed}
          onClick={() => {
            useLayoutStore.getState().setViewMode('automations');
            useProjectStore.getState().exitProjectView();
          }}
        />

        {/* Marketplace — the plugin marketplace (browse / installed / detail) */}
        <SidebarNavItem
          label="Marketplace"
          isActive={viewMode === 'marketplace'}
          isCollapsed={isCollapsed}
          onClick={() => {
            useLayoutStore.getState().setViewMode('marketplace');
            useProjectStore.getState().exitProjectView();
          }}
        />

        {/* Gallery nav item stays hidden per Sid (2026-06-09) — surface not
            ready for daily use yet. Its viewMode + route stay intact; re-add a
            SidebarNavItem here to restore it. */}
      </nav>

      {/* Section separation is carried by whitespace (the Projects header's
          pt-3), not a hairline rule — the 2026-06-02 no-divider rule forbids
          neutral section-divider hairlines (SYS-5 / bp-002). */}

      {!isCollapsed && (
        <GettingStartedPill
          onStartPrompt={(message) => {
            onNewSession?.();
            useComposerQueueStore.getState().enqueue({ message });
          }}
        />
      )}

      {/* Navigation - scrollable (projects + recent sessions) */}
      <div
        data-testid="sidebar-nav"
        className={cn('flex-1 overflow-y-auto', isCollapsed ? 'px-0' : 'px-0')}
      >
        {/* Pinned Section — the user-arranged shortcut group (Phase 2). Sits
            ABOVE Projects/Recent; self-hides when no pins resolve. A pinned
            project still also appears in Projects below (shortcut layer). */}
        {!isCollapsed && <PinnedSection />}

        {/* Projects Section - collapsible groups + nested sessions */}
        {!isCollapsed && <ProjectsSection />}

        {/* Recent Sessions Section - ad-hoc sessions only */}
        <SessionSelector isCollapsed={isCollapsed} maxSessions={isCollapsed ? 3 : 30} />
      </div>

      {/* Footer - Profile Bar. Collapsed: wrapper supplies vertical padding for
          the centered avatar button (the section-divider hairline was removed
          per the 2026-06-02 no-divider rule — SYS-5 / bp-003). */}
      <div data-testid="sidebar-footer" className={cn(isCollapsed && 'py-space-4')}>
        <SidebarProfileBar isCollapsed={isCollapsed} />
      </div>
    </nav>
  );

  // Overlay mode (tablet breakpoint)
  if (isOverlay) {
    return (
      <TooltipProvider delayDuration={300}>
        <aside
          ref={sidebarRef}
          data-testid="sidebar"
          data-open={isOverlayOpen}
          className={cn(
            'fixed left-0 top-0 h-screen z-50',
            'w-sidebar',
            'bg-orion-bg-secondary border-r border-orion-border',
            'shadow-lg',
            'transition-transform duration-300 ease-luxury',
            isOverlayOpen ? 'translate-x-0' : '-translate-x-full',
          )}
          // Note: The inner <nav> element provides the navigation landmark
          // so we don't set role="navigation" here to avoid duplicate landmarks
          aria-hidden={!isOverlayOpen}
          tabIndex={isOverlayOpen ? 0 : -1}
        >
          {sidebarContent}
        </aside>
      </TooltipProvider>
    );
  }

  // Desktop/Laptop mode
  return (
    <TooltipProvider delayDuration={300}>
      <aside
        ref={sidebarRef}
        data-testid="sidebar"
        className={cn(
          'relative shrink-0 h-screen bg-orion-bg-secondary border-r border-orion-border',
          'transition-all duration-300 ease-luxury',
          // Collapsed width comes from the class; expanded width is the
          // user-resizable inline width below.
          isCollapsed && 'w-sidebar-icon-only',
        )}
        style={
          isCollapsed
            ? undefined
            : { width: sidebarWidth, transition: isResizing ? 'none' : undefined }
        }
      >
        {sidebarContent}

        {/* Right-edge drag handle — enlarge the sidebar (min/max + persistence
            in the store). Double-click resets to the default width. Hidden in
            collapsed mode (fixed icon-only width). */}
        {!isCollapsed && (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize sidebar"
            data-testid="sidebar-resize-handle"
            onPointerDown={startResize}
            onDoubleClick={() => setSidebarWidth(SIDEBAR_WIDTH_DEFAULT)}
            className={cn(
              'absolute top-0 right-0 h-full w-1.5 cursor-col-resize z-10',
              'transition-colors hover:bg-orion-gold/30',
              isResizing && 'bg-orion-gold/40',
            )}
          />
        )}
      </aside>
    </TooltipProvider>
  );
});
