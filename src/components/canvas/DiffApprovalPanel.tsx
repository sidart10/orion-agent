/**
 * DiffApprovalPanel — the canvas Diff/Approval seam (Track C3, 2026-06-01).
 *
 * This is the AI-WITH-YOU ownership boundary for ALL staged vault writes. The
 * canvas bridge's `vault.proposeWrite` ENQUEUES a {@link WriteProposal} into
 * `canvasStore.pendingWrites` (it NEVER writes); this panel renders that GLOBAL
 * queue as a multi-file review surface: a left queue of proposals, a right
 * per-file diff (Unified / Before / After), and the three user-owned actions —
 * Approve / Reject / Request changes. It is the rich successor to the legacy
 * single-file VaultWritePreviewPanel, wired as the canvas `diff` tool-panel
 * (Track C2 placeholder).
 *
 * AI-WITH-YOU GATE (`docs/design/reference/ai-with-you-gate.md`):
 *   - `end-to-end-delivery-without-seam`: AI proposes/stages; the user owns the
 *     last move. NOTHING applies without an explicit user click.
 *   - `>1-gold-per-view`: EXACTLY ONE gold action per view. Approve is the gold
 *     primary (Button variant="default"); Reject is destructive (red text);
 *     Request changes is secondary (gold-outline, NOT gold-fill). The three are
 *     never all gold.
 *   - `silent-capture-or-edit`: every write is visible (diffed) and reversible
 *     (reject / request-changes); the only write path is the user's Approve.
 *   - `widget-without-provenance`: each proposal shows its source — the vault
 *     path, the optional summary, the `+N -M` change count, and the conversation
 *     it was staged from.
 *
 * STYLE CONTRACT (docs/design/reference/orion-design-tokens.md +
 * orion-component-standards.md): orion-* tokens only (no raw Tailwind colors,
 * no dark: variants), border-radius is globally 0 (no rounded-*), no italics,
 * gold ONLY for the single Approve primary with `text-[#1A1A1A]`. Motion via
 * motion/react with the mandatory useReducedMotion gate (motion-conventions.md).
 */

"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AnimatePresence,
  motion,
  useReducedMotion,
  DURATION,
  EASE,
} from "@/lib/motion";
import { Check, GitCompare, MessageSquare, X } from "lucide-react";
import { Button } from "@/components/ui";
import { cn } from "@/lib/utils";
import { useCanvasStore, type WriteProposal } from "@/stores/canvasStore";
import { readCanvasFile } from "@/lib/canvas/file-io";
import { resolveVaultPath } from "@/lib/path-service";
import {
  computeNumberedDiff,
  computeDiffStats,
  type NumberedDiffRow,
} from "@/lib/canvas/diff";

// ── Diff view modes ───────────────────────────────────────────────────────────

type DiffView = "unified" | "before" | "after";

const DIFF_VIEWS: { id: DiffView; label: string }[] = [
  { id: "unified", label: "Unified" },
  { id: "before", label: "Before" },
  { id: "after", label: "After" },
];

/** Orion-token classes per diff row kind (background tint + full-strength text). */
const ROW_STYLES: Record<NumberedDiffRow["kind"], string> = {
  added: "bg-orion-success/10 text-orion-success",
  removed: "bg-orion-error/10 text-orion-error",
  unchanged: "text-orion-fg-muted",
};

/** Prefix glyph per diff row kind. */
const ROW_PREFIX: Record<NumberedDiffRow["kind"], string> = {
  added: "+",
  removed: "-",
  unchanged: " ",
};

/** Just the file name from a vault-relative path (cross-platform). */
function baseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

// ── Hook: read the current on-disk contents for the selected proposal ───────────

/**
 * Lazily read the proposal's current on-disk file so the diff compares proposed
 * vs current (empty for a new file / unreadable). Returns the current contents.
 */
function useCurrentContents(path: string): { current: string; isNew: boolean } {
  const [current, setCurrent] = useState<string>("");
  const [isNew, setIsNew] = useState<boolean>(true);

  useEffect(() => {
    let cancelled = false;
    setCurrent("");
    setIsNew(true);
    (async () => {
      try {
        const absolutePath = resolveVaultPath(path);
        const { content } = await readCanvasFile(absolutePath);
        if (!cancelled) {
          setCurrent(content);
          setIsNew(content === "");
        }
      } catch {
        // New file (or unreadable) — diff against empty.
        if (!cancelled) {
          setCurrent("");
          setIsNew(true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [path]);

  return { current, isNew };
}

// ── Queue (left rail) ───────────────────────────────────────────────────────

interface QueueProps {
  proposals: WriteProposal[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}

/** The left rail: one row per pending proposal. Mirrors the mockup `.queue`. */
function Queue({ proposals, selectedId, onSelect }: QueueProps) {
  const reduce = useReducedMotion();
  return (
    <aside
      className="flex flex-col overflow-hidden border-r border-orion-border bg-orion-bg-secondary"
      data-testid="diff-approval-queue"
    >
      <div className="flex items-center justify-between px-2 py-2">
        <span className="text-[10px] uppercase tracking-wider font-semibold text-orion-fg-faint small-caps">
          Queue
        </span>
        <span className="text-[10px] text-orion-fg-faint" data-testid="diff-approval-queue-count">
          {proposals.length}
        </span>
      </div>
      <div className="flex-1 overflow-auto">
        <AnimatePresence initial={false}>
          {proposals.map((p) => {
            const isActive = p.proposalId === selectedId;
            return (
              <motion.button
                key={p.proposalId}
                type="button"
                layout={!reduce}
                initial={reduce ? false : { opacity: 0, y: -4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={reduce ? { opacity: 0 } : { opacity: 0, y: -4 }}
                transition={
                  reduce
                    ? { duration: 0 }
                    : { duration: DURATION.entrance, ease: EASE.luxury }
                }
                onClick={() => onSelect(p.proposalId)}
                className={cn(
                  "block w-full px-2 py-2 text-left transition-colors",
                  isActive
                    ? "bg-orion-gold/[0.12]"
                    : "hover:bg-orion-gold/[0.04]",
                )}
                data-testid="diff-approval-queue-item"
                data-proposal-id={p.proposalId}
                data-active={isActive ? "true" : undefined}
                aria-current={isActive ? "true" : undefined}
              >
                <span className="flex items-center gap-1.5">
                  <span
                    className={cn(
                      "h-1.5 w-1.5 shrink-0",
                      p.status === "changes-requested"
                        ? "bg-orion-warning"
                        : "bg-orion-gold",
                    )}
                    aria-hidden
                  />
                  <span className="truncate text-[11px] font-medium text-orion-fg">
                    {baseName(p.path)}
                  </span>
                </span>
                {p.status === "changes-requested" ? (
                  <span className="block pl-3 text-[10px] text-orion-warning">
                    Changes requested
                  </span>
                ) : null}
              </motion.button>
            );
          })}
        </AnimatePresence>
      </div>
    </aside>
  );
}

// ── Review surface (right) ────────────────────────────────────────────────────

interface ReviewProps {
  proposal: WriteProposal;
  proposals: WriteProposal[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}

/**
 * The review surface for the selected proposal. Layout mirrors the mockup
 * (visual-pass 2026-06-05): a FULL-WIDTH head (path + provenance + the three
 * actions — mockup `.review-head` spans queue + diff), then the `.diff-shell`
 * grid of the queue rail beside the Unified/Before/After toggle + diff body.
 */
function Review({ proposal, proposals, selectedId, onSelect }: ReviewProps) {
  const applyProposal = useCanvasStore((s) => s.applyProposal);
  const discardProposal = useCanvasStore((s) => s.discardProposal);
  const requestChangesProposal = useCanvasStore((s) => s.requestChangesProposal);

  const { current, isNew } = useCurrentContents(proposal.path);
  const [view, setView] = useState<DiffView>("unified");
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [requesting, setRequesting] = useState(false);
  const [feedback, setFeedback] = useState("");

  const numbered = useMemo(
    () => computeNumberedDiff(current, proposal.contents),
    [current, proposal.contents],
  );
  const stats = useMemo(() => computeDiffStats(numbered), [numbered]);

  const handleApprove = useCallback(async () => {
    setApplying(true);
    setError(null);
    try {
      await applyProposal(proposal.proposalId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Write failed");
      setApplying(false);
    }
  }, [applyProposal, proposal.proposalId]);

  const handleSubmitChangeRequest = useCallback(() => {
    requestChangesProposal(proposal.proposalId, feedback);
    setRequesting(false);
    setFeedback("");
  }, [feedback, proposal.proposalId, requestChangesProposal]);

  // Provenance line: source + scope (mirrors the mockup review-title sub-line).
  const provenance = [
    "Staged write",
    proposal.conversationId ? "this chat" : "no conversation",
  ].join(" · ");

  return (
    <section
      className="flex h-full min-w-0 flex-col overflow-hidden"
      data-testid="diff-approval-review"
      data-proposal-id={proposal.proposalId}
    >
      {/* Full-width head: path + provenance + the three actions (.review-head) */}
      <div
        className="flex items-center gap-3 border-b border-orion-border"
        style={{ padding: "12px 18px" }}
      >
        <div className="min-w-0 flex-1">
          <p
            className="truncate text-sm font-medium text-orion-fg"
            title={proposal.path}
          >
            {proposal.path}
          </p>
          <p className="text-[11px] text-orion-fg-subtle" data-testid="diff-approval-provenance">
            {isNew ? "New file" : "Overwrites existing"} · {provenance} ·{" "}
            <span className="text-orion-success">+{stats.added}</span>{" "}
            <span className="text-orion-error">-{stats.removed}</span>
          </p>
          {proposal.summary ? (
            <p className="mt-0.5 truncate text-[11px] text-orion-fg-muted">
              {proposal.summary}
            </p>
          ) : null}
        </div>
        {/* AI-WITH-YOU: exactly one gold action (Approve). Reject = destructive,
            Request changes = secondary (gold-outline, NOT gold-fill). */}
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            variant="destructive"
            size="sm"
            className="rounded-6"
            disabled={applying}
            onClick={() => discardProposal(proposal.proposalId)}
            data-testid="diff-approval-reject"
          >
            <X className="mr-1 h-3.5 w-3.5" aria-hidden />
            Reject
          </Button>
          <Button
            variant="secondary"
            size="sm"
            className="rounded-6"
            disabled={applying}
            onClick={() => setRequesting((v) => !v)}
            data-testid="diff-approval-request-changes"
            aria-expanded={requesting}
          >
            <MessageSquare className="mr-1 h-3.5 w-3.5" aria-hidden />
            Request changes
          </Button>
          <Button
            variant="default"
            size="sm"
            className="rounded-6"
            loading={applying}
            disabled={applying}
            onClick={handleApprove}
            data-testid="diff-approval-approve"
          >
            <Check className="mr-1 h-3.5 w-3.5" aria-hidden />
            Approve
          </Button>
        </div>
      </div>

      {/* Changes-requested banner (warning pattern, orion-component-standards Rule 5) */}
      {proposal.status === "changes-requested" ? (
        <div
          className="border-b border-orion-warning/30 bg-orion-warning/10 px-4 py-2"
          data-testid="diff-approval-changes-requested-banner"
        >
          <p className="text-xs text-orion-warning">
            Changes requested — not written.
            {proposal.changeRequest ? ` ${proposal.changeRequest}` : ""}
          </p>
        </div>
      ) : null}

      {/* Request-changes feedback composer (revealed on click) */}
      {requesting ? (
        <div
          className="flex flex-col gap-2 border-b border-orion-border-muted bg-orion-bg-tertiary px-4 py-3"
          data-testid="diff-approval-request-form"
        >
          <textarea
            className="h-20 w-full resize-none border border-orion-border bg-orion-surface px-2 py-1.5 text-xs text-orion-fg outline-hidden focus-within:border-orion-gold"
            placeholder="What should change? (optional)"
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
            aria-label="Change request feedback"
            data-testid="diff-approval-request-feedback"
          />
          <div className="flex items-center gap-1.5">
            <Button
              variant="secondary"
              size="sm"
              onClick={handleSubmitChangeRequest}
              data-testid="diff-approval-request-submit"
            >
              Send request
            </Button>
            <Button
              variant="tertiary"
              size="sm"
              onClick={() => {
                setRequesting(false);
                setFeedback("");
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : null}

      {error ? (
        <div className="border-b border-orion-error/30 bg-orion-error/10 px-4 py-2">
          <p className="text-xs text-orion-error">{error}</p>
        </div>
      ) : null}

      {/* diff-shell: queue rail beside the diff (.diff-shell grid) */}
      <div className="grid min-h-0 flex-1 grid-cols-[184px_1fr] overflow-hidden">
        <Queue proposals={proposals} selectedId={selectedId} onSelect={onSelect} />
        <section className="flex min-w-0 flex-col overflow-hidden">
          {/* View toggle: Unified / Before / After (mockup .diff-tabs) */}
          <div
            className="flex items-end border-b border-orion-border"
            style={{ height: 38, gap: 18, padding: "0 18px" }}
          >
            {DIFF_VIEWS.map((v) => (
              <button
                key={v.id}
                type="button"
                onClick={() => setView(v.id)}
                className={cn(
                  "border-b text-[12px] transition-colors",
                  view === v.id
                    ? "border-orion-gold text-orion-gold"
                    : "border-transparent text-orion-fg-muted hover:text-orion-fg",
                )}
                style={{ paddingBottom: 9 }}
                data-testid={`diff-approval-view-${v.id}`}
                data-active={view === v.id ? "true" : undefined}
              >
                {v.label}
              </button>
            ))}
          </div>

          {/* Diff body — on the page bg (mockup .code on --bg-0) */}
          <div
            className="flex-1 overflow-auto bg-orion-bg"
            data-testid="diff-approval-diff"
            data-view={view}
          >
            <DiffBody view={view} numbered={numbered} after={proposal.contents} before={current} />
          </div>
        </section>
      </div>
    </section>
  );
}

// ── Diff body (the rendered rows) ──────────────────────────────────────────────

interface DiffBodyProps {
  view: DiffView;
  numbered: NumberedDiffRow[];
  before: string;
  after: string;
}

/**
 * Renders the diff in the chosen view. Unified shows the add/remove rows with a
 * two-column line gutter; Before/After show the respective side as plain rows.
 */
function DiffBody({ view, numbered, before, after }: DiffBodyProps) {
  if (view === "before" || view === "after") {
    const text = view === "before" ? before : after;
    const lines = text === "" ? [] : text.split("\n");
    if (lines.length === 0) {
      return (
        <p className="px-4 py-3 text-xs text-orion-fg-faint">
          {view === "before" ? "New file — nothing before." : "Empty."}
        </p>
      );
    }
    return (
      <div className="py-2">
        {lines.map((line, i) => (
          <pre
            key={i}
            className="grid grid-cols-[44px_1fr] text-[11px] text-orion-fg-muted"
            style={{ lineHeight: 1.65, minHeight: 22 }}
          >
            <span className="pr-2.5 text-right text-orion-fg-faint select-none">
              {i + 1}
            </span>
            <span className="whitespace-pre-wrap pl-2.5">{line}</span>
          </pre>
        ))}
      </div>
    );
  }

  // Unified — single 44px line-no gutter (mockup .code-row: 44px / 1fr)
  if (numbered.length === 0) {
    return <p className="px-4 py-3 text-xs text-orion-fg-faint">No changes.</p>;
  }
  return (
    <div className="py-2">
      {numbered.map((row, i) => (
        <pre
          key={i}
          className={cn(
            "grid grid-cols-[44px_1fr] text-[11px]",
            ROW_STYLES[row.kind],
          )}
          style={{ lineHeight: 1.65, minHeight: 22 }}
          data-diff-kind={row.kind}
        >
          <span className="pr-2.5 text-right text-orion-fg-faint select-none">
            {row.afterLineNo ?? row.beforeLineNo ?? ""}
          </span>
          <span className="whitespace-pre-wrap pl-2.5">
            {ROW_PREFIX[row.kind]} {row.text}
          </span>
        </pre>
      ))}
    </div>
  );
}

// ── Panel (the canvas `diff` tool-panel body) ──────────────────────────────────

export interface DiffApprovalPanelProps {
  /** Extra classes for the outer container. */
  className?: string;
}

/**
 * The multi-file Diff/Approval queue — the canvas `diff` tool-panel body. Lists
 * `canvasStore.pendingWrites` in the left rail and renders the selected
 * proposal's diff + actions on the right. Shows an empty state when the queue is
 * empty (the canvas already gives the panel a tab; an empty state is correct
 * here rather than rendering nothing).
 */
export function DiffApprovalPanel({
  className,
}: DiffApprovalPanelProps): React.JSX.Element {
  const pendingWrites = useCanvasStore((s) => s.pendingWrites);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // Keep the selection valid: default to the first proposal; if the selected
  // proposal was approved/rejected and removed, fall back to the first remaining.
  useEffect(() => {
    if (pendingWrites.length === 0) {
      if (selectedId !== null) setSelectedId(null);
      return;
    }
    const stillPresent = pendingWrites.some((p) => p.proposalId === selectedId);
    if (!stillPresent) {
      setSelectedId(pendingWrites[0].proposalId);
    }
  }, [pendingWrites, selectedId]);

  const selected =
    pendingWrites.find((p) => p.proposalId === selectedId) ??
    pendingWrites[0] ??
    null;

  if (pendingWrites.length === 0) {
    return (
      <div
        className={cn(
          "flex h-full flex-col items-center justify-center px-6 text-center",
          className,
        )}
        data-testid="diff-approval-panel"
        data-empty="true"
      >
        <GitCompare className="mb-3 h-8 w-8 text-orion-fg-faint opacity-60" aria-hidden />
        <p className="text-sm text-orion-fg-muted">No proposed writes</p>
        <p className="mt-1 text-xs text-orion-fg-subtle">
          Staged vault writes appear here for your approval.
        </p>
      </div>
    );
  }

  return (
    <div
      className={cn("h-full overflow-hidden", className)}
      data-testid="diff-approval-panel"
    >
      {selected ? (
        <Review
          proposal={selected}
          proposals={pendingWrites}
          selectedId={selected.proposalId}
          onSelect={setSelectedId}
        />
      ) : null}
    </div>
  );
}

export default DiffApprovalPanel;
