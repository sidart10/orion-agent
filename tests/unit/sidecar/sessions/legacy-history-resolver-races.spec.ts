import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const fsRace = vi.hoisted(() => ({
  actual: null as typeof import('node:fs') | null,
  exactPath: null as string | null,
  beforeExactOpen: null as (() => void) | null,
  exactFd: null as number | null,
  exactOpenFlags: [] as number[],
  exactIoEvents: [] as Array<{ type: 'open' | 'fstat' | 'read'; flags?: number }>,
  missingSecureFlag: null as 'O_NOFOLLOW' | 'O_NONBLOCK' | null,
  zeroSecureFlag: null as 'O_NOFOLLOW' | 'O_NONBLOCK' | 'both' | null,
  fakeNonRegularFd: null as number | null,
  fakeFdReadCalls: 0,
  precisionCollision: false,
  dbPath: null as string | null,
  afterDbRealpath: null as (() => void) | null,
  projectsRoot: null as string | null,
  rejectProjectsReaddir: false,
  projectsReaddirCalls: 0,
  projectsDirReads: 0,
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  fsRace.actual = actual;

  const constants = new Proxy({ ...actual.constants }, {
    get(target, property, receiver) {
      if (property === fsRace.missingSecureFlag) return undefined;
      if (
        property === fsRace.zeroSecureFlag ||
        (fsRace.zeroSecureFlag === 'both' &&
          (property === 'O_NOFOLLOW' || property === 'O_NONBLOCK'))
      ) {
        return 0;
      }
      return Reflect.get(target, property, receiver);
    },
  });

  const openSync = ((path: Parameters<typeof actual.openSync>[0], ...args: unknown[]) => {
    const isExact = String(path) === fsRace.exactPath;
    if (isExact) {
      const flags = typeof args[0] === 'number' ? args[0] : 0;
      fsRace.exactOpenFlags.push(flags);
      fsRace.exactIoEvents.push({ type: 'open', flags });
      if (fsRace.beforeExactOpen) {
        const hook = fsRace.beforeExactOpen;
        fsRace.beforeExactOpen = null;
        hook();
      }
      if (fsRace.fakeNonRegularFd !== null) return fsRace.fakeNonRegularFd;
    }
    const fd = (actual.openSync as (...values: unknown[]) => number)(path, ...args);
    if (isExact) fsRace.exactFd = fd;
    return fd;
  }) as typeof actual.openSync;

  const withIdentity = <T extends object>(
    stat: T,
    identity: 'path' | 'descriptor',
    bigint: boolean,
  ): T => {
    if (!fsRace.precisionCollision) return stat;
    const exact = 9_007_199_254_740_992n;
    const dev = identity === 'path' ? exact : exact + 1n;
    return Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, {
      dev: bigint ? dev : Number(dev),
    });
  };

  const lstatSync = ((path: Parameters<typeof actual.lstatSync>[0], ...args: unknown[]) => {
    const stat = (actual.lstatSync as (...values: unknown[]) => object)(path, ...args);
    if (String(path) !== fsRace.exactPath) return stat;
    const options = args[0] as { bigint?: boolean } | undefined;
    return withIdentity(stat, 'path', options?.bigint === true);
  }) as typeof actual.lstatSync;

  const fstatSync = ((fd: number, ...args: unknown[]) => {
    if (fd === fsRace.fakeNonRegularFd) {
      fsRace.exactIoEvents.push({ type: 'fstat' });
      const options = args[0] as { bigint?: boolean } | undefined;
      const bigint = options?.bigint === true;
      return {
        dev: bigint ? 777n : 777,
        ino: bigint ? 888n : 888,
        size: bigint ? 0n : 0,
        nlink: bigint ? 1n : 1,
        mtimeMs: bigint ? 1n : 1,
        ctimeMs: bigint ? 1n : 1,
        mtimeNs: 1n,
        ctimeNs: 1n,
        isFile: () => false,
      };
    }
    if (fd === fsRace.exactFd) fsRace.exactIoEvents.push({ type: 'fstat' });
    const stat = (actual.fstatSync as (...values: unknown[]) => object)(fd, ...args);
    if (fd !== fsRace.exactFd) return stat;
    const options = args[0] as { bigint?: boolean } | undefined;
    return withIdentity(stat, 'descriptor', options?.bigint === true);
  }) as typeof actual.fstatSync;

  const readSync = ((fd: number, ...args: unknown[]) => {
    if (fd === fsRace.fakeNonRegularFd) {
      fsRace.fakeFdReadCalls += 1;
      fsRace.exactIoEvents.push({ type: 'read' });
      throw new Error('non-regular descriptor must never be read');
    }
    if (fd === fsRace.exactFd) fsRace.exactIoEvents.push({ type: 'read' });
    return (actual.readSync as (...values: unknown[]) => number)(fd, ...args);
  }) as typeof actual.readSync;

  const closeSync = ((fd: number) => {
    if (fd === fsRace.fakeNonRegularFd) return;
    return actual.closeSync(fd);
  }) as typeof actual.closeSync;

  const realpathSync = ((path: Parameters<typeof actual.realpathSync>[0], ...args: unknown[]) => {
    const result = (actual.realpathSync as (...values: unknown[]) => unknown)(path, ...args);
    if (String(path) === fsRace.dbPath && fsRace.afterDbRealpath) {
      const hook = fsRace.afterDbRealpath;
      fsRace.afterDbRealpath = null;
      hook();
    }
    return result;
  }) as typeof actual.realpathSync;

  const readdirSync = ((path: Parameters<typeof actual.readdirSync>[0], ...args: unknown[]) => {
    if (String(path) === fsRace.projectsRoot) {
      fsRace.projectsReaddirCalls += 1;
      if (fsRace.rejectProjectsReaddir) {
        const error = Object.assign(new Error('unbounded readdirSync is forbidden'), {
          code: 'TEST_UNBOUNDED_READDIR',
        });
        throw error;
      }
    }
    return (actual.readdirSync as (...values: unknown[]) => unknown)(path, ...args);
  }) as typeof actual.readdirSync;

  const opendirSync = ((path: Parameters<typeof actual.opendirSync>[0], ...args: unknown[]) => {
    const dir = (actual.opendirSync as (...values: unknown[]) => ReturnType<typeof actual.opendirSync>)(
      path,
      ...args,
    );
    if (String(path) !== fsRace.projectsRoot) return dir;

    const readSync = dir.readSync.bind(dir);
    const closeSync = dir.closeSync.bind(dir);
    return {
      readSync: (...values: unknown[]) => {
        fsRace.projectsDirReads += 1;
        return (readSync as (...readArgs: unknown[]) => unknown)(...values);
      },
      closeSync,
      [Symbol.iterator]: function* (this: {
        readSync: () => ReturnType<typeof dir.readSync>;
      }) {
        let entry;
        while ((entry = this.readSync()) !== null) yield entry;
      },
    } as unknown as ReturnType<typeof actual.opendirSync>;
  }) as typeof actual.opendirSync;

  const named = {
    ...actual,
    constants,
    openSync,
    lstatSync,
    fstatSync,
    readSync,
    closeSync,
    realpathSync,
    readdirSync,
    opendirSync,
  };
  return {
    ...named,
    default: {
      ...((actual as typeof actual & { default?: typeof actual }).default ?? actual),
      constants,
      openSync,
      lstatSync,
      fstatSync,
      readSync,
      closeSync,
      realpathSync,
      readdirSync,
      opendirSync,
    },
  };
});

import { resolveLegacyConversationHistory as resolveLegacyConversationHistoryRaw } from '../../../../src-tauri/sidecar/sessions/legacy-history-resolver.mjs';
import * as legacyHistoryResolver from '../../../../src-tauri/sidecar/sessions/legacy-history-resolver.mjs';
import { readLegacyTranscriptSnapshotAtExactPath } from '../../../../src-tauri/sidecar/sessions/legacy-transcript-reader.mjs';

const require_ = createRequire(import.meta.url);
const { DatabaseSync } = require_('node:sqlite');

let appData = '';
let dbPath = '';
let escapeRoot = '';

function realFs() {
  if (!fsRace.actual) throw new Error('real node:fs module was not captured');
  return fsRace.actual;
}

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
  conversationId: string,
  legacySdkSessionId: string,
  bytes = transcriptBytes('original question', 'original answer'),
  projectName = '-project',
) {
  const fs = realFs();
  const projectDir = join(
    dirname(dbPath),
    'sdk-sessions',
    conversationId,
    'projects',
    projectName,
  );
  fs.mkdirSync(projectDir, { recursive: true });
  const path = join(projectDir, `${legacySdkSessionId}.jsonl`);
  fs.writeFileSync(path, bytes);
  return path;
}

function createMessagesDbAt(path: string, conversationId: string, content: string) {
  const fs = realFs();
  fs.mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      CREATE TABLE messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT,
        created_at TEXT NOT NULL
      )
    `);
    db.prepare(
      `INSERT INTO messages (id, conversation_id, role, content, created_at)
       VALUES ('m-1', ?, 'user', ?, '2026-07-31T12:00:00Z')`,
    ).run(conversationId, content);
  } finally {
    db.close();
  }
}

function createMessagesDb(conversationId: string, content: string) {
  createMessagesDbAt(dbPath, conversationId, content);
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
  const fs = realFs();
  appData = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'orion-legacy-race-')));
  escapeRoot = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'orion-legacy-race-outside-')));
  dbPath = join(appData, 'profiles', 'active-user', 'orion.db');
  fsRace.exactPath = null;
  fsRace.beforeExactOpen = null;
  fsRace.exactFd = null;
  fsRace.exactOpenFlags = [];
  fsRace.exactIoEvents = [];
  fsRace.missingSecureFlag = null;
  fsRace.zeroSecureFlag = null;
  fsRace.fakeNonRegularFd = null;
  fsRace.fakeFdReadCalls = 0;
  fsRace.precisionCollision = false;
  fsRace.dbPath = null;
  fsRace.afterDbRealpath = null;
  fsRace.projectsRoot = null;
  fsRace.rejectProjectsReaddir = false;
  fsRace.projectsReaddirCalls = 0;
  fsRace.projectsDirReads = 0;
});

afterEach(() => {
  const fs = realFs();
  fsRace.exactPath = null;
  fsRace.beforeExactOpen = null;
  fsRace.exactFd = null;
  fsRace.missingSecureFlag = null;
  fsRace.zeroSecureFlag = null;
  fsRace.fakeNonRegularFd = null;
  fsRace.precisionCollision = false;
  fsRace.dbPath = null;
  fsRace.afterDbRealpath = null;
  fsRace.projectsRoot = null;
  fs.rmSync(appData, { recursive: true, force: true });
  fs.rmSync(escapeRoot, { recursive: true, force: true });
});

describe('resolveLegacyConversationHistory descriptor and enumeration races', () => {
  it('adopts the Rust-minted query DB path synchronously while agents_reload migration is still pending', async () => {
    const priorDbPath = process.env.ORION_DB_PATH;
    const staleDbPath = join(escapeRoot, 'stale-profile', 'orion.db');
    let releaseMigration!: () => void;
    const migrationPending = new Promise<void>((resolve) => {
      releaseMigration = resolve;
    });
    const slowAgentsReload = (async () => {
      await migrationPending;
      process.env.ORION_DB_PATH = dbPath;
    })();

    try {
      process.env.ORION_DB_PATH = staleDbPath;
      const adopt = (
        legacyHistoryResolver as unknown as {
          adoptQueryProfileAuthority?: (options: Record<string, unknown>) => string;
        }
      ).adoptQueryProfileAuthority;
      expect(typeof adopt).toBe('function');
      if (typeof adopt !== 'function') return;

      const fallback = authorityEnvelope(
        'conv_sync_adoption',
        'sdk-sync-adoption',
        [{ role: 'user', content: 'new profile history' }],
        { identityStatus: 'authoritative', runtimeKind: 'legacy' },
      );
      const adopted = adopt({
        conversationId: 'conv_sync_adoption',
        sessionId: 'sdk-sync-adoption',
        runtimeKind: 'legacy',
        runtimeSessionId: null,
        legacySdkSessionId: 'sdk-sync-adoption',
        legacyHistoryFallback: fallback,
      });

      expect(adopted).toBe(dbPath);
      expect(process.env.ORION_DB_PATH).toBe(dbPath);
      const resolved = resolveLegacyConversationHistoryRaw({
        conversationId: 'conv_sync_adoption',
        sessionId: 'sdk-sync-adoption',
        runtimeKind: 'legacy',
        runtimeSessionId: null,
        legacySdkSessionId: 'sdk-sync-adoption',
        dbPath: adopted,
        appDataDir: appData,
        databaseFallback: fallback,
      });
      expect(resolved.evidence.sourceKind).toBe('database');
    } finally {
      releaseMigration();
      await slowAgentsReload;
      if (priorDbPath === undefined) delete process.env.ORION_DB_PATH;
      else process.env.ORION_DB_PATH = priorDbPath;
    }
  });

  it('never mutates profile state for malformed authority and a later valid query still adopts cleanly', () => {
    const adopt = (
      legacyHistoryResolver as unknown as {
        adoptQueryProfileAuthority: (
          options: Record<string, unknown>,
          env?: Record<string, string | undefined>,
        ) => string | null;
      }
    ).adoptQueryProfileAuthority;
    const priorPath = join(escapeRoot, 'prior-profile', 'orion.db');
    const env: Record<string, string | undefined> = { ORION_DB_PATH: priorPath };
    const valid = authorityEnvelope('conv_adopt_guard', 'sdk-adopt-guard', [], {
      identityStatus: 'authoritative',
      runtimeKind: 'legacy',
    });
    const options = {
      conversationId: 'conv_adopt_guard',
      sessionId: 'sdk-adopt-guard',
      runtimeKind: 'legacy',
      runtimeSessionId: null,
      legacySdkSessionId: 'sdk-adopt-guard',
    };

    for (const malformed of [
      { ...valid, databasePath: 'relative/orion.db' },
      { ...valid, conversationId: 'conv_other' },
      { ...valid, identityStatus: 'missing' },
      { ...valid, runtimeSessionId: 'runtime-splice' },
    ]) {
      expect(() =>
        adopt({ ...options, legacyHistoryFallback: malformed }, env),
      ).toThrowError(expect.objectContaining({ code: 'LEGACY_HISTORY_UNSAFE_PATH' }));
      expect(env.ORION_DB_PATH).toBe(priorPath);
    }

    expect(adopt({ ...options, legacyHistoryFallback: valid }, env)).toBe(dbPath);
    expect(env.ORION_DB_PATH).toBe(dbPath);
  });

  it('rejects absent active-DB membership before opening or enumerating either JSONL root', () => {
    const conversationId = 'conv_absent_membership_io';
    const legacyId = 'sdk-absent-membership-io';
    const exactPath = writeExactTranscript(conversationId, legacyId);
    fsRace.exactPath = exactPath;
    fsRace.projectsRoot = join(
      dirname(dbPath),
      'sdk-sessions',
      conversationId,
      'projects',
    );
    fsRace.rejectProjectsReaddir = true;

    expect(() =>
      resolveLegacyConversationHistoryRaw({
        conversationId,
        sessionId: legacyId,
        runtimeKind: 'legacy',
        runtimeSessionId: null,
        legacySdkSessionId: legacyId,
        dbPath,
        appDataDir: appData,
        databaseFallback: authorityEnvelope(conversationId, legacyId, [], {
          identityStatus: 'missing',
          runtimeKind: 'legacy',
        }),
      }),
    ).toThrowError(expect.objectContaining({ code: 'LEGACY_HISTORY_UNSAFE_PATH' }));
    expect(fsRace.projectsReaddirCalls).toBe(0);
    expect(fsRace.projectsDirReads).toBe(0);
    expect(fsRace.exactOpenFlags).toHaveLength(0);
  });

  it('opens an exact transcript with O_NOFOLLOW and O_NONBLOCK before descriptor reads', () => {
    const fs = realFs();
    const noFollow = fs.constants.O_NOFOLLOW;
    const nonBlock = fs.constants.O_NONBLOCK;
    if (typeof noFollow !== 'number' || typeof nonBlock !== 'number') return;

    const exactPath = writeExactTranscript('conv_secure_flags', 'sdk-secure-flags');
    fsRace.exactPath = exactPath;

    const resolved = resolveLegacyConversationHistory({
      conversationId: 'conv_secure_flags',
      legacySdkSessionId: 'sdk-secure-flags',
      dbPath,
      appDataDir: appData,
    });

    expect(resolved.turns).toHaveLength(2);
    expect(fsRace.exactOpenFlags).toHaveLength(1);
    expect(fsRace.exactOpenFlags[0] & noFollow).toBe(noFollow);
    expect(fsRace.exactOpenFlags[0] & nonBlock).toBe(nonBlock);
    expect(fsRace.exactIoEvents[0]).toMatchObject({ type: 'open' });
    expect(fsRace.exactIoEvents[1]).toMatchObject({ type: 'fstat' });
  });

  it('rejects a regular-file replacement even when both secure flags are available', () => {
    const fs = realFs();
    const noFollow = fs.constants.O_NOFOLLOW;
    const nonBlock = fs.constants.O_NONBLOCK;
    if (
      !Number.isSafeInteger(noFollow) ||
      noFollow <= 0 ||
      !Number.isSafeInteger(nonBlock) ||
      nonBlock <= 0
    ) {
      return;
    }
    const conversationId = 'conv_positive_flag_regular_swap';
    const legacyId = 'sdk-positive-flag-regular-swap';
    const exactPath = writeExactTranscript(
      conversationId,
      legacyId,
      transcriptBytes('enumerated question', 'enumerated answer'),
    );
    const displacedPath = `${exactPath}.enumerated`;
    fsRace.exactPath = exactPath;
    fsRace.beforeExactOpen = () => {
      fs.renameSync(exactPath, displacedPath);
      fs.writeFileSync(
        exactPath,
        transcriptBytes('replacement secret', 'replacement answer'),
      );
    };

    expect(() =>
      resolveLegacyConversationHistory({
        conversationId,
        legacySdkSessionId: legacyId,
        dbPath,
        appDataDir: appData,
        databaseFallback: authorityEnvelope(conversationId, legacyId, [
          { role: 'user', content: 'database fallback must not hide the swap' },
        ]),
      }),
    ).toThrowError(expect.objectContaining({ code: 'LEGACY_HISTORY_UNSAFE_PATH' }));

    expect(fsRace.exactOpenFlags).toEqual([
      fs.constants.O_RDONLY | noFollow | nonBlock,
    ]);
    expect(fsRace.exactIoEvents.map((event) => event.type)).toEqual(['open', 'fstat']);
  });

  it('compares BigInt file identity without a Number precision collision', () => {
    const conversationId = 'conv_bigint_identity_collision';
    const legacyId = 'sdk-bigint-identity-collision';
    const exactPath = writeExactTranscript(conversationId, legacyId);
    fsRace.exactPath = exactPath;
    fsRace.precisionCollision = true;

    expect(() =>
      resolveLegacyConversationHistory({
        conversationId,
        legacySdkSessionId: legacyId,
        dbPath,
        appDataDir: appData,
      }),
    ).toThrowError(expect.objectContaining({ code: 'LEGACY_HISTORY_UNSAFE_PATH' }));
    expect(fsRace.exactIoEvents.map((event) => event.type)).toEqual(['open', 'fstat']);
  });

  it('reads a regular exact transcript when both Windows secure-open flags are zero', () => {
    const fs = realFs();
    const conversationId = 'conv_windows_zero_flags';
    const legacyId = 'sdk-windows-zero-flags';
    const exactPath = writeExactTranscript(
      conversationId,
      legacyId,
      transcriptBytes('windows JSONL history', 'windows JSONL answer'),
    );
    createMessagesDb(conversationId, 'database history must not replace JSONL');
    fsRace.exactPath = exactPath;
    fsRace.zeroSecureFlag = 'both';

    const resolved = resolveLegacyConversationHistory({
      conversationId,
      legacySdkSessionId: legacyId,
      dbPath,
      appDataDir: appData,
      databaseFallback: authorityEnvelope(conversationId, legacyId, [
        { role: 'user', content: 'database history must not replace JSONL' },
      ]),
    });

    expect(resolved.evidence.sourceKind).toBe('profile-jsonl');
    expect(resolved.turns).toEqual([
      { role: 'user', content: 'windows JSONL history' },
      { role: 'assistant', content: 'windows JSONL answer' },
    ]);
    expect(fsRace.exactOpenFlags).toEqual([fs.constants.O_RDONLY]);
    expect(fsRace.exactIoEvents[0]).toMatchObject({ type: 'open' });
    expect(fsRace.exactIoEvents[1]).toMatchObject({ type: 'fstat' });
  });

  it('rejects a pre-existing non-regular path before open under Windows zero flags', () => {
    const fs = realFs();
    const exactPath = join(appData, 'preflight-special.jsonl');
    fs.mkdirSync(exactPath);
    fsRace.exactPath = exactPath;
    fsRace.zeroSecureFlag = 'both';

    expect(() =>
      readLegacyTranscriptSnapshotAtExactPath({
        path: exactPath,
        allowedRoots: [appData],
      }),
    ).toThrowError(expect.objectContaining({ code: 'LEGACY_TRANSCRIPT_UNSAFE_PATH' }));
    expect(fsRace.exactOpenFlags).toHaveLength(0);
    expect(fsRace.exactIoEvents).toHaveLength(0);
  });

  it('rejects a regular-file swap under Windows zero flags before read or DB fallback', () => {
    const fs = realFs();
    const conversationId = 'conv_windows_regular_swap';
    const legacyId = 'sdk-windows-regular-swap';
    const exactPath = writeExactTranscript(
      conversationId,
      legacyId,
      transcriptBytes('original question', 'original answer'),
    );
    const displacedPath = `${exactPath}.original`;
    fsRace.exactPath = exactPath;
    fsRace.zeroSecureFlag = 'both';
    fsRace.beforeExactOpen = () => {
      fs.renameSync(exactPath, displacedPath);
      fs.writeFileSync(
        exactPath,
        transcriptBytes('replacement secret', 'replacement answer'),
      );
    };

    expect(() =>
      resolveLegacyConversationHistory({
        conversationId,
        legacySdkSessionId: legacyId,
        dbPath,
        appDataDir: appData,
        databaseFallback: authorityEnvelope(conversationId, legacyId, [
          { role: 'user', content: 'database fallback must not win' },
        ]),
      }),
    ).toThrowError(expect.objectContaining({ code: 'LEGACY_HISTORY_UNSAFE_PATH' }));

    expect(fsRace.exactOpenFlags).toEqual([fs.constants.O_RDONLY]);
    expect(fsRace.exactIoEvents.map((event) => event.type)).toEqual(['open', 'fstat']);
  });

  it.each(['O_NOFOLLOW', 'O_NONBLOCK'] as const)(
    'preflights and reads regular JSONL when secure flag %s is unavailable',
    (missingFlag) => {
      const fs = realFs();
      const exactPath = writeExactTranscript(
        `conv_missing_${missingFlag.toLowerCase()}`,
        `sdk-missing-${missingFlag.toLowerCase()}`,
        transcriptBytes('jsonl must open', 'jsonl must seed'),
      );
      const conversationId = `conv_missing_${missingFlag.toLowerCase()}`;
      createMessagesDb(conversationId, `database fallback for ${missingFlag}`);
      fsRace.exactPath = exactPath;
      fsRace.missingSecureFlag = missingFlag;

      const resolved = resolveLegacyConversationHistory({
        conversationId,
        legacySdkSessionId: `sdk-missing-${missingFlag.toLowerCase()}`,
        dbPath,
        appDataDir: appData,
        databaseFallback: authorityEnvelope(
          conversationId,
          `sdk-missing-${missingFlag.toLowerCase()}`,
          [{ role: 'user', content: `database fallback for ${missingFlag}` }],
        ),
      });

      expect(resolved.evidence.sourceKind).toBe('profile-jsonl');
      expect(resolved.turns).toEqual([
        { role: 'user', content: 'jsonl must open' },
        { role: 'assistant', content: 'jsonl must seed' },
      ]);
      const availableFlag =
        missingFlag === 'O_NOFOLLOW' ? fs.constants.O_NONBLOCK : fs.constants.O_NOFOLLOW;
      expect(fsRace.exactOpenFlags).toEqual([
        fs.constants.O_RDONLY |
          (Number.isSafeInteger(availableFlag) && availableFlag > 0 ? availableFlag : 0),
      ]);
      expect(fsRace.exactIoEvents[0]).toMatchObject({ type: 'open' });
      expect(fsRace.exactIoEvents[1]).toMatchObject({ type: 'fstat' });
    },
  );

  it.each(['O_NOFOLLOW', 'O_NONBLOCK'] as const)(
    'preflights and reads regular JSONL when secure flag %s is the zero bit',
    (zeroFlag) => {
      const fs = realFs();
      const conversationId = `conv_zero_${zeroFlag.toLowerCase()}`;
      const legacyId = `sdk-zero-${zeroFlag.toLowerCase()}`;
      const exactPath = writeExactTranscript(
        conversationId,
        legacyId,
        transcriptBytes('zero-bit JSONL must open', 'zero-bit JSONL must seed'),
      );
      createMessagesDb(conversationId, `database fallback for zero ${zeroFlag}`);
      fsRace.exactPath = exactPath;
      fsRace.zeroSecureFlag = zeroFlag;

      const resolved = resolveLegacyConversationHistory({
        conversationId,
        legacySdkSessionId: legacyId,
        dbPath,
        appDataDir: appData,
        databaseFallback: authorityEnvelope(
          conversationId,
          legacyId,
          [{ role: 'user', content: `database fallback for zero ${zeroFlag}` }],
        ),
      });

      expect(resolved.evidence.sourceKind).toBe('profile-jsonl');
      expect(resolved.turns).toEqual([
        { role: 'user', content: 'zero-bit JSONL must open' },
        { role: 'assistant', content: 'zero-bit JSONL must seed' },
      ]);
      const availableFlag =
        zeroFlag === 'O_NOFOLLOW' ? fs.constants.O_NONBLOCK : fs.constants.O_NOFOLLOW;
      expect(fsRace.exactOpenFlags).toEqual([
        fs.constants.O_RDONLY |
          (Number.isSafeInteger(availableFlag) && availableFlag > 0 ? availableFlag : 0),
      ]);
      expect(fsRace.exactIoEvents[0]).toMatchObject({ type: 'open' });
      expect(fsRace.exactIoEvents[1]).toMatchObject({ type: 'fstat' });
    },
  );

  it('rejects a raced non-regular descriptor before allocation or read', () => {
    const exactPath = writeExactTranscript('conv_non_regular', 'sdk-non-regular');
    fsRace.exactPath = exactPath;
    fsRace.zeroSecureFlag = 'both';
    fsRace.fakeNonRegularFd = 987_654;

    expect(() =>
      resolveLegacyConversationHistory({
        conversationId: 'conv_non_regular',
        legacySdkSessionId: 'sdk-non-regular',
        dbPath,
        appDataDir: appData,
      }),
    ).toThrowError(expect.objectContaining({ code: 'LEGACY_HISTORY_UNSAFE_PATH' }));
    expect(fsRace.fakeFdReadCalls).toBe(0);
    expect(fsRace.exactIoEvents.map((event) => event.type)).toEqual(['open', 'fstat']);
  });

  it('never reads outside bytes when the exact pathname is replaced by an escaping symlink before open', () => {
    const fs = realFs();
    const exactPath = writeExactTranscript('conv_swap', 'sdk-swap');
    const outsidePath = join(escapeRoot, 'outside.jsonl');
    fs.writeFileSync(outsidePath, transcriptBytes('outside secret', 'outside answer'));
    fsRace.exactPath = exactPath;
    fsRace.zeroSecureFlag = 'both';
    fsRace.beforeExactOpen = () => {
      fs.unlinkSync(exactPath);
      fs.symlinkSync(outsidePath, exactPath);
    };

    let failure: unknown;
    try {
      resolveLegacyConversationHistory({
        conversationId: 'conv_swap',
        legacySdkSessionId: 'sdk-swap',
        dbPath,
        appDataDir: appData,
      });
    } catch (error) {
      failure = error;
    }

    expect(failure).toMatchObject({ code: 'LEGACY_HISTORY_UNSAFE_PATH' });
    expect(String(failure)).not.toContain('outside secret');
    expect(String(failure)).not.toContain(outsidePath);
    expect(fsRace.exactIoEvents.map((event) => event.type)).toEqual(['open', 'fstat']);
  });

  it('rejects growth beyond 16 MiB between pathname validation and descriptor open', () => {
    const fs = realFs();
    const exactPath = writeExactTranscript('conv_growth', 'sdk-growth');
    fsRace.exactPath = exactPath;
    fsRace.beforeExactOpen = () => {
      const size = 16 * 1024 * 1024 + 1;
      const tail = Buffer.from(`\n${transcriptBytes('grown secret', 'grown answer')}`);
      fs.truncateSync(exactPath, size);
      const fd = fs.openSync(exactPath, 'r+');
      try {
        fs.writeSync(fd, tail, 0, tail.length, size - tail.length);
      } finally {
        fs.closeSync(fd);
      }
    };

    expect(() =>
      resolveLegacyConversationHistory({
        conversationId: 'conv_growth',
        legacySdkSessionId: 'sdk-growth',
        dbPath,
        appDataDir: appData,
      }),
    ).toThrowError(expect.objectContaining({ code: 'LEGACY_HISTORY_LIMIT_EXCEEDED' }));
  });

  it('falls back to the bounded DB tail when the selected exact candidate disappears before open', () => {
    const fs = realFs();
    const exactPath = writeExactTranscript('conv_disappears_db', 'sdk-disappears-db');
    createMessagesDb('conv_disappears_db', 'database recovery turn');
    fsRace.exactPath = exactPath;
    fsRace.zeroSecureFlag = 'both';
    fsRace.beforeExactOpen = () => fs.unlinkSync(exactPath);

    const resolved = resolveLegacyConversationHistory({
      conversationId: 'conv_disappears_db',
      legacySdkSessionId: 'sdk-disappears-db',
      dbPath,
      appDataDir: appData,
      databaseFallback: authorityEnvelope(
        'conv_disappears_db',
        'sdk-disappears-db',
        [{ role: 'user', content: 'database recovery turn' }],
      ),
    });

    expect(resolved.evidence.sourceKind).toBe('database');
    expect(resolved.turns).toEqual([{ role: 'user', content: 'database recovery turn' }]);
    expect(fsRace.exactIoEvents.map((event) => event.type)).toEqual(['open']);
  });

  it('rejects divergent surviving aliases when the selected exact candidate disappears before open', () => {
    const fs = realFs();
    const conversationId = 'conv_selected_disappears_divergent_survivors';
    const legacyId = 'sdk-selected-disappears-divergent-survivors';
    const selectedPath = writeExactTranscript(
      conversationId,
      legacyId,
      transcriptBytes('selected question', 'selected answer'),
      '000-selected',
    );
    writeExactTranscript(
      conversationId,
      legacyId,
      transcriptBytes('survivor A question', 'survivor A answer'),
      '100-survivor-a',
    );
    writeExactTranscript(
      conversationId,
      legacyId,
      transcriptBytes('survivor B question', 'survivor B answer'),
      '200-survivor-b',
    );
    fsRace.exactPath = selectedPath;
    fsRace.zeroSecureFlag = 'both';
    fsRace.beforeExactOpen = () => fs.unlinkSync(selectedPath);

    expect(() =>
      resolveLegacyConversationHistory({
        conversationId,
        legacySdkSessionId: legacyId,
        dbPath,
        appDataDir: appData,
        databaseFallback: authorityEnvelope(conversationId, legacyId, [
          { role: 'user', content: 'database fallback must not hide divergence' },
        ]),
      }),
    ).toThrowError(expect.objectContaining({ code: 'LEGACY_HISTORY_AMBIGUOUS' }));
    expect(fsRace.exactIoEvents.map((event) => event.type)).toEqual(['open']);
  });

  it('returns typed UNAVAILABLE when the selected exact candidate disappears and DB has no history', () => {
    const fs = realFs();
    const exactPath = writeExactTranscript('conv_disappears_empty', 'sdk-disappears-empty');
    fsRace.exactPath = exactPath;
    fsRace.zeroSecureFlag = 'both';
    fsRace.beforeExactOpen = () => fs.unlinkSync(exactPath);

    expect(() =>
      resolveLegacyConversationHistory({
        conversationId: 'conv_disappears_empty',
        legacySdkSessionId: 'sdk-disappears-empty',
        dbPath,
        appDataDir: appData,
      }),
    ).toThrowError(expect.objectContaining({ code: 'LEGACY_HISTORY_UNAVAILABLE' }));
    expect(fsRace.exactIoEvents.map((event) => event.type)).toEqual(['open']);
  });

  it('stops project enumeration incrementally at entry 257 without materializing the directory', () => {
    const fs = realFs();
    const projectsRoot = join(
      dirname(dbPath),
      'sdk-sessions',
      'conv_incremental_limit',
      'projects',
    );
    for (let index = 0; index < 300; index += 1) {
      fs.mkdirSync(join(projectsRoot, `project-${String(index).padStart(3, '0')}`), {
        recursive: true,
      });
    }
    fsRace.projectsRoot = projectsRoot;
    fsRace.rejectProjectsReaddir = true;

    expect(() =>
      resolveLegacyConversationHistory({
        conversationId: 'conv_incremental_limit',
        legacySdkSessionId: 'sdk-incremental-limit',
        dbPath,
        appDataDir: appData,
      }),
    ).toThrowError(expect.objectContaining({ code: 'LEGACY_HISTORY_LIMIT_EXCEEDED' }));
    expect(fsRace.projectsReaddirCalls).toBe(0);
    expect(fsRace.projectsDirReads).toBe(257);
  });

  it('never opens an outside-profile DB symlink and uses only authoritative Rust rows', () => {
    const fs = realFs();
    const conversationId = 'conv_db_outside_swap';
    const outsideDb = join(escapeRoot, 'outside-secret.db');
    createMessagesDb(conversationId, 'original profile turn');
    createMessagesDbAt(outsideDb, conversationId, 'OUTSIDE DATABASE SECRET');
    fs.unlinkSync(dbPath);
    fs.symlinkSync(outsideDb, dbPath);
    const execSpy = vi.spyOn(DatabaseSync.prototype, 'exec');
    const closeSpy = vi.spyOn(DatabaseSync.prototype, 'close');
    const prepareSpy = vi.spyOn(DatabaseSync.prototype, 'prepare');
    const locationSpy = vi.spyOn(DatabaseSync.prototype, 'location');
    execSpy.mockClear();
    closeSpy.mockClear();
    prepareSpy.mockClear();
    locationSpy.mockClear();

    try {
      const resolved = resolveLegacyConversationHistory({
        conversationId,
        legacySdkSessionId: null,
        dbPath,
        appDataDir: appData,
        databaseFallback: authorityEnvelope(conversationId, null, [
          { role: 'user', content: 'original profile turn' },
        ]),
      });

      expect.soft(resolved.turns).toEqual([
        { role: 'user', content: 'original profile turn' },
      ]);
      expect.soft(String(JSON.stringify(resolved))).not.toContain('OUTSIDE DATABASE SECRET');
      expect.soft(execSpy).not.toHaveBeenCalled();
      expect.soft(prepareSpy).not.toHaveBeenCalled();
      expect.soft(locationSpy).not.toHaveBeenCalled();
      expect.soft(closeSpy).not.toHaveBeenCalled();
    } finally {
      locationSpy.mockRestore();
      prepareSpy.mockRestore();
      closeSpy.mockRestore();
      execSpy.mockRestore();
    }
  });

  it('never opens a different in-profile DB inode and uses only authoritative Rust rows', () => {
    const fs = realFs();
    const conversationId = 'conv_db_in_profile_swap';
    const impostorDb = join(dirname(dbPath), 'in-profile-impostor.db');
    createMessagesDb(conversationId, 'original profile turn');
    createMessagesDbAt(impostorDb, conversationId, 'IN PROFILE IMPOSTOR SECRET');
    fs.unlinkSync(dbPath);
    fs.renameSync(impostorDb, dbPath);
    const execSpy = vi.spyOn(DatabaseSync.prototype, 'exec');
    const closeSpy = vi.spyOn(DatabaseSync.prototype, 'close');
    const prepareSpy = vi.spyOn(DatabaseSync.prototype, 'prepare');
    const locationSpy = vi.spyOn(DatabaseSync.prototype, 'location');
    execSpy.mockClear();
    closeSpy.mockClear();
    prepareSpy.mockClear();
    locationSpy.mockClear();

    try {
      const resolved = resolveLegacyConversationHistory({
        conversationId,
        legacySdkSessionId: null,
        dbPath,
        appDataDir: appData,
        databaseFallback: authorityEnvelope(conversationId, null, [
          { role: 'user', content: 'original profile turn' },
        ]),
      });

      expect.soft(resolved.turns).toEqual([
        { role: 'user', content: 'original profile turn' },
      ]);
      expect
        .soft(String(JSON.stringify(resolved)))
        .not.toContain('IN PROFILE IMPOSTOR SECRET');
      expect.soft(execSpy).not.toHaveBeenCalled();
      expect.soft(prepareSpy).not.toHaveBeenCalled();
      expect.soft(locationSpy).not.toHaveBeenCalled();
      expect.soft(closeSpy).not.toHaveBeenCalled();
    } finally {
      locationSpy.mockRestore();
      prepareSpy.mockRestore();
      closeSpy.mockRestore();
      execSpy.mockRestore();
    }
  });

  it('makes the swap-open-swap-back Node SQLite seam unreachable', () => {
    const conversationId = 'conv_db_aba_swap';
    const impostorDb = join(dirname(dbPath), 'aba-impostor.db');
    createMessagesDb(conversationId, 'original profile turn');
    createMessagesDbAt(impostorDb, conversationId, 'ABA IMPOSTOR DATABASE SECRET');

    const execSpy = vi.spyOn(DatabaseSync.prototype, 'exec');
    const prepareSpy = vi.spyOn(DatabaseSync.prototype, 'prepare');
    const closeSpy = vi.spyOn(DatabaseSync.prototype, 'close');
    const locationSpy = vi.spyOn(DatabaseSync.prototype, 'location');
    execSpy.mockClear();
    prepareSpy.mockClear();
    closeSpy.mockClear();
    locationSpy.mockClear();
    fsRace.dbPath = dbPath;
    fsRace.afterDbRealpath = () => {
      throw new Error('Node must never resolve or reopen the active DB path');
    };

    try {
      const resolved = resolveLegacyConversationHistory({
        conversationId,
        legacySdkSessionId: null,
        dbPath,
        appDataDir: appData,
        databaseFallback: authorityEnvelope(conversationId, null, [
          { role: 'user', content: 'original profile turn' },
        ]),
      });

      expect.soft(resolved.turns).toEqual([
        { role: 'user', content: 'original profile turn' },
      ]);
      expect
        .soft(String(JSON.stringify(resolved)))
        .not.toContain('ABA IMPOSTOR DATABASE SECRET');
      expect.soft(execSpy).not.toHaveBeenCalled();
      expect.soft(prepareSpy).not.toHaveBeenCalled();
      expect.soft(closeSpy).not.toHaveBeenCalled();
      expect.soft(locationSpy).not.toHaveBeenCalled();
      expect.soft(fsRace.afterDbRealpath).not.toBeNull();
    } finally {
      locationSpy.mockRestore();
      closeSpy.mockRestore();
      prepareSpy.mockRestore();
      execSpy.mockRestore();
    }
  });
});
