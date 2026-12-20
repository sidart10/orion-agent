/**
 * MediaLightbox — the v3 lightbox overlay: dimmed blurred backdrop, media
 * area with prev/next round nav + close, 320px meta panel (title, Prompt box,
 * Details rows, actions).
 *
 * Grounded actions: "Show in Finder" (ghost — opens the containing folder;
 * pin is the panel's one gold), "Copy prompt" (when a sidecar prompt
 * exists), pin toggle. The mockup's Download/Share wait for real backends;
 * the "From session" row is omitted (no media → session linkage yet).
 * Esc closes, arrow keys navigate.
 */

"use client";

import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, X, Pin, Copy, Check } from "lucide-react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { cn } from "@/lib/utils";
import { revealInFinder } from "@/lib/ipc/filesystem";
import { useLibraryStore } from "@/stores/libraryStore";
import {
  formatBytes,
  loadSidecar,
  mediaPinPath,
  type MediaItem,
  type MediaSidecar,
} from "./media-utils";

export interface MediaLightboxProps {
  items: MediaItem[];
  index: number;
  onNavigate: (index: number) => void;
  onClose: () => void;
}

function MetaRow({ k, v }: { k: string; v: string }) {
  return (
    <div
      className="flex items-center justify-between border-t border-orion-border text-[12px] first:border-t-0"
      style={{ padding: "8px 0" }}
    >
      <span className="text-orion-fg-subtle">{k}</span>
      <span className="text-[11px] text-orion-fg">{v}</span>
    </div>
  );
}

export function MediaLightbox({
  items,
  index,
  onNavigate,
  onClose,
}: MediaLightboxProps) {
  const item = items[index];
  const [sidecar, setSidecar] = useState<MediaSidecar | null>(null);
  const [copied, setCopied] = useState(false);
  const isPinned = useLibraryStore((s) => s.isPinned);
  const togglePin = useLibraryStore((s) => s.togglePin);

  useEffect(() => {
    let cancelled = false;
    setSidecar(null);
    setCopied(false);
    if (item) {
      void loadSidecar(item.path).then((sc) => {
        if (!cancelled) setSidecar(sc);
      });
    }
    return () => {
      cancelled = true;
    };
  }, [item]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowLeft" && index > 0) onNavigate(index - 1);
      if (e.key === "ArrowRight" && index < items.length - 1)
        onNavigate(index + 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [index, items.length, onClose, onNavigate]);

  if (!item) return null;

  const src = convertFileSrc(item.path);
  const pinRel = mediaPinPath(item.path);
  const pinned = isPinned("media", pinRel);
  const title = item.name.replace(/\.[^.]+$/, "");
  const generated = sidecar?.timestamp
    ? new Date(sidecar.timestamp).toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : item.modifiedAt.toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        year: "numeric",
      });

  const copyPrompt = async () => {
    if (!sidecar?.prompt) return;
    try {
      await navigator.clipboard.writeText(sidecar.prompt);
      setCopied(true);
    } catch {
      /* clipboard unavailable */
    }
  };

  return (
    <div
      data-testid="media-lightbox"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/[0.88]"
      style={{ padding: "48px 80px", backdropFilter: "blur(12px)" }}
      onClick={onClose}
    >
      <div
        className="grid w-full"
        style={{ maxWidth: 1100, maxHeight: "90vh", gridTemplateColumns: "1fr 320px", gap: 20 }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Media area */}
        <div
          className="relative flex items-center justify-center overflow-hidden bg-black"
          style={{ borderRadius: 12, minHeight: 500 }}
        >
          {item.kind === "image" ? (
            <img src={src} alt={item.name} className="max-h-[85vh] w-full object-contain" />
          ) : item.kind === "video" ? (
            <video src={src} controls autoPlay={false} className="max-h-[85vh] w-full object-contain" />
          ) : (
            <audio src={src} controls className="w-4/5" />
          )}

          {index > 0 && (
            <button
              type="button"
              aria-label="Previous"
              onClick={() => onNavigate(index - 1)}
              className="rounded-dot absolute flex items-center justify-center border border-white/10 bg-black/60 text-white hover:bg-black/85"
              style={{ left: 16, top: "50%", transform: "translateY(-50%)", width: 40, height: 40, backdropFilter: "blur(6px)" }}
            >
              <ChevronLeft className="h-[18px] w-[18px]" />
            </button>
          )}
          {index < items.length - 1 && (
            <button
              type="button"
              aria-label="Next"
              onClick={() => onNavigate(index + 1)}
              className="rounded-dot absolute flex items-center justify-center border border-white/10 bg-black/60 text-white hover:bg-black/85"
              style={{ right: 16, top: "50%", transform: "translateY(-50%)", width: 40, height: 40, backdropFilter: "blur(6px)" }}
            >
              <ChevronRight className="h-[18px] w-[18px]" />
            </button>
          )}
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="rounded-card absolute flex items-center justify-center border border-white/10 bg-black/50 text-white hover:bg-black/80"
            style={{ top: 16, right: 16, width: 36, height: 36, backdropFilter: "blur(6px)" }}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Meta panel */}
        <aside
          className="rounded-card flex flex-col overflow-y-auto border border-orion-border bg-orion-bg-secondary"
          style={{ padding: 24, gap: 20, maxHeight: "90vh" }}
        >
          <h2 className="font-serif text-orion-fg" style={{ fontSize: 20, lineHeight: 1.25 }}>
            {sidecar?.prompt ? sidecar.prompt.slice(0, 80) : title}
          </h2>

          {sidecar?.prompt && (
            <div>
              <div className="text-[9px] font-semibold uppercase tracking-[0.14em] text-orion-fg-faint" style={{ marginBottom: 6 }}>
                Prompt
              </div>
              <div
                className="rounded-6 border border-orion-border bg-orion-bg-tertiary text-[11.5px] leading-[1.5] text-orion-fg"
                style={{ padding: "10px 12px" }}
              >
                {sidecar.prompt}
              </div>
            </div>
          )}

          <div>
            <div className="text-[9px] font-semibold uppercase tracking-[0.14em] text-orion-fg-faint" style={{ marginBottom: 6 }}>
              Details
            </div>
            {sidecar?.model && <MetaRow k="Model" v={sidecar.model} />}
            <MetaRow k="Generated" v={generated} />
            <MetaRow
              k="Size"
              v={[sidecar?.aspect_ratio, formatBytes(item.size)]
                .filter(Boolean)
                .join(" · ")}
            />
            <MetaRow k="File" v={item.name} />
          </div>

          <div
            className="mt-auto flex border-t border-orion-border"
            style={{ gap: 8, paddingTop: 20 }}
          >
            <button
              type="button"
              onClick={() =>
                void revealInFinder(item.path.replace(/[/\\][^/\\]+$/, ""))
              }
              className="rounded-6 flex flex-1 items-center justify-center gap-1.5 border border-orion-border bg-orion-bg-tertiary px-2 py-2 text-[12px] text-orion-fg-muted hover:text-orion-fg"
            >
              Show in Finder
            </button>
            {sidecar?.prompt && (
              <button
                type="button"
                onClick={() => void copyPrompt()}
                className="rounded-6 flex flex-1 items-center justify-center gap-1.5 border border-orion-border bg-orion-bg-tertiary px-2 py-2 text-[12px] text-orion-fg-muted hover:text-orion-fg"
              >
                {copied ? (
                  <>
                    <Check className="h-3 w-3" /> Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" /> Copy prompt
                  </>
                )}
              </button>
            )}
            <button
              type="button"
              aria-label={pinned ? "Unpin" : "Pin"}
              aria-pressed={pinned}
              data-testid="lightbox-pin"
              onClick={() => void togglePin("media", pinRel, !pinned)}
              className={cn(
                "rounded-6 flex items-center justify-center border px-3 py-2 text-orion-gold",
                pinned
                  ? "border-orion-gold/30 bg-orion-gold/[0.12]"
                  : "border-orion-border bg-orion-bg-tertiary opacity-70 hover:opacity-100",
              )}
            >
              <Pin className="h-3.5 w-3.5" fill={pinned ? "currentColor" : "none"} strokeWidth={1.5} />
            </button>
          </div>
        </aside>
      </div>
    </div>
  );
}
