/**
 * CommandAutocomplete Types
 * Epic A5: Slash Commands
 *
 * Type definitions for command autocomplete functionality.
 * These types are created first as stubs for TDD.
 */

import type { CSSProperties } from 'react'
import type { CommandSource, PaletteCategory } from '@/types/commands'

// Re-export for convenience
export type { CommandSource, CommandCategory, PaletteCategory } from '@/types/commands'

/**
 * Information about a slash command for display in autocomplete.
 */
export interface CommandInfo {
  /** Command name including slash (e.g., '/clear') */
  name: string
  /** Human-readable description (e.g., 'Clear conversation history') */
  description: string
  /** Origin of the command */
  source: CommandSource
  /** Plugin namespace (only set when source === 'plugin') */
  namespace?: string
}

/**
 * Return type of useCommandAutocomplete hook.
 */
export interface UseCommandAutocompleteResult {
  /** Whether the autocomplete dropdown is open */
  isOpen: boolean
  /** Filtered list of matching commands */
  items: CommandInfo[]
  /** Currently selected item index */
  selectedIndex: number
  /** Set selected index directly (for mouse hover) */
  setSelectedIndex: (index: number) => void
  /** Move selection up (wraps at top) */
  navigateUp: () => void
  /** Move selection down (wraps at bottom) */
  navigateDown: () => void
  /** Select current item, returns command name or null if no items */
  selectCurrent: () => string | null
  /** Close the dropdown */
  close: () => void

  // ==========================================================================
  // V4 Palette Hierarchy Additions
  // ==========================================================================

  /** Palette display mode */
  mode: 'browse' | 'filter'
  /** Active top-level category */
  activeCategory: PaletteCategory
  /** Active sub-group (null = group list, string = drilled in) */
  activeGroup: string | null
  /** Which column has keyboard focus */
  focusColumn: 'left' | 'right'
  /** Selected index in left column */
  leftIndex: number
  /** Items visible in right column (browse mode) */
  browseItems: PaletteBrowseItem[]
  /** Navigate right (enter category / drill into group) */
  navigateRight: () => void
  /** Navigate back one level */
  navigateBack: () => void
  /** Set active category (for click) */
  setActiveCategory: (cat: PaletteCategory) => void
  /** Set active group (for click) */
  setActiveGroup: (group: string | null) => void
  /** Get breadcrumb string for a command */
  getBreadcrumb: (command: CommandInfo) => string
  /** Count of agents */
  agentCount: number
  /** Count of visible skills */
  skillCount: number
  /** Count of visible commands */
  commandCount: number
  /** Count of connected plugins */
  pluginCount: number
  /** Plugin pack list (always populated, for three-column layout) */
  pluginPacks: PaletteBrowseItem[]
  /** Whether plugin pack detail is currently loading */
  detailLoading: boolean
}

/**
 * Props for CommandAutocomplete container component.
 *
 * Phase 1 fix: CommandAutocomplete is now a pure rendering component.
 * All data comes from ChatInput via props (single useCommandAutocomplete instance).
 */
export interface CommandAutocompleteProps {
  /** Current input value (for search query highlighting) */
  inputValue: string
  /** Called when user selects a command */
  onSelect: (command: string) => void
  /** Called when dropdown should close (Escape, click outside) */
  onClose: () => void
  /** Whether the dropdown is currently visible */
  isOpen: boolean
  /** Filtered list of matching commands (from hook) */
  items: CommandInfo[]
  /** Currently selected item index (from hook) */
  selectedIndex: number
  /** Set selected index directly — for mouse hover (from hook) */
  setSelectedIndex: (index: number) => void
  /** Optional CSS class for positioning */
  className?: string
  /** Optional inline style for viewport-positioned overlays */
  style?: CSSProperties

  // ==========================================================================
  // V4 Palette Hierarchy Props (optional — when present, renders two-column)
  // ==========================================================================

  /** Palette display mode: 'browse' (two-column) or 'filter' (flat list) */
  mode?: 'browse' | 'filter'
  /** Active category in left column */
  activeCategory?: PaletteCategory
  /** Active sub-group (null = group list, string = drilled into group) */
  activeGroup?: string | null
  /** Which column has keyboard focus */
  focusColumn?: 'left' | 'right'
  /** Selected index in the left column */
  leftIndex?: number
  /** Items to display in the right column (browse mode) */
  browseItems?: PaletteBrowseItem[]
  /** Called when category is selected in left column */
  onCategorySelect?: (cat: PaletteCategory) => void
  /** Called when a group is clicked to drill in */
  onGroupClick?: (group: string) => void
  /** Called when breadcrumb back is clicked */
  onBreadcrumbBack?: () => void
  /** Called when mouse enters a browse item */
  onItemHover?: (index: number) => void
  /** Returns breadcrumb string for a command in filter mode */
  getBreadcrumb?: (command: CommandInfo) => string
  /** Count of agents for left column */
  agentCount?: number
  /** Count of skills for left column */
  skillCount?: number
  /** Count of commands for left column */
  commandCount?: number
  /** Count of plugins for left column */
  pluginCount?: number
  /** Plugin pack list for three-column layout */
  pluginPacks?: PaletteBrowseItem[]
  /** Whether plugin pack detail is currently loading */
  detailLoading?: boolean
  /**
   * Collision-aware height ceiling (px) measured by the anchor — clamps the
   * palette so it never extends past its clipping ancestor (ISS-20260612-002).
   */
  maxHeight?: number
}

/**
 * Props for individual command item in the dropdown.
 */
export interface CommandAutocompleteItemProps {
  /** Command information to display */
  command: CommandInfo
  /** Whether this item is currently selected */
  isSelected: boolean
  /** Called when item is clicked */
  onSelect: () => void
  /** Called when mouse enters item (for hover-to-select) */
  onHover: () => void
  /** Search query for match highlighting (optional) */
  searchQuery?: string
  /** Breadcrumb path prefix for filter mode (e.g., "Skills > Workflow") */
  breadcrumb?: string
}

// =============================================================================
// V4 Palette Hierarchy Types
// =============================================================================

/**
 * Internal state for the two-column hierarchical palette.
 */
export interface PaletteState {
  mode: 'browse' | 'filter'
  activeCategory: PaletteCategory
  activeGroup: string | null  // null = showing group list; string = drilled into group
  selectedIndex: number
}

/**
 * A single item in the palette's right column (browse mode) or filter list.
 */
export interface PaletteBrowseItem {
  type: 'category' | 'group' | 'command' | 'agent' | 'plugin'
  id: string
  label: string
  description?: string
  command?: CommandInfo       // only for type === 'command'
  agentSlug?: string          // only for type === 'agent'
  connectionId?: string       // only for type === 'plugin'
}
