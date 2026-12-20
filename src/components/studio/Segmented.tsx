/**
 * Segmented ("bracket") control — shared primitive for Studio's small two/
 * three-option toggles (config Visual/Raw, Visibility, Hook view). The primary
 * Primary Studio navigation uses underline tabs (StudioTabBar), not this.
 * Sharp corners by design:
 * the live app forces global `border-radius:0`, so the bordered track reads as
 * the "bracket". Never add radius utilities here — the global reset strips them.
 */

'use client';

import { cn } from '@/lib/utils';

interface SegmentedOption {
  id: string;
  label: string;
}

interface SegmentedProps {
  options: SegmentedOption[];
  value: string;
  onChange: (id: string) => void;
  size?: 'sm' | 'md';
  ariaLabel?: string;
  'data-testid'?: string;
  optionTestId?: (id: string) => string;
  className?: string;
}

export function Segmented({
  options,
  value,
  onChange,
  size = 'md',
  ariaLabel,
  'data-testid': dataTestid,
  optionTestId,
  className,
}: SegmentedProps) {
  const base = cn(
    'whitespace-nowrap font-medium transition-colors duration-100',
    size === 'sm' ? 'px-3 py-1 text-[11px]' : 'px-3 py-1.5 text-[13px]',
  );

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      data-testid={dataTestid}
      className={cn(
        'inline-flex items-center gap-0.5 border border-orion-border bg-orion-bg-secondary p-0.5',
        className,
      )}
    >
      {options.map((o) => {
        const active = o.id === value;
        return (
          <button
            key={o.id}
            type="button"
            role="tab"
            aria-selected={active}
            data-testid={optionTestId?.(o.id)}
            onClick={() => onChange(o.id)}
            className={cn(
              base,
              active
                ? 'bg-orion-bg-tertiary text-orion-fg'
                : 'cursor-pointer text-orion-fg-subtle hover:text-orion-fg-muted',
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
