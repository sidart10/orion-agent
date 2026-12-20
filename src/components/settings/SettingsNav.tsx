'use client';

import { useMemo, useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { ArrowLeft, ArrowUpRight, Search } from 'lucide-react';
import { SETTINGS_SECTIONS, SETTINGS_GROUP_ORDER } from './settings-sections';
import { cn } from '@/lib/utils';

function useAppVersion() {
  const [version, setVersion] = useState('0.1.0');
  useEffect(() => {
    if (typeof window !== 'undefined' && '__TAURI__' in window) {
      import('@tauri-apps/api/app').then(({ getVersion }) =>
        getVersion()
          .then(setVersion)
          .catch(() => {}),
      );
    }
  }, []);
  return version;
}

interface SettingsNavProps {
  activeSection: string;
  onNavigate: (id: string) => void;
}

export function SettingsNav({ activeSection, onNavigate }: SettingsNavProps) {
  const version = useAppVersion();
  const [query, setQuery] = useState('');
  // Live-hub minimum (plan §6 PR-0a): when Settings opens on the landing hub
  // (no explicit #hash deep-link), focus the search so the first keystroke
  // finds a setting. Done in an effect (not an autoFocus attribute) so the
  // SSR and client markup stay identical — no hydration mismatch.
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!window.location.hash) searchRef.current?.focus();
  }, []);

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matched = SETTINGS_SECTIONS.filter((s) => !q || s.label.toLowerCase().includes(q));
    return SETTINGS_GROUP_ORDER.map((group) => ({
      group,
      items: matched.filter((s) => s.group === group),
    })).filter((g) => g.items.length > 0);
  }, [query]);

  return (
    <aside className="w-[240px] shrink-0 bg-orion-surface border-r border-orion-border sticky top-0 h-screen flex flex-col overflow-hidden">
      {/* Head — back affordance + Cardo title */}
      <div className="px-[22px] pt-6 pb-3.5">
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-[10px] uppercase tracking-[0.18em] text-orion-fg-faint hover:text-orion-gold transition-colors duration-150 mb-3"
        >
          <ArrowLeft className="w-3 h-3" />
          Orion
        </Link>
        <h1 className="font-serif text-[22px] leading-[1.15] text-orion-fg tracking-[-0.005em]">
          Settings
        </h1>
      </div>

      {/* Search */}
      <div className="mx-4 mb-3 flex items-center gap-2 px-2.5 py-[7px] bg-orion-bg-tertiary border border-orion-border">
        <Search className="w-[13px] h-[13px] shrink-0 text-orion-fg-subtle" />
        <input
          ref={searchRef}
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Find a setting…"
          aria-label="Find a setting"
          data-testid="settings-search"
          className="flex-1 bg-transparent border-none outline-none text-[11.5px] text-orion-fg placeholder:text-orion-fg-faint"
        />
      </div>

      {/* Grouped nav */}
      <nav
        className="flex-1 overflow-y-auto px-2 pb-4"
        role="navigation"
        aria-label="Settings navigation"
      >
        {groups.map(({ group, items }) => (
          <div key={group}>
            <div
              className="px-3 pt-3.5 pb-1 text-[9px] font-semibold uppercase tracking-[0.12em] text-orion-fg-faint"
              data-testid={`settings-group-${group}`}
            >
              {group}
            </div>
            {items.map((section) => {
              const isActive = section.id === activeSection;
              return (
                <button
                  key={section.id}
                  onClick={() => onNavigate(section.id)}
                  className={cn(
                    'w-full flex items-center text-left px-3 py-[7px] my-px text-[12.5px] transition-colors duration-150',
                    isActive
                      ? 'bg-orion-gold/[0.12] text-orion-gold font-medium'
                      : section.muted
                        ? 'text-orion-fg-faint hover:bg-orion-gold/[0.06] hover:text-orion-fg-subtle'
                        : 'text-orion-fg-muted hover:bg-orion-gold/[0.06] hover:text-orion-fg',
                  )}
                  aria-current={isActive ? 'page' : undefined}
                  data-testid={`settings-nav-${section.id}`}
                >
                  <span className="flex-1">{section.label}</span>
                  {section.redirect && (
                    <ArrowUpRight className="w-3 h-3 text-orion-fg-faint" aria-hidden="true" />
                  )}
                </button>
              );
            })}
          </div>
        ))}
        {groups.length === 0 && (
          <div className="px-3 pt-6 text-[11.5px] text-orion-fg-faint">
            No settings match “{query.trim()}”.
          </div>
        )}
      </nav>

      {/* Version footer */}
      <div className="px-[18px] py-3.5 border-t border-orion-border text-[10px] text-orion-fg-faint tabular-nums">
        Orion v{version}
      </div>
    </aside>
  );
}
