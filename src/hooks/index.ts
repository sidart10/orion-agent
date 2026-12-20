/**
 * Hooks - Barrel Export
 * Story 1.11: Laptop Breakpoint
 * Story 1.15: Global Keyboard Shortcuts
 * Story 1.16: Focus States
 * Story 1.17: Accessibility Components
 */

export { useMediaQuery, useBreakpoint } from './useMediaQuery'
export { useAnnounce, type AnnouncePriority } from './useAnnounce'
export {
  useKeyboardShortcuts,
  buildShortcutKey,
  isInputElement,
  formatShortcutForDisplay,
  isMac,
} from './useKeyboardShortcuts'
export type {
  ModifierKeys,
  ShortcutCategory,
  ShortcutConfig,
} from './useKeyboardShortcuts'
export { useFocusTrap } from './useFocusTrap'

// =============================================================================
// Chat & Streaming Hooks (Story 2.5/2.6)
// =============================================================================

// NOTE: useStreamingMachine and useChat were removed as dead code (2026-02-04)
// Active implementation: useStreamingMachineWrapper in AppShell.tsx
export {
  useStreamingMachineWrapper,
  type UseStreamingMachineReturn,
} from './useStreamingMachineWrapper'
// =============================================================================
// PARA Filesystem Hooks (Phase 0.5: Rust Wiring)
// =============================================================================

export { useParaSync } from './useParaSync'
export { useCopyState, type CopyState } from './useCopyState'

// =============================================================================
// MCP Server Hooks
// =============================================================================

export { useMCPConnectors, type UseMCPConnectorsReturn } from './useMCPConnectors'
