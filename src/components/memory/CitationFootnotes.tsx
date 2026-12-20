/**
 * <CitationFootnotes /> (ISS-20260419-022 / S-8 T4)
 *
 * Renders the numbered source apparatus below an archive answer.
 * Each footnote: entity name (underline-on-hover link), 1-line excerpt in
 * plain Inter (NOT italic, straight quotes), timestamp in tabular-nums.
 *
 * Scroll target: `id="fn-{N}"` — matched by <AnswerProse /> superscripts.
 *
 * Design rules
 * ------------
 *   - No italics anywhere.
 *   - Straight quotes only.
 *   - Entity name is a link (dispatches `orion:navigate-entity` custom
 *     event with the chunk's entity id parsed as `<paraType>:<id>`).
 */

"use client";

import type { JSX } from "react";

import type { Citation } from "@/lib/memory/askArchive";

export interface CitationFootnotesProps {
  citations: Citation[];
  /** Override the navigate behaviour for tests. */
  onNavigate?: (chunkId: string) => void;
}

function parseEntityId(
  chunkId: string,
): { paraType: string; id: string } | null {
  if (!chunkId) return null;
  // memory_chunks ids are opaque ("mem_abc123"). Only dispatch when we
  // have a true <paraType>:<id> key.
  const sep = chunkId.indexOf(":");
  if (sep <= 0) return null;
  const paraType = chunkId.slice(0, sep);
  const id = chunkId.slice(sep + 1);
  if (!paraType || !id) return null;
  return { paraType, id };
}

export function CitationFootnotes({
  citations,
  onNavigate,
}: CitationFootnotesProps): JSX.Element | null {
  if (citations.length === 0) return null;

  const handleNavigate = (chunkId: string) => {
    if (onNavigate) {
      onNavigate(chunkId);
      return;
    }
    if (typeof window === "undefined") return;
    const parsed = parseEntityId(chunkId);
    if (parsed) {
      window.dispatchEvent(
        new CustomEvent("orion:navigate-entity", {
          detail: parsed,
        }),
      );
    }
  };

  return (
    <section
      data-testid="citation-footnotes"
      aria-label="Sources"
      className="mt-[56px]"
    >
      <div className="h-px bg-orion-border mb-[28px]" />
      <div
        data-testid="sources-label"
        className="text-[10px] font-semibold uppercase tracking-[0.22em] text-orion-fg-faint mb-[22px]"
      >
        Sources
      </div>
      <ol className="list-none">
        {citations.map((c, i) => (
          <li
            key={`fn-${c.index}-${i}`}
            id={`fn-${c.index}`}
            data-testid={`footnote-${c.index}`}
            className="grid grid-cols-[22px_1fr] gap-[2px] py-[14px] border-b border-orion-border last:border-b-0 text-[13.5px] leading-[1.6]"
          >
            <div className="text-[13px] text-orion-fg-muted tabular-nums pt-[1px]">
              {c.index}.
            </div>
            <div className="min-w-0">
              <button
                type="button"
                onClick={() => handleNavigate(c.chunkId)}
                data-testid={`footnote-source-${c.index}`}
                className="inline text-[13.5px] text-orion-fg font-medium border-b border-transparent hover:text-orion-gold hover:border-orion-gold/40 cursor-pointer"
              >
                {c.entityName}
              </button>
              {c.excerpt && (
                <span
                  data-testid={`footnote-excerpt-${c.index}`}
                  className="block mt-[6px] text-[13px] text-orion-fg-muted leading-[1.6]"
                >
                  <span className="text-orion-fg">&quot;{c.excerpt}&quot;</span>
                </span>
              )}
              {c.timestamp && (
                <span className="inline-flex items-center gap-[8px] mt-[8px] text-[11px] text-orion-fg-faint tabular-nums">
                  <span>{c.timestamp}</span>
                </span>
              )}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
