/**
 * useArchiveWithUndo Tests — F-005 / IMPL-012 (E1 deferred-archive flow)
 *
 * Verifies the "fade-out undo" UX:
 *   - Archive fades the row immediately (id enters `archivingIds`).
 *   - The Tauri `archive_item` call is DEFERRED by the 10s undo window.
 *   - Undo within 10s clears the timer — the Tauri call NEVER fires.
 *   - After 10s the commit runs; on success the row is removed; on error it is
 *     restored to 100%.
 *
 * Test ID Convention: AWU-{SEQ}
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

/** Options object sonner's `toast()` is called with in this hook. */
interface ToastCallOptions {
  duration: number;
  action: { label: string; onClick: () => void };
}

// vi.mock factories are hoisted — declare the mock fns via vi.hoisted so they
// exist before the factory runs. `toastFn` is typed to accept the (message,
// options) tuple so `.mock.calls[i][1]` is the options object, not out-of-bounds.
const { toastFn, toastError, archiveItemMock } = vi.hoisted(() => ({
  toastFn: vi.fn(
    (
      _message: string,
      _options?: { duration: number; action: { label: string; onClick: () => void } },
    ) => 'toast-id' as string | number,
  ),
  toastError: vi.fn(),
  archiveItemMock: vi.fn(async () => {}),
}));

// --- sonner: capture the toast() call so the Undo action can be invoked -------
vi.mock('sonner', () => ({
  toast: Object.assign(toastFn, { error: toastError }),
}));

// --- archiveStore: a controllable archiveItem stub ---------------------------
vi.mock('@/stores/archiveStore', () => ({
  useArchiveStore: (selector: (s: { archiveItem: typeof archiveItemMock }) => unknown) =>
    selector({ archiveItem: archiveItemMock }),
}));

import { useArchiveWithUndo, ARCHIVE_UNDO_WINDOW_MS } from '@/hooks/useArchiveWithUndo';

/** Pull the `action.onClick` (the Undo handler) out of the last toast() call. */
function getUndoHandler(): () => void {
  const lastCall = toastFn.mock.calls[toastFn.mock.calls.length - 1];
  const opts = lastCall[1] as ToastCallOptions;
  return opts.action.onClick;
}

describe('useArchiveWithUndo', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    toastFn.mockClear();
    toastError.mockClear();
    archiveItemMock.mockClear();
    // Store contract: `true` = archived; `false` = blocked on the open-tasks
    // decision (pendingTaskDecision set, the global dialog takes over).
    archiveItemMock.mockResolvedValue(true);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // AWU-001: beginArchive fades the row immediately.
  it('AWU-001: beginArchive immediately marks the id as archiving', () => {
    const { result } = renderHook(() => useArchiveWithUndo());
    act(() => {
      result.current.beginArchive({ id: 'sess_1', category: 'session' });
    });
    expect(result.current.isArchiving('sess_1')).toBe(true);
  });

  // AWU-002: the Tauri archive_item call is DEFERRED — not called immediately.
  it('AWU-002: does NOT call archive_item immediately', () => {
    const { result } = renderHook(() => useArchiveWithUndo());
    act(() => {
      result.current.beginArchive({ id: 'sess_1', category: 'session' });
    });
    expect(archiveItemMock).not.toHaveBeenCalled();
  });

  // AWU-003: a 10s undo toast is shown.
  it('AWU-003: shows an undo toast with the 10s window duration', () => {
    const { result } = renderHook(() => useArchiveWithUndo());
    act(() => {
      result.current.beginArchive({ id: 'sess_1', category: 'session' });
    });
    expect(toastFn).toHaveBeenCalledTimes(1);
    const opts = toastFn.mock.calls[0][1] as ToastCallOptions;
    expect(opts.duration).toBe(ARCHIVE_UNDO_WINDOW_MS);
  });

  // AWU-004: after the 10s window the Tauri archive_item call commits.
  it('AWU-004: commits archive_item after the 10s window elapses', async () => {
    const { result } = renderHook(() => useArchiveWithUndo());
    act(() => {
      result.current.beginArchive({
        id: 'sess_1',
        category: 'session',
      });
    });
    await act(async () => {
      vi.advanceTimersByTime(ARCHIVE_UNDO_WINDOW_MS);
    });
    expect(archiveItemMock).toHaveBeenCalledTimes(1);
    expect(archiveItemMock).toHaveBeenCalledWith('sess_1', 'session', undefined, undefined);
  });

  // AWU-005: on commit success the onArchived callback fires + row un-fades.
  it('AWU-005: success removes the row and fires onArchived', async () => {
    const onArchived = vi.fn();
    const { result } = renderHook(() => useArchiveWithUndo());
    act(() => {
      result.current.beginArchive({ id: 'sess_1', category: 'session', onArchived });
    });
    await act(async () => {
      vi.advanceTimersByTime(ARCHIVE_UNDO_WINDOW_MS);
    });
    expect(onArchived).toHaveBeenCalledTimes(1);
    expect(result.current.isArchiving('sess_1')).toBe(false);
  });

  // AWU-006: Undo within 10s CANCELS the pending Tauri call.
  it('AWU-006: Undo within the window cancels the deferred archive_item call', async () => {
    const onArchived = vi.fn();
    const { result } = renderHook(() => useArchiveWithUndo());
    act(() => {
      result.current.beginArchive({ id: 'sess_1', category: 'session', onArchived });
    });

    // User clicks Undo before the window closes.
    act(() => {
      getUndoHandler()();
    });

    // Let the full window pass — the commit must NOT run.
    await act(async () => {
      vi.advanceTimersByTime(ARCHIVE_UNDO_WINDOW_MS);
    });

    expect(archiveItemMock).not.toHaveBeenCalled();
    expect(onArchived).not.toHaveBeenCalled();
  });

  // AWU-007: Undo restores the row to 100% (drops it from archivingIds).
  it('AWU-007: Undo un-fades the row', () => {
    const { result } = renderHook(() => useArchiveWithUndo());
    act(() => {
      result.current.beginArchive({ id: 'sess_1', category: 'session' });
    });
    expect(result.current.isArchiving('sess_1')).toBe(true);
    act(() => {
      getUndoHandler()();
    });
    expect(result.current.isArchiving('sess_1')).toBe(false);
  });

  // AWU-008: a fs-entity archive forwards sourcePath to archive_item.
  it('AWU-008: forwards sourcePath for filesystem entities', async () => {
    const { result } = renderHook(() => useArchiveWithUndo());
    act(() => {
      result.current.beginArchive({
        id: 'proj_1',
        category: 'project',
        sourcePath: '/vault/Projects/Demo',
      });
    });
    await act(async () => {
      vi.advanceTimersByTime(ARCHIVE_UNDO_WINDOW_MS);
    });
    expect(archiveItemMock).toHaveBeenCalledWith(
      'proj_1',
      'project',
      '/vault/Projects/Demo',
      undefined,
    );
  });

  // AWU-011: a needsDecision outcome (store returns false) un-fades the row
  // WITHOUT firing onArchived — nothing was archived; the global dialog owns
  // the rest of the flow.
  it('AWU-011: blocked on the open-tasks decision → row restored, no onArchived', async () => {
    archiveItemMock.mockResolvedValueOnce(false);
    const onArchived = vi.fn();
    const { result } = renderHook(() => useArchiveWithUndo());
    act(() => {
      result.current.beginArchive({
        id: 'proj_busy',
        category: 'project',
        sourcePath: '/vault/Projects/Busy',
        displayName: 'Busy Project',
        onArchived,
      });
    });
    await act(async () => {
      vi.advanceTimersByTime(ARCHIVE_UNDO_WINDOW_MS);
    });
    expect(archiveItemMock).toHaveBeenCalledWith(
      'proj_busy',
      'project',
      '/vault/Projects/Busy',
      'Busy Project',
    );
    expect(onArchived).not.toHaveBeenCalled();
    expect(result.current.isArchiving('proj_busy')).toBe(false);
    expect(toastError).not.toHaveBeenCalled();
  });

  // AWU-009: a commit failure un-fades the row and surfaces an error toast.
  it('AWU-009: on archive_item failure the row is restored + error toast shows', async () => {
    archiveItemMock.mockRejectedValueOnce(new Error('boom'));
    const onArchived = vi.fn();
    const { result } = renderHook(() => useArchiveWithUndo());
    act(() => {
      result.current.beginArchive({ id: 'sess_1', category: 'session', onArchived });
    });
    await act(async () => {
      vi.advanceTimersByTime(ARCHIVE_UNDO_WINDOW_MS);
    });
    expect(result.current.isArchiving('sess_1')).toBe(false);
    expect(onArchived).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledTimes(1);
  });

  // AWU-010: a double-trigger on an already-archiving row is ignored.
  it('AWU-010: ignores a second beginArchive for an id already in the window', () => {
    const { result } = renderHook(() => useArchiveWithUndo());
    act(() => {
      result.current.beginArchive({ id: 'sess_1', category: 'session' });
      result.current.beginArchive({ id: 'sess_1', category: 'session' });
    });
    // Only one undo toast — the duplicate was a no-op.
    expect(toastFn).toHaveBeenCalledTimes(1);
  });

  // AWU-011: unmount clears pending timers — no deferred Tauri call fires.
  it('AWU-011: unmount cancels any pending deferred archive_item call', async () => {
    const { result, unmount } = renderHook(() => useArchiveWithUndo());
    act(() => {
      result.current.beginArchive({ id: 'sess_1', category: 'session' });
    });
    unmount();
    await act(async () => {
      vi.advanceTimersByTime(ARCHIVE_UNDO_WINDOW_MS);
    });
    expect(archiveItemMock).not.toHaveBeenCalled();
  });
});
