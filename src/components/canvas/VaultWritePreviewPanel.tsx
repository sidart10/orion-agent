/**
 * VaultWritePreviewPanel — the AI-WITH-YOU seam for canvas vault writes (IMPL-028).
 *
 * Renders `canvasStore.pendingWrites` — the proposals staged by the canvas
 * bridge's `vault.proposeWrite` method. When canvas-generated code asks to save
 * a file into the vault (e.g. "save this as Resources/notes/recipe.html"), Orion
 * does NOT silently write: the bridge handler ENQUEUES a proposal and this panel
 * surfaces it as a diff with a user-owned seam.
 *
 * AI-WITH-YOU GATE (`docs/design/reference/ai-with-you-gate.md` violation #7,
 * `silent-capture-or-edit`): every proposal shows the proposed contents diffed
 * against the current on-disk file (or against empty for a new file), and the
 * user owns the last move — Apply / Edit / Discard. Per "one gold action per
 * view", ONLY Apply is the gold (primary) action; Edit + Discard are secondary /
 * destructive. No keyboard shortcut applies a write (each Apply is an explicit
 * click — the risk[0] mitigation in IMPL-028).
 *
 * STYLE CONTRACT (docs/design/reference/orion-design-tokens.md +
 * orion-component-standards.md): orion-* tokens only (no raw Tailwind colors),
 * border-radius is globally 0 (no rounded-*), no dark: variants, no italics.
 * Buttons use the <Button> design-system component.
 */

"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { FilePlus, Pencil, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui";
import { cn } from "@/lib/utils";
import { useCanvasStore, type WriteProposal } from "@/stores/canvasStore";
import { readCanvasFile } from "@/lib/canvas/file-io";
import { resolveVaultPath } from "@/lib/path-service";
import { computeLineDiff, type DiffRow } from "@/lib/canvas/diff";

// The line-diff helper moved to `@/lib/canvas/diff` (Track C3) so the multi-file
// DiffApprovalPanel can share it. Re-exported here so existing importers (and the
// IMPL-028 test) keep resolving `computeLineDiff` / `DiffRow` from this module.
export { computeLineDiff };
export type { DiffRow };

/** Orion-token classes per diff row kind (background tint + full-strength text). */
const ROW_STYLES: Record<DiffRow["kind"], string> = {
  added: "bg-orion-success/10 text-orion-success",
  removed: "bg-orion-error/10 text-orion-error",
  unchanged: "text-orion-fg-muted",
};

/** Prefix glyph per diff row kind. */
const ROW_PREFIX: Record<DiffRow["kind"], string> = {
  added: "+",
  removed: "-",
  unchanged: " ",
};

// ── Per-proposal card ───────────────────────────────────────────────────────

interface ProposalCardProps {
  proposal: WriteProposal;
}

/**
 * One pending proposal: path + optional summary + inline diff + the three
 * user-owned actions (Apply / Edit / Discard). Reads the current on-disk file
 * lazily so the diff compares proposed vs current (or vs empty for a new file).
 */
function ProposalCard({ proposal }: ProposalCardProps): React.JSX.Element {
  const applyProposal = useCanvasStore((s) => s.applyProposal);
  const editProposal = useCanvasStore((s) => s.editProposal);
  const discardProposal = useCanvasStore((s) => s.discardProposal);

  const [currentContents, setCurrentContents] = useState<string>("");
  const [isEditing, setIsEditing] = useState(false);
  const [draft, setDraft] = useState<string>(proposal.contents);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Lazily read the current on-disk file (empty for a new file / read failure).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const absolutePath = resolveVaultPath(proposal.path);
        const { content } = await readCanvasFile(absolutePath);
        if (!cancelled) setCurrentContents(content);
      } catch {
        // New file (or unreadable) — diff against empty.
        if (!cancelled) setCurrentContents("");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [proposal.path]);

  const diff = useMemo(
    () => computeLineDiff(currentContents, proposal.contents),
    [currentContents, proposal.contents],
  );

  const isNewFile = currentContents === "";

  const handleApply = useCallback(async () => {
    setApplying(true);
    setError(null);
    try {
      await applyProposal(proposal.proposalId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Write failed");
      setApplying(false);
    }
  }, [applyProposal, proposal.proposalId]);

  const handleSaveEdit = useCallback(() => {
    editProposal(proposal.proposalId, { contents: draft });
    setIsEditing(false);
  }, [draft, editProposal, proposal.proposalId]);

  return (
    <div
      className="border border-orion-border bg-orion-surface"
      data-testid="vault-write-proposal"
      data-proposal-id={proposal.proposalId}
    >
      {/* Header: path + new/edit badge + summary */}
      <div className="flex items-start gap-2 border-b border-orion-border-muted px-3 py-2">
        <FilePlus className="mt-0.5 h-4 w-4 shrink-0 text-orion-gold" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm text-orion-fg" title={proposal.path}>
            {proposal.path}
          </p>
          <p className="text-xs text-orion-fg-faint">
            {isNewFile ? "New file" : "Overwrites existing file"}
          </p>
          {proposal.summary ? (
            <p className="mt-1 text-xs text-orion-fg-muted">{proposal.summary}</p>
          ) : null}
        </div>
      </div>

      {/* Diff (or editor) */}
      {isEditing ? (
        <textarea
          className="h-48 w-full resize-none border-0 bg-orion-bg-tertiary px-3 py-2 text-xs text-orion-fg outline-hidden"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          aria-label="Edit proposed contents"
          data-testid="vault-write-edit-textarea"
        />
      ) : (
        <div
          className="max-h-48 overflow-auto bg-orion-bg-tertiary px-3 py-2"
          data-testid="vault-write-diff"
        >
          {diff.length === 0 ? (
            <p className="text-xs text-orion-fg-faint">No changes.</p>
          ) : (
            diff.map((row, i) => (
              <pre
                key={i}
                className={cn("whitespace-pre-wrap text-xs leading-5", ROW_STYLES[row.kind])}
                data-diff-kind={row.kind}
              >
                {ROW_PREFIX[row.kind]} {row.text}
              </pre>
            ))
          )}
        </div>
      )}

      {error ? (
        <div className="border-t border-orion-error/30 bg-orion-error/10 px-3 py-2">
          <p className="text-xs text-orion-error">{error}</p>
        </div>
      ) : null}

      {/* Actions — Apply is the single gold action; Edit/Discard secondary. */}
      <div className="flex items-center gap-2 border-t border-orion-border-muted px-3 py-2">
        {isEditing ? (
          <>
            <Button
              variant="default"
              size="sm"
              onClick={handleSaveEdit}
              data-testid="vault-write-save-edit"
            >
              Save edit
            </Button>
            <Button
              variant="tertiary"
              size="sm"
              onClick={() => {
                setDraft(proposal.contents);
                setIsEditing(false);
              }}
            >
              Cancel
            </Button>
          </>
        ) : (
          <>
            <Button
              variant="default"
              size="sm"
              loading={applying}
              disabled={applying}
              onClick={handleApply}
              data-testid="vault-write-apply"
            >
              Apply
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={applying}
              onClick={() => {
                setDraft(proposal.contents);
                setIsEditing(true);
              }}
              data-testid="vault-write-edit"
            >
              <Pencil className="mr-1 h-3.5 w-3.5" aria-hidden />
              Edit
            </Button>
            <Button
              variant="destructive"
              size="sm"
              disabled={applying}
              onClick={() => discardProposal(proposal.proposalId)}
              data-testid="vault-write-discard"
            >
              <Trash2 className="mr-1 h-3.5 w-3.5" aria-hidden />
              Discard
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

// ── Panel ───────────────────────────────────────────────────────────────────

export interface VaultWritePreviewPanelProps {
  /** Optional caller-supplied close handler (e.g. collapse the panel). */
  onClose?: () => void;
  /** Extra classes for the outer container. */
  className?: string;
}

/**
 * Lists every pending vault-write proposal. Renders nothing when the queue is
 * empty (the panel is only relevant when the canvas has proposed a write).
 */
export function VaultWritePreviewPanel({
  onClose,
  className,
}: VaultWritePreviewPanelProps): React.JSX.Element | null {
  const pendingWrites = useCanvasStore((s) => s.pendingWrites);

  if (pendingWrites.length === 0) return null;

  return (
    <div
      className={cn(
        "flex flex-col border border-orion-border bg-orion-surface",
        className,
      )}
      data-testid="vault-write-preview-panel"
    >
      <div className="flex items-center justify-between border-b border-orion-border-muted px-3 py-2">
        <span className="text-xs uppercase tracking-wider font-semibold text-orion-fg-faint small-caps">
          Proposed vault writes ({pendingWrites.length})
        </span>
        {onClose ? (
          <Button
            variant="tertiary"
            size="icon"
            aria-label="Close proposed writes"
            onClick={onClose}
          >
            <X className="h-4 w-4" aria-hidden />
          </Button>
        ) : null}
      </div>
      <div className="flex flex-col gap-3 overflow-auto p-3">
        {pendingWrites.map((proposal) => (
          <ProposalCard key={proposal.proposalId} proposal={proposal} />
        ))}
      </div>
    </div>
  );
}
