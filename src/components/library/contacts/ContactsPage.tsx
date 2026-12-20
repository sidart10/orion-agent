/**
 * ContactsPage — the v3 Library Contacts list:
 * page header with real stats, toolbar (search + filter pills +
 * gold "+ Add contact"), letter-grouped rows, sticky A-Z jump rail.
 *
 * Grounded deviations from the mockup, per locked rules:
 * - No ⌘F kbd chip in the search box (no-keyboard-shortcut-hints).
 * - No "By project" pill (no per-contact project linkage in the list query)
 *   and no sort control (single A-Z sort = a one-option menu is fake).
 * - Pills show contact tags/relationship — never gold (the mockup's own
 *   gold-scarcity note: the pin icon is the only gold signal per row).
 * - Pin slots are hover-revealed on every row (pinned rows always show).
 */

"use client";

import { useMemo, useRef, useState } from "react";
import { Search, Pin, UserRound } from "lucide-react";
import type { ParaContact } from "@/db/schema";
import { cn } from "@/lib/utils";
import { useLibraryStore } from "@/stores/libraryStore";
import {
  AZ,
  contactPinPath,
  groupByLetter,
  parseContactMeta,
  shortDate,
} from "./contact-utils";

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

type Filter = "all" | "pinned" | "recent";

export interface ContactsPageProps {
  contacts: ParaContact[];
  onOpen: (contactId: string) => void;
  onAdd: () => void;
}

function ContactRow({
  contact,
  onOpen,
}: {
  contact: ParaContact;
  onOpen: () => void;
}) {
  const isPinned = useLibraryStore((s) => s.isPinned);
  const togglePin = useLibraryStore((s) => s.togglePin);
  const meta = parseContactMeta(contact.metadata);
  const pinRel = contactPinPath(contact);
  const pinned = isPinned("contact", pinRel);

  const roleParts = [
    meta.role || contact.relationship,
    meta.company,
  ].filter(Boolean) as string[];
  const pills = (meta.tags ?? []).slice(0, 3);

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen();
        }
      }}
      data-testid="contact-row"
      className="rounded-card group grid cursor-pointer items-center hover:bg-orion-gold/[0.06]"
      style={{
        gridTemplateColumns: "34px 1fr auto auto auto",
        gap: 14,
        padding: "10px 12px",
      }}
    >
      <div className="flex h-7 w-7 items-center justify-center text-orion-fg-subtle">
        <UserRound className="h-4 w-4 opacity-75" strokeWidth={1.5} />
      </div>
      <div className="min-w-0">
        <div className="flex items-baseline gap-2">
          <span className="text-[13.5px] font-medium text-orion-fg">
            {contact.name}
          </span>
        </div>
        {roleParts.length > 0 && (
          <div className="truncate text-[12px] text-orion-fg-subtle">
            {roleParts.map((p, i) => (
              <span key={i}>
                {i > 0 && <span className="mx-1.5 text-orion-fg-faint">·</span>}
                {p}
              </span>
            ))}
          </div>
        )}
      </div>
      <div className="flex flex-wrap gap-1">
        {pills.map((tag) => (
          <span
            key={tag}
            className="rounded-pill whitespace-nowrap border border-orion-border bg-orion-bg-tertiary px-2 py-0.5 text-[10px] font-medium text-orion-fg-muted"
          >
            {tag}
          </span>
        ))}
      </div>
      <span className="whitespace-nowrap text-[10.5px] text-orion-fg-faint">
        {shortDate(contact.updatedAt)}
      </span>
      <button
        type="button"
        aria-label={pinned ? `Unpin ${contact.name}` : `Pin ${contact.name}`}
        aria-pressed={pinned}
        data-testid="contact-pin-slot"
        onClick={(e) => {
          e.stopPropagation();
          void togglePin("contact", pinRel, !pinned);
        }}
        className={cn(
          "h-3.5 w-3.5 shrink-0 text-orion-gold transition-opacity",
          pinned
            ? "opacity-90 hover:opacity-100"
            : "opacity-0 hover:opacity-100 group-hover:opacity-60",
        )}
      >
        <Pin
          className="h-3.5 w-3.5"
          fill={pinned ? "currentColor" : "none"}
          strokeWidth={1.5}
        />
      </button>
    </div>
  );
}

export function ContactsPage({ contacts, onOpen, onAdd }: ContactsPageProps) {
  const pins = useLibraryStore((s) => s.pins);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const listRef = useRef<HTMLDivElement>(null);

  const pinnedRels = useMemo(
    () =>
      new Set(pins.filter((p) => p.pinType === "contact").map((p) => p.path)),
    [pins],
  );

  const counts = useMemo(() => {
    const now = Date.now();
    const pinned = contacts.filter((c) =>
      pinnedRels.has(contactPinPath(c)),
    ).length;
    const recent = contacts.filter(
      (c) => now - Date.parse(c.updatedAt) < THIRTY_DAYS_MS,
    ).length;
    const addedThisMonth = contacts.filter((c) => {
      const d = new Date(c.createdAt);
      const n = new Date();
      return d.getMonth() === n.getMonth() && d.getFullYear() === n.getFullYear();
    }).length;
    return { all: contacts.length, pinned, recent, addedThisMonth };
  }, [contacts, pinnedRels]);

  const filtered = useMemo(() => {
    const now = Date.now();
    let list = contacts;
    if (filter === "pinned") {
      list = list.filter((c) => pinnedRels.has(contactPinPath(c)));
    } else if (filter === "recent") {
      list = list.filter(
        (c) => now - Date.parse(c.updatedAt) < THIRTY_DAYS_MS,
      );
    }
    const q = query.trim().toLowerCase();
    if (q) {
      list = list.filter((c) => {
        const meta = parseContactMeta(c.metadata);
        return [c.name, c.email, c.relationship, meta.role, meta.company]
          .filter(Boolean)
          .some((v) => String(v).toLowerCase().includes(q));
      });
    }
    return list;
  }, [contacts, filter, query, pinnedRels]);

  const groups = useMemo(() => groupByLetter(filtered), [filtered]);
  const lettersWithContacts = useMemo(
    () => new Set(groups.map((g) => g.letter)),
    [groups],
  );

  const jumpTo = (letter: string) => {
    listRef.current
      ?.querySelector(`[data-letter-group="${letter}"]`)
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const filterPills: { id: Filter; label: string; count: number }[] = [
    { id: "all", label: "All", count: counts.all },
    { id: "pinned", label: "Pinned", count: counts.pinned },
    { id: "recent", label: "Recent", count: counts.recent },
  ];

  return (
    <div data-testid="contacts-page" style={{ maxWidth: 1000 }}>
      {/* Page header */}
      <header style={{ paddingTop: 36, paddingBottom: 22 }}>
        <h1
          className="font-serif text-orion-fg"
          style={{ fontSize: 32, lineHeight: 1.1, letterSpacing: "-0.01em", marginBottom: 8 }}
        >
          Contacts
        </h1>
        <p className="text-[13.5px] text-orion-fg-muted">
          <strong className="font-medium text-orion-fg">
            {counts.all} {counts.all === 1 ? "contact" : "contacts"}
          </strong>
          {counts.pinned > 0 && <>. {counts.pinned} pinned</>}
          {counts.addedThisMonth > 0 && (
            <>, {counts.addedThisMonth} added this month</>
          )}
          .
        </p>
      </header>

      {/* Toolbar */}
      <div
        className="flex items-center border-b border-orion-border"
        style={{ gap: 12, marginBottom: 24, paddingBottom: 14 }}
      >
        <div
          className="rounded-card flex flex-1 items-center border border-orion-border bg-orion-bg-tertiary"
          style={{ maxWidth: 360, gap: 7, padding: "7px 11px" }}
        >
          <Search className="h-[13px] w-[13px] shrink-0 text-orion-fg-subtle" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by name, role, company…"
            data-testid="contacts-search"
            className="w-full bg-transparent text-[12.5px] text-orion-fg outline-hidden placeholder:text-orion-fg-faint"
          />
        </div>
        <div className="flex flex-wrap gap-1.5">
          {filterPills.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setFilter(p.id)}
              className={cn(
                "rounded-pill border px-[11px] py-[5px] text-[11px] transition-colors",
                filter === p.id
                  ? "border-orion-border bg-orion-bg-tertiary text-orion-fg"
                  : "border-transparent bg-orion-bg-secondary text-orion-fg-subtle hover:text-orion-fg-muted",
              )}
            >
              {p.label}{" "}
              <span
                className={cn(
                  "ml-1 text-[10px]",
                  filter === p.id ? "text-orion-gold" : "text-orion-fg-faint",
                )}
              >
                {p.count}
              </span>
            </button>
          ))}
        </div>
        <div className="ml-auto">
          <button
            type="button"
            onClick={onAdd}
            data-testid="contacts-add"
            className="rounded-6 bg-orion-gold px-3.5 py-1.5 text-[11.5px] font-medium text-[#1A1A1A]"
          >
            + Add contact
          </button>
        </div>
      </div>

      {/* List + A-Z rail */}
      <div
        className="relative grid"
        style={{ gridTemplateColumns: "1fr 28px", gap: 16 }}
      >
        <div ref={listRef} className="flex flex-col">
          {groups.length === 0 ? (
            <p className="pt-8 text-[12.5px] text-orion-fg-subtle">
              {contacts.length === 0
                ? "No contacts yet — add your first."
                : "Nothing matches."}
            </p>
          ) : (
            groups.map(({ letter, contacts: group }) => (
              <div
                key={letter}
                data-letter-group={letter}
                style={{ marginBottom: 18 }}
              >
                <div
                  className="border-b border-orion-border font-serif text-orion-fg-subtle"
                  style={{ fontSize: 18, padding: "6px 0 10px", marginBottom: 4 }}
                >
                  {letter}
                </div>
                {group.map((c) => (
                  <ContactRow
                    key={c.id}
                    contact={c}
                    onOpen={() => onOpen(c.id)}
                  />
                ))}
              </div>
            ))
          )}
        </div>

        {/* A-Z jump rail */}
        <div
          className="sticky flex flex-col self-start"
          style={{ top: 60, gap: 2, padding: "8px 0", height: "fit-content" }}
        >
          {AZ.map((letter) => {
            const has = lettersWithContacts.has(letter);
            return (
              <button
                key={letter}
                type="button"
                disabled={!has}
                onClick={() => jumpTo(letter)}
                className={cn(
                  "rounded-4 w-5 py-0.5 text-center text-[10px] font-medium",
                  has
                    ? "cursor-pointer text-orion-fg-muted hover:text-orion-fg"
                    : "cursor-default text-orion-fg-faint",
                )}
              >
                {letter}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
