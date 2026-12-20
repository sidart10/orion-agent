import { mkdtemp, readFile, rm } from 'fs/promises';
import { join } from 'path';
import { tmpdir } from 'os';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';

let mod: any;
let tempRoot: string;

beforeEach(async () => {
  mod = await import('../../../../evals/release-gates/lib/report-writer.mjs');
  tempRoot = await mkdtemp(join(tmpdir(), 'release-gates-report-writer-'));
});

afterEach(async () => {
  await rm(tempRoot, { recursive: true, force: true });
});

async function readJsonl(path: string) {
  const raw = await readFile(path, 'utf-8');
  return raw.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

describe('JsonlReportWriter', () => {
  it('writes JSONL records to a timestamped report and latest.jsonl', async () => {
    const writer = new mod.JsonlReportWriter({
      reportsDir: tempRoot,
      runId: 'test-run',
      now: () => new Date('2026-06-20T00:00:00.000Z'),
    });

    await writer.writeRecord('runStart', { status: 'dry-run' });
    await writer.writeSummary({ status: 'dry-run', scenarios: 1 });

    const records = await readJsonl(writer.reportPath);
    const latestRecords = await readJsonl(writer.latestPath);

    expect(records).toEqual(latestRecords);
    expect(records).toEqual([
      expect.objectContaining({
        schemaVersion: 1,
        runId: 'test-run',
        type: 'runStart',
        status: 'dry-run',
      }),
      expect.objectContaining({
        type: 'summary',
        status: 'dry-run',
        scenarios: 1,
      }),
    ]);
  });

  it('can write a failure report from an error', async () => {
    const writer = new mod.JsonlReportWriter({
      reportsDir: tempRoot,
      runId: 'failed-run',
    });
    const error = new Error('manifest is broken');
    (error as any).code = 'INVALID_MANIFEST';

    await writer.writeFailure(error, { pack: 'broken' });

    const records = await readJsonl(writer.reportPath);
    expect(records).toHaveLength(1);
    expect(records[0]).toEqual(expect.objectContaining({
      type: 'failure',
      status: 'failed',
      context: { pack: 'broken' },
    }));
    expect(records[0].error).toEqual(expect.objectContaining({
      message: 'manifest is broken',
      code: 'INVALID_MANIFEST',
    }));
  });
});
