/**
 * LibraryCards — the shared card primitives for the Library grids
 * (DESIGN.md §10 "Cards & rows").
 *
 * Every card carries the gold pin-slot (top-right): filled pin when pinned
 * (click = unpin), hover-revealed outline pin when not. One gold action per
 * card; the pin is the user-owned seam for the pinning feature.
 *
 * Per the locked rules: card-name/desc are Inter (no italics);
 * radii via rounded-card / rounded-pill / rounded-dot markers.
 */

"use client";

import { Pin, Folder, Users, Image as ImageIcon, FileText } from "lucide-react";
import { cn } from "@/lib/utils";
import type { LibraryPinType } from "@/lib/ipc/library";

/** Relative "20 min ago" / "3 days ago" from an ISO timestamp. */
export function relativeWhen(iso: string | null | undefined): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const sec = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (sec < 60) return "just now";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} min ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return hr === 1 ? "1 hour ago" : `${hr} hours ago`;
  const day = Math.floor(hr / 24);
  if (day === 1) return "yesterday";
  if (day < 7) return `${day} days ago`;
  if (day < 30) return "last week";
  return new Date(t).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

// `artifact` pins are vault FILES (docs pinned from their preview) — show
// them as files, not the canvas-artifact code glyph.
export const PIN_TYPE_ICONS: Record<
  LibraryPinType,
  React.ComponentType<{ className?: string; strokeWidth?: number }>
> = {
  folder: Folder,
  contact: Users,
  media: ImageIcon,
  artifact: FileText,
};

interface PinSlotProps {
  pinned: boolean;
  label: string;
  onToggle: () => void;
}

/** The gold pin control (mockup `.pin-slot`). */
export function PinSlot({ pinned, label, onToggle }: PinSlotProps) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pinned}
      data-testid="library-pin-slot"
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      className={cn(
        "absolute right-4 top-4 h-4 w-4 text-orion-gold transition-opacity",
        pinned
          ? "opacity-90 hover:opacity-100"
          : "opacity-0 hover:opacity-100 group-hover:opacity-60",
      )}
    >
      <Pin
        className="h-4 w-4"
        fill={pinned ? "currentColor" : "none"}
        strokeWidth={1.5}
      />
    </button>
  );
}

export interface FolderCardProps {
  kicker: string; // "Project" | "Area" | "Resource" | "Archived" | "Inbox"
  name: string;
  description?: string | null;
  /** Meta fragments, rendered with dot separators. */
  meta: string[];
  pinned: boolean;
  onTogglePin: () => void;
  onOpen?: () => void;
}

/** Folder / entity card (mockup `.card` default variant). */
export function FolderCard({
  kicker,
  name,
  description,
  meta,
  pinned,
  onTogglePin,
  onOpen,
}: FolderCardProps) {
  return (
    <div
      role={onOpen ? "button" : undefined}
      tabIndex={onOpen ? 0 : undefined}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (onOpen && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          onOpen();
        }
      }}
      data-testid="library-card"
      className={cn(
        "rounded-card group relative flex flex-col gap-2.5 border border-transparent bg-orion-surface p-[18px] shadow-sm transition-colors",
        onOpen && "cursor-pointer hover:border-orion-fg-faint",
      )}
    >
      <PinSlot
        pinned={pinned}
        label={pinned ? `Unpin ${name}` : `Pin ${name}`}
        onToggle={onTogglePin}
      />
      <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.1em] text-orion-fg-faint">
        <Folder className="h-[11px] w-[11px]" strokeWidth={1.8} />
        {kicker}
      </div>
      <div className="pr-6 text-[14px] font-medium leading-[1.25] text-orion-fg">
        {name}
      </div>
      {description ? (
        <div className="text-[12px] leading-[1.55] text-orion-fg-subtle">
          {description}
        </div>
      ) : null}
      {meta.length > 0 && (
        <div className="flex items-center gap-2.5 text-[11px] text-orion-fg-subtle">
          {meta.map((m, i) => (
            <span key={i} className="flex items-center gap-2.5">
              {i > 0 && (
                <span className="rounded-dot h-[3px] w-[3px] bg-orion-fg-faint" />
              )}
              {m}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

export interface SimplePinCardProps {
  type: LibraryPinType;
  kicker: string;
  name: string;
  meta: string[];
  pinned: boolean;
  onTogglePin: () => void;
  /** Navigate to the pin's target — pins are live shortcuts. */
  onOpen?: () => void;
}

/**
 * Minimal card for contact / media / file pins (hydrated from the pin path
 * alone). Clicking the card opens the target when a surface exists.
 */
export function SimplePinCard({
  type,
  kicker,
  name,
  meta,
  pinned,
  onTogglePin,
  onOpen,
}: SimplePinCardProps) {
  const Icon = PIN_TYPE_ICONS[type] ?? FileText;
  return (
    <div
      role={onOpen ? "button" : undefined}
      tabIndex={onOpen ? 0 : undefined}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (onOpen && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          onOpen();
        }
      }}
      data-testid="library-card"
      className={cn(
        "rounded-card group relative flex flex-col gap-2.5 border border-transparent bg-orion-surface p-[18px] shadow-sm transition-colors",
        onOpen && "cursor-pointer hover:border-orion-fg-faint",
      )}
    >
      <PinSlot
        pinned={pinned}
        label={pinned ? `Unpin ${name}` : `Pin ${name}`}
        onToggle={onTogglePin}
      />
      <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.1em] text-orion-fg-faint">
        <Icon className="h-[11px] w-[11px]" strokeWidth={1.8} />
        {kicker}
      </div>
      <div className="pr-6 text-[14px] font-medium leading-[1.25] text-orion-fg">
        {name}
      </div>
      {meta.length > 0 && (
        <div className="flex items-center gap-2.5 text-[11px] text-orion-fg-subtle">
          {meta.map((m, i) => (
            <span key={i} className="flex items-center gap-2.5">
              {i > 0 && (
                <span className="rounded-dot h-[3px] w-[3px] bg-orion-fg-faint" />
              )}
              {m}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Section group label (mockup `.group-label`). The mockup's trailing hairline
 * is DROPPED per the no-decorative-lines rule (2026-06-02 broadening) —
 * whitespace + the label do the separating.
 */
export function GroupLabel({
  text,
  count,
}: {
  text: string;
  count: number;
}) {
  return (
    <div className="flex items-center gap-3.5" style={{ margin: "32px 0 14px" }}>
      <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-orion-fg-muted">
        {text}
      </span>
      <span className="text-[11px] text-orion-fg-faint">· {count}</span>
    </div>
  );
}
