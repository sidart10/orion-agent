import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { join } from 'path';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import {
  cleanupTestDir,
  createTestDb,
  createTestDir,
  runCliJson,
  writeConfig,
} from '../helpers';

let testDir: string;
let configPath: string;

beforeAll(() => {
  testDir = createTestDir('para-index');
  const dbPath = join(testDir, 'orion.db');
  createTestDb(dbPath);
  configPath = writeConfig(testDir, dbPath);
  const bundle = join(testDir, 'vault', 'Resources', 'research');
  mkdirSync(join(bundle, 'session-logs'), { recursive: true });
  writeFileSync(
    join(bundle, 'index.md'),
    ['---', 'id: res_research', 'name: Research', '---', '# Research', '', 'User text.'].join('\n'),
  );
  writeFileSync(join(bundle, 'ga4.md'), '# GA4 Export\n\nSchema notes.');
  writeFileSync(join(bundle, 'session-logs', 'log.md'), 'transcript');
});

afterAll(() => cleanupTestDir(testDir));

describe('orion para index CLI', () => {
  it('doctor is read-only and reports session source exclusion', () => {
    const { data, code } = runCliJson(['para', 'index', 'doctor', '--path', 'Resources/research'], configPath);
    expect(code).toBe(0);
    const result = data as any;
    expect(result.readOnly).toBe(true);
    expect(result.reports).toHaveLength(1);
    expect(result.reports[0].status.sessionLogExclusion.excluded).toBe(true);
    expect(result.reports[0].counts.omittedFolders).toBeGreaterThanOrEqual(1);
  });

  it('propose validates a structured no-write proposal', () => {
    const indexPath = join(testDir, 'vault', 'Resources', 'research', 'index.md');
    const before = readFileSync(indexPath, 'utf-8');
    const { data, code } = runCliJson(
      ['para', 'index', 'propose', '--path', 'Resources/research'],
      configPath,
    );
    expect(code).toBe(0);
    const result = data as any;
    expect(result.readOnly).toBe(true);
    expect(result.validation.valid).toBe(true);
    expect(result.wouldChange.length).toBeGreaterThanOrEqual(1);
    expect(readFileSync(indexPath, 'utf-8')).toBe(before);
  });

  it('repair dry-run validates and reports changes without writing', () => {
    const indexPath = join(testDir, 'vault', 'Resources', 'research', 'index.md');
    const before = readFileSync(indexPath, 'utf-8');
    const { data, code } = runCliJson(
      ['para', 'index', 'repair', '--path', 'Resources/research', '--dry-run'],
      configPath,
    );
    expect(code).toBe(0);
    const result = data as any;
    expect(result.dryRun).toBe(true);
    expect(result.changes.length).toBeGreaterThanOrEqual(1);
    expect(result.written).toEqual([]);
    expect(readFileSync(indexPath, 'utf-8')).toBe(before);
  });

  it('repair write updates only managed content, saves a snapshot, and is idempotent', () => {
    const indexPath = join(testDir, 'vault', 'Resources', 'research', 'index.md');
    const { data, code } = runCliJson(
      ['para', 'index', 'repair', '--path', 'Resources/research', '--write'],
      configPath,
    );
    expect(code).toBe(0);
    const result = data as any;
    expect(result.dryRun).toBe(false);
    expect(result.written.length).toBe(1);
    expect(result.snapshotPath).toMatch(/res_research\.json$/);
    expect(existsSync(result.snapshotPath)).toBe(true);
    const afterFirst = readFileSync(indexPath, 'utf-8');
    expect(afterFirst).toContain('User text.');
    expect(afterFirst).toContain('<!-- orion:contents:start');

    const second = runCliJson(
      ['para', 'index', 'repair', '--path', 'Resources/research', '--write'],
      configPath,
    );
    expect(second.code).toBe(0);
    expect((second.data as any).changes).toEqual([]);
    expect((second.data as any).written).toEqual([]);
    expect(readFileSync(indexPath, 'utf-8')).toBe(afterFirst);
  });
});
