/**
 * AgentsTab — Studio Agents surface, studio-home pattern: a narrow 280px list of
 * agent rows on the left, and the selected agent opens INLINE on the right as a
 * workspace (its file tree + content + meta). NOT a card grid. NEW component
 * under src/components/studio/ (round-2 F1=B); the Library-facing
 * resources/agents/* managers stay untouched.
 *
 * Data: resourceConfigStore (browser-safe static AGENT_REGISTRY + graceful IPC
 * fallback) for slug/name/description/source. Visibility + identity color +
 * model are derived (agentIdentity.ts) so the rows, groups, and counts render
 * faithfully in the browser preview AND the desktop app (35 / 12 / 23). The
 * workspace file tree + content come from Tauri IPC (live app only).
 */

"use client";

import { useEffect, useMemo, useState } from "react";
import { Plus, Search, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { useAgents } from "@/hooks/useAgents";
import { useStudioStore } from "@/stores/studioStore";
import { AGENT_REGISTRY } from "@/lib/agents/generated-agent-registry";
import { StudioTabBar } from "./StudioTabBar";
import { AgentRow } from "./AgentRow";
import { AgentWorkspace } from "./AgentWorkspace";
import { agentToStudio, type StudioAgent } from "./agentIdentity";
import { startSkillInChat, STUDIO_SKILLS } from "@/lib/studio/studioActions";

const TOOLS_BY_SLUG = new Map(AGENT_REGISTRY.map((a) => [a.slug, a.tools]));

type FilterKey = "all" | "chat" | "subagent" | "both";

const FILTERS: { key: FilterKey; label: string }[] = [
  { key: "all", label: "All" },
  { key: "chat", label: "Chat" },
  { key: "subagent", label: "Subagent" },
  { key: "both", label: "Both" },
];

function matchesSearch(a: StudioAgent, q: string): boolean {
  if (!q) return true;
  const s = q.toLowerCase();
  return (
    a.name.toLowerCase().includes(s) ||
    a.slug.toLowerCase().includes(s) ||
    a.description.toLowerCase().includes(s)
  );
}

function matchesFilter(a: StudioAgent, f: FilterKey): boolean {
  switch (f) {
    case "all":
      return true;
    case "chat":
      return a.visibility === "chat" || a.visibility === "both";
    case "subagent":
      return a.visibility === "subagent";
    case "both":
      return a.visibility === "both";
  }
}

function GroupHeader({ title, count }: { title: string; count: number }) {
  return (
    <div className="flex items-center gap-2.5 px-3 pb-1.5 pt-4">
      <span className="text-[9px] font-semibold uppercase tracking-[0.1em] text-orion-fg-faint">
        {title}
      </span>
      <span className="text-[10px] tabular-nums text-orion-fg-subtle">
        {count}
      </span>
      <span className="h-px flex-1 bg-orion-border-subtle" />
    </div>
  );
}

export function AgentsTab() {
  const { agents: dbAgents, isLoading } = useAgents();
  const selectedSlug = useStudioStore((s) => s.selectedAgentSlug);
  const selectAgent = useStudioStore((s) => s.selectAgent);

  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<FilterKey>("all");

  const studioAgents = useMemo(
    () => dbAgents.map((a) => agentToStudio(a, TOOLS_BY_SLUG.get(a.slug))),
    [dbAgents],
  );

  const counts = useMemo(
    () => ({
      all: studioAgents.length,
      chat: studioAgents.filter(
        (a) => a.visibility === "chat" || a.visibility === "both",
      ).length,
      subagent: studioAgents.filter((a) => a.visibility === "subagent").length,
      both: studioAgents.filter((a) => a.visibility === "both").length,
    }),
    [studioAgents],
  );

  const filtered = useMemo(
    () =>
      studioAgents
        .filter((a) => matchesSearch(a, search))
        .filter((a) => matchesFilter(a, filter)),
    [studioAgents, search, filter],
  );

  const chatPersonas = filtered.filter(
    (a) =>
      a.source === "bundled" &&
      (a.visibility === "both" || a.visibility === "chat"),
  );
  const subagents = filtered.filter(
    (a) => a.source === "bundled" && a.visibility === "subagent",
  );
  const yourAgents = filtered.filter((a) => a.source === "user");

  // Default selection → general (or first) so the workspace is never empty.
  useEffect(() => {
    if (selectedSlug || studioAgents.length === 0) return;
    const general = studioAgents.find((a) => a.slug === "general");
    selectAgent((general ?? studioAgents[0]).slug);
  }, [selectedSlug, studioAgents, selectAgent]);

  const selectedAgent = useMemo(
    () => studioAgents.find((a) => a.slug === selectedSlug) ?? null,
    [studioAgents, selectedSlug],
  );

  const noResults =
    chatPersonas.length === 0 &&
    subagents.length === 0 &&
    yourAgents.length === 0;

  const renderRows = (list: StudioAgent[]) =>
    list.map((a) => (
      <AgentRow
        key={a.slug}
        agent={a}
        active={a.slug === selectedSlug}
        onSelect={() => selectAgent(a.slug)}
      />
    ));

  return (
    <div
      className="h-full min-h-0"
      style={{ display: "grid", gridTemplateColumns: "280px 1fr" }}
    >
      {/* ── Left: list column ── */}
      <div
        className="flex min-h-0 flex-col border-r border-orion-border-subtle bg-orion-bg-secondary"
        data-testid="agents-manager"
      >
        <div className="px-5 pt-5">
          <StudioTabBar />
        </div>

        {/* Header row: count + New agent */}
        <div className="flex items-center justify-between px-5 pb-2.5 pt-1">
          <span className="text-[11px] tabular-nums text-orion-fg-subtle">
            {counts.all} agents
          </span>
          <button
            type="button"
            onClick={() =>
              void startSkillInChat(STUDIO_SKILLS.newAgent, "New agent")
            }
            className="inline-flex items-center gap-1 rounded-6 bg-orion-gold px-2.5 py-1 text-[11px] font-medium text-[#1A1A1A] transition-opacity hover:opacity-90"
          >
            <Plus className="h-3 w-3" strokeWidth={2.5} />
            New agent
          </button>
        </div>

        {/* Search */}
        <div className="mx-5 mb-2 flex items-center gap-2 rounded-6 border border-orion-border-subtle bg-orion-bg-tertiary px-3 py-2">
          <Search
            className="h-3.5 w-3.5 shrink-0 text-orion-fg-faint"
            strokeWidth={1.5}
          />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search agents…"
            className="flex-1 bg-transparent text-[12px] text-orion-fg outline-none placeholder:text-orion-fg-faint"
          />
        </div>

        {/* Filters */}
        <div className="flex flex-wrap gap-1.5 px-5 pb-2.5">
          {FILTERS.map(({ key, label }) => {
            const active = filter === key;
            return (
              <button
                key={key}
                type="button"
                data-testid={`filter-${key}`}
                onClick={() => setFilter(key)}
                className={cn(
                  "rounded-pill border px-2.5 py-1 text-[10.5px] transition-colors",
                  active
                    ? "border-orion-border bg-orion-bg-tertiary text-orion-fg"
                    : "border-transparent text-orion-fg-subtle hover:text-orion-fg-muted",
                )}
              >
                {label}
                <span
                  className={cn(
                    "ml-1.5 text-[9.5px] tabular-nums",
                    active ? "text-orion-gold" : "text-orion-fg-faint",
                  )}
                >
                  {counts[key]}
                </span>
              </button>
            );
          })}
        </div>

        {/* List */}
        <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-4">
          {chatPersonas.length > 0 && (
            <section data-testid="section-chat-personas">
              <GroupHeader
                title="Built-in · Chat personas"
                count={chatPersonas.length}
              />
              {renderRows(chatPersonas)}
            </section>
          )}
          {subagents.length > 0 && (
            <section data-testid="section-subagents">
              <GroupHeader title="Built-in · Subagents" count={subagents.length} />
              {renderRows(subagents)}
            </section>
          )}
          {yourAgents.length > 0 && (
            <section data-testid="section-user">
              <GroupHeader title="Your agents" count={yourAgents.length} />
              {renderRows(yourAgents)}
            </section>
          )}
          {isLoading && studioAgents.length === 0 ? (
            <div className="flex justify-center pt-8">
              <Loader2 className="h-4 w-4 animate-spin text-orion-fg-subtle" />
            </div>
          ) : noResults ? (
            <p className="px-3 pt-6 text-[11.5px] text-orion-fg-subtle">
              {search.trim()
                ? `No agents match “${search.trim()}”.`
                : "No agents to show."}
            </p>
          ) : null}
        </div>
      </div>

      {/* ── Right: inline workspace ── */}
      <AgentWorkspace agent={selectedAgent} />
    </div>
  );
}
