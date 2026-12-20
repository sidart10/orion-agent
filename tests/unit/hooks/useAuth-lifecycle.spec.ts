import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  onIdTokenChanged: vi.fn(),
  firebaseSignOut: vi.fn(),
  getFirebaseAuth: vi.fn(async () => ({ currentUser: null })),
  getDeviceId: vi.fn(async () => 'device-id'),
  setSentryUser: vi.fn(),
  clearActiveVault: vi.fn(),
  clearVaultRoot: vi.fn(),
  resetAllStores: vi.fn(),
  subscribeAuthRecovery: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));
vi.mock('firebase/auth', () => ({
  onIdTokenChanged: mocks.onIdTokenChanged,
  signOut: mocks.firebaseSignOut,
}));
vi.mock('@/lib/firebase/config', () => ({ getFirebaseAuth: mocks.getFirebaseAuth }));
vi.mock('@/lib/ipc/device', () => ({ getDeviceId: mocks.getDeviceId }));
vi.mock('@/lib/sentry', () => ({ setSentryUser: mocks.setSentryUser }));
vi.mock('@/lib/ipc/vault', () => ({ clearActiveVault: mocks.clearActiveVault }));
vi.mock('@/lib/path-service', () => ({ clearVaultRoot: mocks.clearVaultRoot }));
vi.mock('@/lib/store-reset', () => ({ resetAllStores: mocks.resetAllStores }));
vi.mock('@/lib/ipc/credentials', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/ipc/credentials')>(),
  subscribeToAuthLifecycleRecoveryEvents: mocks.subscribeAuthRecovery,
}));

import { useAuth } from '@/hooks/useAuth';
import {
  trackDesktopAuthAdoption,
  type DesktopAuthAdoptionOutcome,
} from '@/lib/firebase/auth';
import {
  hasCommittedAuthClearFence,
  noteCommittedClearFirebaseObserved,
  noteCommittedClearRustReconciled,
  resetSignOutLifecycle,
  useAuthStore,
} from '@/stores/authStore';
import { trackAuthLifecycleRecoveryBinding } from '@/lib/ipc/credentials';

const COMMITTED_CLEAR_FENCE_STORAGE_KEY = 'orion.auth.committed-clear-fence.v1';

type AuthListener = (user: null | {
  uid: string;
  email: string | null;
  displayName: string | null;
  photoURL: string | null;
  getIdToken: (force?: boolean) => Promise<string>;
}) => Promise<void>;

type RecoveryHandlers = {
  onRecovered?: (payload: {
    attemptId: string;
    requestedGeneration: string;
    generation: number;
    recoveredCommittedGeneration: number;
  }) => void | Promise<void>;
  onRecoveryRequired?: (payload: {
    attemptId: string;
    requestedGeneration: string;
    committedGeneration: number;
    degradation: {
      failedPhase: 'forwardRecovery';
      code: string;
      recoveryState: 'exhausted';
      retryable: false;
      message: string;
    };
  }) => void | Promise<void>;
};

type LifecycleBinding = { attemptId: string; generation: string };

function lifecycleBinding(args: Record<string, unknown>): LifecycleBinding {
  return {
    attemptId: String(args.attemptId),
    generation: String(args.generation),
  };
}

function recoverySuccess(
  binding: LifecycleBinding,
  generation: number,
  recoveredCommittedGeneration: number,
) {
  return {
    attemptId: binding.attemptId,
    requestedGeneration: binding.generation,
    generation,
    recoveredCommittedGeneration,
  };
}

function recoveryRequired(
  binding: LifecycleBinding,
  committedGeneration: number,
  message: string,
) {
  return {
    attemptId: binding.attemptId,
    requestedGeneration: binding.generation,
    committedGeneration,
    degradation: {
      failedPhase: 'forwardRecovery' as const,
      code: 'AUTH_LIFECYCLE_FORWARD_RECOVERY_EXHAUSTED',
      recoveryState: 'exhausted' as const,
      retryable: false as const,
      message,
    },
  };
}

function readyReceipt(args: Record<string, unknown>) {
  return {
    attemptId: args.attemptId,
    requestedGeneration: args.generation,
    readyGeneration: 9,
    status: 'ready',
  };
}

function degradedReceipt(args: Record<string, unknown>) {
  return {
    attemptId: String(args.attemptId),
    requestedGeneration: String(args.generation),
    committedGeneration: 9,
    readyGeneration: null,
    status: 'committedDegraded' as const,
    degradation: {
      failedPhase: 'cronActivation' as const,
      code: 'CRON_ACTIVATION_FAILED',
      recoveryState: 'scheduled' as const,
      retryable: true,
      message: 'Cron activation recovery is scheduled',
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function tokenDigest(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

describe('useAuth lifecycle gate', () => {
  let listener: AuthListener;
  let recoveryHandlers: RecoveryHandlers;

  beforeEach(() => {
    vi.resetAllMocks();
    resetSignOutLifecycle();
    noteCommittedClearFirebaseObserved();
    noteCommittedClearRustReconciled();
    mocks.getFirebaseAuth.mockResolvedValue({ currentUser: null });
    mocks.getDeviceId.mockResolvedValue('device-id');
    mocks.subscribeAuthRecovery.mockImplementation(async (handlers: RecoveryHandlers) => {
      recoveryHandlers = handlers;
      return vi.fn();
    });
    useAuthStore.setState({
      user: null,
      loading: true,
      error: null,
      idToken: null,
      deviceLinked: false,
      deviceLinkFailed: false,
    });
    mocks.onIdTokenChanged.mockImplementation((_auth, callback: AuthListener) => {
      listener = callback;
      return vi.fn();
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
  });

  it('keeps authenticated UI hidden until Rust returns the exact ready receipt', async () => {
    const barrier = deferred<unknown>();
    mocks.invoke.mockImplementation((command: string) => {
      if (command === 'set_firebase_auth') return barrier.promise;
      throw new Error(`unexpected command: ${command}`);
    });
    const user = {
      uid: 'user-1',
      email: 'user@example.com',
      displayName: 'User',
      photoURL: null,
      getIdToken: vi.fn(async () => 'firebase-token'),
    };

    const hook = renderHook(() => useAuth());
    await waitFor(() => expect(mocks.onIdTokenChanged).toHaveBeenCalledOnce());

    let event!: Promise<void>;
    act(() => { event = listener(user); });
    await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith(
      'set_firebase_auth',
      expect.objectContaining({
        token: 'firebase-token',
        uid: 'user-1',
        attemptId: expect.stringMatching(/^[0-9a-f-]{36}$/i),
        generation: expect.stringMatching(/^[1-9]\d*$/),
      }),
    ));
    expect(useAuthStore.getState().user).toBeNull();
    expect(useAuthStore.getState().loading).toBe(true);

    const args = mocks.invoke.mock.calls[0][1] as Record<string, unknown>;
    barrier.resolve(readyReceipt(args));
    await act(async () => { await event; });

    expect(useAuthStore.getState().user?.uid).toBe('user-1');
    expect(useAuthStore.getState().idToken).toBe('firebase-token');
    expect(useAuthStore.getState().loading).toBe(false);
    const binding = lifecycleBinding(args);
    const retrackedRelease = trackAuthLifecycleRecoveryBinding(binding);
    retrackedRelease();
    hook.unmount();
  });

  it('keeps auth gated without compensation when sign-in commits degraded', async () => {
    mocks.invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
      if (command === 'set_firebase_auth') return degradedReceipt(args);
      throw new Error(`unexpected command: ${command}`);
    });
    const user = {
      uid: 'user-1',
      email: null,
      displayName: null,
      photoURL: null,
      getIdToken: vi.fn(async () => 'firebase-token'),
    };

    const hook = renderHook(() => useAuth());
    await waitFor(() => expect(mocks.onIdTokenChanged).toHaveBeenCalledOnce());
    await act(async () => { await listener(user); });

    expect(mocks.invoke.mock.calls.map(([command]) => command)).toEqual(['set_firebase_auth']);
    expect(mocks.firebaseSignOut).not.toHaveBeenCalled();
    expect(useAuthStore.getState().user).toBeNull();
    expect(useAuthStore.getState().idToken).toBeNull();
    expect(useAuthStore.getState().loading).toBe(true);
    expect(useAuthStore.getState().error).toContain('Cron activation recovery is scheduled');
    const binding = lifecycleBinding(
      mocks.invoke.mock.calls[0][1] as Record<string, unknown>,
    );
    hook.unmount();
    const retrackedRelease = trackAuthLifecycleRecoveryBinding(binding);
    retrackedRelease();
  });

  it('publishes the full authenticated state only after the matching recovery succeeds', async () => {
    mocks.invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
      if (command === 'set_firebase_auth') return degradedReceipt(args);
      throw new Error(`unexpected command: ${command}`);
    });
    const user = {
      uid: 'recovered-user',
      email: 'recovered@example.com',
      displayName: 'Recovered',
      photoURL: null,
      getIdToken: vi.fn(async () => 'recovered-token'),
    };

    const hook = renderHook(() => useAuth());
    await waitFor(() => expect(mocks.subscribeAuthRecovery).toHaveBeenCalledOnce());
    await waitFor(() => expect(mocks.onIdTokenChanged).toHaveBeenCalledOnce());
    await act(async () => { await listener(user); });
    expect(useAuthStore.getState().loading).toBe(true);
    const binding = lifecycleBinding(
      mocks.invoke.mock.calls[0][1] as Record<string, unknown>,
    );

    await act(async () => {
      await recoveryHandlers.onRecovered?.(recoverySuccess(binding, 10, 9));
    });

    expect(mocks.invoke.mock.calls.map(([command]) => command)).toEqual(['set_firebase_auth']);
    expect(useAuthStore.getState().user?.uid).toBe('recovered-user');
    expect(useAuthStore.getState().idToken).toBe('recovered-token');
    expect(useAuthStore.getState().deviceLinked).toBe(true);
    expect(useAuthStore.getState().deviceLinkFailed).toBe(false);
    expect(useAuthStore.getState().error).toBeNull();
    expect(useAuthStore.getState().loading).toBe(false);
    hook.unmount();
  });

  it('ignores an early mismatched binding and preserves exact success before the receipt', async () => {
    const receipt = deferred<unknown>();
    mocks.invoke.mockImplementation((command: string) => {
      if (command === 'set_firebase_auth') return receipt.promise;
      throw new Error(`unexpected command: ${command}`);
    });
    const user = {
      uid: 'early-recovery-user',
      email: 'early@example.com',
      displayName: 'Early',
      photoURL: null,
      getIdToken: vi.fn(async () => 'early-recovery-token'),
    };

    const hook = renderHook(() => useAuth());
    await waitFor(() => expect(mocks.subscribeAuthRecovery).toHaveBeenCalledOnce());
    await waitFor(() => expect(mocks.onIdTokenChanged).toHaveBeenCalledOnce());
    let authEvent!: Promise<void>;
    act(() => { authEvent = listener(user); });
    await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith(
      'set_firebase_auth',
      expect.any(Object),
    ));
    const args = mocks.invoke.mock.calls[0][1] as Record<string, unknown>;
    const binding = lifecycleBinding(args);

    await act(async () => {
      await recoveryHandlers.onRecoveryRequired?.(recoveryRequired({
        attemptId: '40000000-0000-4000-8000-000000000004',
        generation: binding.generation,
      }, 9, 'Unrelated recovery is exhausted'));
      await recoveryHandlers.onRecovered?.(recoverySuccess(binding, 10, 9));
    });
    receipt.resolve(degradedReceipt(args));
    await act(async () => { await authEvent; });

    expect(mocks.invoke.mock.calls.map(([command]) => command)).toEqual(['set_firebase_auth']);
    expect(useAuthStore.getState().user?.uid).toBe('early-recovery-user');
    expect(useAuthStore.getState().idToken).toBe('early-recovery-token');
    expect(useAuthStore.getState().deviceLinked).toBe(true);
    expect(useAuthStore.getState().error).toBeNull();
    expect(useAuthStore.getState().loading).toBe(false);
    hook.unmount();
  });

  it('keeps the first terminal outcome immutable for one committed generation', async () => {
    const receipt = deferred<unknown>();
    mocks.invoke.mockImplementation((command: string) => {
      if (command === 'set_firebase_auth') return receipt.promise;
      throw new Error(`unexpected command: ${command}`);
    });
    const user = {
      uid: 'early-exhausted-user',
      email: null,
      displayName: null,
      photoURL: null,
      getIdToken: vi.fn(async () => 'early-exhausted-token'),
    };

    const hook = renderHook(() => useAuth());
    await waitFor(() => expect(mocks.subscribeAuthRecovery).toHaveBeenCalledOnce());
    await waitFor(() => expect(mocks.onIdTokenChanged).toHaveBeenCalledOnce());
    let authEvent!: Promise<void>;
    act(() => { authEvent = listener(user); });
    await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith(
      'set_firebase_auth',
      expect.any(Object),
    ));
    const args = mocks.invoke.mock.calls[0][1] as Record<string, unknown>;
    const binding = lifecycleBinding(args);

    await act(async () => {
      await recoveryHandlers.onRecoveryRequired?.(
        recoveryRequired(binding, 9, 'First recovery outcome is exhausted'),
      );
      await recoveryHandlers.onRecovered?.(recoverySuccess(binding, 10, 9));
    });
    receipt.resolve(degradedReceipt(args));
    await act(async () => { await authEvent; });

    expect(useAuthStore.getState().user).toBeNull();
    expect(useAuthStore.getState().idToken).toBeNull();
    expect(useAuthStore.getState().error).toBe('First recovery outcome is exhausted');
    expect(useAuthStore.getState().loading).toBe(true);
    hook.unmount();
  });

  it('fails closed when an exact early outcome contradicts the degraded committed generation', async () => {
    const receipt = deferred<unknown>();
    mocks.invoke.mockImplementation((command: string) => {
      if (command === 'set_firebase_auth') return receipt.promise;
      throw new Error(`unexpected command: ${command}`);
    });
    const user = {
      uid: 'mismatched-commit-user',
      email: null,
      displayName: null,
      photoURL: null,
      getIdToken: vi.fn(async () => 'mismatched-commit-token'),
    };

    const hook = renderHook(() => useAuth());
    await waitFor(() => expect(mocks.onIdTokenChanged).toHaveBeenCalledOnce());
    let authEvent!: Promise<void>;
    act(() => { authEvent = listener(user); });
    await waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith(
      'set_firebase_auth',
      expect.any(Object),
    ));
    const args = mocks.invoke.mock.calls[0][1] as Record<string, unknown>;
    const binding = lifecycleBinding(args);

    await act(async () => {
      await recoveryHandlers.onRecovered?.(recoverySuccess(binding, 11, 10));
    });
    receipt.resolve(degradedReceipt(args));
    await act(async () => { await authEvent; });

    expect(useAuthStore.getState().user).toBeNull();
    expect(useAuthStore.getState().idToken).toBeNull();
    expect(useAuthStore.getState().loading).toBe(true);
    expect(useAuthStore.getState().error).toContain('mismatched committed generation');
    const retrackedRelease = trackAuthLifecycleRecoveryBinding(binding);
    retrackedRelease();
    hook.unmount();
  });

  it('keeps matching exhausted recovery fail-closed with its final error', async () => {
    mocks.invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
      if (command === 'set_firebase_auth') return degradedReceipt(args);
      throw new Error(`unexpected command: ${command}`);
    });
    const user = {
      uid: 'exhausted-user',
      email: null,
      displayName: null,
      photoURL: null,
      getIdToken: vi.fn(async () => 'exhausted-token'),
    };

    const hook = renderHook(() => useAuth());
    await waitFor(() => expect(mocks.subscribeAuthRecovery).toHaveBeenCalledOnce());
    await waitFor(() => expect(mocks.onIdTokenChanged).toHaveBeenCalledOnce());
    await act(async () => { await listener(user); });
    const binding = lifecycleBinding(
      mocks.invoke.mock.calls[0][1] as Record<string, unknown>,
    );
    await act(async () => {
      await recoveryHandlers.onRecoveryRequired?.(
        recoveryRequired(binding, 9, 'Automatic recovery is exhausted'),
      );
    });

    expect(useAuthStore.getState().user).toBeNull();
    expect(useAuthStore.getState().idToken).toBeNull();
    expect(useAuthStore.getState().error).toBe('Automatic recovery is exhausted');
    expect(useAuthStore.getState().loading).toBe(true);
    hook.unmount();
  });

  it('ignores mismatched and stale recovery success events', async () => {
    const commands: string[] = [];
    mocks.invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
      commands.push(command);
      if (command === 'set_firebase_auth') return degradedReceipt(args);
      if (command === 'clear_firebase_auth') return readyReceipt(args);
      throw new Error(`unexpected command: ${command}`);
    });
    const user = {
      uid: 'stale-recovery-user',
      email: null,
      displayName: null,
      photoURL: null,
      getIdToken: vi.fn(async () => 'stale-recovery-token'),
    };

    const hook = renderHook(() => useAuth());
    await waitFor(() => expect(mocks.subscribeAuthRecovery).toHaveBeenCalledOnce());
    await waitFor(() => expect(mocks.onIdTokenChanged).toHaveBeenCalledOnce());
    await act(async () => { await listener(user); });
    const binding = lifecycleBinding(
      mocks.invoke.mock.calls[0][1] as Record<string, unknown>,
    );
    await act(async () => {
      await recoveryHandlers.onRecovered?.(recoverySuccess({
        attemptId: '40000000-0000-4000-8000-000000000004',
        generation: binding.generation,
      }, 11, 10));
    });
    expect(useAuthStore.getState().user).toBeNull();

    await act(async () => { await listener(null); });
    const retrackedRelease = trackAuthLifecycleRecoveryBinding(binding);
    retrackedRelease();
    await act(async () => {
      await recoveryHandlers.onRecovered?.(recoverySuccess(binding, 12, 9));
    });

    expect(commands).toEqual(['set_firebase_auth', 'clear_firebase_auth']);
    expect(useAuthStore.getState().user).toBeNull();
    expect(useAuthStore.getState().idToken).toBeNull();
    expect(useAuthStore.getState().loading).toBe(false);
    hook.unmount();
  });

  it('does not publish recovered auth while a committed-clear fence is active', async () => {
    mocks.invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
      if (command === 'set_firebase_auth') return degradedReceipt(args);
      throw new Error(`unexpected command: ${command}`);
    });
    const user = {
      uid: 'fenced-recovery-user',
      email: null,
      displayName: null,
      photoURL: null,
      getIdToken: vi.fn(async () => 'fenced-recovery-token'),
    };

    const hook = renderHook(() => useAuth());
    await waitFor(() => expect(mocks.subscribeAuthRecovery).toHaveBeenCalledOnce());
    await waitFor(() => expect(mocks.onIdTokenChanged).toHaveBeenCalledOnce());
    await act(async () => { await listener(user); });
    const binding = lifecycleBinding(
      mocks.invoke.mock.calls[0][1] as Record<string, unknown>,
    );
    localStorage.setItem(COMMITTED_CLEAR_FENCE_STORAGE_KEY, 'pending');
    await act(async () => {
      await recoveryHandlers.onRecovered?.(recoverySuccess(binding, 10, 9));
    });

    expect(useAuthStore.getState().user).toBeNull();
    expect(useAuthStore.getState().idToken).toBeNull();
    expect(useAuthStore.getState().loading).toBe(true);
    expect(hasCommittedAuthClearFence()).toBe(true);
    hook.unmount();
  });

  it('keeps auth gated when desktop adoption carries a degraded receipt', async () => {
    const binding = {
      attemptId: '20000000-0000-4000-8000-000000000002',
      generation: '1700000000001',
    };
    const token = 'desktop-firebase-token';
    trackDesktopAuthAdoption(Promise.resolve({
      ok: true,
      uid: 'desktop-user',
      firebaseTokenDigest: await tokenDigest(token),
      binding,
      receipt: degradedReceipt(binding),
    }));
    const user = {
      uid: 'desktop-user',
      email: null,
      displayName: null,
      photoURL: null,
      getIdToken: vi.fn(async () => token),
    };

    const hook = renderHook(() => useAuth());
    await waitFor(() => expect(mocks.onIdTokenChanged).toHaveBeenCalledOnce());
    await act(async () => { await listener(user); });

    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(mocks.firebaseSignOut).not.toHaveBeenCalled();
    expect(useAuthStore.getState().user).toBeNull();
    expect(useAuthStore.getState().loading).toBe(true);
    expect(useAuthStore.getState().error).toContain('Cron activation recovery is scheduled');
    hook.unmount();
  });

  it('consumes an exact early recovery after a degraded desktop adoption is claimed', async () => {
    const binding = {
      attemptId: '60000000-0000-4000-8000-000000000006',
      generation: '1700000000006',
    };
    const token = 'desktop-early-adoption-token';
    const adoption = deferred<DesktopAuthAdoptionOutcome>();
    const releaseDesktopBinding = trackAuthLifecycleRecoveryBinding(binding);
    trackDesktopAuthAdoption(adoption.promise);
    const user = {
      uid: 'desktop-early-adoption-user',
      email: 'desktop@example.com',
      displayName: null,
      photoURL: null,
      getIdToken: vi.fn(async () => token),
    };

    const hook = renderHook(() => useAuth());
    await waitFor(() => expect(mocks.subscribeAuthRecovery).toHaveBeenCalledOnce());
    await waitFor(() => expect(mocks.onIdTokenChanged).toHaveBeenCalledOnce());
    let authEvent!: Promise<void>;
    act(() => { authEvent = listener(user); });
    await Promise.resolve();

    await act(async () => {
      await recoveryHandlers.onRecovered?.(recoverySuccess(binding, 13, 12));
    });
    adoption.resolve({
      ok: true,
      uid: user.uid,
      firebaseTokenDigest: await tokenDigest(token),
      binding,
      receipt: {
        ...degradedReceipt(binding),
        committedGeneration: 12,
      },
    });
    await act(async () => { await authEvent; });

    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(useAuthStore.getState().user?.uid).toBe(user.uid);
    expect(useAuthStore.getState().idToken).toBe(token);
    expect(useAuthStore.getState().loading).toBe(false);
    const retrackedRelease = trackAuthLifecycleRecoveryBinding(binding);
    retrackedRelease();
    releaseDesktopBinding();
    hook.unmount();
  });

  it('fails closed without compensation when Rust returns a mismatched receipt', async () => {
    mocks.invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
      if (command === 'set_firebase_auth') {
        return { ...readyReceipt(args), attemptId: crypto.randomUUID() };
      }
      throw new Error(`unexpected command: ${command}`);
    });
    const user = {
      uid: 'user-1',
      email: null,
      displayName: null,
      photoURL: null,
      getIdToken: vi.fn(async () => 'firebase-token'),
    };

    const hook = renderHook(() => useAuth());
    await waitFor(() => expect(mocks.onIdTokenChanged).toHaveBeenCalledOnce());
    await act(async () => { await listener(user); });

    expect(mocks.firebaseSignOut).not.toHaveBeenCalled();
    expect(mocks.invoke.mock.calls.map(([command]) => command)).toEqual(['set_firebase_auth']);
    expect(useAuthStore.getState().user).toBeNull();
    expect(useAuthStore.getState().idToken).toBeNull();
    expect(useAuthStore.getState().loading).toBe(true);
    expect(useAuthStore.getState().error).toContain('mismatched lifecycle receipt');
    hook.unmount();
  });

  it('preserves prior state behind the gate when the sign-in result is lost', async () => {
    useAuthStore.setState({
      user: {
        uid: 'previous-user',
        email: 'previous@example.com',
        displayName: null,
        photoURL: null,
      },
      idToken: 'previous-token',
      loading: false,
    });
    mocks.invoke.mockRejectedValue(new Error('auth lifecycle transport unavailable'));
    const user = {
      uid: 'new-user',
      email: null,
      displayName: null,
      photoURL: null,
      getIdToken: vi.fn(async () => 'new-token'),
    };

    const hook = renderHook(() => useAuth());
    await waitFor(() => expect(mocks.onIdTokenChanged).toHaveBeenCalledOnce());
    await act(async () => { await listener(user); });

    expect(mocks.firebaseSignOut).not.toHaveBeenCalled();
    expect(mocks.invoke.mock.calls.map(([command]) => command)).toEqual(['set_firebase_auth']);
    expect(useAuthStore.getState().user?.uid).toBe('previous-user');
    expect(useAuthStore.getState().idToken).toBe('previous-token');
    expect(useAuthStore.getState().loading).toBe(true);
    expect(useAuthStore.getState().error).toBe('auth lifecycle transport unavailable');
    hook.unmount();
  });

  it('blocks a same-process Firebase token replay after a committed degraded clear', async () => {
    const commands: string[] = [];
    mocks.invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
      commands.push(command);
      if (command === 'clear_firebase_auth') {
        return commands.length === 1 ? degradedReceipt(args) : readyReceipt(args);
      }
      throw new Error(`unexpected command: ${command}`);
    });
    mocks.firebaseSignOut
      .mockRejectedValueOnce(new Error('firebase unavailable'))
      .mockResolvedValueOnce(undefined);
    const replayedUser = {
      uid: 'replayed-user',
      email: 'replayed@example.com',
      displayName: null,
      photoURL: null,
      getIdToken: vi.fn(async () => 'replayed-token'),
    };

    const hook = renderHook(() => useAuth());
    await waitFor(() => expect(mocks.onIdTokenChanged).toHaveBeenCalledOnce());
    await expect(useAuthStore.getState().signOut()).rejects.toThrow('firebase unavailable');
    expect(hasCommittedAuthClearFence()).toBe(true);

    await act(async () => { await listener(replayedUser); });

    expect(replayedUser.getIdToken).not.toHaveBeenCalled();
    expect(commands).toEqual(['clear_firebase_auth']);
    expect(mocks.firebaseSignOut).toHaveBeenCalledTimes(2);
    expect(useAuthStore.getState().user).toBeNull();
    expect(useAuthStore.getState().idToken).toBeNull();
    expect(useAuthStore.getState().loading).toBe(true);
    expect(hasCommittedAuthClearFence()).toBe(true);

    await act(async () => { await listener(null); });

    expect(commands).toEqual(['clear_firebase_auth']);
    expect(hasCommittedAuthClearFence()).toBe(false);
    expect(useAuthStore.getState().loading).toBe(false);
    hook.unmount();
  });

  it('blocks a token refresh that crosses a committed degraded clear while awaiting its token', async () => {
    const token = deferred<string>();
    const commands: string[] = [];
    mocks.invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
      commands.push(command);
      if (command === 'clear_firebase_auth') return degradedReceipt(args);
      if (command === 'set_firebase_auth') return readyReceipt(args);
      throw new Error(`unexpected command: ${command}`);
    });
    mocks.firebaseSignOut
      .mockRejectedValueOnce(new Error('firebase unavailable'))
      .mockResolvedValueOnce(undefined);
    const crossingUser = {
      uid: 'crossing-user',
      email: 'crossing@example.com',
      displayName: null,
      photoURL: null,
      getIdToken: vi.fn(() => token.promise),
    };

    const hook = renderHook(() => useAuth());
    await waitFor(() => expect(mocks.onIdTokenChanged).toHaveBeenCalledOnce());
    let refresh!: Promise<void>;
    act(() => { refresh = listener(crossingUser); });
    await waitFor(() => expect(crossingUser.getIdToken).toHaveBeenCalledOnce());

    await expect(useAuthStore.getState().signOut()).rejects.toThrow('firebase unavailable');
    expect(hasCommittedAuthClearFence()).toBe(true);
    token.resolve('crossing-token');
    await act(async () => { await refresh; });

    expect(commands).toEqual(['clear_firebase_auth']);
    expect(mocks.firebaseSignOut).toHaveBeenCalledTimes(2);
    expect(useAuthStore.getState().user).toBeNull();
    expect(useAuthStore.getState().idToken).toBeNull();
    expect(useAuthStore.getState().loading).toBe(true);
    expect(hasCommittedAuthClearFence()).toBe(true);
    hook.unmount();
  });

  it('does not dispatch a stale credential after a newer null event clears the fence', async () => {
    const token = deferred<string>();
    const unrelatedAdoption = deferred<DesktopAuthAdoptionOutcome>();
    trackDesktopAuthAdoption(unrelatedAdoption.promise);
    const commands: string[] = [];
    mocks.invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
      commands.push(command);
      if (command === 'clear_firebase_auth' || command === 'set_firebase_auth') {
        return readyReceipt(args);
      }
      throw new Error(`unexpected command: ${command}`);
    });
    const staleUser = {
      uid: 'stale-user',
      email: 'stale@example.com',
      displayName: null,
      photoURL: null,
      getIdToken: vi.fn(() => token.promise),
    };

    const hook = renderHook(() => useAuth());
    await waitFor(() => expect(mocks.onIdTokenChanged).toHaveBeenCalledOnce());
    let staleRefresh!: Promise<void>;
    act(() => { staleRefresh = listener(staleUser); });
    await waitFor(() => expect(staleUser.getIdToken).toHaveBeenCalledOnce());
    await act(async () => {
      token.resolve('stale-token');
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(commands).toEqual([]);

    await act(async () => { await listener(null); });
    expect(commands).toEqual(['clear_firebase_auth']);
    unrelatedAdoption.resolve({
      ok: false,
      uid: null,
      firebaseTokenDigest: null,
      binding: {
        attemptId: '30000000-0000-4000-8000-000000000003',
        generation: '1700000000003',
      },
      error: new Error('unrelated adoption'),
    });
    await act(async () => { await staleRefresh; });

    expect(commands).toEqual(['clear_firebase_auth']);
    expect(useAuthStore.getState().user).toBeNull();
    expect(useAuthStore.getState().idToken).toBeNull();
    expect(useAuthStore.getState().loading).toBe(false);
    hook.unmount();
  });

  it('blocks replay from an unrecognized persisted fence after restart', async () => {
    localStorage.setItem(COMMITTED_CLEAR_FENCE_STORAGE_KEY, 'unexpected-version');
    mocks.firebaseSignOut.mockRejectedValue(new Error('firebase still unavailable'));
    const persistedUser = {
      uid: 'persisted-user',
      email: 'persisted@example.com',
      displayName: null,
      photoURL: null,
      getIdToken: vi.fn(async () => 'persisted-token'),
    };

    const hook = renderHook(() => useAuth());
    await waitFor(() => expect(mocks.onIdTokenChanged).toHaveBeenCalledOnce());
    await act(async () => { await listener(persistedUser); });

    expect(persistedUser.getIdToken).not.toHaveBeenCalled();
    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(mocks.firebaseSignOut).toHaveBeenCalledOnce();
    expect(useAuthStore.getState().user).toBeNull();
    expect(useAuthStore.getState().idToken).toBeNull();
    expect(useAuthStore.getState().loading).toBe(true);
    expect(useAuthStore.getState().error).toContain('firebase still unavailable');
    expect(hasCommittedAuthClearFence()).toBe(true);
    hook.unmount();
  });

  it('blocks without clearing frontend state when Rust sign-out cannot complete', async () => {
    useAuthStore.setState({
      user: {
        uid: 'previous-user',
        email: 'previous@example.com',
        displayName: null,
        photoURL: null,
      },
      idToken: 'previous-token',
      loading: false,
    });
    mocks.invoke.mockRejectedValue(new Error('host shutdown unavailable'));

    const hook = renderHook(() => useAuth());
    await waitFor(() => expect(mocks.onIdTokenChanged).toHaveBeenCalledOnce());
    await act(async () => { await listener(null); });

    expect(useAuthStore.getState().user?.uid).toBe('previous-user');
    expect(useAuthStore.getState().idToken).toBe('previous-token');
    expect(useAuthStore.getState().loading).toBe(true);
    expect(useAuthStore.getState().error).toBe('host shutdown unavailable');
    hook.unmount();
  });

  it('serializes a sign-out behind an in-flight refresh and never publishes stale auth', async () => {
    const setBarrier = deferred<unknown>();
    const commands: string[] = [];
    mocks.invoke.mockImplementation((command: string, args: Record<string, unknown>) => {
      commands.push(command);
      if (command === 'set_firebase_auth') return setBarrier.promise;
      if (command === 'clear_firebase_auth') return Promise.resolve(readyReceipt(args));
      throw new Error(`unexpected command: ${command}`);
    });
    const user = {
      uid: 'user-1',
      email: null,
      displayName: null,
      photoURL: null,
      getIdToken: vi.fn(async () => 'firebase-token'),
    };

    const hook = renderHook(() => useAuth());
    await waitFor(() => expect(mocks.onIdTokenChanged).toHaveBeenCalledOnce());
    let refresh!: Promise<void>;
    let signOut!: Promise<void>;
    act(() => { refresh = listener(user); });
    await waitFor(() => expect(commands).toEqual(['set_firebase_auth']));
    act(() => { signOut = listener(null); });
    expect(commands).toEqual(['set_firebase_auth']);
    const setArgs = mocks.invoke.mock.calls[0][1] as Record<string, unknown>;
    setBarrier.resolve(readyReceipt(setArgs));
    await act(async () => { await Promise.all([refresh, signOut]); });

    expect(commands).toEqual(['set_firebase_auth', 'clear_firebase_auth']);
    expect(useAuthStore.getState().user).toBeNull();
    expect(useAuthStore.getState().idToken).toBeNull();
    expect(useAuthStore.getState().loading).toBe(false);
    hook.unmount();
  });
});
