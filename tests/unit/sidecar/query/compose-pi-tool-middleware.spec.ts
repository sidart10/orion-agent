/**
 * Tests for composePiToolMiddleware — Pi tool middleware composer extracted
 * from handleQueryInternal in WFS-handler-decompose step 8.
 *
 * Coverage targets:
 *   - Env-isolation middleware ALWAYS first (cliConfigPath wired)
 *   - Project-detect middleware ONLY when vaultRoot is set
 *   - Permission middleware pushed in EVERY mode, including bypassPermissions
 *     (P3.1, PLAN-mcp-dual-engine-alignment: applyPermissionMiddleware
 *     degrades to the mcp__* block-guard under bypass — the old skip here
 *     made the bypass block-check unreachable)
 *   - THROWS on factory/composition failure (fail-closed contract, 2026-07-03
 *     — the old empty-array return left every Pi tool unprotected)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const logMock = vi.fn();
const emitMock = vi.fn();
const envIsoMockFactory = vi.fn(() => ({ kind: 'env-iso' }));
const projectDetectMockFactory = vi.fn(() => ({ kind: 'project-detect' }));
const applyPermissionMiddlewareMock = vi.fn();

vi.mock('../../../../src-tauri/sidecar/protocol/emit.mjs', () => ({
  emit: (...a: unknown[]) => emitMock(...a),
  log: (...a: unknown[]) => logMock(...a),
}));
vi.mock('../../../../src-tauri/sidecar/engine/pi-hooks.mjs', () => ({
  createEnvIsolationMiddleware: (...a: unknown[]) => envIsoMockFactory(...(a as [])),
  createProjectDetectMiddleware: (...a: unknown[]) => projectDetectMockFactory(...(a as [])),
  applyMiddleware: vi.fn(),
}));
vi.mock('../../../../src-tauri/sidecar/engine/pi-permission-middleware.mjs', () => ({
  applyPermissionMiddleware: (...a: unknown[]) => applyPermissionMiddlewareMock(...(a as [])),
}));

import { composePiToolMiddleware } from '../../../../src-tauri/sidecar/query/compose-pi-tool-middleware.mjs';

const baseCtx = {
  cliConfigPath: '/tmp/cli.json',
  vaultRoot: '/Users/example/Orion/vaults/uid',
  options: { accessMode: 'sandboxed' },
  conversationId: 'conv_x',
  requestId: 'req_1',
};

let savedEnv: NodeJS.ProcessEnv;
beforeEach(() => {
  savedEnv = { ...process.env };
  logMock.mockReset();
  emitMock.mockReset();
  envIsoMockFactory.mockClear();
  projectDetectMockFactory.mockClear();
  applyPermissionMiddlewareMock.mockReset();
});
afterEach(() => {
  for (const k of Object.keys(process.env)) {
    if (!(k in savedEnv)) delete process.env[k];
  }
  Object.assign(process.env, savedEnv);
});

describe('composePiToolMiddleware (env-iso always first)', () => {
  it('env-iso is the FIRST middleware entry, wired with cliConfigPath', async () => {
    const m = await composePiToolMiddleware(baseCtx);
    expect(m[0]).toEqual({ kind: 'env-iso' });
    expect(envIsoMockFactory).toHaveBeenCalledWith(
      expect.objectContaining({
        cliConfigPath: '/tmp/cli.json',
      }),
    );
  });

  it('forwards a stable getMediaCredsPath delegate when supplied by the host', async () => {
    const getMediaCredsPath = vi.fn(() => '/tmp/creds.json');
    await composePiToolMiddleware({
      ...baseCtx,
      getMediaCredsPath,
    });
    expect(envIsoMockFactory).toHaveBeenCalledWith(
      expect.objectContaining({ getMediaCredsPath }),
    );
  });
});

describe('composePiToolMiddleware (vault-gated project-detect)', () => {
  it('threads supplied stable turn delegates into retained middleware', async () => {
    const turnEmit = vi.fn();
    const getRequestId = vi.fn(() => 'req_2');
    const m = await composePiToolMiddleware({
      ...baseCtx,
      emit: turnEmit,
      getRequestId,
    });

    expect(projectDetectMockFactory).toHaveBeenCalledWith(
      expect.objectContaining({ emit: turnEmit, getRequestId }),
    );
    const permissionWrapper = m.find((entry) => typeof entry === 'function') as (
      tools: unknown[],
    ) => unknown;
    permissionWrapper([]);
    expect(applyPermissionMiddlewareMock).toHaveBeenCalledWith(
      [],
      expect.objectContaining({ emit: turnEmit, getRequestId }),
    );
  });

  it('includes project-detect when vaultRoot is set', async () => {
    const m = await composePiToolMiddleware(baseCtx);
    expect(m).toContainEqual({ kind: 'project-detect' });
    expect(projectDetectMockFactory).toHaveBeenCalledWith(
      expect.objectContaining({
        vaultRoot: '/Users/example/Orion/vaults/uid',
      }),
    );
  });

  it('OMITS project-detect when vaultRoot is null', async () => {
    const m = await composePiToolMiddleware({ ...baseCtx, vaultRoot: null });
    expect(m).not.toContainEqual({ kind: 'project-detect' });
    expect(projectDetectMockFactory).not.toHaveBeenCalled();
  });
});

describe('composePiToolMiddleware (permission layer in every access profile)', () => {
  it('includes permission middleware in Sandboxed mode', async () => {
    const m = await composePiToolMiddleware(baseCtx);
    // permission middleware is a function wrapper, not an object — count it
    expect(m.filter((x) => typeof x === 'function').length).toBe(1);
  });

  it('pushes the permission wrapper in Unrestricted too', async () => {
    const m = await composePiToolMiddleware({
      ...baseCtx,
      options: { accessMode: 'unrestricted' },
    });
    const wrappers = m.filter((x) => typeof x === 'function');
    expect(wrappers.length).toBe(1);

    (wrappers[0] as (tools: unknown[]) => unknown)([]);
    expect(applyPermissionMiddlewareMock).toHaveBeenCalledWith(
      [],
      expect.objectContaining({ accessMode: 'unrestricted' }),
    );
  });

  it('throws (fail-closed) when a middleware factory fails, instead of returning unprotected tools', async () => {
    envIsoMockFactory.mockImplementationOnce(() => {
      throw new Error('factory exploded');
    });
    await expect(composePiToolMiddleware(baseCtx)).rejects.toThrow(
      /Pi tool middleware failed to initialize: factory exploded/,
    );
    expect(logMock).toHaveBeenCalledWith(expect.stringMatching(/failing query closed/));
  });

  it('logs the middleware count + accessMode', async () => {
    await composePiToolMiddleware(baseCtx);
    expect(logMock).toHaveBeenCalledWith(
      expect.stringMatching(/Tool middleware: 3 layers \(accessMode=sandboxed\)/),
    );

    logMock.mockClear();
    await composePiToolMiddleware({
      ...baseCtx,
      options: { accessMode: 'unrestricted' },
    });
    expect(logMock).toHaveBeenCalledWith(
      expect.stringMatching(/Tool middleware: 3 layers \(accessMode=unrestricted\)/),
    );
  });
});
