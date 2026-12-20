/**
 * Unit tests for useEntityNavigation — THE single `orion:navigate-entity`
 * listener: dispatch → project open
 * (memory-graph-consolidation, Task 6).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';

const { enterProjectView, setViewMode, resolveEntity, warn, debug } = vi.hoisted(() => ({
  enterProjectView: vi.fn(),
  setViewMode: vi.fn(),
  resolveEntity: vi.fn(),
  warn: vi.fn(),
  debug: vi.fn(),
}));

vi.mock('@/lib/memory/resolveEntity', () => ({
  resolveEntity: (key: string) => resolveEntity(key),
}));
vi.mock('@/stores/projectStore', () => ({
  useProjectStore: { getState: () => ({ enterProjectView }) },
}));
vi.mock('@/stores/layoutStore', () => ({
  useLayoutStore: { getState: () => ({ setViewMode }) },
}));
vi.mock('@/lib/logger', () => ({ logger: { warn, debug } }));

import { useEntityNavigation, toEntityKey } from '@/hooks/useEntityNavigation';

function dispatch(detail: unknown): void {
  window.dispatchEvent(new CustomEvent('orion:navigate-entity', { detail }));
}

/** Let the async handler (awaits resolveEntity) settle. */
async function flush(): Promise<void> {
  await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
  await Promise.resolve();
}

describe('toEntityKey', () => {
  it('builds a full key from a suffix id', () => {
    expect(toEntityKey('project', 'proj_a')).toBe('project:proj_a');
  });
  it('passes through an already-full key (ConnectionsRail form)', () => {
    expect(toEntityKey('project', 'project:proj_a')).toBe('project:proj_a');
  });
  it('passes through a bare typeless slug', () => {
    expect(toEntityKey('chatbots', 'chatbots')).toBe('chatbots');
  });
});

describe('useEntityNavigation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('routes a resolved project → enterProjectView + chat (once)', async () => {
    resolveEntity.mockResolvedValue({
      id: 'project:proj_a',
      name: 'A',
      paraType: 'project',
      route: '',
    });
    renderHook(() => useEntityNavigation());
    dispatch({ paraType: 'project', id: 'proj_a' });
    await flush();
    expect(enterProjectView).toHaveBeenCalledTimes(1);
    expect(enterProjectView).toHaveBeenCalledWith('proj_a');
    expect(setViewMode).toHaveBeenCalledWith('chat');
  });

  it('extracts the project id from a full-key dispatch (ConnectionsRail form)', async () => {
    resolveEntity.mockResolvedValue({
      id: 'project:proj_a',
      name: 'A',
      paraType: 'project',
      route: '',
    });
    renderHook(() => useEntityNavigation());
    dispatch({ paraType: 'project', id: 'project:proj_a' });
    await flush();
    expect(enterProjectView).toHaveBeenCalledWith('proj_a');
  });

  it('keeps a resolved area on Explore instead of opening a separate local graph', async () => {
    resolveEntity.mockResolvedValue({ id: 'area:area_b', name: 'B', paraType: 'area', route: '' });
    renderHook(() => useEntityNavigation());
    dispatch({ paraType: 'area', id: 'area_b' });
    await flush();
    expect(resolveEntity).not.toHaveBeenCalled();
    expect(enterProjectView).not.toHaveBeenCalled();
    expect(setViewMode).not.toHaveBeenCalled();
    expect(debug).toHaveBeenCalledWith(
      '[entity-nav] non-project entity stays on Explore',
      'area:area_b',
    );
  });

  it('keeps a resolved resource on Explore', async () => {
    resolveEntity.mockResolvedValue({
      id: 'resource:res_c',
      name: 'C',
      paraType: 'resource',
      route: '',
    });
    renderHook(() => useEntityNavigation());
    dispatch({ paraType: 'resource', id: 'res_c' });
    await flush();
    expect(resolveEntity).not.toHaveBeenCalled();
    expect(enterProjectView).not.toHaveBeenCalled();
    expect(setViewMode).not.toHaveBeenCalled();
  });

  it('stays on Explore with a warning for an unresolved project', async () => {
    resolveEntity.mockResolvedValue(null);
    renderHook(() => useEntityNavigation());
    dispatch({ paraType: 'project', id: 'proj_missing' });
    await flush();
    expect(enterProjectView).not.toHaveBeenCalled();
    expect(setViewMode).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      '[entity-nav] project did not resolve; staying on Explore',
      'project:proj_missing',
    );
  });

  it('safe no-op for an unknown paraType', async () => {
    renderHook(() => useEntityNavigation());
    dispatch({ paraType: 'unknown', id: 'whatever' });
    await flush();
    expect(resolveEntity).not.toHaveBeenCalled();
    expect(enterProjectView).not.toHaveBeenCalled();
    expect(setViewMode).not.toHaveBeenCalled();
  });

  it('safe no-op when id is missing', async () => {
    renderHook(() => useEntityNavigation());
    dispatch({ paraType: 'project' });
    await flush();
    expect(resolveEntity).not.toHaveBeenCalled();
    expect(enterProjectView).not.toHaveBeenCalled();
    expect(setViewMode).not.toHaveBeenCalled();
  });

  it('removes its listener on unmount', async () => {
    resolveEntity.mockResolvedValue({ id: 'area:x', name: 'x', paraType: 'area', route: '' });
    const { unmount } = renderHook(() => useEntityNavigation());
    unmount();
    dispatch({ paraType: 'area', id: 'x' });
    await flush();
    expect(enterProjectView).not.toHaveBeenCalled();
    expect(setViewMode).not.toHaveBeenCalled();
  });
});
