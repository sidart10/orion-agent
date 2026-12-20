import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useUnrestrictedConsentStore, selectConsentAcknowledged } from '@/stores/unrestrictedConsentStore';

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));

const PENDING = {
  consentVersion: 1,
  identityAvailable: true,
  acknowledged: false,
  acknowledgedAt: null,
  userIdentity: 'uid-1',
};

describe('unrestrictedConsentStore (#587 Phase B) — renderer cache of the Rust receipt', () => {
  beforeEach(() => {
    useUnrestrictedConsentStore.getState().reset();
    invokeMock.mockReset();
  });

  it('starts unknown and never invents an acknowledgement', () => {
    const s = useUnrestrictedConsentStore.getState();
    expect(s.state).toBeNull();
    expect(selectConsentAcknowledged(s)).toBe(false);
  });

  it('refresh caches what Rust reports', async () => {
    invokeMock.mockResolvedValueOnce(PENDING);
    const result = await useUnrestrictedConsentStore.getState().refresh();
    expect(invokeMock).toHaveBeenCalledWith('get_unrestricted_consent_state');
    expect(result).toEqual(PENDING);
    expect(useUnrestrictedConsentStore.getState().state).toEqual(PENDING);
    expect(selectConsentAcknowledged(useUnrestrictedConsentStore.getState())).toBe(false);
  });

  it('a failed refresh leaves the cache unknown (fail closed) and records the error', async () => {
    invokeMock.mockRejectedValueOnce(new Error('ipc down'));
    const result = await useUnrestrictedConsentStore.getState().refresh();
    expect(result).toBeNull();
    expect(useUnrestrictedConsentStore.getState().state).toBeNull();
    expect(useUnrestrictedConsentStore.getState().error).toBe('ipc down');
  });

  it('acknowledge sends the versioned copy digest and caches the receipt', async () => {
    invokeMock.mockResolvedValueOnce({ ...PENDING, acknowledged: true, acknowledgedAt: 'now' });
    const state = await useUnrestrictedConsentStore.getState().acknowledge();
    expect(invokeMock).toHaveBeenCalledWith('acknowledge_unrestricted_consent', {
      copyDigest: expect.stringMatching(/^fnv1a32-[0-9a-f]{8}$/),
    });
    expect(state.acknowledged).toBe(true);
    expect(selectConsentAcknowledged(useUnrestrictedConsentStore.getState())).toBe(true);
  });

  it('acknowledge rethrows so the dialog can show why (e.g. no signed-in identity)', async () => {
    invokeMock.mockRejectedValueOnce(new Error('Sign in before enabling Unrestricted access'));
    await expect(useUnrestrictedConsentStore.getState().acknowledge()).rejects.toThrow(/Sign in/);
    expect(useUnrestrictedConsentStore.getState().state).toBeNull();
  });

  it('reset drops the cache so another identity cannot inherit it', async () => {
    invokeMock.mockResolvedValueOnce({ ...PENDING, acknowledged: true, acknowledgedAt: 'now' });
    await useUnrestrictedConsentStore.getState().refresh();
    expect(selectConsentAcknowledged(useUnrestrictedConsentStore.getState())).toBe(true);
    useUnrestrictedConsentStore.getState().reset();
    expect(useUnrestrictedConsentStore.getState().state).toBeNull();
    expect(selectConsentAcknowledged(useUnrestrictedConsentStore.getState())).toBe(false);
  });
});
