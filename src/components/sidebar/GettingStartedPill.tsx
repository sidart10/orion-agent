'use client';

import { useState } from 'react';
import { Check, ChevronRight, Circle, X } from 'lucide-react';
import { useGettingStarted, type GettingStartedItemId } from '@/hooks/useGettingStarted';
import { cn } from '@/lib/utils';

interface GettingStartedPillProps {
  onStartPrompt?: (message: string) => void;
}

const ITEM_PROMPTS: Record<GettingStartedItemId, (userName: string | null) => string> = {
  meet_orion: (userName) => `/onboarding ${userName?.trim() || 'there'}`,
  first_project: () =>
    'Help me start a new project. Ask me one or two questions if needed, then create the project and first next actions.',
  first_automation: () =>
    'Help me set up one useful automation. Ask what I want monitored or repeated, then propose the simplest automation.',
};

export function GettingStartedPill({ onStartPrompt }: GettingStartedPillProps) {
  const { items, completedCount, dismissed, isComplete, dismiss, userName } = useGettingStarted();
  const [isOpen, setIsOpen] = useState(false);

  if (dismissed || isComplete) return null;

  const progress = items.length > 0 ? Math.round((completedCount / items.length) * 100) : 0;

  return (
    <section
      data-testid="getting-started-wrapper"
      className="relative mx-[6px] mb-1"
      onMouseEnter={() => setIsOpen(true)}
      onMouseLeave={() => setIsOpen(false)}
      onFocusCapture={() => setIsOpen(true)}
      onBlurCapture={(event) => {
        const nextTarget = event.relatedTarget;
        if (!(nextTarget instanceof Node) || !event.currentTarget.contains(nextTarget)) {
          setIsOpen(false);
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') setIsOpen(false);
      }}
    >
      <button
        type="button"
        data-testid="getting-started-trigger"
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-label={`Next steps ${completedCount} of ${items.length}`}
        onClick={() => setIsOpen(true)}
        className={cn(
          'flex h-8 w-full items-center gap-[9px] rounded-[6px] px-3 text-left',
          'text-[13px] text-orion-fg-muted transition-colors duration-100',
          'hover:bg-orion-gold/[0.06] hover:text-orion-fg',
          'focus:outline-hidden focus-visible:outline focus-visible:outline-2 focus-visible:outline-orion-gold focus-visible:outline-offset-2',
          isOpen && 'bg-orion-gold/[0.06] text-orion-fg',
        )}
      >
        <span className="flex h-[15px] w-[15px] shrink-0 items-center justify-center">
          <span className="h-1.5 w-1.5 rounded-full bg-orion-gold/75" />
        </span>
        <span className="min-w-0 flex-1 truncate">Next steps</span>
        <span className="shrink-0 tabular-nums text-[11px] text-orion-fg-faint">
          {completedCount}/{items.length}
        </span>
        <ChevronRight className="h-3 w-3 shrink-0 text-orion-fg-faint" aria-hidden="true" />
      </button>

      <div
        data-testid="getting-started-panel"
        role="dialog"
        aria-label="Next steps"
        aria-hidden={!isOpen}
        className={cn(
          'absolute left-full top-[-6px] z-50 w-[264px] origin-left rounded-[8px]',
          'border border-orion-border bg-orion-bg-secondary/95 p-2 shadow-[0_18px_42px_rgba(0,0,0,0.42)] backdrop-blur',
          'transition-all duration-150 ease-out',
          isOpen
            ? 'pointer-events-auto translate-x-0 opacity-100'
            : 'pointer-events-none -translate-x-1 opacity-0',
        )}
      >
        <div className="flex items-center justify-between gap-2 px-1">
          <div className="min-w-0">
            <div className="text-[10px] font-semibold uppercase tracking-[0.1em] text-orion-fg-faint">
              Next steps
            </div>
            <div className="mt-1 h-[2px] w-28 bg-orion-border-muted">
              <div
                className="h-full bg-orion-gold transition-[width] duration-200"
                style={{ width: `${progress}%` }}
              />
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="tabular-nums text-[11px] text-orion-fg-muted">
              {completedCount}/{items.length}
            </span>
            <button
              type="button"
              aria-label="Dismiss getting started"
              tabIndex={isOpen ? undefined : -1}
              onClick={() => {
                setIsOpen(false);
                void dismiss();
              }}
              className="grid h-6 w-6 place-items-center rounded-[5px] text-orion-fg-faint transition-colors hover:bg-orion-bg-tertiary hover:text-orion-fg"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="mt-2 space-y-0.5">
          {items.map((item) => {
            const Icon = item.completed ? Check : Circle;
            return (
              <button
                key={item.id}
                type="button"
                disabled={item.completed}
                tabIndex={isOpen ? undefined : -1}
                onClick={() => {
                  setIsOpen(false);
                  onStartPrompt?.(ITEM_PROMPTS[item.id](userName));
                }}
                className={cn(
                  'flex h-8 w-full items-center gap-2 rounded-[5px] px-2 text-left text-[12px] transition-colors',
                  item.completed
                    ? 'cursor-default text-orion-fg-muted'
                    : 'text-orion-fg hover:bg-orion-bg-tertiary',
                )}
              >
                <Icon
                  className={cn('h-3.5 w-3.5 shrink-0', item.completed && 'text-orion-success')}
                  aria-hidden="true"
                />
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}
