import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UpdateProvider } from '@/components/providers/UpdateProvider';
import { useUpdateChecker } from '@/hooks/useUpdateChecker';

const mocks = vi.hoisted(() => ({
  check: vi.fn(),
  relaunch: vi.fn(),
  getVersion: vi.fn(),
  platform: vi.fn(),
  arch: vi.fn(),
  openUrl: vi.fn(),
}));

vi.mock('@tauri-apps/plugin-updater', () => ({
  check: mocks.check,
}));

vi.mock('@tauri-apps/plugin-process', () => ({
  relaunch: mocks.relaunch,
}));

vi.mock('@tauri-apps/api/app', () => ({
  getVersion: mocks.getVersion,
}));

vi.mock('@tauri-apps/plugin-os', () => ({
  platform: mocks.platform,
  arch: mocks.arch,
}));

vi.mock('@tauri-apps/plugin-opener', () => ({
  openUrl: mocks.openUrl,
}));

const VALID_SIGNATURE = Buffer.from('untrusted comment: signature from tauri secret key\nabc').toString('base64');

function wrapper({ children }: { children: React.ReactNode }) {
  return <UpdateProvider autoCheckDelayMs={60_000}>{children}</UpdateProvider>;
}

function setTauriEnv(enabled: boolean) {
  if (enabled) {
    Object.defineProperty(window, '__TAURI__', { value: {}, configurable: true });
  } else {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    delete (window as any).__TAURI__;
  }
}

function makeUpdate(overrides: Record<string, unknown> = {}) {
  return {
    currentVersion: '0.1.28',
    version: '0.1.29',
    date: '2026-07-08T22:59:25Z',
    body: 'Release notes',
    rawJson: {
      platforms: {
        'darwin-aarch64': {
          signature: VALID_SIGNATURE,
          url: 'https://github.com/sidart10/orion-butler/releases/download/v0.1.35/Orion.app.tar.gz',
        },
      },
    },
    downloadAndInstall: vi.fn(async (onEvent) => {
      onEvent?.({ event: 'Started', data: { contentLength: 100 } });
      onEvent?.({ event: 'Progress', data: { chunkLength: 40 } });
      onEvent?.({ event: 'Progress', data: { chunkLength: 60 } });
      onEvent?.({ event: 'Finished' });
    }),
    ...overrides,
  };
}

describe('useUpdateChecker shared controller', () => {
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
    setTauriEnv(false);
  });

  it('no-ops safely outside Tauri', async () => {
    setTauriEnv(false);
    const { result } = renderHook(() => useUpdateChecker(), { wrapper });

    await act(async () => {
      await result.current.check({ source: 'manual' });
    });

    expect(mocks.check).not.toHaveBeenCalled();
    expect(result.current.state.status).toBe('idle');
  });

  it('stores an available update after manifest validation passes', async () => {
    mocks.check.mockResolvedValue(makeUpdate());
    const { result } = renderHook(() => useUpdateChecker(), { wrapper });

    await act(async () => {
      await result.current.check({ source: 'manual' });
    });

    expect(result.current.state.status).toBe('available');
    expect(result.current.state.updateVersion).toBe('0.1.29');
    expect(result.current.state.releaseNotes).toBe('Release notes');
    expect(result.current.state.hasKnownUpdate).toBe(true);
  });

  it('hides auto-check failures when the update URL is not served by the Worker', async () => {
    mocks.check.mockResolvedValue(
      makeUpdate({
        rawJson: {
          platforms: {
            'darwin-aarch64': {
              signature: VALID_SIGNATURE,
              url: 'https://github.com/sidart10/orion-butler/releases/download/v0.1.29/Orion.app.tar.gz',
            },
          },
        },
      }),
    );
    const { result } = renderHook(() => useUpdateChecker(), { wrapper });

    await act(async () => {
      await result.current.check({ source: 'auto' });
    });

    expect(result.current.state.status).toBe('idle');
    expect(result.current.state.hasKnownUpdate).toBe(false);
    expect(result.current.state.errorSource).toBe('auto');
  });

  it('guards concurrent install calls', async () => {
    const update = makeUpdate();
    mocks.check.mockResolvedValue(update);
    const { result } = renderHook(() => useUpdateChecker(), { wrapper });

    await act(async () => {
      await result.current.check({ source: 'manual' });
    });

    await act(async () => {
      await Promise.all([result.current.install(), result.current.install()]);
    });

    await waitFor(() => expect(result.current.state.status).toBe('restarting'));
    expect(update.downloadAndInstall).toHaveBeenCalledTimes(1);
    expect(mocks.relaunch).toHaveBeenCalledTimes(1);
    expect(result.current.state.progress).toBe(100);
  });
});
