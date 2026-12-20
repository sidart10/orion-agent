/**
 * ResourcesBrowse — the Library's faceted resource browse (Phase 8 / R6).
 *
 * The locked cabinet (Pinned + Resources tree + Archive) stays the left rail;
 * this is the RIGHT pane the "All resources" row opens — it makes the Library
 * stop ignoring the DB. Filed resources (para_resources rows + R2 capture
 * files) are filterable by type / source / tag / date; a Needs-review toggle
 * surfaces the capture queue awaiting the user's accept decision (R5 adds the
 * accept actions on this same surface).
 *
 * Locked-rule notes: Orion tokens only; rounded-pill / rounded-card carve-out
 * classes (Tailwind rounded-* is stripped); `font-serif` (resolves to Inter) =
 * the page H1 only; gold is scarce (active facet + the heading icon);
 * layout-critical dims inline.
 */

"use client";

import { useMemo, useState } from "react";
import {
  Library as LibraryIcon,
  Bookmark,
  FileText,
  Mic,
  StickyNote,
  Layers,
  Globe,
  Clock,
  Inbox as InboxIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui";
import { startSkillInChat } from "@/lib/studio/studioActions";
import { useLibraryStore, type LibrarySelection } from "@/stores/libraryStore";
import {
  filterResourceItems,
  EMPTY_RESOURCE_FILTER,
  type ResourceFacetItem,
  type ResourceFacets,
  type ResourceFilter,
  type DateRange,
} from "@/lib/para/queries/resources";
import { useResourceBrowse } from "./useResourceBrowse";

const TYPE_ICONS: Record<
  string,
  React.ComponentType<{ className?: string; strokeWidth?: number }>
> = {
  bookmark: Bookmark,
  paper: FileText,
  transcript: Mic,
  note: StickyNote,
  collection: Layers,
};

function typeIcon(type: string | null) {
  return (type && TYPE_ICONS[type]) || FileText;
}

const DATE_LABELS: Record<DateRange, string> = {
  all: "Any time",
  "30d": "30 days",
  "7d": "7 days",
};

/** One facet pill — gold when active, hairline-bordered otherwise. */
function FacetPill({
  active,
  onClick,
  testId,
  children,
}: {
  active: boolean;
  onClick: () => void;
  testId?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      data-testid={testId}
      aria-pressed={active}
      className={cn(
        "rounded-pill inline-flex items-center gap-1.5 border px-3 py-[5px] text-[11px] transition-colors",
        active
          ? "border-transparent bg-orion-gold/[0.12] font-medium text-orion-gold"
          : "border-orion-border text-orion-fg-subtle hover:border-orion-fg-faint hover:text-orion-fg-muted",
      )}
    >
      {children}
    </button>
  );
}

function FacetRow({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-start gap-3" style={{ marginTop: 10 }}>
      <span
        className="shrink-0 text-[10px] font-semibold uppercase tracking-[0.1em] text-orion-fg-faint"
        style={{ paddingTop: 7, width: 56 }}
      >
        {label}
      </span>
      <div className="flex flex-wrap items-center gap-1.5">{children}</div>
    </div>
  );
}

function ResourceCard({
  item,
  onClick,
}: {
  item: ResourceFacetItem;
  onClick: (() => void) | undefined;
}) {
  const Icon = typeIcon(item.resourceType);
  const date = item.date ? new Date(item.date) : null;
  const dateLabel =
    date && !Number.isNaN(date.getTime())
      ? date.toLocaleDateString(undefined, { month: "short", day: "numeric" })
      : null;
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={!onClick}
      data-testid="resource-card"
      data-origin={item.origin}
      className={cn(
        "rounded-card group flex w-full flex-col gap-2 border border-orion-border bg-orion-surface text-left transition-colors",
        onClick
          ? "hover:border-orion-gold/40 hover:bg-orion-gold/[0.04]"
          : "cursor-default",
      )}
      style={{ padding: "14px 16px" }}
    >
      <div className="flex items-center gap-2">
        <Icon
          className="h-4 w-4 shrink-0 text-orion-fg-muted"
          strokeWidth={1.6}
        />
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-orion-fg">
          {item.title}
        </span>
        {item.origin === "review" && (
          <span className="rounded-pill bg-orion-warning/15 px-2 py-0.5 text-[10px] font-medium text-orion-warning">
            Needs review
          </span>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-orion-fg-subtle">
        {item.resourceType && (
          <span className="capitalize text-orion-fg-muted">
            {item.resourceType}
          </span>
        )}
        {item.sourceHost && (
          <span className="inline-flex items-center gap-1 truncate">
            <Globe className="h-3 w-3 shrink-0" strokeWidth={1.6} />
            {item.sourceHost}
          </span>
        )}
        {dateLabel && (
          <span className="inline-flex items-center gap-1">
            <Clock className="h-3 w-3 shrink-0" strokeWidth={1.6} />
            {dateLabel}
          </span>
        )}
      </div>

      {item.tags.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {item.tags.slice(0, 5).map((tag) => (
            <span
              key={tag}
              className="rounded-pill bg-orion-bg-tertiary px-2 py-0.5 text-[10px] text-orion-fg-muted"
            >
              {tag}
            </span>
          ))}
        </div>
      )}
    </button>
  );
}

export interface ResourcesBrowseProps {
  onSelect: (sel: LibrarySelection) => void;
}

export function ResourcesBrowse({ onSelect }: ResourcesBrowseProps) {
  const { items, reviewItems, facets, isLoading } = useResourceBrowse();
  const [filter, setFilter] = useState<ResourceFilter>(EMPTY_RESOURCE_FILTER);
  const [reviewMode, setReviewMode] = useState(false);
  const search = useLibraryStore((s) => s.search);
  const requestReveal = useLibraryStore((s) => s.requestReveal);

  const toggle = (key: "type" | "source" | "tag", value: string) =>
    setFilter((f) => ({ ...f, [key]: f[key] === value ? null : value }));

  const visible = useMemo(() => {
    const base = reviewMode ? reviewItems : filterResourceItems(items, filter);
    const q = search.trim().toLowerCase();
    const searched = q
      ? base.filter(
          (i) =>
            i.title.toLowerCase().includes(q) ||
            i.tags.some((t) => t.toLowerCase().includes(q)) ||
            (i.sourceHost?.toLowerCase().includes(q) ?? false),
        )
      : base;
    return [...searched].sort(
      (a, b) => (Date.parse(b.date ?? "") || 0) - (Date.parse(a.date ?? "") || 0),
    );
  }, [reviewMode, reviewItems, items, filter, search]);

  const onCardClick = (item: ResourceFacetItem): (() => void) | undefined => {
    // Needs-review items: clicking opens a chat scoped to that item where the
    // inbox-triage skill proposes a home + type/tags and the user accepts/files
    // (AI-WITH-YOU — the agent proposes, the user owns the filing decision).
    if (item.origin === "review") {
      return () => {
        void startSkillInChat(`/inbox-triage ${item.id}`, "Inbox triage");
      };
    }
    if (item.path) {
      const rel = item.rel ?? item.path;
      const name = item.title || (item.path.split("/").pop() ?? item.path);
      return () => onSelect({ kind: "file", path: item.path!, rel, name });
    }
    if (item.rel?.startsWith("Resources/")) {
      const folderRel = item.rel.slice("Resources/".length);
      if (folderRel) return () => requestReveal(folderRel);
    }
    return undefined;
  };

  return (
    <div style={{ padding: "40px 48px 64px", maxWidth: 1120 }}>
      {/* Page heading (the one H1 on this surface). In needs-review mode
          the one gold action is "Triage in chat" — the user-owned accept seam
          (the agent proposes a home + type/tags; the user accepts/files). */}
      <div
        className="flex items-start justify-between gap-4"
        style={{ marginBottom: 28 }}
      >
        <div>
          <h1 className="flex items-center gap-3.5 font-serif text-[32px] font-normal leading-[1.1] tracking-[-0.01em] text-orion-fg">
            <LibraryIcon className="h-5 w-5 text-orion-gold" strokeWidth={1.6} />
            Resources
          </h1>
          <p className="mt-2 text-[14px] text-orion-fg-subtle">
            {reviewMode
              ? reviewItems.length === 0
                ? "Nothing is waiting for your review."
                : `${reviewItems.length} ${reviewItems.length === 1 ? "capture" : "captures"} waiting for your decision.`
              : items.length === 0
                ? "Everything you save, typed and tagged — captured links, papers, notes."
                : `${items.length} ${items.length === 1 ? "resource" : "resources"}, typed and tagged.`}
          </p>
        </div>
        {reviewMode && reviewItems.length > 0 && (
          <Button
            type="button"
            variant="default"
            onClick={() => {
              void startSkillInChat("/inbox-triage", "Inbox triage");
            }}
            data-testid="resource-triage-all"
            className="mt-1 shrink-0"
          >
            Triage in chat
          </Button>
        )}
        {/* Topic spine (R7): a selected tag is a candidate topic — the one gold
            action promotes it into a durable collection (user-initiated; the
            promote-collection skill proposes name + members + rollup). */}
        {!reviewMode && filter.tag && (
          <Button
            type="button"
            variant="default"
            onClick={() => {
              void startSkillInChat(
                `/promote-collection ${filter.tag}`,
                "Promote collection",
              );
            }}
            data-testid="resource-promote-collection"
            className="mt-1 shrink-0"
          >
            Promote to collection
          </Button>
        )}
      </div>

      {/* Facet bar — type primary; source/tag/date secondary; needs-review toggle. */}
      <div style={{ marginBottom: 28 }}>
        <div className="flex flex-wrap items-center gap-1.5">
          <FacetPill
            active={!reviewMode && filter.type === null}
            onClick={() => {
              setReviewMode(false);
              setFilter((f) => ({ ...f, type: null }));
            }}
            testId="resource-facet-all"
          >
            All
            <span className="text-[10px] tabular-nums opacity-70">
              {items.length}
            </span>
          </FacetPill>
          {facets.types.map((t) => {
            const Icon = typeIcon(t.value);
            return (
              <FacetPill
                key={t.value}
                active={!reviewMode && filter.type === t.value}
                onClick={() => {
                  setReviewMode(false);
                  toggle("type", t.value);
                }}
                testId={`resource-facet-type-${t.value}`}
              >
                <Icon className="h-3 w-3" strokeWidth={1.6} />
                <span className="capitalize">{t.value}</span>
                <span className="text-[10px] tabular-nums opacity-70">
                  {t.count}
                </span>
              </FacetPill>
            );
          })}
          <span style={{ flex: 1 }} />
          <FacetPill
            active={reviewMode}
            onClick={() => setReviewMode((v) => !v)}
            testId="resource-facet-needs-review"
          >
            <InboxIcon className="h-3 w-3" strokeWidth={1.6} />
            Needs review
            {reviewItems.length > 0 && (
              <span className="text-[10px] tabular-nums opacity-70">
                {reviewItems.length}
              </span>
            )}
          </FacetPill>
        </div>

        {/* Secondary facets hide in needs-review mode (the queue isn't faceted). */}
        {!reviewMode && (
          <>
            {facets.sources.length > 0 && (
              <FacetRow label="Source">
                {facets.sources.slice(0, 8).map((s) => (
                  <FacetPill
                    key={s.value}
                    active={filter.source === s.value}
                    onClick={() => toggle("source", s.value)}
                    testId={`resource-facet-source-${s.value}`}
                  >
                    {s.value}
                    <span className="text-[10px] tabular-nums opacity-70">
                      {s.count}
                    </span>
                  </FacetPill>
                ))}
              </FacetRow>
            )}
            {facets.tags.length > 0 && (
              <FacetRow label="Tag">
                {facets.tags.slice(0, 12).map((t) => (
                  <FacetPill
                    key={t.value}
                    active={filter.tag === t.value}
                    onClick={() => toggle("tag", t.value)}
                    testId={`resource-facet-tag-${t.value}`}
                  >
                    {t.value}
                    <span className="text-[10px] tabular-nums opacity-70">
                      {t.count}
                    </span>
                  </FacetPill>
                ))}
              </FacetRow>
            )}
            <FacetRow label="Date">
              {(["all", "30d", "7d"] as DateRange[]).map((range) => (
                <FacetPill
                  key={range}
                  active={filter.date === range}
                  onClick={() => setFilter((f) => ({ ...f, date: range }))}
                  testId={`resource-facet-date-${range}`}
                >
                  {DATE_LABELS[range]}
                </FacetPill>
              ))}
            </FacetRow>
          </>
        )}
      </div>

      {/* Items. */}
      {isLoading ? (
        <p className="text-[13px] text-orion-fg-subtle">Loading resources…</p>
      ) : visible.length === 0 ? (
        <div
          className="rounded-card border border-orion-border-muted text-center"
          style={{ padding: "48px 24px" }}
        >
          <p className="text-[14px] font-medium text-orion-fg">
            {reviewMode
              ? "Nothing waiting for review"
              : items.length === 0
                ? "No resources yet"
                : "No resources match these filters"}
          </p>
          <p className="mx-auto mt-2 max-w-[380px] text-[12px] leading-[1.55] text-orion-fg-subtle">
            {reviewMode
              ? "Captures the agent has proposed a home for will appear here for you to accept."
              : items.length === 0
                ? "Paste a link in chat or save a page to start filling your library."
                : "Clear a filter to widen the view."}
          </p>
        </div>
      ) : (
        <div
          className="grid gap-3"
          style={{ gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))" }}
          data-testid="resource-browse-grid"
        >
          {visible.map((item) => (
            <ResourceCard
              key={item.id}
              item={item}
              onClick={onCardClick(item)}
            />
          ))}
        </div>
      )}
    </div>
  );
}
