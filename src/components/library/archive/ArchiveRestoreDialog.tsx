"use client";

/**
 * ArchiveRestoreDialog — F-005 (PARA's 4th Cornerstone), IMPL-010.
 *
 * The restore dialog for an archived PARA item. Restoring is the AI-WITH-YOU
 * user-owned seam for archive: Orion never silently un-archives — the user
 * explicitly opens this dialog, picks a destination, and confirms.
 *
 * S4 centered dialog,
 * max-width 520px, dimmed backdrop. The dialog shell is built on the existing
 * Radix-backed `Dialog` primitive (`src/components/ui/dialog.tsx`) — which
 * handles focus trapping, Escape, scroll-lock, and ARIA. Per the IMPL-010
 * task note, NO `ui/confirm-dialog.tsx` is extracted in this batch.
 *
 * Behaviour:
 *   - Destination radio: Original location / Move into an existing project /
 *     Inbox. Selecting "Move into an existing project" reveals an inline
 *     project picker (search + scrollable list).
 *   - Two toggles: Preserve linked references (default ON), Re-activate agents
 *     (default OFF — explicit user opt-in).
 *   - Cmd+Enter submits; Escape closes (Radix native).
 *   - On submit: `archiveStore.restoreItem(...)`. Success → toast + close;
 *     failure → inline error above the buttons, dialog stays open.
 *   - One gold CTA (Restore); ghost Cancel — AI-WITH-YOU >1-gold-per-view.
 *   - Copy only ever says "Restore" — never recover / undelete / undo.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { Search } from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { ToggleSwitch } from "@/components/ui/toggle-switch";
import { cn } from "@/lib/utils";
import { useArchiveStore } from "@/stores/archiveStore";
import { getActiveProjects } from "@/lib/para/queries/projects";
import type { ArchivedItem } from "@/types/archive";
import type { ParaProject } from "@/db/schema";

// =============================================================================
// Props
// =============================================================================

export interface ArchiveRestoreDialogProps {
  /** The archived item being restored. */
  item: ArchivedItem;
  /** Whether the dialog is open. */
  isOpen: boolean;
  /** Called when the dialog should close (Cancel, Escape, backdrop, success). */
  onClose: () => void;
}

// =============================================================================
// Destination model
// =============================================================================

/**
 * The three restore destinations.
 *   - `original` — back to where it lived before (the recommended default).
 *   - `project`  — attach under an existing project (reveals the picker).
 *   - `inbox`    — drop into Inbox and decide later.
 */
type RestoreDestination = "original" | "project" | "inbox";

interface DestinationOption {
  value: RestoreDestination;
  name: string;
  desc: string;
}

/** Per-category display-dot colour, using Orion semantic tokens. */
const CATEGORY_DOT: Record<ArchivedItem["category"], string> = {
  project: "bg-orion-gold",
  area: "bg-orion-info",
  resource: "bg-orion-success",
  session: "bg-orion-fg-muted",
};

// =============================================================================
// Helpers
// =============================================================================

/** Format an ISO timestamp as a short `Mon DD` archive-date label. */
function formatArchiveDate(iso: string | null): string {
  if (!iso) return "Unknown date";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Unknown date";
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** Human-readable destination label for the success toast. */
function destinationLabel(
  destination: RestoreDestination,
  project: ParaProject | null,
): string {
  switch (destination) {
    case "original":
      return "its original location";
    case "project":
      return project ? project.name : "the selected project";
    case "inbox":
      return "Inbox";
  }
}

// =============================================================================
// Component
// =============================================================================

export function ArchiveRestoreDialog({
  item,
  isOpen,
  onClose,
}: ArchiveRestoreDialogProps) {
  const restoreItem = useArchiveStore((s) => s.restoreItem);

  // --- Form state -----------------------------------------------------------
  const [destination, setDestination] = useState<RestoreDestination>("original");
  const [preserveLinks, setPreserveLinks] = useState(true);
  const [reactivateAgents, setReactivateAgents] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // --- Inline project-picker state (view state, local only) -----------------
  const [projects, setProjects] = useState<ParaProject[]>([]);
  const [projectSearch, setProjectSearch] = useState("");
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);

  // Reset all transient state whenever the dialog (re)opens or the item changes.
  useEffect(() => {
    if (isOpen) {
      setDestination("original");
      setPreserveLinks(true);
      setReactivateAgents(false);
      setSubmitting(false);
      setError(null);
      setProjectSearch("");
      setSelectedProjectId(null);
    }
  }, [isOpen, item.id]);

  // Lazy-load the active projects the first time the picker is revealed.
  useEffect(() => {
    if (!isOpen || destination !== "project" || projects.length > 0) return;
    let cancelled = false;
    getActiveProjects()
      .then((rows) => {
        if (!cancelled) setProjects(rows);
      })
      .catch((err) => {
        console.error("[ArchiveRestoreDialog] getActiveProjects failed:", err);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, destination, projects.length]);

  const destinationOptions: DestinationOption[] = useMemo(
    () => [
      {
        value: "original",
        name: "Original location",
        desc: "Where it lived before it was archived. Recommended.",
      },
      {
        value: "project",
        name: "Move into an existing project",
        desc: "Attach as a sub-project or link it under a current project.",
      },
      {
        value: "inbox",
        name: "Inbox",
        desc: "Drop into Inbox and decide later.",
      },
    ],
    [],
  );

  const filteredProjects = useMemo(() => {
    const query = projectSearch.trim().toLowerCase();
    if (!query) return projects;
    return projects.filter((p) => p.name.toLowerCase().includes(query));
  }, [projects, projectSearch]);

  const selectedProject = useMemo(
    () => projects.find((p) => p.id === selectedProjectId) ?? null,
    [projects, selectedProjectId],
  );

  // Restore is blocked until a "Move into an existing project" choice has a
  // concrete target — guards an incomplete submission.
  const canSubmit =
    !submitting && (destination !== "project" || selectedProjectId !== null);

  // --- Submit ---------------------------------------------------------------
  const handleRestore = useCallback(async () => {
    if (submitting) return;
    if (destination === "project" && !selectedProjectId) {
      setError("Pick a project to move this item into.");
      return;
    }

    setSubmitting(true);
    setError(null);

    // Resolve the restore destination. The Rust `restore_from_archive` command
    // (FIX-A / C2-backend) resolves the `'original'` and `'inbox'` SENTINELS
    // server-side — the frontend never computes a vault-internal path:
    //   - `original` → sentinel string `'original'` (server → <vault>/<Category>/).
    //   - `inbox`    → sentinel string `'inbox'`    (server → <vault>/Inbox/).
    //   - `project`  → the selected project's ABSOLUTE path (move-into-a-project).
    let targetDestination: string | undefined;
    if (destination === "project") {
      targetDestination = selectedProject?.path;
    } else if (destination === "inbox") {
      targetDestination = "inbox";
    } else {
      targetDestination = "original";
    }

    try {
      await restoreItem({
        id: item.id,
        category: item.category,
        sourcePath: item.path ?? undefined,
        destination: targetDestination,
        preserveLinks,
        reactivateAgents,
      });
      toast.success(
        `Restored to ${destinationLabel(destination, selectedProject)}`,
        { description: item.name },
      );
      onClose();
    } catch (err) {
      console.error("[ArchiveRestoreDialog] restore failed:", err);
      setError(
        err instanceof Error
          ? err.message
          : "Could not restore this item. Try again.",
      );
      setSubmitting(false);
    }
  }, [
    submitting,
    destination,
    selectedProjectId,
    selectedProject,
    restoreItem,
    item,
    preserveLinks,
    reactivateAgents,
    onClose,
  ]);

  // Cmd/Ctrl+Enter submits from anywhere inside the dialog.
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        if (canSubmit) void handleRestore();
      }
    },
    [canSubmit, handleRestore],
  );

  return (
    <Dialog open={isOpen} onOpenChange={(v) => !submitting && !v && onClose()}>
      <DialogContent
        className="max-w-[520px] gap-0 p-0"
        onKeyDown={handleKeyDown}
      >
        {/* Head */}
        <DialogHeader className="px-8 pt-7 pb-4 text-left space-y-0">
          <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-orion-fg-faint mb-2.5">
            Restore from Archive
          </p>
          <DialogTitle className="font-serif text-[22px] font-normal tracking-[-0.01em] leading-tight text-orion-fg">
            Bring this back?
          </DialogTitle>
          <DialogDescription className="text-orion-sm text-orion-fg-muted leading-relaxed pt-1">
            Restoring moves the item out of Archive into active PARA. Links to
            other notes, sessions, and linked files are preserved.
          </DialogDescription>
        </DialogHeader>

        {/* Item being restored */}
        <div className="mx-8 mt-1 flex items-center gap-3 border border-orion-border bg-orion-bg-tertiary px-4 py-3.5">
          <span
            className={cn(
              "h-2 w-2 shrink-0 rounded-full",
              CATEGORY_DOT[item.category],
            )}
          />
          <div className="min-w-0 flex-1">
            <p className="mb-0.5 text-[9px] font-semibold uppercase tracking-[0.08em] text-orion-fg-subtle">
              {item.category}
            </p>
            <p className="mb-1 truncate font-serif text-base leading-tight text-orion-fg">
              {item.name}
            </p>
            <p className="text-xs text-orion-fg-faint">
              Archived {formatArchiveDate(item.archivedAt)}
              {item.sessionType ? ` · ${item.sessionType} session` : ""}
            </p>
          </div>
        </div>

        {/* Form */}
        <div className="px-8 pt-5 pb-2">
          {/* Destination radio group */}
          <div className="mb-[18px]">
            <p
              id="restore-destination-label"
              className="mb-2 text-[10px] font-semibold uppercase tracking-[0.1em] text-orion-fg-subtle"
            >
              Restore to
            </p>
            <div
              role="radiogroup"
              aria-labelledby="restore-destination-label"
              className="flex flex-col gap-1.5"
            >
              {destinationOptions.map((option) => {
                const selected = destination === option.value;
                return (
                  <div key={option.value}>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => setDestination(option.value)}
                      className={cn(
                        "flex w-full items-start gap-2.5 border px-3 py-[11px] text-left",
                        "transition-colors duration-100",
                        "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orion-gold",
                        selected
                          ? "border-orion-gold bg-orion-gold/[0.12]"
                          : "border-orion-border bg-orion-bg-secondary hover:border-orion-fg-muted",
                      )}
                    >
                      <span
                        aria-hidden="true"
                        className={cn(
                          "mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border-[1.5px]",
                          selected
                            ? "border-orion-gold"
                            : "border-orion-fg-muted",
                        )}
                      >
                        {selected && (
                          <span className="h-1.5 w-1.5 rounded-full bg-orion-gold" />
                        )}
                      </span>
                      <span className="flex-1">
                        <span
                          className={cn(
                            "block text-orion-sm leading-snug",
                            selected
                              ? "font-medium text-orion-gold"
                              : "text-orion-fg",
                          )}
                        >
                          {option.name}
                        </span>
                        <span className="mt-0.5 block text-xs leading-snug text-orion-fg-subtle">
                          {option.desc}
                        </span>
                      </span>
                    </button>

                    {/* Inline project picker — only under the "project" row */}
                    {option.value === "project" && selected && (
                      <div className="border border-t-0 border-orion-border bg-orion-bg-secondary px-3 py-2.5 pl-[38px]">
                        <div className="mb-2 flex items-center gap-2 border border-orion-border bg-orion-bg-tertiary px-2.5 py-1.5">
                          <Search
                            className="h-3 w-3 shrink-0 text-orion-fg-subtle"
                            aria-hidden="true"
                          />
                          <input
                            type="text"
                            value={projectSearch}
                            onChange={(e) => setProjectSearch(e.target.value)}
                            placeholder="Search projects..."
                            aria-label="Search projects"
                            className="w-full bg-transparent text-xs text-orion-fg placeholder:text-orion-fg-subtle focus:outline-hidden"
                          />
                        </div>
                        <div className="max-h-[160px] overflow-y-auto">
                          {filteredProjects.length === 0 ? (
                            <p className="px-2 py-3 text-xs text-orion-fg-subtle">
                              {projects.length === 0
                                ? "No active projects."
                                : "No projects match your search."}
                            </p>
                          ) : (
                            <ul className="flex flex-col gap-0.5">
                              {filteredProjects.map((project) => {
                                const picked =
                                  selectedProjectId === project.id;
                                return (
                                  <li key={project.id}>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setSelectedProjectId(project.id)
                                      }
                                      className={cn(
                                        "flex w-full items-center gap-2 px-2 py-1.5 text-left text-xs",
                                        "transition-colors duration-100",
                                        "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orion-gold",
                                        picked
                                          ? "bg-orion-gold/[0.12] text-orion-gold"
                                          : "text-orion-fg hover:bg-orion-gold/[0.04]",
                                      )}
                                    >
                                      <span
                                        aria-hidden="true"
                                        className={cn(
                                          "h-1.5 w-1.5 shrink-0 rounded-full",
                                          picked
                                            ? "bg-orion-gold"
                                            : "bg-orion-fg-muted",
                                        )}
                                      />
                                      <span className="truncate">
                                        {project.name}
                                      </span>
                                    </button>
                                  </li>
                                );
                              })}
                            </ul>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Preserve linked references toggle (default ON) */}
          <div className="flex items-center gap-3 border-t border-orion-border py-3">
            <ToggleSwitch
              checked={preserveLinks}
              onChange={setPreserveLinks}
              label="Preserve linked references"
            />
            <div className="flex-1">
              <p className="text-orion-sm leading-snug text-orion-fg">
                Preserve linked references
              </p>
              <p className="mt-0.5 text-xs leading-snug text-orion-fg-subtle">
                Keep connections to sessions, contacts, and resources that
                reference this item.
              </p>
            </div>
          </div>

          {/* Re-activate agents toggle (default OFF — explicit opt-in) */}
          <div className="flex items-center gap-3 border-t border-orion-border py-3">
            <ToggleSwitch
              checked={reactivateAgents}
              onChange={setReactivateAgents}
              label="Re-activate agents"
            />
            <div className="flex-1">
              <p className="text-orion-sm leading-snug text-orion-fg">
                Re-activate agents
              </p>
              <p className="mt-0.5 text-xs leading-snug text-orion-fg-subtle">
                If this item had scheduled or active agents, wake them up.
              </p>
            </div>
          </div>
        </div>

        {/* Inline error — sits directly above the buttons, keeps dialog open */}
        {error && (
          <div className="mx-8 mt-1 border border-orion-error/30 bg-orion-error/10 px-3 py-2">
            <p className="text-xs text-orion-error">{error}</p>
          </div>
        )}

        {/* Footer */}
        <div className="flex items-center justify-end gap-2.5 px-8 pb-6 pt-4">
          <span className="flex-1 text-xs text-orion-fg-faint">
            {"⌘↵ to restore"}
          </span>
          <Button
            variant="tertiary"
            size="sm"
            onClick={onClose}
            disabled={submitting}
          >
            Cancel
          </Button>
          <Button
            variant="default"
            size="sm"
            onClick={() => void handleRestore()}
            disabled={!canSubmit}
          >
            {submitting ? "Restoring..." : "Restore"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
