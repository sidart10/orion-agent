'use client';

/**
 * TimezonePicker — searchable timezone menu-picker.
 *
 * Replaces the raw native <select> on the Account page: an OS-styled control
 * with 400+ unsearchable rows is not Orion's design language. Same popover
 * shell as ModelPicker (trigger + absolute panel + outside-click close), with
 * a search field, a curated "Common" group (system zone first), and the full
 * IANA list. Value semantics match the old select: '' = UTC default; anything
 * else is an IANA zone id persisted by the caller.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Search } from 'lucide-react';
import { cn } from '@/lib/utils';

const COMMON_ZONES = [
  'America/Los_Angeles',
  'America/Denver',
  'America/Chicago',
  'America/New_York',
  'Europe/London',
  'Europe/Paris',
  'Europe/Berlin',
  'Asia/Kolkata',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Australia/Sydney',
];

/** "GMT-5"-style offset label for an IANA zone at the current instant. */
function zoneOffsetLabel(tz: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      timeZoneName: 'shortOffset',
    }).formatToParts(new Date());
    return parts.find((p) => p.type === 'timeZoneName')?.value ?? '';
  } catch {
    return '';
  }
}

/** "America/New_York" → "New York" + region "America". */
function zoneParts(tz: string): { city: string; region: string } {
  const segments = tz.split('/');
  const city = (segments[segments.length - 1] ?? tz).replace(/_/g, ' ');
  const region = segments.length > 1 ? segments.slice(0, -1).join(' / ').replace(/_/g, ' ') : '';
  return { city, region };
}

interface ZoneOption {
  /** '' for the UTC default row, else an IANA id. */
  value: string;
  city: string;
  region: string;
  offset: string;
}

function toOption(tz: string): ZoneOption {
  const { city, region } = zoneParts(tz);
  return { value: tz, city, region, offset: zoneOffsetLabel(tz) };
}

const UTC_OPTION: ZoneOption = {
  value: '',
  city: 'UTC',
  region: 'Default — no local adjustment',
  offset: 'GMT+0',
};

export interface TimezonePickerProps {
  /** Current IANA zone id, or '' for the UTC default. */
  value: string;
  onChange: (tz: string) => void;
}

export function TimezonePicker({ value, onChange }: TimezonePickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  // IANA list is client-only state so SSR output stays deterministic.
  const [allZones, setAllZones] = useState<string[]>([]);
  useEffect(() => {
    try {
      setAllZones(Intl.supportedValuesOf('timeZone'));
    } catch {
      setAllZones([]);
    }
  }, []);

  // System zone floats to the top of the Common group.
  const systemZone = useMemo(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone ?? '';
    } catch {
      return '';
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    function handleClick(evt: MouseEvent) {
      if (!containerRef.current) return;
      if (!containerRef.current.contains(evt.target as Node)) setOpen(false);
    }
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [open]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
      // Focus after the panel mounts.
      requestAnimationFrame(() => searchRef.current?.focus());
    }
  }, [open]);

  const q = query.trim().toLowerCase();

  const groups = useMemo((): { label: string; options: ZoneOption[] }[] => {
    if (q) {
      const matches = allZones
        .filter((tz) => tz.toLowerCase().replace(/_/g, ' ').includes(q))
        .slice(0, 50)
        .map(toOption);
      if ('utc'.includes(q)) matches.unshift(UTC_OPTION);
      return [{ label: 'Results', options: matches }];
    }
    const common = [
      UTC_OPTION,
      ...(systemZone && allZones.includes(systemZone) ? [toOption(systemZone)] : []),
      ...COMMON_ZONES.filter((tz) => tz !== systemZone && allZones.includes(tz)).map(toOption),
    ];
    // The selected value should always be findable in the resting view.
    if (value && !common.some((o) => o.value === value) && allZones.includes(value)) {
      common.splice(1, 0, toOption(value));
    }
    return [
      { label: 'Common', options: common },
      {
        label: 'All timezones',
        options: allZones.map(toOption),
      },
    ];
  }, [q, allZones, systemZone, value]);

  const flat = useMemo(() => groups.flatMap((g) => g.options), [groups]);

  const handleSelect = useCallback(
    (tz: string) => {
      onChange(tz);
      setOpen(false);
    },
    [onChange],
  );

  const handleKeyDown = useCallback(
    (evt: React.KeyboardEvent) => {
      if (evt.key === 'Escape') {
        evt.preventDefault();
        setOpen(false);
        return;
      }
      if (evt.key === 'ArrowDown' || evt.key === 'ArrowUp') {
        evt.preventDefault();
        setActiveIndex((i) => {
          const next = evt.key === 'ArrowDown' ? i + 1 : i - 1;
          const clamped = Math.max(0, Math.min(flat.length - 1, next));
          listRef.current
            ?.querySelector(`[data-tz-index="${clamped}"]`)
            ?.scrollIntoView({ block: 'nearest' });
          return clamped;
        });
        return;
      }
      if (evt.key === 'Enter') {
        evt.preventDefault();
        const active = flat[activeIndex];
        if (active) handleSelect(active.value);
      }
    },
    [flat, activeIndex, handleSelect],
  );

  const selected = value ? toOption(value) : UTC_OPTION;
  let flatIndex = -1;

  return (
    <div ref={containerRef} className="relative w-[260px]" onKeyDown={handleKeyDown}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label="Timezone"
        data-testid="timezone-picker-trigger"
        className="w-full flex items-center justify-between gap-3 px-3 py-[7px] text-left bg-orion-bg-secondary border border-orion-border rounded-6 hover:border-orion-gold/40 hover:bg-orion-gold/[0.04] transition-colors duration-100 cursor-pointer"
      >
        <span className="min-w-0 flex-1 flex items-baseline gap-2">
          <span className="text-[12.5px] text-orion-fg truncate">{selected.city}</span>
          <span className="text-[11px] text-orion-fg-muted tabular-nums shrink-0">
            {selected.offset}
          </span>
        </span>
        <ChevronDown
          className={cn(
            'w-3.5 h-3.5 text-orion-fg-muted shrink-0 transition-transform duration-200',
            open && 'rotate-180',
          )}
        />
      </button>

      {open && (
        <div
          role="listbox"
          data-testid="timezone-picker-listbox"
          className="absolute right-0 z-20 mt-1 w-[300px] bg-orion-surface border border-orion-border rounded-card shadow-lg overflow-hidden"
        >
          <div className="flex items-center gap-2 px-3 py-2.5 border-b border-orion-border">
            <Search className="w-3.5 h-3.5 text-orion-fg-muted shrink-0" />
            <input
              ref={searchRef}
              type="text"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActiveIndex(0);
              }}
              placeholder="Search city or region…"
              aria-label="Search timezones"
              data-testid="timezone-picker-search"
              className="flex-1 min-w-0 bg-transparent text-[12.5px] text-orion-fg placeholder:text-orion-fg-muted/50 focus:outline-hidden"
            />
          </div>

          <div ref={listRef} className="max-h-[320px] overflow-y-auto py-1">
            {flat.length === 0 && (
              <p className="px-3 py-4 text-[12px] text-orion-fg-muted">No timezones match.</p>
            )}
            {groups.map((group) => {
              if (group.options.length === 0) return null;
              return (
                <div key={group.label}>
                  <div className="px-3 pt-2.5 pb-1">
                    <span className="text-[10px] uppercase tracking-[0.14em] font-semibold text-orion-fg-faint">
                      {group.label}
                    </span>
                  </div>
                  {group.options.map((option) => {
                    flatIndex += 1;
                    const index = flatIndex;
                    const isSelected = option.value === value || (!option.value && !value);
                    const isActive = index === activeIndex;
                    // Group-scoped testid — a zone can appear in both Common
                    // and All timezones.
                    const groupSlug = group.label.split(' ')[0].toLowerCase();
                    return (
                      <button
                        key={`${group.label}-${option.value || 'utc'}`}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        data-tz-index={index}
                        data-testid={`timezone-option-${groupSlug}-${option.value || 'utc'}`}
                        onClick={() => handleSelect(option.value)}
                        onMouseMove={() => setActiveIndex(index)}
                        className={cn(
                          'w-full flex items-baseline gap-3 px-3 py-[7px] text-left transition-colors duration-100',
                          isActive && 'bg-orion-gold/[0.04]',
                          isSelected && 'bg-orion-gold/10',
                        )}
                      >
                        <span className="flex-1 min-w-0">
                          <span
                            className={cn(
                              'block text-[12.5px] truncate',
                              isSelected ? 'text-orion-gold font-medium' : 'text-orion-fg',
                            )}
                          >
                            {option.city}
                          </span>
                          {option.region && (
                            <span className="block text-[11px] text-orion-fg-subtle truncate">
                              {option.region}
                            </span>
                          )}
                        </span>
                        <span className="text-[11px] text-orion-fg-muted tabular-nums shrink-0">
                          {option.offset}
                        </span>
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
