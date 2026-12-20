'use client';

/**
 * SidebarProfileBar
 *
 * Editorial profile bar at the bottom of the sidebar. Expands upward
 * via an inline slide-up panel to reveal Settings and Report a Bug.
 */

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ChevronUp, Settings, Bug } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useAuthStore } from '@/stores/authStore';
import { useLayoutStore } from '@/stores/layoutStore';
import { getPreference } from '@/lib/ipc/preferences';
import { BugReportModal } from '@/components/modals/BugReportModal';
import { cn } from '@/lib/utils';
import { SidebarUpdateButton } from './SidebarUpdateButton';

interface SidebarProfileBarProps {
  isCollapsed: boolean;
}

export function SidebarProfileBar({ isCollapsed }: SidebarProfileBarProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [showBugReport, setShowBugReport] = useState(false);
  const [preferenceDisplayName, setPreferenceDisplayName] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const router = useRouter();
  const authUser = useAuthStore((s) => s.user);

  // Load display_name preference for fallback
  useEffect(() => {
    getPreference('display_name')
      .then((value) => setPreferenceDisplayName(value))
      .catch(() => {});
  }, []);

  // Dismiss on click outside
  useEffect(() => {
    if (!menuOpen) return;
    const handle = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handle);
    return () => document.removeEventListener('mousedown', handle);
  }, [menuOpen]);

  // Dismiss on Escape
  useEffect(() => {
    if (!menuOpen) return;
    const handle = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('keydown', handle);
    return () => document.removeEventListener('keydown', handle);
  }, [menuOpen]);

  const displayName = preferenceDisplayName || authUser?.displayName || 'Local Profile';
  const initial = displayName[0].toUpperCase();

  const avatar = (
    <div
      className={cn(
        'shrink-0 flex items-center justify-center rounded-dot bg-orion-bg-tertiary',
        isCollapsed ? 'w-8 h-8' : 'w-6 h-6',
      )}
    >
      <span
        className={cn(
          'font-serif font-medium text-orion-fg-muted',
          isCollapsed ? 'text-[16px]' : 'text-[11px]',
        )}
      >
        {initial}
      </span>
    </div>
  );

  const menuItemClass = cn(
    'px-6 py-2.5 text-[12px] font-medium text-orion-fg-muted',
    'hover:text-orion-fg hover:bg-orion-gold/[0.04]',
    'transition-colors flex items-center gap-3',
  );

  if (isCollapsed) {
    return (
      <div className="flex flex-col items-center">
        <SidebarUpdateButton isCollapsed />
        <Tooltip delayDuration={300}>
          <TooltipTrigger asChild>
            <button
              type="button"
              data-testid="sidebar-profile-trigger"
              onClick={() => {
                useLayoutStore.getState().expandSidebar();
                setMenuOpen(true);
              }}
              className={cn(
                'w-full flex items-center justify-center min-h-[44px]',
                'hover:bg-orion-gold/[0.04] transition-colors duration-100',
              )}
            >
              {avatar}
            </button>
          </TooltipTrigger>
          <TooltipContent side="right" className="ml-2">
            Account
          </TooltipContent>
        </Tooltip>
      </div>
    );
  }

  return (
    <div ref={panelRef} className="flex flex-col">
      <div
        className={cn(
          'overflow-hidden transition-all duration-200 ease-out',
          menuOpen ? 'max-h-[240px]' : 'max-h-0',
        )}
      >
        <div className="py-2 flex flex-col">
          <button
            onClick={() => {
              setMenuOpen(false);
              router.push('/settings');
            }}
            className={menuItemClass}
          >
            <Settings className="w-3.5 h-3.5" />
            Settings
          </button>

          <button
            onClick={() => {
              setMenuOpen(false);
              setShowBugReport(true);
            }}
            className={menuItemClass}
          >
            <Bug className="w-3.5 h-3.5" />
            Report a Bug
          </button>
        </div>
      </div>

      <SidebarUpdateButton isCollapsed={false} />
      <button
        type="button"
        data-testid="sidebar-profile-trigger"
        onClick={() => setMenuOpen(!menuOpen)}
        className={cn(
          'w-full flex items-center gap-2 px-4 py-[10px] group',
          'text-[11px]',
          'hover:bg-orion-gold/[0.04] transition-colors duration-100',
        )}
      >
        {avatar}
        <span className="flex-1 min-w-0 text-left font-semibold text-orion-fg-muted truncate">
          {displayName}
        </span>
        <Tooltip delayDuration={300}>
          <TooltipTrigger asChild>
            <span
              role="button"
              tabIndex={0}
              onClick={(e) => {
                e.stopPropagation();
                setShowBugReport(true);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.stopPropagation();
                  setShowBugReport(true);
                }
              }}
              className="p-1 text-orion-fg-muted hover:text-orion-fg transition-colors"
              aria-label="Report a bug"
              data-testid="sidebar-bug-report-trigger"
            >
              <Bug className="w-3.5 h-3.5" />
            </span>
          </TooltipTrigger>
          <TooltipContent side="top">Report a Bug</TooltipContent>
        </Tooltip>
        <ChevronUp
          className={cn(
            'w-3 h-3 text-orion-fg-muted opacity-40 group-hover:opacity-100',
            'transition-all duration-200',
            menuOpen && 'rotate-180',
          )}
        />
      </button>

      <BugReportModal open={showBugReport} onOpenChange={setShowBugReport} />
    </div>
  );
}
