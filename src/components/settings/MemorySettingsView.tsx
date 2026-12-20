"use client";

/**
 * MemorySettingsView — Settings section for memory-graph behavior.
 *
 * Ships the IMPL-W1-E toggle for the enrichment edge-type classifier:
 *
 *   - Default OFF. Per the AI-WITH-YOU gate (locked 2026-04-17), a
 *     background classifier that creates graph edges must be an explicit
 *     user opt-in. No silent autonomous edge creation.
 *   - First-enable confirmation dialog so the OFF → ON transition is a
 *     considered move, not an accidental click.
 *   - Disabling (ON → OFF) is frictionless — always a one-click escape hatch.
 *   - Provenance copy explains that enabled edges are tagged `source=agent`
 *     with graded strength and visible in the memory audit tool.
 *
 * The sidecar re-reads the preference at the start of every enrichment
 * pass (see `enrichment-pipeline.mjs::_syncClassifierFromPreference`), so
 * toggling takes effect on the next cycle without a restart.
 *
 * Reading order follows the agent-first convention: section header → what
 * Orion is doing (current state + toggle) → why it's off by default
 * (explain copy) → provenance (where the output appears).
 */

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

import { ToggleSwitch } from "@/components/ui/toggle-switch";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  getEdgeClassifierEnabled,
  setEdgeClassifierEnabled,
} from "@/lib/ipc/preferences";
import { memoryReindexNow } from "@/lib/ipc/memory";
import { logger } from "@/lib/logger";
import { SettingsSectionHeader } from "./SettingsSectionHeader";

// ─── Section Divider ──────────────────────────────────────────────

function SectionDivider({ title }: { title: string }) {
  return (
    <div className="mb-3 mt-8">
      <span className="text-xs uppercase tracking-wider font-semibold text-orion-fg-faint small-caps">
        {title}
      </span>
    </div>
  );
}

// ─── Component ────────────────────────────────────────────────────

export function MemorySettingsView() {
  const [enabled, setEnabled] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [reindexing, setReindexing] = useState(false);

  // Hydrate from persisted preferences on mount.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const value = await getEdgeClassifierEnabled();
        if (!cancelled) {
          setEnabled(value);
          setHydrated(true);
        }
      } catch (err) {
        logger.error("Failed to load edge classifier preference", err);
        if (!cancelled) setHydrated(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // OFF → ON requires confirmation; ON → OFF flips immediately.
  const handleToggle = useCallback(async (next: boolean) => {
    if (next) {
      setConfirmOpen(true);
      return;
    }
    setEnabled(false);
    try {
      await setEdgeClassifierEnabled(false);
      toast.success("Memory graph enrichment disabled.");
    } catch (err) {
      logger.error("Failed to persist edge classifier preference", err);
      setEnabled(true); // revert
      toast.error("Could not save memory setting.");
    }
  }, []);

  const handleConfirmEnable = useCallback(async () => {
    if (saving) return;
    setSaving(true);
    try {
      await setEdgeClassifierEnabled(true);
      setEnabled(true);
      setConfirmOpen(false);
      toast.success("Memory graph enrichment enabled.");
    } catch (err) {
      logger.error("Failed to persist edge classifier preference", err);
      toast.error("Could not save memory setting.");
    } finally {
      setSaving(false);
    }
  }, [saving]);

  const handleCancelEnable = useCallback(() => {
    if (saving) return;
    setConfirmOpen(false);
  }, [saving]);

  // Manual "Reindex now" — enqueues a full vault rebuild on the background
  // queue. User-invoked, so it satisfies the AI-WITH-YOU gate (the user owns
  // the action). Resolves once enqueued; the rebuild runs asynchronously.
  const handleReindexNow = useCallback(async () => {
    if (reindexing) return;
    setReindexing(true);
    try {
      await memoryReindexNow();
      toast.success(
        "Reindex started — Orion is rebuilding your memory in the background.",
      );
    } catch (err) {
      logger.error("Failed to enqueue memory reindex", err);
      toast.error("Could not start reindex. Memory may be unavailable.");
    } finally {
      setReindexing(false);
    }
  }, [reindexing]);

  return (
    <SettingsSectionHeader
      title="Memory"
      subtitle="Control how Orion grows and connects the knowledge graph built from your notes, projects, and conversations."
    >
      <div data-testid="memory-settings-view">
      <SectionDivider title="Graph Enrichment" />

      <div className="border border-orion-border bg-orion-surface">
        {/* Toggle row */}
        <div
          className="flex items-start justify-between gap-6 px-6 py-5"
          data-testid="edge-classifier-row"
        >
          <div className="min-w-0 flex-1">
            <p className="text-base font-medium text-orion-fg">
              Let Orion connect related entries automatically
            </p>
            <p className="text-sm text-orion-fg-muted mt-1 leading-relaxed">
              When enrichment runs every 2 hours, Orion will classify related
              notes, projects, and people and create links between them in your
              memory graph.
            </p>
          </div>
          <div className="shrink-0 pt-1">
            <ToggleSwitch
              checked={enabled}
              onChange={handleToggle}
              disabled={!hydrated}
              label="Enable memory graph enrichment"
            />
          </div>
        </div>

        {/* Provenance + default-off, collapsed to one line */}
        <div className="px-6 py-4 border-t border-orion-border-subtle">
          <p className="text-sm text-orion-fg-muted leading-relaxed">
            Off by default — enrichment sends graph metadata to the model.
            Provenance is recorded per entry.
          </p>
        </div>
      </div>

      <SectionDivider title="Index" />

      <div className="border border-orion-border bg-orion-surface">
        <div
          className="flex items-start justify-between gap-6 px-6 py-5"
          data-testid="reindex-now-row"
        >
          <div className="min-w-0 flex-1">
            <p className="text-base font-medium text-orion-fg">
              Reindex your memory
            </p>
            <p className="text-sm text-orion-fg-muted mt-1 leading-relaxed">
              Rebuild the search index over all your notes, projects, and
              resources. Useful after a large import or if search results seem
              out of date. Runs in the background — you can keep working.
            </p>
          </div>
          <div className="shrink-0 pt-1">
            <Button
              variant="secondary"
              onClick={handleReindexNow}
              disabled={reindexing}
              data-testid="reindex-now-button"
            >
              {reindexing ? "Starting…" : "Reindex now"}
            </Button>
          </div>
        </div>
      </div>

      {/* First-enable confirmation dialog */}
      <Dialog
        open={confirmOpen}
        onOpenChange={(open) => !open && handleCancelEnable()}
      >
        <DialogContent data-testid="edge-classifier-confirm-dialog">
          <DialogHeader>
            <DialogTitle>Enable memory graph enrichment?</DialogTitle>
            <DialogDescription>
              Orion will create graph connections automatically during
              background enrichment every 2 hours. You can disable this at any
              time and review all connections in the memory audit tool.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="secondary"
              onClick={handleCancelEnable}
              disabled={saving}
              data-testid="edge-classifier-confirm-cancel"
            >
              Cancel
            </Button>
            <Button
              onClick={handleConfirmEnable}
              disabled={saving}
              data-testid="edge-classifier-confirm-enable"
            >
              Enable
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      </div>
    </SettingsSectionHeader>
  );
}
