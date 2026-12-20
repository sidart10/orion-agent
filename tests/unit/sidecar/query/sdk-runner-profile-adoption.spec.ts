// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lstatSync, mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { withActiveDatabaseAuthority } from '../../../../src-tauri/sidecar/lib/active-database-authority.mjs';
import { createActiveDatabasePublicationController } from '../../../../src-tauri/sidecar/lib/active-database-publication-core.mjs';
import { adoptQueryProfileAuthority } from '../../../../src-tauri/sidecar/sessions/legacy-history-resolver.mjs';
import { dispatchQueryCommand } from '../../../../src-tauri/sidecar/query/query-profile-authority-ingress.mjs';

const require_ = createRequire(import.meta.url);
const { DatabaseSync } = require_('node:sqlite');
const roots: string[] = [];
const unboundPublicationController = createActiveDatabasePublicationController({
  processGeneration: '7',
  fatal: () => undefined,
});

function openVerifiedActiveDatabaseSync() {
  return unboundPublicationController.openVerifiedActiveDatabaseSync();
}

function makeUnusedPath(name: string) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), `orion-query-path-${name}-`)));
  roots.push(root);
  return join(root, `${name}.db`);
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

function captureThrown(fn: () => unknown) {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error('Expected function to throw');
}

function createAuthorityDb(name: string, instanceId: string) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), `orion-query-authority-${name}-`)));
  roots.push(root);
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
  const stat = lstatSync(dbPath, { bigint: true });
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

function makeLegacyQuery({
  id,
  conversationId,
  dbPath,
  authorityPath = dbPath,
}: {
  id: string;
  conversationId: string;
  dbPath: string;
  authorityPath?: string;
}) {
  return JSON.stringify({
    type: 'query',
    id,
    options: {
      conversationId,
      sessionId: 'pi-session',
      runtimeKind: 'legacy',
      runtimeSessionId: 'pi-session',
      legacySdkSessionId: 'sdk-session',
      preferences: {},
      activeDatabaseAuthority: {
        schemaVersion: 1,
        databasePath: authorityPath,
        fileIdentity: {
          kind: 'node-stat-v1',
          dev: '18446744073709551615',
          ino: '9007199254740993',
        },
        databaseInstanceId: 'a'.repeat(64),
      },
      legacyHistoryFallback: {
        conversationId,
        identityStatus: 'authoritative',
        runtimeKind: 'legacy',
        sdkSessionId: 'sdk-session',
        sessionId: 'pi-session',
        runtimeSessionId: 'pi-session',
        legacySdkSessionId: 'sdk-session',
        databasePath: dbPath,
        databaseStatus: 'available',
        turns: [],
      },
    },
  });
}

describe('sdk-runner query profile authority ingress', () => {
  const originalDbPath = process.env.ORION_DB_PATH;
  let originalProfilePath = '';

  beforeEach(() => {
    vi.restoreAllMocks();
    originalProfilePath = makeUnusedPath('original-profile');
    process.env.ORION_DB_PATH = originalProfilePath;
  });

  it('fails closed on invalid authority, suppresses handleQuery, and leaves the next valid query clean', async () => {
    const emitted: Array<Record<string, unknown>> = [];
    const handleQuery = vi.fn(() => Promise.resolve());
    const env = { ORION_DB_PATH: originalProfilePath };
    const invalidProfilePath = makeUnusedPath('profile-invalid');

    const acceptedInvalid = dispatchQueryCommand(
      JSON.parse(
        makeLegacyQuery({
          id: 'query-invalid',
          conversationId: 'conv-invalid',
          dbPath: invalidProfilePath,
          authorityPath: 'relative/not-allowed.db',
        }),
      ),
      {
        emitFn: (event: Record<string, unknown>) => emitted.push(event),
        handleQueryFn: handleQuery,
        logFn: vi.fn(),
        langfuseState: { sampleRate: -1 },
        getLangfuseSampleRateFn: () => 1,
        isLangfuseEnabledFn: () => false,
        getLangfuseProcessorFn: () => null,
        getLangfuseClientFn: () => null,
        startActiveObservation: vi.fn(),
        startObservation: vi.fn(),
        propagateAttributes: vi.fn(),
        getActiveTraceId: vi.fn(),
        getActiveToolSpansFn: () => new Map(),
        oauthSingleton: null,
        getContinuityRoot: vi.fn(),
        backgroundRunPolicyUnavailableCode: 'BACKGROUND_UNAVAILABLE',
        adoptQueryProfileAuthorityFn: (options: Record<string, unknown>) =>
          adoptQueryProfileAuthority(options, env),
      },
    );

    expect(acceptedInvalid).toBe(false);
    expect(handleQuery).not.toHaveBeenCalled();
    expect(emitted).toEqual([
      expect.objectContaining({
        type: 'error',
        id: 'query-invalid',
        code: 'ACTIVE_DATABASE_AUTHORITY_INVALID',
        recoverable: false,
      }),
    ]);
    expect(env.ORION_DB_PATH).toBe(originalProfilePath);

    const validProfilePath = makeUnusedPath('profile-valid');

    const acceptedValid = dispatchQueryCommand(
      JSON.parse(
        makeLegacyQuery({
          id: 'query-valid',
          conversationId: 'conv-valid',
          dbPath: validProfilePath,
        }),
      ),
      {
        emitFn: (event: Record<string, unknown>) => emitted.push(event),
        handleQueryFn: handleQuery,
        logFn: vi.fn(),
        langfuseState: { sampleRate: -1 },
        getLangfuseSampleRateFn: () => 1,
        isLangfuseEnabledFn: () => false,
        getLangfuseProcessorFn: () => null,
        getLangfuseClientFn: () => null,
        startActiveObservation: vi.fn(),
        startObservation: vi.fn(),
        propagateAttributes: vi.fn(),
        getActiveTraceId: vi.fn(),
        getActiveToolSpansFn: () => new Map(),
        oauthSingleton: null,
        getContinuityRoot: vi.fn(),
        backgroundRunPolicyUnavailableCode: 'BACKGROUND_UNAVAILABLE',
        adoptQueryProfileAuthorityFn: (options: Record<string, unknown>) =>
          adoptQueryProfileAuthority(options, env),
      },
    );

    expect(acceptedValid).toBe(true);
    expect(handleQuery).toHaveBeenCalledTimes(1);
    expect(handleQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'query',
        id: 'query-valid',
      }),
      expect.any(Object),
    );
    expect(env.ORION_DB_PATH).toBe(validProfilePath);
    expect(emitted).toHaveLength(1);
  });

  it('adopts authority before invoking handleQuery on a valid legacy query', async () => {
    const env = { ORION_DB_PATH: originalProfilePath };
    const profileOrderPath = makeUnusedPath('profile-order');
    const order: string[] = [];
    const handleQuery = vi.fn(() => {
      order.push(`handle:${env.ORION_DB_PATH}`);
      return Promise.resolve();
    });

    const accepted = dispatchQueryCommand(
      JSON.parse(
        makeLegacyQuery({
          id: 'query-order',
          conversationId: 'conv-order',
          dbPath: profileOrderPath,
        }),
      ),
      {
        emitFn: () => {
          throw new Error('valid authority must not emit an error');
        },
        handleQueryFn: handleQuery,
        logFn: vi.fn(),
        langfuseState: { sampleRate: -1 },
        getLangfuseSampleRateFn: () => 1,
        isLangfuseEnabledFn: () => false,
        getLangfuseProcessorFn: () => null,
        getLangfuseClientFn: () => null,
        startActiveObservation: vi.fn(),
        startObservation: vi.fn(),
        propagateAttributes: vi.fn(),
        getActiveTraceId: vi.fn(),
        getActiveToolSpansFn: () => new Map(),
        oauthSingleton: null,
        getContinuityRoot: vi.fn(),
        backgroundRunPolicyUnavailableCode: 'BACKGROUND_UNAVAILABLE',
        adoptQueryProfileAuthorityFn: (options: Record<string, unknown>) => {
          order.push('adopt');
          return adoptQueryProfileAuthority(options, env);
        },
      },
    );

    expect(accepted).toBe(true);
    expect(order).toEqual(['adopt', `handle:${profileOrderPath}`]);
    expect(handleQuery).toHaveBeenCalledTimes(1);
  });

  it('propagates an unrelated synchronous handler error even when its code spoofs the authority namespace', () => {
    const emitted: Array<Record<string, unknown>> = [];
    const spoofedError = Object.assign(new Error('handler boom'), {
      code: 'ACTIVE_DATABASE_AUTHORITY_INVALID',
    });
    const handlerSpoofPath = makeUnusedPath('profile-handler-spoof');
    const command = JSON.parse(
      makeLegacyQuery({
        id: 'query-handler-spoof',
        conversationId: 'conv-handler-spoof',
        dbPath: handlerSpoofPath,
      }),
    );

    const thrown = captureThrown(() =>
      dispatchQueryCommand(command, {
        emitFn: (event: Record<string, unknown>) => emitted.push(event),
        handleQueryFn: () => {
          throw spoofedError;
        },
        logFn: vi.fn(),
        langfuseState: { sampleRate: -1 },
        getLangfuseSampleRateFn: () => 1,
        isLangfuseEnabledFn: () => false,
        getLangfuseProcessorFn: () => null,
        getLangfuseClientFn: () => null,
        startActiveObservation: vi.fn(),
        startObservation: vi.fn(),
        propagateAttributes: vi.fn(),
        getActiveTraceId: vi.fn(),
        getActiveToolSpansFn: () => new Map(),
        oauthSingleton: null,
        getContinuityRoot: vi.fn(),
        backgroundRunPolicyUnavailableCode: 'BACKGROUND_UNAVAILABLE',
        adoptQueryProfileAuthorityFn: () => undefined,
      }),
    );
    expect(thrown).toBe(spoofedError);
    expect(emitted).toEqual([]);
  });

  it('propagates a spoofed namespaced synchronous telemetry error after query-body entry', () => {
    const emitted: Array<Record<string, unknown>> = [];
    const spoofedError = Object.assign(new Error('telemetry boom'), {
      code: 'ACTIVE_DATABASE_AUTHORITY_INVALID',
    });
    const telemetrySpoofPath = makeUnusedPath('profile-telemetry-spoof');
    const command = JSON.parse(
      makeLegacyQuery({
        id: 'query-telemetry-spoof',
        conversationId: 'conv-telemetry-spoof',
        dbPath: telemetrySpoofPath,
      }),
    );
    command.options.preferences = { telemetry_opt_out: 'false' };

    const thrown = captureThrown(() =>
      dispatchQueryCommand(command, {
        emitFn: (event: Record<string, unknown>) => emitted.push(event),
        handleQueryFn: vi.fn(() => Promise.resolve()),
        logFn: vi.fn(),
        langfuseState: { sampleRate: -1 },
        getLangfuseSampleRateFn: () => {
          throw spoofedError;
        },
        isLangfuseEnabledFn: () => false,
        getLangfuseProcessorFn: () => null,
        getLangfuseClientFn: () => null,
        startActiveObservation: vi.fn(),
        startObservation: vi.fn(),
        propagateAttributes: vi.fn(),
        getActiveTraceId: vi.fn(),
        getActiveToolSpansFn: () => new Map(),
        oauthSingleton: null,
        getContinuityRoot: vi.fn(),
        backgroundRunPolicyUnavailableCode: 'BACKGROUND_UNAVAILABLE',
        adoptQueryProfileAuthorityFn: () => undefined,
      }),
    );
    expect(thrown).toBe(spoofedError);
    expect(emitted).toEqual([]);
  });

  it('rejects split-brain active and legacy database paths before mutation, then accepts A/A recovery', () => {
    const active = createAuthorityDb(
      'split-brain-active',
      'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
    );
    const other = createAuthorityDb(
      'split-brain-other',
      'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd',
    );
    const env = { ORION_DB_PATH: originalProfilePath };
    const emitted: Array<Record<string, unknown>> = [];
    const handleQuery = vi.fn(() => Promise.resolve());
    const telemetrySample = vi.fn(() => 1);
    const adopt = vi.fn((options: Record<string, unknown>) =>
      adoptQueryProfileAuthority(options, env),
    );

    const mismatchedCommand = JSON.parse(
      makeLegacyQuery({
        id: 'query-split-brain',
        conversationId: 'conv-split-brain',
        dbPath: other.dbPath,
        authorityPath: active.dbPath,
      }),
    );
    mismatchedCommand.options.activeDatabaseAuthority = active.authority;

    const deps = {
      emitFn: (event: Record<string, unknown>) => emitted.push(event),
      handleQueryFn: handleQuery,
      logFn: vi.fn(),
      langfuseState: { sampleRate: -1 },
      getLangfuseSampleRateFn: telemetrySample,
      isLangfuseEnabledFn: () => false,
      getLangfuseProcessorFn: () => null,
      getLangfuseClientFn: () => null,
      startActiveObservation: vi.fn(),
      startObservation: vi.fn(),
      propagateAttributes: vi.fn(),
      getActiveTraceId: vi.fn(),
      getActiveToolSpansFn: () => new Map(),
      oauthSingleton: null,
      getContinuityRoot: vi.fn(),
      backgroundRunPolicyUnavailableCode: 'BACKGROUND_UNAVAILABLE',
      adoptQueryProfileAuthorityFn: adopt,
    };

    expect(dispatchQueryCommand(mismatchedCommand, deps)).toBe(false);
    expect(env.ORION_DB_PATH).toBe(originalProfilePath);
    expect(adopt).not.toHaveBeenCalled();
    expect(telemetrySample).not.toHaveBeenCalled();
    expect(handleQuery).not.toHaveBeenCalled();
    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({
      type: 'error',
      id: 'query-split-brain',
      code: 'ACTIVE_DATABASE_AUTHORITY_INVALID',
      message: 'Active database authority is invalid',
      recoverable: false,
    });
    const safeMessage = String(emitted[0].message);
    for (const secret of [
      active.dbPath,
      other.dbPath,
      active.authority.databaseInstanceId,
      other.authority.databaseInstanceId,
    ]) {
      expect(safeMessage).not.toContain(secret);
    }

    const recoveredCommand = JSON.parse(
      makeLegacyQuery({
        id: 'query-split-brain-recovered',
        conversationId: 'conv-split-brain-recovered',
        dbPath: active.dbPath,
      }),
    );
    recoveredCommand.options.activeDatabaseAuthority = active.authority;

    expect(dispatchQueryCommand(recoveredCommand, deps)).toBe(true);
    expect(env.ORION_DB_PATH).toBe(active.dbPath);
    expect(adopt).toHaveBeenCalledTimes(1);
    expect(handleQuery).toHaveBeenCalledTimes(1);
    expect(emitted).toHaveLength(1);
  });

  it('uses the explicit unbound compatibility branch when authority is truly absent, even inside an outer bound scope', async () => {
    const fixture = createAuthorityDb(
      'missing-authority-compat',
      'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    );
    const emitted: Array<Record<string, unknown>> = [];
    const handleQuery = vi.fn(() => {
      expectThrownCode(
        () => openVerifiedActiveDatabaseSync(),
        'ACTIVE_DATABASE_AUTHORITY_UNAVAILABLE',
      );
      return Promise.resolve();
    });

    await withActiveDatabaseAuthority(fixture.authority, async () => {
      const accepted = dispatchQueryCommand(
        { id: 'query-missing-authority', options: { preferences: {} } },
        {
          emitFn: (event: Record<string, unknown>) => emitted.push(event),
          handleQueryFn: handleQuery,
          logFn: vi.fn(),
          langfuseState: { sampleRate: -1 },
          getLangfuseSampleRateFn: () => 1,
          isLangfuseEnabledFn: () => false,
          getLangfuseProcessorFn: () => null,
          getLangfuseClientFn: () => null,
          startActiveObservation: vi.fn(),
          startObservation: vi.fn(),
          propagateAttributes: vi.fn(),
          getActiveTraceId: vi.fn(),
          getActiveToolSpansFn: () => new Map(),
          oauthSingleton: null,
          getContinuityRoot: vi.fn(),
          backgroundRunPolicyUnavailableCode: 'BACKGROUND_UNAVAILABLE',
          adoptQueryProfileAuthorityFn: () => undefined,
        },
      );

      expect(accepted).toBe(true);
    });

    expect(handleQuery).toHaveBeenCalledTimes(1);
    expect(emitted).toEqual([]);
  });

  afterEach(() => {
    while (roots.length > 0) {
      rmSync(roots.pop()!, { recursive: true, force: true });
    }
    if (originalDbPath === undefined) {
      delete process.env.ORION_DB_PATH;
    } else {
      process.env.ORION_DB_PATH = originalDbPath;
    }
  });
});
