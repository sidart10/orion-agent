/**
 * CaptureLinkChip — Phase 8 / R3. When a bare link is pasted into the composer,
 * a dismissible offer to file it as a Resource appears above the input.
 *
 * AI-WITH-YOU: capture is an explicit, visible step. Clicking Save is the
 * user-owned accept seam — it routes the URL to the `capture-url` skill, which
 * fetches the body via the R2 CLI sink and PROPOSES type/tags for the user to
 * confirm before anything is filed. Dismiss leaves the link as plain text in
 * the message. Nothing is captured silently.
 *
 * One gold action per view: Save is the chip's salient action (the user's last
 * move was pasting a link); the composer Send button is intentionally not gold.
 */

"use client";

import { Link2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui";

export interface CaptureLinkChipProps {
  url: string;
  onSave: () => void;
  onDismiss: () => void;
  disabled?: boolean;
  className?: string;
}

/** Host of the URL (www-stripped) for a compact, recognizable label. */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

export function CaptureLinkChip({
  url,
  onSave,
  onDismiss,
  disabled,
  className,
}: CaptureLinkChipProps) {
  return (
    <div
      data-testid="capture-link-chip"
      className={cn(
        "rounded-4 mb-2 flex items-center gap-2 border border-orion-border bg-orion-bg-tertiary",
        className,
      )}
      style={{ padding: "6px 8px 6px 10px" }}
    >
      <Link2
        className="h-3.5 w-3.5 shrink-0 text-orion-fg-muted"
        aria-hidden="true"
      />
      <span className="min-w-0 flex-1 truncate text-[12px] text-orion-fg-muted">
        Save <span className="text-orion-fg">{hostOf(url)}</span> to Resources?
      </span>
      <Button
        type="button"
        size="sm"
        variant="secondary"
        onClick={onSave}
        disabled={disabled}
        data-testid="capture-link-chip-save"
        className="h-7 px-3 text-[12px]"
      >
        Save
      </Button>
      <Button
        type="button"
        size="icon"
        variant="tertiary"
        onClick={onDismiss}
        aria-label="Dismiss link capture"
        data-testid="capture-link-chip-dismiss"
        className="ml-0.5 h-6 w-6 text-orion-fg-subtle no-underline hover:text-orion-fg-muted"
      >
        <X className="h-3.5 w-3.5" />
      </Button>
    </div>
  );
}
