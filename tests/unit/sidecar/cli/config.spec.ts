/**
 * CLI Config Tests
 *
 * Tests the CLI configuration loading behavior:
 * - Reads JSON config from ORION_CLI_CONFIG path
 * - Exits with error when ORION_CLI_CONFIG is not set
 * - Exits with error when config file is missing
 * - Config is passed correctly to subcommands (verified via DB access)
 *
 * Strategy: subprocess execution — tests the full CLI binary invocation.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'child_process';
import { join } from 'path';
import {
  createTestDir,
  createTestDb,
  writeConfig,
  runCli,
  runCliJson,
  cleanupTestDir,
} from './helpers';

const PROJECT_ROOT = join(__dirname, '..', '..', '..', '..');
const CLI_PATH = join(PROJECT_ROOT, 'src-tauri', 'sidecar', 'cli', 'orion-cli.mjs');

let testDir: string;
let dbPath: string;
let configPath: string;

beforeAll(() => {
  testDir = createTestDir('config');
  dbPath = join(testDir, 'orion.db');

  createTestDb(dbPath, `
    INSERT INTO session_index VALUES ('si_cfg', 'conv_cfg', 'adhoc', 'Config Test', '2026-03-19T10:00:00Z', 1, 0, 0);
    INSERT INTO conversations VALUES ('conv_cfg', 'Config Session', NULL, NULL, 'adhoc', NULL, '2026-03-19T10:00:00Z', '2026-03-19T10:00:00Z', 0, NULL, 0, 0, '0.00');
  `);

  configPath = writeConfig(testDir, dbPath);
});

afterAll(() => {
  cleanupTestDir(testDir);
});

describe('orion CLI config', () => {
  it('exits with error when ORION_CLI_CONFIG env var is not set', () => {
    // Run CLI without ORION_CLI_CONFIG set — must be explicit about env
    // to ensure ORION_CLI_CONFIG is NOT inherited from parent
    try {
      const stdout = execFileSync('node', [CLI_PATH, 'session', 'list', '--json'], {
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          NODE_NO_WARNINGS: '1',
          // Explicitly NO ORION_CLI_CONFIG
        } as unknown as NodeJS.ProcessEnv,
        encoding: 'utf-8',
        timeout: 10000,
      });
      // If we get here, the CLI didn't exit — unexpected
      expect.unreachable('CLI should have exited with error');
    } catch (err: unknown) {
      const e = err as { stdout?: string; status?: number };
      expect(e.status).toBe(1);
      const parsed = JSON.parse((e.stdout || '').trim());
      expect(parsed.error).toContain('ORION_CLI_CONFIG not set');
    }
  });

  it('exits with error when config file does not exist', () => {
    const result = runCli(['session', 'list', '--json'], '/tmp/nonexistent-config-xyz.json');
    expect(result.code).toBe(1);
    const parsed = result.json as { error: string };
    expect(parsed.error).toContain('CLI config file not found');
  });

  it('reads config and connects to the database when config is valid', () => {
    const result = runCliJson(['session', 'list'], configPath);
    expect(result.code).toBe(0);
    // Should return an array (the session list)
    expect(Array.isArray(result.data)).toBe(true);
    const sessions = result.data as Array<{ id: string }>;
    expect(sessions.length).toBe(1);
    expect(sessions[0].id).toBe('si_cfg');
  });

  it('exits with error when config file contains invalid JSON', () => {
    const badConfigPath = join(testDir, 'bad-config.json');
    // Write invalid JSON
    const { writeFileSync } = require('fs');
    writeFileSync(badConfigPath, '{ not valid json !!!');

    const result = runCli(['session', 'list', '--json'], badConfigPath);
    expect(result.code).toBe(1);
    const parsed = result.json as { error: string };
    expect(parsed.error).toContain('Failed to read CLI config');
  });

  it('shows help text when no group is provided', () => {
    const result = runCli(['--help'], configPath);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Usage: orion');
    expect(result.stdout).toContain('session');
    expect(result.stdout).toContain('para');
    expect(result.stdout).toContain('cron');
  });

  it('exits with error for unknown command group', () => {
    const result = runCli(['bogus', '--json'], configPath);
    expect(result.code).toBe(1);
    const parsed = result.json as { error: string };
    expect(parsed.error).toContain('Unknown command group');
    expect(parsed.error).toContain('bogus');
  });
});
