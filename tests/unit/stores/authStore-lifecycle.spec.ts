import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  firebaseSignOut: vi.fn(),
  clearActiveVault: vi.fn(),
  clearVaultRoot: vi.fn(),
  resetAllStores: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));
vi.mock('@/lib/firebase/auth', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/firebase/auth')>(),
  firebaseSignOut: mocks.firebaseSignOut,
}));
vi.mock('@/lib/ipc/vault', () => ({ clearActiveVault: mocks.clearActiveVault }));
vi.mock('@/lib/path-service', () => ({ clearVaultRoot: mocks.clearVaultRoot }));
vi.mock('@/lib/store-reset', () => ({ resetAllStores: mocks.resetAllStores }));

import {
  hasCommittedAuthClearFence,
  noteCommittedClearFirebaseObserved,
  noteCommittedClearRustReconciled,
  resetSignOutLifecycle,
  useAuthStore,
} from '@/stores/authStore';
import {
  recordAuthLifecycleRecoveryOutcome,
  trackAuthLifecycleRecoveryBinding,
} from '@/lib/ipc/credentials';

const COMMITTED_CLEAR_FENCE_STORAGE_KEY = 'orion.auth.committed-clear-fence.v1';

function readyReceipt(args: Record<string, unknown>) {
  return {
    attemptId: args.attemptId,
    requestedGeneration: args.generation,
    readyGeneration: 11,
    status: 'ready',
  };
}

function degradedReceipt(args: Record<string, unknown>) {
  return {
    attemptId: args.attemptId,
    requestedGeneration: args.generation,
    committedGeneration: 11,
    readyGeneration: null,
    status: 'committedDegraded',
    degradation: {
      failedPhase: 'forwardRecovery',
      code: 'FORWARD_RECOVERY_SCHEDULED',
      recoveryState: 'scheduled',
      retryable: true,
      message: 'Forward recovery is scheduled',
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

describe('authStore sign-out lifecycle gate', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetSignOutLifecycle();
    noteCommittedClearFirebaseObserved();
    noteCommittedClearRustReconciled();
    useAuthStore.setState({
      user: {
        uid: 'user-1',
        email: 'user@example.com',
        displayName: 'User',
        photoURL: null,
      },
      idToken: 'firebase-token',
      loading: false,
      error: null,
      deviceLinked: true,
      deviceLinkFailed: false,
    });
  });

  it('retains account state until Rust clears every credential host', async () => {
    const barrier = deferred<unknown>();
    mocks.invoke.mockImplementation((command: string) => {
      if (command === 'clear_firebase_auth') return barrier.promise;
      throw new Error(`unexpected command: ${command}`);
    });
    mocks.firebaseSignOut.mockResolvedValue(undefined);

    const signOut = useAuthStore.getState().signOut();
    await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith(
      'clear_firebase_auth',
      expect.objectContaining({
        attemptId: expect.stringMatching(/^[0-9a-f-]{36}$/i),
        generation: expect.stringMatching(/^[1-9]\d*$/),
      }),
    ));

    expect(mocks.firebaseSignOut).not.toHaveBeenCalled();
    expect(useAuthStore.getState().user?.uid).toBe('user-1');
    expect(useAuthStore.getState().loading).toBe(true);

    const args = mocks.invoke.mock.calls[0][1] as Record<string, unknown>;
    barrier.resolve(readyReceipt(args));
    await signOut;

    expect(mocks.firebaseSignOut).toHaveBeenCalledOnce();
    expect(useAuthStore.getState().user).toBeNull();
    expect(useAuthStore.getState().idToken).toBeNull();
    expect(useAuthStore.getState().loading).toBe(false);
  });

  it('tracks a clear binding before IPC and releases it after the receipt', async () => {
    let binding!: { attemptId: string; generation: string };
    mocks.invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
      if (command !== 'clear_firebase_auth') throw new Error(`unexpected command: ${command}`);
      binding = {
        attemptId: String(args.attemptId),
        generation: String(args.generation),
      };
      expect(recordAuthLifecycleRecoveryOutcome({
        status: 'exhausted',
        payload: {
          attemptId: binding.attemptId,
          requestedGeneration: binding.generation,
          committedGeneration: 11,
          degradation: {
            failedPhase: 'forwardRecovery',
            code: 'AUTH_LIFECYCLE_FORWARD_RECOVERY_EXHAUSTED',
            recoveryState: 'exhausted',
            retryable: false,
            message: 'Clear recovery is exhausted',
          },
        },
      })).toBe(true);
      return degradedReceipt(args);
    });
    mocks.firebaseSignOut.mockResolvedValue(undefined);

    await useAuthStore.getState().signOut();

    const retrackedRelease = trackAuthLifecycleRecoveryBinding(binding);
    retrackedRelease();
  });

  it('refuses to clear Rust when the replay fence cannot be persisted', async () => {
    const setItem = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('storage unavailable', 'SecurityError');
    });
    mocks.invoke.mockImplementation(async (_command: string, args: Record<string, unknown>) => (
      readyReceipt(args)
    ));

    try {
      await expect(useAuthStore.getState().signOut())
        .rejects.toThrow('durable authentication cleanup storage is unavailable');
    } finally {
      setItem.mockRestore();
    }

    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(mocks.firebaseSignOut).not.toHaveBeenCalled();
    expect(useAuthStore.getState().user?.uid).toBe('user-1');
    expect(useAuthStore.getState().idToken).toBe('firebase-token');
    expect(useAuthStore.getState().loading).toBe(true);
  });

  it('refuses to clear Rust when the replay fence write cannot be read back', async () => {
    const getItem = vi.spyOn(window.localStorage, 'getItem').mockReturnValue(null);
    mocks.invoke.mockImplementation(async (_command: string, args: Record<string, unknown>) => (
      readyReceipt(args)
    ));

    try {
      await expect(useAuthStore.getState().signOut())
        .rejects.toThrow('durable authentication cleanup storage is unavailable');
    } finally {
      getItem.mockRestore();
    }

    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(mocks.firebaseSignOut).not.toHaveBeenCalled();
    expect(useAuthStore.getState().user?.uid).toBe('user-1');
    expect(useAuthStore.getState().idToken).toBe('firebase-token');
    expect(useAuthStore.getState().loading).toBe(true);
  });

  it('treats an unrecognized persisted replay marker as an active fence', () => {
    localStorage.setItem(COMMITTED_CLEAR_FENCE_STORAGE_KEY, 'unexpected-version');

    expect(hasCommittedAuthClearFence()).toBe(true);
  });

  it('treats unreadable durable cleanup storage as fenced', () => {
    const getItem = vi.spyOn(window.localStorage, 'getItem').mockImplementation(() => {
      throw new DOMException('storage unavailable', 'SecurityError');
    });

    try {
      expect(hasCommittedAuthClearFence()).toBe(true);
    } finally {
      getItem.mockRestore();
    }
  });

  it('fails closed on a mismatched clear receipt without signing Firebase out', async () => {
    mocks.invoke.mockImplementation(async (_command: string, args: Record<string, unknown>) => ({
      ...readyReceipt(args),
      requestedGeneration: '999',
    }));

    await expect(useAuthStore.getState().signOut())
      .rejects.toThrow('mismatched lifecycle receipt');

    expect(mocks.firebaseSignOut).not.toHaveBeenCalled();
    expect(useAuthStore.getState().user?.uid).toBe('user-1');
    expect(useAuthStore.getState().idToken).toBe('firebase-token');
    expect(useAuthStore.getState().loading).toBe(true);
    expect(useAuthStore.getState().error).toContain('mismatched lifecycle receipt');
    expect(hasCommittedAuthClearFence()).toBe(true);
  });

  it('keeps the clear fence when the clear response is lost', async () => {
    mocks.invoke.mockRejectedValue(new Error('clear response lost'));

    await expect(useAuthStore.getState().signOut()).rejects.toThrow('clear response lost');

    expect(mocks.invoke.mock.calls.map(([command]) => command)).toEqual([
      'clear_firebase_auth',
    ]);
    expect(mocks.firebaseSignOut).not.toHaveBeenCalled();
    expect(hasCommittedAuthClearFence()).toBe(true);
    expect(useAuthStore.getState().loading).toBe(true);
  });

  it('keeps the clear fence when transport throws before returning a response', async () => {
    mocks.invoke.mockImplementation(() => { throw new Error('clear transport unavailable'); });

    await expect(useAuthStore.getState().signOut())
      .rejects.toThrow('clear transport unavailable');

    expect(mocks.invoke.mock.calls.map(([command]) => command)).toEqual([
      'clear_firebase_auth',
    ]);
    expect(mocks.firebaseSignOut).not.toHaveBeenCalled();
    expect(hasCommittedAuthClearFence()).toBe(true);
    expect(useAuthStore.getState().loading).toBe(true);
  });

  it('restores the prior Rust credential if Firebase sign-out fails after clear', async () => {
    mocks.invoke.mockImplementation(async (_command: string, args: Record<string, unknown>) => (
      readyReceipt(args)
    ));
    mocks.firebaseSignOut.mockRejectedValue(new Error('firebase unavailable'));

    await expect(useAuthStore.getState().signOut()).rejects.toThrow('firebase unavailable');

    expect(mocks.invoke.mock.calls.map(([command]) => command)).toEqual([
      'clear_firebase_auth',
      'set_firebase_auth',
    ]);
    expect(mocks.invoke).toHaveBeenLastCalledWith('set_firebase_auth', expect.objectContaining({
      token: 'firebase-token',
      uid: 'user-1',
      email: 'user@example.com',
      attemptId: expect.any(String),
      generation: expect.any(String),
    }));
    expect(useAuthStore.getState().user?.uid).toBe('user-1');
    expect(useAuthStore.getState().error).toBe('firebase unavailable');
    expect(useAuthStore.getState().loading).toBe(true);
    expect(hasCommittedAuthClearFence()).toBe(true);
  });

  it('does not restore Rust when the fence downgrade cannot be persisted', async () => {
    mocks.invoke.mockImplementation(async (_command: string, args: Record<string, unknown>) => (
      readyReceipt(args)
    ));
    mocks.firebaseSignOut.mockRejectedValue(new Error('firebase unavailable'));
    const originalSetItem = window.localStorage.setItem.bind(window.localStorage);
    let pendingWrites = 0;
    const setItem = vi.spyOn(window.localStorage, 'setItem').mockImplementation((key, value) => {
      if (key === COMMITTED_CLEAR_FENCE_STORAGE_KEY && value === 'pending') {
        pendingWrites += 1;
        if (pendingWrites === 2) {
          throw new DOMException('storage unavailable', 'SecurityError');
        }
      }
      originalSetItem(key, value);
    });

    try {
      await expect(useAuthStore.getState().signOut())
        .rejects.toThrow('durable authentication cleanup storage is unavailable');
    } finally {
      setItem.mockRestore();
    }

    expect(mocks.invoke.mock.calls.map(([command]) => command)).toEqual([
      'clear_firebase_auth',
    ]);
    expect(useAuthStore.getState().loading).toBe(true);
    expect(hasCommittedAuthClearFence()).toBe(true);
  });

  it('does not restore Rust after a concurrent Firebase-null observation releases the fence', async () => {
    const firebaseSignOut = deferred<void>();
    mocks.invoke.mockImplementation(async (_command: string, args: Record<string, unknown>) => (
      readyReceipt(args)
    ));
    mocks.firebaseSignOut.mockReturnValue(firebaseSignOut.promise);

    const signOut = useAuthStore.getState().signOut();
    await vi.waitFor(() => {
      expect(localStorage.getItem(COMMITTED_CLEAR_FENCE_STORAGE_KEY)).toBe('rustReconciled');
    });
    noteCommittedClearFirebaseObserved();
    expect(hasCommittedAuthClearFence()).toBe(false);
    firebaseSignOut.reject(new Error('firebase sign-out reported a late failure'));

    await expect(signOut)
      .rejects.toThrow('durable authentication cleanup fence is unavailable');
    expect(mocks.invoke.mock.calls.map(([command]) => command)).toEqual([
      'clear_firebase_auth',
    ]);
    expect(useAuthStore.getState().loading).toBe(true);
  });

  it('does not restore Rust auth when Firebase sign-out fails after a degraded committed clear', async () => {
    mocks.invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
      if (command === 'clear_firebase_auth') return degradedReceipt(args);
      throw new Error(`unexpected command: ${command}`);
    });
    mocks.firebaseSignOut.mockRejectedValue(new Error('firebase unavailable'));

    await expect(useAuthStore.getState().signOut()).rejects.toThrow('firebase unavailable');

    expect(mocks.invoke.mock.calls.map(([command]) => command)).toEqual([
      'clear_firebase_auth',
    ]);
    expect(mocks.clearActiveVault).toHaveBeenCalledOnce();
    expect(mocks.clearVaultRoot).toHaveBeenCalledOnce();
    expect(mocks.resetAllStores).toHaveBeenCalledOnce();
    expect(useAuthStore.getState().user).toBeNull();
    expect(useAuthStore.getState().idToken).toBeNull();
    expect(useAuthStore.getState().loading).toBe(false);
    expect(useAuthStore.getState().error).toBe('firebase unavailable');
    expect(hasCommittedAuthClearFence()).toBe(true);
    expect(localStorage.getItem(COMMITTED_CLEAR_FENCE_STORAGE_KEY)).toBe('rustReconciled');
  });

  it('completes Firebase sign-out and clears UI after a degraded committed clear', async () => {
    mocks.invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
      if (command === 'clear_firebase_auth') return degradedReceipt(args);
      throw new Error(`unexpected command: ${command}`);
    });
    mocks.firebaseSignOut.mockResolvedValue(undefined);

    await useAuthStore.getState().signOut();

    expect(mocks.invoke.mock.calls.map(([command]) => command)).toEqual([
      'clear_firebase_auth',
    ]);
    expect(mocks.firebaseSignOut).toHaveBeenCalledOnce();
    expect(useAuthStore.getState().user).toBeNull();
    expect(useAuthStore.getState().idToken).toBeNull();
    expect(useAuthStore.getState().loading).toBe(false);
    expect(useAuthStore.getState().error).toBeNull();
    expect(hasCommittedAuthClearFence()).toBe(true);
  });

  it('blocks authenticated UI if Firebase failure compensation cannot restore Rust', async () => {
    mocks.invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
      if (command === 'clear_firebase_auth') return readyReceipt(args);
      if (command === 'set_firebase_auth') throw new Error('restore unavailable');
      throw new Error(`unexpected command: ${command}`);
    });
    mocks.firebaseSignOut.mockRejectedValue(new Error('firebase unavailable'));

    await expect(useAuthStore.getState().signOut()).rejects.toThrow('restore unavailable');

    expect(useAuthStore.getState().user?.uid).toBe('user-1');
    expect(useAuthStore.getState().idToken).toBe('firebase-token');
    expect(useAuthStore.getState().loading).toBe(true);
    expect(useAuthStore.getState().error).toBe('restore unavailable');
  });
});
