// @vitest-environment node

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

const ROOT = resolve(import.meta.dirname, '..', '..', '..', '..');
const CORE_PATH = resolve(
  ROOT,
  'src-tauri',
  'sidecar',
  'lib',
  'active-database-publication-core.mjs',
);
const LIVE_AUTHORITY_PATH = resolve(
  ROOT,
  'src-tauri',
  'sidecar',
  'lib',
  'active-database-authority.mjs',
);

let importNonce = 0;

async function importFreshCore() {
  importNonce += 1;
  return import(`${pathToFileURL(CORE_PATH).href}?redesign=${importNonce}`);
}

function publication(generation = '1') {
  return {
    schemaVersion: 1,
    profileGeneration: generation,
    authority: {
      schemaVersion: 1,
      databasePath: '/tmp/orion-ticket3a.db',
      fileIdentity: { kind: 'node-stat-v1', dev: '1', ino: '2' },
      databaseInstanceId: 'a'.repeat(64),
    },
  };
}

function makeHandle({ closeWorks = true } = {}) {
  return {
    isOpen: true,
    close() {
      if (closeWorks) this.isOpen = false;
    },
  };
}

async function makeController(
  options: {
    closeWorks?: boolean;
    fatal?: () => void;
  } = {},
) {
  const module = await importFreshCore();
  const handles: ReturnType<typeof makeHandle>[] = [];
  const controller = module.createActiveDatabasePublicationController({
    processGeneration: '7',
    fatal: options.fatal ?? (() => undefined),
    openVerifiedDatabaseSync(_authority: unknown, _openOptions: unknown, lifecycle: any) {
      lifecycle.assertActive('injected-before-open');
      const handle = makeHandle({ closeWorks: options.closeWorks });
      handles.push(handle);
      lifecycle.register(handle);
      lifecycle.assertActive('injected-after-open');
      return handle;
    },
  });
  const activePublication = publication();
  controller.installActiveDatabasePublicationAtBirth(activePublication);
  return { controller, handles, activePublication };
}

describe('Ticket 3B physical publication boundary', () => {
  it('packages the one-export publication core inside bundled sidecar resources', async () => {
    expect(existsSync(CORE_PATH)).toBe(true);
    expect(CORE_PATH.startsWith(resolve(ROOT, 'src-tauri', 'sidecar'))).toBe(true);

    const module = await importFreshCore();
    expect(Object.keys(module)).toEqual(['createActiveDatabasePublicationController']);

    const tauriConfig = JSON.parse(
      readFileSync(resolve(ROOT, 'src-tauri', 'tauri.conf.json'), 'utf8'),
    );
    const resources = tauriConfig.bundle?.resources ?? {};
    expect(Object.keys(resources)).toContain('sidecar/');
    expect(Object.keys(resources).some((path) => path.includes('dormant-sidecar'))).toBe(false);
  });

  it('keeps the bundled authority module raw-only and installs no publication global slot', async () => {
    const before = Object.getOwnPropertyDescriptor(
      globalThis,
      Symbol.for('orion.active-database-publication.controller.v1'),
    );
    const authority = await import(`${pathToFileURL(LIVE_AUTHORITY_PATH).href}?raw-only=1`);
    const after = Object.getOwnPropertyDescriptor(
      globalThis,
      Symbol.for('orion.active-database-publication.controller.v1'),
    );

    expect(Object.keys(authority).sort()).toEqual(
      [
        'ActiveDatabaseAuthorityError',
        'isActiveDatabaseAuthorityError',
        'withActiveDatabaseAuthority',
        'withUnboundActiveDatabaseAuthority',
      ].sort(),
    );
    expect(after).toBe(before);
  });
});

describe('Ticket 3A controller-owned settlement promise', () => {
  it('returns Q instead of callback P and closes before every Q observer sees fulfillment', async () => {
    const { controller, handles, activePublication } = await makeController();
    let resolveHandler!: (value: string) => void;
    const handlerPromise = new Promise<string>((resolve) => {
      resolveHandler = resolve;
    });

    const returned = controller.withActiveDatabasePublicationLease(7, activePublication, () => {
      controller.openVerifiedActiveDatabaseSync();
      return handlerPromise;
    });
    expect(returned).not.toBe(handlerPromise);
    const observed = returned.then((value: string) => ({
      value,
      closed: handles[0]?.isOpen === false,
    }));

    resolveHandler('done');
    await expect(observed).resolves.toEqual({ value: 'done', closed: true });
  });

  it('returns a rejected Q after a synchronous callback throw and normalizes foreign errors', async () => {
    const { controller, activePublication } = await makeController();
    const forged = Object.freeze({
      code: 'ACTIVE_DATABASE_PUBLICATION_CONFLICT',
      message: 'attacker-controlled',
    });

    let returned: Promise<unknown> | null = null;
    expect(() => {
      returned = controller.withActiveDatabasePublicationLease(7, activePublication, () => {
        throw forged;
      });
    }).not.toThrow();
    await expect(returned).rejects.toMatchObject({
      code: 'ACTIVE_DATABASE_OPEN_FAILED',
      message: 'Active database verification failed',
    });
  });

  it.each(['abort', 'profile-revoke', 'shutdown'] as const)(
    'settles a never-ending handler by explicit %s after closing leased handles',
    async (mode) => {
      const { controller, handles, activePublication } = await makeController();
      const abortController = new AbortController();
      const never = new Promise<never>(() => undefined);
      const returned = controller.withActiveDatabasePublicationLease(
        7,
        activePublication,
        () => {
          controller.openVerifiedActiveDatabaseSync();
          return never;
        },
        { signal: abortController.signal },
      );

      if (mode === 'abort') abortController.abort();
      else if (mode === 'profile-revoke') controller.revokeActiveDatabasePublication();
      else controller.shutdown();

      await expect(returned).rejects.toMatchObject({
        code: 'ACTIVE_DATABASE_AUTHORITY_REVOKED',
      });
      expect(handles[0]?.isOpen).toBe(false);
    },
  );

  it('poisons and rejects Q when revocation cannot prove every handle closed', async () => {
    const fatal = vi.fn();
    const { controller, activePublication } = await makeController({
      closeWorks: false,
      fatal,
    });
    const returned = controller.withActiveDatabasePublicationLease(7, activePublication, () => {
      controller.openVerifiedActiveDatabaseSync();
      return Promise.resolve('must-not-resolve');
    });

    await expect(returned).rejects.toMatchObject({
      code: 'ACTIVE_DATABASE_AUTHORITY_REVOKE_FAILED',
    });
    expect(fatal).toHaveBeenCalledTimes(1);
    expect(() => controller.openVerifiedActiveDatabaseSync()).toThrow(
      expect.objectContaining({ code: 'ACTIVE_DATABASE_AUTHORITY_REVOKE_FAILED' }),
    );
  });

  it('rejects Q even when a handler catches a poisoning close failure and never settles P', async () => {
    const fatal = vi.fn();
    const { controller, handles, activePublication } = await makeController({
      closeWorks: false,
      fatal,
    });
    const never = new Promise<never>(() => undefined);
    const returned = controller.withActiveDatabasePublicationLease(
      7,
      activePublication,
      () => {
        const handle = controller.openVerifiedActiveDatabaseSync();
        try {
          handle.close();
        } catch (error) {
          expect(error).toMatchObject({
            code: 'ACTIVE_DATABASE_AUTHORITY_REVOKE_FAILED',
          });
        }
        return never;
      },
    );

    const observed = await Promise.race([
      returned.then(
        () => ({ result: 'fulfilled' }),
        (error: { code?: string }) => ({ result: 'rejected', code: error.code }),
      ),
      new Promise<{ result: string }>((resolvePending) => {
        setImmediate(() => resolvePending({ result: 'pending' }));
      }),
    ]);

    expect(observed).toEqual({
      result: 'rejected',
      code: 'ACTIVE_DATABASE_AUTHORITY_REVOKE_FAILED',
    });
    expect(handles[0]?.isOpen).toBe(true);
    expect(fatal).toHaveBeenCalledTimes(1);
    expect(() => controller.shutdown()).toThrow(
      expect.objectContaining({ code: 'ACTIVE_DATABASE_AUTHORITY_REVOKE_FAILED' }),
    );
    expect(() =>
      controller.withActiveDatabasePublicationLease(7, activePublication, () => never),
    ).toThrow(expect.objectContaining({ code: 'ACTIVE_DATABASE_AUTHORITY_REVOKE_FAILED' }));
    expect(fatal).toHaveBeenCalledTimes(1);
  });
});
