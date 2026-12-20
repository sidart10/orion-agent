/**
 * useTools — the Studio Tools tab aggregator.
 *
 * Merges the build-time generated catalog (built-in SDK tools + the in-process
 * internal MCP servers: orion / orion-tools / canvas) with LIVE data for the
 * dynamic sources:
 *   - external MCP servers  → listMcpServers() + listOAuthStatus() (direct IPC)
 *   - CLI delegation tools  → the cliToolStore (catalog + discovered + disabled)
 *
 * The generated catalog is synchronous + browser-safe, so the built-in/internal
 * sources always render. CLI state comes from `cliToolStore` (the shared data
 * layer that also owns install/progress/toggle) so installs + enable/disable
 * reflect in the tab reactively. External MCP is a direct pull refreshed on add /
 * toggle / OAuth events. Everything degrades to empty in the browser/Storybook.
 *
 * This REUSES the existing data layer (mcp.ts + cliToolStore) — it does NOT
 * duplicate the Settings → Connected Services managers.
 */

'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  listMcpServers,
  listOAuthStatus,
  listMcpCachedTools,
  getToolPermissions,
  subscribeOAuthEvents,
  subscribeMcpToolsDiscovered,
  type McpServerInfo,
  type OAuthStatus,
  type CachedMcpServerTools,
  type ToolPermission,
} from '@/lib/ipc/mcp';
import { useCliToolStore } from '@/stores/cliToolStore';
import {
  docsUrlOf,
  toolKindOf,
  type CliToolDefinition,
  type DiscoveredTool,
} from '@/lib/ipc/cli-tools';
import {
  TOOL_CATALOG,
  INTERNAL_SERVER_KEYS,
  type CatalogTool,
  type ToolSource,
  type ToolSourceStatus,
  type ToolPermission as ToolPermissionValue,
} from '@/lib/studio/toolCatalog';
import {
  addableConnectors,
  comingSoonConnectors,
  dedupeAgainstInstalled,
  type ConnectorCatalogEntry,
} from '@/lib/studio/connectorCatalog';
import { connectorTriggerLabel } from '@/lib/studio/connectorUxState';

/** server → (toolName → permission) map for external MCP servers. */
type ExternalToolPerms = Record<string, Record<string, ToolPermissionValue>>;

// Web-search servers are created in-process per-query (not from .mcp.json), so
// listMcpServers never returns them — but guard the names defensively.
const RESERVED_EXTERNAL = new Set(['exa', 'firecrawl', ...INTERNAL_SERVER_KEYS]);

/** Static sources from the generated catalog (built-in + internal MCP). */
function catalogSources(): ToolSource[] {
  return TOOL_CATALOG.servers.map((s) => ({
    key: s.key,
    name: s.name,
    kind: s.kind,
    engine: s.engine,
    namespace: s.namespace,
    description: s.description,
    locked: s.locked,
    enabled: true, // built-in + internal + orion-cli are always available
    status: 'always-on' as ToolSourceStatus,
    tools: s.tools,
    toolCount: s.tools.length,
    trigger: `${s.tools.length} tools`,
  }));
}

function oauthToStatus(o: OAuthStatus | undefined): ToolSourceStatus {
  if (!o) return 'connected'; // no OAuth required → assumed reachable
  switch (o.status) {
    case 'connected':
      return 'connected';
    case 'needs_auth':
      return 'needs_auth';
    case 'authenticating':
      return 'authenticating';
    case 'error':
      return 'error';
    case 'unreachable':
      return 'unreachable';
    case 'unsupported_transport':
      return 'unsupported_transport';
    default:
      return 'unknown';
  }
}

/** Map a persisted external-MCP tool snapshot entry → the unified CatalogTool. */
function cachedToCatalogTool(t: CachedMcpServerTools['tools'][number]): CatalogTool {
  return {
    name: t.name,
    description: t.description ?? '',
    category: '', // falls back to "General" in groupToolsByCategory
    annotations: {
      readOnly: t.annotations?.readOnly ?? false,
      destructive: t.annotations?.destructive ?? false,
      openWorld: t.annotations?.openWorld ?? false,
    },
    inputSchema: (t.inputSchema as CatalogTool['inputSchema']) ?? null,
  };
}

function externalMcpSources(
  servers: McpServerInfo[],
  oauth: OAuthStatus[],
  oauthHydrated: boolean,
  cachedByServer: Map<string, CachedMcpServerTools>,
  toolPerms: ExternalToolPerms,
): ToolSource[] {
  const oauthByServer = new Map(oauth.map((o) => [o.server, o]));
  return servers
    .filter((s) => !RESERVED_EXTERNAL.has(s.name))
    .map((s) => {
      const o = oauthByServer.get(s.name);
      const cached = cachedByServer.get(s.name);
      const tools = cached ? cached.tools.map(cachedToCatalogTool) : [];
      // HEALTH status is kept independent of the enabled flag: a connected
      // account that is toggled OFF still reads "connected" (health) with
      // enabled:false (the toggle), so the UI shows "Connected · Off" instead
      // of hiding that tokens still exist (and stranding Disconnect). The
      // 'disabled' status value is reserved for CLI sources. Until the (slow)
      // OAuth call resolves we show an honest transient "unknown".
      const status: ToolSourceStatus = !oauthHydrated && !o ? 'unknown' : oauthToStatus(o);
      // trigger is retained for non-external rows; external rows render the
      // shared StatusChip (statusPresentation) instead.
      const trigger =
        status === 'needs_auth'
          ? 'Sign in'
          : status === 'connected'
            ? s.disabled
              ? 'Off'
              : 'On'
            : status === 'unknown'
              ? '…'
              : status;
      return {
        key: s.name,
        name: s.name,
        kind: 'external-mcp' as const,
        namespace: `mcp__${s.name}__*`,
        description:
          s.serverType === 'stdio'
            ? `Local MCP server (${s.command ?? 'stdio'})`
            : `Remote MCP server (${s.url ?? s.serverType})`,
        locked: false,
        enabled: !s.disabled,
        status,
        // Tools come from the on-disk discovery snapshot (written by the
        // sidecar on every successful connect). Empty until first discovery —
        // the workspace then shows its connection-only body as a fallback.
        tools,
        toolCount: cached ? tools.length : null,
        trigger,
        toolPermissions: toolPerms[s.name],
        serverType: s.serverType,
        url: s.url,
        // SID-174: chat exposure toggle state (absent/true = enabled).
        chatEnabled: s.chatEnabled !== false,
        lastError: o?.lastError ?? null,
      } satisfies ToolSource;
    });
}

function cliSources(
  catalog: CliToolDefinition[],
  discovered: DiscoveredTool[],
  disabled: string[],
): ToolSource[] {
  const discBySlug = new Map(discovered.map((d) => [d.slug, d]));
  const disabledSet = new Set(disabled);
  return catalog.map((c) => {
    const d = discBySlug.get(c.slug);
    const installed = d?.installed ?? false;
    const isDisabled = disabledSet.has(c.slug);
    const status: ToolSourceStatus = !installed
      ? 'not_installed'
      : isDisabled
        ? 'disabled'
        : 'connected';
    const trigger = !installed ? 'Not installed' : isDisabled ? 'Off' : (d?.version ?? 'On');
    return {
      key: c.slug,
      name: c.displayName || c.slug,
      kind: 'cli' as const,
      namespace: null,
      description: c.description,
      locked: false,
      enabled: installed && !isDisabled,
      status,
      tools: [],
      toolCount: c.capabilities.length || null,
      trigger,
      cli: {
        binaryName: c.binaryName,
        githubRepo: c.githubRepo,
        category: c.category,
        capabilities: c.capabilities.map((x) => x.label),
        installed,
        version: d?.version ?? null,
        updateAvailable: d?.updateAvailable ?? false,
        latestVersion: d?.latestVersion ?? null,
        custom: c.custom ?? false,
        toolKind: toolKindOf(c.installMethod),
        docsUrl: docsUrlOf(c.installMethod),
        installSource: installed ? (d?.source ?? null) : null,
      },
    } satisfies ToolSource;
  });
}

/** Map a vendored connector-catalog entry → a kind:'catalog' ToolSource row. */
function connectorToSource(entry: ConnectorCatalogEntry, addable: boolean): ToolSource {
  const catalog = {
    endpoint: entry.endpoint,
    transport: entry.transport,
    auth: entry.auth,
    dcr: entry.dcr,
    maturity: entry.maturity,
    category: entry.category,
    docsUrl: entry.docsUrl,
    mutating: entry.mutating,
    addable,
  } satisfies NonNullable<ToolSource['catalog']>;

  return {
    key: entry.slug,
    name: entry.name,
    kind: 'catalog' as const,
    namespace: null,
    description: entry.description,
    locked: false,
    enabled: false, // catalog rows are not-yet-installed → never "on"
    status: (addable ? 'connected' : 'not_installed') as ToolSourceStatus,
    tools: [],
    toolCount: null,
    trigger: connectorTriggerLabel(catalog),
    catalog,
  } satisfies ToolSource;
}

/**
 * The Browse-connectors source list: addable connectors first, then the
 * coming-soon set, each deduped against the live installed external MCP servers
 * (so Browse never re-offers something the user already added). PURE — derives
 * from the vendored catalog + the installed-server names threaded in.
 */
function connectorSources(installedNames: string[]): ToolSource[] {
  const addable = dedupeAgainstInstalled(addableConnectors(), installedNames);
  const coming = dedupeAgainstInstalled(comingSoonConnectors(), installedNames);
  return [
    ...addable.map((e) => connectorToSource(e, true)),
    ...coming.map((e) => connectorToSource(e, false)),
  ];
}

export interface UseToolsResult {
  sources: ToolSource[];
  /**
   * Browse-connectors rows (kind:'catalog') — the vendored MCP-connector catalog
   * deduped against installed servers. SEPARATE from `sources` so it never
   * appears in the default All/Enabled/Built-in/External/CLI views.
   */
  catalog: ToolSource[];
  loading: boolean;
  refresh: () => void;
}

export function useTools(): UseToolsResult {
  // SPLIT state (2026-06-12 fix): `listMcpServers` is a milliseconds-fast disk
  // read, but `listOAuthStatus` routes through a sidecar and can take 10s+ when
  // none is alive (cold spawn). Holding ALL external rows behind both calls
  // made MCP servers appear ~15s late on the Tools tab. Render rows from the
  // fast call immediately; the OAuth status pill hydrates when it arrives.
  const [mcpServers, setMcpServers] = useState<McpServerInfo[]>([]);
  const [oauthStatuses, setOauthStatuses] = useState<OAuthStatus[]>([]);
  const [oauthHydrated, setOauthHydrated] = useState(false);
  const [mcpLoading, setMcpLoading] = useState(true);
  // GAP-1: rich tool snapshots persisted by the sidecar (pure disk read in
  // Rust — never cold-spawns) + their per-tool permissions.
  const [cachedTools, setCachedTools] = useState<CachedMcpServerTools[]>([]);
  const [toolPerms, setToolPerms] = useState<ExternalToolPerms>({});

  // CLI state comes from the shared store (install/toggle update it reactively).
  const cliCatalog = useCliToolStore((s) => s.catalog);
  const cliDiscovered = useCliToolStore((s) => s.discovered);
  const cliDisabled = useCliToolStore((s) => s.disabledTools);
  const loadCatalog = useCliToolStore((s) => s.loadCatalog);
  const discover = useCliToolStore((s) => s.discover);
  const loadDisabledTools = useCliToolStore((s) => s.loadDisabledTools);

  const refreshMcp = useCallback(() => {
    let cancelled = false;
    setMcpLoading(true);
    // Fast path — server rows render as soon as this resolves (ms).
    listMcpServers()
      .then((servers) => {
        if (!cancelled) setMcpServers(servers);
      })
      .catch(() => {
        if (!cancelled) setMcpServers([]);
      })
      .finally(() => {
        if (!cancelled) setMcpLoading(false);
      });
    // Slow path — status pills hydrate independently, never gating the rows.
    listOAuthStatus()
      .then((oauth) => {
        if (cancelled) return;
        setOauthStatuses(oauth);
        setOauthHydrated(true);
      })
      .catch(() => {
        // Keep last-known statuses; mark hydrated so rows leave the transient
        // "unknown" state rather than spinning forever.
        if (!cancelled) setOauthHydrated(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Pure disk read (Rust) for the persisted external-tool snapshots, plus the
  // per-tool permissions for each server that has one. No sidecar spawn.
  const refreshCachedTools = useCallback(() => {
    listMcpCachedTools()
      .then(async (cached) => {
        setCachedTools(cached);
        // Fetch permissions only for servers that actually have snapshots
        // (small N; each is a fast SQLite read).
        const entries = await Promise.all(
          cached.map(async (c) => {
            try {
              const rows: ToolPermission[] = await getToolPermissions(c.server);
              const map: Record<string, ToolPermissionValue> = {};
              for (const r of rows) map[r.toolName] = r.permission;
              return [c.server, map] as const;
            } catch {
              return [c.server, {}] as const;
            }
          }),
        );
        setToolPerms(Object.fromEntries(entries));
      })
      .catch(() => {
        setCachedTools([]);
        setToolPerms({});
      });
  }, []);

  const refresh = useCallback(() => {
    refreshMcp();
    refreshCachedTools();
    void discover();
    void loadDisabledTools();
  }, [refreshMcp, refreshCachedTools, discover, loadDisabledTools]);

  useEffect(() => {
    // Ensure the CLI store is populated (idempotent; cheap if already loaded).
    void loadCatalog();
    void discover();
    void loadDisabledTools();
    const cleanup = refreshMcp();
    refreshCachedTools();
    // Re-pull external MCP when an OAuth flow resolves (status changes).
    let unlistenOAuth: (() => void) | undefined;
    subscribeOAuthEvents({
      onSuccess: () => {
        refreshMcp();
        refreshCachedTools();
      },
      onError: () => refreshMcp(),
    })
      .then((fn) => {
        unlistenOAuth = fn;
      })
      .catch(() => {});
    // Re-pull the snapshots when an agent turn discovers tools in the background
    // (the sidecar writes a fresh snapshot then broadcasts mcpToolsDiscovered).
    let unlistenDiscovered: (() => void) | undefined;
    subscribeMcpToolsDiscovered(() => refreshCachedTools())
      .then((fn) => {
        unlistenDiscovered = fn;
      })
      .catch(() => {});
    return () => {
      cleanup?.();
      unlistenOAuth?.();
      unlistenDiscovered?.();
    };
    // Mount-only: the callbacks + store actions are stable refs.
  }, [refreshMcp, refreshCachedTools, loadCatalog, discover, loadDisabledTools]);

  const cachedByServer = useMemo(
    () => new Map(cachedTools.map((c) => [c.server, c])),
    [cachedTools],
  );

  const sources = useMemo(
    () => [
      ...catalogSources(),
      ...externalMcpSources(mcpServers, oauthStatuses, oauthHydrated, cachedByServer, toolPerms),
      ...cliSources(cliCatalog, cliDiscovered, cliDisabled),
    ],
    [
      mcpServers,
      oauthStatuses,
      oauthHydrated,
      cachedByServer,
      toolPerms,
      cliCatalog,
      cliDiscovered,
      cliDisabled,
    ],
  );

  // Browse-connectors rows — derived from the vendored catalog, deduped against
  // the live installed external MCP servers. Separate field (never merged into
  // `sources`) so the default Tools views stay byte-identical.
  const catalog = useMemo(() => connectorSources(mcpServers.map((s) => s.name)), [mcpServers]);

  return { sources, catalog, loading: mcpLoading, refresh };
}
