/**
 * A2UI ChoicePicker Component
 *
 * Replaces both RadioGroup (single-select) and Checkbox group (multi-select).
 * Single-select (maxAllowedSelections === 1) replaces the selection on click;
 * confirmation is an explicit Submit.
 * Multi-select (no max or max > 1) toggles without auto-submit.
 *
 * Keyboard: ArrowUp/Down for focus, Enter or Space to select. Escape is owned
 * by the window-level guard in A2UIQuestionSurface.
 */
import { useRef, useCallback } from 'react';
import { Check } from 'lucide-react';
import type { ComponentRendererProps } from '@a2ui-runtime/core/types';
import { getComponentProps } from '@a2ui-runtime/core/types';
import type { ChoiceOption, DataBinding } from '@a2ui-runtime/core/types';
import { a2uiRegistry } from '@a2ui-runtime/core/registry';
import { renderInlineMarkdown } from '@a2ui-runtime/renderer/inline-markdown';
import { cn } from '@/lib/utils';

interface ChoicePickerProps {
  options: ChoiceOption[];
  selections: DataBinding;
  maxAllowedSelections?: number;
}

/** Read selections array from state at the given path */
function getSelectionsFromState(state: Record<string, unknown>, path: string): string[] {
  if (!path.startsWith('/')) return [];
  const parts = path.slice(1).split('/');
  let current: unknown = state;
  for (const part of parts) {
    if (current == null || typeof current !== 'object') return [];
    current = (current as Record<string, unknown>)[part];
  }
  return Array.isArray(current) ? (current as string[]) : [];
}

function A2UIChoicePicker({ component, state, setState }: ComponentRendererProps) {
  const props = getComponentProps<ChoicePickerProps>(component.component);
  const containerRef = useRef<HTMLDivElement>(null);

  const isSingleSelect = props.maxAllowedSelections === 1;
  const selectionsPath = props.selections.path;
  const selections = getSelectionsFromState(state, selectionsPath);

  const handleOptionClick = useCallback(
    (value: string) => {
      if (isSingleSelect) {
        // Single-select: select only (replace). Confirmation is a deliberate
        // Submit click (mockup + AI-WITH-YOU) — no auto-fire on selection.
        setState(selectionsPath, [value]);
      } else {
        // Multi-select: toggle
        const next = selections.includes(value)
          ? selections.filter((v) => v !== value)
          : [...selections, value];
        setState(selectionsPath, next);
      }
    },
    [isSingleSelect, selections, selectionsPath, setState],
  );

  // D5 (PLAN-askuserquestion-v2 1a.3): the former component-level Escape
  // branch here was a DUPLICATE of the window-level Esc guard in
  // A2UIQuestionSurface — one press fired skip twice when focus was inside
  // the picker. The window guard (blur-first with typed content) is the
  // single Esc owner now.
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      const container = containerRef.current;
      if (!container) return;

      const options = container.querySelectorAll<HTMLElement>('[data-option-index]');
      const focusedIndex = Array.from(options).findIndex((el) => el === document.activeElement);

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        const next = focusedIndex < options.length - 1 ? focusedIndex + 1 : 0;
        options[next]?.focus();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        const prev = focusedIndex > 0 ? focusedIndex - 1 : options.length - 1;
        options[prev]?.focus();
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (focusedIndex >= 0 && focusedIndex < props.options.length) {
          handleOptionClick(props.options[focusedIndex].value);
        }
      }
    },
    [props.options, handleOptionClick],
  );

  const role = isSingleSelect ? 'radiogroup' : 'group';
  const itemRole = isSingleSelect ? 'radio' : 'checkbox';

  return (
    <div
      ref={containerRef}
      role={role}
      onKeyDown={handleKeyDown}
      tabIndex={-1}
      className="flex flex-col gap-1"
    >
      {props.options.map((option, index) => {
        const isSelected = selections.includes(option.value);

        return (
          <div
            key={option.value}
            role={itemRole}
            aria-checked={isSelected}
            data-option-index={index}
            tabIndex={0}
            onClick={() => handleOptionClick(option.value)}
            className={cn(
              'group flex items-start gap-2.5 px-3 py-2.5 cursor-pointer transition-colors duration-100 border',
              'focus:outline-hidden focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orion-gold',
              isSelected
                ? 'border-orion-gold bg-orion-gold/[0.06]'
                : 'border-transparent hover:bg-orion-bg-tertiary',
            )}
          >
            {/* Radio (single-select) / checkbox (multi-select) glyph.
                14px box that FILLS solid gold when selected, with a DARK
                (#1A1A1A) center dot (radio) or checkmark (checkbox). */}
            <span
              data-testid="choice-indicator"
              aria-hidden="true"
              className={cn(
                'relative shrink-0 mt-px w-[14px] h-[14px] flex items-center justify-center',
                'border-[1.5px] bg-orion-bg transition-[border-color,background] duration-100',
                isSingleSelect ? 'rounded-dot' : 'rounded-4',
                isSelected
                  ? 'border-orion-gold bg-orion-gold'
                  : 'border-orion-fg-faint group-hover:border-orion-fg-muted',
              )}
            >
              {isSelected &&
                (isSingleSelect ? (
                  <span className="w-[5px] h-[5px] rounded-dot bg-[#1A1A1A]" />
                ) : (
                  <Check className="w-3 h-3 text-[#1A1A1A]" strokeWidth={3} />
                ))}
            </span>

            {/* Label: primary 13px (single weight) + hint 11px muted */}
            <span className="flex flex-col gap-0.5 min-w-0 flex-1">
              <span className="text-[13px] text-orion-fg leading-snug">
                {renderInlineMarkdown(option.label)}
              </span>
              {option.description && (
                <span className="text-[11px] text-orion-fg-muted leading-snug">
                  {renderInlineMarkdown(option.description)}
                </span>
              )}
            </span>
          </div>
        );
      })}
    </div>
  );
}

a2uiRegistry.register('ChoicePicker', A2UIChoicePicker);
