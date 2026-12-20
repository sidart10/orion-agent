/**
 * Canvas diff helper (Track C3) — the shared line-diff used by both the legacy
 * single-file VaultWritePreviewPanel and the multi-file DiffApprovalPanel.
 *
 * No npm diff dependency (lockfile churn is forbidden for this task). This is a
 * small line-presence diff: each line is classified added / removed / unchanged
 * by comparing the two line arrays positionally with a shared-prefix +
 * shared-suffix trim, so an edit in the middle of a file does not mark every
 * trailing line changed. It is intentionally simple — enough to make the change
 * legible for the Approve / Reject / Request-changes decision, not a full Myers
 * diff.
 *
 * The module is pure (no React, no DOM) so it is trivially unit-testable and
 * importable from both browser and test contexts.
 */

/** One row of the rendered diff. */
export interface DiffRow {
  kind: "added" | "removed" | "unchanged";
  text: string;
}

/**
 * A diff row enriched with the line numbers it occupies on each side, for the
 * line-gutter rendering the mockup shows. `beforeLineNo`/`afterLineNo` are
 * 1-based; a row that only exists on one side has `null` for the other.
 */
export interface NumberedDiffRow extends DiffRow {
  beforeLineNo: number | null;
  afterLineNo: number | null;
}

/** Aggregate add/remove counts for a diff (the `+N -M` provenance summary). */
export interface DiffStats {
  added: number;
  removed: number;
}

/**
 * Build a minimal line-by-line diff between `before` (current file, '' if new)
 * and `after` (proposed contents). Trims the common prefix + suffix, then emits
 * the removed middle lines followed by the added middle lines.
 */
export function computeLineDiff(before: string, after: string): DiffRow[] {
  const beforeLines = before === "" ? [] : before.split("\n");
  const afterLines = after === "" ? [] : after.split("\n");

  let start = 0;
  const maxStart = Math.min(beforeLines.length, afterLines.length);
  while (start < maxStart && beforeLines[start] === afterLines[start]) {
    start += 1;
  }

  let endB = beforeLines.length;
  let endA = afterLines.length;
  while (
    endB > start &&
    endA > start &&
    beforeLines[endB - 1] === afterLines[endA - 1]
  ) {
    endB -= 1;
    endA -= 1;
  }

  const rows: DiffRow[] = [];
  for (let i = 0; i < start; i += 1) {
    rows.push({ kind: "unchanged", text: beforeLines[i] ?? "" });
  }
  for (let i = start; i < endB; i += 1) {
    rows.push({ kind: "removed", text: beforeLines[i] ?? "" });
  }
  for (let i = start; i < endA; i += 1) {
    rows.push({ kind: "added", text: afterLines[i] ?? "" });
  }
  for (let i = endB; i < beforeLines.length; i += 1) {
    rows.push({ kind: "unchanged", text: beforeLines[i] ?? "" });
  }
  return rows;
}

/**
 * Same diff as {@link computeLineDiff} but with 1-based line numbers per side —
 * the unified-view gutter rendering. `unchanged` rows advance BOTH counters;
 * `removed` advances only the before side; `added` advances only the after side.
 */
export function computeNumberedDiff(
  before: string,
  after: string,
): NumberedDiffRow[] {
  const rows = computeLineDiff(before, after);
  let beforeNo = 0;
  let afterNo = 0;
  return rows.map((row) => {
    if (row.kind === "unchanged") {
      beforeNo += 1;
      afterNo += 1;
      return { ...row, beforeLineNo: beforeNo, afterLineNo: afterNo };
    }
    if (row.kind === "removed") {
      beforeNo += 1;
      return { ...row, beforeLineNo: beforeNo, afterLineNo: null };
    }
    // added
    afterNo += 1;
    return { ...row, beforeLineNo: null, afterLineNo: afterNo };
  });
}

/** Count added/removed lines in a diff (the `+N -M` provenance summary). */
export function computeDiffStats(rows: DiffRow[]): DiffStats {
  let added = 0;
  let removed = 0;
  for (const row of rows) {
    if (row.kind === "added") added += 1;
    else if (row.kind === "removed") removed += 1;
  }
  return { added, removed };
}
