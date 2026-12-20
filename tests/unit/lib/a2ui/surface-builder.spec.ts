/**
 * Tests for buildQuestionSurface — converts ActiveQuestion to A2UI SurfaceUpdate.
 *
 * Follows TDD: these tests are written BEFORE the implementation.
 */
import { describe, it, expect } from 'vitest';
import { buildQuestionSurface } from '@/lib/a2ui/surface-builder';
import type { ActiveQuestion } from '@/machines/streaming/types/question';
import { SurfaceUpdateSchema } from '@a2ui-runtime/core/types';
import type { SurfaceUpdate, SurfaceComponent } from '@a2ui-runtime/core/types';

// ─── Fixtures ───────────────────────────────────────────────

function makeQuestion(overrides: Partial<ActiveQuestion> = {}): ActiveQuestion {
  return {
    requestId: 'req-001',
    conversationId: 'conv-001',
    questions: [
      {
        index: 0,
        question: 'What framework do you prefer?',
        header: 'Framework Choice',
        options: [
          { value: 'react', label: 'React', description: 'A JS library for UIs' },
          { value: 'vue', label: 'Vue' },
          { value: 'svelte', label: 'Svelte' },
        ],
        multiSelect: false,
      },
    ],
    currentIndex: 0,
    answers: {},
    status: 'pending',
    ...overrides,
  };
}

function makeMultiQuestion(): ActiveQuestion {
  return {
    requestId: 'req-002',
    conversationId: 'conv-002',
    questions: [
      {
        index: 0,
        question: 'Pick colors',
        header: 'Color Selection',
        options: [
          { value: 'red', label: 'Red' },
          { value: 'blue', label: 'Blue' },
          { value: 'green', label: 'Green' },
        ],
        multiSelect: true,
      },
    ],
    currentIndex: 0,
    answers: {},
    status: 'pending',
  };
}

function makeMultiPageQuestion(): ActiveQuestion {
  return {
    requestId: 'req-003',
    conversationId: 'conv-003',
    questions: [
      {
        index: 0,
        question: 'First question?',
        header: 'Step 1',
        options: [{ value: 'a', label: 'A' }],
        multiSelect: false,
      },
      {
        index: 1,
        question: 'Second question?',
        header: 'Step 2',
        options: [{ value: 'b', label: 'B' }],
        multiSelect: false,
      },
      {
        index: 2,
        question: 'Third question?',
        header: '',
        options: [{ value: 'c', label: 'C' }],
        multiSelect: false,
      },
    ],
    currentIndex: 0,
    answers: {},
    status: 'pending',
  };
}

// ─── Helper: extract component by ID ────────────────────────

function findById(surface: SurfaceUpdate, id: string): SurfaceComponent | undefined {
  return surface.components.find((c) => c.id === id);
}

// ─── Tests ──────────────────────────────────────────────────

describe('buildQuestionSurface', () => {
  describe('basic structure', () => {
    it('returns a valid SurfaceUpdate per Zod schema', () => {
      const surface = buildQuestionSurface(makeQuestion(), 0);
      const result = SurfaceUpdateSchema.safeParse(surface);
      expect(result.success).toBe(true);
    });

    it('sets surfaceId from requestId and questionIndex', () => {
      const surface = buildQuestionSurface(makeQuestion(), 0);
      expect(surface.surfaceId).toBe('question-req-001-0');
    });

    it('sets displayMode to anchor', () => {
      const surface = buildQuestionSurface(makeQuestion(), 0);
      expect(surface.displayMode).toBe('anchor');
    });

    it('includes initialState with empty selections and customValue', () => {
      const surface = buildQuestionSurface(makeQuestion(), 0);
      expect(surface.initialState).toEqual({ selections: [], customValue: '' });
    });
  });

  describe('single-select question (multiSelect: false)', () => {
    it('does NOT include a pagination component (removed per S2 mockup rebuild)', () => {
      // The "Question N of M" caption was removed — it produced the "2APPROACH"
      // collision and is absent from the mockup. Pagination is never emitted now.
      const surface = buildQuestionSurface(makeQuestion(), 0);
      expect(findById(surface, 'pagination')).toBeUndefined();
    });

    it('does NOT include a header text component (removed per S2 mockup rebuild)', () => {
      // The giant gold-uppercase header caption was removed — the card kicker
      // carries agent identity instead. `header` is never emitted as a surface
      // component (it stays on the data model for QuestionItemV3).
      const surface = buildQuestionSurface(makeQuestion(), 0);
      expect(findById(surface, 'header')).toBeUndefined();
    });

    it('includes question text component', () => {
      const surface = buildQuestionSurface(makeQuestion(), 0);
      const questionText = findById(surface, 'question-text');
      expect(questionText).toBeDefined();
      expect(questionText!.component).toEqual({
        Text: {
          text: { literalString: 'What framework do you prefer?' },
          variant: 'body',
        },
      });
    });

    it('includes ChoicePicker with mapped options and maxAllowedSelections=1', () => {
      const surface = buildQuestionSurface(makeQuestion(), 0);
      const picker = findById(surface, 'options');
      expect(picker).toBeDefined();
      expect(picker!.component).toEqual({
        ChoicePicker: {
          options: [
            { value: 'react', label: 'React', description: 'A JS library for UIs' },
            { value: 'vue', label: 'Vue' },
            { value: 'svelte', label: 'Svelte' },
          ],
          selections: { path: '/selections' },
          maxAllowedSelections: 1,
        },
      });
    });

    it('includes TextField for custom input', () => {
      const surface = buildQuestionSurface(makeQuestion(), 0);
      const textField = findById(surface, 'custom-input');
      expect(textField).toBeDefined();
      expect(textField!.component).toEqual({
        TextField: {
          label: { literalString: 'Something else' },
          text: { path: '/customValue' },
        },
      });
    });

    it('includes a Submit (confirm) button for single-select', () => {
      // Single-select no longer auto-fires on option click — the surface always
      // emits a deliberate Submit button (AI-WITH-YOU gate: the gold action is
      // the user's last move). Label is "Submit" for both single- and multi-select.
      const surface = buildQuestionSurface(makeQuestion(), 0);
      const confirmBtn = findById(surface, 'confirm-btn');
      expect(confirmBtn).toBeDefined();
      expect(confirmBtn!.component).toEqual({
        Button: {
          label: { literalString: 'Submit' },
          variant: 'primary',
          action: {
            event: {
              name: 'confirm',
              context: {
                selections: { path: '/selections' },
                customValue: { path: '/customValue' },
              },
            },
          },
        },
      });
    });

    it('includes skip button', () => {
      const surface = buildQuestionSurface(makeQuestion(), 0);
      const skipBtn = findById(surface, 'skip-btn');
      expect(skipBtn).toBeDefined();
      expect(skipBtn!.component).toEqual({
        Button: {
          label: { literalString: 'Skip' },
          variant: 'secondary',
          action: { event: { name: 'skip' } },
        },
      });
    });
  });

  describe('multi-select question (multiSelect: true)', () => {
    it('does NOT set maxAllowedSelections on ChoicePicker', () => {
      const surface = buildQuestionSurface(makeMultiQuestion(), 0);
      const picker = findById(surface, 'options');
      expect(picker).toBeDefined();
      const choicePicker = (picker!.component as { ChoicePicker: Record<string, unknown> })
        .ChoicePicker;
      expect(choicePicker.maxAllowedSelections).toBeUndefined();
    });

    it('includes a confirm button with selections in context', () => {
      const surface = buildQuestionSurface(makeMultiQuestion(), 0);
      const confirmBtn = findById(surface, 'confirm-btn');
      expect(confirmBtn).toBeDefined();
      expect(confirmBtn!.component).toEqual({
        Button: {
          label: { literalString: 'Submit' },
          variant: 'primary',
          action: {
            event: {
              name: 'confirm',
              context: {
                selections: { path: '/selections' },
                customValue: { path: '/customValue' },
              },
            },
          },
        },
      });
    });
  });

  describe('multi-page question flow', () => {
    it('does NOT emit a pagination caption for page 1 of 3 (removed per S2 rebuild)', () => {
      const surface = buildQuestionSurface(makeMultiPageQuestion(), 0);
      expect(findById(surface, 'pagination')).toBeUndefined();
    });

    it('does NOT emit a pagination caption for page 2 of 3 (removed per S2 rebuild)', () => {
      const surface = buildQuestionSurface(makeMultiPageQuestion(), 1);
      expect(findById(surface, 'pagination')).toBeUndefined();
    });

    it('uses the correct question text for each page index', () => {
      const q = makeMultiPageQuestion();
      const s0 = buildQuestionSurface(q, 0);
      const s1 = buildQuestionSurface(q, 1);
      const s2 = buildQuestionSurface(q, 2);

      const getText = (s: SurfaceUpdate) => {
        const comp = findById(s, 'question-text')!.component as {
          Text: { text: { literalString: string } };
        };
        return comp.Text.text.literalString;
      };

      expect(getText(s0)).toBe('First question?');
      expect(getText(s1)).toBe('Second question?');
      expect(getText(s2)).toBe('Third question?');
    });

    it('never emits a header component regardless of header string (removed per S2 rebuild)', () => {
      const withHeader = buildQuestionSurface(makeMultiPageQuestion(), 0); // index 0 has a non-empty header
      const emptyHeader = buildQuestionSurface(makeMultiPageQuestion(), 2); // index 2 has empty header
      expect(findById(withHeader, 'header')).toBeUndefined();
      expect(findById(emptyHeader, 'header')).toBeUndefined();
    });

    it('sets distinct surfaceId per page', () => {
      const q = makeMultiPageQuestion();
      const s0 = buildQuestionSurface(q, 0);
      const s1 = buildQuestionSurface(q, 1);
      expect(s0.surfaceId).toBe('question-req-003-0');
      expect(s1.surfaceId).toBe('question-req-003-1');
    });
  });

  describe('component ordering', () => {
    it('orders components: question-text, options, custom-input, confirm-btn, skip-btn (single-select, multi-page — no pagination/header)', () => {
      // confirm-btn (Submit) is now emitted for single-select too, placed right
      // before skip-btn.
      const surface = buildQuestionSurface(makeMultiPageQuestion(), 0);
      const ids = surface.components.map((c) => c.id);
      expect(ids).toEqual(['question-text', 'options', 'custom-input', 'confirm-btn', 'skip-btn']);
    });

    it('orders components: question-text, options, custom-input, confirm-btn, skip-btn (single-select, single-page — no header)', () => {
      const surface = buildQuestionSurface(makeQuestion(), 0);
      const ids = surface.components.map((c) => c.id);
      expect(ids).toEqual(['question-text', 'options', 'custom-input', 'confirm-btn', 'skip-btn']);
    });

    it('orders components with confirm-btn before skip-btn for multi-select (no header)', () => {
      const surface = buildQuestionSurface(makeMultiQuestion(), 0);
      const ids = surface.components.map((c) => c.id);
      expect(ids).toEqual(['question-text', 'options', 'custom-input', 'confirm-btn', 'skip-btn']);
    });
  });

  describe('edge cases', () => {
    it('zero options → fallback choice surface instead of free-text-only', () => {
      const q = makeQuestion({
        questions: [
          {
            index: 0,
            question: 'What is your name?',
            header: '',
            options: [],
            multiSelect: false,
          },
        ],
      });
      const surface = buildQuestionSurface(q, 0);
      const result = SurfaceUpdateSchema.safeParse(surface);
      expect(result.success).toBe(true);

      const picker = findById(surface, 'options');
      expect(picker).toBeDefined();
      const choicePicker = (
        picker!.component as {
          ChoicePicker: { options: Array<{ value: string; label: string }> };
        }
      ).ChoicePicker;
      expect(choicePicker.options).toEqual([
        {
          value: 'retry_with_options',
          label: 'Ask again with choices',
          description: 'Orion should re-ask this as a proper multiple-choice question.',
        },
        {
          value: 'skip_question',
          label: 'Skip this question',
          description: 'Continue without answering this malformed question.',
        },
      ]);
      const textField = findById(surface, 'custom-input');
      expect(textField).toBeDefined();
      const tf = (textField!.component as { TextField: { label: { literalString: string } } })
        .TextField;
      expect(tf.label.literalString).toBe('Something else');
    });

    it('preserves option descriptions when present', () => {
      const surface = buildQuestionSurface(makeQuestion(), 0);
      const picker = findById(surface, 'options');
      const choicePicker = (
        picker!.component as { ChoicePicker: { options: Array<{ description?: string }> } }
      ).ChoicePicker;
      expect(choicePicker.options[0].description).toBe('A JS library for UIs');
      expect(choicePicker.options[1].description).toBeUndefined();
    });

    it('all component IDs are unique', () => {
      const surface = buildQuestionSurface(makeMultiPageQuestion(), 0);
      const ids = surface.components.map((c) => c.id);
      expect(new Set(ids).size).toBe(ids.length);
    });
  });
});
