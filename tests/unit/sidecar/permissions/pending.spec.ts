import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('pending permission lifecycle', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('claims a durable waiter once and consumes only the matching token', async () => {
    const pending = await import('../../../../src-tauri/sidecar/permissions/pending.mjs');
    const response = pending.waitForPermissionResponse('perm-1', { ownerRequestId: 'query-1' });

    const prepared = pending.preparePermissionResponse('perm-1');
    expect(prepared.accepted).toBe(true);
    expect(prepared.prepareToken).toEqual(expect.any(String));
    expect(pending.preparePermissionResponse('perm-1')).toEqual({
      accepted: false,
      prepareToken: null,
    });
    expect(pending.handlePermissionResponse({
      requestId: 'perm-1',
      allowed: true,
      prepareToken: 'wrong',
    })).toBe(false);
    expect(pending.handlePermissionResponse({
      requestId: 'perm-1',
      allowed: true,
      prepareToken: prepared.prepareToken,
    })).toBe(true);
    await expect(response).resolves.toMatchObject({ allowed: true });
    pending.cleanupPending();
  });

  it('aborts only the matching prepared claim and leaves the waiter retryable', async () => {
    const pending = await import('../../../../src-tauri/sidecar/permissions/pending.mjs');
    const response = pending.waitForPermissionResponse('perm-retry', { ownerRequestId: 'query-1' });
    const first = pending.preparePermissionResponse('perm-retry');

    expect(pending.abortPermissionResponse('perm-retry', 'wrong-token')).toBe(false);
    expect(pending.preparePermissionResponse('perm-retry')).toEqual({
      accepted: false,
      prepareToken: null,
    });
    expect(pending.abortPermissionResponse('perm-retry', first.prepareToken)).toBe(true);

    const retry = pending.preparePermissionResponse('perm-retry');
    expect(retry.accepted).toBe(true);
    expect(retry.prepareToken).not.toBe(first.prepareToken);
    expect(pending.handlePermissionResponse({
      requestId: 'perm-retry',
      allowed: true,
      prepareToken: retry.prepareToken,
    })).toBe(true);
    await expect(response).resolves.toMatchObject({ allowed: true });
    pending.cleanupPending();
  });

  it('fails closed when aborting a waiting, unknown, or completed waiter', async () => {
    const pending = await import('../../../../src-tauri/sidecar/permissions/pending.mjs');
    const response = pending.waitForPermissionResponse('perm-complete');

    expect(pending.abortPermissionResponse('unknown', 'token')).toBe(false);
    expect(pending.abortPermissionResponse('perm-complete', 'token')).toBe(false);
    expect(pending.handlePermissionResponse({ requestId: 'perm-complete', allowed: false })).toBe(true);
    await response;
    expect(pending.abortPermissionResponse('perm-complete', 'token')).toBe(false);
    pending.cleanupPending();
  });

  it('cancels every waiter owned by a terminal query', async () => {
    const pending = await import('../../../../src-tauri/sidecar/permissions/pending.mjs');
    const first = pending.waitForPermissionResponse('perm-a', { ownerRequestId: 'query-1' });
    const second = pending.waitForPermissionResponse('perm-b', { ownerRequestId: 'query-2' });

    expect(pending.cancelPermissionResponsesForOwner('query-1')).toBe(1);
    await expect(first).resolves.toMatchObject({ allowed: false, decision: 'deny' });
    expect(pending.handlePermissionResponse({ requestId: 'perm-b', allowed: false })).toBe(true);
    await expect(second).resolves.toMatchObject({ allowed: false });
    pending.cleanupPending();
  });

  it('expires abandoned permission prompts', async () => {
    vi.useFakeTimers();
    const pending = await import('../../../../src-tauri/sidecar/permissions/pending.mjs');
    const response = pending.waitForPermissionResponse('perm-expired');

    await vi.advanceTimersByTimeAsync(15 * 60 * 1000);
    await expect(response).resolves.toMatchObject({
      allowed: false,
      message: expect.stringContaining('expired'),
    });
    pending.cleanupPending();
  });
});
