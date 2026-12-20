/**
 * Slash Command Types
 *
 * Shared type definitions for slash commands across all layers:
 * - Database schema
 * - IPC layer
 * - UI components
 *
 * Epic A5.7: Slash Command Registry
 */

// =============================================================================
// Source Types
// =============================================================================

/**
 * Command source types for database persistence.
 *
 * - builtin: Ships with app (hardcoded, seeded by migration)
 * - sdk: Fallback `commandStore.upsertFromSdk` assigns when a command carries no source
 * - skill: Bundled skills (one per prompts/skills/<slug>/SKILL.md) and user skills from `listUserSkills()`
 * - command: Registry entries generated from prompts/commands/ (directory absent today)
 * - custom: User-created via settings UI (future)
 * - plugin: Contributed by installed plugins (Phase 4)
 */
export type CommandSourceDB = 'builtin' | 'sdk' | 'skill' | 'command' | 'custom' | 'plugin';

/**
 * Command source types for UI display.
 *
 * Extends CommandSourceDB with 'frontend' for commands that are
 * handled purely client-side before being persisted to the database.
 */
export type CommandSource = CommandSourceDB | 'frontend';

// =============================================================================
// UI Section Type (V3)
// =============================================================================

/**
 * UI grouping for slash command palette.
 * Maps from granular DB categories to display sections.
 *
 * - 'command': Built-in actions (/clear, /compact)
 * - 'skill': Skill-based commands (/plan, /brief, /compose, /digest, etc.)
 */
export type CommandSection = 'command' | 'skill'

// =============================================================================
// Category Types
// =============================================================================

/**
 * Command categories for grouping in autocomplete.
 * Validated at the TypeScript layer only — DB has no CHECK constraint
 * (removed in migration 0022 for scalability).
 * Add new categories freely here without needing a DB migration.
 */
export type CommandCategory =
  | 'conversation' // /clear, /compact
  | 'git' // /commit, /pr, /diff
  | 'testing' // /test, /coverage
  | 'navigation' // /cd, /open
  | 'settings' // /config, /model
  | 'help' // /help, /cost
  | 'custom' // User-defined commands
  // PARA categories (legacy — kept for DB compat with existing rows)
  | 'capture'
  | 'triage'
  | 'review'
  | 'search'
  // Skill categories (Palette wiring)
  | 'workflow' // /brief, /plan, /compose, /discovery, /create-automation, /digest
  | 'memory'
  | 'info'; // /help

// =============================================================================
// Palette Types (V4)
// =============================================================================

/** Top-level structural categories in the two-column palette */
export type PaletteCategory = 'agents' | 'skills' | 'commands' | 'plugins'

// =============================================================================
// Arrays for Runtime Validation
// =============================================================================

/**
 * Valid command source values (for DB)
 */
export const COMMAND_SOURCES_DB = ['builtin', 'sdk', 'skill', 'command', 'custom', 'plugin'] as const;

/**
 * Valid command source values (all)
 */
export const COMMAND_SOURCES = [...COMMAND_SOURCES_DB, 'frontend'] as const;

/**
 * Valid command category values
 */
export const COMMAND_CATEGORIES = [
  'conversation',
  'git',
  'testing',
  'navigation',
  'settings',
  'help',
  'custom',
  // PARA categories (Epic B1)
  'capture',
  'triage',
  'review',
  'search',
  // Skill categories (Palette wiring)
  'workflow',
  'memory',
  'info',
] as const;
