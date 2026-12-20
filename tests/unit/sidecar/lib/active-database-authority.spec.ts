// @vitest-environment node

import { spawnSync } from 'node:child_process';
import { AsyncLocalStorage } from 'node:async_hooks';
import { afterEach, describe, expect, it } from 'vitest';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  withActiveDatabaseAuthority,
  withUnboundActiveDatabaseAuthority,
} from '../../../../src-tauri/sidecar/lib/active-database-authority.mjs';
import { createActiveDatabasePublicationController } from '../../../../src-tauri/sidecar/lib/active-database-publication-core.mjs';

const require_ = createRequire(import.meta.url);
const { DatabaseSync } = require_('node:sqlite');

const roots: string[] = [];
const testControllerStorage = new AsyncLocalStorage<
  ReturnType<typeof createActiveDatabasePublicationController>
>();
const unboundController = createActiveDatabasePublicationController({
  processGeneration: '7',
  fatal: () => undefined,
});

function openVerifiedActiveDatabaseSync(options?: { readOnly?: boolean }) {
  const controller = testControllerStorage.getStore();
  return controller
    ? controller.openVerifiedActiveDatabaseSync(options)
    : unboundController.openVerifiedActiveDatabaseSync(options);
}

function withVerifiedAuthority(
  rawAuthority: unknown,
  fn: () => Promise<unknown>,
) {
  const controller = createActiveDatabasePublicationController({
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

function expectThrownCode(fn: () => unknown, code: string) {
  try {
    fn();
  } catch (error) {
    expect(error).toMatchObject({ code });
    return;
  }
  throw new Error(`Expected function to throw ${code}`);
}

afterEach(() => {
  while (roots.length > 0) {
    rmSync(roots.pop()!, { recursive: true, force: true });
  }
});

function makeRoot() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orion-active-db-authority-')));
  roots.push(root);
  return root;
}

function unusedAbsolutePath(name: string) {
  return join(makeRoot(), `${name}.db`);
}

function createAuthorityDb(name: string, instanceId: string) {
  const root = makeRoot();
  const dbPath = join(root, `${name}.db`);
  mkdirSync(dirname(dbPath), { recursive: true });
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

  return {
    dbPath,
    instanceId,
    authority: authorityForPath(dbPath, instanceId),
  };
}

function authorityForPath(dbPath: string, instanceId: string) {
  const stat = lstatSync(dbPath, { bigint: true });
  return {
    schemaVersion: 1,
    databasePath: dbPath,
    fileIdentity: {
      kind: 'node-stat-v1',
      dev: String(stat.dev),
      ino: String(stat.ino),
    },
    databaseInstanceId: instanceId,
  };
}

describe('active database authority', () => {
  it('opens the bound database in read-only mode by default and explicit read-write on demand', async () => {
    const fixture = createAuthorityDb(
      'existing path # percent % question ?',
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    );

    await withVerifiedAuthority(fixture.authority, async () => {
      const readOnlyDb = openVerifiedActiveDatabaseSync();
      expect(readOnlyDb.location('main')).toBe(fixture.dbPath);
      expect(() => readOnlyDb.exec('CREATE TABLE should_fail(value TEXT)')).toThrow();
      readOnlyDb.close();

      const readWriteDb = openVerifiedActiveDatabaseSync({ readOnly: false });
      expect(() => readWriteDb.exec('CREATE TABLE writable_probe(value TEXT)')).not.toThrow();
      readWriteDb.close();
    });
  });

  it('rejects missing authority, never falls back to ORION_DB_PATH, and fails closed on malformed present authority', () => {
    const originalDbPath = process.env.ORION_DB_PATH;
    process.env.ORION_DB_PATH = unusedAbsolutePath('should-never-be-used');
    const getterPath = unusedAbsolutePath('getter');
    const malformedCases = [
      {
        label: 'wrong schema version',
        raw: {
          schemaVersion: 2,
          databasePath: unusedAbsolutePath('schema-version'),
          fileIdentity: { kind: 'node-stat-v1', dev: '1', ino: '2' },
          databaseInstanceId: 'b'.repeat(64),
        },
      },
      {
        label: 'relative path',
        raw: {
          schemaVersion: 1,
          databasePath: 'relative/not-allowed.db',
          fileIdentity: { kind: 'node-stat-v1', dev: '1', ino: '2' },
          databaseInstanceId: 'b'.repeat(64),
        },
      },
      {
        label: 'unexpected extra field',
        raw: {
          schemaVersion: 1,
          databasePath: unusedAbsolutePath('extra-field'),
          fileIdentity: { kind: 'node-stat-v1', dev: '1', ino: '2' },
          databaseInstanceId: 'b'.repeat(64),
          extra: true,
        },
      },
      {
        label: 'embedded NUL',
        raw: {
          schemaVersion: 1,
          databasePath: `${unusedAbsolutePath('bad-nul')}\0suffix`,
          fileIdentity: { kind: 'node-stat-v1', dev: '1', ino: '2' },
          databaseInstanceId: 'b'.repeat(64),
        },
      },
      {
        label: 'getter field',
        raw: (() => {
          const value: Record<string, unknown> = {
            schemaVersion: 1,
            databasePath: getterPath,
            fileIdentity: { kind: 'node-stat-v1', dev: '1', ino: '2' },
            databaseInstanceId: 'b'.repeat(64),
          };
          Object.defineProperty(value, 'databasePath', {
            enumerable: true,
            get() {
              return getterPath;
            },
          });
          return value;
        })(),
      },
      {
        label: 'wrong file-identity kind',
        raw: {
          schemaVersion: 1,
          databasePath: unusedAbsolutePath('wrong-kind'),
          fileIdentity: { kind: 'other', dev: '1', ino: '2' },
          databaseInstanceId: 'b'.repeat(64),
        },
      },
      {
        label: 'invalid instance id',
        raw: {
          schemaVersion: 1,
          databasePath: unusedAbsolutePath('wrong-id'),
          fileIdentity: { kind: 'node-stat-v1', dev: '1', ino: '2' },
          databaseInstanceId: 'not-lower-hex',
        },
      },
    ];

    try {
      expectThrownCode(
        () => openVerifiedActiveDatabaseSync(),
        'ACTIVE_DATABASE_AUTHORITY_UNAVAILABLE',
      );

      for (const malformed of malformedCases) {
        expectThrownCode(
          () =>
            withActiveDatabaseAuthority(malformed.raw, () => {
              throw new Error(`malformed authority (${malformed.label}) must fail before callback`);
            }),
          'ACTIVE_DATABASE_AUTHORITY_INVALID',
        );
      }

      expect(
        withActiveDatabaseAuthority(
          {
            schemaVersion: 1,
            databasePath: unusedAbsolutePath('large-decimal-ok'),
            fileIdentity: {
              kind: 'node-stat-v1',
              dev: '18446744073709551615',
              ino: '9007199254740993',
            },
            databaseInstanceId: 'b'.repeat(64),
          },
          () => 'bound',
        ),
      ).toBe('bound');
    } finally {
      if (originalDbPath === undefined) {
        delete process.env.ORION_DB_PATH;
      } else {
        process.env.ORION_DB_PATH = originalDbPath;
      }
    }
  });

  it('restores nested scopes and clears ambient authority inside the explicit unbound helper', async () => {
    const primary = createAuthorityDb(
      'nested-primary',
      '1111111111111111111111111111111111111111111111111111111111111111',
    );
    const secondary = createAuthorityDb(
      'nested-secondary',
      '2222222222222222222222222222222222222222222222222222222222222222',
    );

    await withVerifiedAuthority(primary.authority, async () => {
      const primaryBefore = openVerifiedActiveDatabaseSync();
      expect(primaryBefore.location('main')).toBe(primary.dbPath);
      primaryBefore.close();

      await withVerifiedAuthority(secondary.authority, async () => {
        const nested = openVerifiedActiveDatabaseSync();
        expect(nested.location('main')).toBe(secondary.dbPath);
        nested.close();
      });

      const primaryAfter = openVerifiedActiveDatabaseSync();
      expect(primaryAfter.location('main')).toBe(primary.dbPath);
      primaryAfter.close();

      await withUnboundActiveDatabaseAuthority(async () => {
        const rawUnboundDoesNotRevokeLease = openVerifiedActiveDatabaseSync();
        expect(rawUnboundDoesNotRevokeLease.location('main')).toBe(primary.dbPath);
        rawUnboundDoesNotRevokeLease.close();
      });

      const primaryRestored = openVerifiedActiveDatabaseSync();
      expect(primaryRestored.location('main')).toBe(primary.dbPath);
      primaryRestored.close();
    });
  });

  it('isolates overlapping promise and timer scopes per bound authority', async () => {
    const first = createAuthorityDb(
      'concurrency-first',
      '3333333333333333333333333333333333333333333333333333333333333333',
    );
    const second = createAuthorityDb(
      'concurrency-second',
      '4444444444444444444444444444444444444444444444444444444444444444',
    );

    const seen = await Promise.all([
      withVerifiedAuthority(first.authority, async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        const db = openVerifiedActiveDatabaseSync();
        const location = db.location('main');
        db.close();
        return location;
      }),
      withVerifiedAuthority(second.authority, async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
        const db = openVerifiedActiveDatabaseSync();
        const location = db.location('main');
        db.close();
        return location;
      }),
    ]);

    expect(new Set(seen)).toEqual(new Set([first.dbPath, second.dbPath]));
  });

  it('copies the bound authority so later caller mutation cannot poison the active scope', async () => {
    const fixture = createAuthorityDb(
      'raw-mutation',
      '5555555555555555555555555555555555555555555555555555555555555555',
    );
    const rawAuthority = {
      ...fixture.authority,
      fileIdentity: {
        ...fixture.authority.fileIdentity,
      },
    };

    await withVerifiedAuthority(rawAuthority, async () => {
      rawAuthority.databasePath = unusedAbsolutePath('poisoned');
      rawAuthority.fileIdentity.dev = '999999999999999999';
      const db = openVerifiedActiveDatabaseSync();
      expect(db.location('main')).toBe(fixture.dbPath);
      db.close();
    });
  });

  it('accepts the exact Rust-v1 key set regardless of insertion order and loads node:sqlite through createRequire', async () => {
    const fixture = createAuthorityDb(
      'reordered-keys',
      '5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f5f',
    );
    const reorderedAuthority = {
      databaseInstanceId: fixture.authority.databaseInstanceId,
      fileIdentity: {
        ino: fixture.authority.fileIdentity.ino,
        dev: fixture.authority.fileIdentity.dev,
        kind: fixture.authority.fileIdentity.kind,
      },
      databasePath: fixture.authority.databasePath,
      schemaVersion: fixture.authority.schemaVersion,
    };

    await withVerifiedAuthority(reorderedAuthority, async () => {
      const db = openVerifiedActiveDatabaseSync();
      expect(db.location('main')).toBe(fixture.dbPath);
      db.close();
    });

    const source = readFileSync(
      join(
        process.cwd(),
        'src-tauri',
        'sidecar',
        'lib',
        'active-database-publication-core.mjs',
      ),
      'utf8',
    );
    expect(source).toContain('createRequire(import.meta.url)');
    expect(source).not.toContain("from 'node:sqlite'");
  });

  it('fails closed for missing files, symlinks, identity mismatches, missing tables, and wrong identity rows', async () => {
    const missingPath = join(makeRoot(), 'missing.db');
    await withVerifiedAuthority(
      {
        schemaVersion: 1,
        databasePath: missingPath,
        fileIdentity: { kind: 'node-stat-v1', dev: '1', ino: '1' },
        databaseInstanceId: '6'.repeat(64),
      },
      async () => {
        expectThrownCode(() => openVerifiedActiveDatabaseSync(), 'ACTIVE_DATABASE_OPEN_FAILED');
      },
    );

    const symlinkRoot = makeRoot();
    const symlinkTarget = createAuthorityDb(
      'symlink-target',
      '6666666666666666666666666666666666666666666666666666666666666666',
    );
    const symlinkPath = join(symlinkRoot, 'symlink.db');
    symlinkSync(symlinkTarget.dbPath, symlinkPath);
    await withVerifiedAuthority(
      {
        ...symlinkTarget.authority,
        databasePath: symlinkPath,
      },
      async () => {
        expectThrownCode(() => openVerifiedActiveDatabaseSync(), 'ACTIVE_DATABASE_OPEN_FAILED');
      },
    );

    const wrongTuple = createAuthorityDb(
      'wrong-tuple',
      '7777777777777777777777777777777777777777777777777777777777777777',
    );
    await withVerifiedAuthority(
      {
        ...wrongTuple.authority,
        fileIdentity: {
          ...wrongTuple.authority.fileIdentity,
          ino: String(BigInt(wrongTuple.authority.fileIdentity.ino) + 1n),
        },
      },
      async () => {
        expectThrownCode(() => openVerifiedActiveDatabaseSync(), 'ACTIVE_DATABASE_OPEN_FAILED');
      },
    );

    const wrongInstance = createAuthorityDb(
      'wrong-instance',
      '8888888888888888888888888888888888888888888888888888888888888888',
    );
    await withVerifiedAuthority(
      {
        ...wrongInstance.authority,
        databaseInstanceId: '9'.repeat(64),
      },
      async () => {
        expectThrownCode(() => openVerifiedActiveDatabaseSync(), 'ACTIVE_DATABASE_OPEN_FAILED');
      },
    );

    const noIdentityTablePath = join(makeRoot(), 'no-identity-table.db');
    const noIdentityTableDb = new DatabaseSync(noIdentityTablePath);
    noIdentityTableDb.exec('CREATE TABLE unrelated(value TEXT);');
    noIdentityTableDb.close();
    await withVerifiedAuthority(
      authorityForPath(
        noIdentityTablePath,
        'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      ),
      async () => {
        expectThrownCode(() => openVerifiedActiveDatabaseSync(), 'ACTIVE_DATABASE_OPEN_FAILED');
      },
    );

    const wrongRowPath = join(makeRoot(), 'wrong-row.db');
    const wrongRowDb = new DatabaseSync(wrongRowPath);
    wrongRowDb.exec(`
      CREATE TABLE orion_database_identity (
        singleton INTEGER PRIMARY KEY NOT NULL,
        instance_id TEXT NOT NULL
      );
      INSERT INTO orion_database_identity (singleton, instance_id)
      VALUES (2, '${'c'.repeat(64)}');
    `);
    wrongRowDb.close();
    await withVerifiedAuthority(
      authorityForPath(
        wrongRowPath,
        'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
      ),
      async () => {
        expectThrownCode(() => openVerifiedActiveDatabaseSync(), 'ACTIVE_DATABASE_OPEN_FAILED');
      },
    );
  });

  it('shares one raw-authority AsyncLocalStorage holder across duplicate module instances', async () => {
    const slot = Symbol.for('orion.active-database-authority.als.v1');
    const before = Object.getOwnPropertyDescriptor(globalThis, slot);
    const duplicateModule = await import(
      `${
        pathToFileURL(
          join(process.cwd(), 'src-tauri', 'sidecar', 'lib', 'active-database-authority.mjs'),
        ).href
      }?duplicate=1`
    );
    const after = Object.getOwnPropertyDescriptor(globalThis, slot);
    expect(after?.value).toBe(before?.value);
    expect(Object.keys(duplicateModule).sort()).toEqual(
      [
        'ActiveDatabaseAuthorityError',
        'isActiveDatabaseAuthorityError',
        'withActiveDatabaseAuthority',
        'withUnboundActiveDatabaseAuthority',
      ].sort(),
    );
  });

  it('cleans up the active scope after rejected work and fails closed for a squatted global slot in a child process', async () => {
    const fixture = createAuthorityDb(
      'cleanup',
      'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
    );

    await expect(
      withActiveDatabaseAuthority(fixture.authority, async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expectThrownCode(
      () => openVerifiedActiveDatabaseSync(),
      'ACTIVE_DATABASE_AUTHORITY_UNAVAILABLE',
    );

    const child = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
          Object.defineProperty(globalThis, Symbol.for('orion.active-database-authority.als.v1'), {
            value: 123,
            enumerable: false,
            writable: false,
            configurable: false,
          });
          try {
            await import(${JSON.stringify(
              pathToFileURL(
                join(process.cwd(), 'src-tauri', 'sidecar', 'lib', 'active-database-authority.mjs'),
              ).href,
            )});
            process.exit(1);
          } catch (error) {
            process.stdout.write(String(error?.code ?? error?.message ?? 'missing-error'));
          }
        `,
      ],
      { encoding: 'utf8' },
    );
    expect(child.status).toBe(0);
    expect(child.stdout).toContain('ACTIVE_DATABASE_AUTHORITY_SLOT_INVALID');
  });
});
