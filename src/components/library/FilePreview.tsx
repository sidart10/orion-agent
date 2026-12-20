/**
 * FilePreview — the Library's right-pane renderer + EDITOR for a Resources
 * file (Obsidian-style: click a file in the tree, read AND edit it here —
 * Sid, 2026-06-09: "I should be able to edit the files here itself").
 *
 *   markdown     → Tiptap rich editor (standalone — no canvas couplings),
 *                  frontmatter preserved verbatim and shown as a table;
 *                  Raw = editable source textarea
 *   html         → Read = sandboxed srcDoc iframe (rendered page);
 *                  Raw = editable source textarea
 *   code / text  → CapabilityFileViewer (Read = rendered/Shiki,
 *                  Edit = source textarea)
 *   image/video/audio → asset-URL media element (not editable here)
 *   binary / huge     → fallback card with "Open in default app"
 *
 * All edits autosave (2s debounce + flush on unmount/file-switch) straight
 * to the vault file via plugin-fs — no canvas detour. Saving only ever
 * happens after a user edit (Tiptap's load-time setContent does not emit
 * update; textareas only fire onChange from typing) — never silently
 * normalize a file the user merely opened.
 */

"use client";

import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Pin, Loader2 } from "lucide-react";
import { readTextFile, writeTextFile, stat } from "@tauri-apps/plugin-fs";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui";
import { CapabilityFileViewer } from "@/components/markdown/CapabilityFileViewer";
import { FrontmatterTable } from "@/components/markdown/FrontmatterTable";
import {
  splitFrontmatter,
  splitRawFrontmatter,
} from "@/components/markdown/frontmatter";
import { resolveLocalMediaSrcs } from "@/components/canvas/editors/HtmlPreview";
import type { EditorContentOutput } from "@/components/canvas/editors/TiptapEditor";
import { resolveMediaSrc } from "@/lib/canvas/media-url";
import { classifyFile } from "@/lib/canvas/file-classifier";
import { revealInFinder } from "@/lib/ipc/filesystem";
import { useLibraryStore } from "@/stores/libraryStore";
import { logger } from "@/lib/logger";

const TiptapEditor = lazy(
  () => import("@/components/canvas/editors/TiptapEditor"),
);

/** Above this, skip inline text preview/editing. */
const MAX_TEXT_BYTES = 1_500_000;

/** Autosave debounce (canvas document-mode parity). */
const AUTO_SAVE_DELAY_MS = 2000;

export interface FilePreviewProps {
  /** Absolute path (plugin-fs readable/writable). */
  path: string;
  /** Vault-relative path (`Resources/...`) — the pin registry form. */
  rel: string;
  name: string;
}

type TextState =
  | { status: "loading" }
  | { status: "ready"; content: string }
  | { status: "binary" }
  | { status: "error" };

type SaveState = "idle" | "saving" | "saved" | "error";

function extOf(name: string): string {
  return name.split(".").pop()?.toLowerCase() ?? "";
}
function isHtmlFile(name: string): boolean {
  const e = extOf(name);
  return e === "html" || e === "htm";
}
function isMarkdownFile(name: string): boolean {
  const e = extOf(name);
  return e === "md" || e === "mdx";
}

function SaveIndicator({ state }: { state: SaveState }) {
  if (state === "saving") {
    return (
      <span className="inline-flex items-center gap-1.5 text-[10.5px] text-orion-fg-subtle">
        <Loader2 className="h-3 w-3 animate-spin" />
        Saving…
      </span>
    );
  }
  if (state === "saved") {
    return <span className="text-[10.5px] text-orion-success">Saved</span>;
  }
  if (state === "error") {
    return <span className="text-[10.5px] text-orion-error">Save failed</span>;
  }
  return <span className="text-[10px] text-orion-fg-faint">Editable</span>;
}

/**
 * Debounced autosave to `path`. Pending edits flush on unmount (file switch
 * unmounts the editor — LibraryColumn keys FilePreview by path).
 */
function useAutosave(path: string) {
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const timerRef = useRef<NodeJS.Timeout | null>(null);
  const latestRef = useRef<string | null>(null);

  const write = useCallback(
    async (text: string) => {
      setSaveState("saving");
      try {
        await writeTextFile(path, text);
        latestRef.current = null;
        setSaveState("saved");
      } catch (e) {
        logger.error(`[Library] save failed for ${path}:`, e);
        setSaveState("error");
      }
    },
    [path],
  );

  const writeRef = useRef(write);
  writeRef.current = write;

  const schedule = useCallback(
    (text: string) => {
      latestRef.current = text;
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        if (latestRef.current != null) void write(latestRef.current);
      }, AUTO_SAVE_DELAY_MS);
    },
    [write],
  );

  // Flush pending save on true unmount so a quick file-switch never drops edits.
  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      if (latestRef.current != null) void writeRef.current(latestRef.current);
    };
  }, []);

  return { saveState, schedule };
}

/** Header shared by the md/html editors — mirrors CapabilityFileViewer's. */
function EditorHeader({
  name,
  modes,
  mode,
  onMode,
  right,
}: {
  name: string;
  modes: readonly string[];
  mode: string;
  onMode: (m: string) => void;
  right: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-orion-border-subtle px-8 py-2">
      <span className="truncate text-[11px] font-medium text-orion-fg-muted">
        {name}
      </span>
      <div className="flex shrink-0 items-center gap-3">
        <div className="flex items-center gap-0.5 bg-orion-bg-tertiary p-0.5">
          {modes.map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => onMode(m)}
              className={cn(
                "px-2.5 py-0.5 text-[10.5px] font-medium capitalize transition-colors",
                mode === m
                  ? "bg-orion-surface text-orion-fg"
                  : "text-orion-fg-subtle hover:text-orion-fg-muted",
              )}
            >
              {m}
            </button>
          ))}
        </div>
        {right}
      </div>
    </div>
  );
}

/** Editable source textarea (the Raw mode of the md/html editors). */
function RawSourceEditor({
  name,
  value,
  onChange,
}: {
  name: string;
  value: string;
  onChange: (next: string) => void;
}) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-8 py-6">
      <textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        spellCheck={false}
        placeholder={`Write ${name}…`}
        className="h-full w-full resize-none bg-transparent font-mono text-[12.5px] leading-relaxed text-orion-fg outline-none placeholder:text-orion-fg-faint"
        style={{ maxWidth: 820 }}
      />
    </div>
  );
}

/**
 * Markdown editor — Tiptap (standalone) editing the BODY, with the raw
 * frontmatter block preserved verbatim on every save and rendered as a
 * read-only table above the editor (edit frontmatter in Raw mode).
 */
function MarkdownFileEditor({
  name,
  initial,
  rightSlot,
  onEdit,
}: {
  name: string;
  initial: string;
  rightSlot: React.ReactNode;
  onEdit: (full: string) => void;
}) {
  const [mode, setMode] = useState<"edit" | "raw">("edit");
  // Source of truth for the FULL file text (frontmatter + body).
  const contentRef = useRef(initial);
  // Seed snapshot for the Tiptap mount — re-cut when re-entering edit mode
  // so raw-mode edits show up; bumping the key remounts the editor.
  const [seed, setSeed] = useState(() => ({
    ...splitRawFrontmatter(initial),
    key: 0,
  }));
  const [rawValue, setRawValue] = useState(initial);

  const { frontmatter } = useMemo(
    () => splitFrontmatter(seed.fmRaw + seed.body),
    [seed],
  );

  const handleTiptapUpdate = (out: EditorContentOutput) => {
    const full = seed.fmRaw + out.markdown;
    contentRef.current = full;
    onEdit(full);
  };

  const switchMode = (m: string) => {
    if (m === mode) return;
    if (m === "raw") {
      setRawValue(contentRef.current);
    } else {
      setSeed((s) => ({
        ...splitRawFrontmatter(contentRef.current),
        key: s.key + 1,
      }));
    }
    setMode(m as "edit" | "raw");
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <EditorHeader
        name={name}
        modes={["edit", "raw"] as const}
        mode={mode}
        onMode={switchMode}
        right={rightSlot}
      />
      {mode === "raw" ? (
        <RawSourceEditor
          name={name}
          value={rawValue}
          onChange={(next) => {
            setRawValue(next);
            contentRef.current = next;
            onEdit(next);
          }}
        />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          {frontmatter && (
            <div className="px-8 pt-6" style={{ maxWidth: 820 }}>
              <FrontmatterTable data={frontmatter} />
            </div>
          )}
          <Suspense
            fallback={
              <div className="flex justify-center pt-10">
                <div className="rounded-dot h-5 w-5 animate-spin border-2 border-orion-gold border-t-transparent" />
              </div>
            }
          >
            <TiptapEditor
              key={seed.key}
              standalone
              initialContent={seed.body}
              format="markdown"
              onUpdate={handleTiptapUpdate}
              placeholder="Start writing…"
            />
          </Suspense>
        </div>
      )}
    </div>
  );
}

/**
 * HTML editor — Read = the rendered PAGE in a sandboxed srcDoc iframe
 * (opaque-origin, allow-scripts only, local media refs rewritten via
 * resolveLocalMediaSrcs). Raw = editable source. Edits re-render the page
 * when switching back to Read.
 */
function HtmlFileEditor({
  name,
  path,
  initial,
  rightSlot,
  onEdit,
}: {
  name: string;
  path: string;
  initial: string;
  rightSlot: React.ReactNode;
  onEdit: (full: string) => void;
}) {
  const [mode, setMode] = useState<"read" | "raw">("read");
  const contentRef = useRef(initial);
  const [docContent, setDocContent] = useState(initial);
  const [rawValue, setRawValue] = useState(initial);

  const srcDoc = useMemo(
    () => resolveLocalMediaSrcs(docContent, path),
    [docContent, path],
  );

  const switchMode = (m: string) => {
    if (m === mode) return;
    if (m === "raw") setRawValue(contentRef.current);
    else setDocContent(contentRef.current);
    setMode(m as "read" | "raw");
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <EditorHeader
        name={name}
        modes={["read", "raw"] as const}
        mode={mode}
        onMode={switchMode}
        right={rightSlot}
      />
      {mode === "read" ? (
        <iframe
          srcDoc={srcDoc}
          sandbox="allow-scripts"
          title={name}
          data-testid="library-html-frame"
          className="min-h-0 w-full flex-1 border-0 bg-orion-surface"
        />
      ) : (
        <RawSourceEditor
          name={name}
          value={rawValue}
          onChange={(next) => {
            setRawValue(next);
            contentRef.current = next;
            onEdit(next);
          }}
        />
      )}
    </div>
  );
}

export function FilePreview({ path, rel, name }: FilePreviewProps) {
  const kind = classifyFile(name);
  const isMedia = kind === "image" || kind === "video" || kind === "audio";
  const pinType = isMedia ? "media" : "artifact";

  const isPinned = useLibraryStore((s) => s.isPinned);
  const togglePin = useLibraryStore((s) => s.togglePin);
  const pinned = isPinned(pinType, rel);

  const [text, setText] = useState<TextState>({ status: "loading" });
  const { saveState, schedule } = useAutosave(path);
  // CapabilityFileViewer's textarea is controlled — mirror its content here.
  const [editedContent, setEditedContent] = useState<string | null>(null);

  useEffect(() => {
    if (isMedia) return;
    let cancelled = false;
    setText({ status: "loading" });
    (async () => {
      try {
        const info = await stat(path);
        if (cancelled) return;
        if ((info.size ?? 0) > MAX_TEXT_BYTES) {
          setText({ status: "binary" });
          return;
        }
        const content = await readTextFile(path);
        if (cancelled) return;
        // NUL byte = not text — fall back instead of dumping mojibake.
        if (content.includes("\u0000")) {
          setText({ status: "binary" });
          return;
        }
        setText({ status: "ready", content });
      } catch (e) {
        if (cancelled) return;
        logger.warn(`[Library] preview read failed for ${path}:`, e);
        setText({ status: "error" });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [path, isMedia]);

  const pinButton = (
    <button
      type="button"
      aria-label={pinned ? `Unpin ${name}` : `Pin ${name}`}
      aria-pressed={pinned}
      data-testid="library-preview-pin"
      onClick={() => void togglePin(pinType, rel, !pinned)}
      className={cn(
        "shrink-0 text-orion-gold transition-opacity",
        pinned ? "opacity-90 hover:opacity-100" : "opacity-40 hover:opacity-100",
      )}
    >
      <Pin className="h-4 w-4" fill={pinned ? "currentColor" : "none"} strokeWidth={1.5} />
    </button>
  );

  const headerActions = (
    <div className="flex items-center gap-3">
      <SaveIndicator state={saveState} />
      {pinButton}
    </div>
  );

  // ── Media kinds — asset-URL elements, no text editing here ────────
  if (isMedia) {
    const src = resolveMediaSrc(path);
    return (
      <div data-testid="library-file-preview" style={{ padding: "32px 40px 56px" }}>
        <div className="flex items-center justify-between gap-4" style={{ marginBottom: 20 }}>
          <div className="min-w-0">
            <p className="text-[11px] text-orion-fg-faint">{rel}</p>
            <h1 className="truncate font-serif text-[22px] text-orion-fg">{name}</h1>
          </div>
          {pinButton}
        </div>
        {kind === "image" ? (
          <img
            src={src}
            alt={name}
            className="max-w-full bg-orion-bg-tertiary object-contain"
            style={{ maxHeight: "70vh" }}
          />
        ) : kind === "video" ? (
          <video
            src={src}
            controls
            className="max-w-full bg-orion-bg-tertiary"
            style={{ maxHeight: "70vh" }}
          />
        ) : (
          <audio src={src} controls className="w-full" />
        )}
      </div>
    );
  }

  // ── Binary / unreadable — grounded fallback ───────────────────────
  if (text.status === "binary" || text.status === "error") {
    return (
      <div data-testid="library-file-preview" style={{ padding: "32px 40px 56px" }}>
        <p className="text-[11px] text-orion-fg-faint">{rel}</p>
        <h1 className="font-serif text-[22px] text-orion-fg">{name}</h1>
        <p className="text-[13px] text-orion-fg-muted" style={{ marginTop: 12 }}>
          {text.status === "binary"
            ? "This file is too large or not previewable here."
            : "Couldn’t read this file."}
        </p>
        <div className="flex items-center gap-3" style={{ marginTop: 16 }}>
          {pinButton}
          <Button variant="secondary" size="sm" onClick={() => void revealInFinder(path)}>
            Open in default app
          </Button>
        </div>
      </div>
    );
  }

  // ── Text / markdown / code / html — render AND edit in place ─────
  return (
    <div
      data-testid="library-file-preview"
      className="flex h-full min-h-0 flex-col"
      style={{ padding: "24px 40px 40px" }}
    >
      <p className="text-[11px] text-orion-fg-faint" style={{ marginBottom: 8 }}>
        {rel}
      </p>
      {text.status === "loading" ? (
        <div className="flex justify-center pt-10">
          <div className="rounded-dot h-5 w-5 animate-spin border-2 border-orion-gold border-t-transparent" />
        </div>
      ) : isMarkdownFile(name) ? (
        <MarkdownFileEditor
          name={name}
          initial={text.content}
          rightSlot={headerActions}
          onEdit={schedule}
        />
      ) : isHtmlFile(name) ? (
        <HtmlFileEditor
          name={name}
          path={path}
          initial={text.content}
          rightSlot={headerActions}
          onEdit={schedule}
        />
      ) : (
        <CapabilityFileViewer
          fileName={name}
          content={editedContent ?? text.content}
          editable
          onChange={(next) => {
            setEditedContent(next);
            schedule(next);
          }}
          rightSlot={headerActions}
          emptyHint="This file is empty."
        />
      )}
    </div>
  );
}
