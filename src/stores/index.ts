/**
 * Stores Barrel Export
 * Story 1.6: Canvas Column Placeholder
 * Story 1.11: Laptop Breakpoint
 * Story 1.14: Dark Mode - Manual Toggle
 */

export { useCanvasStore } from './canvasStore'
export type { CanvasStore } from './canvasStore'

export { useLayoutStore } from './layoutStore'
export type { LayoutStore } from './layoutStore'

export { useThemeStore, THEME_STORAGE_KEY } from './themeStore'
export type { ThemeStore, ThemePreference, ResolvedTheme } from './themeStore'

export { useConnectionStore } from './connectionStore'
export type { ConnectionState } from './connectionStore'

export { useSessionStore } from './sessionStore'
export type {
  SessionType,
  SessionMetadata,
  Session,
  ChatMessage,
} from './sessionStore'

export { useMarketplaceStore } from './marketplaceStore'
export type { MarketplaceStore, MarketplaceTab, DetailSection } from './marketplaceStore'

export { useCommandCenterStore } from './commandCenterStore'
export type { CommandCenterStore, PendingAskUser, AskUserOption } from './commandCenterStore'

export { useVaultStore } from './vaultStore'
