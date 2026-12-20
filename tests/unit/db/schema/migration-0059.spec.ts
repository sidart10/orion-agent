/**
 * Tests for Migration 0059: derived MCP servers index.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseLatestMigrationVersion } from '../../../helpers/migration-runner-source';

const RUNNER_PATH = path.resolve(__dirname, '../../../../src/db/migrations/runner.ts');
const UP_PATH = path.resolve(__dirname, '../../../../src/db/migrations/0059_mcp_servers_index_up.sql');
const DOWN_PATH = path.resolve(__dirname, '../../../../src/db/migrations/0059_mcp_servers_index_down.sql');

describe('Migration 0059: mcp_servers_index', () => {
  let runnerContent: string;
  let upContent: string;
  let downContent: string;

  beforeAll(() => {
    runnerContent = fs.readFileSync(RUNNER_PATH, 'utf-8');
    upContent = fs.readFileSync(UP_PATH, 'utf-8');
    downContent = fs.readFileSync(DOWN_PATH, 'utf-8');
  });

  it('creates the derived MCP servers index table and columns', () => {
    expect(runnerContent).toContain('CREATE TABLE IF NOT EXISTS mcp_servers_index');
    for (const column of [
      'slug',
      'source',
      'transport',
      'auth_class',
      'added_via',
      'added_at',
      'last_probe_at',
      'health_status',
      'health_reason',
      'auth_state',
      'last_successful_tools_at',
      'tool_count',
      'tools_json',
      'probe_error_code',
    ]) {
      expect(runnerContent).toContain(column);
      expect(upContent).toContain(column);
    }
  });

  it('adds indexes used by source, auth, transport, and health lookups', () => {
    for (const indexName of [
      'idx_mcp_servers_index_source',
      'idx_mcp_servers_index_transport',
      'idx_mcp_servers_index_auth',
      'idx_mcp_servers_index_health',
    ]) {
      expect(runnerContent).toContain(indexName);
      expect(upContent).toContain(indexName);
      expect(downContent).toContain(indexName);
    }
  });

  it('chains migration 0059 and bumps the latest version', () => {
    expect(runnerContent).toContain('export async function applyMigration0059');
    expect(parseLatestMigrationVersion(runnerContent)).toBeGreaterThanOrEqual(59);
    const applyMigrationsBody = runnerContent.slice(
      runnerContent.indexOf('export async function applyMigrations'),
    );
    expect(applyMigrationsBody).toContain('applyMigration0059');
    expect(runnerContent).toContain('VALUES (59');
  });

  it('keeps SQLite as a derived index, not a seed store', () => {
    const migrationSection = runnerContent.slice(
      runnerContent.indexOf('Migration 0059'),
      runnerContent.indexOf('export async function applyMigration0059'),
    );
    expect(migrationSection).not.toContain('INSERT INTO mcp_servers_index');
  });
});
