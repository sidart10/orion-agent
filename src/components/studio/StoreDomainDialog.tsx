/**
 * StoreDomainDialog — the Add prompt for a per-store TEMPLATED connector (e.g.
 * the Shopify Storefront MCP, whose URL is `https://{shop}/api/mcp` and so can't
 * be a static catalog endpoint). The user enters their store domain; Orion
 * resolves it via `resolveStoreEndpoint` and writes the canonical `{type,url}`
 * vault `.mcp.json` entry through the SAME data layer (`addMcpServerEntry`) as
 * the one-click gallery Add. No auth — Storefront MCP is a public endpoint.
 *
 * Mirrors AddMcpDialog's field styling + reuse-the-data-layer pattern; it stays
 * a single-purpose prompt (one field) rather than overloading AddMcpDialog's
 * transport/auth modes.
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
import { addMcpServerEntry } from "@/lib/ipc/mcp";
import {
  resolveStoreEndpoint,
  toAddPayloadWithDomain,
  type ConnectorCatalogEntry,
} from "@/lib/studio/connectorCatalog";

interface StoreDomainDialogProps {
  /** The templated connector being added; `null` keeps the dialog closed. */
  entry: ConnectorCatalogEntry | null;
  onOpenChange: (open: boolean) => void;
  /** Called with the new server name after a successful write. */
  onAdded: (serverName: string) => void;
}

const FIELD =
  "w-full rounded-6 border border-orion-border-subtle bg-orion-bg-secondary px-3 py-2 text-[13px] text-orion-fg outline-none placeholder:text-orion-fg-faint focus:border-orion-gold";
const LABEL = "text-[11px] font-semibold uppercase tracking-[0.06em] text-orion-fg-muted";

export function StoreDomainDialog({ entry, onOpenChange, onAdded }: StoreDomainDialogProps) {
  const [domain, setDomain] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Live-resolve the endpoint for the preview + submit gate (null = invalid).
  const resolvedUrl = useMemo(
    () =>
      entry?.endpointTemplate
        ? resolveStoreEndpoint(entry.endpointTemplate, domain)
        : null,
    [entry, domain],
  );
  const canSubmit = !!resolvedUrl && !saving;

  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (!next) {
        setDomain("");
        setError(null);
        setSaving(false);
      }
      onOpenChange(next);
    },
    [onOpenChange],
  );

  const handleSubmit = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      if (!entry || !canSubmit) return;
      setSaving(true);
      setError(null);
      try {
        const { name, entry: canonical } = toAddPayloadWithDomain(entry, domain);
        await addMcpServerEntry(name, { ...canonical });
        onAdded(name);
        handleOpenChange(false);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setSaving(false);
      }
    },
    [entry, canSubmit, domain, onAdded, handleOpenChange],
  );

  return (
    <Dialog open={entry !== null} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Add {entry?.name ?? "store connector"}</DialogTitle>
          <DialogDescription>
            Enter your store domain. Orion connects to its public Storefront MCP
            endpoint — no sign-in needed.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="store-domain" className={LABEL}>
              Store domain
            </label>
            <input
              id="store-domain"
              type="text"
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              placeholder="your-store.myshopify.com"
              className={FIELD}
              autoFocus
            />
            {resolvedUrl ? (
              <p className="text-[11px] text-orion-fg-subtle">
                → <span className="text-orion-fg-muted">{resolvedUrl}</span>
              </p>
            ) : domain.trim().length > 0 ? (
              <p className="text-[11px] text-orion-error">
                Enter a valid store domain (e.g. your-store.myshopify.com).
              </p>
            ) : null}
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
            <Button type="submit" variant="default" disabled={!canSubmit}>
              {saving ? "Adding…" : "Add"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
