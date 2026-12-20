// @vitest-environment node

import { afterEach, describe, expect, it, vi } from 'vitest';
import { lstatSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  isActiveDatabaseAuthorityError,
  withActiveDatabaseAuthority,
} from '../../../../src-tauri/sidecar/lib/active-database-authority.mjs';
import { createActiveDatabasePublicationController as createActiveDatabasePublicationControllerForTest } from '../../../../src-tauri/sidecar/lib/active-database-publication-core.mjs';

const require_ = createRequire(import.meta.url);
const { DatabaseSync } = require_('node:sqlite');
const roots: string[] = [];

afterEach(() => {
  while (roots.length > 0) {
    rmSync(roots.pop()!, { recursive: true, force: true });
  }
});

function publication(profileGeneration = '1', databaseInstanceId = 'a'.repeat(64)) {
  return {
    schemaVersion: 1,
    profileGeneration,
    authority: {
      schemaVersion: 1,
      databasePath: '/absolute/orion.db',
      fileIdentity: {
        kind: 'node-stat-v1',
        dev: '1',
        ino: '2',
      },
      databaseInstanceId,
    },
  };
}

function expectCode(fn: () => unknown, code: string) {
  try {
    fn();
  } catch (error) {
    expect(error).toMatchObject({ code });
    return;
  }
  throw new Error(`Expected ${code}`);
}

function createPublicationDb(profileGeneration = '1') {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orion-publication-lease-')));
  roots.push(root);
  const dbPath = join(root, 'orion.db');
  const databaseInstanceId = 'c'.repeat(64);
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE orion_database_identity (
        singleton INTEGER PRIMARY KEY NOT NULL,
        instance_id TEXT NOT NULL
      );
      INSERT INTO orion_database_identity (singleton, instance_id)
      VALUES (1, '${databaseInstanceId}');
    `);
  } finally {
    db.close();
  }
  const stat = lstatSync(dbPath, { bigint: true });
  return {
    schemaVersion: 1,
    profileGeneration,
    authority: {
      schemaVersion: 1,
      databasePath: dbPath,
      fileIdentity: {
        kind: 'node-stat-v1',
        dev: String(stat.dev),
        ino: String(stat.ino),
      },
      databaseInstanceId,
    },
  };
}

describe('active database publication controller', () => {
  it('strictly normalizes and deep-freezes the one-shot birth publication', () => {
    const controller = createActiveDatabasePublicationControllerForTest({
      processGeneration: '7',
      fatal: () => undefined,
    });
    const raw = publication();

    const installed = controller.installActiveDatabasePublicationAtBirth(raw);
    expect(installed).toEqual(raw);
    expect(Object.isFrozen(installed)).toBe(true);
    expect(Object.isFrozen(installed.authority)).toBe(true);
    expect(Object.isFrozen(installed.authority.fileIdentity)).toBe(true);

    raw.authority.databaseInstanceId = 'b'.repeat(64);
    expect(installed.authority.databaseInstanceId).toBe('a'.repeat(64));

    expect(controller.installActiveDatabasePublicationAtBirth(publication())).toBe(installed);
    expectCode(
      () => controller.installActiveDatabasePublicationAtBirth(publication('01')),
      'ACTIVE_DATABASE_PUBLICATION_INVALID',
    );
    expectCode(
      () => controller.installActiveDatabasePublicationAtBirth(publication('2')),
      'ACTIVE_DATABASE_PUBLICATION_RESTART_REQUIRED',
    );
  });

  it('rejects mutable or incomplete public error-brand lookalikes', () => {
    const forged = Object.assign(new Error('forged'), {
      code: 'ACTIVE_DATABASE_OPEN_FAILED',
      recoverable: false,
    });
    Object.defineProperty(forged, Symbol.for('orion.active-database-authority.error.v1'), {
      value: true,
      enumerable: false,
      writable: false,
      configurable: false,
    });
    expect(isActiveDatabaseAuthorityError(forged)).toBe(false);

    const trappingProxy = new Proxy(
      {},
      {
        getOwnPropertyDescriptor() {
          throw new Error('descriptor trap');
        },
      },
    );
    expect(isActiveDatabaseAuthorityError(trappingProxy)).toBe(false);

    const foreign = new Error('foreign message must be normalized');
    Object.defineProperties(foreign, {
      code: {
        value: 'ACTIVE_DATABASE_PUBLICATION_INVALID',
        enumerable: true,
        writable: false,
        configurable: false,
      },
      recoverable: {
        value: false,
        enumerable: true,
        writable: false,
        configurable: false,
      },
      [Symbol.for('orion.active-database-authority.error.v1')]: {
        value: 1,
        enumerable: false,
        writable: false,
        configurable: false,
      },
    });
    expect(isActiveDatabaseAuthorityError(foreign)).toBe(false);

    const hostilePublication = new Proxy(
      {},
      {
        ownKeys() {
          throw foreign;
        },
      },
    );
    const controller = createActiveDatabasePublicationControllerForTest({
      processGeneration: '7',
      fatal: () => undefined,
    });
    let normalized: unknown;
    try {
      controller.installActiveDatabasePublicationAtBirth(hostilePublication);
    } catch (error) {
      normalized = error;
    }
    expect(normalized).not.toBe(foreign);
    expect(normalized).toMatchObject({
      code: 'ACTIVE_DATABASE_PUBLICATION_INVALID',
      message: 'Active database publication is invalid',
      recoverable: false,
    });
  });

  it('binds only the exact installed publication and returns a controller settlement promise', async () => {
    const controller = createActiveDatabasePublicationControllerForTest({
      processGeneration: '7',
      fatal: () => undefined,
    });
    const activePublication = publication('5');
    controller.installActiveDatabasePublicationAtBirth(activePublication);

    let release!: () => void;
    const handlerPromise = new Promise<void>((resolve) => {
      release = resolve;
    });
    const returned = controller.withActiveDatabasePublicationLease(
      7,
      activePublication,
      () => handlerPromise,
    );
    expect(returned).not.toBe(handlerPromise);

    expectCode(
      () =>
        controller.withActiveDatabasePublicationLease(7, publication('4'), async () => undefined),
      'ACTIVE_DATABASE_PUBLICATION_STALE',
    );
    expectCode(
      () =>
        controller.withActiveDatabasePublicationLease(
          7,
          publication('5', 'b'.repeat(64)),
          async () => undefined,
        ),
      'ACTIVE_DATABASE_PUBLICATION_CONFLICT',
    );
    expectCode(
      () =>
        controller.withActiveDatabasePublicationLease(7, publication('6'), async () => undefined),
      'ACTIVE_DATABASE_PUBLICATION_RESTART_REQUIRED',
    );

    release();
    await returned;
  });

  it('lets only a live query lease open the verified database and revokes it at settlement', async () => {
    const controller = createActiveDatabasePublicationControllerForTest({
      processGeneration: '7',
      fatal: () => undefined,
    });
    const activePublication = createPublicationDb();
    controller.installActiveDatabasePublicationAtBirth(activePublication);

    const handlerPromise = controller.withActiveDatabasePublicationLease(
      7,
      activePublication,
      async () => {
        const db = controller.openVerifiedActiveDatabaseSync({ readOnly: false });
        expect(db.location('main')).toBe(activePublication.authority.databasePath);
        db.exec('CREATE TABLE lease_probe(value TEXT)');
        db.close();
      },
    );
    await handlerPromise;
    await Promise.resolve();

    expectCode(
      () => controller.openVerifiedActiveDatabaseSync(),
      'ACTIVE_DATABASE_AUTHORITY_UNAVAILABLE',
    );
  });

  it('never treats the legacy raw authority carrier as an opener capability', async () => {
    const activePublication = createPublicationDb();
    const isolated = createActiveDatabasePublicationControllerForTest({
      processGeneration: '7',
      fatal: () => undefined,
    });

    await withActiveDatabaseAuthority(activePublication.authority, async () => {
      expectCode(
        () => isolated.openVerifiedActiveDatabaseSync(),
        'ACTIVE_DATABASE_AUTHORITY_UNAVAILABLE',
      );
    });
  });

  it('closes every leased handle before detached descendants run after settlement', async () => {
    const controller = createActiveDatabasePublicationControllerForTest({
      processGeneration: '7',
      fatal: () => undefined,
    });
    const activePublication = createPublicationDb();
    controller.installActiveDatabasePublicationAtBirth(activePublication);

    let leasedDb!: InstanceType<typeof DatabaseSync>;
    let leasedStatement!: ReturnType<InstanceType<typeof DatabaseSync>['prepare']>;
    let detachedResult!: Promise<unknown>;
    await controller.withActiveDatabasePublicationLease(7, activePublication, async () => {
      leasedDb = controller.openVerifiedActiveDatabaseSync();
      leasedStatement = leasedDb.prepare('SELECT 1 AS value');
      detachedResult = new Promise((resolve) => {
        setTimeout(() => {
          try {
            controller.openVerifiedActiveDatabaseSync();
            resolve('unexpected-open');
          } catch (error) {
            resolve(error);
          }
        }, 0);
      });
    });

    expect(leasedDb.isOpen).toBe(false);
    expect(() => leasedStatement.all()).toThrow();
    await expect(detachedResult).resolves.toMatchObject({
      code: 'ACTIVE_DATABASE_AUTHORITY_REVOKED',
    });
  });

  it('rejects malformed publications without invoking accessors and checks process generation first', () => {
    const malformedPublication = publication() as Record<PropertyKey, unknown>;
    let accessorCalls = 0;
    Object.defineProperty(malformedPublication, 'authority', {
      enumerable: true,
      get() {
        accessorCalls += 1;
        return publication().authority;
      },
    });
    const controller = createActiveDatabasePublicationControllerForTest({
      processGeneration: '7',
      fatal: () => undefined,
    });
    expectCode(
      () => controller.installActiveDatabasePublicationAtBirth(malformedPublication),
      'ACTIVE_DATABASE_PUBLICATION_INVALID',
    );
    expect(accessorCalls).toBe(0);

    const wrongProcess = createActiveDatabasePublicationControllerForTest({
      processGeneration: '8',
      fatal: () => undefined,
    });
    expectCode(
      () =>
        wrongProcess.withActiveDatabasePublicationLease(
          7,
          malformedPublication,
          async () => undefined,
        ),
      'ACTIVE_DATABASE_AUTHORITY_PROCESS_GENERATION_MISMATCH',
    );
    expect(accessorCalls).toBe(0);

    const malformedCases = [
      Object.assign(Object.create(null), publication()),
      { ...publication(), extra: true },
      (() => {
        const value = publication() as Record<PropertyKey, unknown>;
        value[Symbol('extra')] = true;
        return value;
      })(),
      { schemaVersion: 1, profileGeneration: '1' },
      publication('0'),
      publication('01'),
      publication('18446744073709551616'),
      { ...publication(), authority: { ...publication().authority, extra: true } },
    ];
    for (const malformed of malformedCases) {
      const isolated = createActiveDatabasePublicationControllerForTest({
        processGeneration: '7',
        fatal: () => undefined,
      });
      expectCode(
        () => isolated.installActiveDatabasePublicationAtBirth(malformed),
        'ACTIVE_DATABASE_PUBLICATION_INVALID',
      );
    }
  });

  it('revokes on sync throw and rejects non-native promises without assimilating thenables', async () => {
    const controller = createActiveDatabasePublicationControllerForTest({
      processGeneration: '7',
      fatal: () => undefined,
    });
    const activePublication = publication();
    controller.installActiveDatabasePublicationAtBirth(activePublication);

    const original = new Error('handler failed');
    const syncThrowQ = controller.withActiveDatabasePublicationLease(
      7,
      activePublication,
      () => {
        throw original;
      },
    );
    await expect(syncThrowQ).rejects.toMatchObject({ code: 'ACTIVE_DATABASE_OPEN_FAILED' });

    let thenCalls = 0;
    const thenable = {
      then() {
        thenCalls += 1;
      },
    };
    await expect(
      controller.withActiveDatabasePublicationLease(7, activePublication, () => thenable),
    ).rejects.toMatchObject(
      { code: 'ACTIVE_DATABASE_PUBLICATION_INVALID' },
    );
    expect(thenCalls).toBe(0);

    const rejected = Promise.reject(original);
    const returned = controller.withActiveDatabasePublicationLease(
      7,
      activePublication,
      () => rejected,
    );
    expect(returned).not.toBe(rejected);
    await expect(returned).rejects.toMatchObject({ code: 'ACTIVE_DATABASE_OPEN_FAILED' });
  });

  it('uses intrinsic promise settlement without touching an own throwing then property', async () => {
    const controller = createActiveDatabasePublicationControllerForTest({
      processGeneration: '7',
      fatal: () => undefined,
    });
    const activePublication = publication();
    controller.installActiveDatabasePublicationAtBirth(activePublication);

    let settle!: () => void;
    const handlerPromise = new Promise<void>((resolve) => {
      settle = resolve;
    });
    let ownThenReads = 0;
    Object.defineProperty(handlerPromise, 'then', {
      configurable: true,
      get() {
        ownThenReads += 1;
        throw new Error('own then must never be read');
      },
    });
    let detachedResult!: Promise<unknown>;
    const returned = controller.withActiveDatabasePublicationLease(7, activePublication, () => {
      detachedResult = new Promise((resolve) => {
        setTimeout(() => {
          try {
            controller.openVerifiedActiveDatabaseSync();
            resolve('unexpected-open');
          } catch (error) {
            resolve(error);
          }
        }, 0);
      });
      return handlerPromise;
    });

    expect(returned).not.toBe(handlerPromise);
    expect(ownThenReads).toBe(0);
    settle();
    await new Promise<void>((resolve, reject) => {
      Reflect.apply(Promise.prototype.then, returned, [resolve, reject]);
    });
    expect(ownThenReads).toBe(0);
    await expect(detachedResult).resolves.toMatchObject({
      code: 'ACTIVE_DATABASE_AUTHORITY_REVOKED',
    });
  });

  it('isolates overlapping leases and revokes only the promise that settled', async () => {
    const controller = createActiveDatabasePublicationControllerForTest({
      processGeneration: '7',
      fatal: () => undefined,
    });
    const activePublication = createPublicationDb();
    controller.installActiveDatabasePublicationAtBirth(activePublication);

    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const secondGate = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    let firstDb!: InstanceType<typeof DatabaseSync>;
    let secondDb!: InstanceType<typeof DatabaseSync>;
    const first = controller.withActiveDatabasePublicationLease(7, activePublication, () => {
      firstDb = controller.openVerifiedActiveDatabaseSync();
      return firstGate;
    });
    const second = controller.withActiveDatabasePublicationLease(7, activePublication, () => {
      secondDb = controller.openVerifiedActiveDatabaseSync();
      return secondGate;
    });

    releaseFirst();
    await first;
    await Promise.resolve();
    expect(firstDb.isOpen).toBe(false);
    expect(secondDb.isOpen).toBe(true);

    releaseSecond();
    await second;
    await Promise.resolve();
    expect(secondDb.isOpen).toBe(false);
  });

  it('treats a caller-preclosed handle as benign during settlement', async () => {
    let fatalCalls = 0;
    const controller = createActiveDatabasePublicationControllerForTest({
      processGeneration: '7',
      fatal: () => {
        fatalCalls += 1;
      },
    });
    const activePublication = createPublicationDb();
    controller.installActiveDatabasePublicationAtBirth(activePublication);

    await controller.withActiveDatabasePublicationLease(7, activePublication, async () => {
      const db = controller.openVerifiedActiveDatabaseSync();
      DatabaseSync.prototype.close.call(db);
      expect(db.isOpen).toBe(false);
    });
    await Promise.resolve();
    expect(fatalCalls).toBe(0);
  });

  it('poisons permanently and invokes fatal once when a tracked handle cannot close', async () => {
    const activePublication = createPublicationDb();
    let fatalCalls = 0;
    const controller = createActiveDatabasePublicationControllerForTest({
      processGeneration: '7',
      fatal: () => {
        fatalCalls += 1;
        throw new Error('fatal callback failure must be contained');
      },
    });
    controller.installActiveDatabasePublicationAtBirth(activePublication);
    const closeSpy = vi.spyOn(DatabaseSync.prototype, 'close').mockImplementation(() => {
      throw new Error('native close failed');
    });
    let leasedDb!: InstanceType<typeof DatabaseSync>;

    try {
      await expect(
        controller.withActiveDatabasePublicationLease(7, activePublication, async () => {
          leasedDb = controller.openVerifiedActiveDatabaseSync();
        }),
      ).rejects.toMatchObject({ code: 'ACTIVE_DATABASE_AUTHORITY_REVOKE_FAILED' });

      expect(leasedDb.isOpen).toBe(true);
      expect(fatalCalls).toBe(1);
      expectCode(
        () =>
          controller.withActiveDatabasePublicationLease(
            7,
            activePublication,
            async () => undefined,
          ),
        'ACTIVE_DATABASE_AUTHORITY_REVOKE_FAILED',
      );
      expectCode(
        () => controller.installActiveDatabasePublicationAtBirth(activePublication),
        'ACTIVE_DATABASE_AUTHORITY_REVOKE_FAILED',
      );
      expectCode(
        () => controller.openVerifiedActiveDatabaseSync(),
        'ACTIVE_DATABASE_AUTHORITY_REVOKE_FAILED',
      );
      expect(fatalCalls).toBe(1);
    } finally {
      closeSpy.mockRestore();
      if (leasedDb?.isOpen) {
        DatabaseSync.prototype.close.call(leasedDb);
      }
    }
  });

  it('retains and poisons a wrapped handle when caller close returns without closing it', async () => {
    const activePublication = createPublicationDb();
    const nativeClose = DatabaseSync.prototype.close;
    let fatalCalls = 0;
    let leasedDb!: InstanceType<typeof DatabaseSync>;
    const controller = createActiveDatabasePublicationControllerForTest({
      processGeneration: '7',
      fatal: () => {
        fatalCalls += 1;
      },
    });
    controller.installActiveDatabasePublicationAtBirth(activePublication);
    const closeSpy = vi.spyOn(DatabaseSync.prototype, 'close').mockImplementation(function () {
      return undefined;
    });

    try {
      await expect(
        controller.withActiveDatabasePublicationLease(7, activePublication, async () => {
          leasedDb = controller.openVerifiedActiveDatabaseSync();
          leasedDb.close();
        }),
      ).rejects.toMatchObject({
        code: 'ACTIVE_DATABASE_AUTHORITY_REVOKE_FAILED',
      });
      expect(leasedDb.isOpen).toBe(true);
      expect(fatalCalls).toBe(1);
      expectCode(
        () => controller.openVerifiedActiveDatabaseSync(),
        'ACTIVE_DATABASE_AUTHORITY_REVOKE_FAILED',
      );
      expect(fatalCalls).toBe(1);
    } finally {
      closeSpy.mockRestore();
      if (leasedDb?.isOpen) {
        nativeClose.call(leasedDb);
      }
    }
  });

  it('poisons when an unregistered writable handle cannot close before return', async () => {
    const activePublication = createPublicationDb();
    const nativeClose = DatabaseSync.prototype.close;
    let fatalCalls = 0;
    let leakedDb: InstanceType<typeof DatabaseSync> | undefined;
    const controller = createActiveDatabasePublicationControllerForTest({
      processGeneration: '7',
      fatal: () => {
        fatalCalls += 1;
      },
      verificationCheckpoint(stage: string, revoke: () => void) {
        if (stage === 'before-registration') {
          revoke();
        }
      },
    });
    controller.installActiveDatabasePublicationAtBirth(activePublication);
    const closeSpy = vi.spyOn(DatabaseSync.prototype, 'close').mockImplementation(function () {
      leakedDb = this;
      return undefined;
    });

    try {
      await expect(
        controller.withActiveDatabasePublicationLease(7, activePublication, async () => {
          controller.openVerifiedActiveDatabaseSync({ readOnly: false });
        }),
      ).rejects.toMatchObject({
        code: 'ACTIVE_DATABASE_AUTHORITY_REVOKE_FAILED',
      });
      expect(leakedDb?.isOpen).toBe(true);
      expect(fatalCalls).toBe(1);
      expectCode(
        () => controller.installActiveDatabasePublicationAtBirth(activePublication),
        'ACTIVE_DATABASE_AUTHORITY_REVOKE_FAILED',
      );
      expect(fatalCalls).toBe(1);
    } finally {
      closeSpy.mockRestore();
      if (leakedDb?.isOpen) {
        nativeClose.call(leakedDb);
      }
    }
  });

  it('keeps duplicate core imports isolated and never installs a publication global slot', async () => {
    const moduleUrl = pathToFileURL(
      join(
        process.cwd(),
        'src-tauri',
        'sidecar',
        'lib',
        'active-database-publication-core.mjs',
      ),
    ).href;
    const slot = Symbol.for('orion.active-database-publication.controller.v1');
    const before = Object.getOwnPropertyDescriptor(globalThis, slot);
    const first = await import(`${moduleUrl}?isolated-first`);
    const second = await import(`${moduleUrl}?isolated-second`);
    expect(Object.keys(first)).toEqual(['createActiveDatabasePublicationController']);
    expect(Object.keys(second)).toEqual(['createActiveDatabasePublicationController']);

    const firstController = first.createActiveDatabasePublicationController({
      processGeneration: '7',
      fatal: () => undefined,
    });
    const secondController = second.createActiveDatabasePublicationController({
      processGeneration: '7',
      fatal: () => undefined,
    });
    const activePublication = publication();
    firstController.installActiveDatabasePublicationAtBirth(activePublication);
    expectCode(
      () =>
        secondController.withActiveDatabasePublicationLease(
          7,
          activePublication,
          async () => undefined,
        ),
      'ACTIVE_DATABASE_AUTHORITY_UNAVAILABLE',
    );
    expect(Object.getOwnPropertyDescriptor(globalThis, slot)).toBe(before);
  });

  it.each(['after-sqlite-constructor', 'after-location', 'after-identity', 'after-registration'])(
    'closes before return when revocation is injected at %s',
    async (revocationStage) => {
      const activePublication = createPublicationDb();
      let checkpointRevocations = 0;
      const controller = createActiveDatabasePublicationControllerForTest({
        processGeneration: '7',
        fatal: () => undefined,
        verificationCheckpoint(stage: string, revoke: () => void) {
          if (stage === revocationStage && checkpointRevocations === 0) {
            checkpointRevocations += 1;
            revoke();
          }
        },
      });
      controller.installActiveDatabasePublicationAtBirth(activePublication);
      const closeSpy = vi.spyOn(DatabaseSync.prototype, 'close');
      const before = closeSpy.mock.calls.length;

      await expect(
        controller.withActiveDatabasePublicationLease(7, activePublication, async () => {
          controller.openVerifiedActiveDatabaseSync();
        }),
      ).rejects.toMatchObject({ code: 'ACTIVE_DATABASE_AUTHORITY_REVOKED' });

      expect(checkpointRevocations).toBe(1);
      expect(closeSpy.mock.calls.length - before).toBe(1);
    },
  );
});
