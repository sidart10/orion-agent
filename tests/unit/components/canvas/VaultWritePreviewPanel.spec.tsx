/**
 * IMPL-028 — VaultWritePreviewPanel tests (the AI-WITH-YOU UI seam).
 *
 * The panel is the CONSUMER UI for `canvasStore.pendingWrites` — the proposals
 * staged by the canvas bridge's `vault.proposeWrite`. It renders each proposal as
 * a diff (proposed contents vs current on-disk file, or vs empty for a new file)
 * with the user-owned Apply / Edit / Discard seam.
 *
 * Asserts (rule #7 `silent-capture-or-edit` end-to-end):
 *   - enqueueWriteProposal adds to pendingWrites -> the panel renders the entry
 *   - the inline diff renders added rows for a new file
 *   - Discard removes the proposal from the queue (no write)
 *   - Apply triggers EXACTLY ONE filesystem write, then removes the proposal
 *   - the panel renders nothing when the queue is empty
 *   - computeLineDiff classifies added/removed/unchanged lines
 */

import { render, screen, waitFor, within } from '@testing-library/react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';

// Mock the filesystem seam: writeCanvasFile is the ONLY write path the store
// uses (applyProposal). readCanvasFile feeds the diff's "current file" side.
const mockWriteCanvasFile = vi.fn(async () => undefined);
const mockReadCanvasFile = vi.fn(async () => ({ content: '', format: 'text' as const }));

vi.mock('@/lib/canvas/file-io', () => ({
  writeCanvasFile: (...args: unknown[]) => mockWriteCanvasFile(...(args as [])),
  readCanvasFile: (...args: unknown[]) => mockReadCanvasFile(...(args as [])),
}));

vi.mock('@/lib/path-service', () => ({
  isPathServiceReady: vi.fn(() => true),
  resolveVaultPath: (p: string) => `/Users/test/Orion/vaults/uid123/${p}`,
}));

import {
  VaultWritePreviewPanel,
  computeLineDiff,
} from '@/components/canvas/VaultWritePreviewPanel';
import { useCanvasStore } from '@/stores/canvasStore';

beforeEach(() => {
  vi.clearAllMocks();
  mockReadCanvasFile.mockResolvedValue({ content: '', format: 'text' });
  // Clear any proposals from a prior test (additive — the store has no
  // clearProposals; discard each by id).
  const ids = useCanvasStore.getState().pendingWrites.map((p) => p.proposalId);
  ids.forEach((id) => useCanvasStore.getState().discardProposal(id));
});

// ---------------------------------------------------------------------------
// computeLineDiff (pure helper)
// ---------------------------------------------------------------------------

describe('computeLineDiff', () => {
  it('marks every line added when the before side is empty (new file)', () => {
    const rows = computeLineDiff('', 'a\nb');
    expect(rows).toEqual([
      { kind: 'added', text: 'a' },
      { kind: 'added', text: 'b' },
    ]);
  });

  it('keeps a shared prefix unchanged and marks the middle add/remove', () => {
    const rows = computeLineDiff('a\nold\nc', 'a\nnew\nc');
    expect(rows).toEqual([
      { kind: 'unchanged', text: 'a' },
      { kind: 'removed', text: 'old' },
      { kind: 'added', text: 'new' },
      { kind: 'unchanged', text: 'c' },
    ]);
  });

  it('returns no rows for an empty -> empty diff', () => {
    expect(computeLineDiff('', '')).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// VaultWritePreviewPanel
// ---------------------------------------------------------------------------

describe('VaultWritePreviewPanel', () => {
  it('renders nothing when the queue is empty', () => {
    const { container } = render(<VaultWritePreviewPanel />);
    expect(container.firstChild).toBeNull();
  });

  it('renders a proposal after enqueueWriteProposal adds it to pendingWrites', async () => {
    useCanvasStore.getState().enqueueWriteProposal({
      path: 'Resources/notes/recipe.html',
      contents: '<h1>Recipe</h1>',
      summary: 'Save the generated recipe',
    });

    render(<VaultWritePreviewPanel />);

    expect(screen.getByTestId('vault-write-preview-panel')).toBeInTheDocument();
    expect(screen.getByText('Resources/notes/recipe.html')).toBeInTheDocument();
    expect(screen.getByText('Save the generated recipe')).toBeInTheDocument();
    // New file (read returns empty content) — the diff renders the added line.
    await waitFor(() => {
      const diff = screen.getByTestId('vault-write-diff');
      expect(within(diff).getByText(/Recipe/)).toBeInTheDocument();
    });
  });

  it('Discard removes the proposal from the queue and triggers NO write', async () => {
    const user = userEvent.setup();
    useCanvasStore.getState().enqueueWriteProposal({
      path: 'Inbox/x.md',
      contents: 'body',
    });
    expect(useCanvasStore.getState().pendingWrites).toHaveLength(1);

    render(<VaultWritePreviewPanel />);
    await user.click(screen.getByTestId('vault-write-discard'));

    expect(useCanvasStore.getState().pendingWrites).toHaveLength(0);
    expect(mockWriteCanvasFile).toHaveBeenCalledTimes(0);
  });

  it('Apply triggers EXACTLY ONE write then removes the proposal', async () => {
    const user = userEvent.setup();
    useCanvasStore.getState().enqueueWriteProposal({
      path: 'Resources/notes/n.md',
      contents: 'hello',
    });

    render(<VaultWritePreviewPanel />);
    await user.click(screen.getByTestId('vault-write-apply'));

    await waitFor(() => {
      expect(mockWriteCanvasFile).toHaveBeenCalledTimes(1);
    });
    // Wrote the resolved absolute path + the proposed contents.
    expect(mockWriteCanvasFile).toHaveBeenCalledWith(
      '/Users/test/Orion/vaults/uid123/Resources/notes/n.md',
      'hello',
    );
    await waitFor(() => {
      expect(useCanvasStore.getState().pendingWrites).toHaveLength(0);
    });
  });

  it('Edit -> Save edit updates the staged contents (still pending, no write)', async () => {
    const user = userEvent.setup();
    useCanvasStore.getState().enqueueWriteProposal({
      path: 'Inbox/draft.md',
      contents: 'original',
    });

    render(<VaultWritePreviewPanel />);
    await user.click(screen.getByTestId('vault-write-edit'));

    const textarea = screen.getByTestId('vault-write-edit-textarea');
    await user.clear(textarea);
    await user.type(textarea, 'edited body');
    await user.click(screen.getByTestId('vault-write-save-edit'));

    const proposal = useCanvasStore.getState().pendingWrites[0];
    expect(proposal.contents).toBe('edited body');
    // Editing never writes — the proposal stays pending for the user's Apply.
    expect(mockWriteCanvasFile).toHaveBeenCalledTimes(0);
    expect(useCanvasStore.getState().pendingWrites).toHaveLength(1);
  });
});
