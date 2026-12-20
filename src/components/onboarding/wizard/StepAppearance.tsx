'use client';

import { useMemo, useState } from 'react';
import { Check } from 'lucide-react';
import { Button } from '@/components/ui';
import { THEMES, type ThemeName } from '@/lib/themes';
import { useThemeStore } from '@/stores/themeStore';
import { cn } from '@/lib/utils';
import type { WizardStepProps } from './types';

const THEME_DESCRIPTIONS: Record<string, string> = {
  parchment: 'Warm light',
  obsidian: 'Neutral dark',
};

export function StepAppearance({ state, onAdvance }: WizardStepProps) {
  const setTheme = useThemeStore((s) => s.setTheme);
  const themes = useMemo(() => THEMES.filter((theme) => theme.name === 'parchment' || theme.name === 'obsidian'), []);
  const [selected, setSelected] = useState<ThemeName>((state.theme_chosen as ThemeName | null) ?? 'obsidian');
  const [busy, setBusy] = useState(false);

  const choose = (name: ThemeName) => {
    setSelected(name);
    setTheme(name);
  };

  const submit = async () => {
    setBusy(true);
    try {
      setTheme(selected);
      await onAdvance({ theme_chosen: selected });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-7">
      <div className="space-y-3">
        <h2 className="text-3xl font-medium text-orion-fg">Choose how Orion looks</h2>
        <p className="text-sm leading-6 text-orion-fg-muted">
          Pick one of Orion's two default themes. The preview applies to the whole window.
        </p>
      </div>

      <div className="grid gap-3.5 md:grid-cols-2" role="radiogroup" aria-label="Theme selection">
        {themes.map((theme) => {
          const active = selected === theme.name;
          return (
            <button
              key={theme.name}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => choose(theme.name)}
              className={cn(
                'group overflow-hidden rounded-card border bg-orion-bg-secondary p-3 text-left transition-colors',
                active
                  ? 'border-orion-gold shadow-[0_0_0_1px_var(--orion-gold,#D4AF37)]'
                  : 'border-orion-border hover:border-orion-border-strong',
              )}
            >
              <div
                className="mb-3 h-28 rounded-6 border border-orion-border-muted"
                style={{ background: theme.accentPreview }}
              />
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-2 text-sm font-medium text-orion-fg">
                  <span
                    className={cn(
                      'flex h-5 w-5 items-center justify-center rounded-dot border transition-colors',
                      active ? 'border-orion-gold bg-orion-gold text-[#1A1A1A]' : 'border-orion-border text-transparent',
                    )}
                    aria-hidden="true"
                  >
                    <Check className="h-3 w-3" />
                  </span>
                  {theme.label}
                </span>
                <span className="text-xs text-orion-fg-muted">{THEME_DESCRIPTIONS[theme.name]}</span>
              </div>
            </button>
          );
        })}
      </div>

      <div className="flex justify-end">
        <Button type="button" className="rounded-card" onClick={() => void submit()} disabled={busy}>
          Continue
        </Button>
      </div>
    </div>
  );
}
