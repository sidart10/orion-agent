/**
 * Archive Row Actions — F-005 / IMPL-012
 *
 * Verifies that each PARA entity row component is wrapped with the shared
 * `RowActionsMenu` (T3 mitigation), exposes the locked Pin/Rename/Share/Copy
 * link/Archive vocabulary with NO destructive-removal option, and routes the
 * Archive item through the E1 deferred-archive flow.
 *
 * `SessionListItem` is covered by `SessionListItem-actions.spec.tsx`. The
 * ContactRow/MediaGrid describes were removed with the v2 Resources surface
 * (2026-06-09 dead-code sweep) — those rows no longer exist; the v3 Library
 * surfaces carry pin slots instead of RowActionsMenu.
 *
 * Test ID Convention: ARA-{SEQ}
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

// --- shared mocks (hoisted) --------------------------------------------------
const { archiveItemMock } = vi.hoisted(() => ({
  archiveItemMock: vi.fn(async () => {}),
}));

vi.mock('@/stores/archiveStore', () => ({
  useArchiveStore: (selector: (s: { archiveItem: typeof archiveItemMock }) => unknown) =>
    selector({ archiveItem: archiveItemMock }),
}));

vi.mock('sonner', () => ({
  toast: Object.assign(
    vi.fn(() => 'toast-id'),
    { error: vi.fn() },
  ),
}));

vi.mock('@tauri-apps/api/core', () => ({
  convertFileSrc: (p: string) => `asset://${p}`,
}));

vi.mock('@/lib/utils/clipboard', () => ({
  copyToClipboard: vi.fn(async () => {}),
}));

import { ProjectSessionList } from '@/components/project/ProjectSessionList';
import type { SessionMetadata } from '@/stores/sessionStore';
import { ARCHIVE_UNDO_WINDOW_MS } from '@/hooks/useArchiveWithUndo';

// --- test data ---------------------------------------------------------------

const mockSession: SessionMetadata = {
  id: 'sess_1',
  conversationId: 'conv_1',
  displayName: 'Demo Session',
  type: 'project',
  lastActive: '2026-05-20T10:00:00Z',
  messageCount: 3,
};

// Removed 2026-06-02 (unwired stubs / dead orion:// link). These surfaces wire
// only Archive (no onRename), so their menus show Archive alone.
const REMOVED_LABELS = ['Pin', 'Rename', 'Share', 'Copy link'];

beforeEach(() => {
  archiveItemMock.mockClear();
  archiveItemMock.mockResolvedValue(undefined);
});

// =============================================================================
// ProjectSessionList — session rows
// =============================================================================

describe('ProjectSessionList — RowActionsMenu wrapping', () => {
  // ARA-001: each session row exposes a RowActionsMenu trigger.
  it('ARA-001: renders a RowActionsMenu trigger per session row', () => {
    render(
      <ProjectSessionList sessions={[mockSession]} totalCount={1} onSelectSession={vi.fn()} />,
    );
    expect(screen.getByRole('button', { name: /row actions/i })).toBeInTheDocument();
  });

  // ARA-002: the menu shows Archive only (stubs removed), no Delete.
  it('ARA-002: menu shows Archive only and no removed stubs / Delete', async () => {
    const user = userEvent.setup();
    render(
      <ProjectSessionList sessions={[mockSession]} totalCount={1} onSelectSession={vi.fn()} />,
    );
    await user.click(screen.getByRole('button', { name: /row actions/i }));
    expect(screen.getByText('Archive')).toBeInTheDocument();
    for (const gone of [...REMOVED_LABELS, 'Delete']) {
      expect(screen.queryByText(gone)).not.toBeInTheDocument();
    }
  });

  // ARA-003: Archive uses the session category (dual-table backend).
  it('ARA-003: Archive commits with the session category after the undo window', async () => {
    vi.useFakeTimers();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(
      <ProjectSessionList sessions={[mockSession]} totalCount={1} onSelectSession={vi.fn()} />,
    );
    await user.click(screen.getByRole('button', { name: /row actions/i }));
    await user.click(screen.getByText('Archive'));
    // Deferred — not yet called.
    expect(archiveItemMock).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(ARCHIVE_UNDO_WINDOW_MS);
    expect(archiveItemMock).toHaveBeenCalledWith('sess_1', 'session', undefined, undefined);
    vi.useRealTimers();
  });
});
