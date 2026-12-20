/**
 * useSettingsHash Tests
 *
 * Tests the settings navigation hook that reads/writes window.location.hash
 * to track which settings section is active.
 *
 * Behavior:
 * - Reads window.location.hash on mount, validates against SECTION_IDS
 * - Defaults to DEFAULT_SECTION when hash is empty or unknown
 * - setSection(id) updates hash via replaceState and local state
 * - Listens for hashchange events from browser navigation
 * - Re-parses the hash on the next macrotask after mount (Next App Router
 *   applies cross-page deep-link URLs AFTER page-level effects run)
 */

import { renderHook, act } from '@testing-library/react';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import { useSettingsHash } from '@/hooks/useSettingsHash';
import { DEFAULT_SECTION } from '@/components/settings/settings-sections';

describe('useSettingsHash', () => {
  beforeEach(() => {
    window.location.hash = '';
    vi.restoreAllMocks();
  });

  it('defaults to DEFAULT_SECTION when no hash is set', () => {
    const { result } = renderHook(() => useSettingsHash());
    expect(result.current.activeSection).toBe(DEFAULT_SECTION);
  });

  it('reads a valid hash on mount', () => {
    window.location.hash = '#connections';
    const { result } = renderHook(() => useSettingsHash());
    expect(result.current.activeSection).toBe('connections');
  });

  it('falls back to default for an unknown hash', () => {
    window.location.hash = '#nonexistent';
    const { result } = renderHook(() => useSettingsHash());
    expect(result.current.activeSection).toBe(DEFAULT_SECTION);
  });

  it('setSection updates activeSection', () => {
    const { result } = renderHook(() => useSettingsHash());
    act(() => {
      result.current.setSection('connections');
    });
    expect(result.current.activeSection).toBe('connections');
  });

  it('setSection ignores invalid section IDs', () => {
    const { result } = renderHook(() => useSettingsHash());
    act(() => {
      result.current.setSection('invalid-section');
    });
    expect(result.current.activeSection).toBe(DEFAULT_SECTION);
  });

  it('responds to hashchange event', () => {
    const { result } = renderHook(() => useSettingsHash());
    expect(result.current.activeSection).toBe(DEFAULT_SECTION);

    act(() => {
      window.location.hash = '#connections';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });

    expect(result.current.activeSection).toBe('connections');
  });

  it('picks up a deep-link hash applied AFTER mount without a hashchange event', async () => {
    // Next App Router commits the page BEFORE it pushes the new URL, and
    // cross-page navigation never fires hashchange — the hook must re-parse
    // on the next macrotask ("Manage models…" → /settings#models regression).
    const { result } = renderHook(() => useSettingsHash());
    expect(result.current.activeSection).toBe(DEFAULT_SECTION);

    window.location.hash = '#models'; // no hashchange dispatch on purpose
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });

    expect(result.current.activeSection).toBe('models');
  });

  it('setSection calls replaceState with the hash', () => {
    const spy = vi.spyOn(window.history, 'replaceState');
    const { result } = renderHook(() => useSettingsHash());

    act(() => {
      result.current.setSection('capabilities');
    });

    expect(spy).toHaveBeenCalledWith(null, '', '#capabilities');
  });

  it('setSection resolves retired-id aliases (plan §4 alias mechanics)', () => {
    // Callers that hardcode retired ids (e.g. old jump-grid buttons) must
    // land on the renamed section, not silently no-op.
    const spy = vi.spyOn(window.history, 'replaceState');
    const { result } = renderHook(() => useSettingsHash());

    act(() => {
      result.current.setSection('privacy');
    });

    expect(result.current.activeSection).toBe('capabilities');
    expect(spy).toHaveBeenCalledWith(null, '', '#capabilities');
  });

  it('parseHash resolves retired-id aliases on mount', () => {
    window.location.hash = '#automations-archive';
    const { result } = renderHook(() => useSettingsHash());
    expect(result.current.activeSection).toBe('archive-rules');
  });

  it('alias #your-orion resolves to account', () => {
    window.location.hash = '#your-orion';
    const { result } = renderHook(() => useSettingsHash());
    expect(result.current.activeSection).toBe('account');
  });
});
