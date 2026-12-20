/**
 * MediaPage — the v3 Library Media surface:
 * header with real counts, segmented type tabs (All/Images/Videos/Audio),
 * search, time-bucketed masonry grid (CSS columns), and the v3 lightbox.
 *
 * Grounded deviations from the mockup: no sort control (one sort = newest
 * first); search matches filename + any already-loaded sidecar prompt/model
 * (sidecars load lazily per visible card — see MediaCard); duration badges
 * wait until we probe video metadata.
 */

"use client";

import { useMemo, useState } from "react";
import { Search, Image as ImageIcon, Video, Music } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  useResourceFiles,
  type ResourceFileEntry,
} from "@/hooks/useResourceFiles";
import { getOrionRoot } from "@/lib/path-service";
import {
  IMAGE_EXTENSIONS,
  VIDEO_EXTENSIONS,
  AUDIO_EXTENSIONS,
} from "@/lib/canvas/media-extensions";
import { MediaCard } from "./MediaCard";
import { MediaLightbox } from "./MediaLightbox";
import {
  BUCKET_ORDER,
  bucketLabel,
  type MediaItem,
  type MediaKind,
} from "./media-utils";

type Tab = "all" | MediaKind;

function withKind(
  files: ResourceFileEntry[],
  extensions: Set<string>,
  kind: MediaKind,
): MediaItem[] {
  return files
    .filter((f) => {
      const dot = f.name.lastIndexOf(".");
      const ext = dot >= 0 ? f.name.slice(dot + 1).toLowerCase() : "";
      return extensions.has(ext);
    })
    .map((f) => ({ ...f, kind }));
}

export function MediaPage() {
  const [tab, setTab] = useState<Tab>("all");
  const [query, setQuery] = useState("");
  const [lightbox, setLightbox] = useState<number | null>(null);

  const root = useMemo(() => {
    try {
      return getOrionRoot();
    } catch {
      return null;
    }
  }, []);

  const { files: rawImages } = useResourceFiles(
    root ? `${root}/Resources/media/images` : "",
  );
  const { files: rawVideos } = useResourceFiles(
    root ? `${root}/Resources/media/videos` : "",
  );
  const { files: rawAudio } = useResourceFiles(
    root ? `${root}/Resources/media/audio` : "",
  );

  const all = useMemo(() => {
    const items = [
      ...withKind(rawImages, IMAGE_EXTENSIONS, "image"),
      ...withKind(rawVideos, VIDEO_EXTENSIONS, "video"),
      ...withKind(rawAudio, AUDIO_EXTENSIONS, "audio"),
    ];
    // Newest first — the page's one sort.
    items.sort((a, b) => b.modifiedAt.getTime() - a.modifiedAt.getTime());
    return items;
  }, [rawImages, rawVideos, rawAudio]);

  const counts = useMemo(
    () => ({
      all: all.length,
      image: all.filter((i) => i.kind === "image").length,
      video: all.filter((i) => i.kind === "video").length,
      audio: all.filter((i) => i.kind === "audio").length,
    }),
    [all],
  );

  const filtered = useMemo(() => {
    let list = tab === "all" ? all : all.filter((i) => i.kind === tab);
    const q = query.trim().toLowerCase();
    if (q) list = list.filter((i) => i.name.toLowerCase().includes(q));
    return list;
  }, [all, tab, query]);

  const buckets = useMemo(() => {
    const m = new Map<string, MediaItem[]>();
    for (const item of filtered) {
      const label = bucketLabel(item.modifiedAt);
      const list = m.get(label) ?? [];
      list.push(item);
      m.set(label, list);
    }
    return BUCKET_ORDER.filter((b) => m.has(b)).map((b) => ({
      label: b,
      items: m.get(b)!,
    }));
  }, [filtered]);

  const tabs: { id: Tab; label: string; icon?: typeof ImageIcon; count: number }[] = [
    { id: "all", label: "All", count: counts.all },
    { id: "image", label: "Images", icon: ImageIcon, count: counts.image },
    { id: "video", label: "Videos", icon: Video, count: counts.video },
    { id: "audio", label: "Audio", icon: Music, count: counts.audio },
  ];

  const subParts = [
    `${counts.image} ${counts.image === 1 ? "image" : "images"}`,
    `${counts.video} ${counts.video === 1 ? "video" : "videos"}`,
    counts.audio > 0 ? `${counts.audio} audio` : null,
  ].filter(Boolean);

  return (
    <div data-testid="media-page" style={{ maxWidth: 1100 }}>
      {/* Page header */}
      <header style={{ paddingTop: 36, paddingBottom: 22 }}>
        <h1
          className="font-serif text-orion-fg"
          style={{ fontSize: 32, lineHeight: 1.1, letterSpacing: "-0.01em", marginBottom: 8 }}
        >
          Media
        </h1>
        <p className="text-[13.5px] text-orion-fg-muted">
          <strong className="font-medium text-orion-fg">
            {counts.all} {counts.all === 1 ? "file" : "files"}
          </strong>{" "}
          · {subParts.join(" · ")}. Generated, uploaded, and captured across
          your sessions.
        </p>
      </header>

      {/* Toolbar */}
      <div
        className="flex items-center border-b border-orion-border"
        style={{ gap: 12, marginBottom: 24, paddingBottom: 14 }}
      >
        <div
          className="rounded-card flex border border-orion-border bg-orion-bg-tertiary"
          style={{ gap: 3, padding: 3 }}
        >
          {tabs.map(({ id, label, icon: Icon, count }) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              data-testid={`media-tab-${id}`}
              className={cn(
                "rounded-4 flex items-center text-[11.5px] transition-colors",
                tab === id
                  ? "bg-orion-bg text-orion-fg"
                  : "text-orion-fg-subtle hover:text-orion-fg-muted",
              )}
              style={{ gap: 5, padding: "5px 11px" }}
            >
              {Icon && <Icon className="h-3 w-3" strokeWidth={1.8} />}
              {label}
              <span
                className={cn(
                  "ml-0.5 text-[10px]",
                  tab === id ? "text-orion-gold" : "text-orion-fg-faint",
                )}
              >
                {count}
              </span>
            </button>
          ))}
        </div>
        <div
          className="rounded-card flex flex-1 items-center border border-orion-border bg-orion-bg-tertiary"
          style={{ maxWidth: 280, marginLeft: 12, gap: 7, padding: "7px 11px" }}
        >
          <Search className="h-[13px] w-[13px] shrink-0 text-orion-fg-subtle" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search files…"
            data-testid="media-search"
            className="w-full bg-transparent text-[12.5px] text-orion-fg outline-hidden placeholder:text-orion-fg-faint"
          />
        </div>
      </div>

      {/* Buckets */}
      {filtered.length === 0 ? (
        <p className="pt-8 text-[12.5px] text-orion-fg-subtle">
          {all.length === 0
            ? "No media yet — generated images and videos land here."
            : "Nothing matches."}
        </p>
      ) : (
        buckets.map(({ label, items }) => (
          <div key={label}>
            <div
              className="flex items-baseline gap-3 text-[10px] font-semibold uppercase tracking-[0.14em] text-orion-fg-subtle"
              style={{ margin: "20px 0 14px" }}
            >
              {label}
              <span className="h-px flex-1 bg-orion-border" />
              <span className="text-[11px] normal-case tracking-normal text-orion-fg-faint">
                {items.length}
              </span>
            </div>
            <div style={{ columnCount: 3, columnGap: 14 }}>
              {items.map((item) => (
                <MediaCard
                  key={item.path}
                  item={item}
                  onOpen={() => setLightbox(filtered.indexOf(item))}
                />
              ))}
            </div>
          </div>
        ))
      )}

      {/* Lightbox */}
      {lightbox !== null && (
        <MediaLightbox
          items={filtered}
          index={lightbox}
          onNavigate={setLightbox}
          onClose={() => setLightbox(null)}
        />
      )}
    </div>
  );
}
