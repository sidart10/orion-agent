'use client';

/**
 * AppearanceSection — Settings → Appearance.
 *
 * Theme cards + the honest brand-locked accent card. Output Style was
 * REMOVED entirely (Sid, 2026-07-04) — the `output_style` pref and its
 * sidecar hook stay dormant, but Settings renders no control for it.
 * Density, body-text size, reduce-motion override, and the chat display
 * toggles are Phase 3 (no backing stores) and are NOT rendered.
 *
 * Theme cards render the real 2-theme curated system from lib/themes —
 * Parchment (light, default) + Obsidian (dark); Midnight/Meadow/Dusk were
 * removed 2026-07-06 (mockup shows Light/Dark/System — the mockup is layout
 * authority, never data authority; Orion ships curated themes, not a
 * 3-mode switch).
 */

import { useState, useEffect, useCallback } from 'react';
import { Lock } from 'lucide-react';
import { THEMES, getCurrentThemeName, type ThemeName } from '@/lib/themes';
import { useThemeStore } from '@/stores/themeStore';
import { SettingsSectionHeader } from './SettingsSectionHeader';
import { cn } from '@/lib/utils';

// Short, honest descriptors sourced from the theme definitions in
// src/lib/themes.ts (each theme's doc comment).
const THEME_DESCRIPTIONS: Record<ThemeName, string> = {
  parchment: 'Warm cream, editorial luxury. Orion’s signature.',
  obsidian: 'Neutral dark, editorial luxury. Easier after dinner.',
};

function SectionHeading({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-baseline gap-3 mb-3.5">
      <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-orion-fg-subtle">
        {children}
      </span>
      <span className="flex-1 h-px bg-orion-border" />
    </div>
  );
}

/**
 * Mini app-skeleton preview tinted from the theme's real palette hint
 * (accentPreview = the theme's page background; bar tint derives from
 * whether the theme is light- or dark-based).
 */
function ThemePreview({ bg, isDark }: { bg: string; isDark: boolean }) {
  const bar = isDark ? 'rgba(232,230,227,0.35)' : 'rgba(26,26,26,0.30)';
  const heading = isDark ? 'rgba(232,230,227,0.9)' : 'rgba(26,26,26,0.9)';
  const panel = isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.04)';
  return (
    <div
      className="aspect-[16/10] rounded-4 overflow-hidden mb-3 grid grid-cols-[30%_70%] border border-orion-border"
      style={{ backgroundColor: bg }}
      aria-hidden="true"
    >
      <div className="p-1.5 flex flex-col gap-1" style={{ backgroundColor: panel }}>
        <span className="h-[5px] rounded-2" style={{ backgroundColor: 'rgba(212,175,55,0.55)' }} />
        <span className="h-[5px] rounded-2" style={{ backgroundColor: bar }} />
        <span className="h-[5px] rounded-2" style={{ backgroundColor: bar }} />
      </div>
      <div className="p-2 flex flex-col gap-1.5">
        <span className="h-[9px] w-[60%] rounded-2" style={{ backgroundColor: heading }} />
        <span className="h-[4px] w-[75%] rounded-2" style={{ backgroundColor: bar }} />
        <span className="h-[4px] w-[40%] rounded-2" style={{ backgroundColor: bar }} />
        <span
          className="h-6 mt-1 rounded-2 border border-orion-border"
          style={{ backgroundColor: panel }}
        />
      </div>
    </div>
  );
}

export function AppearanceSection() {
  const setTheme = useThemeStore((s) => s.setTheme);
  // Deterministic SSR default; the real persisted theme is read in the mount
  // effect (localStorage is client-only — reading it in the initializer
  // causes a hydration mismatch).
  const [activeTheme, setActiveTheme] = useState<ThemeName>('parchment');

  useEffect(() => {
    setActiveTheme(getCurrentThemeName());
  }, []);

  const handleThemeSelect = useCallback(
    (name: ThemeName) => {
      setActiveTheme(name);
      setTheme(name);
    },
    [setTheme],
  );

  return (
    <SettingsSectionHeader
      categoryLabel="Personal"
      title="Appearance"
      subtitle="How Orion looks. The accent is locked to Orion gold — it's the brand."
    >
      {/* ── Theme ── */}
      <SectionHeading>Theme</SectionHeading>
      <div
        className="grid grid-cols-2 gap-3.5 mb-9"
        role="radiogroup"
        aria-label="Theme selection"
        data-testid="theme-card-grid"
      >
        {THEMES.map((theme) => {
          const isActive = activeTheme === theme.name;
          return (
            <button
              key={theme.name}
              type="button"
              onClick={() => handleThemeSelect(theme.name)}
              role="radio"
              aria-checked={isActive}
              aria-label={`${theme.label} theme`}
              data-testid={`theme-card-${theme.name}`}
              className={cn(
                'text-left bg-orion-surface border rounded-card p-4 transition-colors cursor-pointer',
                isActive
                  ? 'border-orion-gold shadow-[0_0_0_1px_var(--orion-gold,#D4AF37)]'
                  : 'border-orion-border hover:border-orion-border-strong',
              )}
            >
              <ThemePreview bg={theme.accentPreview} isDark={theme.type === 'dark'} />
              <span className="flex items-center gap-2 text-[13px] font-medium text-orion-fg mb-0.5">
                <span
                  className={cn(
                    'relative w-3.5 h-3.5 shrink-0 rounded-dot border-[1.5px]',
                    isActive ? 'border-orion-gold' : 'border-orion-fg-subtle',
                  )}
                >
                  {isActive && <span className="absolute inset-[2px] rounded-dot bg-orion-gold" />}
                </span>
                {theme.label}
              </span>
              <span className="block text-[11.5px] text-orion-fg-subtle pl-[22px]">
                {THEME_DESCRIPTIONS[theme.name]}
              </span>
            </button>
          );
        })}
      </div>

      {/* ── Accent color (brand-locked, static) ── */}
      <SectionHeading>Accent color</SectionHeading>
      <div
        className="flex items-center gap-[18px] p-5 bg-orion-surface border border-orion-border rounded-card"
        data-testid="accent-locked-card"
      >
        <div
          className="relative w-14 h-14 shrink-0 rounded-card border border-orion-gold/40 shadow-[0_0_24px_rgba(212,175,55,0.15)]"
          style={{
            background: 'linear-gradient(135deg, #d4af37 0%, #f4cf57 50%, #b8932a 100%)',
          }}
        >
          <Lock className="absolute top-2 right-2 w-3.5 h-3.5 text-[#1A1A1A]" strokeWidth={2.2} />
        </div>
        <div className="flex-1 min-w-0">
          <div className="font-serif text-[18px] leading-[1.2] text-orion-fg mb-0.5">
            Orion gold
          </div>
          <div className="text-[11px] text-orion-fg-subtle mb-1.5 tabular-nums">#D4AF37</div>
          <div className="text-[11.5px] text-orion-fg-subtle leading-relaxed max-w-[380px]">
            The accent is locked. It&apos;s part of the brand and runs through everything — buttons,
            active states, the dot in the wordmark.
          </div>
        </div>
        <span className="shrink-0 text-[10px] font-semibold uppercase tracking-[0.04em] px-[9px] py-[3px] rounded-pill bg-orion-gold/[0.12] text-orion-gold border border-orion-gold/30">
          Brand-locked
        </span>
      </div>
    </SettingsSectionHeader>
  );
}
