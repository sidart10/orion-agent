/**
 * <AnswerProse /> (ISS-20260419-022 / S-8 T3)
 *
 * Renders the archive's answer body as editorial prose (Inter 16.5px,
 * line-height 1.65) with inline superscript citation markers that scroll
 * to their matching footnote when clicked.
 *
 * Design rules
 * ------------
 *   - No italics. No bullets. No bold inside the prose.
 *   - Superscripts are <button>s (keyboard-accessible) colored with
 *     orion-gold at 0.7em, vertical-align super.
 *   - Paragraphs split on double-newline; single-newline preserved as
 *     soft break within a paragraph.
 *
 * The scroll-target id is `fn-{N}`, matched by <CitationFootnotes />.
 */

"use client";

import type { JSX } from "react";

export interface AnswerProseProps {
  /** The raw answer body from askArchive (not the Sources list). */
  answer: string;
  /** Called when a superscript marker is clicked. Consumer handles scroll. */
  onCitationClick?: (index: number) => void;
}

// Unicode superscripts we recognize. Index 0 unused.
const SUPERSCRIPTS = ["", "¹", "²", "³", "⁴", "⁵", "⁶", "⁷", "⁸", "⁹"] as const;
const SUPERSCRIPT_SET = new Set<string>(SUPERSCRIPTS.slice(1));

function superscriptToIndex(ch: string): number {
  const i = SUPERSCRIPTS.indexOf(ch as (typeof SUPERSCRIPTS)[number]);
  return i > 0 ? i : 0;
}

/** Split a paragraph on superscript markers, emitting text + button nodes. */
function renderParagraph(
  paragraph: string,
  paraIdx: number,
  onClick?: (index: number) => void,
): JSX.Element {
  const parts: Array<JSX.Element | string> = [];
  let buffer = "";
  let partKey = 0;

  const flush = () => {
    if (buffer.length > 0) {
      parts.push(buffer);
      buffer = "";
    }
  };

  for (const ch of paragraph) {
    if (SUPERSCRIPT_SET.has(ch)) {
      flush();
      const idx = superscriptToIndex(ch);
      const key = `sup-${paraIdx}-${partKey++}`;
      parts.push(
        <button
          key={key}
          type="button"
          data-testid={`citation-marker-${idx}`}
          data-citation-index={idx}
          onClick={() => {
            if (onClick) {
              onClick(idx);
            } else if (typeof document !== "undefined") {
              const target = document.getElementById(`fn-${idx}`);
              if (target) {
                target.scrollIntoView({ behavior: "smooth", block: "center" });
              }
            }
          }}
          className="text-orion-gold hover:underline decoration-orion-gold/40 underline-offset-2 align-super text-[0.7em] font-semibold leading-none px-[1px] cursor-pointer"
          aria-label={`Citation ${idx}`}
        >
          {ch}
        </button>,
      );
    } else {
      buffer += ch;
    }
  }
  flush();

  return (
    <p
      key={`p-${paraIdx}`}
      data-testid={`answer-paragraph-${paraIdx}`}
      className="text-[16.5px] leading-[1.65] text-orion-fg mb-[1.35em] last:mb-0"
    >
      {parts.map((part, i) =>
        typeof part === "string" ? <span key={i}>{part}</span> : part,
      )}
    </p>
  );
}

export function AnswerProse({
  answer,
  onCitationClick,
}: AnswerProseProps): JSX.Element {
  const paragraphs = answer
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);

  return (
    <div data-testid="answer-prose" className="answer-prose">
      {paragraphs.map((p, i) => renderParagraph(p, i, onCitationClick))}
    </div>
  );
}
