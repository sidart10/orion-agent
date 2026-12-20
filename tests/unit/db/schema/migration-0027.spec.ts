/**
 * Tests for Migration 0027: service_catalog + connection_cache + account_cache tables
 *
 * Phase 1: SQLite Service Cache
 *
 * Verifies migration constants and apply function exist in runner.ts.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

const RUNNER_PATH = path.resolve(__dirname, '../../../../src/db/migrations/runner.ts');

describe('Migration 0027: service_catalog + connection_cache + account_cache', () => {
  let runnerContent: string;

  beforeAll(() => {
    runnerContent = fs.readFileSync(RUNNER_PATH, 'utf-8');
  });

  it('has migration SQL constant for CREATE TABLE service_catalog', () => {
    expect(runnerContent).toContain('CREATE TABLE IF NOT EXISTS service_catalog');
  });

  it('has migration SQL constant for CREATE TABLE connection_cache', () => {
    expect(runnerContent).toContain('CREATE TABLE IF NOT EXISTS connection_cache');
  });

  it('has migration SQL constant for CREATE TABLE account_cache', () => {
    expect(runnerContent).toContain('CREATE TABLE IF NOT EXISTS account_cache');
  });

  it('creates all 13 service_catalog columns in the DDL', () => {
    const columns = [
      'slug',
      'display_name',
      'description',
      'iconify_icon',
      'fallback_icon',
      'category',
      'auth_type',
      'is_available',
      'sort_order',
      'logo_url',
      'catalog_version',
      'created_at',
      'updated_at',
    ];
    for (const col of columns) {
      expect(runnerContent).toContain(col);
    }
  });

  it('creates all 7 connection_cache columns in the DDL', () => {
    const columns = [
      'is_connected',
      'status',
      'account_alias',
      'is_disabled',
      'fetched_at',
      'raw_json',
    ];
    for (const col of columns) {
      expect(runnerContent).toContain(col);
    }
  });

  it('creates all 10 account_cache columns in the DDL', () => {
    const columns = [
      'toolkit',
      'status_reason',
      'composio_created_at',
      'composio_updated_at',
    ];
    for (const col of columns) {
      expect(runnerContent).toContain(col);
    }
  });

  it('creates 5 indexes', () => {
    const indexes = [
      'idx_connection_cache_status',
      'idx_account_cache_toolkit',
      'idx_account_cache_status',
      'idx_service_catalog_category',
      'idx_service_catalog_available',
    ];
    for (const idx of indexes) {
      expect(runnerContent).toContain(idx);
    }
  });

  it('defines applyMigration0027 function', () => {
    expect(runnerContent).toContain('applyMigration0027');
  });

  it('calls applyMigration0027 in applyMigrations function', () => {
    const applyMigrationsBody = runnerContent.slice(
      runnerContent.indexOf('export async function applyMigrations')
    );
    expect(applyMigrationsBody).toContain('applyMigration0027');
  });

  it('stamps version 27 in schema_migrations', () => {
    expect(runnerContent).toContain('VALUES (27');
  });

  it('does NOT contain seed data in migration SQL', () => {
    // Pre-mortem Tiger #4: seed data belongs in the reconciler, not the migration
    // Look for INSERT INTO service_catalog in migration constants (not the version stamp)
    const migrationSection = runnerContent.slice(
      runnerContent.indexOf('Migration 0027'),
      runnerContent.indexOf('applyMigration0027')
    );
    expect(migrationSection).not.toContain('INSERT INTO service_catalog');
    expect(migrationSection).not.toContain('INSERT INTO connection_cache');
    expect(migrationSection).not.toContain('INSERT INTO account_cache');
  });
});
