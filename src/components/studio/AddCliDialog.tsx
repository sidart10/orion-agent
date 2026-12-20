/**
 * AddCliDialog — the Studio Tools "Add CLI" dialog (Phase B: custom CLI
 * registry). Registers ANY CLI binary as a delegation tool: the user names the
 * binary (resolved on PATH) or points at an explicit location. The Rust side
 * (`add_custom_cli_tool`) validates the binary exists, persists it to app-data
 * `tools/custom-tools.json`, and merges it into `get_tool_catalog` — so the new
 * tool appears in the CLI section automatically via cliToolStore/useTools.
 *
 * Mirrors AddMcpDialog's structure + field styling. Submission goes through
 * `cliToolStore.addCustomTool` (IPC + catalog/discovery refresh in one step).
 */

"use client";

import { useCallback, useMemo, useState, type FormEvent } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useCliToolStore } from "@/stores/cliToolStore";

interface AddCliDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called with the new tool's slug so the tab can select it. */
  onAdded: (slug: string) => void;
}

const FIELD =
  "w-full rounded-6 border border-orion-border-subtle bg-orion-bg-secondary px-3 py-2 text-[13px] text-orion-fg outline-none placeholder:text-orion-fg-faint focus:border-orion-gold";
const LABEL = "text-[11px] font-semibold uppercase tracking-[0.06em] text-orion-fg-muted";

/** Client-side mirror of the Rust slugify (lowercase, alnum runs joined by '-'). */
function slugify(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function AddCliDialog({ open, onOpenChange, onAdded }: AddCliDialogProps) {
  const addCustomTool = useCliToolStore((s) => s.addCustomTool);
  const catalog = useCliToolStore((s) => s.catalog);

  const [displayName, setDisplayName] = useState("");
  const [binaryName, setBinaryName] = useState("");
  const [binaryPath, setBinaryPath] = useState("");
  const [description, setDescription] = useState("");
  const [capsText, setCapsText] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const nameValid = displayName.trim().length > 0;
  const binaryTrimmed = binaryName.trim();
  const binaryValid =
    binaryTrimmed.length > 0 && !/[\s/\\]/.test(binaryTrimmed);
  const canSubmit = nameValid && binaryValid && !saving;

  // Warn on slug collisions with anything already in the catalog (built-in or custom).
  const dupWarning = useMemo(() => {
    const slug = slugify(binaryTrimmed);
    if (!slug) return null;
    const existing = catalog.find((c) => c.slug === slug);
    if (!existing) return null;
    return existing.custom
      ? `“${slug}” is already registered — remove it first to re-add.`
      : `“${slug}” is a built-in tool — it can't be replaced.`;
  }, [binaryTrimmed, catalog]);

  const reset = useCallback(() => {
    setDisplayName("");
    setBinaryName("");
    setBinaryPath("");
    setDescription("");
    setCapsText("");
    setError(null);
  }, []);

  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (!next) reset();
      onOpenChange(next);
    },
    [onOpenChange, reset],
  );

  const handleSubmit = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      if (!canSubmit) return;
      setSaving(true);
      setError(null);
      try {
        const capabilities = capsText
          .split("\n")
          .map((s) => s.trim())
          .filter(Boolean);
        const def = await addCustomTool({
          displayName: displayName.trim(),
          binaryName: binaryTrimmed,
          binaryPath: binaryPath.trim() || undefined,
          description: description.trim() || undefined,
          capabilities: capabilities.length > 0 ? capabilities : undefined,
        });
        onAdded(def.slug);
        handleOpenChange(false);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setSaving(false);
      }
    },
    [
      canSubmit,
      capsText,
      displayName,
      binaryTrimmed,
      binaryPath,
      description,
      addCustomTool,
      onAdded,
      handleOpenChange,
    ],
  );

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Add CLI tool</DialogTitle>
          <DialogDescription>
            Register a command-line tool Orion can run. The binary must already
            be installed — name it if it&rsquo;s on your PATH, or point at the
            file directly.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          {/* display name */}
          <div className="flex flex-col gap-1.5">
            <label htmlFor="cli-name" className={LABEL}>
              Name
            </label>
            <input
              id="cli-name"
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="e.g. FFmpeg, Pandoc, ImageMagick"
              className={FIELD}
              autoFocus
            />
          </div>

          {/* binary */}
          <div className="flex flex-col gap-1.5">
            <label htmlFor="cli-binary" className={LABEL}>
              Binary
            </label>
            <input
              id="cli-binary"
              type="text"
              value={binaryName}
              onChange={(e) => setBinaryName(e.target.value)}
              placeholder="e.g. ffmpeg"
              className={FIELD}
            />
            {binaryTrimmed.length > 0 && !binaryValid && (
              <p className="text-[11px] text-orion-error">
                Use the bare command name — no spaces or slashes. Put a full
                location in the path field below.
              </p>
            )}
            {dupWarning && (
              <p className="text-[11px] text-orion-warning">{dupWarning}</p>
            )}
          </div>

          {/* explicit path */}
          <div className="flex flex-col gap-1.5">
            <label htmlFor="cli-path" className={LABEL}>
              Path <span className="font-normal normal-case tracking-normal text-orion-fg-faint">(optional — when not on PATH)</span>
            </label>
            <input
              id="cli-path"
              type="text"
              value={binaryPath}
              onChange={(e) => setBinaryPath(e.target.value)}
              placeholder="~/bin/ffmpeg"
              className={FIELD}
            />
          </div>

          {/* description */}
          <div className="flex flex-col gap-1.5">
            <label htmlFor="cli-desc" className={LABEL}>
              Description <span className="font-normal normal-case tracking-normal text-orion-fg-faint">(optional)</span>
            </label>
            <input
              id="cli-desc"
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="What Orion should use it for"
              className={FIELD}
            />
          </div>

          {/* capabilities */}
          <div className="flex flex-col gap-1.5">
            <label htmlFor="cli-caps" className={LABEL}>
              Capabilities <span className="font-normal normal-case tracking-normal text-orion-fg-faint">(one per line, optional)</span>
            </label>
            <textarea
              id="cli-caps"
              value={capsText}
              onChange={(e) => setCapsText(e.target.value)}
              placeholder={"Convert video and audio formats\nExtract frames from video"}
              rows={3}
              className={cn(FIELD, "resize-none")}
            />
          </div>

          {error && (
            <div className="border border-orion-error/30 bg-orion-error/10 px-3 py-2">
              <p className="text-[12px] text-orion-error">{error}</p>
            </div>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="tertiary"
              onClick={() => handleOpenChange(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="default"
              disabled={!canSubmit}
              data-testid="cli-add-submit"
            >
              {saving ? "Checking…" : "Add tool"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
