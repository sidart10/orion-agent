import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const mockCloseCommandPalette = vi.fn();
const mockClearQuickPrompt = vi.fn();
const mockPush = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
}));

vi.mock('@/components/providers/KeyboardShortcutProvider', () => ({
  useKeyboardShortcutContext: () => ({
    isCommandPaletteOpen: true,
    closeCommandPalette: mockCloseCommandPalette,
  }),
}));

vi.mock('@/stores/commandCenterStore', () => ({
  useCommandCenterStore: (selector: (state: { clearQuickPrompt: () => void }) => unknown) =>
    selector({ clearQuickPrompt: mockClearQuickPrompt }),
}));

import { CommandPaletteModal } from '@/components/modals/CommandPaletteModal';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('CommandPaletteModal', () => {
  it('renders only the touch-sized palette close button', () => {
    render(<CommandPaletteModal />);

    expect(screen.getAllByRole('button', { name: /close/i })).toHaveLength(1);
    expect(screen.getByLabelText('Close command palette').className).toContain('min-h-[44px]');
  });

  it('exposes Orion focus rings on command rows', () => {
    render(<CommandPaletteModal />);

    const newChat = screen.getByTestId('command-palette-item-new-chat');

    expect(newChat.className).toContain('focus-visible:ring-orion-gold');
    expect(newChat.className).toContain('focus-visible:ring-offset-orion-surface');
  });

  it('exposes the same Orion focus ring on the Ask AI quick prompt row', async () => {
    const user = userEvent.setup();
    render(<CommandPaletteModal />);

    await user.type(screen.getByTestId('command-palette-input'), 'Summarize today');

    const quickPrompt = screen.getByTestId('quick-prompt-ask-ai');
    expect(quickPrompt.className).toContain('focus-visible:ring-orion-gold');
    expect(quickPrompt.className).toContain('focus-visible:ring-offset-orion-surface');
  });
});
