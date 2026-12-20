'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { DownloadEvent, Update } from '@tauri-apps/plugin-updater';
import { logger } from '@/lib/logger';

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'upToDate'
  | 'available'
  | 'downloading'
  | 'installing'
  | 'restarting'
  | 'error';

export type UpdateCheckSource = 'auto' | 'manual' | 'forced';
export type UpdateErrorKind = 'check' | 'download' | 'install' | 'relaunch' | null;
export type UpdateErrorSource = UpdateCheckSource | 'install' | null;

export interface UpdateState {
  status: UpdateStatus;
  currentVersion: string | null;
  updateVersion: string | null;
  releaseNotes: string | null;
  publishedAt: string | null;
  progress: number | null;
  bytesDownloaded: number | null;
  bytesTotal: number | null;
  lastCheckedAt: string | null;
  lastCheckSource: UpdateCheckSource | null;
  hasKnownUpdate: boolean;
  manualCheckCompleted: boolean;
  errorKind: UpdateErrorKind;
  errorSource: UpdateErrorSource;
  error: string | null;
}

export interface UpdateController {
  state: UpdateState;
  check: (options?: { source?: UpdateCheckSource }) => Promise<void>;
  install: () => Promise<void>;
  retry: () => Promise<void>;
  clearError: () => void;

  // Backward-compatible fields for existing consumers/tests.
  checking: boolean;
  available: boolean;
  version: string | null;
  releaseNotes: string | null;
  downloading: boolean;
  progress: number;
  downloaded: boolean;
  error: string | null;
  checkForUpdate: () => Promise<void>;
  installUpdate: () => Promise<void>;
}

interface UpdateProviderProps {
  children: React.ReactNode;
  autoCheckDelayMs?: number;
}

export const UPDATE_PREVIEW_STORAGE_KEY = 'orion:update-preview';

export const INITIAL_UPDATE_STATE: UpdateState = {
  status: 'idle',
  currentVersion: null,
  updateVersion: null,
  releaseNotes: null,
  publishedAt: null,
  progress: null,
  bytesDownloaded: null,
  bytesTotal: null,
  lastCheckedAt: null,
  lastCheckSource: null,
  hasKnownUpdate: false,
  manualCheckCompleted: false,
  errorKind: null,
  errorSource: null,
  error: null,
};

const UpdateContext = createContext<UpdateController | null>(null);

const NOOP_CONTROLLER: UpdateController = {
  state: INITIAL_UPDATE_STATE,
  check: async () => {},
  install: async () => {},
  retry: async () => {},
  clearError: () => {},
  checking: false,
  available: false,
  version: null,
  releaseNotes: null,
  downloading: false,
  progress: 0,
  downloaded: false,
  error: null,
  checkForUpdate: async () => {},
  installUpdate: async () => {},
};

function isTauriEnv(): boolean {
  return typeof window !== 'undefined' && '__TAURI__' in window;
}

function readUpdatePreviewState(): UpdateState | null {
  if (process.env.NODE_ENV === 'production' || typeof window === 'undefined') return null;

  let previewStatus: string | null = null;
  try {
    previewStatus = window.localStorage.getItem(UPDATE_PREVIEW_STORAGE_KEY);
  } catch {
    return null;
  }

  // Preview states are strictly opt-in via the localStorage key above —
  // never injected by default, or every `tauri:dev` session shows a fake
  // gold "Update" button for a release that doesn't exist.
  if (!previewStatus) return null;
  const normalized = previewStatus.trim().toLowerCase();
  if (normalized === 'off' || normalized === 'disabled' || normalized === 'none') return null;

  const checkedAt = new Date().toISOString();
  const baseState: UpdateState = {
    ...INITIAL_UPDATE_STATE,
    currentVersion: '0.1.28',
    updateVersion: '0.1.29',
    releaseNotes: 'Preview release notes for Orion update UI.',
    publishedAt: '2026-07-08T21:20:14Z',
    lastCheckedAt: checkedAt,
    lastCheckSource: 'manual',
    hasKnownUpdate: true,
    manualCheckCompleted: true,
  };

  switch (normalized) {
    case 'available':
      return { ...baseState, status: 'available' };
    case 'downloading':
      return {
        ...baseState,
        status: 'downloading',
        progress: 64,
        bytesDownloaded: 64,
        bytesTotal: 100,
      };
    case 'installing':
      return {
        ...baseState,
        status: 'installing',
        progress: 100,
        bytesDownloaded: 100,
        bytesTotal: 100,
      };
    case 'restarting':
      return {
        ...baseState,
        status: 'restarting',
        progress: 100,
        bytesDownloaded: 100,
        bytesTotal: 100,
      };
    case 'error':
    case 'failed':
      return {
        ...baseState,
        status: 'error',
        errorKind: 'install',
        errorSource: 'install',
        error: 'Preview update failed.',
      };
    default:
      return null;
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function decodePublishedAt(rawJson: Record<string, unknown> | undefined): string | null {
  const pubDate = rawJson?.pub_date;
  return typeof pubDate === 'string' ? pubDate : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasValidTauriSignature(signature: unknown): boolean {
  if (typeof signature !== 'string' || signature.trim().length === 0) return false;
  try {
    return globalThis.atob(signature).startsWith('untrusted comment:');
  } catch {
    return false;
  }
}

function validatePlatformEntry(entry: unknown): string | null {
  if (!isRecord(entry)) return 'platform entry is malformed';
  const url = entry.url;
  const signature = entry.signature;
  if (typeof url !== 'string') return 'platform update URL is missing';
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return 'platform update URL is not HTTPS';
  } catch {
    return 'platform update URL is invalid';
  }
  if (!hasValidTauriSignature(signature)) return 'platform update signature is invalid';
  return null;
}

async function getCurrentPlatformKeys(): Promise<string[]> {
  const { platform, arch } = await import('@tauri-apps/plugin-os');
  const os = platform();
  const cpu = arch();

  if (os === 'macos' && cpu === 'aarch64') return ['darwin-aarch64', 'darwin-aarch64-app'];
  if (os === 'macos' && cpu === 'x86_64') return ['darwin-x86_64', 'darwin-x86_64-app'];
  if (os === 'windows' && cpu === 'x86_64') return ['windows-x86_64', 'windows-x86_64-nsis'];
  if (os === 'linux' && cpu === 'x86_64') return ['linux-x86_64'];
  return [];
}

async function validateUpdateForCurrentPlatform(update: Update): Promise<void> {
  const platforms = update.rawJson?.platforms;
  if (!isRecord(platforms)) {
    throw new Error('Update manifest has no platform entries.');
  }

  const candidateKeys = await getCurrentPlatformKeys();
  const presentKeys = candidateKeys.filter((key) => key in platforms);
  if (presentKeys.length === 0) {
    throw new Error('No automatic update is available for this platform yet.');
  }

  for (const key of presentKeys) {
    const problem = validatePlatformEntry(platforms[key]);
    if (problem) {
      throw new Error(`Automatic update is not ready for ${key}: ${problem}.`);
    }
  }
}

export function UpdateProvider({ children, autoCheckDelayMs = 5000 }: UpdateProviderProps) {
  const previewStateRef = useRef<UpdateState | null | undefined>(undefined);
  if (previewStateRef.current === undefined) {
    previewStateRef.current = readUpdatePreviewState();
  }
  const previewMode = previewStateRef.current !== null;

  const [state, setState] = useState<UpdateState>(() => (
    previewStateRef.current ?? INITIAL_UPDATE_STATE
  ));
  const updateRef = useRef<Update | null>(null);
  const mountedRef = useRef(false);
  const checkPromiseRef = useRef<Promise<void> | null>(null);
  const installPromiseRef = useRef<Promise<void> | null>(null);
  const previewTimerIdsRef = useRef<number[]>([]);

  const clearPreviewTimers = useCallback(() => {
    if (typeof window === 'undefined') return;
    previewTimerIdsRef.current.forEach((timerId) => window.clearTimeout(timerId));
    previewTimerIdsRef.current = [];
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearPreviewTimers();
    };
  }, [clearPreviewTimers]);

  useEffect(() => {
    if (previewMode) return;
    if (!isTauriEnv()) return;

    let cancelled = false;
    async function loadVersion() {
      try {
        const { getVersion } = await import('@tauri-apps/api/app');
        const version = await getVersion();
        if (!cancelled && mountedRef.current) {
          setState((prev) => ({ ...prev, currentVersion: version }));
        }
      } catch (err) {
        logger.debug('[updater] Could not read current app version:', err);
      }
    }

    void loadVersion();
    return () => {
      cancelled = true;
    };
  }, [previewMode]);

  const check = useCallback(async (options: { source?: UpdateCheckSource } = {}) => {
    const source = options.source ?? 'manual';
    if (previewMode) return;
    if (!isTauriEnv()) return;
    if (checkPromiseRef.current) return checkPromiseRef.current;

    const promise = (async () => {
      const checkedAt = new Date().toISOString();
      setState((prev) => ({
        ...prev,
        status: 'checking',
        lastCheckSource: source,
        errorKind: null,
        errorSource: null,
        error: null,
        manualCheckCompleted: source === 'manual' ? false : prev.manualCheckCompleted,
        progress: null,
        bytesDownloaded: null,
        bytesTotal: null,
      }));

      try {
        const { check: tauriCheck } = await import('@tauri-apps/plugin-updater');
        const update = await tauriCheck();
        if (!mountedRef.current) return;

        if (update) {
          await validateUpdateForCurrentPlatform(update);
          if (!mountedRef.current) return;

          updateRef.current = update;
          setState((prev) => ({
            ...prev,
            status: 'available',
            currentVersion: update.currentVersion ?? prev.currentVersion,
            updateVersion: update.version,
            releaseNotes: update.body ?? null,
            publishedAt: update.date ?? decodePublishedAt(update.rawJson),
            lastCheckedAt: checkedAt,
            lastCheckSource: source,
            hasKnownUpdate: true,
            manualCheckCompleted: source === 'manual' ? true : prev.manualCheckCompleted,
            errorKind: null,
            errorSource: null,
            error: null,
          }));
          logger.info(`[updater] Update available: v${update.version}`);
          return;
        }

        updateRef.current = null;
        setState((prev) => ({
          ...prev,
          status: 'upToDate',
          updateVersion: null,
          releaseNotes: null,
          publishedAt: null,
          progress: null,
          bytesDownloaded: null,
          bytesTotal: null,
          lastCheckedAt: checkedAt,
          lastCheckSource: source,
          hasKnownUpdate: false,
          manualCheckCompleted: source === 'manual' ? true : prev.manualCheckCompleted,
          errorKind: null,
          errorSource: null,
          error: null,
        }));
        logger.debug('[updater] No update available');
      } catch (err) {
        if (!mountedRef.current) return;
        const message = errorMessage(err);
        logger.debug('[updater] Check failed:', message);
        setState((prev) => {
          const visibleError = source !== 'auto' || prev.hasKnownUpdate;
          return {
            ...prev,
            status: visibleError ? 'error' : 'idle',
            lastCheckedAt: checkedAt,
            lastCheckSource: source,
            manualCheckCompleted: source === 'manual' ? true : prev.manualCheckCompleted,
            errorKind: 'check',
            errorSource: source,
            error: message,
          };
        });
      }
    })();

    checkPromiseRef.current = promise;
    try {
      await promise;
    } finally {
      if (checkPromiseRef.current === promise) {
        checkPromiseRef.current = null;
      }
    }
  }, [previewMode]);

  const install = useCallback(async () => {
    if (previewMode) {
      if (installPromiseRef.current) return installPromiseRef.current;

      const promise = new Promise<void>((resolve) => {
        const applyPreviewStep = (delayMs: number, patch: Partial<UpdateState>, done = false) => {
          const timerId = window.setTimeout(() => {
            if (!mountedRef.current) return;
            setState((prev) => ({
              ...prev,
              ...patch,
              hasKnownUpdate: true,
              errorKind: null,
              errorSource: null,
              error: null,
            }));
            if (done) {
              previewTimerIdsRef.current = [];
              resolve();
            }
          }, delayMs);
          previewTimerIdsRef.current.push(timerId);
        };

        clearPreviewTimers();
        applyPreviewStep(420, { progress: 38, bytesDownloaded: 38, bytesTotal: 100 });
        applyPreviewStep(920, { progress: 76, bytesDownloaded: 76, bytesTotal: 100 });
        applyPreviewStep(1420, {
          status: 'installing',
          progress: 100,
          bytesDownloaded: 100,
          bytesTotal: 100,
        });
        applyPreviewStep(2020, { status: 'restarting', progress: 100 });
        applyPreviewStep(2820, {
          status: 'available',
          progress: null,
          bytesDownloaded: null,
          bytesTotal: null,
        }, true);
      });

      installPromiseRef.current = promise;
      setState((prev) => ({
        ...prev,
        status: 'downloading',
        progress: 8,
        bytesDownloaded: 8,
        bytesTotal: 100,
        hasKnownUpdate: true,
        errorKind: null,
        errorSource: null,
        error: null,
      }));
      try {
        await promise;
      } finally {
        if (installPromiseRef.current === promise) {
          installPromiseRef.current = null;
        }
      }
      return;
    }
    if (!isTauriEnv()) return;
    if (installPromiseRef.current) return installPromiseRef.current;

    const update = updateRef.current;
    if (!update) {
      setState((prev) => ({
        ...prev,
        status: 'error',
        errorKind: 'install',
        errorSource: 'install',
        error: 'No automatic update is available for this platform yet.',
      }));
      return;
    }

    const promise = (async () => {
      let contentLength: number | null = null;
      let downloadedBytes = 0;

      setState((prev) => ({
        ...prev,
        status: 'downloading',
        progress: 0,
        bytesDownloaded: 0,
        bytesTotal: null,
        errorKind: null,
        errorSource: null,
        error: null,
      }));

      try {
        await update.downloadAndInstall((event: DownloadEvent) => {
          if (!mountedRef.current) return;

          switch (event.event) {
            case 'Started':
              contentLength = event.data.contentLength ?? null;
              downloadedBytes = 0;
              setState((prev) => ({
                ...prev,
                status: 'downloading',
                bytesDownloaded: 0,
                bytesTotal: contentLength,
                progress: 0,
              }));
              logger.debug(
                `[updater] Download started, content length: ${contentLength ?? 'unknown'}`,
              );
              break;
            case 'Progress': {
              downloadedBytes += event.data.chunkLength;
              const progress = contentLength
                ? Math.min(Math.round((downloadedBytes / contentLength) * 100), 100)
                : null;
              setState((prev) => ({
                ...prev,
                bytesDownloaded: downloadedBytes,
                bytesTotal: contentLength,
                progress,
              }));
              break;
            }
            case 'Finished':
              setState((prev) => ({
                ...prev,
                status: 'installing',
                progress: 100,
                bytesDownloaded: contentLength ?? prev.bytesDownloaded,
                bytesTotal: contentLength ?? prev.bytesTotal,
              }));
              logger.info('[updater] Download complete');
              break;
          }
        });

        if (!mountedRef.current) return;
        setState((prev) => ({
          ...prev,
          status: 'restarting',
          progress: 100,
          errorKind: null,
          errorSource: null,
          error: null,
        }));

        const { relaunch } = await import('@tauri-apps/plugin-process');
        await relaunch();
      } catch (err) {
        if (!mountedRef.current) return;
        const message = errorMessage(err);
        logger.error('[updater] Install failed:', message);
        setState((prev) => ({
          ...prev,
          status: 'error',
          errorKind: prev.status === 'restarting' ? 'relaunch' : 'install',
          errorSource: 'install',
          error: message,
        }));
      }
    })();

    installPromiseRef.current = promise;
    try {
      await promise;
    } finally {
      if (installPromiseRef.current === promise) {
        installPromiseRef.current = null;
      }
    }
  }, [clearPreviewTimers, previewMode]);

  const clearError = useCallback(() => {
    setState((prev) => ({
      ...prev,
      status: prev.hasKnownUpdate ? 'available' : 'idle',
      errorKind: null,
      errorSource: null,
      error: null,
    }));
  }, []);

  const retry = useCallback(async () => {
    const snapshot = state;
    if (snapshot.errorKind === 'check' || !snapshot.hasKnownUpdate) {
      await check({ source: snapshot.errorSource === 'forced' ? 'forced' : 'manual' });
      return;
    }
    await install();
  }, [check, install, state]);

  const value = useMemo<UpdateController>(() => {
    const downloading = state.status === 'downloading';
    const installing = state.status === 'installing';
    const restarting = state.status === 'restarting';
    return {
      state,
      check,
      install,
      retry,
      clearError,

      checking: state.status === 'checking',
      available: state.status === 'available' || state.hasKnownUpdate,
      version: state.updateVersion,
      releaseNotes: state.releaseNotes,
      downloading: downloading || installing || restarting,
      progress: state.progress ?? 0,
      downloaded: installing || restarting,
      error: state.error,
      checkForUpdate: () => check({ source: 'manual' }),
      installUpdate: install,
    };
  }, [check, clearError, install, retry, state]);

  useEffect(() => {
    if (previewMode) return;
    if (!isTauriEnv()) return;
    const timer = window.setTimeout(() => {
      void check({ source: 'auto' });
    }, autoCheckDelayMs);
    return () => window.clearTimeout(timer);
  }, [autoCheckDelayMs, check, previewMode]);

  return <UpdateContext.Provider value={value}>{children}</UpdateContext.Provider>;
}

export function useUpdateController(): UpdateController {
  const context = useContext(UpdateContext);
  return context ?? NOOP_CONTROLLER;
}
