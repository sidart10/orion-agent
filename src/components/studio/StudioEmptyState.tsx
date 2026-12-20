/**
 * StudioEmptyState — a quiet centered placeholder used for inspector empty
 * states and the not-yet-built tabs. Editorial: a serif title + one muted line,
 * no explainer cards, no banners.
 */

"use client";

import type { LucideIcon } from "lucide-react";

interface StudioEmptyStateProps {
  icon?: LucideIcon;
  title: string;
  hint?: string;
  className?: string;
}

export function StudioEmptyState({
  icon: Icon,
  title,
  hint,
  className,
}: StudioEmptyStateProps) {
  return (
    <div
      className={
        "flex h-full min-h-0 flex-1 flex-col items-center justify-center px-8 text-center " +
        (className ?? "")
      }
    >
      {Icon ? (
        <Icon
          className="mb-4 h-6 w-6 text-orion-fg-faint"
          strokeWidth={1.5}
          aria-hidden="true"
        />
      ) : null}
      <div className="font-serif text-[20px] text-orion-fg-muted">{title}</div>
      {hint ? (
        <p
          className="mt-2 text-[12.5px] leading-relaxed text-orion-fg-subtle"
          style={{ maxWidth: 360 }}
        >
          {hint}
        </p>
      ) : null}
    </div>
  );
}
