/**
 * Shared Studio meta strip — replaces the 3 private MetaField/Meta copies in the
 * Agent/Skill/Hook workspaces. Read-only by default; any editable controls (when
 * present) are passed as children by the caller. MetaChip is the read-only value
 * chip the header strips use (IMPL-003/005).
 */

"use client";

import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function StudioMetaStrip({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn("border-y border-orion-border-subtle px-8 py-3.5", className)}
      style={{
        display: "flex",
        flexWrap: "wrap",
        columnGap: 36,
        rowGap: 16,
        alignItems: "flex-start",
      }}
    >
      {children}
    </div>
  );
}

export function MetaField({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span className="text-[10px] font-semibold uppercase tracking-[0.08em] text-orion-fg-muted">
        {label}
      </span>
      <div className="flex flex-wrap items-center gap-1.5 text-[12.5px] text-orion-fg">
        {children}
      </div>
    </div>
  );
}

export type MetaChipTone = "neutral" | "gold" | "info" | "success" | "muted";

const TONE_CLASS: Record<MetaChipTone, string> = {
  neutral: "bg-orion-bg-tertiary text-orion-fg-muted",
  gold: "text-orion-gold bg-orion-gold/10",
  info: "text-orion-info bg-orion-info/10",
  success: "text-orion-success bg-orion-success/10",
  muted: "text-orion-fg-subtle bg-orion-bg-tertiary",
};

export function MetaChip({
  children,
  tone = "neutral",
  className,
}: {
  children: ReactNode;
  tone?: MetaChipTone;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-pill px-2 py-0.5 text-[11px] font-medium",
        TONE_CLASS[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}
