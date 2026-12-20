/**
 * Pi Live Session Cache Tests
 *
 * Tests the in-memory Map that holds live Pi AgentSession objects
 * for session reuse across turns.
 */

import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import {
  getSession,
  cacheSession,
  attachManager,
  disposeCachedSessionForArchive,
  removeSession,
  removeAll,
  cleanupIdle,
  updateLastUsed,
  getActiveCount,
  markSessionCreating,
  getOrWaitForSession,
  clearPendingCreation,
  _reset,
} from '../../../../src-tauri/sidecar/engine/pi-live-session-cache.mjs';

/** Create a fake Pi AgentSession object. */
function fakeSession(overrides: Record<string, unknown> = {}) {
  return {
    dispose: vi.fn(),
    prompt: vi.fn(),
    ...overrides,
  };
}

/** Create metadata matching the SessionMetadata shape. */
function fakeMetadata(overrides: Record<string, unknown> = {}) {
  return {
    createdAt: Date.now(),
    lastUsedAt: Date.now(),
    provider: 'google',
    modelId: 'gemini-2.5-pro',
    conversationId: 'conv-test-1',
    ...overrides,
  };
}

describe('pi-live-session-cache', () => {
  beforeEach(() => {
    _reset();
  });

  afterEach(() => {
    _reset();
  });

  // --- Basic CRUD ---

  describe('getSession', () => {
    it('returns null for unknown conversationId', () => {
      expect(getSession('unknown')).toBeNull();
    });

    it('returns cached entry after cacheSession', () => {
      const session = fakeSession();
      const metadata = fakeMetadata();
      cacheSession('conv-1', session, metadata);

      const result = getSession('conv-1');
      expect(result).not.toBeNull();
      expect(result!.session).toBe(session);
      expect(result!.metadata).toBe(metadata);
    });
  });

  describe('cacheSession', () => {
    it('stores session and metadata', () => {
      const session = fakeSession();
      const metadata = fakeMetadata({ conversationId: 'conv-2' });
      cacheSession('conv-2', session, metadata);

      expect(getActiveCount()).toBe(1);
      expect(getSession('conv-2')!.metadata.provider).toBe('google');
    });

    it('overwrites existing entry for same conversationId', () => {
      const session1 = fakeSession();
      const session2 = fakeSession();
      const meta1 = fakeMetadata({ modelId: 'model-a' });
      const meta2 = fakeMetadata({ modelId: 'model-b' });

      cacheSession('conv-3', session1, meta1);
      cacheSession('conv-3', session2, meta2);

      expect(getActiveCount()).toBe(1);
      expect(getSession('conv-3')!.metadata.modelId).toBe('model-b');
    });
  });

  describe('removeSession', () => {
    it('disposes and removes the session', () => {
      const session = fakeSession();
      const metadata = fakeMetadata();
      cacheSession('conv-4', session, metadata);

      removeSession('conv-4', 'test removal');

      expect(getSession('conv-4')).toBeNull();
      expect(session.dispose).toHaveBeenCalledOnce();
      expect(getActiveCount()).toBe(0);
    });

    it('does nothing for unknown conversationId', () => {
      // Should not throw.
      removeSession('nonexistent', 'test');
      expect(getActiveCount()).toBe(0);
    });

    it('handles session.dispose() throwing', () => {
      const session = fakeSession({
        dispose: vi.fn(() => {
          throw new Error('already disposed');
        }),
      });
      cacheSession('conv-5', session, fakeMetadata());

      // Should not throw.
      removeSession('conv-5', 'error test');
      expect(getSession('conv-5')).toBeNull();
    });

    it('handles session without dispose method', () => {
      const session = { prompt: vi.fn() }; // No dispose.
      cacheSession('conv-6', session, fakeMetadata());

      removeSession('conv-6', 'no dispose');
      expect(getSession('conv-6')).toBeNull();
    });
  });

  describe('disposeCachedSessionForArchive', () => {
    it('serializes simultaneous archive disposal calls onto one in-flight attempt', async () => {
      let release!: () => void;
      const session = fakeSession({
        dispose: vi.fn(() => new Promise<void>((resolve) => { release = resolve; })),
      });
      const manager = fakeManager();
      cacheSession('archive-concurrent', session, fakeMetadata());
      attachManager('archive-concurrent', manager);

      const first = disposeCachedSessionForArchive('archive-concurrent');
      const second = disposeCachedSessionForArchive('archive-concurrent');
      await Promise.resolve();
      expect(session.dispose).toHaveBeenCalledOnce();
      expect(manager.closeAll).toHaveBeenCalledOnce();
      release();
      await expect(Promise.all([first, second])).resolves.toEqual([undefined, undefined]);
      expect(session.dispose).toHaveBeenCalledOnce();
      expect(manager.closeAll).toHaveBeenCalledOnce();
    });

    it('publishes the in-flight sentinel before a disposer can synchronously re-enter', async () => {
      let nested!: Promise<void>;
      const session = fakeSession({
        dispose: vi.fn(() => {
          nested = disposeCachedSessionForArchive('archive-reentrant');
        }),
      });
      cacheSession('archive-reentrant', session, fakeMetadata());

      const first = disposeCachedSessionForArchive('archive-reentrant');
      await first;
      await nested;
      expect(session.dispose).toHaveBeenCalledOnce();
    });

    it('poisons new cache and pending-creation generations until failed disposal retries finish', async () => {
      const session = fakeSession({
        dispose: vi.fn().mockRejectedValueOnce(new Error('not closed')).mockResolvedValueOnce(undefined),
      });
      cacheSession('archive-poison', session, fakeMetadata());
      await expect(disposeCachedSessionForArchive('archive-poison')).rejects.toThrow('not closed');

      expect(() => cacheSession('archive-poison', fakeSession(), fakeMetadata())).toThrow(
        'PI_ARCHIVE_DISPOSAL_PENDING',
      );
      expect(() => markSessionCreating('archive-poison')).toThrow(
        'PI_ARCHIVE_DISPOSAL_PENDING',
      );
      expect(getSession('archive-poison')).toBeNull();

      await expect(disposeCachedSessionForArchive('archive-poison')).resolves.toBeUndefined();
      expect(() => cacheSession('archive-poison', fakeSession(), fakeMetadata())).not.toThrow();
    });

    it('fails closed without deleting an existing pending creation', async () => {
      const pending = markSessionCreating('archive-pending');

      await expect(disposeCachedSessionForArchive('archive-pending')).rejects.toMatchObject({
        code: 'PI_ARCHIVE_PENDING_CREATION',
      });
      const waiter = getOrWaitForSession('archive-pending');
      const entry = { session: fakeSession(), metadata: fakeMetadata() };
      pending.resolve(entry);
      await expect(waiter).resolves.toBe(entry);
    });

    it('hides the entry immediately and awaits both owned components', async () => {
      let releaseSession!: () => void;
      let releaseManager!: () => void;
      const session = fakeSession({
        dispose: vi.fn(() => new Promise<void>((resolve) => { releaseSession = resolve; })),
      });
      const manager = fakeManager({
        closeAll: vi.fn(() => new Promise<void>((resolve) => { releaseManager = resolve; })),
      });
      cacheSession('archive-await', session, fakeMetadata());
      attachManager('archive-await', manager);

      const pending = disposeCachedSessionForArchive('archive-await');
      expect(getSession('archive-await')).toBeNull();
      await Promise.resolve();
      expect(session.dispose).toHaveBeenCalledOnce();
      expect(manager.closeAll).toHaveBeenCalledOnce();

      releaseSession();
      releaseManager();
      await expect(pending).resolves.toBeUndefined();
    });

    it('retains only failed components and retries them without re-running successes', async () => {
      const session = fakeSession({ dispose: vi.fn().mockResolvedValue(undefined) });
      const manager = fakeManager({
        closeAll: vi.fn()
          .mockRejectedValueOnce(new Error('transport close failed'))
          .mockResolvedValueOnce(undefined),
      });
      cacheSession('archive-retry', session, fakeMetadata());
      attachManager('archive-retry', manager);

      await expect(disposeCachedSessionForArchive('archive-retry')).rejects.toThrow(
        'transport close failed',
      );
      expect(getSession('archive-retry')).toBeNull();

      await expect(disposeCachedSessionForArchive('archive-retry')).resolves.toBeUndefined();
      expect(session.dispose).toHaveBeenCalledOnce();
      expect(manager.closeAll).toHaveBeenCalledTimes(2);
    });

    it('does not lose a failed session disposal when manager close succeeds', async () => {
      const session = fakeSession({
        dispose: vi.fn()
          .mockRejectedValueOnce(new Error('session dispose failed'))
          .mockResolvedValueOnce(undefined),
      });
      const manager = fakeManager();
      cacheSession('archive-session-retry', session, fakeMetadata());
      attachManager('archive-session-retry', manager);

      await expect(disposeCachedSessionForArchive('archive-session-retry')).rejects.toThrow(
        'session dispose failed',
      );
      await expect(
        disposeCachedSessionForArchive('archive-session-retry'),
      ).resolves.toBeUndefined();
      expect(session.dispose).toHaveBeenCalledTimes(2);
      expect(manager.closeAll).toHaveBeenCalledOnce();
    });
  });

  describe('removeAll', () => {
    it('tombstones unresolved creators so removeAll cannot forget and republish them', () => {
      markSessionCreating('remove-all-pending');

      removeAll();

      expect(() => cacheSession('remove-all-pending', fakeSession(), fakeMetadata())).toThrow(
        'PI_SESSION_CREATION_INVALIDATED',
      );
      expect(() => markSessionCreating('remove-all-pending')).toThrow(
        'PI_SESSION_CREATION_INVALIDATED',
      );

      clearPendingCreation('remove-all-pending');

      expect(() => cacheSession('remove-all-pending', fakeSession(), fakeMetadata())).not.toThrow();
    });

    it('disposes and removes all sessions', () => {
      const s1 = fakeSession();
      const s2 = fakeSession();
      const s3 = fakeSession();
      cacheSession('a', s1, fakeMetadata());
      cacheSession('b', s2, fakeMetadata());
      cacheSession('c', s3, fakeMetadata());

      expect(getActiveCount()).toBe(3);
      removeAll();

      expect(getActiveCount()).toBe(0);
      expect(s1.dispose).toHaveBeenCalledOnce();
      expect(s2.dispose).toHaveBeenCalledOnce();
      expect(s3.dispose).toHaveBeenCalledOnce();
    });

    it('handles mixed dispose errors gracefully', () => {
      const good = fakeSession();
      const bad = fakeSession({
        dispose: vi.fn(() => {
          throw new Error('boom');
        }),
      });
      cacheSession('good', good, fakeMetadata());
      cacheSession('bad', bad, fakeMetadata());

      // Should not throw.
      removeAll();
      expect(getActiveCount()).toBe(0);
      expect(good.dispose).toHaveBeenCalledOnce();
      expect(bad.dispose).toHaveBeenCalledOnce();
    });

    it('does nothing when cache is empty', () => {
      removeAll();
      expect(getActiveCount()).toBe(0);
    });
  });

  // --- Timestamp ---

  describe('updateLastUsed', () => {
    it('updates the lastUsedAt timestamp', () => {
      const metadata = fakeMetadata({ lastUsedAt: 1000 });
      cacheSession('conv-ts', fakeSession(), metadata);

      const before = Date.now();
      updateLastUsed('conv-ts');
      const after = Date.now();

      const updated = getSession('conv-ts')!.metadata.lastUsedAt;
      expect(updated).toBeGreaterThanOrEqual(before);
      expect(updated).toBeLessThanOrEqual(after);
    });

    it('does nothing for unknown conversationId', () => {
      // Should not throw.
      updateLastUsed('nonexistent');
    });
  });

  // --- Active count ---

  describe('getActiveCount', () => {
    it('returns 0 when empty', () => {
      expect(getActiveCount()).toBe(0);
    });

    it('returns correct count after additions and removals', () => {
      cacheSession('x', fakeSession(), fakeMetadata());
      cacheSession('y', fakeSession(), fakeMetadata());
      expect(getActiveCount()).toBe(2);

      removeSession('x', 'test');
      expect(getActiveCount()).toBe(1);
    });
  });

  // --- Idle cleanup ---

  describe('cleanupIdle', () => {
    it('disposes sessions idle longer than threshold', () => {
      const oldSession = fakeSession();
      const recentSession = fakeSession();

      // Old session: last used 40 minutes ago.
      cacheSession(
        'old',
        oldSession,
        fakeMetadata({ lastUsedAt: Date.now() - 40 * 60_000 }),
      );
      // Recent session: last used 5 minutes ago.
      cacheSession(
        'recent',
        recentSession,
        fakeMetadata({ lastUsedAt: Date.now() - 5 * 60_000 }),
      );

      expect(getActiveCount()).toBe(2);

      cleanupIdle(30 * 60_000); // 30 min threshold

      expect(getActiveCount()).toBe(1);
      expect(getSession('old')).toBeNull();
      expect(getSession('recent')).not.toBeNull();
      expect(oldSession.dispose).toHaveBeenCalledOnce();
      expect(recentSession.dispose).not.toHaveBeenCalled();
    });

    it('uses default 30 min threshold', () => {
      const session = fakeSession();
      cacheSession(
        'idle',
        session,
        fakeMetadata({ lastUsedAt: Date.now() - 31 * 60_000 }),
      );

      cleanupIdle(); // Uses default.
      expect(getSession('idle')).toBeNull();
    });

    it('does nothing when all sessions are recent', () => {
      cacheSession('a', fakeSession(), fakeMetadata({ lastUsedAt: Date.now() }));
      cacheSession('b', fakeSession(), fakeMetadata({ lastUsedAt: Date.now() }));

      cleanupIdle();
      expect(getActiveCount()).toBe(2);
    });

    it('handles dispose errors during cleanup', () => {
      const bad = fakeSession({
        dispose: vi.fn(() => {
          throw new Error('dispose failed');
        }),
      });
      cacheSession(
        'bad',
        bad,
        fakeMetadata({ lastUsedAt: Date.now() - 60 * 60_000 }),
      );

      // Should not throw.
      cleanupIdle();
      expect(getSession('bad')).toBeNull();
    });
  });

  // --- Concurrency: pending-promise pattern ---

  describe('markSessionCreating / getOrWaitForSession', () => {
    it('getOrWaitForSession returns null when nothing cached or pending', async () => {
      const result = await getOrWaitForSession('unknown');
      expect(result).toBeNull();
    });

    it('getOrWaitForSession returns cached session immediately', async () => {
      const session = fakeSession();
      const metadata = fakeMetadata();
      cacheSession('cached', session, metadata);

      const result = await getOrWaitForSession('cached');
      expect(result).not.toBeNull();
      expect(result!.session).toBe(session);
    });

    it('second caller waits for pending creation', async () => {
      const deferred = markSessionCreating('pending-1');

      // Start waiting (will block until resolved).
      const waitPromise = getOrWaitForSession('pending-1');

      // Simulate session creation completing.
      const session = fakeSession();
      const metadata = fakeMetadata({ conversationId: 'pending-1' });
      const entry = { session, metadata };
      deferred.resolve(entry);

      const result = await waitPromise;
      expect(result).not.toBeNull();
      expect(result!.session).toBe(session);
    });

    it('second caller gets rejection when creation fails', async () => {
      const deferred = markSessionCreating('pending-fail');

      const waitPromise = getOrWaitForSession('pending-fail');

      deferred.reject(new Error('creation failed'));

      await expect(waitPromise).rejects.toThrow('creation failed');
    });

    it('cached session takes priority over pending creation', async () => {
      // Mark as creating.
      markSessionCreating('priority');

      // But also cache a session (simulating race where creation completed
      // and was cached before the waiter checked).
      const session = fakeSession();
      cacheSession('priority', session, fakeMetadata());

      const result = await getOrWaitForSession('priority');
      expect(result).not.toBeNull();
      expect(result!.session).toBe(session);
    });

    it('multiple waiters all receive the result', async () => {
      const deferred = markSessionCreating('multi-wait');

      const p1 = getOrWaitForSession('multi-wait');
      const p2 = getOrWaitForSession('multi-wait');
      const p3 = getOrWaitForSession('multi-wait');

      const session = fakeSession();
      const entry = { session, metadata: fakeMetadata() };
      deferred.resolve(entry);

      const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
      expect(r1!.session).toBe(session);
      expect(r2!.session).toBe(session);
      expect(r3!.session).toBe(session);
    });
  });

  // --- _reset ---

  describe('_reset', () => {
    it('clears all sessions and pending creations', () => {
      cacheSession('a', fakeSession(), fakeMetadata());
      cacheSession('b', fakeSession(), fakeMetadata());
      markSessionCreating('c');

      _reset();

      expect(getActiveCount()).toBe(0);
      expect(getSession('a')).toBeNull();
      expect(getSession('b')).toBeNull();
    });

    it('disposes sessions during reset', () => {
      const session = fakeSession();
      cacheSession('disp', session, fakeMetadata());

      _reset();
      expect(session.dispose).toHaveBeenCalledOnce();
    });
  });

  // --- P2.2 (G5, PLAN-mcp-dual-engine-alignment-2026-06-12) ---
  // Session-scoped ExternalMcpManager: attachManager stores the manager (and
  // the creation-time hadExternalServers flag) on the cache entry; every
  // eviction path calls manager.closeAll() in addition to session.dispose().
  // HARD RULE 1: the cache must ONLY call closeAll (transport-only) — never
  // the OAuth singleton's reset()/shutdown().

  /** Fake ExternalMcpManager. reset/shutdown spies lock Hard Rule 1. */
  function fakeManager(overrides: Record<string, unknown> = {}) {
    return {
      closeAll: vi.fn().mockResolvedValue(undefined),
      reset: vi.fn(),
      shutdown: vi.fn(),
      ...overrides,
    };
  }

  describe('attachManager (P2.2 G5)', () => {
    it('stores the manager and hadExternalServers flag on an existing entry', () => {
      const manager = fakeManager();
      cacheSession('conv-am', fakeSession(), fakeMetadata());

      const ok = attachManager('conv-am', manager, { hadExternalServers: true });

      expect(ok).toBe(true);
      const entry = getSession('conv-am');
      expect(entry!.manager).toBe(manager);
      expect(entry!.metadata.hadExternalServers).toBe(true);
    });

    it('records a null manager with hadExternalServers: false (zero-server creation turn)', () => {
      cacheSession('conv-zero', fakeSession(), fakeMetadata());

      const ok = attachManager('conv-zero', null, { hadExternalServers: false });

      expect(ok).toBe(true);
      const entry = getSession('conv-zero');
      expect(entry!.manager).toBeNull();
      expect(entry!.metadata.hadExternalServers).toBe(false);
    });

    it('returns false (no-op) for an unknown conversationId', () => {
      expect(attachManager('missing', fakeManager(), { hadExternalServers: true })).toBe(false);
    });

    it('cacheSession initializes manager to null (no stale manager on overwrite)', () => {
      cacheSession('conv-ow', fakeSession(), fakeMetadata());
      attachManager('conv-ow', fakeManager(), { hadExternalServers: true });

      cacheSession('conv-ow', fakeSession(), fakeMetadata());
      expect(getSession('conv-ow')!.manager).toBeNull();
    });
  });

  describe('eviction closes the session-scoped manager (P2.2 G5)', () => {
    it('removeSession calls manager.closeAll() in addition to session.dispose()', () => {
      const session = fakeSession();
      const manager = fakeManager();
      cacheSession('conv-rm', session, fakeMetadata());
      attachManager('conv-rm', manager, { hadExternalServers: true });

      removeSession('conv-rm', 'test');

      expect(session.dispose).toHaveBeenCalledOnce();
      expect(manager.closeAll).toHaveBeenCalledOnce();
      // HARD RULE 1: transport-only — never the OAuth singleton lifecycle.
      expect(manager.reset).not.toHaveBeenCalled();
      expect(manager.shutdown).not.toHaveBeenCalled();
    });

    it('cleanupIdle calls manager.closeAll() for reaped idle sessions', () => {
      const session = fakeSession();
      const manager = fakeManager();
      const past = Date.now() - 60 * 60 * 1000; // 1h idle
      cacheSession('conv-idle', session, fakeMetadata({ lastUsedAt: past }));
      attachManager('conv-idle', manager, { hadExternalServers: true });

      cleanupIdle(30 * 60 * 1000);

      expect(getSession('conv-idle')).toBeNull();
      expect(session.dispose).toHaveBeenCalledOnce();
      expect(manager.closeAll).toHaveBeenCalledOnce();
      expect(manager.reset).not.toHaveBeenCalled();
      expect(manager.shutdown).not.toHaveBeenCalled();
    });

    it('removeAll calls manager.closeAll() for every annotated entry', () => {
      const m1 = fakeManager();
      const m2 = fakeManager();
      cacheSession('conv-a', fakeSession(), fakeMetadata());
      cacheSession('conv-b', fakeSession(), fakeMetadata());
      cacheSession('conv-c', fakeSession(), fakeMetadata()); // no manager
      attachManager('conv-a', m1, { hadExternalServers: true });
      attachManager('conv-b', m2, { hadExternalServers: true });

      removeAll();

      expect(getActiveCount()).toBe(0);
      expect(m1.closeAll).toHaveBeenCalledOnce();
      expect(m2.closeAll).toHaveBeenCalledOnce();
    });

    it('a rejected closeAll() is tolerated (eviction still completes)', () => {
      const manager = fakeManager({
        closeAll: vi.fn().mockRejectedValue(new Error('transport down')),
      });
      cacheSession('conv-rej', fakeSession(), fakeMetadata());
      attachManager('conv-rej', manager, { hadExternalServers: true });

      expect(() => removeSession('conv-rej', 'test')).not.toThrow();
      expect(getSession('conv-rej')).toBeNull();
    });

    it('a synchronously-throwing closeAll() is tolerated', () => {
      const manager = fakeManager({
        closeAll: vi.fn(() => {
          throw new Error('sync boom');
        }),
      });
      cacheSession('conv-sync', fakeSession(), fakeMetadata());
      attachManager('conv-sync', manager, { hadExternalServers: true });

      expect(() => removeSession('conv-sync', 'test')).not.toThrow();
      expect(getSession('conv-sync')).toBeNull();
    });

    it('entries without a manager evict exactly as before (back-compat)', () => {
      const session = fakeSession();
      cacheSession('conv-plain', session, fakeMetadata());

      expect(() => removeSession('conv-plain', 'test')).not.toThrow();
      expect(session.dispose).toHaveBeenCalledOnce();
    });

    it('_reset also closes attached managers', () => {
      const manager = fakeManager();
      cacheSession('conv-reset', fakeSession(), fakeMetadata());
      attachManager('conv-reset', manager, { hadExternalServers: true });

      _reset();
      expect(manager.closeAll).toHaveBeenCalledOnce();
    });
  });

  // F5 (SPEC5-BEH-3) — pending-creation hygiene.
  describe('pending-creation cleanup (F5)', () => {
    it('removeSession clears a pending creation even when NO session entry exists', async () => {
      // A failed/aborted construction leaves a pending entry with no
      // session row; the old early-return skipped pendingCreations.delete,
      // leaking the (possibly rejected) promise forever.
      const pendingPromise = getOrWaitForSession('conv-pending-clear');
      markSessionCreating('conv-pending-clear');
      const waiter = getOrWaitForSession('conv-pending-clear');
      // Adopt so a later reject can never surface as unhandled.
      (waiter as Promise<unknown>).catch(() => {});
      void pendingPromise;

      removeSession('conv-pending-clear', 'test');

      await expect(getOrWaitForSession('conv-pending-clear')).resolves.toBeNull();
    });

    it('clearPendingCreation drops the pending entry without touching a cached session', async () => {
      const session = fakeSession();
      cacheSession('conv-clear-keep', session, fakeMetadata());
      markSessionCreating('conv-clear-keep');

      clearPendingCreation('conv-clear-keep');

      // Session entry untouched; pending gone.
      const entry = await getOrWaitForSession('conv-clear-keep');
      expect((entry as { session: unknown }).session).toBe(session);
      expect(session.dispose).not.toHaveBeenCalled();
    });
  });
});
