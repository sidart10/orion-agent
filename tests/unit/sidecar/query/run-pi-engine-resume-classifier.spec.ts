/**
 * Spec 7 (B4 — Task 12) — the resume classifier: probe → bridge → persist.
 *
 * runPiEngine (the thin chat adapter) classifies INTERACTIVE conversations
 * at dispatch via the legacy session bridge:
 *  - valid Pi persistence → resume (no seeding, no history override);
 *  - unknown-Claude (no Pi persistence + an exact legacy sdk session id with
 *    durable JSONL/DB history) → the QUERY ITSELF is the seeded first Pi session:
 *    the bridge's createSession dispatches runPiSession with
 *    conversationHistory (M5a), and `options.runtimeKind='legacy'` +
 *    `options.legacySdkSessionId` ride the options bag so the lifecycle's
 *    complete event carries the classification for the frontend stamp;
 *  - caller-controlled bot_ ids remain interactive and cannot suppress
 *    durable legacy recovery;
 *  - reserved direct-entrypoint ids are rejected by the host namespace seam;
 *  - unrelated classification infra failure degrades to a plain dispatch,
 *    but stale persistence and LEGACY_HISTORY_* failures fail loud.
 *
 * The host is mocked at the module seam (pi-background-entrypoints
 * pattern); the bridge + probe run REAL against a temp app-data dir.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  realpathSync,
  existsSync,
  utimesSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const { mockRunPiSession, mockPiEmit } = vi.hoisted(() => ({
  mockRunPiSession: vi.fn(),
  mockPiEmit: vi.fn(),
}));

vi.mock('../../../../src-tauri/sidecar/engine/pi-session-host.mjs', () => ({
  runPiSession: mockRunPiSession,
  createPiEmit: vi.fn(() => mockPiEmit),
  normalizeContentBlocksForPi: vi.fn(),
  resolvePiAttachments: vi.fn(),
  deriveCliCommandLists: vi.fn(() => ({})),
  runPiEngineCached: vi.fn(),
  runPiEngineFresh: vi.fn(),
}));
vi.mock('../../../../src-tauri/sidecar/query/pi-billing-gate.mjs', () => ({
  assertPiBillingGate: vi.fn(async () => {}),
}));

import { runPiEngine } from '../../../../src-tauri/sidecar/query/run-pi-engine.mjs';
import * as legacyHistoryResolver from '../../../../src-tauri/sidecar/sessions/legacy-history-resolver.mjs';
import {
  _configure as configureContextStore,
  _reset as resetContextStore,
  cleanupStaleFiles,
  hasContext,
  flushAll,
  recordUserMessage,
  recordAssistantMessage,
} from '../../../../src-tauri/sidecar/query/conversation-context.mjs';

const require_ = createRequire(import.meta.url);
const { DatabaseSync } = require_('node:sqlite');

let appData = '';
let savedAppData: string | undefined;
let dbPath = '';
let savedDbPath: string | undefined;

function sessionDir(conversationId: string) {
  return join(appData, 'pi-sessions', conversationId);
}

function writePiSession(conversationId: string, sessionId = 'pi-real-1') {
  const dir = sessionDir(conversationId);
  mkdirSync(dir, { recursive: true });
  const header = {
    type: 'session',
    version: 3,
    id: sessionId,
    timestamp: new Date().toISOString(),
    cwd: appData,
  };
  writeFileSync(join(dir, `${sessionId}.jsonl`), `${JSON.stringify(header)}\n{"type":"message"}\n`);
}

function writeClaudeTranscriptAt(
  dataRoot: string,
  conversationId: string,
  sdkSessionId: string,
  userContent = 'What did we decide?',
  assistantContent = 'We decided three steps.',
) {
  const dir = join(
    dataRoot,
    'sdk-sessions',
    conversationId,
    'projects',
    '-Users-sid-Orion-vaults-uid',
  );
  mkdirSync(dir, { recursive: true });
  const entries = [
    {
      type: 'user',
      isSidechain: false,
      message: { role: 'user', content: [{ type: 'text', text: userContent }] },
    },
    {
      type: 'assistant',
      isSidechain: false,
      message: { role: 'assistant', content: [{ type: 'text', text: assistantContent }] },
    },
  ];
  writeFileSync(
    join(dir, `${sdkSessionId}.jsonl`),
    entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n',
  );
}

function writeMessageDatabase(
  rows: Array<{ id: string; role: string; content: string; createdAt: string }>,
) {
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT,
        tool_calls TEXT,
        created_at TEXT NOT NULL
      )
    `);
    const insert = db.prepare(`
      INSERT INTO messages (id, conversation_id, role, content, tool_calls, created_at)
      VALUES (?, 'conv_db_history', ?, ?, NULL, ?)
    `);
    for (const row of rows) {
      insert.run(row.id, row.role, row.content, row.createdAt);
    }
  } finally {
    db.close();
  }
}

function authorityEnvelope(
  conversationId: string,
  {
    sessionId = null,
    runtimeKind = 'unknown',
    runtimeSessionId = null,
    legacySdkSessionId = null,
  }: {
    sessionId?: string | null;
    runtimeKind?: string;
    runtimeSessionId?: string | null;
    legacySdkSessionId?: string | null;
  } = {},
  turns: Array<{ role: string; content: string }> = [],
) {
  return {
    identityStatus: 'authoritative',
    conversationId,
    runtimeKind,
    sdkSessionId: runtimeSessionId ?? sessionId,
    sessionId,
    runtimeSessionId,
    legacySdkSessionId,
    databasePath: dbPath,
    databaseStatus: turns.length > 0 ? 'available' : 'unavailable',
    turns,
  };
}

// The options bag is MUTATED by the classifier (runtimeKind /
// legacySdkSessionId are stamped mid-dispatch), so it is typed open rather
// than narrowed to the literal passed in.
function makeCtx(options: Record<string, unknown> = {}): {
  id: string;
  command: { prompt: string };
  route: { engine: string; provider: string; modelId: string };
  effectiveCwd: string;
  runPolicyContext: { __trusted: boolean; userAvailable: boolean };
  options: Record<string, unknown> & { conversationId: string };
} {
  const mergedOptions: Record<string, unknown> & { conversationId: string } = {
    conversationId: 'conv_classify',
    ...options,
  };
  if (!('legacyHistoryFallback' in mergedOptions)) {
    mergedOptions.legacyHistoryFallback = authorityEnvelope(
      String(mergedOptions.conversationId),
      {
        sessionId:
          typeof mergedOptions.sessionId === 'string' ? mergedOptions.sessionId : null,
        runtimeKind:
          typeof mergedOptions.runtimeKind === 'string'
            ? mergedOptions.runtimeKind
            : 'unknown',
        runtimeSessionId:
          typeof mergedOptions.runtimeSessionId === 'string'
            ? mergedOptions.runtimeSessionId
            : null,
        legacySdkSessionId:
          typeof mergedOptions.legacySdkSessionId === 'string'
            ? mergedOptions.legacySdkSessionId
            : null,
      },
    );
  }
  return {
    id: 'req_classifier',
    command: { prompt: 'hello' },
    route: { engine: 'pi', provider: 'google', modelId: 'gemini-scripted' },
    effectiveCwd: appData,
    runPolicyContext: { __trusted: true, userAvailable: true },
    options: mergedOptions,
  };
}

const perms = { boundCanUseTool: vi.fn(), runPolicyContext: {} };
const deps = { trackModelSwitch: vi.fn() };

beforeEach(() => {
  vi.clearAllMocks();
  mockRunPiSession.mockResolvedValue({ engine: 'pi-agent', responseText: 'ok' });
  savedAppData = process.env.ORION_APP_DATA_DIR;
  savedDbPath = process.env.ORION_DB_PATH;
  appData = realpathSync(mkdtempSync(join(tmpdir(), 'orion-classifier-')));
  process.env.ORION_APP_DATA_DIR = appData;
  dbPath = join(appData, 'profiles', 'test-user', 'orion.db');
  process.env.ORION_DB_PATH = dbPath;
});

afterEach(() => {
  if (savedAppData === undefined) delete process.env.ORION_APP_DATA_DIR;
  else process.env.ORION_APP_DATA_DIR = savedAppData;
  if (savedDbPath === undefined) delete process.env.ORION_DB_PATH;
  else process.env.ORION_DB_PATH = savedDbPath;
  rmSync(appData, { recursive: true, force: true });
});

describe('runPiEngine — resume classifier (Spec 7 B4)', () => {
  it('valid Pi persistence resumes: single dispatch, no history override, no legacy stamp', async () => {
    writePiSession('conv_classify', 'pi-live-1');
    const ctx = makeCtx();
    await runPiEngine(ctx, perms, deps);
    expect(mockRunPiSession).toHaveBeenCalledTimes(1);
    const [input] = mockRunPiSession.mock.calls[0];
    expect(input.conversationHistory ?? null).toBeNull();
    expect(ctx.options.runtimeKind ?? undefined).toBeUndefined();
  });

  it('valid Pi persistence wins before durable legacy resolution even when an old legacy id remains', async () => {
    writePiSession('conv_classify', 'pi-live-with-legacy-id');
    const ctx = makeCtx({
      sessionId: 'sdk-stale-but-harmless',
      runtimeSessionId: 'pi-live-with-legacy-id',
      runtimeKind: 'unknown',
    });

    await expect(runPiEngine(ctx, perms, deps)).resolves.toMatchObject({
      engine: 'pi-agent',
    });

    expect(mockRunPiSession).toHaveBeenCalledTimes(1);
    const [input] = mockRunPiSession.mock.calls[0];
    expect(input.conversationHistory ?? null).toBeNull();
    expect(ctx.options.runtimeKind).toBe('unknown');
    expect(mockPiEmit).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'telemetry', event: 'legacyHistoryResolved' }),
    );
  });

  it('unknown-Claude converts: the query IS the seeded session (conversationHistory threaded, legacy classification on the options bag BEFORE dispatch)', async () => {
    // No Pi persistence; a legacy sdk session id rides the wire option.
    writeClaudeTranscriptAt(appData, 'conv_classify', 'sdk-legacy-9');
    const ctx = makeCtx({ sessionId: 'sdk-legacy-9' });
    let kindAtDispatch: unknown;
    mockRunPiSession.mockImplementation(async (input: any) => {
      kindAtDispatch = ctx.options.runtimeKind;
      // The seeded first session persists REAL Pi files (the bridge probes
      // the header for the runtime id after creation).
      writePiSession('conv_classify', 'pi-seeded-3');
      expect(Array.isArray(input.conversationHistory) || input.conversationHistory === null).toBe(
        true,
      );
      return { engine: 'pi-agent', responseText: 'seeded' };
    });

    const result = await runPiEngine(ctx, perms, deps);

    expect(mockRunPiSession).toHaveBeenCalledTimes(1);
    // Classification rode the options bag BEFORE the dispatch so the
    // lifecycle's complete emit (fired mid-dispatch) carries it.
    expect(kindAtDispatch).toBe('legacy');
    expect(ctx.options.runtimeKind).toBe('legacy');
    expect(ctx.options.legacySdkSessionId).toBe('sdk-legacy-9');
    expect((result as { responseText?: string }).responseText).toBe('seeded');
  });

  it('a failed conversion dispatch propagates and leaves no partial Pi persistence', async () => {
    writeClaudeTranscriptAt(appData, 'conv_classify', 'sdk-legacy-10');
    const ctx = makeCtx({ sessionId: 'sdk-legacy-10' });
    mockRunPiSession.mockImplementation(async () => {
      mkdirSync(sessionDir('conv_classify'), { recursive: true });
      writeFileSync(join(sessionDir('conv_classify'), 'partial.jsonl'), 'partial');
      throw new Error('provider exploded mid-conversion');
    });
    await expect(runPiEngine(ctx, perms, deps)).rejects.toThrow(/exploded/);
    const { existsSync, readdirSync } = await import('node:fs');
    expect(
      existsSync(sessionDir('conv_classify')) &&
        readdirSync(sessionDir('conv_classify')).length > 0,
    ).toBe(false);
  });

  it('a bot_-prefixed interactive legacy identity still seeds from durable history', async () => {
    const conversationId = 'bot_telegram_c1_u1';
    const legacySdkSessionId = 'sdk-bot-interactive';
    writeClaudeTranscriptAt(
      appData,
      conversationId,
      legacySdkSessionId,
      'bot-prefix question',
      'bot-prefix answer',
    );
    const ctx = makeCtx({ conversationId, sessionId: legacySdkSessionId });
    mockRunPiSession.mockImplementation(async () => {
      writePiSession(conversationId, 'pi-bot-seeded');
      return { engine: 'pi-agent', responseText: 'seeded' };
    });

    await runPiEngine(ctx, perms, deps);

    expect(mockRunPiSession).toHaveBeenCalledTimes(1);
    const [input] = mockRunPiSession.mock.calls[0];
    expect(input.entrypoint).toBe('chat');
    expect(input.conversationHistory).toEqual([
      { role: 'user', content: 'bot-prefix question' },
      { role: 'assistant', content: 'bot-prefix answer' },
    ]);
    expect(ctx.options.runtimeKind).toBe('legacy');
    expect(ctx.options.legacySdkSessionId).toBe(legacySdkSessionId);
  });

  it('a reserved direct-entrypoint id is left for the host namespace seam to reject', async () => {
    const ctx = makeCtx({ conversationId: 'cron_job9', sessionId: 'sdk-x' });
    await runPiEngine(ctx, perms, deps);
    expect(mockRunPiSession).toHaveBeenCalledTimes(1);
    const [input] = mockRunPiSession.mock.calls[0];
    expect(input.conversationHistory ?? null).toBeNull();
    expect(ctx.options.runtimeKind ?? undefined).toBeUndefined();
  });

  it('F10: a cleaned pure-Pi row (sessionId === runtimeSessionId, unknown kind) does NOT convert with a bogus legacy id', async () => {
    // No persistence (age-cleaned); the wire sessionId is the CONVERSATION-
    // scoped Pi runtime id, not a Claude legacy id — the fallback must not
    // treat it as legacy input.
    const ctx = makeCtx({ sessionId: 'rt-cleaned-1', runtimeSessionId: 'rt-cleaned-1', runtimeKind: 'unknown' });
    await runPiEngine(ctx, perms, deps);
    expect(mockRunPiSession).toHaveBeenCalledTimes(1);
    expect(ctx.options.runtimeKind).toBe('unknown');
    expect(ctx.options.legacySdkSessionId ?? undefined).toBeUndefined();
  });

  it('classification infra failure degrades to a plain dispatch (fail-open)', async () => {
    delete process.env.ORION_APP_DATA_DIR; // getSessionDir throws inside the bridge
    const ctx = makeCtx();
    await runPiEngine(ctx, perms, deps);
    expect(mockRunPiSession).toHaveBeenCalledTimes(1);
    expect(ctx.options.runtimeKind ?? undefined).toBeUndefined();
  });

  it.each(['pi', 'legacy'] as const)(
    'F9: an already-stamped %s row short-circuits the probe+bridge — no per-turn file I/O',
    async (runtimeKind) => {
      // Junk persistence that WOULD throw PI_SESSION_STALE if probed — the
      // short-circuit means it is never opened.
      mkdirSync(sessionDir('conv_classify'), { recursive: true });
      writeFileSync(join(sessionDir('conv_classify'), 'junk.jsonl'), 'not-a-header\n');
      const ctx = makeCtx({ runtimeKind, runtimeSessionId: 'rt-1' });
      await runPiEngine(ctx, perms, deps);
      expect(mockRunPiSession).toHaveBeenCalledTimes(1);
      const [input] = mockRunPiSession.mock.calls[0];
      expect(input.conversationHistory ?? null).toBeNull();
      expect(ctx.options.runtimeKind).toBe(runtimeKind);
      expect(mockPiEmit).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: 'telemetry', event: 'legacyHistoryResolved' }),
      );
    },
  );

  it('#613: unusable Pi persistence with no legacy identity degrades to dispatch (SQLite-tail recovery), never a permanent send failure', async () => {
    // Pre-#613 this threw PI_SESSION_STALE on EVERY send — a corrupt JSONL
    // permanently bricked the conversation while the FM-C reseed sat one
    // branch away. With no recognized legacy identity there is nothing the
    // loud failure protects: the dispatch proceeds and the host's
    // hasUsableSessionFiles gate classifies the persistence as unusable and
    // reseeds from the authoritative SQLite tail.
    mkdirSync(sessionDir('conv_classify'), { recursive: true });
    writeFileSync(join(sessionDir('conv_classify'), 'junk.jsonl'), 'not-a-header\n');
    const ctx = makeCtx();
    await runPiEngine(ctx, perms, deps);
    expect(mockRunPiSession).toHaveBeenCalledTimes(1);
    const [input] = mockRunPiSession.mock.calls[0];
    // No conversion happened — the recovery is the host's, not the bridge's.
    expect(input.conversationHistory ?? null).toBeNull();
    expect(ctx.options.runtimeKind ?? undefined).toBeUndefined();
  });

  it('a genuinely fresh conversation still takes one plain dispatch with no history', async () => {
    const ctx = makeCtx();

    await runPiEngine(ctx, perms, deps);

    expect(mockRunPiSession).toHaveBeenCalledTimes(1);
    const [input] = mockRunPiSession.mock.calls[0];
    expect(input.conversationHistory ?? null).toBeNull();
    expect(ctx.options.runtimeKind ?? undefined).toBeUndefined();
    expect(ctx.options.legacySdkSessionId ?? undefined).toBeUndefined();
  });
});

describe('runPiEngine — profile-aware durable legacy history (#540)', () => {
  it('seeds from the exact profile-scoped JSONL derived from ORION_DB_PATH', async () => {
    const profileRoot = dirname(dbPath);
    writeClaudeTranscriptAt(
      profileRoot,
      'conv_profile_history',
      'sdk-profile-only',
      'profile-only question',
      'profile-only answer',
    );
    const ctx = makeCtx({
      conversationId: 'conv_profile_history',
      sessionId: 'sdk-profile-only',
    });
    mockRunPiSession.mockImplementation(async () => {
      writePiSession('conv_profile_history', 'pi-profile-seeded');
      return { engine: 'pi-agent', responseText: 'seeded' };
    });

    await runPiEngine(ctx, perms, deps);

    const [input] = mockRunPiSession.mock.calls[0];
    expect(input.conversationHistory).toEqual([
      { role: 'user', content: 'profile-only question' },
      { role: 'assistant', content: 'profile-only answer' },
    ]);
    const guard = (
      legacyHistoryResolver as unknown as {
        isDurableLegacyHistoryResolution?: (value: unknown) => boolean;
      }
    ).isDurableLegacyHistoryResolution;
    expect(typeof guard).toBe('function');
    if (typeof guard === 'function') {
      expect(guard(input.legacyHistoryResolution)).toBe(true);
    }
    expect(input.legacyHistoryResolution?.turns).toEqual(input.conversationHistory);
    // This seam mocks the host. The adapter passes the branded receipt; the
    // host that actually renders it owns the one telemetry emission. The
    // real adapter→host path is covered in run-pi-engine.spec.ts.
    expect(mockPiEmit).not.toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'telemetry',
        event: 'legacyHistoryResolved',
      }),
    );
  });

  it('keeps the Rust-minted DB path query-bound when mutable process profile state changes before resolution', async () => {
    const authoritativeDbPath = dbPath;
    const staleDbPath = join(appData, 'profiles', 'stale-user', 'orion.db');
    writeClaudeTranscriptAt(
      dirname(authoritativeDbPath),
      'conv_query_bound_profile',
      'sdk-query-bound-profile',
      'authoritative profile question',
      'authoritative profile answer',
    );
    const ctx = makeCtx({
      conversationId: 'conv_query_bound_profile',
      sessionId: 'sdk-query-bound-profile',
      runtimeKind: 'unknown',
      legacyHistoryFallback: {
        ...authorityEnvelope(
          'conv_query_bound_profile',
          { sessionId: 'sdk-query-bound-profile' },
        ),
        identityStatus: 'authoritative',
      },
    });
    process.env.ORION_DB_PATH = staleDbPath;
    mockRunPiSession.mockImplementation(async () => {
      writePiSession('conv_query_bound_profile', 'pi-query-bound-profile');
      return { engine: 'pi-agent', responseText: 'seeded' };
    });

    await expect(runPiEngine(ctx, perms, deps)).resolves.toMatchObject({
      responseText: 'seeded',
    });
    expect(mockRunPiSession.mock.calls[0]?.[0]?.conversationHistory).toEqual([
      { role: 'user', content: 'authoritative profile question' },
      { role: 'assistant', content: 'authoritative profile answer' },
    ]);
  });

  it('uses the deterministic bounded DB tail when no exact JSONL exists', async () => {
    const rows = Array.from({ length: 24 }, (_, index) => ({
      id: `m-${String(index).padStart(2, '0')}`,
      role: index % 2 === 0 ? 'user' : 'assistant',
      content: `message-${String(index).padStart(2, '0')}`,
      createdAt: `2026-07-31T12:00:${String(index).padStart(2, '0')}Z`,
    }));
    writeMessageDatabase(rows);
    const ctx = makeCtx({
      conversationId: 'conv_db_history',
      sessionId: 'sdk-db-only',
      legacyHistoryFallback: authorityEnvelope(
        'conv_db_history',
        { sessionId: 'sdk-db-only' },
        rows.slice(-20).map((row) => ({ role: row.role, content: row.content })),
      ),
    });
    mockRunPiSession.mockImplementation(async () => {
      writePiSession('conv_db_history', 'pi-db-seeded');
      return { engine: 'pi-agent', responseText: 'seeded' };
    });

    await runPiEngine(ctx, perms, deps);

    const [input] = mockRunPiSession.mock.calls[0];
    expect(input.conversationHistory).toHaveLength(20);
    expect(input.conversationHistory[0]).toEqual({ role: 'user', content: 'message-04' });
    expect(input.conversationHistory[19]).toEqual({
      role: 'assistant',
      content: 'message-23',
    });
  });

  it('fails closed before dispatch when exact profile and device-root transcripts diverge', async () => {
    writeClaudeTranscriptAt(
      appData,
      'conv_divergent_history',
      'sdk-divergent',
      'device-root question',
      'device-root answer',
    );
    writeClaudeTranscriptAt(
      dirname(dbPath),
      'conv_divergent_history',
      'sdk-divergent',
      'profile question',
      'profile answer',
    );
    const ctx = makeCtx({
      conversationId: 'conv_divergent_history',
      sessionId: 'sdk-divergent',
    });

    await expect(runPiEngine(ctx, perms, deps)).rejects.toMatchObject({
      code: 'LEGACY_HISTORY_AMBIGUOUS',
    });
    expect(mockRunPiSession).not.toHaveBeenCalled();
  });

  it('delegates an already-stamped legacy row without probing or adapter-side history resolution', async () => {
    writeMessageDatabase([
      {
        id: 'db-u',
        role: 'user',
        content: 'database question',
        createdAt: '2026-07-31T12:00:00Z',
      },
      {
        id: 'db-a',
        role: 'assistant',
        content: 'database answer',
        createdAt: '2026-07-31T12:00:01Z',
      },
    ]);
    const ctx = makeCtx({
      conversationId: 'conv_db_history',
      runtimeKind: 'legacy',
      runtimeSessionId: 'runtime-only',
    });
    mockRunPiSession.mockImplementation(async () => {
      writePiSession('conv_db_history', 'pi-db-stamped');
      return { engine: 'pi-agent', responseText: 'seeded' };
    });

    await runPiEngine(ctx, perms, deps);

    expect(mockRunPiSession).toHaveBeenCalledTimes(1);
    const [input] = mockRunPiSession.mock.calls[0];
    expect(input.conversationHistory ?? null).toBeNull();
    expect(input.legacyHistoryResolution ?? null).toBeNull();
    expect(ctx.options.runtimeKind).toBe('legacy');
    expect(ctx.options.legacySdkSessionId ?? null).toBeNull();
    expect(mockPiEmit).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'telemetry', event: 'legacyHistoryResolved' }),
    );
  });

  it('delegates an already-stamped legacy row with an equal session id to the host exactly once', async () => {
    const ctx = makeCtx({
      runtimeKind: 'legacy',
      sessionId: 'runtime-equal',
      runtimeSessionId: 'runtime-equal',
    });

    await expect(runPiEngine(ctx, perms, deps)).resolves.toMatchObject({
      engine: 'pi-agent',
    });
    expect(mockRunPiSession).toHaveBeenCalledTimes(1);
    expect(mockRunPiSession.mock.calls[0][0].conversationHistory ?? null).toBeNull();
  });

  it('feeds profile JSONL and DB sources through the same conversationHistory dispatch shape', async () => {
    const expectedHistory = [
      { role: 'user', content: 'same question' },
      { role: 'assistant', content: 'same answer' },
    ];
    writeClaudeTranscriptAt(
      dirname(dbPath),
      'conv_profile_shape',
      'sdk-profile-shape',
      'same question',
      'same answer',
    );
    writeMessageDatabase([
      {
        id: 'shape-u',
        role: 'user',
        content: 'same question',
        createdAt: '2026-07-31T12:00:00Z',
      },
      {
        id: 'shape-a',
        role: 'assistant',
        content: 'same answer',
        createdAt: '2026-07-31T12:00:01Z',
      },
    ]);
    mockRunPiSession.mockImplementation(async (input: any) => {
      const conversationId = input.deps.ctx.options.conversationId;
      writePiSession(conversationId, `pi-${conversationId}`);
      return { engine: 'pi-agent', responseText: 'seeded' };
    });

    await runPiEngine(
      makeCtx({ conversationId: 'conv_profile_shape', sessionId: 'sdk-profile-shape' }),
      perms,
      deps,
    );
    await runPiEngine(
      makeCtx({
        conversationId: 'conv_db_history',
        sessionId: 'sdk-db-shape',
        legacyHistoryFallback: authorityEnvelope(
          'conv_db_history',
          { sessionId: 'sdk-db-shape' },
          expectedHistory,
        ),
      }),
      perms,
      deps,
    );

    expect(mockRunPiSession).toHaveBeenCalledTimes(2);
    expect(mockRunPiSession.mock.calls[0][0].conversationHistory).toEqual(expectedHistory);
    expect(mockRunPiSession.mock.calls[1][0].conversationHistory).toEqual(expectedHistory);
  });
});

/**
 * Spec 9 (Task 16 review) — the seed must outlive the context-store GC.
 *
 * The conversion seed used to come ONLY from query/conversation-context.mjs,
 * whose `cleanupStaleFiles()` unlinks entries past a 7-day mtime cutoff on
 * every sidecar start. On origin/main that was harmless — a legacy
 * conversation resumed through the Claude SDK's own sdk-sessions JSONL. Under
 * Pi-only every resume goes through this bridge, so the cache became the sole
 * seed input and a conversation untouched for a week converted with NOTHING.
 *
 * The GC and the writer below are REAL, not simulated: the context entry is
 * written by the module's own writer, aged past the cutoff, and deleted by the
 * real GC. What the conversion then seeds must come from the durable Claude
 * JSONL, which 75045c1a4 guarantees is never deleted.
 */
describe('runPiEngine — legacy seed survives the context-store GC (Spec 9)', () => {
  const CONVERSATION_ID = 'conv_classify';
  const SDK_SESSION_ID = 'sdk-legacy-aged';

  function contextDir() {
    return join(appData, 'context');
  }

  /** Write a real-shaped Claude transcript for the conversation. */
  function writeClaudeTranscript() {
    const dir = join(
      appData,
      'sdk-sessions',
      CONVERSATION_ID,
      'projects',
      '-Users-sid-Orion-vaults-uid',
    );
    mkdirSync(dir, { recursive: true });
    const entries = [
      { type: 'queue-operation', operation: 'enqueue' },
      {
        type: 'user',
        isSidechain: false,
        message: { role: 'user', content: [{ type: 'text', text: 'What did we decide?' }] },
      },
      {
        type: 'assistant',
        isSidechain: false,
        message: { role: 'assistant', content: [{ type: 'text', text: 'We decided three steps.' }] },
      },
    ];
    writeFileSync(
      join(dir, `${SDK_SESSION_ID}.jsonl`),
      entries.map((e) => JSON.stringify(e)).join('\n') + '\n',
    );
  }

  beforeEach(() => {
    resetContextStore();
    configureContextStore({ contextDir: contextDir(), debounceMs: 0 });
  });

  afterEach(() => {
    resetContextStore();
  });

  it('an aged context entry is GC-deleted, and the conversion still seeds from the durable JSONL', async () => {
    // 1) A real context entry, written by the store's own writer.
    recordUserMessage(CONVERSATION_ID, 'What did we decide?');
    recordAssistantMessage(CONVERSATION_ID, 'We decided three steps.');
    flushAll();
    const contextFile = join(contextDir(), `${CONVERSATION_ID}.json`);
    expect(existsSync(contextFile)).toBe(true);

    // 2) Age it past the 7-day cutoff and run the REAL GC.
    const aged = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    utimesSync(contextFile, aged, aged);
    cleanupStaleFiles();
    expect(existsSync(contextFile)).toBe(false);

    // Post-GC state after a restart: the store is live but has nothing for
    // this conversation. Any history now MUST come from the JSONL.
    resetContextStore();
    configureContextStore({ contextDir: contextDir(), debounceMs: 0 });
    expect(hasContext(CONVERSATION_ID)).toBe(false);

    // 3) The durable Claude transcript — never deleted (75045c1a4).
    writeClaudeTranscript();

    const ctx = makeCtx({ sessionId: SDK_SESSION_ID });
    mockRunPiSession.mockImplementation(async () => {
      writePiSession(CONVERSATION_ID, 'pi-seeded-aged');
      return { engine: 'pi-agent', responseText: 'seeded' };
    });

    await runPiEngine(ctx, perms, deps);

    expect(mockRunPiSession).toHaveBeenCalledTimes(1);
    const [input] = mockRunPiSession.mock.calls[0];
    expect(input.conversationHistory).toEqual([
      { role: 'user', content: 'What did we decide?' },
      { role: 'assistant', content: 'We decided three steps.' },
    ]);
    expect(ctx.options.runtimeKind).toBe('legacy');
    expect(ctx.options.legacySdkSessionId).toBe(SDK_SESSION_ID);
  });

  it('durable exact history wins over a live cache for an explicit legacy identity', async () => {
    recordUserMessage(CONVERSATION_ID, 'live cache question');
    recordAssistantMessage(CONVERSATION_ID, 'live cache answer');
    flushAll();
    writeClaudeTranscript();

    const ctx = makeCtx({ sessionId: SDK_SESSION_ID });
    mockRunPiSession.mockImplementation(async () => {
      writePiSession(CONVERSATION_ID, 'pi-seeded-live');
      return { engine: 'pi-agent', responseText: 'seeded' };
    });

    await runPiEngine(ctx, perms, deps);

    const [input] = mockRunPiSession.mock.calls[0];
    expect(input.conversationHistory?.map((t: { content: string }) => t.content)).toEqual([
      'What did we decide?',
      'We decided three steps.',
    ]);
  });

  it('a recognized legacy identity with no durable history fails closed before dispatch', async () => {
    const ctx = makeCtx({ sessionId: 'sdk-no-artifacts' });

    await expect(runPiEngine(ctx, perms, deps)).rejects.toMatchObject({
      code: 'LEGACY_HISTORY_UNAVAILABLE',
    });
    expect(mockRunPiSession).not.toHaveBeenCalled();
    expect(ctx.options.runtimeKind ?? undefined).toBeUndefined();
  });
});
