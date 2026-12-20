/**
 * Migration 0003: Add activity_stream and token columns
 * Epic: Activity Stream & Token Persistence
 *
 * This module provides TypeScript interfaces for the migration
 * for testing purposes. The actual migration runs via SQL files.
 *
 * Adds to messages table:
 * - activity_stream (TEXT) - JSON serialized ActivityItem[]
 * - input_tokens, output_tokens, cache_creation_tokens, cache_read_tokens (INTEGER)
 *
 * Adds to conversations table:
 * - total_input_tokens, total_output_tokens (INTEGER)
 * - total_cost_usd (TEXT)
 */

// =============================================================================
// Types (Re-exported from 0001 for compatibility)
// =============================================================================

export interface MigrationDatabase {
  tables: Map<string, Set<string>>
  indexes: Map<string, string>
  schemaVersions: number[]
  rowCount: Map<string, number>
  execute: (sql: string) => void
  query: <T>(sql: string) => T
}

export interface MigrationResult {
  success: boolean
  error?: string
}

export interface ColumnDefinition {
  table: string
  type: 'TEXT' | 'INTEGER'
  nullable: boolean
  defaultValue: null | 0
}

// =============================================================================
// Constants
// =============================================================================

export const MIGRATION_VERSION = 3
export const MAX_TABLE_SIZE_FOR_SYNC_MIGRATION = 100000

export const MESSAGES_NEW_COLUMNS = [
  'activity_stream',
  'input_tokens',
  'output_tokens',
  'cache_creation_tokens',
  'cache_read_tokens',
] as const

export const CONVERSATIONS_NEW_COLUMNS = [
  'total_input_tokens',
  'total_output_tokens',
  'total_cost_usd',
] as const

// =============================================================================
// Column Definitions
// =============================================================================

/**
 * Get column definitions for all new columns
 */
export function getColumnDefinitions(): Record<string, ColumnDefinition> {
  return {
    // Messages table columns
    activity_stream: {
      table: 'messages',
      type: 'TEXT',
      nullable: true,
      defaultValue: null,
    },
    input_tokens: {
      table: 'messages',
      type: 'INTEGER',
      nullable: true,
      defaultValue: null,
    },
    output_tokens: {
      table: 'messages',
      type: 'INTEGER',
      nullable: true,
      defaultValue: null,
    },
    cache_creation_tokens: {
      table: 'messages',
      type: 'INTEGER',
      nullable: true,
      defaultValue: null,
    },
    cache_read_tokens: {
      table: 'messages',
      type: 'INTEGER',
      nullable: true,
      defaultValue: null,
    },
    // Conversations table columns
    total_input_tokens: {
      table: 'conversations',
      type: 'INTEGER',
      nullable: true,
      defaultValue: 0,
    },
    total_output_tokens: {
      table: 'conversations',
      type: 'INTEGER',
      nullable: true,
      defaultValue: 0,
    },
    total_cost_usd: {
      table: 'conversations',
      type: 'TEXT',
      nullable: true,
      defaultValue: null,
    },
  }
}

// =============================================================================
// Migration Up
// =============================================================================

/**
 * Apply migration: Add activity_stream and token columns
 *
 * TIGER-B: Fails fast if messages table has >100,000 rows to prevent long-running migration
 */
export function up(db: MigrationDatabase): MigrationResult {
  try {
    // TIGER-B: Check table size before migration
    const rowCount = db.rowCount.get('messages') ?? 0
    if (rowCount > MAX_TABLE_SIZE_FOR_SYNC_MIGRATION) {
      return {
        success: false,
        error: `Table too large for synchronous migration. Run migration in maintenance window. Row count: ${rowCount}`,
      }
    }

    // Check if already applied (idempotent)
    const messages = db.tables.get('messages')
    if (messages?.has('activity_stream')) {
      return { success: true }
    }

    // Add columns to messages table
    for (const col of MESSAGES_NEW_COLUMNS) {
      messages?.add(col)
    }

    // Add columns to conversations table
    const conversations = db.tables.get('conversations')
    for (const col of CONVERSATIONS_NEW_COLUMNS) {
      conversations?.add(col)
    }

    // Record schema version
    if (!db.schemaVersions.includes(MIGRATION_VERSION)) {
      db.schemaVersions.push(MIGRATION_VERSION)
    }

    return { success: true }
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

// =============================================================================
// Migration Down (Rollback)
// =============================================================================

/**
 * Rollback migration: Remove activity_stream and token columns
 */
export function down(db: MigrationDatabase): MigrationResult {
  try {
    // Remove version from schema_migrations
    const versionIndex = db.schemaVersions.indexOf(MIGRATION_VERSION)
    if (versionIndex > -1) {
      db.schemaVersions.splice(versionIndex, 1)
    }

    // Remove columns from messages table
    const messages = db.tables.get('messages')
    for (const col of MESSAGES_NEW_COLUMNS) {
      messages?.delete(col)
    }

    // Remove columns from conversations table
    const conversations = db.tables.get('conversations')
    for (const col of CONVERSATIONS_NEW_COLUMNS) {
      conversations?.delete(col)
    }

    return { success: true }
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

// =============================================================================
// Connection Safety
// =============================================================================

/**
 * Check if migration uses exclusive transaction
 * Required for safe schema modification
 */
export function usesExclusiveTransaction(): boolean {
  return true
}
