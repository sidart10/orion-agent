/**
 * HookRow — a single hook row in the Studio Hooks list (studio-hooks pattern).
 * Status dot + curated name + one-line description + a right-aligned matcher
 * chip (PreToolUse/PostToolUse groups only). Active row = gold tint.
 *
 * No enable/disable toggle (deliberate deviation from the mockup): hooks are
 * registered in the developer-shipped `prompts/settings.json` and there is no
 * per-user disable mechanism in the runtime today — a dead toggle would be a
 * fake affordance. All wired hooks are live, so the dot is always success.
 */

"use client";

import { cn } from "@/lib/utils";
import type { HookWithEvent } from "@/lib/studio/hookCatalog";

interface HookRowProps {
  item: HookWithEvent;
  active: boolean;
  onSelect: () => void;
}

export function HookRow({ item, active, onSelect }: HookRowProps) {
  const { hook, matcher } = item;
  return (
    <button
      type="button"
      data-testid={`hook-row-${hook.slug}`}
      aria-pressed={active}
      onClick={onSelect}
      className={cn(
        "flex w-full items-center gap-2.5 rounded-6 px-3 py-2.5 text-left transition-colors",
        active ? "bg-orion-gold/10" : "hover:bg-orion-gold/5",
      )}
    >
      <span
        className="shrink-0 rounded-dot bg-orion-success"
        style={{ width: 8, height: 8 }}
        aria-hidden="true"
      />
      <span className="min-w-0 flex-1">
        <span
          className={cn(
            "block truncate text-[13px] font-medium",
            active ? "text-orion-gold" : "text-orion-fg",
          )}
        >
          {hook.name}
        </span>
        <span className="block truncate text-[11px] text-orion-fg-subtle">
          {hook.description}
        </span>
      </span>
      {matcher && (
        <span
          className={cn(
            "shrink-0 whitespace-nowrap rounded-pill px-2 py-0.5 text-[9px]",
            active
              ? "bg-orion-gold/15 text-orion-gold"
              : "bg-orion-bg-tertiary text-orion-fg-subtle",
          )}
        >
          {matcher.split("|").join(" | ")}
        </span>
      )}
    </button>
  );
}
