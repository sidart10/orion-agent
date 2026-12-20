/**
 * Theme Store
 * Story 1.14: Dark Mode - Manual Toggle
 * Theme System: 2 curated themes with oklch tokens
 *
 * Zustand store for managing theme preference state.
 * Now coordinates with the named theme system (parchment, obsidian).
 * The 'orion-theme' localStorage key is the primary source of truth.
 * The legacy 'theme-preference' key is kept in sync for backward compatibility.
 *
 * Persistence: localStorage (SQLite integration deferred to future story)
 */

import { create } from 'zustand'
import {
  type ThemeName,
  getTheme,
  applyTheme,
  THEMES,
} from '@/lib/themes'

/** Theme preference values (legacy: light/dark/system) */
export type ThemePreference = 'light' | 'dark' | 'system'

/** Resolved theme (actual visual theme applied) */
export type ResolvedTheme = 'light' | 'dark'

/** localStorage key for legacy theme preference cache */
export const THEME_STORAGE_KEY = 'theme-preference'

/**
 * Theme store state and actions interface
 */
export interface ThemeStore {
  /** User's theme preference: 'light' | 'dark' | 'system' (legacy) */
  preference: ThemePreference
  /** The actual theme being displayed (resolved from preference + system) */
  resolvedTheme: ResolvedTheme
  /** The active named theme */
  activeTheme: ThemeName
  /** Whether the theme has been initialized from storage */
  isInitialized: boolean

  /** Set the theme preference and persist to storage (legacy API) */
  setPreference: (pref: ThemePreference) => void
  /** Set a named theme (new API) */
  setTheme: (name: ThemeName) => void
  /** Initialize theme from localStorage on app start */
  initializeTheme: () => void
  /** Update resolved theme based on preference and system settings */
  updateResolvedTheme: () => void
}

/**
 * Get the system's preferred color scheme
 */
function getSystemTheme(): ResolvedTheme {
  if (typeof window === 'undefined') return 'light'
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

/**
 * Theme preference state store
 *
 * @example
 * ```tsx
 * // In a component
 * const { activeTheme, resolvedTheme, setTheme } = useThemeStore();
 *
 * // Set to the dark theme
 * setTheme('obsidian');
 *
 * // Check current theme
 * if (resolvedTheme === 'dark') {
 *   // render dark UI
 * }
 * ```
 */
export const useThemeStore = create<ThemeStore>((set, get) => ({
  preference: 'light',  // Default to light mode - Orion is designed light-first
  resolvedTheme: 'light',
  activeTheme: 'parchment' as ThemeName,
  isInitialized: false,

  setTheme: (name: ThemeName) => {
    const theme = getTheme(name)

    // Apply theme (sets data attribute, classList, font, localStorage)
    applyTheme(name)

    // Update store state
    set({
      activeTheme: name,
      preference: theme.type,
      resolvedTheme: theme.type,
    })
  },

  setPreference: (pref: ThemePreference) => {
    // Map legacy preference to named theme
    let themeName: ThemeName
    if (pref === 'dark') {
      themeName = 'obsidian'
    } else if (pref === 'light') {
      themeName = 'parchment'
    } else {
      // system: pick based on OS preference
      const systemPref = getSystemTheme()
      themeName = systemPref === 'dark' ? 'obsidian' : 'parchment'
    }

    // Delegate to setTheme
    get().setTheme(themeName)

    // Store the legacy preference for backward compat
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem(THEME_STORAGE_KEY, pref)
      } catch {
        // Ignore localStorage errors
      }
    }

    set({ preference: pref })
  },

  initializeTheme: () => {
    if (typeof window === 'undefined') {
      set({ isInitialized: true })
      return
    }

    // Read the named theme from localStorage (primary key: 'orion-theme')
    // Falls back to legacy 'theme-preference' key for migration
    let themeName: ThemeName
    try {
      const stored = localStorage.getItem('orion-theme')
      if (stored && THEMES.some(t => t.name === stored)) {
        themeName = stored as ThemeName
      } else {
        // Legacy migration: check old 'theme-preference' key
        const legacyPref = localStorage.getItem('theme-preference')
        if (legacyPref === 'dark') {
          themeName = 'obsidian'
        } else if (legacyPref === 'system') {
          const systemPref = typeof window !== 'undefined'
            && window.matchMedia('(prefers-color-scheme: dark)').matches
            ? 'dark' : 'light'
          themeName = systemPref === 'dark' ? 'obsidian' : 'parchment'
        } else {
          themeName = 'parchment'
        }
      }
    } catch {
      themeName = 'parchment'
    }

    const theme = getTheme(themeName)

    // Apply theme to DOM
    applyTheme(themeName)

    set({
      activeTheme: themeName,
      preference: theme.type,
      resolvedTheme: theme.type,
      isInitialized: true,
    })
  },

  updateResolvedTheme: () => {
    const { preference, activeTheme } = get()

    if (preference === 'system') {
      const systemPref = getSystemTheme()
      const themeName: ThemeName = systemPref === 'dark' ? 'obsidian' : 'parchment'
      applyTheme(themeName)
      set({ resolvedTheme: systemPref, activeTheme: themeName })
    } else {
      const theme = getTheme(activeTheme)
      set({ resolvedTheme: theme.type })
    }
  },
}))

// Expose store to window for E2E testing
if (typeof window !== 'undefined' && process.env.NODE_ENV === 'development') {
  window.__THEME_STORE__ = useThemeStore
}
