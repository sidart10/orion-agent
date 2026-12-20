/**
 * useSettingsHash Sub-Route Tests
 *
 * Tests the parameterized sub-route parsing added to useSettingsHash
 * for the automations chat-driven UX. Routes like `#automations/settings/job123`
 * are parsed into { activeSection, subRoute, subRouteParam }.
 *
 * @see src/hooks/useSettingsHash.ts
 */

import { renderHook } from '@testing-library/react';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import { useSettingsHash } from '@/hooks/useSettingsHash';

vi.mock('@/components/settings/settings-sections', () => ({
  SECTION_IDS: new Set([
    'account',
    'connections',
    'capabilities',
    'data',
    'shortcuts',
    'automations',
    'notifications',
    'advanced',
  ]),
  // The hook resolves aliases in BOTH parseHash and setSection — the mock
  // must ship the export (and one entry so alias resolution is covered).
  HASH_ALIASES: { 'your-orion': 'account' },
  DEFAULT_SECTION: 'account',
}));

describe('useSettingsHash sub-route parsing', () => {
  beforeEach(() => {
    window.location.hash = '';
    vi.restoreAllMocks();
  });

  it('parses #automations/settings/job123 into section, subRoute, and subRouteParam', () => {
    window.location.hash = '#automations/settings/job123';
    const { result } = renderHook(() => useSettingsHash());

    expect(result.current.activeSection).toBe('automations');
    expect(result.current.subRoute).toBe('settings');
    expect(result.current.subRouteParam).toBe('job123');
  });

  it('parses #automations with no sub-route parts', () => {
    window.location.hash = '#automations';
    const { result } = renderHook(() => useSettingsHash());

    expect(result.current.activeSection).toBe('automations');
    expect(result.current.subRoute).toBeUndefined();
    expect(result.current.subRouteParam).toBeUndefined();
  });

  it('parses #connections with no sub-route', () => {
    window.location.hash = '#connections';
    const { result } = renderHook(() => useSettingsHash());

    expect(result.current.activeSection).toBe('connections');
    expect(result.current.subRoute).toBeUndefined();
    expect(result.current.subRouteParam).toBeUndefined();
  });

  it('falls back to default section for invalid hash', () => {
    window.location.hash = '#totally-invalid';
    const { result } = renderHook(() => useSettingsHash());

    expect(result.current.activeSection).toBe('account');
    expect(result.current.subRoute).toBeUndefined();
    expect(result.current.subRouteParam).toBeUndefined();
  });

  it('#schedules (removed alias) falls back to default section', () => {
    window.location.hash = '#schedules/settings/x';
    const { result } = renderHook(() => useSettingsHash());

    // #schedules alias was removed — it is not in HASH_ALIASES
    expect(result.current.activeSection).toBe('account');
    expect(result.current.subRoute).toBeUndefined();
    expect(result.current.subRouteParam).toBeUndefined();
  });

  it('#schedules without sub-route falls back to default section', () => {
    window.location.hash = '#schedules';
    const { result } = renderHook(() => useSettingsHash());

    // #schedules alias was removed — falls back to default
    expect(result.current.activeSection).toBe('account');
    expect(result.current.subRoute).toBeUndefined();
    expect(result.current.subRouteParam).toBeUndefined();
  });

  it('parses sub-route with only one segment (no param)', () => {
    window.location.hash = '#automations/detail';
    const { result } = renderHook(() => useSettingsHash());

    expect(result.current.activeSection).toBe('automations');
    expect(result.current.subRoute).toBe('detail');
    expect(result.current.subRouteParam).toBeUndefined();
  });

  it('returns default for empty hash', () => {
    window.location.hash = '';
    const { result } = renderHook(() => useSettingsHash());

    expect(result.current.activeSection).toBe('account');
    expect(result.current.subRoute).toBeUndefined();
    expect(result.current.subRouteParam).toBeUndefined();
  });

  it('invalid alias with sub-route falls back to default', () => {
    window.location.hash = '#bogus-alias/settings/job1';
    const { result } = renderHook(() => useSettingsHash());

    expect(result.current.activeSection).toBe('account');
    expect(result.current.subRoute).toBeUndefined();
    expect(result.current.subRouteParam).toBeUndefined();
  });
});
