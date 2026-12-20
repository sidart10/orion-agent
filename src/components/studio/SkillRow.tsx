/**
 * SkillRow — a single clean row in the Studio Skills list (studio-home pattern).
 * Identity dot + slug + one-line description. Active row = gold tint + gold name.
 * No cards — this is the list/tree surface. Mirrors AgentRow.
 */

"use client";

import { cn } from "@/lib/utils";
import type { StudioSkill } from "./skillIdentity";

interface SkillRowProps {
  skill: StudioSkill;
  active: boolean;
  onSelect: () => void;
}

export function SkillRow({ skill, active, onSelect }: SkillRowProps) {
  return (
    <button
      type="button"
      data-testid={`skill-row-${skill.slug}`}
      aria-pressed={active}
      onClick={onSelect}
      className={cn(
        "flex w-full items-center gap-2.5 rounded-6 px-3 py-2.5 text-left transition-colors",
        active ? "bg-orion-gold/10" : "hover:bg-orion-gold/5",
        !skill.enabled && "opacity-70",
      )}
    >
      <span
        className="shrink-0 rounded-dot"
        style={{ width: 8, height: 8, backgroundColor: skill.identityColor }}
        aria-hidden="true"
      />
      <span className="min-w-0 flex-1">
        <span
          className={cn(
            "block truncate text-[13px] font-medium",
            active ? "text-orion-gold" : "text-orion-fg",
          )}
        >
          {skill.name}
        </span>
        <span className="block truncate text-[11px] text-orion-fg-subtle">
          {skill.description}
        </span>
      </span>
      <span
        className={cn(
          "shrink-0 rounded-pill px-1.5 py-0.5 text-[9.5px] font-medium",
          skill.enabled
            ? "bg-orion-success/10 text-orion-success"
            : "bg-orion-bg-tertiary text-orion-fg-subtle",
        )}
      >
        {skill.enabled ? "On" : "Off"}
      </span>
    </button>
  );
}
