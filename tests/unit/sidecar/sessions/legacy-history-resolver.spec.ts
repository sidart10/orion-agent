import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import {
  closeSync,
  mkdtempSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  realpathSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import {
  classifyLegacyHistoryIdentity,
  isLegacyHistoryError,
  LegacyHistoryError,
  resolveLegacyConversationHistory as resolveLegacyConversationHistoryRaw,
} from '../../../../src-tauri/sidecar/sessions/legacy-history-resolver.mjs';
import * as legacyHistoryResolver from '../../../../src-tauri/sidecar/sessions/legacy-history-resolver.mjs';

const require_ = createRequire(import.meta.url);
const { DatabaseSync } = require_('node:sqlite');

let appData = '';
let dbPath = '';
let escapeRoot = '';

function transcriptBytes(userContent: string, assistantContent: string) {
  return [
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
  ]
    .map((entry) => JSON.stringify(entry))
    .join('\n') + '\n';
}

function writeExactTranscript(
  root: string,
  conversationId: string,
  sdkSessionId: string,
  bytes: string,
) {
  const dir = join(root, 'sdk-sessions', conversationId, 'projects', '-project');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${sdkSessionId}.jsonl`);
  writeFileSync(path, bytes);
  return path;
}

function writeSparseTranscriptAtSize(path: string, size: number, bytes: string) {
  writeFileSync(path, 'x');
  truncateSync(path, size);
  const tail = Buffer.from(`\n${bytes}`);
  const fd = openSync(path, 'r+');
  try {
    writeSync(fd, tail, 0, tail.length, size - tail.length);
  } finally {
    closeSync(fd);
  }
}

function createMessagesDb() {
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT,
      created_at TEXT NOT NULL
    )
  `);
  return db;
}

function authorityEnvelope(
  conversationId: string,
  legacySdkSessionId: string | null,
  turns: Array<{ role: 'user' | 'assistant'; content: string }> = [],
  overrides: Record<string, unknown> = {},
) {
  return {
    identityStatus: 'authoritative',
    conversationId,
    runtimeKind: 'legacy',
    sdkSessionId: legacySdkSessionId,
    sessionId: legacySdkSessionId,
    runtimeSessionId: null,
    legacySdkSessionId,
    databasePath: dbPath,
    databaseStatus: turns.length > 0 ? 'available' : 'unavailable',
    turns,
    ...overrides,
  };
}

function resolveLegacyConversationHistory(
  params: Record<string, unknown> & {
    conversationId: string;
    legacySdkSessionId?: string | null;
    databaseFallback?: unknown;
  },
) {
  const fallback =
    params.databaseFallback ??
    authorityEnvelope(
      params.conversationId,
      params.legacySdkSessionId ?? null,
    );
  const authority = fallback as Record<string, unknown>;
  return resolveLegacyConversationHistoryRaw({
    ...params,
    sessionId: params.sessionId ?? authority.sessionId ?? null,
    runtimeKind: params.runtimeKind ?? authority.runtimeKind ?? 'unknown',
    runtimeSessionId: params.runtimeSessionId ?? authority.runtimeSessionId ?? null,
    queryLegacySdkSessionId:
      params.queryLegacySdkSessionId ?? authority.legacySdkSessionId ?? null,
    databaseFallback: fallback,
  });
}

beforeEach(() => {
  appData = realpathSync(mkdtempSync(join(tmpdir(), 'orion-legacy-history-')));
  escapeRoot = realpathSync(mkdtempSync(join(tmpdir(), 'orion-legacy-escape-')));
  dbPath = join(appData, 'profiles', 'active-user', 'orion.db');
});

afterEach(() => {
  rmSync(appData, { recursive: true, force: true });
  rmSync(escapeRoot, { recursive: true, force: true });
});

describe('resolveLegacyConversationHistory', () => {
  it('prefers the profile copy, records an identical device copy as an alias, and freezes evidence', () => {
    const bytes = transcriptBytes('profile question', 'profile answer');
    const selectedPath = writeExactTranscript(
      dirname(dbPath),
      'conv_alias',
      'sdk-alias',
      bytes,
    );
    writeExactTranscript(appData, 'conv_alias', 'sdk-alias', bytes);
    const sourceBefore = readFileSync(selectedPath);

    const resolved = resolveLegacyConversationHistory({
      conversationId: 'conv_alias',
      legacySdkSessionId: 'sdk-alias',
      dbPath,
      appDataDir: appData,
    });

    expect(resolved.turns).toEqual([
      { role: 'user', content: 'profile question' },
      { role: 'assistant', content: 'profile answer' },
    ]);
    expect(resolved.evidence).toEqual({
      sourceKind: 'profile-jsonl',
      turnCount: 2,
      turnsSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      aliases: ['device-jsonl'],
    });
    expect(Object.isFrozen(resolved)).toBe(true);
    expect(Object.isFrozen(resolved.turns)).toBe(true);
    expect(Object.isFrozen(resolved.turns[0])).toBe(true);
    expect(Object.isFrozen(resolved.evidence)).toBe(true);
    expect(Object.isFrozen(resolved.evidence.aliases)).toBe(true);
    expect(JSON.stringify(resolved.evidence)).not.toContain(appData);
    expect(JSON.stringify(resolved.evidence)).not.toContain('profile question');
    expect(readFileSync(selectedPath)).toEqual(sourceBefore);
  });

  it('exports the shared typed-error predicate used by both runtime callers', () => {
    expect(isLegacyHistoryError(new LegacyHistoryError('LEGACY_HISTORY_UNAVAILABLE'))).toBe(
      true,
    );
    expect(isLegacyHistoryError(new Error('ordinary failure'))).toBe(false);
  });

  it('brands only genuine durable resolver receipts and rejects copied or fabricated objects', () => {
    writeExactTranscript(
      dirname(dbPath),
      'conv_receipt_brand',
      'sdk-receipt-brand',
      transcriptBytes('durable question', 'durable answer'),
    );
    const resolved = resolveLegacyConversationHistory({
      conversationId: 'conv_receipt_brand',
      legacySdkSessionId: 'sdk-receipt-brand',
      dbPath,
      appDataDir: appData,
    });
    const guard = (
      legacyHistoryResolver as unknown as {
        isDurableLegacyHistoryResolution?: (value: unknown) => boolean;
      }
    ).isDurableLegacyHistoryResolution;

    expect(typeof guard).toBe('function');
    if (typeof guard !== 'function') return;
    expect(guard(resolved)).toBe(true);
    expect(guard({ ...resolved })).toBe(false);
    expect(
      guard({
        turns: resolved.turns,
        evidence: resolved.evidence,
      }),
    ).toBe(false);
  });

  it('binds a receipt to conversation + legacy id and consumes it exactly once', () => {
    writeExactTranscript(
      dirname(dbPath),
      'conv_bound_receipt_a',
      'sdk-bound-receipt-a',
      transcriptBytes('bound A question', 'bound A answer'),
    );
    const receipt = resolveLegacyConversationHistory({
      conversationId: 'conv_bound_receipt_a',
      legacySdkSessionId: 'sdk-bound-receipt-a',
      dbPath,
      appDataDir: appData,
    });
    const api = legacyHistoryResolver as unknown as {
      isDurableLegacyHistoryResolution?: (
        value: unknown,
        identity?: { conversationId: string; legacySdkSessionId: string | null },
      ) => boolean;
      consumeDurableLegacyHistoryResolution?: (
        value: unknown,
        identity: { conversationId: string; legacySdkSessionId: string | null },
      ) => unknown;
    };
    const matchingIdentity = {
      conversationId: 'conv_bound_receipt_a',
      legacySdkSessionId: 'sdk-bound-receipt-a',
    };
    const wrongIdentity = {
      conversationId: 'conv_bound_receipt_b',
      legacySdkSessionId: 'sdk-bound-receipt-b',
    };

    expect(typeof api.consumeDurableLegacyHistoryResolution).toBe('function');
    if (typeof api.consumeDurableLegacyHistoryResolution !== 'function') return;
    expect(api.isDurableLegacyHistoryResolution?.(receipt, matchingIdentity)).toBe(true);
    expect(api.isDurableLegacyHistoryResolution?.(receipt, wrongIdentity)).toBe(false);
    expect(api.consumeDurableLegacyHistoryResolution(receipt, wrongIdentity)).toBeNull();
    expect(
      api.consumeDurableLegacyHistoryResolution({ ...receipt }, matchingIdentity),
    ).toBeNull();
    expect(api.consumeDurableLegacyHistoryResolution(receipt, matchingIdentity)).toBe(receipt);
    expect(api.consumeDurableLegacyHistoryResolution(receipt, matchingIdentity)).toBeNull();
  });

  it('treats an explicit null legacy id as part of receipt identity and one-shot state', () => {
    const db = createMessagesDb();
    try {
      db.prepare(
        `INSERT INTO messages (id, conversation_id, role, content, created_at)
         VALUES ('m-null-receipt', 'conv_null_receipt', 'user', 'nullable identity',
                 '2026-07-31T12:00:00Z')`,
      ).run();
    } finally {
      db.close();
    }
    const receipt = resolveLegacyConversationHistory({
      conversationId: 'conv_null_receipt',
      legacySdkSessionId: null,
      dbPath,
      appDataDir: appData,
      databaseFallback: authorityEnvelope('conv_null_receipt', null, [
        { role: 'user', content: 'nullable identity' },
      ]),
    });
    const api = legacyHistoryResolver as unknown as {
      isDurableLegacyHistoryResolution?: (
        value: unknown,
        identity?: { conversationId: string; legacySdkSessionId: string | null },
      ) => boolean;
      consumeDurableLegacyHistoryResolution?: (
        value: unknown,
        identity: { conversationId: string; legacySdkSessionId: string | null },
      ) => unknown;
    };
    const nullableIdentity = {
      conversationId: 'conv_null_receipt',
      legacySdkSessionId: null,
    };

    expect(typeof api.consumeDurableLegacyHistoryResolution).toBe('function');
    if (typeof api.consumeDurableLegacyHistoryResolution !== 'function') return;
    expect(api.isDurableLegacyHistoryResolution?.(receipt, nullableIdentity)).toBe(true);
    expect(
      api.isDurableLegacyHistoryResolution?.(receipt, {
        conversationId: 'conv_null_receipt',
        legacySdkSessionId: 'not-null',
      }),
    ).toBe(false);
    expect(api.consumeDurableLegacyHistoryResolution(receipt, nullableIdentity)).toBe(receipt);
    expect(api.consumeDurableLegacyHistoryResolution(receipt, nullableIdentity)).toBeNull();
  });

  it.each([
    [
      { runtimeKind: 'legacy' },
      { recognized: true, legacySdkSessionId: null },
    ],
    [
      { runtimeKind: 'legacy', sessionId: 'same', runtimeSessionId: 'same' },
      { recognized: true, legacySdkSessionId: null },
    ],
    [
      { runtimeKind: 'unknown', sessionId: 'sdk-distinct', runtimeSessionId: 'pi-runtime' },
      { recognized: true, legacySdkSessionId: 'sdk-distinct' },
    ],
    [
      {
        runtimeKind: 'pi',
        legacySdkSessionId: 'sdk-explicit',
        runtimeSessionId: 'pi-runtime',
      },
      { recognized: true, legacySdkSessionId: 'sdk-explicit' },
    ],
    [
      { runtimeKind: 'unknown', sessionId: 'same', runtimeSessionId: 'same' },
      { recognized: false, legacySdkSessionId: null },
    ],
  ])('centralizes legacy identity classification for %j', (options, expected) => {
    expect(classifyLegacyHistoryIdentity(options)).toEqual(expected);
  });

  it('reads only the deterministic bounded DB tail and caps each content row', () => {
    const db = createMessagesDb();
    try {
      const insert = db.prepare(`
        INSERT INTO messages (id, conversation_id, role, content, created_at)
        VALUES (?, 'conv_db', ?, ?, ?)
      `);
      for (let index = 0; index < 5; index += 1) {
        insert.run(
          `m-${index}`,
          index % 2 === 0 ? 'user' : 'assistant',
          index === 4 ? 'x'.repeat(5000) : `message-${index}`,
          `2026-07-31T12:00:0${index === 4 ? 3 : index}Z`,
        );
      }
      insert.run('m-system', 'system', 'must not seed', '2026-07-31T12:00:09Z');
      insert.run('m-blank', 'user', '   ', '2026-07-31T12:00:10Z');
    } finally {
      db.close();
    }

    const resolved = resolveLegacyConversationHistory({
      conversationId: 'conv_db',
      legacySdkSessionId: 'sdk-db',
      dbPath,
      appDataDir: appData,
      maxTurns: 2,
      databaseFallback: authorityEnvelope('conv_db', 'sdk-db', [
        { role: 'user', content: 'message-0' },
        { role: 'assistant', content: 'message-1' },
        { role: 'user', content: 'message-2' },
        { role: 'assistant', content: 'message-3' },
        { role: 'user', content: 'x'.repeat(1501) },
      ]),
    });

    expect(resolved.evidence.sourceKind).toBe('database');
    expect(resolved.turns).toHaveLength(2);
    expect(resolved.turns[0]).toEqual({ role: 'assistant', content: 'message-3' });
    expect(resolved.turns[1].role).toBe('user');
    expect(resolved.turns[1].content).toHaveLength(1501);
  });

  it('allows a recognized legacy row without a legacy id to use DB fallback', () => {
    const db = createMessagesDb();
    try {
      db.prepare(
        `INSERT INTO messages (id, conversation_id, role, content, created_at)
         VALUES ('m-db-only', 'conv_db_without_id', 'user', 'database only',
                 '2026-07-31T12:00:00Z')`,
      ).run();
    } finally {
      db.close();
    }

    const resolved = resolveLegacyConversationHistory({
      conversationId: 'conv_db_without_id',
      legacySdkSessionId: null,
      dbPath,
      appDataDir: appData,
      databaseFallback: authorityEnvelope('conv_db_without_id', null, [
        { role: 'user', content: 'database only' },
      ]),
    });

    expect(resolved.evidence.sourceKind).toBe('database');
    expect(resolved.turns).toEqual([{ role: 'user', content: 'database only' }]);
  });

  it.each([
    ['another conversation', 'conversation'],
    ['another database path', 'database'],
    ['a different normalized legacy identity', 'identity'],
  ] as const)('rejects an authority envelope bound to %s before accepting exact JSONL', (_, mismatch) => {
    writeExactTranscript(
      dirname(dbPath),
      'conv_authority',
      'sdk-authority',
      transcriptBytes('exact history must not bypass authority', 'exact answer'),
    );
    const fallback =
      mismatch === 'conversation'
        ? authorityEnvelope('conv_authority_other', 'sdk-authority')
        : mismatch === 'database'
          ? authorityEnvelope('conv_authority', 'sdk-authority', [], {
              databasePath: join(escapeRoot, 'orion.db'),
            })
          : authorityEnvelope('conv_authority', 'sdk-authority-other');

    expect(() =>
      resolveLegacyConversationHistoryRaw({
        conversationId: 'conv_authority',
        legacySdkSessionId: 'sdk-authority',
        dbPath,
        appDataDir: appData,
        databaseFallback: fallback,
      }),
    ).toThrowError(expect.objectContaining({ code: 'LEGACY_HISTORY_UNSAFE_PATH' }));
  });

  it('requires a host authority envelope before accepting exact JSONL', () => {
    writeExactTranscript(
      dirname(dbPath),
      'conv_missing_authority',
      'sdk-missing-authority',
      transcriptBytes('untrusted exact question', 'untrusted exact answer'),
    );

    expect(() =>
      resolveLegacyConversationHistoryRaw({
        conversationId: 'conv_missing_authority',
        legacySdkSessionId: 'sdk-missing-authority',
        dbPath,
        appDataDir: appData,
      }),
    ).toThrowError(expect.objectContaining({ code: 'LEGACY_HISTORY_UNSAFE_PATH' }));
  });

  it('rejects recognized legacy JSONL when active-DB conversation membership is not authoritative', () => {
    writeExactTranscript(
      dirname(dbPath),
      'conv_missing_membership',
      'sdk-missing-membership',
      transcriptBytes('shared-device history must stay private', 'must not seed'),
    );

    expect(() =>
      resolveLegacyConversationHistoryRaw({
        conversationId: 'conv_missing_membership',
        sessionId: 'sdk-missing-membership',
        runtimeKind: 'legacy',
        runtimeSessionId: null,
        legacySdkSessionId: 'sdk-missing-membership',
        dbPath,
        appDataDir: appData,
        databaseFallback: authorityEnvelope(
          'conv_missing_membership',
          'sdk-missing-membership',
          [],
          { identityStatus: 'missing', runtimeKind: 'legacy' },
        ),
      }),
    ).toThrowError(expect.objectContaining({ code: 'LEGACY_HISTORY_UNSAFE_PATH' }));
  });

  it('rejects a recognized legacy identity splice before enumerating either JSONL root', () => {
    writeExactTranscript(
      dirname(dbPath),
      'conv_identity_splice',
      'sdk-identity-splice',
      transcriptBytes('spliced history must stay private', 'must not seed'),
    );

    expect(() =>
      resolveLegacyConversationHistoryRaw({
        conversationId: 'conv_identity_splice',
        sessionId: 'runtime-from-another-conversation',
        runtimeKind: 'legacy',
        runtimeSessionId: 'runtime-from-another-conversation',
        legacySdkSessionId: 'sdk-identity-splice',
        dbPath,
        appDataDir: appData,
        databaseFallback: authorityEnvelope(
          'conv_identity_splice',
          'sdk-identity-splice',
          [],
          {
            identityStatus: 'authoritative',
            runtimeKind: 'legacy',
            sessionId: 'canonical-runtime',
            runtimeSessionId: 'canonical-runtime',
          },
        ),
      }),
    ).toThrowError(expect.objectContaining({ code: 'LEGACY_HISTORY_UNSAFE_PATH' }));
  });

  it('accepts an unavailable matching authority envelope while exact JSONL wins', () => {
    writeExactTranscript(
      dirname(dbPath),
      'conv_unavailable_authority',
      'sdk-unavailable-authority',
      transcriptBytes('exact authority question', 'exact authority answer'),
    );

    const resolved = resolveLegacyConversationHistoryRaw({
      conversationId: 'conv_unavailable_authority',
      sessionId: 'sdk-unavailable-authority',
      runtimeKind: 'legacy',
      runtimeSessionId: null,
      legacySdkSessionId: 'sdk-unavailable-authority',
      dbPath,
      appDataDir: appData,
      databaseFallback: authorityEnvelope(
        'conv_unavailable_authority',
        'sdk-unavailable-authority',
      ),
    });

    expect(resolved.evidence.sourceKind).toBe('profile-jsonl');
    expect(resolved.turns).toEqual([
      { role: 'user', content: 'exact authority question' },
      { role: 'assistant', content: 'exact authority answer' },
    ]);
  });

  it('normalizes boundary whitespace and counts database content in Unicode code points', () => {
    const emojiContent = '😀'.repeat(1501);
    const resolved = resolveLegacyConversationHistoryRaw({
      conversationId: 'conv_unicode_authority',
      sessionId: 'sdk-unicode-authority',
      runtimeKind: 'legacy',
      runtimeSessionId: null,
      legacySdkSessionId: 'sdk-unicode-authority',
      dbPath,
      appDataDir: appData,
      databaseFallback: authorityEnvelope(
        'conv_unicode_authority',
        'sdk-unicode-authority',
        [{ role: 'user', content: `\ufeff\t${emojiContent}\u00a0\n` }],
      ),
    });

    expect(resolved.evidence.sourceKind).toBe('database');
    expect(resolved.turns[0].content).toBe(emojiContent);
    expect(Array.from(resolved.turns[0].content)).toHaveLength(1501);
  });

  it.each([
    [
      'more than 20 rows',
      () =>
        authorityEnvelope(
          'conv_authority_limits',
          'sdk-authority-limits',
          Array.from({ length: 21 }, (_, index) => ({
            role: index % 2 === 0 ? ('user' as const) : ('assistant' as const),
            content: `turn-${index}`,
          })),
        ),
      'LEGACY_HISTORY_LIMIT_EXCEEDED',
    ],
    [
      'content over 1501 characters',
      () =>
        authorityEnvelope('conv_authority_limits', 'sdk-authority-limits', [
          { role: 'user', content: 'x'.repeat(1502) },
        ]),
      'LEGACY_HISTORY_UNSAFE_PATH',
    ],
    [
      'turns on an unavailable database',
      () =>
        authorityEnvelope('conv_authority_limits', 'sdk-authority-limits', [], {
          databaseStatus: 'unavailable',
          turns: [{ role: 'user', content: 'must not be accepted' }],
        }),
      'LEGACY_HISTORY_UNSAFE_PATH',
    ],
  ])('rejects an authority envelope with %s', (_, createFallback, expectedCode) => {
    expect(() =>
      resolveLegacyConversationHistoryRaw({
        conversationId: 'conv_authority_limits',
        sessionId: 'sdk-authority-limits',
        runtimeKind: 'legacy',
        runtimeSessionId: null,
        legacySdkSessionId: 'sdk-authority-limits',
        dbPath,
        appDataDir: appData,
        databaseFallback: createFallback(),
      }),
    ).toThrowError(expect.objectContaining({ code: expectedCode }));
  });

  it('accepts the device root only and never enumerates another profile UID', () => {
    writeExactTranscript(
      appData,
      'conv_device_only',
      'sdk-device-only',
      transcriptBytes('device question', 'device answer'),
    );
    const deviceResolved = resolveLegacyConversationHistory({
      conversationId: 'conv_device_only',
      legacySdkSessionId: 'sdk-device-only',
      dbPath,
      appDataDir: appData,
    });
    expect(deviceResolved.evidence.sourceKind).toBe('device-jsonl');

    writeExactTranscript(
      join(appData, 'profiles', 'other-user'),
      'conv_other_uid',
      'sdk-other-uid',
      transcriptBytes('other uid secret', 'must not be read'),
    );
    expect(() =>
      resolveLegacyConversationHistory({
        conversationId: 'conv_other_uid',
        legacySdkSessionId: 'sdk-other-uid',
        dbPath,
        appDataDir: appData,
      }),
    ).toThrowError(expect.objectContaining({ code: 'LEGACY_HISTORY_UNAVAILABLE' }));
  });

  it('rejects traversal-shaped identities with a non-sensitive typed error', () => {
    expect(() =>
      resolveLegacyConversationHistory({
        conversationId: '../../other-user',
        legacySdkSessionId: '../sdk-secret',
        dbPath,
        appDataDir: appData,
      }),
    ).toThrowError(expect.objectContaining({ code: 'LEGACY_HISTORY_INVALID_INPUT' }));
  });

  it('rejects a symlinked exact transcript that escapes the selected root', () => {
    const outsidePath = join(escapeRoot, 'outside.jsonl');
    writeFileSync(outsidePath, transcriptBytes('outside secret', 'outside answer'));
    const allowedDir = join(
      dirname(dbPath),
      'sdk-sessions',
      'conv_symlink_file',
      'projects',
      '-project',
    );
    mkdirSync(allowedDir, { recursive: true });
    symlinkSync(outsidePath, join(allowedDir, 'sdk-symlink-file.jsonl'));

    expect(() =>
      resolveLegacyConversationHistory({
        conversationId: 'conv_symlink_file',
        legacySdkSessionId: 'sdk-symlink-file',
        dbPath,
        appDataDir: appData,
      }),
    ).toThrowError(expect.objectContaining({ code: 'LEGACY_HISTORY_UNSAFE_PATH' }));
  });

  it.each(['sdk-sessions', 'projects'] as const)(
    'rejects a symlinked %s root that escapes the active profile',
    (boundary) => {
      const conversationId = `conv_symlink_${boundary.replace('-', '_')}`;
      const sdkSessionId = `sdk-${boundary}`;
      const profileRoot = dirname(dbPath);
      if (boundary === 'sdk-sessions') {
        const outsideSdkRoot = join(escapeRoot, 'outside-sdk-sessions');
        const outsideProject = join(
          outsideSdkRoot,
          conversationId,
          'projects',
          '-project',
        );
        mkdirSync(outsideProject, { recursive: true });
        writeFileSync(
          join(outsideProject, `${sdkSessionId}.jsonl`),
          transcriptBytes('outside sdk root', 'must not seed'),
        );
        mkdirSync(profileRoot, { recursive: true });
        symlinkSync(outsideSdkRoot, join(profileRoot, 'sdk-sessions'));
      } else {
        const outsideProjectsRoot = join(escapeRoot, 'outside-projects');
        const outsideProject = join(outsideProjectsRoot, '-project');
        mkdirSync(outsideProject, { recursive: true });
        writeFileSync(
          join(outsideProject, `${sdkSessionId}.jsonl`),
          transcriptBytes('outside projects root', 'must not seed'),
        );
        const conversationRoot = join(profileRoot, 'sdk-sessions', conversationId);
        mkdirSync(conversationRoot, { recursive: true });
        symlinkSync(outsideProjectsRoot, join(conversationRoot, 'projects'));
      }

      expect(() =>
        resolveLegacyConversationHistory({
          conversationId,
          legacySdkSessionId: sdkSessionId,
          dbPath,
          appDataDir: appData,
        }),
      ).toThrowError(expect.objectContaining({ code: 'LEGACY_HISTORY_UNSAFE_PATH' }));
    },
  );

  it('bounds project entries before filesystem work can grow unbounded', () => {
    const profileRoot = dirname(dbPath);
    const projectsRoot = join(
      profileRoot,
      'sdk-sessions',
      'conv_project_limit',
      'projects',
    );
    for (let index = 0; index < 257; index += 1) {
      mkdirSync(join(projectsRoot, `project-${String(index).padStart(3, '0')}`), {
        recursive: true,
      });
    }
    expect(() =>
      resolveLegacyConversationHistory({
        conversationId: 'conv_project_limit',
        legacySdkSessionId: 'sdk-project-limit',
        dbPath,
        appDataDir: appData,
      }),
    ).toThrowError(expect.objectContaining({ code: 'LEGACY_HISTORY_LIMIT_EXCEEDED' }));
  });

  it('bounds exact candidate count before hashing can grow unbounded', () => {
    const profileRoot = dirname(dbPath);
    for (let index = 0; index < 17; index += 1) {
      const projectDir = join(
        profileRoot,
        'sdk-sessions',
        'conv_candidate_limit',
        'projects',
        `project-${String(index).padStart(2, '0')}`,
      );
      mkdirSync(projectDir, { recursive: true });
      writeFileSync(
        join(projectDir, 'sdk-candidate-limit.jsonl'),
        transcriptBytes('same question', 'same answer'),
      );
    }
    expect(() =>
      resolveLegacyConversationHistory({
        conversationId: 'conv_candidate_limit',
        legacySdkSessionId: 'sdk-candidate-limit',
        dbPath,
        appDataDir: appData,
      }),
    ).toThrowError(expect.objectContaining({ code: 'LEGACY_HISTORY_LIMIT_EXCEEDED' }));
  });

  it('caps cumulative exact-candidate bytes at 32 MiB before hashing all aliases', () => {
    const profileRoot = dirname(dbPath);
    const bytes = transcriptBytes('same cumulative question', 'same cumulative answer');
    for (let index = 0; index < 3; index += 1) {
      const projectDir = join(
        profileRoot,
        'sdk-sessions',
        'conv_cumulative_bytes',
        'projects',
        `project-${index}`,
      );
      mkdirSync(projectDir, { recursive: true });
      writeSparseTranscriptAtSize(
        join(projectDir, 'sdk-cumulative-bytes.jsonl'),
        11 * 1024 * 1024,
        bytes,
      );
    }

    expect(() =>
      resolveLegacyConversationHistory({
        conversationId: 'conv_cumulative_bytes',
        legacySdkSessionId: 'sdk-cumulative-bytes',
        dbPath,
        appDataDir: appData,
      }),
    ).toThrowError(expect.objectContaining({ code: 'LEGACY_HISTORY_LIMIT_EXCEEDED' }));
  });

  it('accepts exactly 16 MiB but rejects a transcript one byte over the file cap', () => {
    const cap = 16 * 1024 * 1024;
    const atCapPath = writeExactTranscript(
      dirname(dbPath),
      'conv_at_cap',
      'sdk-at-cap',
      transcriptBytes('placeholder', 'placeholder'),
    );
    writeSparseTranscriptAtSize(
      atCapPath,
      cap,
      transcriptBytes('at-cap question', 'at-cap answer'),
    );
    expect(
      resolveLegacyConversationHistory({
        conversationId: 'conv_at_cap',
        legacySdkSessionId: 'sdk-at-cap',
        dbPath,
        appDataDir: appData,
      }).turns,
    ).toEqual([
      { role: 'user', content: 'at-cap question' },
      { role: 'assistant', content: 'at-cap answer' },
    ]);

    const overCapPath = writeExactTranscript(
      dirname(dbPath),
      'conv_over_cap',
      'sdk-over-cap',
      transcriptBytes('placeholder', 'placeholder'),
    );
    writeSparseTranscriptAtSize(
      overCapPath,
      cap + 1,
      transcriptBytes('over-cap secret', 'must not seed'),
    );
    expect(() =>
      resolveLegacyConversationHistory({
        conversationId: 'conv_over_cap',
        legacySdkSessionId: 'sdk-over-cap',
        dbPath,
        appDataDir: appData,
      }),
    ).toThrowError(expect.objectContaining({ code: 'LEGACY_HISTORY_LIMIT_EXCEEDED' }));
  });

  it('normalizes JSONL content and tools before freezing and hashing evidence', () => {
    const toolBlocks = Array.from({ length: 100 }, (_, index) => ({
      type: 'tool_use',
      id: `tool-${index}`,
      name: index === 0 ? 'T'.repeat(500) : `Tool${index}`,
    }));
    const bytes = [
      {
        type: 'user',
        message: { role: 'user', content: [{ type: 'text', text: '😀'.repeat(5_000) }] },
      },
      {
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'a'.repeat(5_000) }, ...toolBlocks],
        },
      },
    ].map((entry) => JSON.stringify(entry)).join('\n') + '\n';
    writeExactTranscript(dirname(dbPath), 'conv_normalized', 'sdk-normalized', bytes);

    const resolved = resolveLegacyConversationHistory({
      conversationId: 'conv_normalized',
      legacySdkSessionId: 'sdk-normalized',
      dbPath,
      appDataDir: appData,
    });

    expect(Array.from(resolved.turns[0].content)).toHaveLength(1501);
    expect(resolved.turns[0].content).toBe('😀'.repeat(1501));
    expect(resolved.turns[1].content).toHaveLength(1501);
    expect(resolved.turns[1].tools).toHaveLength(64);
    expect(resolved.turns[1].tools?.[0].name).toHaveLength(200);
    expect(resolved.evidence.turnsSha256).toBe(
      createHash('sha256').update(JSON.stringify(resolved.turns)).digest('hex'),
    );
  });

  it('fails closed on a malformed exact transcript without exposing bytes or paths', () => {
    writeExactTranscript(
      dirname(dbPath),
      'conv_malformed',
      'sdk-malformed',
      '{not valid json\n',
    );
    let failure: unknown;
    try {
      resolveLegacyConversationHistory({
        conversationId: 'conv_malformed',
        legacySdkSessionId: 'sdk-malformed',
        dbPath,
        appDataDir: appData,
      });
    } catch (error) {
      failure = error;
    }
    expect(failure).toMatchObject({ code: 'LEGACY_HISTORY_UNAVAILABLE' });
    expect(String(failure)).not.toContain(appData);
    expect(String(failure)).not.toContain('not valid json');
  });

  it('fails closed with non-sensitive typed errors for divergent or unavailable history', () => {
    writeExactTranscript(
      dirname(dbPath),
      'conv_ambiguous',
      'sdk-ambiguous',
      transcriptBytes('profile secret', 'profile answer'),
    );
    writeExactTranscript(
      appData,
      'conv_ambiguous',
      'sdk-ambiguous',
      transcriptBytes('device secret', 'device answer'),
    );

    let ambiguous: unknown;
    try {
      resolveLegacyConversationHistory({
        conversationId: 'conv_ambiguous',
        legacySdkSessionId: 'sdk-ambiguous',
        dbPath,
        appDataDir: appData,
      });
    } catch (error) {
      ambiguous = error;
    }
    expect(ambiguous).toBeInstanceOf(LegacyHistoryError);
    expect(ambiguous).toMatchObject({ code: 'LEGACY_HISTORY_AMBIGUOUS' });
    expect(String(ambiguous)).not.toContain('secret');
    expect(String(ambiguous)).not.toContain(appData);

    // A different transcript in the same conversation is never a
    // newest-file fallback for the requested legacy identity.
    writeExactTranscript(
      appData,
      'conv_missing',
      'sdk-unrelated',
      transcriptBytes('unrelated question', 'unrelated answer'),
    );
    expect(() =>
      resolveLegacyConversationHistory({
        conversationId: 'conv_missing',
        legacySdkSessionId: 'sdk-missing',
        dbPath,
        appDataDir: appData,
      }),
    ).toThrowError(
      expect.objectContaining({ code: 'LEGACY_HISTORY_UNAVAILABLE' }),
    );
  });
});
