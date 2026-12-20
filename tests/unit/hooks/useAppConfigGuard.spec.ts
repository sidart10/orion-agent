import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useAppConfigGuard, __resetAppConfigGuardCacheForTests } from '@/hooks/useAppConfigGuard';

// Mock @tauri-apps/api/core
const mockInvoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

describe('useAppConfigGuard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // The hook caches a successful check at module level (settings round-trip
    // perf fix) — reset so each test exercises a cold mount.
    __resetAppConfigGuardCacheForTests();
  });

  it('starts in loading state', () => {
    mockInvoke.mockReturnValue(new Promise(() => {})); // Never resolves
    const { result } = renderHook(() => useAppConfigGuard());
    expect(result.current.status).toBe('loading');
  });

  it('transitions to ok when no kill switch or update required', async () => {
    mockInvoke.mockResolvedValue({
      killSwitch: false,
      minVersion: null,
      currentVersion: '0.1.0',
      updateRequired: false,
    });

    const { result } = renderHook(() => useAppConfigGuard());
    await waitFor(() => expect(result.current.status).toBe('ok'));
    expect(result.current.currentVersion).toBe('0.1.0');
  });

  it('transitions to kill_switch when kill switch is active', async () => {
    mockInvoke.mockResolvedValue({
      killSwitch: true,
      minVersion: null,
      currentVersion: '0.1.0',
      updateRequired: false,
    });

    const { result } = renderHook(() => useAppConfigGuard());
    await waitFor(() => expect(result.current.status).toBe('kill_switch'));
  });

  it('transitions to update_required when update is needed', async () => {
    mockInvoke.mockResolvedValue({
      killSwitch: false,
      minVersion: '0.2.0',
      currentVersion: '0.1.0',
      updateRequired: true,
    });

    const { result } = renderHook(() => useAppConfigGuard());
    await waitFor(() => expect(result.current.status).toBe('update_required'));
    expect(result.current.minVersion).toBe('0.2.0');
  });

  it('kill_switch takes priority over update_required', async () => {
    mockInvoke.mockResolvedValue({
      killSwitch: true,
      minVersion: '0.2.0',
      currentVersion: '0.1.0',
      updateRequired: true,
    });

    const { result } = renderHook(() => useAppConfigGuard());
    await waitFor(() => expect(result.current.status).toBe('kill_switch'));
  });

  it('fails open on network error (resolves to ok)', async () => {
    mockInvoke.mockRejectedValue(new Error('Network error'));

    const { result } = renderHook(() => useAppConfigGuard());
    await waitFor(() => expect(result.current.status).toBe('ok'));
  });

  it('fails open when invoke is not available (non-Tauri env)', async () => {
    mockInvoke.mockRejectedValue(new Error('window.__TAURI__ is not defined'));

    const { result } = renderHook(() => useAppConfigGuard());
    await waitFor(() => expect(result.current.status).toBe('ok'));
  });

  it('calls check_app_config command', async () => {
    mockInvoke.mockResolvedValue({
      killSwitch: false,
      minVersion: null,
      currentVersion: '0.1.0',
      updateRequired: false,
    });

    renderHook(() => useAppConfigGuard());
    await waitFor(() => expect(mockInvoke).toHaveBeenCalledWith('check_app_config'));
  });
});
