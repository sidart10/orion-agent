/**
 * MentionAutocomplete — IMPL-W2-07
 *
 * Simple flat-list overlay anchored above the composer, triggered when the
 * caret sits at a word boundary followed by `@`. Lists agents from the
 * generated agent registry (derived from `prompts/agents/<slug>/config.yaml`).
 *
 * Keyboard contract (owned by the parent ChatInput via props):
 *   ArrowUp/Down → navigate (wraps)
 *   Enter        → onSelect(agent)
 *   Escape       → onClose()
 *
 * AI-WITH-You: selection emits an `AgentMention` object. The parent composer
 * is responsible for inserting a visible pill/chip that the user can delete.
 */

"use client";

import { useMemo, useEffect, useRef } from "react";
import {
  AGENT_REGISTRY,
  type AgentRegistryEntry,
} from "@/lib/agents/generated-agent-registry";
import { useAgents } from "@/hooks/useAgents";
import type { Agent } from "@/lib/ipc/agents";
import { isPickableVisibility } from "@/lib/agents/visibility";
import { cn } from "@/lib/utils";

export interface AgentMention {
  slug: string;
  name: string;
  description: string;
}

export interface MentionAutocompleteProps {
  /** When true, renders the overlay. */
  isOpen: boolean;
  /** Substring typed after the `@` trigger (empty string shows all). */
  query: string;
  /** Zero-based index of the highlighted row. Wraps on the parent side. */
  selectedIndex: number;
  /** Called when user clicks or presses Enter. */
  onSelect: (agent: AgentMention) => void;
  /** Called when the overlay should close (Escape, click-outside). */
  onClose: () => void;
  /** Hover-to-select handler (optional — mouse UX). */
  onHoverIndex?: (index: number) => void;
  /** Upper bound on rendered rows. Default 8. */
  maxItems?: number;
  /** Optional className override (positioning). */
  className?: string;
  /**
   * Synthetic row pinned at index 0 (e.g. the "Orion (default)" sentinel).
   * Run through the same query filter as catalog rows, prepended BEFORE the
   * maxItems slice. Ignored when `items` is provided (the parent has already
   * built the list).
   */
  pinnedFirst?: AgentMention;
  /**
   * Pre-built item list — bypasses the internal useAgents-driven list build.
   * Use `buildPickerItems` to construct it so list semantics stay identical;
   * the parent then owns the keyboard contract (it knows items[hoverIndex]).
   */
  items?: AgentMention[];
  /**
   * Skip the internal document-level outside-click close. Set when the parent
   * wraps this list with sibling chrome (e.g. a search input) and owns
   * outside-click on the enclosing container — otherwise clicking the sibling
   * would close the popover.
   */
  disableOutsideClose?: boolean;
}

/**
 * Minimal shape consumed by `filterAgents` — accepts either a build-time
 * AgentRegistryEntry or a merged runtime+static record.
 */
type FilterableAgent = {
  slug: string;
  name: string;
  description: string;
};

/** Case-insensitive substring filter. Exported for unit tests. */
export function filterAgents(
  query: string,
  registry: readonly FilterableAgent[] = AGENT_REGISTRY,
): AgentMention[] {
  const q = query.trim().toLowerCase();
  const all: AgentMention[] = registry.map((a) => ({
    slug: a.slug,
    name: a.name,
    description: a.description,
  }));
  if (!q) return all;
  return all.filter(
    (a) =>
      a.name.toLowerCase().includes(q) ||
      a.slug.toLowerCase().includes(q) ||
      a.description.toLowerCase().includes(q),
  );
}

/**
 * Merge runtime DB-derived agents with the build-time registry for static
 * UI metadata. The DB row is authoritative for `name` / `description` /
 * `slug` (and the user-editable fields generally); the build-time registry
 * is a fallback for description when the DB row's description is empty
 * (defensive — config.yaml.description is required).
 *
 * Archived agents are filtered out (server-side filter is the primary
 * guard; this is belt-and-braces).
 *
 * VAL-010: pure `subagent`-visibility agents are also filtered out of the
 * RENDERED picker options (only 'chat' | 'both' are pickable). This is a
 * dropdown-only concern — label resolution for an already-selected slug
 * (AgentPrefixPill.resolveDisplayName) keeps the FULL unfiltered list so a
 * session pinned to a now-`subagent` agent still displays its name.
 *
 * Vault agents that aren't in the build-time registry still appear — they
 * keep their runtime fields and inherit nothing from the registry.
 */
export function mergeAgentsForMention(
  runtime: readonly Agent[],
  staticRegistry: readonly AgentRegistryEntry[] = AGENT_REGISTRY,
): FilterableAgent[] {
  const byStaticSlug = new Map<string, AgentRegistryEntry>();
  for (const entry of staticRegistry) byStaticSlug.set(entry.slug, entry);
  return runtime
    .filter((a) => !a.isArchived)
    // VAL-010: only show pickable agents (visibility 'chat' | 'both') in the
    // RENDERED picker options. Pure `subagent` helpers are dispatchable but
    // not chat-pickable. This is a call-site (dropdown) concern — label
    // resolution for an already-selected slug keeps the full list (AgentPrefixPill).
    .filter((a) => isPickableVisibility(a.visibility))
    .map((a) => {
      const staticEntry = byStaticSlug.get(a.slug);
      return {
        slug: a.slug,
        name: a.name || staticEntry?.name || a.slug,
        description: a.description || staticEntry?.description || "",
      };
    });
}

export interface BuildPickerItemsOptions {
  /** Synthetic row pinned at index 0, query-filtered like catalog rows. */
  pinnedFirst?: AgentMention;
  /** Upper bound on returned rows (applied AFTER pinning). Default 8. */
  maxItems?: number;
  /**
   * True while useAgents' first IPC fetch is in flight. During this window
   * the catalog rows are withheld (no flash of the build-time registry) —
   * only a pinned row (if any) renders, plus the component's loading state.
   */
  isLoading?: boolean;
}

/**
 * Pure list builder — the single source of truth for picker list semantics.
 * Composes the runtime merge (visibility + archive filters), the build-time
 * registry fallback, the query filter, the pinned default row, and the
 * maxItems slice. Exported so parents that own the keyboard contract
 * (AgentPrefixPill) can compute the exact rendered list themselves and pass
 * it back via the `items` prop.
 */
export function buildPickerItems(
  query: string,
  runtimeAgents: readonly Agent[],
  { pinnedFirst, maxItems = 8, isLoading = false }: BuildPickerItemsOptions = {},
): AgentMention[] {
  // Merge runtime DB-derived agents with build-time static metadata. When the
  // runtime list is empty:
  //   - still loading → withhold catalog rows (cold-mount window; the
  //     component renders a quiet loading row instead)
  //   - genuinely empty (IPC failure / no agents table) → fall back to the
  //     build-time registry, FILTERED to chat-pickable entries so internal
  //     subagent helpers (cli-*-agents etc.) never appear in the picker.
  const sourceList: readonly FilterableAgent[] =
    runtimeAgents.length > 0
      ? mergeAgentsForMention(runtimeAgents)
      : isLoading
        ? []
        : AGENT_REGISTRY.filter((e) => isPickableVisibility(e.visibility));
  const filtered = filterAgents(query, sourceList);
  const pinned =
    pinnedFirst && filterAgents(query, [pinnedFirst]).length > 0
      ? [pinnedFirst]
      : [];
  return [...pinned, ...filtered].slice(0, maxItems);
}

export function MentionAutocomplete({
  isOpen,
  query,
  selectedIndex,
  onSelect,
  onClose,
  onHoverIndex,
  maxItems = 8,
  className,
  pinnedFirst,
  items: itemsProp,
  disableOutsideClose,
}: MentionAutocompleteProps) {
  const { agents: runtimeAgents, isLoading } = useAgents();

  const internalItems = useMemo(
    () =>
      buildPickerItems(query, runtimeAgents, { pinnedFirst, maxItems, isLoading }),
    [query, runtimeAgents, pinnedFirst, maxItems, isLoading],
  );
  const items = itemsProp ?? internalItems;
  const showLoading = isLoading && runtimeAgents.length === 0 && items.length === 0;
  const rootRef = useRef<HTMLDivElement>(null);

  // Close on click outside (skipped when the parent owns outside-click on a
  // wrapping container — see `disableOutsideClose`).
  useEffect(() => {
    if (!isOpen || disableOutsideClose) return;
    const handler = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node))
        onClose();
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [isOpen, onClose, disableOutsideClose]);

  if (!isOpen) return null;

  if (items.length === 0) {
    return (
      <div
        ref={rootRef}
        role="listbox"
        aria-label="Agent mentions"
        className={cn(
          "mention-overlay bg-orion-surface border border-orion-border-strong shadow-lg py-1.5",
          className,
        )}
        data-testid="mention-autocomplete"
      >
        {showLoading ? (
          <div
            className="px-4 py-3 text-xs text-orion-fg-subtle"
            data-testid="mention-loading"
          >
            Loading agents…
          </div>
        ) : (
          <div className="no-match px-4 py-3 text-xs text-orion-fg-muted">
            <div className="title text-orion-fg-muted">
              No agents match &ldquo;{query}&rdquo;
            </div>
            <div className="detail text-orion-fg-faint">
              Try a shorter query, or press Escape to dismiss.
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      ref={rootRef}
      role="listbox"
      aria-label="Agent mentions"
      className={cn(
        "mention-overlay bg-orion-surface border border-orion-border-strong shadow-lg py-1.5",
        className,
      )}
      data-testid="mention-autocomplete"
    >
      {items.map((a, idx) => {
        const isSel = idx === selectedIndex;
        return (
          <div
            key={a.slug}
            role="option"
            aria-selected={isSel}
            data-testid={`mention-row-${a.slug}`}
            className={cn(
              "agent-row grid items-center gap-3 px-4 py-1.5 cursor-pointer select-none transition-colors",
              isSel
                ? "bg-orion-gold/[0.06] selected"
                : "hover:bg-orion-gold/[0.06]",
            )}
            style={{ gridTemplateColumns: "16px 1fr auto" }}
            onClick={() => onSelect(a)}
            onMouseEnter={() => onHoverIndex?.(idx)}
          >
            {/* Neutral dot by default; gold (with the mockup's soft halo) ONLY on
                the active row — gold stays scarce (v3-23 anti-pattern: gold on
                every row reads gaudy). */}
            <span
              aria-hidden
              className={cn(
                "dot w-2 h-2 rounded-dot justify-self-center transition-colors",
                isSel
                  ? "bg-orion-gold shadow-[0_0_0_3px_rgba(212,175,55,0.1)]"
                  : "bg-orion-fg-faint",
              )}
            />
            <span className="body min-w-0 flex flex-col">
              <span className="name text-[13px] font-normal text-orion-fg truncate leading-tight">
                {a.name}
              </span>
              <span className="one-liner text-[11px] text-orion-fg-subtle truncate leading-snug">
                {a.description}
              </span>
            </span>
            {isSel && (
              <span className="enter-hint text-[12px] text-orion-fg-muted flex items-center">
                ↵
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────
// Trigger detection helper — pure, exported for tests + ChatInput wiring.
// ─────────────────────────────────────────────────────────────────────────

export interface MentionTrigger {
  /** True when an `@` trigger is active at the caret. */
  active: boolean;
  /** Typed substring AFTER the `@` (empty if caret sits right after `@`). */
  query: string;
  /** Start index of the `@` in `text` (inclusive). -1 when inactive. */
  start: number;
  /** End index (caret) in `text` (exclusive). -1 when inactive. */
  end: number;
}

/**
 * Detect a `@` mention trigger from a text buffer + caret position.
 * Trigger is active when `@` is immediately preceded by start-of-buffer or
 * whitespace, and followed by 0+ non-whitespace word chars up to the caret.
 */
export function detectMentionTrigger(
  text: string,
  caret: number,
): MentionTrigger {
  if (caret < 0 || caret > text.length) return inactive;
  // Walk backwards from caret looking for `@`
  let i = caret - 1;
  while (i >= 0) {
    const ch = text[i];
    if (ch === "@") {
      const before = i === 0 ? " " : text[i - 1];
      if (/\s/.test(before) || i === 0) {
        const query = text.slice(i + 1, caret);
        // Reject if the query contains whitespace (mention terminated)
        if (/\s/.test(query)) return inactive;
        return { active: true, query, start: i, end: caret };
      }
      return inactive;
    }
    if (/\s/.test(ch)) return inactive;
    i -= 1;
  }
  return inactive;
}

const inactive: MentionTrigger = {
  active: false,
  query: "",
  start: -1,
  end: -1,
};
