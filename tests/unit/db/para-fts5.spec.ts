/**
 * PARA FTS5 Full-Text Search Tests
 *
 * TDD RED Phase - Tests for SQLite FTS5 virtual table for full-text search
 * across all PARA entities (projects, areas, resources, inbox, contacts).
 *
 * Phase 1.4 of PARA Filesystem Architecture implementation.
 *
 * These tests verify:
 * 1. Migration creates FTS5 virtual table with correct structure
 * 2. Triggers are created for insert/update/delete on every PARA table
 * 3. Migration rollback
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// =============================================================================
// Module Imports (WILL FAIL - modules don't exist yet)
// =============================================================================

// Migration module (doesn't exist yet)
import {
  up,
  down,
  MIGRATION_VERSION,
  FTS5_TABLE_NAME,
  FTS5_COLUMNS,
  INDEXED_TABLES,
  type Fts5MigrationDatabase,
} from '@/db/migrations/0007_add_para_fts5';


// =============================================================================
// Test Types
// =============================================================================

interface MockFts5Entry {
  entity_type: string;
  entity_id: string;
  name: string;
  content: string;
  tags: string;
}

// =============================================================================
// Mock Database Utilities
// =============================================================================

function createMockDatabase(): Fts5MigrationDatabase {
  const fts5Entries: MockFts5Entry[] = [];
  const virtualTables = new Set<string>();
  const triggers = new Map<string, string[]>();

  return {
    tables: new Map([
      ['para_projects', new Set(['id', 'name', 'status', 'priority', 'deadline', 'area_id', 'path', 'metadata', 'created_at', 'updated_at', 'file_mtime', 'synced_at'])],
      ['para_areas', new Set(['id', 'name', 'status', 'review_cadence', 'path', 'metadata', 'created_at', 'updated_at', 'file_mtime', 'synced_at'])],
      ['para_resources', new Set(['id', 'name', 'status', 'category', 'path', 'metadata', 'created_at', 'updated_at', 'file_mtime', 'synced_at'])],
      ['para_contacts', new Set(['id', 'name', 'type', 'email', 'relationship', 'path', 'metadata', 'created_at', 'updated_at', 'file_mtime', 'synced_at'])],
      ['para_inbox_items', new Set(['id', 'type', 'source', 'priority_score', 'processed', 'path', 'metadata', 'created_at', 'updated_at', 'file_mtime', 'synced_at'])],
      ['schema_migrations', new Set(['version', 'applied_at'])],
    ]),
    virtualTables,
    triggers,
    fts5Entries,
    schemaVersions: [1, 2, 3, 4, 5, 6], // Previous migrations applied
    execute: vi.fn(),
    query: vi.fn(),
    hasVirtualTable: (name: string) => virtualTables.has(name),
    hasTrigger: (name: string) => triggers.has(name),
    getFts5Entries: () => fts5Entries,
  };
}

// =============================================================================
// Migration Constants Tests
// =============================================================================

describe('Migration 0007 Constants', () => {
  it('exports MIGRATION_VERSION as 7', () => {
    expect(MIGRATION_VERSION).toBe(7);
  });

  it('exports FTS5_TABLE_NAME as para_fts5', () => {
    expect(FTS5_TABLE_NAME).toBe('para_fts5');
  });

  it('exports FTS5_COLUMNS with correct columns', () => {
    expect(FTS5_COLUMNS).toEqual([
      'entity_type',
      'entity_id',
      'name',
      'content',
      'tags',
    ]);
  });

  it('exports INDEXED_TABLES with all PARA tables', () => {
    expect(INDEXED_TABLES).toEqual([
      'para_projects',
      'para_areas',
      'para_resources',
      'para_contacts',
      'para_inbox_items',
    ]);
  });
});

// =============================================================================
// Migration Tests - Virtual Table Creation
// =============================================================================

describe('PARA FTS5 Full-Text Search', () => {
  describe('Migration', () => {
    let db: Fts5MigrationDatabase;

    beforeEach(() => {
      db = createMockDatabase();
    });

    it('should create para_fts5 virtual table', () => {
      expect(db.hasVirtualTable('para_fts5')).toBe(false);

      const result = up(db);

      expect(result.success).toBe(true);
      expect(db.hasVirtualTable('para_fts5')).toBe(true);
    });

    it('should have correct columns: entity_type, entity_id, name, content, tags', () => {
      const result = up(db);

      expect(result.success).toBe(true);
      // Verify the FTS5 table was created with correct column structure
      expect(result.columns).toEqual([
        'entity_type',
        'entity_id',
        'name',
        'content',
        'tags',
      ]);
    });

    it('should create FTS5 table with content="" option (contentless)', () => {
      const result = up(db);

      expect(result.success).toBe(true);
      // FTS5 contentless tables store only the index, not original text
      expect(result.options).toContain('content=""');
    });

    it('should use porter tokenizer for stemming', () => {
      const result = up(db);

      expect(result.success).toBe(true);
      expect(result.options).toContain('tokenize="porter"');
    });

    it('should add version 7 to schema_migrations', () => {
      expect(db.schemaVersions.includes(7)).toBe(false);

      const result = up(db);

      expect(result.success).toBe(true);
      expect(db.schemaVersions.includes(7)).toBe(true);
    });
  });

  // =============================================================================
  // Migration Tests - Trigger Creation
  // =============================================================================

  describe('Migration - Triggers', () => {
    let db: Fts5MigrationDatabase;

    beforeEach(() => {
      db = createMockDatabase();
    });

    it('should create INSERT trigger for para_projects', () => {
      const result = up(db);

      expect(result.success).toBe(true);
      expect(db.hasTrigger('para_projects_fts5_insert')).toBe(true);
    });

    it('should create UPDATE trigger for para_projects', () => {
      const result = up(db);

      expect(result.success).toBe(true);
      expect(db.hasTrigger('para_projects_fts5_update')).toBe(true);
    });

    it('should create DELETE trigger for para_projects', () => {
      const result = up(db);

      expect(result.success).toBe(true);
      expect(db.hasTrigger('para_projects_fts5_delete')).toBe(true);
    });

    it('should create triggers for all PARA tables', () => {
      const result = up(db);

      expect(result.success).toBe(true);

      const tables = ['para_projects', 'para_areas', 'para_resources', 'para_contacts', 'para_inbox_items'];
      const operations = ['insert', 'update', 'delete'];

      for (const table of tables) {
        for (const op of operations) {
          expect(db.hasTrigger(`${table}_fts5_${op}`)).toBe(true);
        }
      }
    });
  });

  // =============================================================================
  // Migration Rollback Tests
  // =============================================================================

  describe('Migration Down (Rollback)', () => {
    let db: Fts5MigrationDatabase;

    beforeEach(() => {
      db = createMockDatabase();
      up(db);
    });

    it('should drop para_fts5 virtual table', () => {
      expect(db.hasVirtualTable('para_fts5')).toBe(true);

      const result = down(db);

      expect(result.success).toBe(true);
      expect(db.hasVirtualTable('para_fts5')).toBe(false);
    });

    it('should drop all FTS5 triggers', () => {
      expect(db.hasTrigger('para_projects_fts5_insert')).toBe(true);

      const result = down(db);

      expect(result.success).toBe(true);

      const tables = ['para_projects', 'para_areas', 'para_resources', 'para_contacts', 'para_inbox_items'];
      const operations = ['insert', 'update', 'delete'];

      for (const table of tables) {
        for (const op of operations) {
          expect(db.hasTrigger(`${table}_fts5_${op}`)).toBe(false);
        }
      }
    });

    it('should remove version 7 from schema_migrations', () => {
      expect(db.schemaVersions.includes(7)).toBe(true);

      const result = down(db);

      expect(result.success).toBe(true);
      expect(db.schemaVersions.includes(7)).toBe(false);
    });

    it('should preserve earlier schema versions', () => {
      const result = down(db);

      expect(result.success).toBe(true);
      expect(db.schemaVersions.includes(6)).toBe(true);
      expect(db.schemaVersions.includes(5)).toBe(true);
    });
  });
});
