/**
 * ChatInput Model Selector Tests
 *
 * Tests for the model selector chip in ChatInput's action bar.
 * The chip shows the current model label and opens a DropdownMenu
 * with MODEL_OPTIONS when clicked. Selecting an option calls setSelectedModel.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ChatInput } from '@/components/chat/ChatInput';
import { createMockAutocomplete } from '../../../helpers/mock-command-autocomplete';

// =============================================================================
// Mocks
// =============================================================================

// Mock the useCommandAutocomplete hook (required by ChatInput)
// Uses module-level variable so vi.mock factory (hoisted) can reference it
let mockAutocompleteReturn = createMockAutocomplete();

vi.mock('@/hooks/useCommandAutocomplete', () => ({
  useCommandAutocomplete: vi.fn(() => mockAutocompleteReturn),
}));

vi.mock('@/stores/commandStore', () => ({
  useCommandStore: vi.fn(() => ({
    commands: [],
    loadCommands: vi.fn(),
  })),
}));

// AgentPrefixPill (rendered inside ChatInput) reads useAgents — mock it so the
// composer mounts without an agent-catalog IPC round-trip.
vi.mock('@/hooks/useAgents', () => ({
  useAgents: vi.fn(() => ({ agents: [], isLoading: false, error: null, refetch: vi.fn() })),
}));

const mockSetSelectedModel = vi.fn();
const mockSetMode = vi.fn();

// Partial mock: keep real MODEL_REGISTRY / EFFORT_OPTIONS / helper exports
// (ChatInput references MODEL_REGISTRY, getModelLabel, getModelDescription,
// ModelGroup) and only override the store hook itself.
vi.mock('@/stores/chatSettingsStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/stores/chatSettingsStore')>();
  // Build state lazily so hoisted vi.mock can reference mockSetMode/mockSetSelectedModel
  const getState = () => ({
    mode: 'default' as const,
    setMode: mockSetMode,
    accessMode: 'sandboxed' as const,
    getAccessMode: () => 'sandboxed' as const,
    selectedModel: 'claude-sonnet-4-6[1m]',
    setSelectedModel: mockSetSelectedModel,
    getModelLabel: () => 'Sonnet 4.6 (1M)',
    effort: 'high' as const,
    setEffort: vi.fn(),
    // No explicit overrides — picker shows the default-enabled set
    modelPickerOverrides: {},
    setModelEnabled: vi.fn(),
    resetModelPickerOverrides: vi.fn(),
    isYoloMode: false,
    setYoloMode: vi.fn(),
  });
  const store = Object.assign(
    vi.fn((selector?: (state: unknown) => unknown) => {
      const state = getState();
      if (typeof selector === 'function') return selector(state);
      return state;
    }),
    {
      getState: vi.fn(() => getState()),
      setState: vi.fn(),
      subscribe: vi.fn(() => vi.fn()),
    },
  );
  return {
    ...actual,
    useChatSettingsStore: store,
  };
});

// =============================================================================
// Tests
// =============================================================================

describe('ChatInput Model Selector', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('Rendering', () => {
    it('renders model selector chip with data-testid', () => {
      render(<ChatInput />);
      const chip = screen.getByTestId('model-selector');
      expect(chip).toBeInTheDocument();
    });

    it('shows current model label text', () => {
      render(<ChatInput />);
      const chip = screen.getByTestId('model-selector');
      expect(chip).toHaveTextContent('Sonnet 4.6 (1M)');
    });

    it('has correct aria-label with click-to-switch hint', () => {
      render(<ChatInput />);
      const chip = screen.getByTestId('model-selector');
      expect(chip).toHaveAttribute('aria-label', 'Model: Sonnet 4.6 (1M). Click to switch.');
    });

    it('locks the access profile while a turn is streaming', () => {
      render(<ChatInput isStreaming />);

      expect(screen.getByTestId('mode-toggle')).toBeDisabled();
    });
  });

  describe('Model Dropdown (click-to-open)', () => {
    it('clicking chip opens the model dropdown', async () => {
      const user = userEvent.setup();
      render(<ChatInput />);

      // Dropdown is closed initially.
      expect(screen.queryByTestId('model-dropdown')).not.toBeInTheDocument();

      const chip = screen.getByTestId('model-selector');
      await user.click(chip);

      // Clicking the chip opens the provider-grouped dropdown.
      expect(screen.getByTestId('model-dropdown')).toBeInTheDocument();
    });

    it('selecting a model option calls setSelectedModel', async () => {
      const user = userEvent.setup();
      render(<ChatInput />);

      const chip = screen.getByTestId('model-selector');
      await user.click(chip);

      // Pick a different DEFAULT-ENABLED model from the dropdown (Opus 4.8 1M).
      const option = screen.getByTestId('model-option-claude-opus-4-8[1m]');
      await user.click(option);

      expect(mockSetSelectedModel).toHaveBeenCalledWith('claude-opus-4-8[1m]');
    });

    it('hides models outside the default-enabled set (sleek picker)', async () => {
      const user = userEvent.setup();
      render(<ChatInput />);

      await user.click(screen.getByTestId('model-selector'));

      // Old-generation Claude models are offered in Settings but OFF by
      // default — they must not clutter the composer dropdown.
      expect(screen.queryByTestId('model-option-claude-opus-4-6')).not.toBeInTheDocument();
      expect(screen.queryByTestId('model-option-claude-opus-4-7')).not.toBeInTheDocument();
      // Default-enabled models are present; unavailable Fable is not offered.
      expect(screen.getByTestId('model-option-claude-sonnet-4-6[1m]')).toBeInTheDocument();
      expect(screen.queryByTestId('model-option-claude-fable-5')).not.toBeInTheDocument();
    });

    it('renders a Manage models… footer linking to Settings → AI Models', async () => {
      const user = userEvent.setup();
      render(<ChatInput />);

      await user.click(screen.getByTestId('model-selector'));

      const manage = screen.getByTestId('model-option-manage');
      expect(manage).toBeInTheDocument();
      expect(manage).toHaveAttribute('href', '/settings#models');
    });

    it('shows current model label on the chip', () => {
      render(<ChatInput />);
      const chip = screen.getByTestId('model-selector');
      expect(chip).toHaveTextContent('Sonnet 4.6 (1M)');
    });
  });

  describe('Access mode consent state', () => {
    it('disables mode selection while sending/streaming or otherwise disabled', () => {
      const { rerender } = render(<ChatInput />);
      const modeToggle = screen.getByTestId('mode-toggle');

      expect(modeToggle).toBeEnabled();

      rerender(<ChatInput isStreaming />);
      expect(modeToggle).toBeDisabled();

      rerender(<ChatInput disabled />);
      expect(modeToggle).toBeDisabled();

      rerender(<ChatInput />);
      expect(modeToggle).toBeEnabled();
    });
  });
});
