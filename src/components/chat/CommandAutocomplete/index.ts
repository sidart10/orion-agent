/**
 * CommandAutocomplete Component Barrel Export
 * Epic A5: Slash Commands
 *
 * Re-exports all public types and components.
 */

// Types
export type {
  CommandInfo,
  UseCommandAutocompleteResult,
  CommandAutocompleteProps,
  CommandAutocompleteItemProps,
  PaletteState,
  PaletteBrowseItem,
} from './types'

// Components
export { CommandAutocomplete } from './CommandAutocomplete'
export { CommandAutocompleteItem } from './CommandAutocompleteItem'
export { CommandChip } from './CommandChip'
export { PaletteContainer } from './PaletteContainer'
export { PaletteCategoryColumn } from './PaletteCategoryColumn'
export { PaletteContentColumn } from './PaletteContentColumn'
export { PaletteFilterList } from './PaletteFilterList'
