/**
 * AppearanceSection tests (settings-v3 Phase 1 — Appearance page).
 *
 * Covers: theme card grid (real 2-theme system — Parchment + Obsidian,
 * Midnight/Meadow/Dusk removed 2026-07-06), theme selection through
 * themeStore, the static brand-locked accent card, the ABSENCE of the
 * removed Output Style control (Sid, 2026-07-04), and the ABSENCE of
 * Phase-3 controls (density, text size, chat toggles) per the
 * never-render-unwired guardrail.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

const setThemeMock = vi.fn();
vi.mock('@/stores/themeStore', () => ({
  useThemeStore: (selector: (s: { setTheme: typeof setThemeMock }) => unknown) =>
    selector({ setTheme: setThemeMock }),
}));

import { AppearanceSection } from '@/components/settings/AppearanceSection';
import { THEMES } from '@/lib/themes';

describe('AppearanceSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it('renders a card for every curated theme', () => {
    render(<AppearanceSection />);

    for (const theme of THEMES) {
      expect(screen.getByTestId(`theme-card-${theme.name}`)).toBeInTheDocument();
      expect(screen.getByText(theme.label)).toBeInTheDocument();
    }
  });

  it('clicking a theme card applies the theme via themeStore', () => {
    render(<AppearanceSection />);

    fireEvent.click(screen.getByTestId('theme-card-obsidian'));
    expect(setThemeMock).toHaveBeenCalledWith('obsidian');
    expect(screen.getByTestId('theme-card-obsidian')).toHaveAttribute('aria-checked', 'true');
  });

  it('offers exactly the two default themes (removed themes never render)', () => {
    render(<AppearanceSection />);

    expect(THEMES.map((t) => t.name)).toEqual(['parchment', 'obsidian']);
    for (const removed of ['midnight', 'meadow', 'dusk']) {
      expect(screen.queryByTestId(`theme-card-${removed}`)).not.toBeInTheDocument();
    }
  });

  it('does NOT render the removed Output Style control', () => {
    render(<AppearanceSection />);

    expect(screen.queryByText(/output style/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/learning mode/i)).not.toBeInTheDocument();
    expect(screen.queryByTestId('output-style-default')).not.toBeInTheDocument();
  });

  it('renders the brand-locked accent card (static, honest)', () => {
    render(<AppearanceSection />);

    const card = screen.getByTestId('accent-locked-card');
    expect(card).toBeInTheDocument();
    expect(screen.getByText('Orion gold')).toBeInTheDocument();
    expect(screen.getByText('#D4AF37')).toBeInTheDocument();
    expect(screen.getByText('Brand-locked')).toBeInTheDocument();
  });

  it('does NOT render Phase-3 controls (density, text size, chat toggles)', () => {
    render(<AppearanceSection />);

    expect(screen.queryByText(/density/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/body text size/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/reduce motion/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/compact session list/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/render markdown/i)).not.toBeInTheDocument();
  });
});
