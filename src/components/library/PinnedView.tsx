/**
 * PinnedView — the Library's Pinned landing.
 *
 * Renders the REAL pin registry grouped by type (Folders / Media / Contacts /
 * Artifacts), with filter chips for the types that exist. Folder pins hydrate
 * against the loaded PARA lists; contact/media/artifact pins hydrate from the
 * pin path (their rich cards land with chunks 2/3).
 *
 * Grounded deviations from the mockup: no Grid/List toggle and no sort menu
 * yet (single sort = pinned-most-recently; a one-option menu would be a fake
 * control); card-desc only renders when the entity has a real description.
 */

"use client";

import { useMemo, useState } from "react";
import { Pin, Folder, Users, Image as ImageIcon, FileText } from "lucide-react";
import { cn } from "@/lib/utils";
import { useLibraryStore } from "@/stores/libraryStore";
import type { LibraryPin, LibraryPinType } from "@/lib/ipc/library";
import {
  FolderCard,
  SimplePinCard,
  GroupLabel,
  relativeWhen,
} from "./LibraryCards";
import { entityFolderPath, type LibraryData } from "./useLibraryData";

type ChipFilter = "all" | LibraryPinType;

// `artifact` pins are vault FILES pinned from their preview — label them
// honestly ("Files", not registry jargon).
const GROUP_ORDER: { type: LibraryPinType; label: string; chip: string }[] = [
  { type: "folder", label: "Folders", chip: "Folders" },
  { type: "media", label: "Media", chip: "Media" },
  { type: "contact", label: "Contacts", chip: "Contacts" },
  { type: "artifact", label: "Files", chip: "Files" },
];

const CHIP_ICONS: Record<
  LibraryPinType,
  React.ComponentType<{ className?: string; strokeWidth?: number }>
> = {
  folder: Folder,
  media: ImageIcon,
  contact: Users,
  artifact: FileText,
};

/** Hydrated display info for one folder pin. */
interface FolderPinInfo {
  pin: LibraryPin;
  kicker: string;
  name: string;
  description: string | null;
  updatedAt: string | null;
}

function hydrateFolderPin(pin: LibraryPin, data: LibraryData): FolderPinInfo {
  // Normalize all entity lists to one shape up front (all camelCase — the
  // db.select mapper camelCases columns for raw-SQL + drizzle alike).
  const all = [
    ...data.projects.map((e) => ({
      kicker: "Project",
      name: e.name,
      description: e.description ?? null,
      updatedAt: e.updatedAt ?? null,
      path: e.path,
    })),
    ...data.areas.map((e) => ({
      kicker: "Area",
      name: e.name,
      description: e.description ?? null,
      updatedAt: e.updatedAt ?? null,
      path: e.path,
    })),
    ...data.resources.map((e) => ({
      kicker: "Resource",
      name: e.name,
      description: e.description ?? null,
      updatedAt: e.updatedAt ?? null,
      path: e.path,
    })),
    ...data.archivedProjects.map((e) => ({
      kicker: "Archived",
      name: e.name,
      description: e.description ?? null,
      updatedAt: e.updatedAt ?? null,
      path: e.path,
    })),
    ...data.archivedAreas.map((e) => ({
      kicker: "Archived",
      name: e.name,
      description: e.description ?? null,
      updatedAt: e.updatedAt ?? null,
      path: e.path,
    })),
  ];
  const match = all.find((e) => entityFolderPath(e.path) === pin.path);
  if (match) {
    return {
      pin,
      kicker: match.kicker,
      name: match.name,
      description: match.description,
      updatedAt: match.updatedAt,
    };
  }
  // Entity not in the index (e.g. deleted) — show the path basename.
  const base = pin.path.split("/").pop() ?? pin.path;
  return { pin, kicker: "Folder", name: base, description: null, updatedAt: null };
}

const basename = (p: string) => p.split("/").pop() ?? p;

export interface PinnedViewProps {
  data: LibraryData;
  /** Pin → navigation resolver (LibraryColumn). Undefined = no surface. */
  getPinAction: (pin: LibraryPin) => (() => void) | undefined;
}

export function PinnedView({ data, getPinAction }: PinnedViewProps) {
  const pins = useLibraryStore((s) => s.pins);
  const togglePin = useLibraryStore((s) => s.togglePin);
  const search = useLibraryStore((s) => s.search);
  const [filter, setFilter] = useState<ChipFilter>("all");

  // Most-recently-pinned first (the mockup's one sort).
  const sorted = useMemo(
    () =>
      [...pins].sort(
        (a, b) => Date.parse(b.pinnedAt) - Date.parse(a.pinnedAt),
      ),
    [pins],
  );

  const searched = useMemo(() => {
    if (!search.trim()) return sorted;
    const q = search.trim().toLowerCase();
    return sorted.filter((p) => {
      if (p.pinType === "folder") {
        const info = hydrateFolderPin(p, data);
        return info.name.toLowerCase().includes(q);
      }
      return basename(p.path).toLowerCase().includes(q);
    });
  }, [sorted, search, data]);

  const byType = useMemo(() => {
    const m = new Map<LibraryPinType, LibraryPin[]>();
    for (const p of searched) {
      const list = m.get(p.pinType) ?? [];
      list.push(p);
      m.set(p.pinType, list);
    }
    return m;
  }, [searched]);

  const presentGroups = GROUP_ORDER.filter(
    (g) => (byType.get(g.type)?.length ?? 0) > 0,
  );

  if (pins.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center px-8 text-center">
        <Pin className="mb-4 h-7 w-7 text-orion-fg-faint" strokeWidth={1.5} />
        <p className="text-[15px] font-medium text-orion-fg">
          Nothing pinned yet
        </p>
        <p className="mt-2 max-w-[360px] text-[12px] leading-[1.55] text-orion-fg-subtle">
          Pinned items float to the top of every category. Browse Projects,
          Areas, or Resources and click the pin on any card to keep it close.
        </p>
      </div>
    );
  }

  return (
    <div style={{ padding: "40px 48px 64px", maxWidth: 1120 }}>
      {/* Page heading (the one H1 on this surface) */}
      <div style={{ marginBottom: 36 }}>
        <h1 className="flex items-center gap-3.5 font-serif text-[32px] font-normal leading-[1.1] tracking-[-0.01em] text-orion-fg">
          <Pin className="h-5 w-5 text-orion-gold" strokeWidth={1.6} />
          Pinned
        </h1>
        <p className="mt-2 text-[14px] text-orion-fg-subtle">
          {pins.length === 1
            ? "One thing you wanted to keep close."
            : `${pins.length} things you wanted to keep close. Every category, one shelf.`}
        </p>
      </div>

      {/* Filter chips — only types that exist */}
      {presentGroups.length > 1 && (
        <div
          className="flex items-center gap-2"
          style={{ paddingBottom: 20, marginBottom: 24 }}
        >
          <button
            type="button"
            onClick={() => setFilter("all")}
            data-testid="library-chip-all"
            className={cn(
              "rounded-pill inline-flex items-center gap-1.5 border px-3 py-[5px] text-[11px] transition-colors",
              filter === "all"
                ? "border-transparent bg-orion-gold/[0.12] font-medium text-orion-gold"
                : "border-orion-border text-orion-fg-subtle hover:border-orion-fg-faint hover:text-orion-fg-muted",
            )}
          >
            All <span className="opacity-70">{searched.length}</span>
          </button>
          {presentGroups.map((g) => {
            const Icon = CHIP_ICONS[g.type];
            const n = byType.get(g.type)?.length ?? 0;
            return (
              <button
                key={g.type}
                type="button"
                onClick={() => setFilter(g.type)}
                data-testid={`library-chip-${g.type}`}
                className={cn(
                  "rounded-pill inline-flex items-center gap-1.5 border px-3 py-[5px] text-[11px] transition-colors",
                  filter === g.type
                    ? "border-transparent bg-orion-gold/[0.12] font-medium text-orion-gold"
                    : "border-orion-border text-orion-fg-subtle hover:border-orion-fg-faint hover:text-orion-fg-muted",
                )}
              >
                <Icon className="h-2.5 w-2.5" strokeWidth={1.8} />
                {g.chip} <span className="opacity-60">{n}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Groups */}
      {presentGroups
        .filter((g) => filter === "all" || filter === g.type)
        .map((g, gi) => {
          const groupPins = byType.get(g.type) ?? [];
          return (
            <section key={g.type} data-testid={`library-group-${g.type}`}>
              <div style={gi === 0 ? { marginTop: 0 } : undefined}>
                <GroupLabel text={g.label} count={groupPins.length} />
              </div>
              <div
                className="grid gap-3"
                style={{ gridTemplateColumns: "repeat(3, 1fr)" }}
              >
                {groupPins.map((pin) => {
                  const onOpen = getPinAction(pin);
                  if (pin.pinType === "folder") {
                    const info = hydrateFolderPin(pin, data);
                    return (
                      <FolderCard
                        key={`${pin.pinType}:${pin.path}`}
                        kicker={info.kicker}
                        name={info.name}
                        description={info.description}
                        meta={[relativeWhen(info.updatedAt)].filter(Boolean)}
                        pinned
                        onTogglePin={() =>
                          togglePin(pin.pinType, pin.path, false)
                        }
                        onOpen={onOpen}
                      />
                    );
                  }
                  const kicker =
                    pin.pinType === "media"
                      ? "Media"
                      : pin.pinType === "contact"
                        ? "Contact"
                        : "File";
                  return (
                    <SimplePinCard
                      key={`${pin.pinType}:${pin.path}`}
                      type={pin.pinType}
                      kicker={kicker}
                      name={basename(pin.path)}
                      meta={[relativeWhen(pin.pinnedAt)].filter(Boolean)}
                      pinned
                      onTogglePin={() =>
                        togglePin(pin.pinType, pin.path, false)
                      }
                      onOpen={onOpen}
                    />
                  );
                })}
              </div>
            </section>
          );
        })}
    </div>
  );
}
