'use client';

/**
 * Database Provider Component
 * Initializes SQLite database before rendering children.
 *
 * This provider ensures:
 * 1. App data directory exists (via db_ensure_dir IPC)
 * 2. Database tables are created (via initializeDatabase)
 * 3. PRAGMAs are configured (WAL, foreign keys, etc.)
 *
 * Architecture:
 * - Shows loading screen during initialization
 * - Shows error screen on failure with retry option
 * - Skips initialization outside Tauri environment (SSR, web dev)
 * - Blocks children until database is ready
 */

import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useRef,
  type ReactNode,
} from 'react';
import { type DbConfigResult, db } from '@/db';
import { getRequestRegistry } from '@/lib/ipc/request-registry';
import { subscribeToCheckpointEvents } from '@/lib/ipc/checkpoint';
import { registerSkillCommands } from '@/lib/para/register-commands';
import { reconcileCatalogWithStatic } from '@/lib/ipc/catalog-reconciler';
import { subscribeToSkillChangedEvents } from '@/lib/ipc/skills';
import { useVaultStore } from '@/stores/vaultStore';
import { useOnboardingTourStore } from '@/stores/onboardingTourStore';
import { logger } from '@/lib/logger';

interface DatabaseState {
  status: 'initializing' | 'ready' | 'error';
  error?: Error;
  config?: DbConfigResult;
}

interface DatabaseContextValue {
  state: DatabaseState;
  retry: () => Promise<void>;
}

const DatabaseContext = createContext<DatabaseContextValue | null>(null);

export function DatabaseProvider({ children }: { children: ReactNode }) {
  // Vault System v1: Phase 4 — read vault DB path from store
  // VaultProvider sets this BEFORE DatabaseProvider renders (it wraps us)
  const vaultDbPath = useVaultStore((s) => s.paths?.dbPath ?? null);
  // PERF: if the singleton is already connected to this exact vault DB
  // (remount after a settings round-trip), start 'ready' synchronously so the
  // full-screen loading state never flashes. initDb's fast path below still
  // runs to re-register the request-registry shutdown hook.
  const [state, setState] = useState<DatabaseState>(() =>
    vaultDbPath && db.isReadyForVaultPath(vaultDbPath)
      ? { status: 'ready', config: db.getConfig() ?? undefined }
      : { status: 'initializing' },
  );
  const checkpointCleanupRef = useRef<(() => void) | null>(null);
  const skillChangedCleanupRef = useRef<(() => void) | null>(null);

  const initDb = useCallback(async () => {
    // Skip in non-Tauri environment (SSR, web dev)
    if (typeof window === 'undefined' || !('__TAURI__' in window)) {
      logger.debug('[DatabaseProvider] Not in Tauri environment, skipping init');
      setState({ status: 'ready' });
      return;
    }

    // Vault System v1: If vault was cleared (sign-out in progress), don't
    // re-init with the legacy path — the component will unmount shortly
    // when auth state changes and AppShell renders SignInScreen.
    if (!vaultDbPath) {
      logger.debug('[DatabaseProvider] No vault DB path, skipping init (sign-out in progress)');
      return;
    }

    try {
      // FAST PATH: singleton already connected to this exact vault DB —
      // skip the close()+reopen (migrations already ran during the first
      // successful init of this path). Still re-register the request
      // registry: its cleanup() runs on every unmount.
      if (db.isReadyForVaultPath(vaultDbPath)) {
        const registry = getRequestRegistry();
        await registry.init();
        await registry.setupShutdownHook();
        setState({ status: 'ready', config: db.getConfig() ?? undefined });
        return;
      }

      setState({ status: 'initializing' });
      logger.debug('[DatabaseProvider] Initializing database...');

      // UNIFIED INIT: Close any stale connection (from Strict Mode double-mount,
      // a previous vault, or a lazy init that opened the legacy DB), then open
      // the vault-scoped DB. close() awaits any in-flight init to prevent races.
      // The OrionDatabase singleton delegates to connection.ts so there is exactly
      // ONE underlying SQLite connection — no more dual-manager divergence.
      await db.close();
      await db.initWithVaultPath(vaultDbPath);
      const config = db.getConfig() ?? undefined;
      logger.info('[DatabaseProvider] Database ready (vault-scoped):', vaultDbPath);

      // CRITICAL: Shutdown hook must be registered before any user interaction
      const registry = getRequestRegistry();
      await registry.init();
      await registry.setupShutdownHook();

      // Render children NOW — non-critical work deferred to useEffect below
      setState({ status: 'ready', config });

      // Phase 5.3: Measure app launch time (SentryProvider marks start)
      try {
        performance.mark('app-launch-end');
        performance.measure('app-launch', 'app-launch-start', 'app-launch-end');
        const launchTime = performance.getEntriesByName('app-launch')[0]?.duration;
        if (launchTime != null) {
          logger.info(`[Perf] App launch: ${Math.round(launchTime)}ms`);
        }
        performance.clearMarks('app-launch-start');
        performance.clearMarks('app-launch-end');
        performance.clearMeasures('app-launch');
      } catch {
        /* ignore if marks missing */
      }
    } catch (error) {
      logger.error('[DatabaseProvider] Initialization failed:', error);
      setState({ status: 'error', error: error as Error });
    }
  }, [vaultDbPath]);

  useEffect(() => {
    initDb();

    // Cleanup on unmount (TIGER-A mitigation)
    return () => {
      const registry = getRequestRegistry();
      registry.cleanup();
    };
  }, [initDb]);

  // Deferred post-init: runs AFTER children render (first paint already happened).
  // Catalog reconciliation, event subscriptions, and slash commands are non-critical
  // and can load ~200-500ms after first paint without user-visible impact.
  useEffect(() => {
    if (state.status !== 'ready') return;
    let cancelled = false;

    const runDeferredInit = async () => {
      // Hydrate onboarding tour store FIRST — controls welcome overlay visibility.
      // Moving this before catalog/checkpoint/skills reduces exposed-app time from
      // 200-500ms to ~10ms (pre-mortem T1).
      await useOnboardingTourStore.getState().hydrate();

      // Service catalog reconciliation (non-fatal, has fallback to INTEGRATIONS)
      try {
        await reconcileCatalogWithStatic();
      } catch (catalogError) {
        logger.warn('[DatabaseProvider] Service catalog reconciliation failed:', catalogError);
      }

      // Subscribe to checkpoint events (file checkpointing feature)
      const checkpointCleanup = await subscribeToCheckpointEvents();
      if (cancelled) {
        checkpointCleanup();
        return;
      }
      checkpointCleanupRef.current = checkpointCleanup;

      // Register PARA slash commands (safe to call multiple times — upsert semantics)
      await registerSkillCommands();
      if (cancelled) return;

      // Subscribe to skill-changed events (refreshes autocomplete)
      const skillCleanup = await subscribeToSkillChangedEvents();
      if (cancelled) {
        skillCleanup();
        return;
      }
      skillChangedCleanupRef.current = skillCleanup;
    };

    runDeferredInit();

    return () => {
      cancelled = true;
      if (checkpointCleanupRef.current) {
        checkpointCleanupRef.current();
        checkpointCleanupRef.current = null;
      }
      if (skillChangedCleanupRef.current) {
        skillChangedCleanupRef.current();
        skillChangedCleanupRef.current = null;
      }
    };
  }, [state.status]);

  if (state.status === 'initializing') {
    return <DatabaseLoadingScreen />;
  }

  if (state.status === 'error') {
    return <DatabaseErrorScreen error={state.error} onRetry={initDb} />;
  }

  return (
    <DatabaseContext.Provider value={{ state, retry: initDb }}>{children}</DatabaseContext.Provider>
  );
}

export function useDatabaseStatus() {
  const ctx = useContext(DatabaseContext);
  if (!ctx) {
    throw new Error('useDatabaseStatus must be used within DatabaseProvider');
  }
  return ctx;
}

function DatabaseLoadingScreen() {
  return (
    <div className="flex h-screen items-center justify-center bg-orion-bg">
      <div className="text-center">
        <div className="mb-4 h-8 w-8 animate-spin rounded-full border-4 border-orion-border border-t-orion-accent mx-auto" />
        <p className="text-orion-fg-secondary">Initializing database...</p>
      </div>
    </div>
  );
}

function DatabaseErrorScreen({ error, onRetry }: { error?: Error; onRetry: () => void }) {
  return (
    <div className="flex h-screen items-center justify-center bg-orion-bg">
      <div className="max-w-md text-center p-6">
        <div className="mb-4 text-red-500">
          <svg className="h-12 w-12 mx-auto" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
            />
          </svg>
        </div>
        <h2 className="text-xl font-semibold text-orion-fg mb-2">Database Error</h2>
        <p className="text-orion-fg-secondary mb-4">
          {error?.message || 'Failed to initialize database'}
        </p>
        <button
          onClick={onRetry}
          className="px-4 py-2 bg-orion-gold text-[#1A1A1A] hover:opacity-90 transition-opacity"
        >
          Retry
        </button>
      </div>
    </div>
  );
}
