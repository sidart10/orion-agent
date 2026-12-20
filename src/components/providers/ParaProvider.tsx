'use client';

/**
 * PARA Provider Component
 * Initializes PARA filesystem directories before rendering children.
 *
 * This provider ensures:
 * 1. All PARA directories exist (Projects, Areas, Resources, Archive, Inbox)
 * 2. Config files are created if missing
 * 3. Index files are initialized
 *
 * Architecture:
 * - Shows loading screen during initialization
 * - Shows error screen on failure with retry option
 * - Skips initialization outside Tauri environment (SSR, web dev)
 * - Skips initialization when NEXT_PUBLIC_PARA_INIT=false
 * - Blocks children until PARA is ready
 * - Always provides context (useParaStatus works in all states)
 */

import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  type ReactNode,
} from 'react';
import { useParaSync } from '@/hooks/useParaSync';
import {
  initializeParaFilesystem,
  type ParaOrchestrationResult,
  type ParaOrchestrationError,
} from '@/lib/para';
import { initPathService } from '@/lib/path-service';
import { logger } from '@/lib/logger';

// =============================================================================
// Types
// =============================================================================

interface ParaState {
  status: 'initializing' | 'ready' | 'error';
  error?: ParaOrchestrationError;
  result?: ParaOrchestrationResult;
}

interface ParaContextValue {
  state: ParaState;
  retry: () => Promise<void>;
}

// =============================================================================
// Context
// =============================================================================

const ParaContext = createContext<ParaContextValue | null>(null);

// =============================================================================
// Provider Component
// =============================================================================

export function ParaProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<ParaState>({ status: 'initializing' });

  const initPara = useCallback(async () => {
    // Escape hatch: skip init when NEXT_PUBLIC_PARA_INIT=false
    if (process.env.NEXT_PUBLIC_PARA_INIT === 'false') {
      logger.debug('[ParaProvider] NEXT_PUBLIC_PARA_INIT=false, skipping init');
      setState({ status: 'ready' });
      return;
    }

    // Skip in non-Tauri environment (SSR, web dev)
    if (typeof window === 'undefined' || !('__TAURI__' in window)) {
      logger.debug('[ParaProvider] Not in Tauri environment, skipping init');
      setState({ status: 'ready' });
      return;
    }

    try {
      setState({ status: 'initializing' });

      // Initialize path service first — all PARA operations depend on it
      await initPathService();
      logger.debug('[ParaProvider] Path service ready');

      logger.debug('[ParaProvider] Initializing PARA filesystem...');

      const result = await initializeParaFilesystem();

      if (result.isOk()) {
        logger.info('[ParaProvider] PARA filesystem ready');
        setState({ status: 'ready', result: result.value });
      } else {
        logger.error('[ParaProvider] PARA initialization failed:', result.error);
        setState({ status: 'error', error: result.error });
      }
    } catch (error) {
      logger.error('[ParaProvider] Unexpected error:', error);
      setState({
        status: 'error',
        error: {
          phase: 'unknown',
          code: 'UNEXPECTED_ERROR',
          message: error instanceof Error ? error.message : String(error),
          cause: error,
        },
      });
    }
  }, []);

  useEffect(() => {
    initPara();
  }, [initPara]);

  // Mount PARA sync listener when ready
  // This enables file→SQLite sync for all PARA writes via useParaSync hook
  // Phase 0.6 fix: Hook was defined but never mounted (pre-mortem 2026-02-03)
  useParaSync(state.status === 'ready');

  // Non-blocking on init: render children immediately while PARA init runs in background.
  // Components that need PARA readiness use isPathServiceReady() guards (FileTree, useFileTree, daily-log).
  // Block on error: PARA failure means vault is misconfigured — show retry UI.
  if (state.status === 'error') {
    return (
      <ParaContext.Provider value={{ state, retry: initPara }}>
        <ParaErrorScreen error={state.error} onRetry={initPara} />
      </ParaContext.Provider>
    );
  }

  return (
    <ParaContext.Provider value={{ state, retry: initPara }}>
      {children}
    </ParaContext.Provider>
  );
}

// =============================================================================
// Hook
// =============================================================================

export function useParaStatus() {
  const ctx = useContext(ParaContext);
  if (!ctx) {
    throw new Error('useParaStatus must be used within ParaProvider');
  }
  return ctx;
}

// =============================================================================
// Error Screen Component
// =============================================================================

function ParaErrorScreen({
  error,
  onRetry,
}: {
  error?: ParaOrchestrationError;
  onRetry: () => void;
}) {
  return (
    <div
      className="flex h-screen items-center justify-center bg-orion-bg"
      data-testid="para-error-screen"
    >
      <div className="max-w-md text-center p-6">
        <div className="mb-4 text-red-500">
          <svg
            className="h-12 w-12 mx-auto"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            aria-hidden="true"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
            />
          </svg>
        </div>
        <h2 className="text-xl font-semibold text-orion-fg mb-2">
          Workspace Setup Failed
        </h2>
        <p className="text-orion-fg-muted mb-2">
          {error?.message || 'Failed to initialize PARA directories'}
        </p>
        {error?.phase && (
          <p className="text-xs text-orion-fg-muted mb-4">
            Failed during: {error.phase}
          </p>
        )}
        <button
          onClick={onRetry}
          className="px-4 py-2 bg-orion-gold text-[#1A1A1A] hover:opacity-90 transition-opacity"
          data-testid="para-retry-button"
        >
          Retry
        </button>
      </div>
    </div>
  );
}
