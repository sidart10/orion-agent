'use client';

import { Download, Loader2, RefreshCw } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useUpdateController } from '@/components/providers/UpdateProvider';
import { cn } from '@/lib/utils';

interface SidebarUpdateButtonProps {
  isCollapsed: boolean;
}

function updateButtonText(status: string, progress: number | null): string {
  switch (status) {
    case 'checking':
      return 'Checking';
    case 'downloading':
      return progress !== null ? `${progress}%` : 'Downloading';
    case 'installing':
      return 'Installing';
    case 'restarting':
      return 'Restarting';
    case 'error':
      return 'Retry update';
    default:
      return 'Update';
  }
}

export function SidebarUpdateButton({ isCollapsed }: SidebarUpdateButtonProps) {
  const { state, install, retry } = useUpdateController();
  const { status, progress, hasKnownUpdate, errorSource } = state;

  const autoFailureWithoutKnownUpdate =
    status === 'error' && errorSource === 'auto' && !hasKnownUpdate;
  const shouldHide =
    status === 'idle' ||
    status === 'upToDate' ||
    autoFailureWithoutKnownUpdate ||
    (status === 'checking' && state.lastCheckSource === 'auto' && !hasKnownUpdate);

  if (shouldHide) return null;

  const isBusy = status === 'checking' || status === 'downloading' || status === 'installing' || status === 'restarting';
  const isError = status === 'error';
  const label = updateButtonText(status, progress);
  const onClick = isError ? retry : install;

  if (isCollapsed) {
    return (
      <div className="px-space-2 pb-2" data-testid="sidebar-update-container">
        <Tooltip delayDuration={300}>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={isError ? 'Retry Orion update' : 'Update Orion'}
              data-testid="sidebar-update-button"
              onClick={() => void onClick()}
              disabled={isBusy}
              className={cn(
                'w-full min-h-[38px] flex items-center justify-center rounded-card',
                'border border-orion-gold/45 bg-orion-gold/[0.16] text-orion-gold',
                'shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] transition-colors',
                'hover:bg-orion-gold/[0.22] disabled:cursor-not-allowed disabled:opacity-75',
                'focus:outline-hidden focus-visible:outline focus-visible:outline-2 focus-visible:outline-orion-gold focus-visible:outline-offset-2',
              )}
            >
              {isBusy ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : isError ? (
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Download className="h-4 w-4" aria-hidden="true" />
              )}
            </button>
          </TooltipTrigger>
          <TooltipContent side="right" className="ml-2">
            {isError ? 'Retry update' : 'Update Orion'}
          </TooltipContent>
        </Tooltip>
      </div>
    );
  }

  return (
    <div className="px-2.5 pb-2" data-testid="sidebar-update-container">
      <button
        type="button"
        data-testid="sidebar-update-button"
        onClick={() => void onClick()}
        disabled={isBusy}
        className={cn(
          'w-full min-h-[34px] rounded-card px-3 text-[12px] font-semibold',
          'inline-flex items-center justify-center gap-2',
          'border border-orion-gold/45 bg-orion-gold/[0.16] text-orion-gold',
          'shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] transition-colors',
          'hover:bg-orion-gold/[0.22] disabled:cursor-not-allowed disabled:opacity-75',
          'focus:outline-hidden focus-visible:outline focus-visible:outline-2 focus-visible:outline-orion-gold focus-visible:outline-offset-2',
        )}
      >
        {isBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
        {!isBusy && isError && <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
        {!isBusy && !isError && <Download className="h-3.5 w-3.5" aria-hidden="true" />}
        <span className="truncate">{label}</span>
      </button>
      {status === 'downloading' && progress !== null && (
        <div className="mt-1 h-1 overflow-hidden rounded-card bg-orion-bg-tertiary">
          <div
            className="h-full bg-orion-gold/55 transition-[width] duration-200"
            style={{ width: `${Math.max(0, Math.min(100, progress))}%` }}
          />
        </div>
      )}
    </div>
  );
}
