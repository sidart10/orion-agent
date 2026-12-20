// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';

const fsRace = vi.hoisted(() => ({
  actual: null as typeof import('node:fs') | null,
  exactPath: null as string | null,
  exactFd: null as number | null,
  failClose: false,
  missingSecureFlag: null as 'O_NOFOLLOW' | 'O_NONBLOCK' | null,
  zeroSecureFlag: null as 'O_NOFOLLOW' | 'O_NONBLOCK' | 'both' | null,
  openFlags: [] as number[],
  statCalls: 0,
  fstatCalls: 0,
  validationCloseAttempts: 0,
  events: [] as string[],
  beforeOpenAction: null as (() => void) | null,
  afterStatAction: null as { at: number; run: () => void } | null,
  beforeFstatAction: null as { at: number; run: () => void } | null,
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  fsRace.actual = actual;

  const constants = new Proxy(
    { ...actual.constants },
    {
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
    },
  );

  const openSync = ((path: Parameters<typeof actual.openSync>[0], ...args: unknown[]) => {
    if (String(path) === fsRace.exactPath) {
      fsRace.events.push('validation-open');
      fsRace.beforeOpenAction?.();
    }
    const fd = (actual.openSync as (...values: unknown[]) => number)(path, ...args);
    if (String(path) === fsRace.exactPath) {
      fsRace.exactFd = fd;
      fsRace.openFlags.push(typeof args[0] === 'number' ? args[0] : 0);
    }
    return fd;
  }) as typeof actual.openSync;

  const statSync = ((path: Parameters<typeof actual.statSync>[0], ...args: unknown[]) => {
    const stat = (actual.statSync as (...values: unknown[]) => ReturnType<typeof actual.statSync>)(
      path,
      ...args,
    );
    if (String(path) === fsRace.exactPath) {
      fsRace.statCalls += 1;
      fsRace.events.push(`path-stat:${fsRace.statCalls}`);
      if (fsRace.afterStatAction?.at === fsRace.statCalls) {
        fsRace.afterStatAction.run();
      }
    }
    return stat;
  }) as typeof actual.statSync;

  const fstatSync = ((fd: number, ...args: unknown[]) => {
    if (fd === fsRace.exactFd) {
      fsRace.fstatCalls += 1;
      fsRace.events.push(`held-fstat:${fsRace.fstatCalls}`);
      if (fsRace.beforeFstatAction?.at === fsRace.fstatCalls) {
        fsRace.beforeFstatAction.run();
      }
    }
    return (actual.fstatSync as (...values: unknown[]) => ReturnType<typeof actual.fstatSync>)(
      fd,
      ...args,
    );
  }) as typeof actual.fstatSync;

  const closeSync = ((fd: number) => {
    if (fd === fsRace.exactFd) {
      fsRace.validationCloseAttempts += 1;
      fsRace.events.push('validation-close');
    }
    if (fd === fsRace.exactFd && fsRace.failClose) {
      actual.closeSync(fd);
      throw Object.assign(new Error('validation close failure'), {
        code: 'TEST_CLOSE_FAILURE',
      });
    }
    return actual.closeSync(fd);
  }) as typeof actual.closeSync;

  return {
    ...actual,
    constants,
    openSync,
    statSync,
    fstatSync,
    closeSync,
    default: {
      ...((actual as typeof actual & { default?: typeof actual }).default ?? actual),
      constants,
      openSync,
      statSync,
      fstatSync,
      closeSync,
    },
  };
});

import { createActiveDatabasePublicationController } from '../../../../src-tauri/sidecar/lib/active-database-publication-core.mjs';

const testControllerStorage = new AsyncLocalStorage<
  ReturnType<typeof createActiveDatabasePublicationController>
>();
const unboundController = createActiveDatabasePublicationController({
  processGeneration: '7',
  fatal: () => undefined,
});

function openVerifiedActiveDatabaseSync(options?: { readOnly?: boolean }) {
  const controller = testControllerStorage.getStore();
  if (!controller) {
    return unboundController.openVerifiedActiveDatabaseSync(options);
  }
  return controller.openVerifiedActiveDatabaseSync(options);
}

function withVerifiedAuthority(
  rawAuthority: unknown,
  fn: () => Promise<unknown>,
  controllerFactory = createActiveDatabasePublicationController,
) {
  const controller = controllerFactory({
    processGeneration: '7',
    fatal: () => undefined,
  });
  const publication = {
    schemaVersion: 1,
    profileGeneration: '1',
    authority: rawAuthority,
  };
  controller.installActiveDatabasePublicationAtBirth(publication);
  return controller.withActiveDatabasePublicationLease(7, publication, () =>
    testControllerStorage.run(controller, fn),
  );
}

const require_ = createRequire(import.meta.url);
const sqliteModule = require_('node:sqlite');
const { DatabaseSync, StatementSync } = sqliteModule;
const roots: string[] = [];
const publicationCoreUrl = pathToFileURL(
  join(
    process.cwd(),
    'src-tauri',
    'sidecar',
    'lib',
    'active-database-publication-core.mjs',
  ),
).href;
let freshCoreSequence = 0;

async function importFreshPublicationCore() {
  freshCoreSequence += 1;
  return import(`${publicationCoreUrl}?race-core=${freshCoreSequence}`);
}

function realFs() {
  if (!fsRace.actual) throw new Error('real fs module was not captured');
  return fsRace.actual;
}

function expectThrownCode(fn: () => unknown, code: string) {
  try {
    fn();
  } catch (error) {
    expect(error).toMatchObject({ code });
    return;
  }
  throw new Error(`Expected function to throw ${code}`);
}

function captureFailure(fn: () => unknown) {
  try {
    fn();
  } catch (error) {
    return error as Error & { code?: string; recoverable?: boolean };
  }
  throw new Error('Expected function to throw');
}

function expectSafeOpenFailure(fn: () => unknown) {
  const error = captureFailure(fn);
  expect(error).toMatchObject({
    name: 'ActiveDatabaseAuthorityError',
    code: 'ACTIVE_DATABASE_OPEN_FAILED',
    message: 'Active database verification failed',
    recoverable: false,
  });
  return error;
}

function createAuthorityDb(name: string, instanceId: string) {
  const fs = realFs();
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), `orion-active-db-races-${name}-`)));
  roots.push(root);
  const dbPath = join(root, `${name}.db`);
  fs.mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE orion_database_identity (
        singleton INTEGER PRIMARY KEY NOT NULL,
        instance_id TEXT NOT NULL
      );
      INSERT INTO orion_database_identity (singleton, instance_id)
      VALUES (1, '${instanceId}');
    `);
  } finally {
    db.close();
  }
  const stat = fs.lstatSync(dbPath, { bigint: true });
  return {
    dbPath,
    authority: {
      schemaVersion: 1,
      databasePath: dbPath,
      fileIdentity: {
        kind: 'node-stat-v1',
        dev: String(stat.dev),
        ino: String(stat.ino),
      },
      databaseInstanceId: instanceId,
    },
  };
}

function replacePath(activePath: string, replacementPath: string, label: string) {
  const fs = realFs();
  const originalBackup = `${activePath}.${label}.original`;
  fs.renameSync(activePath, originalBackup);
  fs.renameSync(replacementPath, activePath);
  return { originalBackup };
}

describe('active database authority races', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    fsRace.exactPath = null;
    fsRace.exactFd = null;
    fsRace.failClose = false;
    fsRace.missingSecureFlag = null;
    fsRace.zeroSecureFlag = null;
    fsRace.openFlags = [];
    fsRace.statCalls = 0;
    fsRace.fstatCalls = 0;
    fsRace.validationCloseAttempts = 0;
    fsRace.events = [];
    fsRace.beforeOpenAction = null;
    fsRace.afterStatAction = null;
    fsRace.beforeFstatAction = null;
  });

  afterEach(() => {
    while (roots.length > 0) {
      realFs().rmSync(roots.pop()!, { recursive: true, force: true });
    }
  });

  it('R1 rejects a replacement after canonical stat but before validation open without constructing SQLite', async () => {
    const active = createAuthorityDb(
      'r1-active',
      '1010101010101010101010101010101010101010101010101010101010101010',
    );
    const replacement = createAuthorityDb(
      'r1-replacement',
      '1111111111111111111111111111111111111111111111111111111111111111',
    );
    fsRace.exactPath = active.dbPath;
    fsRace.beforeOpenAction = () => {
      replacePath(active.dbPath, replacement.dbPath, 'r1');
    };

    const OriginalDatabaseSync = sqliteModule.DatabaseSync;
    let constructorCalls = 0;
    function CountingDatabaseSync(...args: unknown[]) {
      constructorCalls += 1;
      return Reflect.construct(OriginalDatabaseSync, args);
    }
    Object.setPrototypeOf(CountingDatabaseSync, OriginalDatabaseSync);
    CountingDatabaseSync.prototype = OriginalDatabaseSync.prototype;
    sqliteModule.DatabaseSync = CountingDatabaseSync;

    try {
      await withVerifiedAuthority(
        active.authority,
        async () => {
          expectSafeOpenFailure(() => openVerifiedActiveDatabaseSync());
        },
      );
    } finally {
      sqliteModule.DatabaseSync = OriginalDatabaseSync;
    }

    expect(constructorCalls).toBe(0);
    expect(fsRace.validationCloseAttempts).toBe(1);
  });

  it('R2 rejects an absent path in read-write mode without creating a database or SQLite sidecars', async () => {
    const fixture = createAuthorityDb(
      'rw existing path # percent % question ?',
      '1212121212121212121212121212121212121212121212121212121212121212',
    );
    const fs = realFs();
    fsRace.exactPath = fixture.dbPath;
    const displacedPath = `${fixture.dbPath}.r2-original`;
    fsRace.afterStatAction = {
      at: 2,
      run: () => fs.renameSync(fixture.dbPath, displacedPath),
    };
    const closeSpy = vi.spyOn(DatabaseSync.prototype, 'close');

    await withVerifiedAuthority(fixture.authority, async () => {
      const closeCallsBefore = closeSpy.mock.calls.length;
      expectSafeOpenFailure(() => openVerifiedActiveDatabaseSync({ readOnly: false }));
      expect(closeSpy.mock.calls.length - closeCallsBefore).toBe(0);
    });

    for (const suffix of ['', '-journal', '-wal', '-shm']) {
      expect(fs.existsSync(`${fixture.dbPath}${suffix}`)).toBe(false);
    }
    expect(fs.existsSync(displacedPath)).toBe(true);
    expect(fsRace.validationCloseAttempts).toBe(1);
  });

  it('R3 rejects the database SQLite actually opened when the path is restored before post-checks', async () => {
    const active = createAuthorityDb(
      'r3-active',
      '1313131313131313131313131313131313131313131313131313131313131313',
    );
    const replacement = createAuthorityDb(
      'r3-replacement',
      '1414141414141414141414141414141414141414141414141414141414141414',
    );
    const fs = realFs();
    fsRace.exactPath = active.dbPath;
    let originalBackup = '';
    let replacementAtActivePath = false;
    fsRace.afterStatAction = {
      at: 2,
      run: () => {
        ({ originalBackup } = replacePath(active.dbPath, replacement.dbPath, 'r3'));
        replacementAtActivePath = true;
      },
    };
    const realLocation = DatabaseSync.prototype.location;
    vi.spyOn(DatabaseSync.prototype, 'location').mockImplementation(function (...args: unknown[]) {
      const location = Reflect.apply(realLocation, this, args);
      if (replacementAtActivePath) {
        fs.renameSync(active.dbPath, `${active.dbPath}.r3-replacement-opened`);
        fs.renameSync(originalBackup, active.dbPath);
        replacementAtActivePath = false;
      }
      return location;
    });
    const closeSpy = vi.spyOn(DatabaseSync.prototype, 'close');
    const allSpy = vi.spyOn(StatementSync.prototype, 'all');

    await withVerifiedAuthority(active.authority, async () => {
      const closeCallsBefore = closeSpy.mock.calls.length;
      expectSafeOpenFailure(() => openVerifiedActiveDatabaseSync());
      expect(closeSpy.mock.calls.length - closeCallsBefore).toBe(1);
    });

    expect(fsRace.fstatCalls).toBe(2);
    expect(allSpy).toHaveBeenCalledTimes(1);
    expect(fsRace.validationCloseAttempts).toBe(1);
  });

  it('R4 rejects replacement at the first post-constructor recheck and cleans up once', async () => {
    const active = createAuthorityDb(
      'r4-active',
      '1515151515151515151515151515151515151515151515151515151515151515',
    );
    const replacement = createAuthorityDb(
      'r4-replacement',
      '1616161616161616161616161616161616161616161616161616161616161616',
    );
    fsRace.exactPath = active.dbPath;
    fsRace.beforeFstatAction = {
      at: 2,
      run: () => replacePath(active.dbPath, replacement.dbPath, 'r4'),
    };
    const closeSpy = vi.spyOn(DatabaseSync.prototype, 'close');

    await withVerifiedAuthority(active.authority, async () => {
      const closeCallsBefore = closeSpy.mock.calls.length;
      expectSafeOpenFailure(() => openVerifiedActiveDatabaseSync());
      expect(closeSpy.mock.calls.length - closeCallsBefore).toBe(1);
    });

    expect(fsRace.validationCloseAttempts).toBe(1);
  });

  it('R5 rejects replacement after identity SELECT and never exposes a database to caller SQL', async () => {
    const active = createAuthorityDb(
      'r5-active',
      '1717171717171717171717171717171717171717171717171717171717171717',
    );
    const replacement = createAuthorityDb(
      'r5-replacement',
      '1818181818181818181818181818181818181818181818181818181818181818',
    );
    fsRace.exactPath = active.dbPath;
    fsRace.beforeFstatAction = {
      at: 3,
      run: () => replacePath(active.dbPath, replacement.dbPath, 'r5'),
    };
    const closeSpy = vi.spyOn(DatabaseSync.prototype, 'close');
    const allSpy = vi.spyOn(StatementSync.prototype, 'all');
    let callerSqlRan = false;

    await withVerifiedAuthority(active.authority, async () => {
      const closeCallsBefore = closeSpy.mock.calls.length;
      expectSafeOpenFailure(() => {
        const db = openVerifiedActiveDatabaseSync();
        callerSqlRan = true;
        db.exec('CREATE TABLE caller_must_not_reach(value TEXT)');
        db.close();
      });
      expect(closeSpy.mock.calls.length - closeCallsBefore).toBe(1);
    });

    expect(callerSqlRan).toBe(false);
    expect(allSpy).toHaveBeenCalledTimes(1);
    expect(fsRace.validationCloseAttempts).toBe(1);
  });

  it.each([true, false])(
    'O1 completes identity and file verification and closes the validation fd before caller SQL (readOnly=%s)',
    async (readOnly) => {
      const fixture = createAuthorityDb(
        `o1-order-${readOnly ? 'readonly' : 'readwrite'}`,
        '1919191919191919191919191919191919191919191919191919191919191919',
      );
      fsRace.exactPath = fixture.dbPath;
      const realPrepare = DatabaseSync.prototype.prepare;
      const realEnableLoadExtension = DatabaseSync.prototype.enableLoadExtension;
      const realLocation = DatabaseSync.prototype.location;
      const realAll = StatementSync.prototype.all;
      vi.spyOn(DatabaseSync.prototype, 'enableLoadExtension').mockImplementation(function (
        ...args: unknown[]
      ) {
        fsRace.events.push(`enable-load-extension:${String(args[0])}`);
        return Reflect.apply(realEnableLoadExtension, this, args);
      });
      vi.spyOn(DatabaseSync.prototype, 'location').mockImplementation(function (
        ...args: unknown[]
      ) {
        const location = Reflect.apply(realLocation, this, args);
        fsRace.events.push(`location:${String(args[0])}`);
        return location;
      });
      vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (...args: unknown[]) {
        fsRace.events.push('identity-prepare');
        return Reflect.apply(realPrepare, this, args);
      });
      vi.spyOn(StatementSync.prototype, 'all').mockImplementation(function (...args: unknown[]) {
        const rows = Reflect.apply(realAll, this, args);
        fsRace.events.push('identity-all');
        return rows;
      });

      await withVerifiedAuthority(fixture.authority, async () => {
        const db = openVerifiedActiveDatabaseSync({ readOnly });
        fsRace.events.push('caller-sql');
        if (readOnly) {
          db.exec('SELECT 1');
        } else {
          db.exec('CREATE TABLE caller_after_verification(value TEXT)');
        }
        db.close();
      });

      expect(fsRace.events).toEqual([
        'path-stat:1',
        'validation-open',
        'held-fstat:1',
        'path-stat:2',
        'enable-load-extension:false',
        'location:main',
        'held-fstat:2',
        'path-stat:3',
        'identity-prepare',
        'identity-all',
        'held-fstat:3',
        'path-stat:4',
        'validation-close',
        'caller-sql',
      ]);
    },
  );

  it('returns a fixed local error instead of trusting a namespaced code property', async () => {
    const fixture = createAuthorityDb(
      'typed-error',
      '2020202020202020202020202020202020202020202020202020202020202020',
    );
    fsRace.exactPath = fixture.dbPath;
    fsRace.beforeOpenAction = () => {
      throw Object.assign(new Error('must not escape'), {
        code: 'ACTIVE_DATABASE_AUTHORITY_INVALID',
      });
    };
    const closeSpy = vi.spyOn(DatabaseSync.prototype, 'close');

    await withVerifiedAuthority(fixture.authority, async () => {
      const closeCallsBefore = closeSpy.mock.calls.length;
      const error = expectSafeOpenFailure(() => openVerifiedActiveDatabaseSync());
      expect(error.message).not.toContain('must not escape');
      expect(closeSpy.mock.calls.length - closeCallsBefore).toBe(0);
    });
    expect(fsRace.validationCloseAttempts).toBe(0);
  });

  it('never trusts or returns a forged public Symbol error brand', async () => {
    const fixture = createAuthorityDb(
      'forged-error-brand',
      '2323232323232323232323232323232323232323232323232323232323232323',
    );
    fsRace.exactPath = fixture.dbPath;
    const forged = Object.assign(new Error('attacker-controlled message must not escape'), {
      code: 'FAKE_CODE',
      recoverable: false,
    });
    Object.defineProperty(forged, Symbol.for('orion.active-database-authority.error.v1'), {
      value: true,
      enumerable: false,
      writable: false,
      configurable: false,
    });
    vi.spyOn(DatabaseSync.prototype, 'location').mockImplementation(() => {
      throw forged;
    });

    await withVerifiedAuthority(fixture.authority, async () => {
      const error = expectSafeOpenFailure(() => openVerifiedActiveDatabaseSync());
      expect(error).not.toBe(forged);
      expect(error.message).not.toContain('attacker-controlled');
    });
  });

  it('C1 closes the validation fd once and constructs no SQLite handle on a post-fd failure', async () => {
    const fixture = createAuthorityDb(
      'c1-post-fd',
      '2121212121212121212121212121212121212121212121212121212121212121',
    );
    fsRace.exactPath = fixture.dbPath;
    fsRace.beforeFstatAction = {
      at: 1,
      run: () => {
        throw Object.assign(new Error('post-fd internal'), {
          code: 'ACTIVE_DATABASE_AUTHORITY_INVALID',
        });
      },
    };
    const closeSpy = vi.spyOn(DatabaseSync.prototype, 'close');

    await withVerifiedAuthority(fixture.authority, async () => {
      const closeCallsBefore = closeSpy.mock.calls.length;
      const error = expectSafeOpenFailure(() => openVerifiedActiveDatabaseSync());
      expect(error.message).not.toContain('post-fd internal');
      expect(closeSpy.mock.calls.length - closeCallsBefore).toBe(0);
    });
    expect(fsRace.validationCloseAttempts).toBe(1);
  });

  it('C1 closes the validation fd once and exposes a generic error when SQLite construction fails', async () => {
    const fixture = createAuthorityDb(
      'c1-constructor',
      '2222222222222222222222222222222222222222222222222222222222222222',
    );
    fsRace.exactPath = fixture.dbPath;
    const OriginalDatabaseSync = sqliteModule.DatabaseSync;
    let constructorCalls = 0;
    function ThrowingDatabaseSync() {
      constructorCalls += 1;
      throw Object.assign(new Error('constructor internal'), {
        code: 'ACTIVE_DATABASE_AUTHORITY_INVALID',
      });
    }
    sqliteModule.DatabaseSync = ThrowingDatabaseSync;

    try {
      const freshCore = await importFreshPublicationCore();
      await withVerifiedAuthority(
        fixture.authority,
        async () => {
          const error = expectSafeOpenFailure(() => openVerifiedActiveDatabaseSync());
          expect(error.message).not.toContain('constructor internal');
        },
        freshCore.createActiveDatabasePublicationController,
      );
    } finally {
      sqliteModule.DatabaseSync = OriginalDatabaseSync;
    }

    expect(constructorCalls).toBe(1);
    expect(fsRace.validationCloseAttempts).toBe(1);
  });

  it('C1 closes SQLite and the validation fd exactly once on location failure', async () => {
    const fixture = createAuthorityDb(
      'c1-location',
      '2323232323232323232323232323232323232323232323232323232323232323',
    );
    fsRace.exactPath = fixture.dbPath;
    vi.spyOn(DatabaseSync.prototype, 'location').mockImplementation(() => {
      throw Object.assign(new Error('location internal'), {
        code: 'ACTIVE_DATABASE_AUTHORITY_INVALID',
      });
    });
    const closeSpy = vi.spyOn(DatabaseSync.prototype, 'close');

    await withVerifiedAuthority(fixture.authority, async () => {
      const closeCallsBefore = closeSpy.mock.calls.length;
      const error = expectSafeOpenFailure(() => openVerifiedActiveDatabaseSync());
      expect(error.message).not.toContain('location internal');
      expect(closeSpy.mock.calls.length - closeCallsBefore).toBe(1);
    });
    expect(fsRace.validationCloseAttempts).toBe(1);
  });

  it('C1 closes SQLite and the validation fd exactly once on identity-query failure', async () => {
    const fixture = createAuthorityDb(
      'c1-identity-query',
      '2424242424242424242424242424242424242424242424242424242424242424',
    );
    fsRace.exactPath = fixture.dbPath;
    vi.spyOn(StatementSync.prototype, 'all').mockImplementation(() => {
      throw Object.assign(new Error('identity query internal'), {
        code: 'ACTIVE_DATABASE_AUTHORITY_INVALID',
      });
    });
    const closeSpy = vi.spyOn(DatabaseSync.prototype, 'close');

    await withVerifiedAuthority(fixture.authority, async () => {
      const closeCallsBefore = closeSpy.mock.calls.length;
      const error = expectSafeOpenFailure(() => openVerifiedActiveDatabaseSync());
      expect(error.message).not.toContain('identity query internal');
      expect(closeSpy.mock.calls.length - closeCallsBefore).toBe(1);
    });
    expect(fsRace.validationCloseAttempts).toBe(1);
  });

  it('C2 still attempts validation-fd cleanup when SQLite cleanup-close throws', async () => {
    const fixture = createAuthorityDb(
      'c2-cleanup-close',
      '2525252525252525252525252525252525252525252525252525252525252525',
    );
    fsRace.exactPath = fixture.dbPath;
    const openedDatabases: Array<InstanceType<typeof DatabaseSync>> = [];
    vi.spyOn(DatabaseSync.prototype, 'location').mockImplementation(function () {
      openedDatabases.push(this);
      throw new Error('location trigger');
    });
    let cleanupCloseAttempts = 0;
    const closeSpy = vi.spyOn(DatabaseSync.prototype, 'close').mockImplementation(() => {
      cleanupCloseAttempts += 1;
      throw new Error('cleanup close internal');
    });

    try {
      await expect(
        withVerifiedAuthority(fixture.authority, async () => {
          const error = captureFailure(() => openVerifiedActiveDatabaseSync());
          expect(error).toMatchObject({
            name: 'ActiveDatabaseAuthorityError',
            code: 'ACTIVE_DATABASE_AUTHORITY_REVOKE_FAILED',
            message: 'Active database authority revocation failed',
            recoverable: false,
          });
          expect(error.message).not.toContain('cleanup close internal');
        }),
      ).rejects.toMatchObject({
        code: 'ACTIVE_DATABASE_AUTHORITY_REVOKE_FAILED',
      });
      expect(cleanupCloseAttempts).toBe(1);
      expect(fsRace.validationCloseAttempts).toBe(1);
    } finally {
      closeSpy.mockRestore();
      openedDatabases[0]?.close();
    }
  });

  it('opens the validation fd read-only, adds secure flags when available, and tolerates missing zeroed flags', async () => {
    const fixture = createAuthorityDb(
      'flags',
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    );
    fsRace.exactPath = fixture.dbPath;

    await withVerifiedAuthority(fixture.authority, async () => {
      const db = openVerifiedActiveDatabaseSync();
      db.close();
    });

    expect(fsRace.openFlags).toHaveLength(1);
    const actual = realFs();
    const flags = fsRace.openFlags[0];
    expect(flags & actual.constants.O_RDONLY).toBe(actual.constants.O_RDONLY);
    if (typeof actual.constants.O_NOFOLLOW === 'number' && actual.constants.O_NOFOLLOW !== 0) {
      expect(flags & actual.constants.O_NOFOLLOW).toBe(actual.constants.O_NOFOLLOW);
    }
    if (typeof actual.constants.O_NONBLOCK === 'number' && actual.constants.O_NONBLOCK !== 0) {
      expect(flags & actual.constants.O_NONBLOCK).toBe(actual.constants.O_NONBLOCK);
    }

    const degraded = createAuthorityDb(
      'flags-degraded',
      'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    );
    fsRace.exactPath = degraded.dbPath;
    fsRace.openFlags = [];
    fsRace.missingSecureFlag = 'O_NOFOLLOW';
    fsRace.zeroSecureFlag = 'O_NONBLOCK';

    await withVerifiedAuthority(degraded.authority, async () => {
      const db = openVerifiedActiveDatabaseSync();
      db.close();
    });

    expect(fsRace.openFlags).toHaveLength(1);
    expect(fsRace.openFlags[0]).toBe(actual.constants.O_RDONLY);
  });

  it('closes the verified db and throws typed failure when validation-fd close fails after a successful attestation', async () => {
    const fixture = createAuthorityDb(
      'close-after-success',
      'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
    );
    fsRace.exactPath = fixture.dbPath;
    fsRace.failClose = true;
    const closeSpy = vi.spyOn(DatabaseSync.prototype, 'close');

    await withVerifiedAuthority(fixture.authority, async () => {
      const before = closeSpy.mock.calls.length;
      expectThrownCode(() => openVerifiedActiveDatabaseSync(), 'ACTIVE_DATABASE_OPEN_FAILED');
      expect(closeSpy.mock.calls.length - before).toBe(1);
    });
  });

  it('re-verifies the identity row on every open and never closes a failing db twice when fd close also fails', async () => {
    const fixture = createAuthorityDb(
      'reverify',
      'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd',
    );
    fsRace.exactPath = fixture.dbPath;
    const closeSpy = vi.spyOn(DatabaseSync.prototype, 'close');

    await withVerifiedAuthority(fixture.authority, async () => {
      const first = openVerifiedActiveDatabaseSync();
      first.close();

      const drift = new DatabaseSync(fixture.dbPath);
      drift.exec(`
        UPDATE orion_database_identity
        SET instance_id = '${'e'.repeat(64)}'
        WHERE singleton = 1;
      `);
      drift.close();

      fsRace.failClose = true;
      const before = closeSpy.mock.calls.length;
      expectThrownCode(() => openVerifiedActiveDatabaseSync(), 'ACTIVE_DATABASE_OPEN_FAILED');
      expect(closeSpy.mock.calls.length - before).toBe(1);
    });
  });
});
