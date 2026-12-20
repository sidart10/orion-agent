/**
 * Nightly Dream-Cycle Cron Job tests.
 *
 * A1 scope: built-in seed + executor branch + scaffold rails. Phase functions
 * are injected/no-op here; A2-A4 add deeper phase tests.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// Spec 6 (C3): the dream LLM passes ride runPiCompletion — mock the host
// seam so route-integrity tests stay deterministic (no real transport).
const { mockRunPiCompletion, mockMintDreamPolicy } = vi.hoisted(() => ({
  mockRunPiCompletion: vi.fn(),
  mockMintDreamPolicy: vi.fn(() => ({
    __minted: true,
    policyIdentity: 'dream-policy',
    executionCwd: '/tmp/dream-vault',
    userAvailable: false,
    accessMode: 'sandboxed',
  })),
}));
vi.mock('../../../../src-tauri/sidecar/engine/pi-session-host.mjs', () => ({
  runPiCompletion: mockRunPiCompletion,
}));
vi.mock('../../../../src-tauri/sidecar/permissions/background-policy.mjs', () => ({
  mintBackgroundRunPolicyContext: mockMintDreamPolicy,
}));
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';

import {
  assertOrionWritePath,
  createCostTracker,
  dreamCycleStatePath,
  executeDreamCycle,
  hashJournalContent,
  patterns,
  runDreamCycle,
  significanceFilter,
  synthesize,
  writeOrionTextFile,
} from '../../../../src-tauri/sidecar/cron/dream-cycle.mjs';

let tempDir: string;
let vaultRoot: string;
const CRON_DIR = resolve(__dirname, '../../../../src-tauri/sidecar/cron');
const CRON_SERVICE_PATH = resolve(CRON_DIR, 'cron-service.mjs');
const CRON_EXECUTOR_PATH = resolve(CRON_DIR, 'executor.mjs');

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'orion-dream-cycle-test-'));
  vaultRoot = join(tempDir, 'vault');
});

function writeJournalDay(date: string, content: string): string {
  const dir = join(vaultRoot, '.orion', 'journal');
  mkdirSync(dir, { recursive: true });
  const filePath = join(dir, `${date}.md`);
  writeFileSync(filePath, content, 'utf8');
  return filePath;
}

function makeVerdictDb() {
  const rows: any[] = [];
  return {
    rows,
    prepare(sql: string) {
      if (sql.includes('SELECT * FROM dream_verdicts')) {
        return {
          get(filePath: string, contentHash: string) {
            return rows.find(
              (row) => row.file_path === filePath && row.content_hash === contentHash,
            );
          },
        };
      }
      if (sql.includes('INSERT OR REPLACE INTO dream_verdicts')) {
        return {
          run(
            id: string,
            filePath: string,
            contentHash: string,
            verdict: string,
            reason: string,
            model: string | null,
            scoredAt: string,
            costUsd: number,
          ) {
            const existing = rows.findIndex(
              (row) => row.file_path === filePath && row.content_hash === contentHash,
            );
            const row = {
              id,
              file_path: filePath,
              content_hash: contentHash,
              verdict,
              reason,
              model,
              scored_at: scoredAt,
              cost_usd: costUsd,
            };
            if (existing >= 0) rows[existing] = row;
            else rows.push(row);
          },
        };
      }
      throw new Error(`unexpected SQL in fake verdict db: ${sql}`);
    },
  };
}

function makeConsolidationDb() {
  const consolidations: any[] = [];
  const fts: any[] = [];
  return {
    consolidations,
    fts,
    prepare(sql: string) {
      if (sql.includes('INSERT OR IGNORE INTO memory_consolidations_fts')) {
        return {
          run(id: string, summary: string, insight: string | null, topics: string | null) {
            if (!fts.some((row) => row.id === id)) {
              fts.push({ id, summary, insight, topics });
            }
          },
        };
      }
      if (sql.includes('INSERT OR IGNORE INTO memory_consolidations')) {
        return {
          run(
            id: string,
            sourceChunkIds: string,
            summary: string,
            insight: string | null,
            entities: string | null,
            topics: string | null,
          ) {
            if (!consolidations.some((row) => row.id === id)) {
              consolidations.push({
                id,
                source_chunk_ids: sourceChunkIds,
                summary,
                insight,
                entities,
                topics,
              });
            }
          },
        };
      }
      throw new Error(`unexpected SQL in fake consolidation db: ${sql}`);
    },
  };
}

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe('dream-cycle built-in cron seed', () => {
  const source = readFileSync(CRON_SERVICE_PATH, 'utf8');

  it('retains an idempotent deterministic seed method', () => {
    expect(source).toContain('_seedDreamCycleJob()');
    expect(source).toContain('cjob_builtin_dream_cycle');
    expect(source).toContain('INSERT OR IGNORE INTO cron_jobs');
    expect(source).toContain('0 5 * * *');
    expect(source).toContain('type: "dream-cycle"');
  });

  it('start() invokes the dream-cycle seed after memory distillation', () => {
    const memoryIdx = source.indexOf('this._seedMemoryDistillationJob();');
    const dreamIdx = source.indexOf('this._seedDreamCycleJob();');
    expect(memoryIdx).toBeGreaterThan(-1);
    expect(dreamIdx).toBeGreaterThan(memoryIdx);
  });
});

describe('dream-cycle executor branch', () => {
  it("executor source routes type:'dream-cycle' before generic model routing", () => {
    const source = readFileSync(CRON_EXECUTOR_PATH, 'utf8');
    const branchIdx = source.indexOf('payload?.type === "dream-cycle"');
    const validateIdx = source.indexOf('validateCronPayload(payload)');
    expect(branchIdx).toBeGreaterThan(-1);
    expect(validateIdx).toBeGreaterThan(branchIdx);
    expect(source).toContain('executeDreamCycleIsolated');
    expect(source).toContain('import("./dream-cycle.mjs")');
  });

  it('executeDreamCycle returns the cron ExecutionResult contract', async () => {
    const result: any = await executeDreamCycle(
      { id: 'cjob_builtin_dream_cycle' },
      { type: 'dream-cycle', cooldownHours: 12, maxUsd: 2 },
      {
        vaultRoot,
        now: new Date('2026-06-23T05:00:00.000Z'),
        log: () => {},
      },
    );

    expect(result.sessionId).toBeNull();
    expect(result.costUsd).toBe(0);
    expect(result.inputTokens).toBe(0);
    expect(result.outputTokens).toBe(0);
    expect(result.responseText).toContain('Dream-cycle:');
  });
});

describe('dream-cycle scaffold rails', () => {
  it('cooldown short-circuits a second same-window run and writes ts only on success', async () => {
    const now = new Date('2026-06-23T05:00:00.000Z');
    const first = await runDreamCycle(
      { cooldownHours: 12, maxUsd: 2 },
      { vaultRoot, now, log: () => {} },
    );
    expect(first.summary).toContain('Dream-cycle:');
    const statePath = dreamCycleStatePath(vaultRoot);
    const state = JSON.parse(readFileSync(statePath, 'utf8'));
    expect(state.lastSuccessAt).toBe(now.toISOString());

    const second = await runDreamCycle(
      { cooldownHours: 12, maxUsd: 2 },
      {
        vaultRoot,
        now: new Date('2026-06-23T06:00:00.000Z'),
        log: () => {},
      },
    );
    expect(second.skipped).toBe('cooldown');
    const after = JSON.parse(readFileSync(statePath, 'utf8'));
    expect(after.lastSuccessAt).toBe(now.toISOString());
  });

  it('does not write success state when a phase throws', async () => {
    await expect(
      runDreamCycle(
        { cooldownHours: 12, maxUsd: 2 },
        {
          vaultRoot,
          now: new Date('2026-06-23T05:00:00.000Z'),
          log: () => {},
          significanceFilter: async () => {
            throw new Error('boom');
          },
        },
      ),
    ).rejects.toThrow('boom');
    expect(existsSync(dreamCycleStatePath(vaultRoot))).toBe(false);
  });

  it('maxUsd accumulator refuses charges that would exceed the cap', () => {
    const cost = createCostTracker(0.05);
    expect(cost.charge(0.03)).toBe(true);
    expect(cost.spentUsd).toBeCloseTo(0.03, 6);
    expect(cost.canCharge(0.03)).toBe(false);
    expect(cost.charge(0.03)).toBe(false);
    expect(cost.spentUsd).toBeCloseTo(0.03, 6);
  });

  it('write helper backs up existing .orion files and rejects outside paths', () => {
    const reflection = join(vaultRoot, '.orion', 'reflections', 'one.md');
    const first = writeOrionTextFile({
      vaultRoot,
      filePath: reflection,
      text: '# First\n',
      now: new Date('2026-06-23T05:00:00.000Z'),
    });
    expect(first.backupPath).toBeNull();
    const second = writeOrionTextFile({
      vaultRoot,
      filePath: reflection,
      text: '# Second\n',
      now: new Date('2026-06-23T05:01:00.000Z'),
    });
    expect(second.backupPath).toEqual(expect.stringContaining('.backup-'));
    expect(readFileSync(second.backupPath!, 'utf8')).toBe('# First\n');
    expect(() => assertOrionWritePath(vaultRoot, join(vaultRoot, 'Projects', 'x.md'))).toThrow(
      /outside \.orion/,
    );
  });

  it('skips gracefully without an active vault root', async () => {
    const previous = process.env.ORION_VAULT_ROOT;
    delete process.env.ORION_VAULT_ROOT;
    const result = await runDreamCycle({ cooldownHours: 12 }, { log: () => {} });
    expect(result.skipped).toBe('no-vault-root');
    if (previous === undefined) delete process.env.ORION_VAULT_ROOT;
    else process.env.ORION_VAULT_ROOT = previous;
  });
});

describe('dream-cycle significance filter', () => {
  it('scores a routine day once, caches it, and skips the model on rerun', async () => {
    const db = makeVerdictDb();
    const filePath = writeJournalDay('2026-06-22', '# Journal - 2026-06-22\n\nok thanks\n');
    const scorer = vi.fn(async () => ({
      verdict: 'routine',
      reason: 'only acknowledgement',
      costUsd: 0.001,
      inputTokens: 10,
      outputTokens: 4,
    }));

    const first = await significanceFilter({
      vaultRoot,
      now: new Date('2026-06-23T05:00:00.000Z'),
      payload: { filterModel: 'google/gemini-2.5-flash' },
      db,
      scoreJournalDay: scorer,
      cost: createCostTracker(2),
    });

    expect(first.scored).toBe(1);
    expect(first.cached).toBe(0);
    expect(first.worthDays).toHaveLength(0);
    expect(first.routineDays).toHaveLength(1);
    expect(first.costUsd).toBeCloseTo(0.001, 6);
    expect(first.inputTokens).toBe(10);
    expect(first.outputTokens).toBe(4);
    expect(db.rows).toHaveLength(1);
    expect(db.rows[0].file_path).toBe(filePath);

    const second = await significanceFilter({
      vaultRoot,
      now: new Date('2026-06-23T06:00:00.000Z'),
      payload: { filterModel: 'google/gemini-2.5-flash' },
      db,
      scoreJournalDay: scorer,
      cost: createCostTracker(2),
    });

    expect(second.scored).toBe(0);
    expect(second.cached).toBe(1);
    expect(scorer).toHaveBeenCalledTimes(1);
  });

  it('rescoring happens when the journal content hash changes', async () => {
    const db = makeVerdictDb();
    const filePath = writeJournalDay('2026-06-22', '# Journal - 2026-06-22\n\nRoutine check-in.\n');
    const scorer = vi.fn(async ({ content }) => ({
      verdict: content.includes('Decided') ? 'worth' : 'routine',
      reason: 'fixture',
      costUsd: 0,
    }));

    await significanceFilter({
      vaultRoot,
      now: new Date('2026-06-23T05:00:00.000Z'),
      payload: {},
      db,
      scoreJournalDay: scorer,
      cost: createCostTracker(2),
    });
    const firstHash = db.rows[0].content_hash;

    writeFileSync(
      filePath,
      '# Journal - 2026-06-22\n\nDecided to keep reflection candidates staged.\n',
      'utf8',
    );
    await significanceFilter({
      vaultRoot,
      now: new Date('2026-06-23T06:00:00.000Z'),
      payload: {},
      db,
      scoreJournalDay: scorer,
      cost: createCostTracker(2),
    });

    expect(scorer).toHaveBeenCalledTimes(2);
    expect(db.rows).toHaveLength(2);
    expect(db.rows[0].content_hash).toBe(firstHash);
    expect(db.rows[1].content_hash).toBe(hashJournalContent(readFileSync(filePath, 'utf8')));
    expect(db.rows[1].verdict).toBe('worth');
  });

  it('excludePatterns drop a day before any model call', async () => {
    const db = makeVerdictDb();
    writeJournalDay(
      '2026-06-22',
      '# Journal - 2026-06-22\n\nTherapy notes should not be processed.\n',
    );
    const scorer = vi.fn();
    const result = await significanceFilter({
      vaultRoot,
      now: new Date('2026-06-23T05:00:00.000Z'),
      payload: { excludePatterns: ['therapy'] },
      db,
      scoreJournalDay: scorer,
      cost: createCostTracker(2),
    });

    expect(result.droppedDays).toHaveLength(1);
    expect(result.scored).toBe(0);
    expect(db.rows).toHaveLength(0);
    expect(scorer).not.toHaveBeenCalled();
  });

  it('runDreamCycle includes filter cost in the cron result', async () => {
    const db = makeVerdictDb();
    writeJournalDay(
      '2026-06-22',
      '# Journal - 2026-06-22\n\nDecided the nightly cycle should stage reflections.\n',
    );
    const result = await runDreamCycle(
      { cooldownHours: 0, maxUsd: 2 },
      {
        vaultRoot,
        now: new Date('2026-06-23T05:00:00.000Z'),
        db,
        log: () => {},
        scoreJournalDay: async () => ({
          verdict: 'worth',
          reason: 'decision',
          costUsd: 0.002,
          inputTokens: 20,
          outputTokens: 6,
        }),
      },
    );

    expect(result.costUsd).toBeCloseTo(0.002, 6);
    expect(result.inputTokens).toBe(20);
    expect(result.outputTokens).toBe(6);
    expect(result.summary).toContain('1 worth processing');
  });
});

describe('dream-cycle synthesize phase', () => {
  function worthDay(date: string, content: string) {
    const filePath = writeJournalDay(date, content);
    return {
      date,
      filePath,
      content,
      contentHash: hashJournalContent(content),
      verdict: 'worth',
      reason: 'fixture',
    };
  }

  it('writes a provenance-stamped reflection candidate and preserves verbatim quotes', async () => {
    const quote = "Decided to keep Orion's reflection candidates reviewable.";
    const day = worthDay('2026-06-22', `# Journal - 2026-06-22\n\n- ${quote}\n`);
    const invoke = vi.fn(async () => ({ ok: true }));

    const result = await synthesize(
      {
        vaultRoot,
        now: new Date('2026-06-23T05:00:00.000Z'),
        payload: { synthModel: 'claude-sonnet-4-6' },
        cost: createCostTracker(2),
        invoke,
        synthesizeJournalDay: async () => ({
          text: `# Reflection\n\n> ${quote}\n\n[[Orion]] should ask before promotion.`,
          costUsd: 0.02,
          inputTokens: 120,
          outputTokens: 44,
        }),
      },
      [day],
    );

    expect(result.reflectionsWritten).toHaveLength(1);
    expect(result.costUsd).toBeCloseTo(0.02, 6);
    expect(result.inputTokens).toBe(120);
    expect(result.outputTokens).toBe(44);

    const reflection = result.reflectionsWritten[0];
    expect(reflection.status).toBe('candidate');
    expect(reflection.sourceJournal).toBe(day.filePath);
    expect(existsSync(reflection.path)).toBe(true);
    const body = readFileSync(reflection.path, 'utf8');
    expect(body).toContain('kind: reflection');
    expect(body).toContain('source: dream-cycle');
    expect(body).toContain('status: candidate');
    expect(body).toContain(`sourceJournal: ${JSON.stringify(day.filePath)}`);
    expect(body).toContain(`contentHash: ${day.contentHash}`);
    expect(body).toContain(`> ${quote}`);
    expect(body).toContain('[[Orion]]');
    expect(body).toContain('Provenance: shaped from your journal on 2026-06-22.');
    expect(invoke).toHaveBeenCalledWith('index_path', {
      path: reflection.path,
      source: 'reflection',
      entityType: 'document',
    });
  });

  it('does not overwrite an existing reflection for the same journal content hash', async () => {
    const day = worthDay(
      '2026-06-22',
      '# Journal - 2026-06-22\n\n- Decided not to overwrite candidates.\n',
    );
    const first = await synthesize(
      {
        vaultRoot,
        now: new Date('2026-06-23T05:00:00.000Z'),
        payload: {},
        cost: createCostTracker(2),
        synthesizeJournalDay: async () => ({ text: '# First\n', costUsd: 0 }),
      },
      [day],
    );
    const path = first.reflectionsWritten[0].path;
    writeFileSync(path, 'sentinel\n', 'utf8');

    const second = await synthesize(
      {
        vaultRoot,
        now: new Date('2026-06-23T06:00:00.000Z'),
        payload: {},
        cost: createCostTracker(2),
        synthesizeJournalDay: async () => ({ text: '# Second\n', costUsd: 0 }),
      },
      [day],
    );

    expect(second.reflectionsWritten).toHaveLength(0);
    expect(second.reflectionsSkipped[0].reason).toBe('exists');
    expect(readFileSync(path, 'utf8')).toBe('sentinel\n');
  });

  it('stops synthesis when the phase would exceed maxUsd', async () => {
    const first = worthDay(
      '2026-06-21',
      '# Journal - 2026-06-21\n\n- Decided first day matters.\n',
    );
    const second = worthDay(
      '2026-06-22',
      '# Journal - 2026-06-22\n\n- Decided second day waits.\n',
    );
    const generator = vi.fn(async () => ({
      text: '# Reflection\n\n> Decided first day matters.\n',
      costUsd: 0.04,
    }));

    const result = await synthesize(
      {
        vaultRoot,
        now: new Date('2026-06-23T05:00:00.000Z'),
        payload: { synthEstimateUsd: 0.04 },
        cost: createCostTracker(0.05),
        synthesizeJournalDay: generator,
      },
      [first, second],
    );

    expect(generator).toHaveBeenCalledTimes(1);
    expect(result.reflectionsWritten).toHaveLength(1);
    expect(result.reflectionsSkipped[0].reason).toBe('budget');
  });

  it('leaves prior reflection candidates intact when a later synthesis throws', async () => {
    const first = worthDay(
      '2026-06-21',
      '# Journal - 2026-06-21\n\n- Decided first reflection lands.\n',
    );
    const second = worthDay(
      '2026-06-22',
      '# Journal - 2026-06-22\n\n- Decided second reflection fails.\n',
    );
    let calls = 0;

    await expect(
      synthesize(
        {
          vaultRoot,
          now: new Date('2026-06-23T05:00:00.000Z'),
          payload: {},
          cost: createCostTracker(2),
          synthesizeJournalDay: async () => {
            calls += 1;
            if (calls === 2) throw new Error('synthesis failed');
            return { text: '# Reflection\n\n> Decided first reflection lands.\n', costUsd: 0 };
          },
        },
        [first, second],
      ),
    ).rejects.toThrow('synthesis failed');

    const reflectionDir = join(vaultRoot, '.orion', 'reflections');
    expect(existsSync(reflectionDir)).toBe(true);
    const firstReflectionPath = join(
      reflectionDir,
      `${first.date}-${first.contentHash.slice(0, 10)}.md`,
    );
    expect(readFileSync(firstReflectionPath, 'utf8')).toContain('Decided first reflection lands.');
  });
});

describe('dream-cycle patterns phase', () => {
  function writeReflection(date: string, slug: string, body: string): string {
    const dir = join(vaultRoot, '.orion', 'reflections');
    mkdirSync(dir, { recursive: true });
    const filePath = join(dir, `${date}-${slug}.md`);
    writeFileSync(
      filePath,
      [
        '---',
        'kind: reflection',
        `date: ${date}`,
        'source: dream-cycle',
        'status: candidate',
        '---',
        '',
        body,
        '',
      ].join('\n'),
      'utf8',
    );
    return filePath;
  }

  it('writes a pattern candidate and memory_consolidations + FTS rows for 3+ reflections', async () => {
    const paths = [
      writeReflection('2026-06-20', 'one', '# Reflection\n\n[[Orion]] #launch pressure appeared.'),
      writeReflection(
        '2026-06-21',
        'two',
        '# Reflection\n\n[[Orion]] #launch pricing pressure returned.',
      ),
      writeReflection(
        '2026-06-22',
        'three',
        '# Reflection\n\n[[Orion]] #launch review pressure repeated.',
      ),
    ];
    const db = makeConsolidationDb();
    const result = await patterns({
      vaultRoot,
      now: new Date('2026-06-23T05:00:00.000Z'),
      payload: { minEvidence: 3, patternEstimateUsd: 0.03 },
      cost: createCostTracker(2),
      db,
      detectPatterns: async ({ reflections }) => [
        {
          summary: 'Launch pressure is recurring',
          insight: 'Review whether launch urgency is crowding out candidate review.',
          entities: ['Orion'],
          topics: ['launch'],
          evidence: reflections.map((r: any) => r.path),
          costUsd: 0.03,
          inputTokens: 210,
          outputTokens: 64,
        },
      ],
    });

    expect(result.patternsWritten).toHaveLength(1);
    expect(result.consolidationsWritten).toBe(1);
    expect(result.costUsd).toBeCloseTo(0.03, 6);
    expect(result.inputTokens).toBe(210);
    expect(result.outputTokens).toBe(64);

    const pattern = result.patternsWritten[0];
    expect(pattern.status).toBe('candidate');
    expect(existsSync(pattern.path)).toBe(true);
    const body = readFileSync(pattern.path, 'utf8');
    expect(body).toContain('kind: pattern');
    expect(body).toContain('status: candidate');
    expect(body).toContain('source: dream-cycle');
    for (const path of paths) expect(body).toContain(path);

    expect(db.consolidations).toHaveLength(1);
    expect(JSON.parse(db.consolidations[0].source_chunk_ids)).toEqual(paths);
    expect(db.consolidations[0].summary).toBe('Launch pressure is recurring');
    expect(db.consolidations[0].insight).toContain('candidate review');
    expect(db.fts).toHaveLength(1);
    expect(db.fts[0].summary).toBe('Launch pressure is recurring');
    expect(db.fts[0].insight).toContain('candidate review');
  });

  it('does not detect or write patterns below the minEvidence gate', async () => {
    writeReflection('2026-06-21', 'one', '# Reflection\n\n[[Orion]] #launch pressure.');
    writeReflection('2026-06-22', 'two', '# Reflection\n\n[[Orion]] #launch pressure again.');
    const detectPatterns = vi.fn();

    const result = await patterns({
      vaultRoot,
      now: new Date('2026-06-23T05:00:00.000Z'),
      payload: { minEvidence: 3 },
      cost: createCostTracker(2),
      db: makeConsolidationDb(),
      detectPatterns,
    });

    expect(result.clustersFound).toBe(0);
    expect(result.patternsWritten).toHaveLength(0);
    expect(result.consolidationsWritten).toBe(0);
    expect(detectPatterns).not.toHaveBeenCalled();
  });

  it('halts before pattern detection when the estimate would exceed maxUsd', async () => {
    writeReflection('2026-06-20', 'one', '# Reflection\n\n[[Orion]] #launch pressure appeared.');
    writeReflection('2026-06-21', 'two', '# Reflection\n\n[[Orion]] #launch pressure returned.');
    writeReflection('2026-06-22', 'three', '# Reflection\n\n[[Orion]] #launch pressure repeated.');
    const detectPatterns = vi.fn();

    const result = await patterns({
      vaultRoot,
      now: new Date('2026-06-23T05:00:00.000Z'),
      payload: { minEvidence: 3, patternEstimateUsd: 0.08 },
      cost: createCostTracker(0.01),
      detectPatterns,
    });

    expect(result.patternsWritten).toHaveLength(0);
    expect(result.patternsSkipped[0].reason).toBe('budget');
    expect(detectPatterns).not.toHaveBeenCalled();
  });

  it('runDreamCycle orders patterns after synthesize', async () => {
    const order: string[] = [];
    const result = await runDreamCycle(
      { cooldownHours: 0, maxUsd: 2 },
      {
        vaultRoot,
        now: new Date('2026-06-23T05:00:00.000Z'),
        log: () => {},
        significanceFilter: async () => {
          order.push('filter');
          return {
            worthDays: [],
            routineDays: [],
            scored: 0,
            inputTokens: 0,
            outputTokens: 0,
            costUsd: 0,
          };
        },
        synthesize: async () => {
          order.push('synthesize');
          return {
            reflectionsWritten: [],
            inputTokens: 0,
            outputTokens: 0,
            costUsd: 0,
          };
        },
        patterns: async () => {
          order.push('patterns');
          return {
            patternsWritten: [],
            consolidationsWritten: 0,
            inputTokens: 0,
            outputTokens: 0,
            costUsd: 0,
          };
        },
      },
    );

    expect(order).toEqual(['filter', 'synthesize', 'patterns']);
    expect(result.summary).toContain('0 pattern candidate');
  });
});

describe('model route integrity (2026-07-04 regression)', () => {
  it('seeded default models are provider/model routes (never bare claude ids)', async () => {
    const mod = await import('../../../../src-tauri/sidecar/cron/dream-cycle.mjs');
    // The original 'claude-sonnet-4-6' seed had no '/' → parsePiModelRoute
    // returned null → EVERY reflection was a silent template fallback.
    expect(mod.DEFAULT_DREAM_FILTER_MODEL).toMatch(/^[a-z-]+\//);
    expect(mod.DEFAULT_DREAM_SYNTH_MODEL).toMatch(/^[a-z-]+\//);
    expect(mod.DEFAULT_PATTERN_MODEL).toMatch(/^[a-z-]+\//);
  });

  it('defaultSynthesizeJournalDay warns LOUDLY on a genuinely unroutable model and falls back', async () => {
    const { defaultSynthesizeJournalDay } =
      await import('../../../../src-tauri/sidecar/cron/dream-cycle.mjs');
    mockRunPiCompletion.mockClear();
    const log = vi.fn();
    const result = await defaultSynthesizeJournalDay({
      day: { date: '2026-06-22', filePath: '/j/2026-06-22.md', content: 'note' },
      model: 'totally!unroutable', // junk — the fail-closed resolver throws
      ctx: { log },
    });
    expect(result.text).toBeTruthy(); // template fallback, not a crash
    expect(log).toHaveBeenCalledWith(expect.stringContaining('not a provider/model route'));
    expect(mockRunPiCompletion).not.toHaveBeenCalled();
  });

  it('Spec 6 (M19b): the historical bare-claude seed now RESOLVES to orion-anthropic and runs the model', async () => {
    const { defaultSynthesizeJournalDay, _resetDreamPolicyForTests } =
      await import('../../../../src-tauri/sidecar/cron/dream-cycle.mjs');
    _resetDreamPolicyForTests();
    mockRunPiCompletion.mockClear();
    mockRunPiCompletion.mockResolvedValueOnce({
      text: 'A real reflection body',
      usage: { inputTokens: 10, outputTokens: 5 },
      cost: { totalUsd: 0.001 },
    });
    const log = vi.fn();
    const result = await defaultSynthesizeJournalDay({
      day: { date: '2026-06-22', filePath: '/j/2026-06-22.md', content: 'note' },
      model: 'claude-sonnet-4-6', // bare id — previously template-fell-back
      ctx: { log },
    });
    expect(mockRunPiCompletion).toHaveBeenCalledTimes(1);
    const input = mockRunPiCompletion.mock.calls[0][0];
    expect(input.route).toMatchObject({ engine: 'pi', provider: 'orion-anthropic' });
    expect(input.abortSignal).toBeInstanceOf(AbortSignal);
    expect(String(input.deps?.systemPrompt ?? '')).toContain('reflection candidate');
    expect(result.text).toBe('A real reflection body');
    expect(result.costUsd).toBe(0.001);
    expect(result.inputTokens).toBe(10);
    // Legacy usage field names preserved for downstream readers.
    expect(result.usage).toEqual({ input: 10, output: 5, cost: { total: 0.001 } });
  });
});

describe('incremental synthesis cap', () => {
  function capDay(date: string) {
    const filePath = join(vaultRoot, '.orion', 'journal', `${date}.md`);
    mkdirSync(join(vaultRoot, '.orion', 'journal'), { recursive: true });
    writeFileSync(filePath, `# Journal ${date}\n\n- entry\n`, 'utf8');
    return {
      date,
      filePath,
      content: `# Journal ${date}\n\n- entry\n`,
      contentHash: hashJournalContent(`# Journal ${date}\n\n- entry\n`),
      verdict: 'worth' as const,
      reason: 'fixture',
    };
  }

  it('synthesizes at most maxSynthDays per run, oldest first, deferring the rest', async () => {
    const days = ['2026-06-24', '2026-06-22', '2026-06-25', '2026-06-21', '2026-06-23'].map(capDay);
    const synthCalls: string[] = [];
    const result = await synthesize(
      {
        vaultRoot,
        now: new Date('2026-06-26T05:00:00.000Z'),
        payload: { synthModel: 'anthropic/claude-sonnet-4-6' },
        cost: createCostTracker(2),
        synthesizeJournalDay: async ({ day }: { day: { date: string } }) => {
          synthCalls.push(day.date);
          return { text: `reflection for ${day.date}`, costUsd: 0.01 };
        },
      },
      days,
    );

    // Default cap = 3, oldest first.
    expect(synthCalls).toEqual(['2026-06-21', '2026-06-22', '2026-06-23']);
    expect(result.reflectionsWritten).toHaveLength(3);
    const deferred = result.reflectionsSkipped.filter(
      (s: { reason: string }) => s.reason === 'deferred',
    );
    expect(deferred.map((d: { date: string }) => d.date).sort()).toEqual([
      '2026-06-24',
      '2026-06-25',
    ]);
  });
});
