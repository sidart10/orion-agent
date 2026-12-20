import { mkdtemp, mkdir, readFile, rm, writeFile } from 'fs/promises';
import { join } from 'path';
import { tmpdir } from 'os';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';

let runner: any;
let tempRoot: string;

function makeStream() {
  let output = '';
  return {
    stream: {
      write(chunk: string) {
        output += chunk;
      },
    },
    output: () => output,
  };
}

async function writePack(packsDir: string, id: string) {
  const packDir = join(packsDir, id);
  await mkdir(join(packDir, 'fixtures'), { recursive: true });
  await mkdir(join(packDir, 'scenarios'), { recursive: true });
  await mkdir(join(packDir, 'graders'), { recursive: true });
  await writeFile(join(packDir, 'manifest.json'), `${JSON.stringify({
    id,
    name: `${id} pack`,
    owner: 'runtime',
    modes: ['ci', 'deterministic', 'model-matrix', 'live-canary'],
    requires: {
      sidecar: true,
      fixtureVault: true,
      network: false,
      realVault: false,
    },
    allowedModels: ['claude-default'],
    costClass: 'low',
    scenarios: [
      {
        id: 'smoke',
        name: 'Smoke',
        modes: ['ci', 'deterministic'],
      },
    ],
  }, null, 2)}\n`, 'utf-8');
}

async function readJsonl(path: string) {
  const raw = await readFile(path, 'utf-8');
  return raw.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

beforeEach(async () => {
  runner = await import('../../../../evals/release-gates/run.mjs');
  tempRoot = await mkdtemp(join(tmpdir(), 'release-gates-run-'));
});

afterEach(async () => {
  await rm(tempRoot, { recursive: true, force: true });
});

describe('release-gates runner dry run', () => {
  it('runs a dry run without API keys or hardcoded pack ids', async () => {
    const packsDir = join(tempRoot, 'packs');
    const reportsDir = join(tempRoot, 'reports');
    await writePack(packsDir, 'dynamic-pack');

    const stdout = makeStream();
    const stderr = makeStream();

    const exitCode = await runner.main({
      argv: ['--dry-run', '--pack', 'dynamic-pack', '--mode', 'ci', '--scenario', 'smoke'],
      packsDir,
      reportsDir,
      baseTempDir: tempRoot,
      stdout: stdout.stream,
      stderr: stderr.stream,
      runId: 'dry-run-test',
      now: () => new Date('2026-06-20T00:00:00.000Z'),
    });

    expect(exitCode).toBe(0);
    expect(stderr.output()).toBe('');
    expect(stdout.output()).toContain('Dry run: 1 scenario(s) in ci mode');
    expect(stdout.output()).toContain('dynamic-pack');
    expect(stdout.output()).toContain('smoke');

    const records = await readJsonl(join(reportsDir, 'dry-run-test.jsonl'));
    expect(records.map((record) => record.type)).toEqual([
      'runStart',
      'fixtureEnvironment',
      'scenarioResult',
      'summary',
    ]);
    expect(records[2]).toEqual(expect.objectContaining({
      status: 'skipped',
      reason: 'dry-run',
      packId: 'dynamic-pack',
      scenarioId: 'smoke',
    }));
  });

  it('writes a JSONL failure report for malformed packs', async () => {
    const packsDir = join(tempRoot, 'packs');
    const reportsDir = join(tempRoot, 'reports');
    const packDir = join(packsDir, 'bad');
    await mkdir(join(packDir, 'fixtures'), { recursive: true });
    await mkdir(join(packDir, 'scenarios'), { recursive: true });
    await mkdir(join(packDir, 'graders'), { recursive: true });
    await writeFile(join(packDir, 'manifest.json'), '{ bad json', 'utf-8');

    const stdout = makeStream();
    const stderr = makeStream();

    const exitCode = await runner.main({
      argv: ['--dry-run'],
      packsDir,
      reportsDir,
      stdout: stdout.stream,
      stderr: stderr.stream,
      runId: 'malformed-run',
    });

    expect(exitCode).toBe(1);
    expect(stdout.output()).toBe('');
    expect(stderr.output()).toContain('manifest.json contains invalid JSON');

    const records = await readJsonl(join(reportsDir, 'malformed-run.jsonl'));
    expect(records).toHaveLength(1);
    expect(records[0]).toEqual(expect.objectContaining({
      type: 'failure',
      status: 'failed',
    }));
    expect(records[0].error.message).toContain('manifest.json contains invalid JSON');
  });

  it('lists packs without running scenarios', async () => {
    const packsDir = join(tempRoot, 'packs');
    const reportsDir = join(tempRoot, 'reports');
    await writePack(packsDir, 'alpha');
    await writePack(packsDir, 'beta');

    const stdout = makeStream();
    const stderr = makeStream();

    const exitCode = await runner.main({
      argv: ['--list-packs'],
      packsDir,
      reportsDir,
      stdout: stdout.stream,
      stderr: stderr.stream,
      runId: 'list-run',
    });

    expect(exitCode).toBe(0);
    expect(stderr.output()).toBe('');
    expect(stdout.output()).toContain('Release-gate packs (2)');
    expect(stdout.output()).toContain('alpha');
    expect(stdout.output()).toContain('beta');

    const records = await readJsonl(join(reportsDir, 'list-run.jsonl'));
    expect(records).toEqual([
      expect.objectContaining({
        type: 'packList',
        status: 'listed',
        packIds: ['alpha', 'beta'],
      }),
    ]);
  });
});
