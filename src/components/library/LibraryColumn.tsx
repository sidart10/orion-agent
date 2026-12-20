/**
 * LibraryColumn — the v3 Library surface (viewMode 'resources').
 *
 * Rebuilt 2026-06-09 per Sid's redirect: the Library is the RESOURCES
 * CABINET — an Obsidian-style tree of the vault `Resources/` dir beside a
 * preview pane — not a PARA category hub. Layout: LibraryTree (280px) +
 * detail pane. Tree drives a `LibrarySelection`:
 *
 *   pinned   → PinnedView landing (the pin registry's home)
 *   file     → FilePreview (markdown/code rendered, media inline)
 *   contacts → existing Contacts pages (chunk-2 restyle pending)
 *   media    → existing MediaGallery (chunk-3 restyle pending)
 *   archive  → existing Archive hub
 *
 * Replaces the v2 ResourcesColumn hub as the 'resources' route.
 */

"use client";

import { lazy, Suspense, useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { useLibraryStore } from "@/stores/libraryStore";
import type { LibraryPin } from "@/lib/ipc/library";
import { getOrionRoot } from "@/lib/path-service";
import { contactPinPath } from "./contacts/contact-utils";
import { LibraryTree } from "./LibraryTree";
import { PinnedView } from "./PinnedView";
import { ResourcesBrowse } from "./ResourcesBrowse";
import { FilePreview } from "./FilePreview";
import { useLibraryData } from "./useLibraryData";
import { ContactsPage } from "./contacts/ContactsPage";
import { ContactDetailPage } from "./contacts/ContactDetailPage";
import { ContactEditDialog } from "./contacts/ContactEditDialog";
import { useContactDetail } from "@/hooks/useContactDetail";
import type { ArchiveCategory, ArchivedItem } from "@/types/archive";

// Lazy — the media surface pulls the masonry grid + lightbox bundle.
const MediaPage = lazy(() =>
  import("./media/MediaPage").then((m) => ({ default: m.MediaPage })),
);
const ArchiveHub = lazy(() =>
  import("@/components/library/archive").then((m) => ({
    default: m.ArchiveHub,
  })),
);
const ArchiveCategoryDetail = lazy(() =>
  import("@/components/library/archive").then((m) => ({
    default: m.ArchiveCategoryDetail,
  })),
);
const ArchiveRestoreDialog = lazy(() =>
  import("@/components/library/archive").then((m) => ({
    default: m.ArchiveRestoreDialog,
  })),
);

function PageLoader() {
  return (
    <div className="flex justify-center pt-8">
      <div className="rounded-dot h-6 w-6 animate-spin border-2 border-orion-gold border-t-transparent" />
    </div>
  );
}

/** Loads an existing contact's row + YAML, then mounts the edit dialog. */
function ContactEditLoader({
  contactId,
  onClose,
  onSaved,
}: {
  contactId: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { contact, yamlData, loading } = useContactDetail(contactId);
  if (loading || !contact) return null;
  return (
    <ContactEditDialog
      contact={contact}
      yamlData={yamlData}
      onClose={onClose}
      onSaved={onSaved}
    />
  );
}

export interface LibraryColumnProps {
  className?: string;
}

export function LibraryColumn({ className }: LibraryColumnProps) {
  const selection = useLibraryStore((s) => s.selection);
  const select = useLibraryStore((s) => s.select);
  const pins = useLibraryStore((s) => s.pins);
  const pinsLoaded = useLibraryStore((s) => s.pinsLoaded);
  const loadPins = useLibraryStore((s) => s.loadPins);

  // Contact drill-in (list → detail) + the edit/create modal (chunk 2 —
  // v3 components under ./contacts/). `contactsVersion` remounts the pages
  // after a save so fresh DB/YAML data shows immediately.
  const [contactPage, setContactPage] = useState<
    { page: "list" } | { page: "detail"; contactId: string }
  >({ page: "list" });
  const [contactEdit, setContactEdit] = useState<
    { contactId: string | null } | null
  >(null);
  const [contactsVersion, setContactsVersion] = useState(0);
  // Archive drill-in (reuses the existing v3 archive components).
  const [archiveCategory, setArchiveCategory] =
    useState<ArchiveCategory | null>(null);
  const [restoreItem, setRestoreItem] = useState<ArchivedItem | null>(null);

  const data = useLibraryData();

  useEffect(() => {
    if (!pinsLoaded) void loadPins();
  }, [pinsLoaded, loadPins]);

  const handleSelect = (sel: typeof selection) => {
    setArchiveCategory(null);
    setContactPage({ page: "list" });
    select(sel);
  };

  /**
   * A pin is a live SHORTCUT (Sid, 2026-06-09: pinning must not just file
   * things into a group). Resolve each pin to its navigation, or undefined
   * when no surface exists for the target yet (e.g. a `Projects/...` folder
   * pin — Projects left the Library) so callers render it non-clickable.
   */
  const getPinAction = (pin: LibraryPin): (() => void) | undefined => {
    const rel = pin.path;
    if (
      (pin.pinType === "artifact" || pin.pinType === "media") &&
      rel.startsWith("Resources/")
    ) {
      return () => {
        select({
          kind: "file",
          path: `${getOrionRoot()}/${rel}`,
          rel,
          name: rel.split("/").pop() ?? rel,
        });
      };
    }
    if (pin.pinType === "contact") {
      const contact = data.contacts.find((c) => contactPinPath(c) === rel);
      if (!contact) return undefined;
      return () => {
        select({ kind: "contacts" });
        setArchiveCategory(null);
        setContactPage({ page: "detail", contactId: contact.id });
      };
    }
    if (pin.pinType === "folder" && rel.startsWith("Resources/")) {
      const folderRel = rel.slice("Resources/".length);
      if (!folderRel) return undefined;
      return () => {
        useLibraryStore.getState().requestReveal(folderRel);
      };
    }
    return undefined;
  };

  return (
    <div
      data-testid="library-column"
      className={cn(
        "flex-1 grid h-full min-h-0 overflow-hidden bg-orion-bg",
        className,
      )}
      style={{ gridTemplateColumns: "280px 1fr" }}
    >
      <LibraryTree
        archiveCount={data.archivedProjects.length + data.archivedAreas.length}
        contactsCount={data.contacts.length}
        selection={selection}
        onSelect={handleSelect}
        getPinAction={getPinAction}
      />

      <main className="min-w-0 overflow-y-auto">
        {selection.kind === "contacts" ? (
          <div style={{ padding: "0 48px 64px", maxWidth: 1100 }}>
            {contactPage.page === "list" ? (
              <ContactsPage
                key={contactsVersion}
                contacts={data.contacts}
                onOpen={(contactId) =>
                  setContactPage({ page: "detail", contactId })
                }
                onAdd={() => setContactEdit({ contactId: null })}
              />
            ) : (
              <ContactDetailPage
                key={`${contactPage.contactId}:${contactsVersion}`}
                contactId={contactPage.contactId}
                onBack={() => setContactPage({ page: "list" })}
                onEdit={() =>
                  setContactEdit({ contactId: contactPage.contactId })
                }
              />
            )}
          </div>
        ) : selection.kind === "media" ? (
          <div style={{ padding: "0 48px 64px", maxWidth: 1148 }}>
            <Suspense fallback={<PageLoader />}>
              <MediaPage />
            </Suspense>
          </div>
        ) : selection.kind === "archive" ? (
          <div style={{ padding: "40px 48px 64px", maxWidth: 1120 }}>
            <Suspense fallback={<PageLoader />}>
              {archiveCategory ? (
                <ArchiveCategoryDetail
                  category={archiveCategory}
                  onBackToHub={() => setArchiveCategory(null)}
                  onRestore={(item) => setRestoreItem(item)}
                />
              ) : (
                <ArchiveHub
                  onOpenCategory={(c) => setArchiveCategory(c)}
                  onRestore={(item) => setRestoreItem(item)}
                />
              )}
            </Suspense>
          </div>
        ) : selection.kind === "resources" ? (
          <ResourcesBrowse onSelect={handleSelect} />
        ) : selection.kind === "file" ? (
          <FilePreview
            key={selection.path}
            path={selection.path}
            rel={selection.rel}
            name={selection.name}
          />
        ) : data.isLoading && pins.length === 0 ? (
          <PageLoader />
        ) : (
          <PinnedView data={data} getPinAction={getPinAction} />
        )}
      </main>

      {restoreItem && (
        <Suspense fallback={null}>
          <ArchiveRestoreDialog
            item={restoreItem}
            isOpen
            onClose={() => {
              setRestoreItem(null);
              data.refresh();
            }}
          />
        </Suspense>
      )}

      {contactEdit &&
        (contactEdit.contactId === null ? (
          <ContactEditDialog
            contact={null}
            yamlData={null}
            onClose={() => setContactEdit(null)}
            onSaved={() => {
              setContactEdit(null);
              setContactsVersion((v) => v + 1);
              data.refresh();
            }}
          />
        ) : (
          <ContactEditLoader
            contactId={contactEdit.contactId}
            onClose={() => setContactEdit(null)}
            onSaved={() => {
              setContactEdit(null);
              setContactsVersion((v) => v + 1);
              data.refresh();
            }}
          />
        ))}
    </div>
  );
}
