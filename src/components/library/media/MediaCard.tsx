/**
 * MediaCard — one masonry card: thumb
 * with type badge + hover actions (pin), meta footer (prompt 2-line clamp,
 * model chip, date). Audio renders the narrow audio-card variant.
 *
 * PERFORMANCE (the chunk-3 hang fix): the vault holds 1000+ media files.
 * Mounting an <img>/<video> per file froze the webview for seconds in v2.
 * Here the media element AND the sidecar read mount only when the card
 * scrolls near the viewport (IntersectionObserver, 600px rootMargin,
 * sticky once visible) — offscreen cards are a cheap placeholder div.
 */

"use client";

import { useEffect, useRef, useState } from "react";
import { Image as ImageIcon, Video, Music, Play, Pin } from "lucide-react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { cn } from "@/lib/utils";
import { useLibraryStore } from "@/stores/libraryStore";
import {
  loadSidecar,
  mediaPinPath,
  type MediaItem,
  type MediaSidecar,
} from "./media-utils";
import { shortDate } from "../contacts/contact-utils";

const KIND_META: Record<
  MediaItem["kind"],
  { label: string; icon: React.ComponentType<{ className?: string }> }
> = {
  image: { label: "Image", icon: ImageIcon },
  video: { label: "Video", icon: Video },
  audio: { label: "Audio", icon: Music },
};

/** Sticky near-viewport flag (600px early margin). */
function useNearViewport<T extends HTMLElement>(): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || near) return;
    if (typeof IntersectionObserver === "undefined") {
      setNear(true); // jsdom / very old engines — degrade to eager
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setNear(true);
      },
      { rootMargin: "600px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [near]);
  return [ref, near];
}

export interface MediaCardProps {
  item: MediaItem;
  onOpen: () => void;
}

export function MediaCard({ item, onOpen }: MediaCardProps) {
  const [ref, near] = useNearViewport<HTMLDivElement>();
  const [sidecar, setSidecar] = useState<MediaSidecar | null>(null);
  const isPinned = useLibraryStore((s) => s.isPinned);
  const togglePin = useLibraryStore((s) => s.togglePin);
  const pinRel = mediaPinPath(item.path);
  const pinned = isPinned("media", pinRel);

  useEffect(() => {
    if (!near) return;
    let cancelled = false;
    void loadSidecar(item.path).then((sc) => {
      if (!cancelled) setSidecar(sc);
    });
    return () => {
      cancelled = true;
    };
  }, [near, item.path]);

  const { label, icon: KindIcon } = KIND_META[item.kind];
  const src = near ? convertFileSrc(item.path) : undefined;

  const pinSlot = (
    <button
      type="button"
      aria-label={pinned ? `Unpin ${item.name}` : `Pin ${item.name}`}
      aria-pressed={pinned}
      data-testid="media-pin-slot"
      onClick={(e) => {
        e.stopPropagation();
        void togglePin("media", pinRel, !pinned);
      }}
      className={cn(
        "rounded-6 flex items-center justify-center text-white",
        pinned ? "bg-black/85" : "bg-black/60 hover:bg-black/85",
      )}
      style={{ width: 28, height: 28, backdropFilter: "blur(6px)" }}
    >
      <Pin
        className="h-[13px] w-[13px]"
        fill={pinned ? "#D4AF37" : "none"}
        stroke={pinned ? "#D4AF37" : "currentColor"}
        strokeWidth={1.5}
      />
    </button>
  );

  // ── Audio — narrow card variant ───────────────────────────────────
  if (item.kind === "audio") {
    return (
      <div
        ref={ref}
        role="button"
        tabIndex={0}
        onClick={onOpen}
        onKeyDown={(e) => {
          if (e.key === "Enter") onOpen();
        }}
        data-testid="media-card"
        className="group relative cursor-pointer overflow-hidden border border-orion-border bg-orion-bg-secondary transition-colors hover:border-orion-border"
        style={{ breakInside: "avoid", marginBottom: 14, borderRadius: 10, padding: "14px 16px" }}
      >
        <div className="flex items-center" style={{ gap: 10 }}>
          <span
            className="rounded-card flex shrink-0 items-center justify-center bg-orion-bg-tertiary text-orion-gold"
            style={{ width: 36, height: 36 }}
          >
            <Music className="h-[18px] w-[18px]" strokeWidth={1.8} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13px] font-medium leading-[1.3] text-orion-fg">
              {sidecar?.prompt?.slice(0, 60) || item.name}
            </div>
            <div className="text-[11px] text-orion-fg-subtle">
              {shortDate(item.modifiedAt.toISOString())}
            </div>
          </div>
          <div
            className="absolute opacity-0 transition-opacity group-hover:opacity-100"
            style={{ top: 10, right: 10 }}
          >
            {pinSlot}
          </div>
        </div>
        {near && (
          <audio
            src={src}
            controls
            preload="none"
            className="mt-2 w-full"
            onClick={(e) => e.stopPropagation()}
          />
        )}
      </div>
    );
  }

  // ── Image / video card ────────────────────────────────────────────
  return (
    <div
      ref={ref}
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === "Enter") onOpen();
      }}
      data-testid="media-card"
      className="group relative cursor-pointer overflow-hidden border border-orion-border bg-orion-bg-secondary transition-colors hover:border-orion-border"
      style={{ breakInside: "avoid", marginBottom: 14, borderRadius: 10 }}
    >
      <div className="relative block w-full overflow-hidden bg-orion-bg-tertiary">
        {!near ? (
          // Cheap placeholder — no asset request until the card nears view.
          <div style={{ aspectRatio: "4 / 3" }} />
        ) : item.kind === "image" ? (
          <img
            src={src}
            alt={item.name}
            loading="lazy"
            decoding="async"
            className="block w-full"
          />
        ) : (
          <>
            <video
              src={src}
              preload="metadata"
              muted
              playsInline
              tabIndex={-1}
              className="block w-full"
              onLoadedMetadata={(e) => {
                e.currentTarget.currentTime = 0.001;
              }}
            />
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/20 opacity-0 transition-opacity group-hover:opacity-100">
              <Play className="h-7 w-7 fill-current text-white" />
            </div>
          </>
        )}
        {/* type badge */}
        <span
          className="rounded-6 absolute flex items-center gap-1.5 bg-black/60 text-[10px] font-medium text-white"
          style={{ top: 10, left: 10, padding: "4px 8px", backdropFilter: "blur(6px)" }}
        >
          <KindIcon className="h-[11px] w-[11px]" />
          {label}
        </span>
        {/* hover actions */}
        <div
          className={cn(
            "absolute flex transition-opacity",
            pinned ? "opacity-100" : "opacity-0 group-hover:opacity-100",
          )}
          style={{ top: 10, right: 10, gap: 4 }}
        >
          {pinSlot}
        </div>
      </div>

      {/* meta footer */}
      <div style={{ padding: "10px 12px 12px" }}>
        <div
          className="text-[12.5px] leading-[1.4] text-orion-fg"
          style={{
            display: "-webkit-box",
            WebkitLineClamp: 2,
            WebkitBoxOrient: "vertical",
            overflow: "hidden",
            marginBottom: 6,
          }}
        >
          {sidecar?.prompt || item.name}
        </div>
        <div className="flex items-center text-[10.5px] text-orion-fg-subtle" style={{ gap: 8 }}>
          {sidecar?.model && (
            <span className="rounded-4 bg-orion-bg-tertiary px-1.5 py-px text-[9.5px] text-orion-fg-muted">
              {sidecar.model}
            </span>
          )}
          <span className="ml-auto text-orion-fg-faint">
            {shortDate(item.modifiedAt.toISOString())}
          </span>
        </div>
      </div>
    </div>
  );
}
