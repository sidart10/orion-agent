import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import {
  UPDATE_PREVIEW_STORAGE_KEY,
  UpdateProvider,
  useUpdateController,
} from '@/components/providers/UpdateProvider';

const mocks = vi.hoisted(() => ({
  check: vi.fn(),
  relaunch: vi.fn(),
  openUrl: vi.fn(),
  getVersion: vi.fn(),
  platform: vi.fn(),
  arch: vi.fn(),
}));

vi.mock('@tauri-apps/plugin-updater', () => ({
  check: mocks.check,
}));

vi.mock('@tauri-apps/plugin-process', () => ({
  relaunch: mocks.relaunch,
}));

vi.mock('@tauri-apps/plugin-opener', () => ({
  openUrl: mocks.openUrl,
}));

vi.mock('@tauri-apps/api/app', () => ({
  getVersion: mocks.getVersion,
}));

vi.mock('@tauri-apps/plugin-os', () => ({
  platform: mocks.platform,
  arch: mocks.arch,
}));

vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

function wrapper({ children }: { children: ReactNode }) {
  return <UpdateProvider autoCheckDelayMs={60_000}>{children}</UpdateProvider>;
}

function setTauriEnv(enabled: boolean) {
  if (enabled) {
    Object.defineProperty(window, '__TAURI__', { value: {}, configurable: true });
  } else {
    Reflect.deleteProperty(window, '__TAURI__');
  }
}

function minisignSignature() {
  return Buffer.from(
    'untrusted comment: signature from minisign secret key\nRUTest\ntrusted comment: timestamp:1 file:test\nsig',
  ).toString('base64');
}

function rawManifest() {
  return {
    pub_date: '2026-07-08T21:20:14Z',
    platforms: {
      'darwin-aarch64': {
        signature: minisignSignature(),
        url: 'https://github.com/sidart10/orion-butler/releases/download/v0.1.35/Orion.app.tar.gz',
      },
    },
  };
}

describe('UpdateProvider', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setTauriEnv(true);
    mocks.getVersion.mockResolvedValue('0.1.28');
    mocks.platform.mockReturnValue('macos');
    mocks.arch.mockReturnValue('aarch64');
    mocks.relaunch.mockResolvedValue(undefined);
    mocks.openUrl.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    window.localStorage.clear();
    setTauriEnv(false);
  });

  it('no-ops safely outside Tauri without creating an error state', async () => {
    setTauriEnv(false);
    const { result } = renderHook(() => useUpdateController(), { wrapper });

    await act(async () => {
      await result.current.check({ source: 'manual' });
    });

    expect(result.current.state.status).toBe('idle');
    expect(result.current.state.error).toBeNull();
    expect(mocks.check).not.toHaveBeenCalled();
  });

  it('stores an available update version and release notes', async () => {
    mocks.check.mockResolvedValue({
      version: '0.1.29',
      body: 'Release notes',
      date: '2026-07-08T21:20:14Z',
      rawJson: rawManifest(),
      downloadAndInstall: vi.fn(),
    });
    const { result } = renderHook(() => useUpdateController(), { wrapper });

    await act(async () => {
      await result.current.check({ source: 'manual' });
    });

    expect(result.current.state.status).toBe('available');
    expect(result.current.state.updateVersion).toBe('0.1.29');
    expect(result.current.state.releaseNotes).toBe('Release notes');
    expect(result.current.state.hasKnownUpdate).toBe(true);
  });

  it('hydrates non-production preview state without calling the updater', async () => {
    setTauriEnv(false);
    window.localStorage.setItem(UPDATE_PREVIEW_STORAGE_KEY, 'available');
    const { result } = renderHook(() => useUpdateController(), { wrapper });

    expect(result.current.state.status).toBe('available');
    expect(result.current.state.updateVersion).toBe('0.1.29');
    expect(result.current.state.hasKnownUpdate).toBe(true);

    await act(async () => {
      await result.current.check({ source: 'manual' });
    });

    expect(mocks.check).not.toHaveBeenCalled();
    expect(result.current.state.status).toBe('available');
  });

  it('lets preview mode simulate a complete update flow from the update action', async () => {
    vi.useFakeTimers();
    window.localStorage.setItem(UPDATE_PREVIEW_STORAGE_KEY, 'available');
    const { result } = renderHook(() => useUpdateController(), { wrapper });

    let installPromise!: Promise<void>;
    act(() => {
      installPromise = result.current.install();
    });

    expect(mocks.check).not.toHaveBeenCalled();
    expect(result.current.state.status).toBe('downloading');
    expect(result.current.state.progress).toBe(8);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(920);
    });
    expect(result.current.state.status).toBe('downloading');
    expect(result.current.state.progress).toBe(76);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(result.current.state.status).toBe('installing');
    expect(result.current.state.progress).toBe(100);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1400);
      await installPromise;
    });
    expect(result.current.state.status).toBe('available');
    expect(result.current.state.progress).toBeNull();
  });

  it('marks a completed manual no-update check as up to date', async () => {
    mocks.check.mockResolvedValue(null);
    const { result } = renderHook(() => useUpdateController(), { wrapper });

    await act(async () => {
      await result.current.check({ source: 'manual' });
    });

    expect(result.current.state.status).toBe('upToDate');
    expect(result.current.state.manualCheckCompleted).toBe(true);
    expect(result.current.state.hasKnownUpdate).toBe(false);
  });

  it('hides startup auto-check failures when no update is already known', async () => {
    mocks.check.mockRejectedValue(new Error('network down'));
    const { result } = renderHook(() => useUpdateController(), { wrapper });

    await act(async () => {
      await result.current.check({ source: 'auto' });
    });

    expect(result.current.state.status).toBe('idle');
    expect(result.current.state.error).toBe('network down');
  });

  it('tracks download progress and reaches restarting on successful install', async () => {
    const downloadAndInstall = vi.fn(async (onEvent) => {
      onEvent({ event: 'Started', data: { contentLength: 100 } });
      onEvent({ event: 'Progress', data: { chunkLength: 64 } });
      onEvent({ event: 'Finished' });
    });
    mocks.check.mockResolvedValue({
      version: '0.1.29',
      body: null,
      date: null,
      rawJson: rawManifest(),
      downloadAndInstall,
    });
    const { result } = renderHook(() => useUpdateController(), { wrapper });

    await act(async () => {
      await result.current.check({ source: 'manual' });
      await result.current.install();
    });

    expect(downloadAndInstall).toHaveBeenCalledOnce();
    expect(mocks.relaunch).toHaveBeenCalledOnce();
    expect(result.current.state.status).toBe('restarting');
    expect(result.current.state.progress).toBe(100);
  });

  it('guards double install calls against duplicate downloadAndInstall calls', async () => {
    let resolveDownload!: () => void;
    const downloadAndInstall = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveDownload = resolve;
        }),
    );
    mocks.check.mockResolvedValue({
      version: '0.1.29',
      body: null,
      date: null,
      rawJson: rawManifest(),
      downloadAndInstall,
    });
    const { result } = renderHook(() => useUpdateController(), { wrapper });

    await act(async () => {
      await result.current.check({ source: 'manual' });
    });

    await act(async () => {
      const first = result.current.install();
      const second = result.current.install();
      resolveDownload();
      await Promise.all([first, second]);
    });

    expect(downloadAndInstall).toHaveBeenCalledOnce();
  });

  it('preserves a known update and exposes install errors for retry', async () => {
    mocks.check.mockResolvedValue({
      version: '0.1.29',
      body: null,
      date: null,
      rawJson: rawManifest(),
      downloadAndInstall: vi.fn(async () => {
        throw new Error('disk full');
      }),
    });
    const { result } = renderHook(() => useUpdateController(), { wrapper });

    await act(async () => {
      await result.current.check({ source: 'manual' });
      await result.current.install();
    });

    expect(result.current.state.status).toBe('error');
    expect(result.current.state.hasKnownUpdate).toBe(true);
    expect(result.current.state.error).toBe('disk full');
  });

  it('accepts generated minisign-shaped signatures in test fixtures', () => {
    expect(minisignSignature()).toMatch(/^[A-Za-z0-9+/=]+$/);
  });
});
