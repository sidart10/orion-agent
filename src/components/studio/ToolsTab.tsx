/**
 * ToolsTab — the Studio Tools surface (studio-tools pattern): a narrow 280px list
 * of tool SOURCES on the left (grouped Built-in · MCP servers · CLI tools), and
 * the selected source opens INLINE on the right as a workspace (its tools tree +
 * tool detail, or its connection/install controls). Mirrors SkillsTab.
 *
 * Tools are the model-callable surface. The built-in SDK tools + in-process
 * internal MCP servers come from the generated catalog (browser-safe, synchronous);
 * external MCP servers + CLI delegation tools come from live IPC. `useTools()`
 * merges them. This tab REUSES the existing mcp.ts / cli-tools.ts data layer — it
 * does NOT duplicate the Settings → Connected Services managers (round-2 F1=B).
 *
 * Scope (LOCKED 2026-06-09): MAIN VIEW ONLY. The Browse + Cross-CLI sub-views and
 * the per-external-tool allow/block permission editor (which needs runtime tool
 * enumeration) are deferred follow-ups.
 */

"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Plus,
  Search,
  Loader2,
  Server,
  Terminal,
  Compass,
  ArrowLeft,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { useStudioStore } from "@/stores/studioStore";
import { useCliToolStore } from "@/stores/cliToolStore";
import { useTools } from "@/hooks/useTools";
import {
  toggleMcpServer,
  startOAuthFlow,
  disconnectOAuth,
  addMcpServerEntry,
  subscribeOAuthEvents,
  installCompanionSkill,
} from "@/lib/ipc/mcp";
import {
  toAddPayload,
  requiresStoreDomain,
  CONNECTOR_CATALOG,
  type ConnectorCatalogEntry,
} from "@/lib/studio/connectorCatalog";
import {
  CONNECTOR_BROWSE_FILTERS,
  matchesConnectorBrowseFilter,
  type ConnectorBrowseFilterKey,
} from "@/lib/studio/connectorUxState";
import { maybeInstallCompanionSkill } from "@/lib/studio/companionSkills";
import type { ToolSource } from "@/lib/studio/toolCatalog";
import { DropdownMenu } from "@/components/ui/dropdown-menu";
import { StudioTabBar } from "./StudioTabBar";
import { ToolRow } from "./ToolRow";
import { ToolWorkspace } from "./ToolWorkspace";
import { AddMcpDialog, type AddMcpPrefill } from "./AddMcpDialog";
import { AddCliDialog } from "./AddCliDialog";
import { StoreDomainDialog } from "./StoreDomainDialog";
import { ConnectorGallery } from "./ConnectorGallery";

type FilterKey = "all" | "enabled" | "builtin" | "external" | "cli";

const FILTERS: { key: FilterKey; label: string }[] = [
  { key: "all", label: "All" },
  { key: "enabled", label: "Enabled" },
  { key: "builtin", label: "Built-in" },
  { key: "external", label: "External" },
  { key: "cli", label: "CLI" },
];

function matchesFilter(s: ToolSource, f: FilterKey): boolean {
  switch (f) {
    case "all":
      return true;
    case "enabled":
      return s.enabled;
    case "builtin":
      return (
        s.kind === "builtin" || s.kind === "internal" || s.kind === "orion-cli"
      );
    case "external":
      return s.kind === "external-mcp";
    case "cli":
      return s.kind === "cli";
  }
}

function matchesSearch(s: ToolSource, q: string): boolean {
  if (!q) return true;
  const t = q.toLowerCase();
  return (
    s.name.toLowerCase().includes(t) ||
    s.description.toLowerCase().includes(t) ||
    s.tools.some((tool) => tool.name.toLowerCase().includes(t)) ||
    Boolean(
      s.catalog &&
        [s.catalog.category, s.catalog.auth, s.catalog.transport].some((value) =>
          String(value ?? '').toLowerCase().includes(t),
        ),
    )
  );
}

function GroupHeader({ title, count }: { title: string; count: number }) {
  return (
    <div className="flex items-center gap-2.5 px-3 pb-1.5 pt-4">
      <span className="text-[9px] font-semibold uppercase tracking-[0.1em] text-orion-fg-faint">
        {title}
      </span>
      <span className="text-[10px] tabular-nums text-orion-fg-subtle">{count}</span>
      <span className="h-px flex-1 bg-orion-border-subtle" />
    </div>
  );
}

export function ToolsTab() {
  const { sources, catalog, loading, refresh } = useTools();
  const selectedKey = useStudioStore((s) => s.selectedToolSource);
  const selectSource = useStudioStore((s) => s.selectToolSource);
  const cliToggleEnabled = useCliToolStore((s) => s.toggleEnabled);
  const removeCustomTool = useCliToolStore((s) => s.removeCustomTool);

  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<FilterKey>("all");
  const [browseFilter, setBrowseFilter] = useState<ConnectorBrowseFilterKey>("all");
  const [browseCategory, setBrowseCategory] = useState<string | null>(null);
  const [browseMode, setBrowseMode] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  // Increment B: when adding an apikey connector from Browse, open AddMcpDialog
  // prefilled (the user only pastes the key). null = blank "+ Add" flow.
  const [apiKeyPrefill, setApiKeyPrefill] = useState<AddMcpPrefill | null>(null);
  const [addCliOpen, setAddCliOpen] = useState(false);
  // The per-store templated connector awaiting a store-domain prompt (null = closed).
  const [storeDomainEntry, setStoreDomainEntry] = useState<ConnectorCatalogEntry | null>(null);
  const [addingKey, setAddingKey] = useState<string | null>(null);
  // P0-3: which connector is mid sign-in. Drives the "Signing in…" button
  // state — the first (cold) OAuth start can take ~10-15s while the sidecar
  // boots, so the button must show progress instead of looking frozen.
  const [connectingKey, setConnectingKey] = useState<string | null>(null);

  const filtered = useMemo(
    () => sources.filter((s) => matchesSearch(s, search) && matchesFilter(s, filter)),
    [sources, search, filter],
  );

  // Browse-mode list: catalog rows filtered by search + ready/soon, grouped by
  // category (first-seen order via connectorsByCategory).
  const browseFiltered = useMemo(
    () =>
      catalog.filter(
        (s) =>
          matchesSearch(s, search) &&
          (!s.catalog || matchesConnectorBrowseFilter(s.catalog, browseFilter)) &&
          (!browseCategory || s.catalog?.category === browseCategory),
      ),
    [catalog, search, browseFilter, browseCategory],
  );

  const browseCounts = useMemo(() => {
    const counts = Object.fromEntries(
      CONNECTOR_BROWSE_FILTERS.map(({ key }) => [key, 0]),
    ) as Record<ConnectorBrowseFilterKey, number>;
    for (const source of catalog) {
      if (!source.catalog) continue;
      for (const { key } of CONNECTOR_BROWSE_FILTERS) {
        if (matchesConnectorBrowseFilter(source.catalog, key)) counts[key] += 1;
      }
    }
    return counts;
  }, [catalog]);

  // Stable category list for the Browse-mode left-rail nav (first-seen order,
  // derived from the full catalog so the nav doesn't shift as filters narrow).
  const browseCategories = useMemo(() => {
    const seen: string[] = [];
    for (const s of catalog) {
      const c = s.catalog?.category;
      if (c && !seen.includes(c)) seen.push(c);
    }
    return seen;
  }, [catalog]);

  const isBuiltinKind = (s: ToolSource) =>
    s.kind === "builtin" || s.kind === "internal" || s.kind === "orion-cli";
  const builtins = filtered.filter(isBuiltinKind);
  const external = filtered.filter((s) => s.kind === "external-mcp");
  const cli = filtered.filter((s) => s.kind === "cli");

  const counts = useMemo(
    () => ({
      all: sources.length,
      enabled: sources.filter((s) => s.enabled).length,
      builtin: sources.filter(isBuiltinKind).length,
      external: sources.filter((s) => s.kind === "external-mcp").length,
      cli: sources.filter((s) => s.kind === "cli").length,
    }),
    [sources],
  );

  const totalTools = useMemo(
    () => sources.reduce((n, s) => n + (s.toolCount ?? 0), 0),
    [sources],
  );

  // Default selection → first source so the workspace is never empty. In browse
  // mode the active list is the catalog, so default the selection from there.
  useEffect(() => {
    // Browse mode is a gallery — no per-row selection to default.
    if (browseMode) return;
    if (selectedKey || sources.length === 0) return;
    selectSource(sources[0].key);
  }, [browseMode, selectedKey, sources, selectSource]);

  // Refresh the source/status list when an OAuth flow completes or fails, so a
  // connector flips from "Authenticating…" to "connected" (or back to "Sign in")
  // WITHOUT a manual "Reload tools". The Studio Tools tab reads OAuth status via
  // direct IPC in useTools (not the Settings `mcpStore` subscription), so it must
  // wire its own listener — the success/error events are emitted by the sidecar
  // after the loopback callback completes `finishAuth` (oauth-singleton.mjs).
  useEffect(() => {
    let active = true;
    let unsub: (() => void) | undefined;
    void subscribeOAuthEvents({
      // Browser is opening — re-pull status so the backend's transient
      // 'authenticating' hydrates and the disabled "Signing in…" survives even
      // if the optimistic connectingKey is lost on a remount.
      onRedirect: () => {
        refresh();
      },
      onSuccess: () => {
        setConnectingKey(null);
        refresh();
      },
      onError: () => {
        setConnectingKey(null);
        refresh();
      },
    }).then((fn) => {
      if (active) unsub = fn;
      else fn(); // unmounted before the async subscribe resolved
    });
    return () => {
      active = false;
      unsub?.();
    };
  }, [refresh]);

  // The selected source resolves from the active list. In browse mode look in
  // `catalog` first (catalog keys never overlap installed sources — dedupe +
  // reserved-slug exclusion guarantee disjointness), then fall back to sources.
  const selected = useMemo(() => {
    if (browseMode) {
      return catalog.find((s) => s.key === selectedKey) ?? null;
    }
    return sources.find((s) => s.key === selectedKey) ?? null;
  }, [browseMode, sources, catalog, selectedKey]);

  // ── Mutation handlers (reuse the existing IPC layer) ──
  const handleToggle = async (source: ToolSource) => {
    try {
      if (source.kind === "external-mcp") {
        await toggleMcpServer(source.key, source.enabled); // enabled → disable
        refresh();
      } else if (source.kind === "cli") {
        // The store owns disabledTools; toggling updates the tab reactively.
        await cliToggleEnabled(source.key);
      }
      // builtin / internal are always-on — no-op.
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't update the tool.");
    }
  };

  const handleConnect = async (source: ToolSource) => {
    if (connectingKey) return; // re-entrancy guard (rapid repeat clicks)
    setConnectingKey(source.key);
    try {
      const status = await startOAuthFlow(source.key);
      if (status === "requires_registered_client") {
        // The endpoint issued no OAuth challenge (e.g. Google's API-gated MCP) —
        // it needs its own registered OAuth client, which Orion can't supply yet.
        // Terminal: no later success/error event will fire → clear the spinner now.
        toast.error(
          `${source.name} needs its own registered OAuth client — Orion can't sign in to it yet.`,
        );
        setConnectingKey(null);
      } else if (status === "already_authorized") {
        // Valid tokens already on disk — no browser, no later event. Clear +
        // refresh so the row flips to "Connected".
        setConnectingKey(null);
        refresh();
      }
      // status === "started": the browser is opening. KEEP connectingKey set so the
      // button reads a disabled "Signing in…" through the WHOLE consent flow —
      // startOAuthFlow resolves the instant the browser opens, NOT on completion,
      // so clearing here (the old `finally`) reverted to a clickable "Sign in"
      // mid-flow. subscribeOAuthEvents (onSuccess/onError) clears it when the flow
      // actually completes or fails.
    } catch (err) {
      // Surface the REAL rejection. Tauri rejects `invoke` with a STRING (the
      // Rust Err), not an Error instance, so `err instanceof Error` is false and
      // the generic fallback used to hide the actual cause (timeout / unknown
      // server / browser_launch_failed). Show String(err) so it's diagnosable.
      const msg = err instanceof Error ? err.message : String(err);
      toast.error(msg || "Couldn't start sign-in.");
      setConnectingKey(null);
    }
  };

  const handleDisconnect = async (source: ToolSource) => {
    try {
      await disconnectOAuth(source.key);
      refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't disconnect.");
    }
  };

  // Phase B: remove a user-registered custom CLI tool (registration only —
  // never deletes the binary). Store refreshes catalog + discovery itself.
  const handleRemoveCli = async (source: ToolSource) => {
    const ok = await removeCustomTool(source.key);
    if (ok) {
      toast.success(`Removed ${source.name}.`);
      if (selectedKey === source.key) selectSource(null);
    } else {
      const msg = useCliToolStore.getState().removeCustomError;
      toast.error(msg ?? "Couldn't remove the tool.");
    }
  };

  // Browse-connectors: clear the (catalog) selection on enter/exit so the
  // default-selection effect re-defaults from the now-active list, and reset
  // the search so a stale query doesn't hide the new list.
  const enterBrowse = () => {
    selectSource(null);
    setSearch("");
    setBrowseCategory(null);
    setBrowseMode(true);
  };
  const exitBrowse = () => {
    selectSource(null);
    setSearch("");
    setBrowseCategory(null);
    setBrowseMode(false);
  };

  // After a connector is added, install its companion skill IFF the skill is in
  // the vendored allowlist (Increment D, T2 — never gate on companionSkill != null).
  // Non-fatal + visible (AI-WITH-YOU: the vault write is surfaced, never silent).
  const runCompanionSkillInstall = (entry: ConnectorCatalogEntry) =>
    maybeInstallCompanionSkill(entry, {
      install: installCompanionSkill,
      onResult: (slug, files) =>
        toast.success(
          files > 0
            ? `Installed the ${slug} skill into your vault (${files} files).`
            : `The ${slug} skill is already in your vault.`,
        ),
      onError: (slug, message) =>
        toast.error(`Added the connector, but couldn't install its ${slug} skill: ${message}`),
    });

  // Add the selected catalog connector — mirrors AddMcpDialog exactly: write the
  // canonical vault .mcp.json entry, then start OAuth when the entry is an
  // oauth-http connector. refresh() re-pulls servers so the new connector
  // becomes a real external-mcp source (and is deduped out of Browse).
  const handleAddConnector = async (source: ToolSource) => {
    if (!source.catalog?.addable || addingKey) return; // re-entrancy guard
    // Resolve the REAL vendored catalog entry by slug (source.key === slug) so
    // toAddPayload sees the true endpoint/transport/auth/dcr. A prior synthetic
    // reconstruction hardcoded dcr:false here, so any isAddable change that gates
    // on dcr made toAddPayload throw for EVERY Browse-Add ("not addable").
    const realEntry = CONNECTOR_CATALOG.find((c) => c.slug === source.key);
    if (!realEntry) {
      toast.error("Couldn't find this connector in the catalog.");
      return;
    }
    // An apikey connector is added via the prefilled key dialog — its credential
    // lives in the keychain + a custom header (remote, Increment B) or an env var
    // (stdio, Increment C), which toAddPayload (below) has no slot for and THROWS
    // on. Open the dialog seeded so the user only pastes the key.
    if (realEntry.auth === "apikey") {
      // Increment C: stdio apikey (e.g. posteverywhere/autoposting).
      if (
        realEntry.transport === "stdio" &&
        realEntry.command &&
        realEntry.apiKeyEnvVar
      ) {
        setApiKeyPrefill({
          name: realEntry.slug,
          command: realEntry.command,
          args: realEntry.args ?? [],
          apiKeyEnvVar: realEntry.apiKeyEnvVar,
        });
        setAddOpen(true);
        return;
      }
      // Increment B: remote apikey with a custom header (e.g. exa).
      if (realEntry.endpoint && realEntry.apiKeyHeader) {
        setApiKeyPrefill({
          name: realEntry.slug,
          url: realEntry.endpoint,
          apiKeyHeader: realEntry.apiKeyHeader,
          transport: realEntry.transport === "sse" ? "sse" : "http",
        });
        setAddOpen(true);
        return;
      }
      // apikey but neither shape resolved — fall through; toAddPayload throws loud.
    }
    // A per-store templated connector (e.g. Shopify Storefront) has no static
    // URL — open the store-domain prompt, which resolves + writes the entry.
    if (requiresStoreDomain(realEntry)) {
      setStoreDomainEntry(realEntry);
      return;
    }
    setAddingKey(source.key);
    try {
      const { name, entry: canonical } = toAddPayload(realEntry);
      // Spread into a plain record — addMcpServerEntry takes Record<string,
      // unknown>; the typed CanonicalMcpEntry isn't index-assignable directly.
      await addMcpServerEntry(name, { ...canonical });
      let requiresClient = false;
      if (canonical.auth === "oauth") {
        // Open the browser sign-in (best-effort; the connector is already
        // written, so a failed OAuth start surfaces as "Sign in" in the list).
        try {
          const status = await startOAuthFlow(name);
          requiresClient = status === "requires_registered_client";
        } catch (oauthErr) {
          // Surface the real rejection (Tauri rejects with a STRING). The
          // connector is already written, so this is non-fatal — but show the
          // actual cause instead of a generic "use Sign in" message.
          const oauthMsg =
            oauthErr instanceof Error ? oauthErr.message : String(oauthErr);
          toast.error(
            `Added — but sign-in didn't start: ${oauthMsg || "use “Sign in” in the list."}`,
          );
        }
      }
      if (requiresClient) {
        // Honest: the endpoint can't complete Orion's anonymous OAuth flow.
        toast.error(
          `${source.name} needs its own registered OAuth client — Orion can't sign it in yet.`,
        );
      } else {
        toast.success(`Added ${source.name}.`);
      }
      // Vendor the companion skill into the vault (no-op unless allowlisted).
      await runCompanionSkillInstall(realEntry);
      // Leave Browse so the user sees the new connector in the External list.
      setBrowseMode(false);
      setSearch("");
      selectSource(name);
      refresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      toast.error(msg || "Couldn't add the connector.");
    } finally {
      setAddingKey(null);
    }
  };

  // Finish a store-domain Add (the StoreDomainDialog already wrote the entry) —
  // mirror handleAddConnector's post-add UX (leave Browse, select, refresh).
  const handleStoreDomainAdded = (name: string) => {
    const entry = storeDomainEntry;
    const label = entry?.name ?? name;
    setStoreDomainEntry(null);
    setBrowseMode(false);
    setSearch("");
    selectSource(name);
    refresh();
    toast.success(`Added ${label}.`);
    // Vendor the companion skill (e.g. shopify-storefront → shopify-storefront-graphql).
    if (entry) void runCompanionSkillInstall(entry);
  };

  const renderRows = (list: ToolSource[]) =>
    list.map((s) => (
      <ToolRow
        key={s.key}
        source={s}
        active={s.key === selectedKey}
        onSelect={() => selectSource(s.key)}
        onToggle={
          s.kind === "external-mcp" || s.kind === "cli"
            ? () => void handleToggle(s)
            : undefined
        }
        // Catalog (Browse) rows are not installed sources — no on/off toggle.
        showToggle={s.kind !== "catalog"}
      />
    ));

  const noResults = builtins.length === 0 && external.length === 0 && cli.length === 0;

  return (
    <div
      className="h-full min-h-0"
      style={{ display: "grid", gridTemplateColumns: "280px 1fr" }}
    >
      {/* ── Left: source list ── */}
      <div
        className="flex min-h-0 flex-col border-r border-orion-border-subtle bg-orion-bg-secondary"
        data-testid="tools-manager"
      >
        <div className="px-5 pt-5">
          <StudioTabBar />
        </div>

        {/* Header row: count / browse-back + single Add menu */}
        <div className="flex items-center justify-between gap-2 px-5 pb-2.5 pt-1">
          {browseMode ? (
            <button
              type="button"
              data-testid="tools-browse-back"
              onClick={exitBrowse}
              className="inline-flex min-w-0 items-center gap-1.5 text-[11px] font-medium text-orion-fg-muted transition-colors hover:text-orion-fg"
            >
              <ArrowLeft className="h-3 w-3 shrink-0" strokeWidth={2} />
              <span className="truncate">Back to your tools</span>
            </button>
          ) : (
            <span className="min-w-0 truncate text-[11px] tabular-nums text-orion-fg-subtle">
              {counts.all} sources · {totalTools} tools
            </span>
          )}
          <DropdownMenu
            align="right"
            trigger={
              <button
                type="button"
                data-testid="tools-add"
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-6 bg-orion-gold px-3 py-1.5 text-[11px] font-medium text-[#1A1A1A] transition-opacity hover:opacity-90"
              >
                <Plus className="h-3 w-3" strokeWidth={2.5} />
                Add
              </button>
            }
            items={[
              {
                label: "Browse connectors",
                icon: Compass,
                onClick: enterBrowse,
              },
              {
                label: "MCP server",
                icon: Server,
                onClick: () => {
                  setApiKeyPrefill(null); // blank manual flow, not a gallery apikey add
                  setAddOpen(true);
                },
              },
              {
                label: "CLI tool",
                icon: Terminal,
                onClick: () => setAddCliOpen(true),
              },
            ]}
          />
        </div>

        {/* Search */}
        <div className="mx-5 mb-2 flex items-center gap-2 rounded-6 border border-orion-border-subtle bg-orion-bg-tertiary px-3 py-2">
          <Search className="h-3.5 w-3.5 shrink-0 text-orion-fg-faint" strokeWidth={1.5} />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={browseMode ? "Search connectors…" : "Search tools or sources…"}
            className="flex-1 bg-transparent text-[12px] text-orion-fg outline-none placeholder:text-orion-fg-faint"
          />
        </div>

        {/* Filters — installed-tool filters by default; ready/coming-soon in browse */}
        <div className="flex flex-wrap gap-1.5 px-5 pb-2.5">
          {browseMode
            ? CONNECTOR_BROWSE_FILTERS.map(({ key, label }) => {
                const active = browseFilter === key;
                return (
                  <button
                    key={key}
                    type="button"
                    data-testid={`browse-filter-${key}`}
                    onClick={() => setBrowseFilter(key)}
                    className={cn(
                      "rounded-pill border px-2.5 py-1 text-[10.5px] transition-colors",
                      active
                        ? "border-orion-border bg-orion-bg-tertiary text-orion-fg"
                        : "border-transparent text-orion-fg-subtle hover:text-orion-fg-muted",
                    )}
                  >
                    {label}
                    <span
                      className={cn(
                        "ml-1.5 text-[9.5px] tabular-nums",
                        active ? "text-orion-gold" : "text-orion-fg-faint",
                      )}
                    >
                      {browseCounts[key]}
                    </span>
                  </button>
                );
              })
            : FILTERS.map(({ key, label }) => {
                const active = filter === key;
                return (
                  <button
                    key={key}
                    type="button"
                    data-testid={`tools-filter-${key}`}
                    onClick={() => setFilter(key)}
                    className={cn(
                      "rounded-pill border px-2.5 py-1 text-[10.5px] transition-colors",
                      active
                        ? "border-orion-border bg-orion-bg-tertiary text-orion-fg"
                        : "border-transparent text-orion-fg-subtle hover:text-orion-fg-muted",
                    )}
                  >
                    {label}
                    <span
                      className={cn(
                        "ml-1.5 text-[9.5px] tabular-nums",
                        active ? "text-orion-gold" : "text-orion-fg-faint",
                      )}
                    >
                      {counts[key]}
                    </span>
                  </button>
                );
              })}
        </div>

        {/* List */}
        <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-4">
          {browseMode ? (
            <nav data-testid="browse-categories" className="px-1.5">
              <button
                type="button"
                onClick={() => setBrowseCategory(null)}
                className={cn(
                  "w-full rounded-6 px-3 py-2 text-left text-[12px] transition-colors",
                  !browseCategory
                    ? "bg-orion-gold/10 font-medium text-orion-gold"
                    : "text-orion-fg-muted hover:bg-orion-gold/5 hover:text-orion-fg",
                )}
              >
                All connectors
              </button>
              {browseCategories.map((c) => (
                <button
                  key={c}
                  type="button"
                  data-testid={`browse-category-nav-${c}`}
                  onClick={() => setBrowseCategory(c)}
                  className={cn(
                    "w-full truncate rounded-6 px-3 py-2 text-left text-[12px] transition-colors",
                    browseCategory === c
                      ? "bg-orion-gold/10 font-medium text-orion-gold"
                      : "text-orion-fg-muted hover:bg-orion-gold/5 hover:text-orion-fg",
                  )}
                >
                  {c}
                </button>
              ))}
            </nav>
          ) : (
            <>
              {builtins.length > 0 && (
                <section data-testid="section-builtin">
                  <GroupHeader title="Built-in" count={builtins.length} />
                  {renderRows(builtins)}
                </section>
              )}
              {external.length > 0 && (
                <section data-testid="section-external">
                  <GroupHeader title="MCP servers" count={external.length} />
                  {renderRows(external)}
                </section>
              )}
              {cli.length > 0 && (
                <section data-testid="section-cli">
                  <GroupHeader title="CLI tools" count={cli.length} />
                  {renderRows(cli)}
                </section>
              )}
              {loading && sources.length === 0 ? (
                <div className="flex justify-center pt-8">
                  <Loader2 className="h-4 w-4 animate-spin text-orion-fg-subtle" />
                </div>
              ) : noResults ? (
                <p className="px-3 pt-6 text-[11.5px] text-orion-fg-subtle">
                  {search.trim()
                    ? `No tools match “${search.trim()}”.`
                    : "No tool sources to show."}
                </p>
              ) : null}
            </>
          )}
        </div>
      </div>

      {/* ── Right: browse gallery OR inline workspace ── */}
      {browseMode ? (
        <div className="min-h-0 overflow-y-auto bg-orion-bg" data-testid="browse-gallery">
          <ConnectorGallery
            sources={browseFiltered}
            addingKey={addingKey}
            onConnect={(s) => void handleAddConnector(s)}
            searchActive={!!search.trim()}
          />
        </div>
      ) : (
        <ToolWorkspace
          source={selected}
          connectingKey={connectingKey}
          onToggle={(s) => void handleToggle(s)}
          onConnect={(s) => void handleConnect(s)}
          onDisconnect={(s) => void handleDisconnect(s)}
          onRemove={(s) => void handleRemoveCli(s)}
          onRefresh={refresh}
          onAddConnector={(s) => void handleAddConnector(s)}
        />
      )}

      <AddMcpDialog
        open={addOpen}
        onOpenChange={(next) => {
          setAddOpen(next);
          if (!next) setApiKeyPrefill(null); // drop the seed when the dialog closes
        }}
        onAdded={refresh}
        prefill={apiKeyPrefill}
      />
      <StoreDomainDialog
        entry={storeDomainEntry}
        onOpenChange={(open) => {
          if (!open) setStoreDomainEntry(null);
        }}
        onAdded={handleStoreDomainAdded}
      />
      <AddCliDialog
        open={addCliOpen}
        onOpenChange={setAddCliOpen}
        onAdded={(slug) => selectSource(slug)}
      />
    </div>
  );
}
