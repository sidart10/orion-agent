/**
 * <AskArchive /> — Ask-the-Archive page shell (ISS-20260419-022 / S-8 T2+T8).
 *
 * Editorial centered-column layout (max-width 720px).
 *
 * Composition:
 *   - Breadcrumb + Cardo H1 "Ask the Archive" + caption
 *   - Question input with gold Ask button (or Cmd+Enter)
 *   - On answer:
 *       * Answer header ("The archive replies" + provenance counts)
 *       * <AnswerProse /> (archive-voice prose with superscript citations)
 *       * <CitationFootnotes /> (numbered Sources list)
 *       * Accept seams: Pin · Regenerate · Report as wrong + 72h hint
 *
 * Design rules (LOCKED):
 *   - Cardo only on the H1.
 *   - No italics anywhere.
 *   - One gold action per view → the Ask button.
 *   - Tokens only — no raw Tailwind colors, no dark: variants.
 */

"use client";

import type { FormEvent, JSX, KeyboardEvent } from "react";
import { useCallback, useState } from "react";

import {
  askArchive as defaultAskArchive,
  pinArchiveAnswer as defaultPinArchiveAnswer,
  reportArchiveAnswer as defaultReportArchiveAnswer,
  type AskArchiveOptions,
  type AskArchiveResult,
} from "@/lib/memory/askArchive";
import { cn } from "@/lib/utils";

import { AnswerProse } from "./AnswerProse";
import { CitationFootnotes } from "./CitationFootnotes";

// ─────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────

export interface AskArchiveProps {
  /** Pre-fill the question input. Defaults to the mockup example. */
  initialQuery?: string;
  /** Override askArchive for tests. */
  ask?: (
    query: string,
    options?: AskArchiveOptions,
  ) => Promise<AskArchiveResult>;
  /** Override pin for tests. */
  pin?: (query: string, result: AskArchiveResult) => Promise<string>;
  /** Override report for tests. */
  report?: (
    query: string,
    result: AskArchiveResult,
    reason?: string,
  ) => Promise<string>;
}

type AskState =
  | { kind: "idle" }
  | { kind: "loading"; query: string }
  | { kind: "ready"; query: string; result: AskArchiveResult; pinned: boolean }
  | { kind: "error"; query: string; message: string };

// ─────────────────────────────────────────────────────────────────────────
// Component
// ─────────────────────────────────────────────────────────────────────────

const EXAMPLE_QUERY = "What shifted about the Acme launch between Q1 and Q3?";

export function AskArchive({
  initialQuery = EXAMPLE_QUERY,
  ask = defaultAskArchive,
  pin = defaultPinArchiveAnswer,
  report = defaultReportArchiveAnswer,
}: AskArchiveProps = {}): JSX.Element {
  const [input, setInput] = useState(initialQuery);
  const [state, setState] = useState<AskState>({ kind: "idle" });

  const run = useCallback(
    async (query: string, options: AskArchiveOptions = {}) => {
      const trimmed = query.trim();
      if (!trimmed) return;
      setState({ kind: "loading", query: trimmed });
      try {
        const result = await ask(trimmed, options);
        setState({ kind: "ready", query: trimmed, result, pinned: false });
      } catch (err) {
        setState({
          kind: "error",
          query: trimmed,
          message:
            err instanceof Error && err.message
              ? err.message
              : "The archive is quiet right now. Try again in a moment.",
        });
      }
    },
    [ask],
  );

  const handleSubmit = useCallback(
    (e: FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      void run(input);
    },
    [input, run],
  );

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLInputElement>) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        void run(input);
      }
    },
    [input, run],
  );

  const handleRegenerate = useCallback(() => {
    if (state.kind !== "ready") return;
    void run(state.query, { forceRefresh: true });
  }, [run, state]);

  const handlePin = useCallback(async () => {
    if (state.kind !== "ready" || state.pinned) return;
    try {
      await pin(state.query, state.result);
      setState({ ...state, pinned: true });
    } catch {
      // silent on pin failure — the answer stays visible, user can retry.
    }
  }, [pin, state]);

  const handleReport = useCallback(async () => {
    if (state.kind !== "ready") return;
    try {
      await report(state.query, state.result);
    } catch {
      // swallow — feedback is best-effort.
    }
  }, [report, state]);

  return (
    <section
      data-testid="ask-archive"
      aria-label="Ask the Archive"
      className="relative flex flex-col w-full min-h-full bg-orion-bg overflow-auto"
    >
      <div className="max-w-[720px] mx-auto px-[48px] pt-[64px] pb-[140px] w-full">
        {/* Breadcrumb */}
        <nav
          aria-label="Breadcrumb"
          className="flex items-center gap-2 text-[11px] text-orion-fg-faint mb-[32px]"
        >
          <span>Memory</span>
          <span className="text-orion-fg-faint">›</span>
          <span className="text-orion-fg-muted">Ask the archive</span>
        </nav>

        {/* Page H1 — the ONLY Cardo element on this page */}
        <h1
          data-testid="ask-archive-title"
          className={cn(
            "font-serif text-[44px] leading-[1.08] font-normal text-orion-fg tracking-tight mb-[14px]",
          )}
        >
          Ask the Archive
        </h1>
        <p className="text-[14.5px] leading-[1.6] text-orion-fg-muted mb-[44px]">
          Ask a question. Your archive answers in its own voice, with citations.
        </p>

        {/* Question input */}
        <form
          data-testid="ask-form"
          onSubmit={handleSubmit}
          className="flex items-stretch gap-[12px] mb-[56px]"
        >
          <div className="flex-1 relative">
            <input
              data-testid="ask-input"
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="What did I decide about…"
              aria-label="Question"
              className={cn(
                "w-full text-[18px] leading-[1.4] text-orion-fg",
                "bg-orion-bg-secondary border border-orion-border px-[18px] py-[16px]",
                "outline-hidden transition-colors",
                "focus:border-orion-gold placeholder:text-orion-fg-faint",
              )}
            />
          </div>
          <button
            type="submit"
            data-testid="ask-submit"
            disabled={state.kind === "loading" || input.trim().length === 0}
            className={cn(
              "px-[28px] bg-orion-gold text-[#1A1A1A] border-none cursor-pointer",
              "text-[14px] font-semibold tracking-[0.02em]",
              "inline-flex items-center gap-[8px]",
              "hover:bg-orion-gold/90 disabled:opacity-50 disabled:cursor-not-allowed",
            )}
          >
            {state.kind === "loading" ? "Asking…" : "Ask"}
            <svg
              viewBox="0 0 14 14"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.8}
              className="w-[14px] h-[14px]"
              aria-hidden="true"
            >
              <path d="M3 7H11M11 7L7 3M11 7L7 11" />
            </svg>
          </button>
        </form>

        {/* States */}
        {state.kind === "loading" && (
          <div
            data-testid="ask-loading"
            role="status"
            className="text-[13.5px] text-orion-fg-muted"
          >
            Reading your archive…
          </div>
        )}

        {state.kind === "error" && (
          <div
            data-testid="ask-error"
            role="alert"
            className="bg-orion-error/10 border border-orion-error/30 px-4 py-3"
          >
            <p className="text-sm text-orion-error">{state.message}</p>
          </div>
        )}

        {state.kind === "ready" && (
          <div data-testid="ask-answer-block" className="relative">
            {/* Answer header */}
            <div className="flex items-center justify-between mb-[20px] gap-[14px]">
              <span
                data-testid="answer-label"
                className="text-[10px] font-semibold uppercase tracking-[0.18em] text-orion-fg-faint"
              >
                The archive replies
              </span>
              <span
                data-testid="answer-provenance"
                className="text-[11px] text-orion-fg-muted inline-flex items-center gap-[8px]"
              >
                <span className="tabular-nums">
                  {state.result.citations.length}{" "}
                  {state.result.citations.length === 1
                    ? "citation"
                    : "citations"}
                </span>
                <span className="w-[3px] h-[3px] bg-orion-fg-faint" />
                <span className="tabular-nums">
                  {state.result.chunksRetrieved} chunks retrieved
                </span>
                {state.result.fromCache && (
                  <>
                    <span className="w-[3px] h-[3px] bg-orion-fg-faint" />
                    <span>cached</span>
                  </>
                )}
              </span>
            </div>

            {/* Answer prose */}
            <AnswerProse answer={state.result.answer} />

            {/* Citations apparatus */}
            <CitationFootnotes citations={state.result.citations} />

            {/* Accept seam (AI-WITH-You) — Pin / Regenerate / Report */}
            <div
              data-testid="accept-seam"
              className="flex items-center gap-[28px] mt-[48px] pt-[22px] border-t border-orion-border text-[12.5px]"
            >
              <button
                type="button"
                data-testid="pin-answer"
                onClick={handlePin}
                disabled={state.pinned}
                className={cn(
                  "text-orion-fg-muted hover:text-orion-fg",
                  "border-b border-transparent hover:border-orion-fg-muted pb-[1px]",
                  "transition-colors cursor-pointer disabled:cursor-default",
                  state.pinned && "text-orion-gold",
                )}
              >
                {state.pinned ? "Pinned" : "Pin answer"}
              </button>
              <button
                type="button"
                data-testid="regenerate-answer"
                onClick={handleRegenerate}
                className={cn(
                  "text-orion-fg-muted hover:text-orion-fg",
                  "border-b border-transparent hover:border-orion-fg-muted pb-[1px]",
                  "transition-colors cursor-pointer",
                )}
              >
                Regenerate
              </button>
              <button
                type="button"
                data-testid="report-answer"
                onClick={handleReport}
                className={cn(
                  "text-orion-fg-muted hover:text-orion-fg",
                  "border-b border-transparent hover:border-orion-fg-muted pb-[1px]",
                  "transition-colors cursor-pointer",
                )}
              >
                Report as wrong
              </button>
              <span className="flex-1" />
              <span
                data-testid="expiry-hint"
                className="text-[11px] text-orion-fg-faint"
              >
                {state.pinned
                  ? "Pinned to memory."
                  : "Unpinned answers expire in 72 hours."}
              </span>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
