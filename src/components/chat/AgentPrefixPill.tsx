/**
 * AgentPrefixPill — composer agent identity picker (VAL-A5)
 *
 * Renders the v3-17 canonical "agent-prefix" inside the composer shell:
 *   [● Orion ▾] — 6px gold dot + name + chev. Clicking opens a Pattern B
 *   menu picker (reuses MentionAutocomplete for parity with LaunchpadView).
 *   Selection writes `chatSettingsStore.selectedAgentSlug` so the next
 *   sendMessage carries the binding through to the Pi session host, which
 *   resolves AGENTS+SOUL+MEMORY for the selected agent.
 *
 * Default label: "Orion" (no binding). When a slug is bound, the pill
 * shows the agent's display name from the runtime catalog (useAgents),
 * falling back to the build-time AGENT_REGISTRY, falling back to the
 * slug itself. This handles the cold-mount window before useAgents
 * resolves.
 *
 * AI-WITH-YOU compliance: the picker is user-driven (no auto-classify);
 * selection updates a persisted store the user can override at any time.
 * The pill is a low-intensity affordance — single gold dot, no chip color,
 * no boxes.
 *
 * Binding timing (corrected 2026-06-11, PLAN-agent-picker-selection-fix):
 *   A mid-thread agent switch applies on the NEXT message. Pi freezes the
 *   system prompt at session creation (`pi-session.mjs` reuse path skips all
 *   setup), so `runPiEngineCached` EVICTS the cached session when the binding
 *   changes (`agent_change` guard) and the fresh path re-runs VAL-A5 with the
 *   new slug.
 *   Bind outcomes (success or fallback-to-Orion) surface via the
 *   `agentBindResult` IPC event → error toast + agentBindStore provenance.
 */

"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import {
  MentionAutocomplete,
  buildPickerItems,
  type AgentMention,
} from "./MentionAutocomplete";
import {
  ORION_DEFAULT_MENTION,
  ORION_DEFAULT_SLUG,
} from "@/lib/agents/orion-default";
import { useChatSettingsStore } from "@/stores/chatSettingsStore";
import { useSessionStore } from "@/stores/sessionStore";
import { useAgentBindStore } from "@/stores/agentBindStore";
import { useAgents } from "@/hooks/useAgents";
import { resolveDisplayName } from "./ActivityStreamV3/utils/agent-display";

export interface AgentPrefixPillProps {
  /** Position overrides for the popover anchor. */
  className?: string;
  /** Disable picker (e.g. while streaming). */
  disabled?: boolean;
  /** Streaming state — shows the dimmed "working" treatment (v3-17). */
  isStreaming?: boolean;
}

/**
 * Tooltip text shown on hover (HTML `title`). Keep under 100 chars so OS
 * tooltips don't truncate awkwardly. Describes what the pill does: selecting
 * an agent binds its identity (AGENTS+SOUL+MEMORY) to this conversation,
 * applied on the next message.
 */
const PILL_TOOLTIP =
  "Agent identity for this chat. Selecting an agent applies it to the conversation on your next message.";

export function AgentPrefixPill({ className, disabled, isStreaming }: AgentPrefixPillProps) {
  const selectedAgentSlug = useChatSettingsStore((s) => s.selectedAgentSlug);
  const setSelectedAgentSlug = useChatSettingsStore(
    (s) => s.setSelectedAgentSlug,
  );
  // FULL (unfiltered) runtime catalog. Used ONLY for label resolution
  // (resolveDisplayName below) — NOT for the dropdown options. The dropdown is
  // rendered by <MentionAutocomplete>, which applies the pickable-visibility
  // filter itself. Keeping this list unfiltered is the §5.1a paper-tiger fix:
  // a session pinned to a now-`subagent` agent must still resolve its display
  // name (dispatch still applies its prompt), even though it's not pickable.
  const { agents: runtimeAgents, isLoading: agentsLoading } = useAgents();

  const [open, setOpen] = useState(false);
  const [hoverIndex, setHoverIndex] = useState(0);
  const [query, setQuery] = useState("");
  // Popover direction: up in the bottom-docked composer (default), down when the
  // pill sits high in the viewport (launchpad centered hero) where an upward
  // menu would clip at the top. Measured at open time, not per-render.
  const [dropUp, setDropUp] = useState(true);
  const containerRef = useRef<HTMLDivElement | null>(null);

  // The exact rendered list — built here (not inside MentionAutocomplete) so
  // the keyboard contract (Enter selects items[hoverIndex]) has one source of
  // truth. Pinned Orion default row first; 50-row cap with a scroll container
  // replaces the old 8-row cliff (search reaches everything regardless).
  const items = useMemo(
    () =>
      buildPickerItems(query, runtimeAgents, {
        pinnedFirst: ORION_DEFAULT_MENTION,
        maxItems: 50,
        isLoading: agentsLoading,
      }),
    [query, runtimeAgents, agentsLoading],
  );

  // Close on outside click — Pattern B menu picker convention. The container
  // wraps the search input AND the list, so this is the ONE outside-click
  // owner (MentionAutocomplete's internal handler is disabled below).
  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", onClick);
    return () => window.removeEventListener("mousedown", onClick);
  }, [open]);

  // Fresh search + highlight every time the picker opens.
  useEffect(() => {
    if (open) {
      setQuery("");
      setHoverIndex(0);
    }
  }, [open]);

  // Keep the highlight in range as the query narrows the list.
  useEffect(() => {
    setHoverIndex(0);
  }, [query]);

  const handleSelect = useCallback(
    (agent: AgentMention) => {
      // Sentinel guard — the Orion default row clears the binding. The
      // sentinel slug must NEVER reach the store or the wire.
      if (agent.slug === ORION_DEFAULT_SLUG) {
        setSelectedAgentSlug(undefined);
      } else {
        setSelectedAgentSlug(agent.slug);
      }
      setOpen(false);
      setHoverIndex(0);
    },
    [setSelectedAgentSlug],
  );

  // Keyboard contract (parent-owned per MentionAutocomplete's documented
  // contract): ArrowUp/Down navigate with wrap, Enter selects, Escape closes.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setHoverIndex((i) => (items.length ? (i + 1) % items.length : 0));
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setHoverIndex((i) =>
          items.length ? (i - 1 + items.length) % items.length : 0,
        );
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        const item = items[hoverIndex];
        if (item) handleSelect(item);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, items, hoverIndex, handleSelect]);

  const label = selectedAgentSlug
    ? resolveDisplayName(selectedAgentSlug, runtimeAgents)
    : "Orion";

  // Stage D provenance (AI-WITH-YOU): when the sidecar has confirmed the bind
  // (agentBindResult event → agentBindStore), the tooltip says which layer the
  // agent body came from — no new chrome, just the existing title attribute.
  const activeConversationId = useSessionStore(
    (s) => s.activeSession?.conversationId,
  );
  const bindResult = useAgentBindStore((s) =>
    activeConversationId ? s.byConversation[activeConversationId] : undefined,
  );
  const tooltip =
    selectedAgentSlug &&
    bindResult?.resolved &&
    bindResult.agentSlug === selectedAgentSlug &&
    bindResult.sourceLayer
      ? `${PILL_TOOLTIP} Applied from the ${bindResult.sourceLayer === "vault" ? "vault" : "built-in"} layer.`
      : PILL_TOOLTIP;

  return (
    <div
      ref={containerRef}
      className={cn("relative inline-flex items-center", className)}
    >
      <button
        type="button"
        disabled={disabled || isStreaming}
        onClick={() => {
          if (!open && containerRef.current) {
            // Menu = search row (~37px) + list (max-h 320px) + 4px margin.
            // Open upward only when that fits above the pill; otherwise fall
            // down (launchpad hero position — the space below is just rows).
            const NEEDED = 380;
            const rect = containerRef.current.getBoundingClientRect();
            setDropUp(rect.top >= NEEDED);
          }
          setOpen((v) => !v);
        }}
        title={tooltip}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Active agent: ${label}. Click to switch.`}
        data-testid="agent-prefix-pill"
        className={cn(
          "inline-flex items-center gap-[5px] py-1.5 pl-3 pr-2 mr-0.5 shrink-0 select-none",
          "border-r transition-colors duration-state",
          isStreaming ? "border-transparent" : "border-orion-border",
          "hover:bg-white/[0.03]",
          "disabled:cursor-not-allowed",
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            "w-1.5 h-1.5 rounded-dot bg-orion-gold shrink-0",
            isStreaming && "animate-pulse",
          )}
        />
        <span
          className={cn(
            // v3-17 canonical .ap-name = 12px / weight 500 / fg-2 (orion-fg-muted)
            "text-[12px] font-medium truncate max-w-[140px]",
            isStreaming ? "text-orion-fg-subtle" : "text-orion-fg-muted",
          )}
        >
          {label}
        </span>
        {isStreaming ? (
          <span aria-hidden="true" className="text-[9px] text-orion-fg-faint ml-0.5">
            working
          </span>
        ) : (
          <span
            aria-hidden="true"
            className={cn(
              "text-[7px] text-orion-fg-faint shrink-0 transition-transform duration-150",
              open && "rotate-180",
            )}
          >
            ▾
          </span>
        )}
      </button>

      {/*
        Pattern B menu picker popover: search input + flat agent list. The
        pinned "Orion (default)" row (index 0) is the single unbind
        affordance — selecting it clears the binding (the old '×' button was
        removed 2026-06-10, decision #3 of PLAN-agent-picker-selection-fix).
        AI-WITH-YOU: the picker is user-driven; the user can always return
        to the default identity from the same menu they bound from.
      */}
      {open && (
        <div
          data-testid="agent-picker-popover"
          className={cn(
            "absolute left-0 z-30 w-[300px]",
            dropUp ? "bottom-full mb-1" : "top-full mt-1",
          )}
        >
          <input
            autoFocus
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search agents…"
            aria-label="Search agents"
            data-testid="agent-picker-search"
            className={cn(
              "w-full bg-orion-surface border border-orion-border-strong border-b-0",
              "px-4 py-2 text-[12px] text-orion-fg placeholder:text-orion-fg-faint",
              "outline-hidden",
            )}
          />
          <MentionAutocomplete
            isOpen
            query={query}
            items={items}
            selectedIndex={hoverIndex}
            onSelect={handleSelect}
            onClose={() => setOpen(false)}
            onHoverIndex={setHoverIndex}
            disableOutsideClose
            className="max-h-[320px] overflow-y-auto"
          />
        </div>
      )}
    </div>
  );
}

export default AgentPrefixPill;
