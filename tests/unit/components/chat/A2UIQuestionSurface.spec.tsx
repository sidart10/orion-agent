/**
 * A2UIQuestionSurface Integration Tests
 *
 * Verifies the full flow: ActiveQuestion -> A2UI rendering -> user interaction -> callback.
 * Covers basic rendering, single-select (select-then-Submit), multi-select flow,
 * skip behavior, and keyboard navigation.
 *
 * NOTE (S2 mockup rebuild): single-select no longer auto-fires — clicking an
 * option only selects it; a deliberate Submit click confirms. The keyboard-hints
 * footer, the Prev/Next nav buttons, the "N of M" progress indicator, and the
 * Back button were all removed to match the mockup. (onBack remains a prop but
 * has no rendered control; Escape-to-skip still works via the window listener.)
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { A2UIQuestionSurface } from '@/components/chat/A2UIQuestionSurface';
import type { ActiveQuestion } from '@/machines/streaming/types/question';
import type { QuestionResponse } from '@/components/chat/activity-types';

// Side-effect import: registers all A2UI component renderers (Text, Button, ChoicePicker, etc.)
import '@a2ui-runtime/renderer/components';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function createMockActiveQuestion(overrides?: Partial<ActiveQuestion>): ActiveQuestion {
  return {
    requestId: 'req-123',
    conversationId: 'conv-456',
    questions: [
      {
        index: 0,
        question: 'What would you like to do?',
        header: 'Getting Started',
        options: [
          { value: 'create', label: 'Create a document' },
          { value: 'analyze', label: 'Analyze data' },
          { value: 'search', label: 'Search & research' },
        ],
        multiSelect: false,
      },
    ],
    currentIndex: 0,
    answers: {},
    status: 'pending' as const,
    ...overrides,
  };
}

describe('A2UIQuestionSurface', () => {
  let onSubmit: ReturnType<typeof vi.fn<(response: QuestionResponse) => Promise<void>>>;

  beforeEach(() => {
    onSubmit = vi.fn().mockResolvedValue(undefined);
  });

  // ─── Basic Rendering ────────────────────────────────────────

  describe('basic rendering', () => {
    it('renders question text from ActiveQuestion', () => {
      render(
        <A2UIQuestionSurface activeQuestion={createMockActiveQuestion()} onSubmit={onSubmit} />,
      );
      expect(screen.getByText('What would you like to do?')).toBeInTheDocument();
    });

    it('renders all options from ActiveQuestion', () => {
      render(
        <A2UIQuestionSurface activeQuestion={createMockActiveQuestion()} onSubmit={onSubmit} />,
      );
      expect(screen.getByText('Create a document')).toBeInTheDocument();
      expect(screen.getByText('Analyze data')).toBeInTheDocument();
      expect(screen.getByText('Search & research')).toBeInTheDocument();
    });

    it('renders skip button', () => {
      render(
        <A2UIQuestionSurface activeQuestion={createMockActiveQuestion()} onSubmit={onSubmit} />,
      );
      // The single skip seam is the actions-row "Skip" link (the top-right X
      // dismiss was removed per the S2 mockup rebuild).
      expect(screen.getByText('Skip')).toBeInTheDocument();
    });

    it('renders the single collapsed kicker (Orion · asking) with no agent pill', () => {
      // 2026-07-03 restyle: the double header (outer "agent" pill provenance
      // row + in-card "Question" kicker) collapsed into ONE in-card kicker:
      // gold dot · "Orion · asking" · {header}. The keyboard-hints footer
      // ("↑↓ navigate / Enter select / Esc skip") stays removed (S2 rebuild).
      render(
        <A2UIQuestionSurface activeQuestion={createMockActiveQuestion()} onSubmit={onSubmit} />,
      );
      expect(screen.getByText('Orion')).toBeInTheDocument();
      // The outer provenance pill and the "Question" literal must NOT reappear
      expect(screen.queryByText('agent')).not.toBeInTheDocument();
      expect(screen.queryByText('Question')).not.toBeInTheDocument();
      // The removed hints text must NOT reappear
      expect(screen.queryByText(/Esc skip/)).not.toBeInTheDocument();
    });

    it('uses sharp Orion surfaces and visible keyboard focus classes', () => {
      const { container } = render(
        <A2UIQuestionSurface activeQuestion={createMockActiveQuestion()} onSubmit={onSubmit} />,
      );

      const card = container.querySelector('.bg-orion-surface');
      expect(card?.className).not.toContain('rounded-card');
      expect(card?.className).toContain('border-orion-border');

      const option = screen.getByText('Create a document').closest('[role="radio"]');
      expect(option?.className).not.toContain('rounded-6');
      expect(option?.className).toContain('focus-visible:outline-orion-gold');

      const customInputFrame = screen.getByRole('textbox').parentElement;
      expect(customInputFrame?.className).not.toContain('rounded-6');
      expect(customInputFrame?.className).toContain('focus-within:outline-orion-gold');

      const skipButton = screen.getByRole('button', { name: 'Skip' });
      expect(skipButton.className).toContain('focus-visible:outline-orion-gold');
    });
  });

  // ─── Single-Select: Select then Submit ──────────────────────
  // Single-select no longer auto-fires on option click (mockup + AI-WITH-YOU).
  // Clicking an option only SELECTS it; the deliberate Submit button confirms.

  describe('single-select (select then Submit)', () => {
    it('clicking an option only selects it (no onSubmit yet)', () => {
      render(
        <A2UIQuestionSurface activeQuestion={createMockActiveQuestion()} onSubmit={onSubmit} />,
      );
      fireEvent.click(screen.getByText('Analyze data'));

      // Selection happened, but nothing submitted yet
      expect(onSubmit).not.toHaveBeenCalled();
      const option = screen.getByText('Analyze data').closest('[role="radio"]');
      expect(option).toHaveAttribute('aria-checked', 'true');
    });

    it('selecting an option then clicking Submit calls onSubmit with requestId + value', () => {
      render(
        <A2UIQuestionSurface
          activeQuestion={createMockActiveQuestion({ requestId: 'req-abc-789' })}
          onSubmit={onSubmit}
        />,
      );
      fireEvent.click(screen.getByText('Create a document'));
      fireEvent.click(screen.getByText('Submit'));

      expect(onSubmit).toHaveBeenCalledTimes(1);
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          requestId: 'req-abc-789',
          selectedValues: ['create'],
        }),
      );
    });

    it('onSubmit selectedValues contains the selected option value', () => {
      render(
        <A2UIQuestionSurface activeQuestion={createMockActiveQuestion()} onSubmit={onSubmit} />,
      );
      fireEvent.click(screen.getByText('Search & research'));
      fireEvent.click(screen.getByText('Submit'));

      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ selectedValues: ['search'] }),
      );
    });
  });

  // ─── Multi-Select Flow ──────────────────────────────────────

  describe('multi-select flow', () => {
    function createMultiSelectQuestion(overrides?: Partial<ActiveQuestion>) {
      return createMockActiveQuestion({
        questions: [
          {
            index: 0,
            question: 'Select your interests',
            header: 'Interests',
            options: [
              { value: 'code', label: 'Coding' },
              { value: 'design', label: 'Design' },
              { value: 'data', label: 'Data Science' },
            ],
            multiSelect: true,
          },
        ],
        ...overrides,
      });
    }

    it('clicking an option toggles it without auto-submitting', () => {
      render(
        <A2UIQuestionSurface activeQuestion={createMultiSelectQuestion()} onSubmit={onSubmit} />,
      );

      // Click an option — should NOT auto-submit
      fireEvent.click(screen.getByText('Coding'));
      expect(onSubmit).not.toHaveBeenCalled();

      // The option should be toggled (checked)
      const codingOption = screen.getByText('Coding').closest('[role="checkbox"]');
      expect(codingOption).toHaveAttribute('aria-checked', 'true');
    });

    it('clicking Submit calls onSubmit with all selected values', () => {
      render(
        <A2UIQuestionSurface activeQuestion={createMultiSelectQuestion()} onSubmit={onSubmit} />,
      );

      // Select two options
      fireEvent.click(screen.getByText('Coding'));
      fireEvent.click(screen.getByText('Data Science'));

      // Click Submit button (rendered by surface-builder; label is "Submit")
      fireEvent.click(screen.getByText('Submit'));

      expect(onSubmit).toHaveBeenCalledTimes(1);
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          requestId: 'req-123',
          selectedValues: ['code', 'data'],
        }),
      );
    });
  });

  // ─── Skip Behavior ─────────────────────────────────────────

  describe('skip behavior', () => {
    it('clicking Skip button calls onSubmit with skipped: true and empty selectedValues', () => {
      render(
        <A2UIQuestionSurface activeQuestion={createMockActiveQuestion()} onSubmit={onSubmit} />,
      );
      fireEvent.click(screen.getByText('Skip'));

      expect(onSubmit).toHaveBeenCalledTimes(1);
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          requestId: 'req-123',
          selectedValues: [],
          skipped: true,
        }),
      );
    });

    it('pressing Escape calls onSubmit with skipped: true', () => {
      render(
        <A2UIQuestionSurface activeQuestion={createMockActiveQuestion()} onSubmit={onSubmit} />,
      );
      // Escape is handled via a global window keydown listener
      fireEvent.keyDown(window, { key: 'Escape' });

      expect(onSubmit).toHaveBeenCalledTimes(1);
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          selectedValues: [],
          skipped: true,
        }),
      );
    });
  });

  // ─── Back Navigation ───────────────────────────────────────
  // REMOVED per the S2 mockup rebuild: there is no rendered Back button.
  // `onBack` remains a prop on A2UIQuestionSurface but has no rendered control.

  // ─── Multi-Question Progress Indicator ─────────────────────
  // REMOVED per the S2 mockup rebuild: the "N of M" / "Question N of M"
  // progress indicator is gone. Submitting advances to the next question.

  // ─── Keyboard Navigation ───────────────────────────────────

  describe('keyboard navigation', () => {
    it('Arrow Down moves focus to the next option', () => {
      render(
        <A2UIQuestionSurface activeQuestion={createMockActiveQuestion()} onSubmit={onSubmit} />,
      );

      // Find the radiogroup container (ChoicePicker)
      const radiogroup = screen.getByRole('radiogroup');

      // Focus the first option
      const options = within(radiogroup).getAllByRole('radio');
      options[0].focus();
      expect(document.activeElement).toBe(options[0]);

      // Arrow Down should move focus to second option
      fireEvent.keyDown(radiogroup, { key: 'ArrowDown' });
      expect(document.activeElement).toBe(options[1]);
    });

    it('Arrow Up moves focus to the previous option', () => {
      render(
        <A2UIQuestionSurface activeQuestion={createMockActiveQuestion()} onSubmit={onSubmit} />,
      );

      const radiogroup = screen.getByRole('radiogroup');
      const options = within(radiogroup).getAllByRole('radio');

      // Focus the third option
      options[2].focus();
      expect(document.activeElement).toBe(options[2]);

      // Arrow Up should move focus to second option
      fireEvent.keyDown(radiogroup, { key: 'ArrowUp' });
      expect(document.activeElement).toBe(options[1]);
    });

    it('Enter on focused option selects it without auto-submitting (single-select)', () => {
      // Enter now only SELECTS the focused option — it does NOT auto-submit.
      // Confirmation is a deliberate Submit click.
      render(
        <A2UIQuestionSurface activeQuestion={createMockActiveQuestion()} onSubmit={onSubmit} />,
      );

      const radiogroup = screen.getByRole('radiogroup');
      const options = within(radiogroup).getAllByRole('radio');

      // Focus the second option (Analyze data, value='analyze')
      options[1].focus();

      // Enter selects it, no submit
      fireEvent.keyDown(radiogroup, { key: 'Enter' });

      expect(onSubmit).not.toHaveBeenCalled();
      expect(options[1].getAttribute('aria-checked')).toBe('true');
    });

    it('Space on focused option selects it without auto-submitting (single-select)', () => {
      render(
        <A2UIQuestionSurface activeQuestion={createMockActiveQuestion()} onSubmit={onSubmit} />,
      );

      const radiogroup = screen.getByRole('radiogroup');
      const options = within(radiogroup).getAllByRole('radio');

      options[2].focus();
      fireEvent.keyDown(radiogroup, { key: ' ' });

      expect(onSubmit).not.toHaveBeenCalled();
      expect(options[2].getAttribute('aria-checked')).toBe('true');
    });

    it('Escape fires skip via keyboard', () => {
      render(
        <A2UIQuestionSurface activeQuestion={createMockActiveQuestion()} onSubmit={onSubmit} />,
      );

      // Escape on the radiogroup should propagate to the ChoicePicker's onAction({name:'skip'})
      const radiogroup = screen.getByRole('radiogroup');
      fireEvent.keyDown(radiogroup, { key: 'Escape' });

      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          selectedValues: [],
          skipped: true,
        }),
      );
    });
  });
});
