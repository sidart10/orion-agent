/**
 * Entity Column Parity Tests
 *
 * Phase 3.0 of PARA System Standardization: Schema Parity Verification.
 *
 * Ensures the Drizzle ORM schema definitions (TypeScript) match the column
 * names used by Rust handlers in para_invoke.rs. A mismatch causes silent
 * insert failures because SQLite INSERT with a wrong column name simply
 * errors at runtime.
 *
 * This test serves as a living reference: if a migration adds/removes a column,
 * update both the Drizzle schema AND these assertions.
 */
import { describe, it, expect } from 'vitest';
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core';

import {
  paraProjects,
  paraAreas,
  paraResources,
} from '@/db/schema/para';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Extract all DB-level column names from a Drizzle table definition.
 * Drizzle stores the SQL column name in `column.name` (the string passed to
 * `text('column_name')` or `integer('column_name')`).
 */
function getColumnNames(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  table: Record<string, any>
): string[] {
  const names: string[] = [];
  for (const [, value] of Object.entries(table)) {
    if (
      value &&
      typeof value === 'object' &&
      'name' in value &&
      typeof (value as SQLiteColumn).name === 'string' &&
      'columnType' in value
    ) {
      names.push((value as SQLiteColumn).name);
    }
  }
  return names.sort();
}

// ---------------------------------------------------------------------------
// para_projects
// ---------------------------------------------------------------------------

describe('para_projects column parity', () => {
  /**
   * These are the exact DB column names the Rust handler
   * (para_invoke.rs handle_upsert_entity "project" branch) writes to.
   * If this list diverges from the Drizzle schema, inserts will fail.
   */
  const EXPECTED_PROJECT_COLS = [
    'id',
    'name',
    'status',
    'priority',
    'deadline',
    'area_id',
    'path',
    'metadata',
    'created_at',
    'updated_at',
    'heartbeat_cadence',
    'description',
    'tags',
    'owner',
    'goal',
    'start_date',
    'estimated_completion',
    'progress',
    'kind',
    'external_path',
    'external_type',
    'file_mtime',
    'synced_at',
  ].sort();

  it('should have all expected columns defined in the Drizzle schema', () => {
    const actual = getColumnNames(paraProjects);
    for (const col of EXPECTED_PROJECT_COLS) {
      expect(actual, `missing column: ${col}`).toContain(col);
    }
  });

  it('should not have extra columns unknown to the expected set', () => {
    const actual = getColumnNames(paraProjects);
    for (const col of actual) {
      expect(EXPECTED_PROJECT_COLS, `unexpected column: ${col}`).toContain(col);
    }
  });

  it('should have exactly the expected column count', () => {
    const actual = getColumnNames(paraProjects);
    expect(actual.length).toBe(EXPECTED_PROJECT_COLS.length);
  });

  it('Rust INSERT columns should be a subset of Drizzle columns', () => {
    // These are the columns in the INSERT statement of handle_upsert_entity
    // for the "project" branch (para_invoke.rs lines 207-211).
    const rustInsertCols = [
      'id', 'name', 'status', 'path', 'description', 'metadata',
      'created_at', 'updated_at',
      'priority', 'deadline', 'area_id', 'owner', 'goal',
      'start_date', 'estimated_completion', 'progress', 'tags',
      'heartbeat_cadence',
    ].sort();

    const drizzleCols = getColumnNames(paraProjects);
    for (const col of rustInsertCols) {
      expect(drizzleCols, `Rust INSERT uses column "${col}" not in Drizzle schema`).toContain(col);
    }
  });

  it('Rust SELECT columns should be a subset of Drizzle columns', () => {
    // These are the columns in select_cols_for_type("project") (para_invoke.rs lines 35-38).
    const rustSelectCols = [
      'id', 'name', 'status', 'path', 'description', 'metadata',
      'created_at', 'updated_at',
      'priority', 'deadline', 'area_id', 'owner', 'goal',
      'start_date', 'estimated_completion', 'progress', 'tags',
      'heartbeat_cadence',
    ].sort();

    const drizzleCols = getColumnNames(paraProjects);
    for (const col of rustSelectCols) {
      expect(drizzleCols, `Rust SELECT uses column "${col}" not in Drizzle schema`).toContain(col);
    }
  });
});

// ---------------------------------------------------------------------------
// para_areas
// ---------------------------------------------------------------------------

describe('para_areas column parity', () => {
  const EXPECTED_AREA_COLS = [
    'id',
    'name',
    'status',
    'review_cadence',
    'path',
    'metadata',
    'created_at',
    'updated_at',
    'heartbeat_cadence',
    'description',
    'tags',
    'responsibility',
    'goals',
    'file_mtime',
    'synced_at',
  ].sort();

  it('should have all expected columns defined in the Drizzle schema', () => {
    const actual = getColumnNames(paraAreas);
    for (const col of EXPECTED_AREA_COLS) {
      expect(actual, `missing column: ${col}`).toContain(col);
    }
  });

  it('should not have extra columns unknown to the expected set', () => {
    const actual = getColumnNames(paraAreas);
    for (const col of actual) {
      expect(EXPECTED_AREA_COLS, `unexpected column: ${col}`).toContain(col);
    }
  });

  it('should have exactly the expected column count', () => {
    const actual = getColumnNames(paraAreas);
    expect(actual.length).toBe(EXPECTED_AREA_COLS.length);
  });

  it('Rust INSERT columns should be a subset of Drizzle columns', () => {
    // para_invoke.rs lines 228-231
    const rustInsertCols = [
      'id', 'name', 'status', 'path', 'description', 'metadata',
      'created_at', 'updated_at',
      'review_cadence', 'heartbeat_cadence', 'tags', 'responsibility', 'goals',
    ].sort();

    const drizzleCols = getColumnNames(paraAreas);
    for (const col of rustInsertCols) {
      expect(drizzleCols, `Rust INSERT uses column "${col}" not in Drizzle schema`).toContain(col);
    }
  });

  it('Rust SELECT columns should be a subset of Drizzle columns', () => {
    // para_invoke.rs lines 39-41
    const rustSelectCols = [
      'id', 'name', 'status', 'path', 'description', 'metadata',
      'created_at', 'updated_at',
      'review_cadence', 'heartbeat_cadence', 'tags', 'responsibility', 'goals',
    ].sort();

    const drizzleCols = getColumnNames(paraAreas);
    for (const col of rustSelectCols) {
      expect(drizzleCols, `Rust SELECT uses column "${col}" not in Drizzle schema`).toContain(col);
    }
  });
});

// ---------------------------------------------------------------------------
// para_resources
// ---------------------------------------------------------------------------

describe('para_resources column parity', () => {
  const EXPECTED_RESOURCE_COLS = [
    'id',
    'name',
    'status',
    'category',
    'path',
    'metadata',
    'created_at',
    'updated_at',
    'description',
    'tags',
    'type',
    'source_url',
    'file_mtime',
    'synced_at',
  ].sort();

  it('should have all expected columns defined in the Drizzle schema', () => {
    const actual = getColumnNames(paraResources);
    for (const col of EXPECTED_RESOURCE_COLS) {
      expect(actual, `missing column: ${col}`).toContain(col);
    }
  });

  it('should not have extra columns unknown to the expected set', () => {
    const actual = getColumnNames(paraResources);
    for (const col of actual) {
      expect(EXPECTED_RESOURCE_COLS, `unexpected column: ${col}`).toContain(col);
    }
  });

  it('should have exactly the expected column count', () => {
    const actual = getColumnNames(paraResources);
    expect(actual.length).toBe(EXPECTED_RESOURCE_COLS.length);
  });

  it('Rust INSERT columns should be a subset of Drizzle columns', () => {
    // para_invoke.rs lines 246-249
    const rustInsertCols = [
      'id', 'name', 'status', 'path', 'description', 'metadata',
      'created_at', 'updated_at',
      'category', 'tags', 'type', 'source_url',
    ].sort();

    const drizzleCols = getColumnNames(paraResources);
    for (const col of rustInsertCols) {
      expect(drizzleCols, `Rust INSERT uses column "${col}" not in Drizzle schema`).toContain(col);
    }
  });

  it('Rust SELECT columns should be a subset of Drizzle columns', () => {
    // para_invoke.rs lines 43-45
    const rustSelectCols = [
      'id', 'name', 'status', 'path', 'description', 'metadata',
      'created_at', 'updated_at',
      'category', 'tags', 'type', 'source_url',
    ].sort();

    const drizzleCols = getColumnNames(paraResources);
    for (const col of rustSelectCols) {
      expect(drizzleCols, `Rust SELECT uses column "${col}" not in Drizzle schema`).toContain(col);
    }
  });
});

// ---------------------------------------------------------------------------
// Cross-table consistency
// ---------------------------------------------------------------------------

describe('cross-table column consistency', () => {
  it('all three entity tables should share the base PARA columns', () => {
    const baseCols = ['id', 'name', 'status', 'path', 'metadata', 'created_at', 'updated_at', 'description', 'tags'];

    const projectCols = getColumnNames(paraProjects);
    const areaCols = getColumnNames(paraAreas);
    const resourceCols = getColumnNames(paraResources);

    for (const col of baseCols) {
      expect(projectCols, `para_projects missing base column: ${col}`).toContain(col);
      expect(areaCols, `para_areas missing base column: ${col}`).toContain(col);
      expect(resourceCols, `para_resources missing base column: ${col}`).toContain(col);
    }
  });

  it('all three entity tables should have sync columns (migration 0004)', () => {
    const syncCols = ['file_mtime', 'synced_at'];

    const projectCols = getColumnNames(paraProjects);
    const areaCols = getColumnNames(paraAreas);
    const resourceCols = getColumnNames(paraResources);

    for (const col of syncCols) {
      expect(projectCols, `para_projects missing sync column: ${col}`).toContain(col);
      expect(areaCols, `para_areas missing sync column: ${col}`).toContain(col);
      expect(resourceCols, `para_resources missing sync column: ${col}`).toContain(col);
    }
  });
});
