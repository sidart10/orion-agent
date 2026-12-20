/**
 * AgentRow — a single clean row in the Studio Agents list (studio-home pattern).
 * Identity dot + name + one-line description + a quiet visibility label.
 * Active row = gold tint + gold name. No cards — this is the list/tree surface.
 */

"use client";

import { cn } from "@/lib/utils";
import type { StudioAgent, AgentVisibility } from "./agentIdentity";

const VBADGE_COLOR: Record<AgentVisibility, string> = {
  both: "text-orion-gold",
  subagent: "text-orion-info",
  chat: "text-orion-success",
};

interface AgentRowProps {
  agent: StudioAgent;
  active: boolean;
  onSelect: () => void;
}

export function AgentRow({ agent, active, onSelect }: AgentRowProps) {
  return (
    <button
      type="button"
      data-testid={`agent-row-${agent.slug}`}
      aria-pressed={active}
      onClick={onSelect}
      className={cn(
        "flex w-full items-center gap-2.5 rounded-6 px-3 py-2.5 text-left transition-colors",
        active ? "bg-orion-gold/10" : "hover:bg-orion-gold/5",
      )}
    >
      <span
        className="shrink-0 rounded-dot"
        style={{ width: 8, height: 8, backgroundColor: agent.identityColor }}
        aria-hidden="true"
      />
      <span className="min-w-0 flex-1">
        <span
          className={cn(
            "block truncate text-[13px] font-medium",
            active ? "text-orion-gold" : "text-orion-fg",
          )}
        >
          {agent.name}
        </span>
        <span className="block truncate text-[11px] text-orion-fg-subtle">
          {agent.description}
        </span>
      </span>
      <span
        className={cn(
          "shrink-0 text-[10px] font-medium",
          active ? "text-orion-gold" : VBADGE_COLOR[agent.visibility],
        )}
      >
        {agent.visibility}
      </span>
    </button>
  );
}
