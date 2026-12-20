/**
 * A2UI Surface Builder
 *
 * Converts ActiveQuestion (from XState streaming context) into an A2UI SurfaceUpdate.
 * This is the bridge from Orion's AskUserQuestion data model to the A2UI rendering protocol.
 */
import type { ActiveQuestion } from '@/machines/streaming/types/question';
import type { SurfaceUpdate, SurfaceComponent } from '@a2ui-runtime/core/types';

/**
 * Build an A2UI SurfaceUpdate from an ActiveQuestion at a given question index.
 *
 * @param question - The ActiveQuestion from XState context
 * @param questionIndex - Which question in the array to render (0-based)
 * @returns A SurfaceUpdate ready for the A2UI renderer
 */
export function buildQuestionSurface(
  question: ActiveQuestion,
  questionIndex: number,
): SurfaceUpdate {
  const currentQ = question.questions[questionIndex];

  const components: SurfaceComponent[] = [];

  // NOTE (S2 mockup rebuild): the pagination ("Question N of M") and header
  // ("APPROACH") caption pushes were REMOVED here. They produced two stacked
  // gold-uppercase captions that visually abutted into the "2APPROACH" artifact.
  // The mockup has neither a giant header nor an N-of-M caption — the card's
  // tiny kicker (rendered in A2UIQuestionSurface) carries agent identity, and
  // multi-question progress (if any) lives in the actions-row left label.
  // `currentQ.header` is still preserved on the data model for QuestionItemV3.

  // Question text (always)
  components.push({
    id: 'question-text',
    component: {
      Text: {
        text: { literalString: currentQ.question },
        variant: 'body',
      },
    },
  });

  const options =
    currentQ.options.length >= 2
      ? currentQ.options
      : [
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
        ];

  const choicePickerProps: Record<string, unknown> = {
    options: options.map((opt) => {
      const mapped: { value: string; label: string; description?: string } = {
        value: opt.value,
        label: opt.label,
      };
      if (opt.description !== undefined) {
        mapped.description = opt.description;
      }
      return mapped;
    }),
    selections: { path: '/selections' },
  };

  // Only constrain selections for single-select
  if (!currentQ.multiSelect) {
    choicePickerProps.maxAllowedSelections = 1;
  }

  components.push({
    id: 'options',
    component: {
      ChoicePicker: choicePickerProps,
    } as SurfaceComponent['component'],
  });

  // Custom input text field (always; optional "Something else" path)
  components.push({
    id: 'custom-input',
    component: {
      TextField: {
        label: {
          literalString: 'Something else',
        },
        text: { path: '/customValue' },
      },
    },
  });

  // Submit button (always). Single-select no longer auto-fires on click —
  // the user confirms with a deliberate Submit, matching the mockup and the
  // AI-WITH-YOU gate (the gold action is the user's last move).
  components.push({
    id: 'confirm-btn',
    component: {
      Button: {
        label: { literalString: 'Submit' },
        variant: 'primary',
        action: {
          event: {
            name: 'confirm',
            context: { selections: { path: '/selections' }, customValue: { path: '/customValue' } },
          },
        },
      },
    },
  });

  // Skip button (always)
  components.push({
    id: 'skip-btn',
    component: {
      Button: {
        label: { literalString: 'Skip' },
        variant: 'secondary',
        action: { event: { name: 'skip' } },
      },
    },
  });

  return {
    surfaceId: `question-${question.requestId}-${questionIndex}`,
    components,
    initialState: { selections: [], customValue: '' },
    displayMode: 'anchor',
  };
}
