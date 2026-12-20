/**
 * A2UIQuestionSurface — Bottom-Anchored Question Card
 *
 * Replaces ChatInput when a question is active. Renders the A2UI surface
 * for the current question, handles actions, and provides keyboard shortcuts.
 *
 * Layout position: between MessageArea and ChatInput (same zone as FloatingPermissionOverlay).
 *
 * Visual target (S2 rebuild, amended 2026-07-03): the prompt is Inter
 * (font-sans), not a serif,
 * and the former double header (outer "agent" pill provenance row + in-card
 * "Question" kicker) is collapsed into ONE in-card kicker:
 * gold dot · "Orion · asking" · {header category}. The card is a surface-bg box
 * with that kicker, the prompt, radio/checkbox option rows, and an actions row —
 * NO giant header, NO "N of M" pagination caption, NO 3-column nav footer.
 */

'use client';

import { useMemo, useCallback, useEffect, useRef } from 'react';
import { motion, AnimatePresence, useReducedMotion, DURATION, EASE } from '@/lib/motion';
import { A2UIRenderer } from '@a2ui-runtime/renderer';
import { stripInlineMarkdown } from '@a2ui-runtime/renderer/inline-markdown';
import { buildQuestionSurface } from '@/lib/a2ui/surface-builder';
import { handleQuestionAction } from '@/lib/a2ui/action-handler';
import type { ActiveQuestion } from '@/machines/streaming/types/question';
import type { QuestionResponse } from '@/components/chat/activity-types';
import type { UserAction } from '@a2ui-runtime/core/types';
import { cn } from '@/lib/utils';
import { isElementHidden } from '@/lib/dom-visibility';

interface A2UIQuestionSurfaceProps {
  activeQuestion: ActiveQuestion;
  onSubmit: (response: QuestionResponse) => Promise<void>;
  onBack?: () => void;
  onNext?: () => void;
  className?: string;
}

export function A2UIQuestionSurface({
  activeQuestion,
  onSubmit,
  onBack,
  className,
}: A2UIQuestionSurfaceProps) {
  const reduce = useReducedMotion();
  const rootRef = useRef<HTMLDivElement>(null);

  const surface = useMemo(
    () => buildQuestionSurface(activeQuestion, activeQuestion.currentIndex),
    [activeQuestion, activeQuestion.currentIndex],
  );

  const handleAction = useCallback(
    (action: UserAction) => {
      handleQuestionAction(action, {
        onConfirm: (selections, customValue) => {
          onSubmit({
            requestId: activeQuestion.requestId,
            selectedValues: selections,
            customValue,
          });
        },
        onSkip: () => {
          onSubmit({
            requestId: activeQuestion.requestId,
            selectedValues: [],
            skipped: true,
          });
        },
        onBack,
      });
    },
    [activeQuestion.requestId, onSubmit, onBack],
  );

  // D5 (PLAN-askuserquestion-v2 1a.3): `/customValue` presence, plumbed out
  // of the renderer via onStateChange. Held in a ref — the Esc guard reads it
  // inside a window listener and per-keystroke re-renders here would be waste.
  const hasTypedContentRef = useRef(false);
  const handleSurfaceState = useCallback((state: Record<string, unknown>) => {
    hasTypedContentRef.current =
      typeof state.customValue === 'string' && state.customValue.trim().length > 0;
  }, []);

  // [TIGER-5 FIX] Only Escape — NO Tab override (breaks accessibility)
  // D5 Esc guard (1a.3): Esc while typing with content = blur only (typed
  // text survives); a second Esc — or Esc with no typed content — skips.
  // Global Esc no longer silently discards a drafted answer.
  useEffect(() => {
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // AppShell keeps the chat surface mounted (display-hidden) while other
      // pages are active — never let an invisible question surface capture
      // Escape (it would silently skip the question from another page).
      if (isElementHidden(rootRef.current)) return;
      const el = document.activeElement;
      const isEditingField =
        el instanceof HTMLElement && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA');
      if (isEditingField && hasTypedContentRef.current) {
        el.blur();
        return;
      }
      handleAction({ name: 'skip' });
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [handleAction]);

  const currentQ = activeQuestion.questions[activeQuestion.currentIndex];

  return (
    <div ref={rootRef} className={cn('px-4 py-4', className)}>
      <AnimatePresence mode="wait">
        <motion.div
          key={`${activeQuestion.requestId}-${activeQuestion.currentIndex}`}
          className="max-w-2xl mx-auto"
          initial={reduce ? false : { opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={reduce ? { opacity: 0 } : { opacity: 0, y: 8 }}
          transition={reduce ? { duration: 0 } : { duration: DURATION.entrance, ease: EASE.luxury }}
        >
          {/* The question card */}
          <div className="bg-orion-surface border border-orion-border shadow-sm px-5 pt-[18px] pb-4">
            {/* Single kicker row (provenance + kicker collapsed, 2026-07-03):
                gold dot · "Orion · asking" · {header category, if any}.
                The former outer "agent" pill row doubled this — removed. */}
            <div className="flex items-center gap-2 mb-3 text-[10px] uppercase tracking-[0.14em] text-orion-fg-muted">
              <span aria-hidden="true" className="w-[5px] h-[5px] bg-orion-gold shrink-0" />
              <span>
                <span className="text-orion-fg font-medium">Orion</span> · asking
              </span>
              {currentQ?.header && (
                <>
                  <span className="text-orion-fg-faint">·</span>
                  <span className="normal-case tracking-[0.04em] font-medium">
                    {stripInlineMarkdown(currentQ.header)}
                  </span>
                </>
              )}
            </div>

            {/* A2UI renderer — Inter prompt, choices, text field, and the
                actions row (Waiting-on-you / N-of-M · Skip · Submit ⏎).
                No keyboard-hints / Prev-Next footer — the mockup has neither;
                submitting advances to the next question. */}
            <A2UIRenderer
              surface={surface}
              onAction={handleAction}
              onStateChange={handleSurfaceState}
              className="space-y-3.5"
            />
          </div>
        </motion.div>
      </AnimatePresence>
    </div>
  );
}
