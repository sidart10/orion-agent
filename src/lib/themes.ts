/**
 * Orion Theme System
 *
 * 2 curated themes with oklch tokens and font pairing: Parchment (light,
 * default) and Obsidian (dark). The Midnight/Meadow/Dusk experiments were
 * removed 2026-07-06 (Sid's call — the offering is exactly the two defaults).
 * Themes are applied through the `data-orion-theme` attribute on `<html>`, set
 * by `applyThemeToDocument` below and by the pre-hydration script in
 * `src/app/layout.tsx`.
 * Gold accent, sharp corners, and Inter typography remain constant across all
 * themes (design lock 2026-07-04: Inter everywhere, no serif).
 *
 * localStorage key: 'orion-theme'
 */

/** Theme type: light or dark */
export type ThemeType = 'light' | 'dark';

/** Valid theme names */
export type ThemeName = 'parchment' | 'obsidian';

/** Theme definition */
export interface OrionThemeDefinition {
  /** Internal name (used as data attribute value) */
  name: ThemeName;
  /** Display label */
  label: string;
  /** Light or dark base */
  type: ThemeType;
  /** CSS font-family for body text */
  fontBody: string;
  /** CSS font-family for headings */
  fontHeading: string;
  /** Hex color for theme picker swatch preview */
  accentPreview: string;
}

/** localStorage key for theme persistence */
export const THEME_STORAGE_KEY = 'orion-theme';

/**
 * Parchment -- Default light theme
 * Warm cream, editorial luxury. Orion's signature identity.
 */
const parchment: OrionThemeDefinition = {
  name: 'parchment',
  label: 'Parchment',
  type: 'light',
  fontBody: "'Inter', system-ui, -apple-system, sans-serif",
  fontHeading: "'Inter', system-ui, -apple-system, sans-serif",
  accentPreview: '#FAF8F5',
};

/**
 * Obsidian -- Default dark theme
 * Neutral dark, editorial luxury. Orion's dark identity.
 */
const obsidian: OrionThemeDefinition = {
  name: 'obsidian',
  label: 'Obsidian',
  type: 'dark',
  fontBody: "'Inter', system-ui, -apple-system, sans-serif",
  fontHeading: "'Inter', system-ui, -apple-system, sans-serif",
  accentPreview: '#121212',
};

/** All available themes */
export const THEMES: OrionThemeDefinition[] = [parchment, obsidian];

/** Theme name to definition lookup */
const THEME_MAP = new Map<string, OrionThemeDefinition>(THEMES.map((t) => [t.name, t]));

/** Default themes for light and dark preference */
const DEFAULT_LIGHT: ThemeName = 'parchment';
const DEFAULT_DARK: ThemeName = 'obsidian';

/**
 * Get a theme definition by name.
 * Returns parchment if name is not found.
 */
export function getTheme(name: string): OrionThemeDefinition {
  return THEME_MAP.get(name) ?? parchment;
}

/**
 * Check if a string is a valid theme name.
 */
export function isValidThemeName(name: string): name is ThemeName {
  return THEME_MAP.has(name);
}

/**
 * Apply a named theme to the document.
 * Sets BOTH:
 *   1. data-orion-theme attribute for oklch CSS tokens
 *   2. light/dark class for Tailwind dark: utilities
 * Persists choice to localStorage.
 */
export function applyThemeToDocument(name: ThemeName, persist = false): void {
  if (typeof document === 'undefined') return;

  const theme = getTheme(name);
  const html = document.documentElement;

  // Set data attribute for CSS theme tokens
  html.setAttribute('data-orion-theme', theme.name);

  // Set light/dark class for Tailwind utilities
  html.classList.remove('light', 'dark');
  html.classList.add(theme.type);

  // Set font family overrides
  html.style.setProperty('--orion-font-sans', theme.fontBody);
  html.style.setProperty('--orion-font-serif', theme.fontHeading);

  if (persist) {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, name);
      // Also update the legacy key so themeStore stays coordinated
      localStorage.setItem('theme-preference', theme.type);
    } catch {
      // Ignore localStorage errors (e.g., private browsing)
    }
  }
}

export function applyTheme(name: ThemeName): void {
  applyThemeToDocument(name, true);
}

/**
 * Initialize theme on app startup.
 * Reads from localStorage, falls back to system preference detection.
 * Called before React hydration to prevent flash.
 */
export function initTheme(): ThemeName {
  if (typeof window === 'undefined') return DEFAULT_LIGHT;

  let themeName: ThemeName = DEFAULT_LIGHT;

  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    if (stored && isValidThemeName(stored)) {
      themeName = stored;
    } else {
      // Check legacy 'theme-preference' key for migration
      const legacyPref = localStorage.getItem('theme-preference');
      if (legacyPref === 'dark') {
        themeName = DEFAULT_DARK;
      } else if (legacyPref === 'light') {
        themeName = DEFAULT_LIGHT;
      } else if (legacyPref === 'system') {
        // Respect system preference
        const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
        themeName = prefersDark ? DEFAULT_DARK : DEFAULT_LIGHT;
      }
    }
  } catch {
    // Ignore localStorage errors
  }

  applyTheme(themeName);
  return themeName;
}

/**
 * Get the current active theme name from localStorage.
 */
export function getCurrentThemeName(): ThemeName {
  if (typeof window === 'undefined') return DEFAULT_LIGHT;

  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    if (stored && isValidThemeName(stored)) {
      return stored;
    }
  } catch {
    // Ignore
  }

  return DEFAULT_LIGHT;
}
