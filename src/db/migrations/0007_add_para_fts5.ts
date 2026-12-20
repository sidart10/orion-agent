/**
 * Migration 0007: Add PARA FTS5 Full-Text Search
 * Phase 1.4 of PARA Filesystem Architecture implementation.
 *
 * This module provides TypeScript interfaces for the migration
 * for testing purposes. The actual migration runs via SQL files.
 *
 * Creates:
 * - para_fts5 virtual table (FTS5 contentless)
 * - Triggers on all PARA tables for automatic index updates
 */

// =============================================================================
// Types
// =============================================================================

export interface Fts5MigrationDatabase {
  tables: Map<string, Set<string>>;
  virtualTables: Set<string>;
  triggers: Map<string, string[]>;
  fts5Entries: Array<{
    entity_type: string;
    entity_id: string;
    name: string;
    content: string;
    tags: string;
  }>;
  schemaVersions: number[];
  execute: (sql: string) => void;
  query: <T>(sql: string) => T;
  hasVirtualTable: (name: string) => boolean;
  hasTrigger: (name: string) => boolean;
  getFts5Entries: () => Array<{
    entity_type: string;
    entity_id: string;
    name: string;
    content: string;
    tags: string;
  }>;
}

export interface MigrationResult {
  success: boolean;
  columns?: string[];
  options?: string[];
  error?: string;
}

// =============================================================================
// Constants
// =============================================================================

export const MIGRATION_VERSION = 7;

export const FTS5_TABLE_NAME = 'para_fts5';

export const FTS5_COLUMNS = [
  'entity_type',
  'entity_id',
  'name',
  'content',
  'tags',
] as const;

export const INDEXED_TABLES = [
  'para_projects',
  'para_areas',
  'para_resources',
  'para_contacts',
  'para_inbox_items',
] as const;

// =============================================================================
// Migration Up
// =============================================================================

/**
 * Apply migration: Create para_fts5 virtual table and triggers
 */
export function up(db: Fts5MigrationDatabase): MigrationResult {
  try {
    // Check if already applied (idempotent)
    if (db.hasVirtualTable(FTS5_TABLE_NAME)) {
      // Already applied, ensure version is recorded
      if (!db.schemaVersions.includes(MIGRATION_VERSION)) {
        db.schemaVersions.push(MIGRATION_VERSION);
      }
      return {
        success: true,
        columns: [...FTS5_COLUMNS],
        options: ['content=""', 'tokenize="porter"'],
      };
    }

    // Create FTS5 virtual table
    db.virtualTables.add(FTS5_TABLE_NAME);

    // Create triggers for each table
    const operations = ['insert', 'update', 'delete'] as const;
    for (const table of INDEXED_TABLES) {
      for (const op of operations) {
        const triggerName = `${table}_fts5_${op}`;
        const existing = db.triggers.get(triggerName) || [];
        existing.push(table);
        db.triggers.set(triggerName, existing);
      }
    }

    // Record schema version
    if (!db.schemaVersions.includes(MIGRATION_VERSION)) {
      db.schemaVersions.push(MIGRATION_VERSION);
    }

    return {
      success: true,
      columns: [...FTS5_COLUMNS],
      options: ['content=""', 'tokenize="porter"'],
    };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

// =============================================================================
// Migration Down (Rollback)
// =============================================================================

/**
 * Rollback migration: Drop para_fts5 virtual table and triggers
 */
export function down(db: Fts5MigrationDatabase): MigrationResult {
  try {
    // Remove triggers
    const operations = ['insert', 'update', 'delete'] as const;
    for (const table of INDEXED_TABLES) {
      for (const op of operations) {
        const triggerName = `${table}_fts5_${op}`;
        db.triggers.delete(triggerName);
      }
    }

    // Remove virtual table
    db.virtualTables.delete(FTS5_TABLE_NAME);

    // Remove version from schema_migrations
    const versionIndex = db.schemaVersions.indexOf(MIGRATION_VERSION);
    if (versionIndex > -1) {
      db.schemaVersions.splice(versionIndex, 1);
    }

    return { success: true };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : String(error),
    };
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
  return true;
}
