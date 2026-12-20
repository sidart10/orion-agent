/**
 * LibraryTree — the Library's left rail, rebuilt 2026-06-09 per Sid's
 * redirect: the Library is the RESOURCES CABINET, not a PARA category hub.
 *
 * Three sections, separated by whitespace + uppercase labels (no divider
 * hairlines, per no-decorative-lines):
 *
 *   PINNED    — the real pin registry as shortcut rows (click → landing)
 *   RESOURCES — an Obsidian-style lazy file tree of the vault `Resources/`
 *               dir (folders expand/collapse; files preview in the right
 *               pane; `contacts` + `media` are special rows that open their
 *               rich views). Folder rows carry a hover pin-slot.
 *   ARCHIVE   — one row → the Archive hub (archived projects/areas).
 *
 * Projects / Areas / Inbox rows were removed — Projects has its own surface
 * and Inbox had no meaning here.
 *
 * Locked-rule deviations from mockups: no italics, Inter only (no serif),
 * radii via carve-out markers, layout-critical dims inline (Tailwind
 * arbitrary-class scanner gotcha).
 */

"use client";

import { useEffect, useMemo } from "react";
import {
  Pin,
  Archive,
  Search,
  Users,
  Image as ImageIcon,
  Folder,
  ChevronRight,
  FileText,
  Film,
  Music,
  Code2,
  Table2,
  LayoutGrid,
} from "lucide-react";
import type { DirEntry } from "@tauri-apps/plugin-fs";
import { cn } from "@/lib/utils";
import { useFileTree } from "@/hooks/useFileTree";
import { getResourcesDir, isPathServiceReady } from "@/lib/path-service";
import { classifyFile, type FileKind } from "@/lib/canvas/file-classifier";
import {
  useLibraryStore,
  type LibrarySelection,
} from "@/stores/libraryStore";
import type { LibraryPin } from "@/lib/ipc/library";
import { PIN_TYPE_ICONS } from "./LibraryCards";

const FILE_KIND_ICONS: Record<
  FileKind,
  React.ComponentType<{ className?: string; strokeWidth?: number }>
> = {
  image: ImageIcon,
  video: Film,
  audio: Music,
  artifact: Code2,
  data: Table2,
  doc: FileText,
  other: FileText,
};

/** Top-level Resources dirs that open rich views instead of expanding. */
const SPECIAL_DIRS = new Set(["contacts", "media"]);

interface FlatRow {
  entry: DirEntry;
  /** Path relative to Resources/ (matches useFileTree childEntries keys). */
  rel: string;
  depth: number;
  isExpanded: boolean;
}

/** Flatten the lazy tree (folders first, alpha) honoring expansion state. */
function flattenTree(
  entries: DirEntry[],
  childEntries: Record<string, DirEntry[]>,
  expandedPaths: Set<string>,
): FlatRow[] {
  const out: FlatRow[] = [];
  const walk = (items: DirEntry[], parent: string, depth: number) => {
    const sorted = [...items].sort((a, b) => {
      if (a.isDirectory && !b.isDirectory) return -1;
      if (!a.isDirectory && b.isDirectory) return 1;
      return (a.name ?? "").localeCompare(b.name ?? "");
    });
    for (const entry of sorted) {
      const rel = parent ? `${parent}/${entry.name}` : (entry.name ?? "");
      const isExpanded = expandedPaths.has(rel);
      out.push({ entry, rel, depth, isExpanded });
      if (entry.isDirectory && isExpanded && !SPECIAL_DIRS.has(rel)) {
        const children = childEntries[rel] ?? [];
        if (children.length > 0) walk(children, rel, depth + 1);
      }
    }
  };
  walk(entries, "", 0);
  return out;
}

function SectionLabel({ text }: { text: string }) {
  return (
    <div
      className="text-[10px] font-semibold uppercase tracking-[0.1em] text-orion-fg-faint"
      style={{ padding: "0 12px 6px" }}
    >
      {text}
    </div>
  );
}

/** Shared row shell — 28px rows, gold active treatment. */
function TreeRow({
  active,
  onClick,
  indent = 0,
  testId,
  title,
  children,
}: {
  active: boolean;
  onClick: () => void;
  indent?: number;
  testId: string;
  title?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      data-testid={testId}
      title={title}
      aria-current={active ? "true" : undefined}
      className={cn(
        "rounded-6 group flex w-full items-center gap-1.5 text-left text-[13px] transition-colors",
        active
          ? "bg-orion-gold/[0.12] font-medium text-orion-gold"
          : "text-orion-fg-muted hover:bg-orion-gold/[0.06] hover:text-orion-fg",
      )}
      style={{
        paddingTop: 5,
        paddingBottom: 5,
        paddingRight: 8,
        paddingLeft: 10 + indent * 14,
      }}
    >
      {children}
    </button>
  );
}

export interface LibraryTreeProps {
  archiveCount: number;
  contactsCount: number;
  selection: LibrarySelection;
  onSelect: (sel: LibrarySelection) => void;
  /** Pin → navigation resolver (LibraryColumn). Undefined = no surface. */
  getPinAction: (pin: LibraryPin) => (() => void) | undefined;
}

export function LibraryTree({
  archiveCount,
  contactsCount,
  selection,
  onSelect,
  getPinAction,
}: LibraryTreeProps) {
  const search = useLibraryStore((s) => s.search);
  const setSearch = useLibraryStore((s) => s.setSearch);
  const pins = useLibraryStore((s) => s.pins);
  const isPinned = useLibraryStore((s) => s.isPinned);
  const togglePin = useLibraryStore((s) => s.togglePin);

  const resourcesDir = isPathServiceReady() ? getResourcesDir() : null;
  const { entries, childEntries, isLoading, error, toggleExpand, expandedPaths } =
    useFileTree(resourcesDir);

  const rows = useMemo(
    () => flattenTree(entries, childEntries, expandedPaths),
    [entries, childEntries, expandedPaths],
  );

  const sortedPins = useMemo(
    () =>
      [...pins].sort((a, b) => Date.parse(b.pinnedAt) - Date.parse(a.pinnedAt)),
    [pins],
  );

  // Folder-pin navigation: expand the tree down to the requested folder
  // (one-shot store request — pins are live shortcuts, not group entries).
  const reveal = useLibraryStore((s) => s.reveal);
  const clearReveal = useLibraryStore((s) => s.clearReveal);
  useEffect(() => {
    if (!reveal) return;
    const segments = reveal.split("/").filter(Boolean);
    let prefix = "";
    for (const seg of segments) {
      prefix = prefix ? `${prefix}/${seg}` : seg;
      if (!expandedPaths.has(prefix)) void toggleExpand(prefix);
    }
    clearReveal();
    // Best-effort scroll once the rows render.
    const target = reveal;
    setTimeout(() => {
      document
        .querySelector(`[data-testid="library-folder-row"][title="${CSS.escape(target)}"]`)
        ?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 250);
  }, [reveal, expandedPaths, toggleExpand, clearReveal]);

  return (
    <aside
      data-testid="library-tree"
      className="flex h-full min-h-0 flex-col overflow-y-auto border-r border-orion-border bg-orion-bg-secondary"
    >
      <div style={{ padding: "24px 20px 16px" }}>
        <h2 className="text-[15px] font-semibold text-orion-fg">Library</h2>
        <p className="mt-1 text-[12px] text-orion-fg-subtle">
          Everything you&rsquo;ve saved
        </p>
      </div>

      <div
        className="rounded-4 flex items-center gap-2 border border-orion-border bg-orion-bg-tertiary"
        style={{ margin: "0 16px 18px", padding: "6px 10px" }}
      >
        <Search className="h-3 w-3 shrink-0 text-orion-fg-subtle" />
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search the library…"
          data-testid="library-search"
          className="w-full bg-transparent text-[12px] text-orion-fg outline-hidden placeholder:text-orion-fg-faint"
        />
      </div>

      <nav style={{ padding: "0 8px" }}>
        {/* ── PINNED ─────────────────────────────────────────────── */}
        <SectionLabel text="Pinned" />
        <TreeRow
          active={selection.kind === "pinned"}
          onClick={() => onSelect({ kind: "pinned" })}
          testId="library-row-pinned"
        >
          <Pin className="h-3.5 w-3.5 shrink-0 opacity-85" />
          <span className="flex-1 truncate">All pins</span>
          <span
            className={cn(
              "text-[10px] tabular-nums",
              selection.kind === "pinned"
                ? "text-orion-gold opacity-70"
                : "text-orion-fg-faint",
            )}
          >
            {pins.length}
          </span>
        </TreeRow>
        {/* Pin shortcut rows — each pin navigates to its target (file
            preview / contact detail / tree reveal). Pins whose target has
            no Library surface (e.g. Projects/ folders) fall back to the
            landing, where their card + unpin live. */}
        {sortedPins.slice(0, 6).map((pin) => {
          const Icon = PIN_TYPE_ICONS[pin.pinType] ?? FileText;
          const name = pin.path.split("/").pop() ?? pin.path;
          const action = getPinAction(pin);
          const active =
            selection.kind === "file" && selection.rel === pin.path;
          return (
            <TreeRow
              key={`${pin.pinType}:${pin.path}`}
              active={active}
              onClick={action ?? (() => onSelect({ kind: "pinned" }))}
              indent={1}
              testId={`library-pin-row-${pin.pinType}`}
              title={pin.path}
            >
              <Icon className="h-3.5 w-3.5 shrink-0 opacity-70" />
              <span className="flex-1 truncate">{name}</span>
            </TreeRow>
          );
        })}

        {/* ── RESOURCES ──────────────────────────────────────────── */}
        <div style={{ height: 18 }} />
        <SectionLabel text="Resources" />
        {/* Faceted browse of the typed DB rows + capture files (R6) — the
            "filter layer" over the cabinet, not a new top-level section. */}
        <TreeRow
          active={selection.kind === "resources"}
          onClick={() => onSelect({ kind: "resources" })}
          testId="library-row-resources"
        >
          <LayoutGrid className="h-3.5 w-3.5 shrink-0 opacity-85" />
          <span className="flex-1 truncate">All resources</span>
        </TreeRow>
        {isLoading && rows.length === 0 ? (
          <p className="text-[12px] text-orion-fg-subtle" style={{ padding: "4px 12px" }}>
            Loading…
          </p>
        ) : error ? (
          <p className="text-[12px] text-orion-fg-subtle" style={{ padding: "4px 12px" }}>
            Couldn&rsquo;t read Resources
          </p>
        ) : null}
        {rows.map(({ entry, rel, depth, isExpanded }) => {
          const name = entry.name ?? "";
          // contacts / media → rich-view rows (no expansion).
          if (depth === 0 && entry.isDirectory && SPECIAL_DIRS.has(name)) {
            const kind = name as "contacts" | "media";
            const Icon = kind === "contacts" ? Users : ImageIcon;
            const active = selection.kind === kind;
            return (
              <TreeRow
                key={rel}
                active={active}
                onClick={() => onSelect({ kind })}
                testId={`library-row-${kind}`}
              >
                <span className="w-3.5 shrink-0" />
                <Icon className="h-3.5 w-3.5 shrink-0 opacity-85" />
                <span className="flex-1 truncate capitalize">{name}</span>
                {kind === "contacts" && (
                  <span className="text-[10px] tabular-nums text-orion-fg-faint">
                    {contactsCount}
                  </span>
                )}
              </TreeRow>
            );
          }

          if (entry.isDirectory) {
            const pinRel = `Resources/${rel}`;
            const pinned = isPinned("folder", pinRel);
            return (
              <TreeRow
                key={rel}
                active={false}
                onClick={() => void toggleExpand(rel)}
                indent={depth}
                testId="library-folder-row"
                title={rel}
              >
                <ChevronRight
                  className={cn(
                    "h-3 w-3 shrink-0 text-orion-fg-faint transition-transform",
                    isExpanded && "rotate-90",
                  )}
                />
                <Folder className="h-3.5 w-3.5 shrink-0 opacity-85" />
                <span className="flex-1 truncate">{name}</span>
                <span
                  role="button"
                  tabIndex={-1}
                  aria-label={pinned ? `Unpin ${name}` : `Pin ${name}`}
                  data-testid="library-tree-pin"
                  onClick={(e) => {
                    e.stopPropagation();
                    void togglePin("folder", pinRel, !pinned);
                  }}
                  className={cn(
                    "shrink-0 text-orion-gold transition-opacity",
                    pinned
                      ? "opacity-90 hover:opacity-100"
                      : "opacity-0 hover:opacity-100 group-hover:opacity-60",
                  )}
                >
                  <Pin
                    className="h-3 w-3"
                    fill={pinned ? "currentColor" : "none"}
                    strokeWidth={1.5}
                  />
                </span>
              </TreeRow>
            );
          }

          const FileIcon = FILE_KIND_ICONS[classifyFile(name)];
          const abs = `${resourcesDir}/${rel}`;
          const active = selection.kind === "file" && selection.path === abs;
          return (
            <TreeRow
              key={rel}
              active={active}
              onClick={() =>
                onSelect({ kind: "file", path: abs, rel: `Resources/${rel}`, name })
              }
              indent={depth}
              testId="library-file-row"
              title={rel}
            >
              <span className="w-3 shrink-0" />
              <FileIcon className="h-3.5 w-3.5 shrink-0 opacity-70" />
              <span className="flex-1 truncate">{name}</span>
            </TreeRow>
          );
        })}

        {/* ── ARCHIVE ────────────────────────────────────────────── */}
        <div style={{ height: 18 }} />
        <SectionLabel text="Archive" />
        <TreeRow
          active={selection.kind === "archive"}
          onClick={() => onSelect({ kind: "archive" })}
          testId="library-row-archive"
        >
          <Archive className="h-3.5 w-3.5 shrink-0 opacity-85" />
          <span className="flex-1 truncate">Archived work</span>
          <span
            className={cn(
              "text-[10px] tabular-nums",
              selection.kind === "archive"
                ? "text-orion-gold opacity-70"
                : "text-orion-fg-faint",
            )}
          >
            {archiveCount}
          </span>
        </TreeRow>
      </nav>

      <div
        className="rounded-4 mt-auto bg-orion-bg-tertiary text-[12px] leading-[1.55] text-orion-fg-subtle"
        style={{ margin: "16px 16px 16px", padding: "12px 14px" }}
      >
        <span className="mr-1.5 text-[10px] font-semibold uppercase tracking-[0.1em] text-orion-fg-muted">
          About pinning
        </span>
        Pin folders from the tree and files from their preview — pinned items
        gather under Pinned.
      </div>
    </aside>
  );
}
