/**
 * connectorCatalog — typed, browser-safe, synchronous access to the vendored
 * MCP-connector catalog + the pure helpers the Studio Tools "Browse connectors"
 * mode renders and adds from.
 *
 * The generated catalog (`src/lib/generated/mcp-connectors-catalog.json`,
 * curated/vendored to all users like `models-catalog.json`) is BROWSE-TIME
 * metadata. A Studio gallery "Add" action maps an addable entry FROM this shape
 * INTO the canonical vault `.mcp.json` entry the sidecar consumes — exactly the
 * `{ url, type, auth? }` object `addMcpServerEntry(name, entry)` accepts (see
 * `src/components/studio/AddMcpDialog.tsx`).
 *
 * This module is intentionally PURE — no React, no IPC, no async — so it is
 * unit-testable and safe to import from Storybook / SSR. Live state (already
 * installed servers) is threaded in as plain arguments (see
 * `dedupeAgainstInstalled`).
 *
 * Mirrors `toolCatalog.ts` (import style + `export const` catalog + small pure
 * helpers + `groupToolsByCategory` first-seen-order grouping).
 */

import raw from '@/lib/generated/mcp-connectors-catalog.json';

// ── Catalog shapes (mirror the generator output) ──────────────────────────

/** Wire transport of a connector. `stdio` = local subprocess (needs command). */
export type ConnectorTransport = 'http' | 'sse' | 'stdio';

/** How a connector authenticates. */
export type ConnectorAuth = 'oauth' | 'apikey' | 'none';

/**
 * Catalog maturity:
 *   - `stable` / `beta`  — real, working connector with a transcribed endpoint
 *     (or a local stdio server).
 *   - `needs-endpoint`   — a real, Anthropic-vetted connector whose directory
 *     URL the research docs did NOT transcribe; the endpoint must be resolved
 *     at wire time before an Add flow can write a canonical entry. NOT addable
 *     in v1.
 */
export type ConnectorMaturity = 'stable' | 'beta' | 'needs-endpoint';

/**
 * The user-facing meaning of a connector that writes to the outside world,
 * per the AI-WITH-YOU gate. `null` = read-only / non-mutating.
 */
export type ConnectorMutating = 'publish' | 'send' | 'pay' | null;

/** A single vendored connector-catalog entry (one row in the Browse gallery). */
export interface ConnectorCatalogEntry {
  /** Stable id; becomes the vault `.mcp.json` server key on Add. */
  slug: string;
  /** Display name. */
  name: string;
  /**
   * Remote endpoint URL. Present ONLY where the research docs literally
   * transcribed it; `null` for `needs-endpoint` (URL unresolved) and for
   * `stdio` connectors (which use a command, not a URL).
   */
  endpoint: string | null;
  /**
   * Remote endpoint TEMPLATE with a `{shop}` placeholder, for per-store servers
   * whose URL is not static (e.g. the Shopify Storefront MCP,
   * `https://{shop}/api/mcp`). When present (placeholder included), the Add flow
   * prompts for the store domain and resolves it via `resolveStoreEndpoint`
   * BEFORE writing the canonical `{type,url}` entry. `null` for static-endpoint
   * and `stdio` connectors. Only meaningful for `auth:'none'` remotes in v1.
   */
  endpointTemplate?: string | null;
  transport: ConnectorTransport;
  /**
   * Launch command for a `stdio` connector (e.g. `"npx"` / `"uvx"`); `null` for
   * remote connectors. Present only where the catalog generator resolved a
   * verified invocation — a `stdio` row WITHOUT a command stays coming-soon.
   */
  command?: string | null;
  /** Args for the `stdio` launch command (e.g. `["-y", "@scope/pkg"]`). */
  args?: string[];
  auth: ConnectorAuth;
  /** Supports Dynamic Client Registration (OAuth DCR). */
  dcr: boolean;
  /** Grouping bucket for the gallery (preserves first-seen order). */
  category: string;
  description: string;
  /** Official docs / install link, or `null`. */
  docsUrl: string | null;
  /** Icon asset URL, or `null` (not yet sourced). */
  iconUrl: string | null;
  /**
   * Custom HTTP header an `apikey` remote injects its key into (e.g. exa's
   * `"x-api-key"`). Present ONLY for `auth:"apikey"` remotes that the gallery can
   * add via the prefilled key dialog (Increment B). The key itself never lives in
   * the catalog — only the header NAME; the value is keychain-stored at Add time
   * and referenced as `${ORION_CONNECTOR_<SLUG>}`. `null`/absent otherwise.
   */
  apiKeyHeader?: string | null;
  /**
   * Environment variable a `stdio` `apikey` connector reads its key from (e.g.
   * posteverywhere's `"POSTEVERYWHERE_API_KEY"`). Present ONLY for `auth:"apikey"`
   * stdio servers the gallery can add via the prefilled key dialog (Increment C).
   * The key is keychain-stored at Add time and written into the server's `env`
   * block as `${ORION_CONNECTOR_<SLUG>}`. `null`/absent otherwise.
   */
  apiKeyEnvVar?: string | null;
  /** Slug of a companion skill bundled alongside, or `null`. */
  companionSkill: string | null;
  maturity: ConnectorMaturity;
  /** Catalog flags, e.g. `"directory"` (Anthropic Connectors Directory), `"cloudflare"`. */
  flags: string[];
  mutating: ConnectorMutating;
}

interface ConnectorCatalogFile {
  _meta: Record<string, unknown>;
  connectors: ConnectorCatalogEntry[];
}

const CATALOG_FILE = raw as unknown as ConnectorCatalogFile;

/** The full vendored connector catalog, typed. */
export const CONNECTOR_CATALOG: ConnectorCatalogEntry[] = CATALOG_FILE.connectors;

// ── Reserved names ─────────────────────────────────────────────────────────

/**
 * Server keys that are NEVER addable from the catalog because they collide with
 * (or shadow) Orion's built-in / auto-trusted MCP servers.
 *
 * SOURCE OF TRUTH: the sidecar set
 * `RESERVED_EXTERNAL_SERVER_NAMES` = `RESERVED_MCP_SERVERS` (built-in +
 * baked-in-trusted) ∪ `{ "orion-tools" }`, defined in
 *   - `src-tauri/sidecar/plugins/constants.mjs`  (RESERVED_MCP_SERVERS)
 *   - `src-tauri/sidecar/config/mcp-loader.mjs`  (+ "orion-tools")
 *
 * Those modules are sidecar-only `.mjs` and cannot be imported from this
 * browser-safe `src/` module, so the 7 names are hardcoded here. If the sidecar
 * set ever changes, mirror it below.
 */
const RESERVED_SLUGS = new Set<string>([
  'services',
  'canvas',
  'orion',
  'orion-tools',
  'shadcn',
  'docs',
  'claude-code-docs',
]);

/** True if `slug` collides with a built-in / auto-trusted server name. */
export function isReserved(slug: string): boolean {
  return RESERVED_SLUGS.has(slug.toLowerCase());
}

// ── Per-store (templated-endpoint) connectors ───────────────────────────────

/**
 * True iff the entry installs via a store-domain prompt rather than a static
 * URL — a remote (`http`/`sse`) carrying an `endpointTemplate` with a `{shop}`
 * placeholder (e.g. the Shopify Storefront MCP). The gallery Add handler routes
 * these through a domain prompt instead of `toAddPayload`.
 */
export function requiresStoreDomain(entry: ConnectorCatalogEntry): boolean {
  return (
    (entry.transport === 'http' || entry.transport === 'sse') &&
    typeof entry.endpointTemplate === 'string' &&
    entry.endpointTemplate.includes('{')
  );
}

/**
 * Normalize a user-typed store domain to a bare hostname:
 *   "my-store"                       → "my-store.myshopify.com"
 *   "my-store.myshopify.com"         → "my-store.myshopify.com"
 *   "https://my-store.myshopify.com/" → "my-store.myshopify.com"
 * Returns `null` if the input can't yield a plausible hostname.
 */
export function normalizeStoreDomain(raw: string): string | null {
  let s = (raw || '').trim().toLowerCase();
  if (!s) return null;
  s = s
    .replace(/^https?:\/\//, '') // strip protocol
    .replace(/\/.*$/, '') // strip any path / trailing slash
    .replace(/\s+/g, '');
  if (!s) return null;
  if (!s.includes('.')) s = `${s}.myshopify.com`; // bare handle → full domain
  // Plausible hostname: labels of [a-z0-9-] joined by dots, a 2+ char TLD.
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(s)) {
    return null;
  }
  return s;
}

/**
 * Resolve an `endpointTemplate` against a user-typed store domain, returning the
 * full URL (e.g. `https://my-store.myshopify.com/api/mcp`) or `null` if the
 * domain is invalid. Replaces the `{shop}` placeholder with the normalized host.
 */
export function resolveStoreEndpoint(template: string, rawDomain: string): string | null {
  const host = normalizeStoreDomain(rawDomain);
  if (!host) return null;
  return template.replace('{shop}', host);
}

// ── Addability ───────────────────────────────────────────────────────────

/**
 * True iff the entry can be added from the Browse gallery in v1, across both
 * transports:
 *
 *   - **stdio** (local subprocess) — one-click iff the catalog carries a
 *     verified launch `command` AND the server needs no key (`auth === 'none'`).
 *     An `apikey`/`oauth` stdio server needs per-entry env-key wiring (the G1
 *     keychain path) and stays coming-soon until then.
 *   - **remote** (http | sse — both carry the OAuth authProvider as of P1a) —
 *     one-click iff it has a real transcribed `endpoint` AND either:
 *       · `auth === 'oauth'` with `dcr === true` (the endpoint issues the 401 /
 *         anonymous-DCR challenge, so the browser Add → DCR flow completes); or
 *       · `auth === 'none'` (a public no-auth server — e.g. Twilio's docs MCP;
 *         nothing to register, nothing to inject — `dcr` is irrelevant); or
 *       · a per-store TEMPLATED no-auth remote (`endpointTemplate` with a
 *         `{shop}` placeholder — e.g. the Shopify Storefront MCP). It is addable
 *         via a store-domain prompt; the URL is resolved at Add time, so it has
 *         no static `endpoint`. See `requiresStoreDomain` / `toAddPayloadWithDomain`.
 *     `apikey` remotes have no gallery one-click path (the BYO-key Add path
 *     lives in AddMcpDialog, not the catalog) and stay coming-soon. Live-probed
 *     2026-06-14: Google's `*mcp.googleapis.com` surfaces return 200 with no
 *     `WWW-Authenticate`, pipedream returns 400 → marked `dcr:false` → they need
 *     a pre-registered BYO OAuth client (P2), so they stay coming-soon.
 *   - never a reserved server name.
 */
export function isAddable(entry: ConnectorCatalogEntry): boolean {
  if (isReserved(entry.slug)) return false;
  // stdio (local subprocess): one-click iff the catalog carries a verified
  // launch command AND the server needs no key (`auth === "none"`). An
  // `apikey`/`oauth` stdio server needs per-entry env-key wiring (the G1
  // keychain path, a follow-up) and stays coming-soon until then.
  if (entry.transport === 'stdio') {
    const hasCommand = typeof entry.command === 'string' && entry.command.trim().length > 0;
    if (!hasCommand) return false;
    // no-key stdio one-click.
    if (entry.auth === 'none') return true;
    // apikey stdio (Increment C, e.g. posteverywhere/autoposting): a verified
    // command + a declared env var the key is injected into. Added via the
    // prefilled AddMcpDialog key path (keychain → env block), NOT toAddPayload —
    // which THROWS for apikey by contract.
    if (
      entry.auth === 'apikey' &&
      typeof entry.apiKeyEnvVar === 'string' &&
      entry.apiKeyEnvVar.trim().length > 0
    ) {
      return true;
    }
    return false;
  }
  const hasEndpoint = typeof entry.endpoint === 'string' && entry.endpoint.trim().length > 0;
  const isRemote = entry.transport === 'http' || entry.transport === 'sse';
  // A remote is one-click iff it either (a) speaks OAuth with anonymous DCR (the
  // browser DCR flow completes), OR (b) needs no auth at all (`auth:"none"` —
  // e.g. Twilio's public docs MCP; nothing to register, nothing to inject).
  const oauthDcrRemote = entry.auth === 'oauth' && entry.dcr === true;
  const noAuthRemote = entry.auth === 'none';
  // A static-endpoint remote: oauth+DCR or no-auth.
  if (hasEndpoint && isRemote && (oauthDcrRemote || noAuthRemote)) return true;
  // An apikey remote with a declared custom header (Increment B, e.g. exa
  // x-api-key): addable via the prefilled AddMcpDialog key path (keychain +
  // ${ORION_CONNECTOR_<SLUG>} header). NOT via toAddPayload — which THROWS for
  // apikey by contract (CanonicalMcpEntry has no credential slot). The header
  // gate excludes null-endpoint apikey aggregators + key-in-URL connectors
  // (firecrawl/tavily, deferred) that carry no apiKeyHeader.
  const apiKeyRemote =
    entry.auth === 'apikey' &&
    typeof entry.apiKeyHeader === 'string' &&
    entry.apiKeyHeader.trim().length > 0;
  if (hasEndpoint && isRemote && apiKeyRemote) return true;
  // A per-store templated no-auth remote (e.g. Shopify Storefront MCP): addable
  // via the store-domain prompt — the URL is resolved at Add time, not stored.
  return isRemote && noAuthRemote && requiresStoreDomain(entry);
}

/** All connectors a user can add right now (endpoint-bearing http/sse, non-reserved). */
export function addableConnectors(): ConnectorCatalogEntry[] {
  return CONNECTOR_CATALOG.filter(isAddable);
}

/**
 * The "coming soon" set — real connectors NOT addable in v1 (the inverse of
 * `isAddable`, minus reserved slugs). A connector lands here when it fails any
 * addable requirement: no transcribed endpoint (`needs-endpoint`), a local
 * `stdio` server with no command in the catalog, an `apikey` remote (no gallery
 * key path yet — G1, e.g. exa), or an `oauth` remote with `dcr:false` (the
 * endpoint issues no anonymous-DCR challenge — Google's API surfaces + pipedream
 * → need a BYO client, P2). A no-auth remote with a real endpoint is now
 * addable, so it is NOT here. These render muted ("coming via the registry").
 */
export function comingSoonConnectors(): ConnectorCatalogEntry[] {
  return CONNECTOR_CATALOG.filter((entry) => !isAddable(entry) && !isReserved(entry.slug));
}

// ── Category grouping (first-seen order, mirrors groupToolsByCategory) ───────

/** Group connectors by `category`, preserving first-seen order. */
export function connectorsByCategory(
  list: ConnectorCatalogEntry[],
): { category: string; entries: ConnectorCatalogEntry[] }[] {
  const order: string[] = [];
  const byCat = new Map<string, ConnectorCatalogEntry[]>();
  for (const entry of list) {
    const cat = entry.category || 'Other';
    if (!byCat.has(cat)) {
      byCat.set(cat, []);
      order.push(cat);
    }
    byCat.get(cat)!.push(entry);
  }
  return order.map((category) => ({ category, entries: byCat.get(category)! }));
}

// ── Add payload (maps FROM catalog INTO the canonical .mcp.json entry) ───────

/**
 * The canonical vault `.mcp.json` server entry (the `entry` arg to
 * `addMcpServerEntry`). A discriminated union of the remote and stdio shapes;
 * the `?: never` members keep `.type` / `.url` / `.auth` / `.command` / `.args`
 * accessible on the union without narrowing while preventing invalid combos
 * (e.g. a `{ type, command }` entry).
 */
export type CanonicalMcpEntry =
  | {
      /** Remote transport. */
      type: 'http' | 'sse';
      /** The remote endpoint URL. */
      url: string;
      /**
       * OAuth marker — stamped for `http` AND `sse` servers whose `auth` is
       * `oauth` (P1a: the SSE transport now carries the authProvider too).
       */
      auth?: 'oauth';
      command?: never;
      args?: never;
    }
  | {
      /** Launch command for a local stdio server (e.g. `"npx"` / `"uvx"`). */
      command: string;
      /** Launch args (e.g. `["-y", "@scope/pkg"]`). */
      args?: string[];
      type?: never;
      url?: never;
      auth?: never;
    };

/** The full argument pair for `addMcpServerEntry(name, entry)`. */
export interface AddMcpPayload {
  /** Server key — the connector slug becomes the `.mcp.json` key. */
  name: string;
  entry: CanonicalMcpEntry;
}

/**
 * Map an ADDABLE connector to the exact `{ name, entry }` pair
 * `addMcpServerEntry(name, entry)` accepts:
 *
 *   addMcpServerEntry(payload.name, payload.entry)
 *
 * Throws if `entry` is not addable (callers should gate on `isAddable` first).
 */
export function toAddPayload(entry: ConnectorCatalogEntry): AddMcpPayload {
  if (!isAddable(entry)) {
    throw new Error(
      `Connector "${entry.slug}" is not addable (endpoint/transport/command/reserved gate failed)`,
    );
  }
  // apikey connectors carry their credential in the OS keychain + a custom header
  // (or env var); CanonicalMcpEntry has NO slot for it. They MUST route through
  // the prefilled AddMcpDialog key path, never this mapper. Throw loud so a
  // missed caller fails fast instead of writing a credential-less entry (T1).
  if (entry.auth === 'apikey') {
    throw new Error(
      `Connector "${entry.slug}" uses an API key — add it via the key dialog (AddMcpDialog prefill), not toAddPayload()`,
    );
  }
  // stdio: isAddable guarantees a non-empty command (auth:"none", no key).
  if (entry.transport === 'stdio') {
    const canonical: CanonicalMcpEntry =
      entry.args && entry.args.length > 0
        ? { command: entry.command!, args: entry.args }
        : { command: entry.command! };
    return { name: entry.slug, entry: canonical };
  }
  // A per-store templated remote has no static URL — callers MUST resolve the
  // store domain via `toAddPayloadWithDomain`, not this one-shot mapper.
  if (requiresStoreDomain(entry)) {
    throw new Error(
      `Connector "${entry.slug}" needs a store domain — use toAddPayloadWithDomain()`,
    );
  }
  // remote: isAddable guarantees endpoint is a non-empty string, transport is
  // http|sse, and auth is oauth OR none. Stamp the OAuth marker ONLY for oauth
  // remotes (P1a: http AND sse both carry the authProvider); a no-auth remote
  // emits `{ type, url }` with no marker so the loader/manager wires no
  // authProvider. Built inline so the discriminated union's `auth?: never` on
  // the stdio branch never blocks the assignment.
  const type = entry.transport as 'http' | 'sse';
  const canonical: CanonicalMcpEntry =
    entry.auth === 'oauth'
      ? { type, url: entry.endpoint!, auth: 'oauth' }
      : { type, url: entry.endpoint! };
  return { name: entry.slug, entry: canonical };
}

/**
 * Map a per-store TEMPLATED connector + a user-typed store domain to the
 * canonical `{ name, entry }` pair. Resolves `endpointTemplate` against the
 * normalized domain (e.g. `my-store` → `https://my-store.myshopify.com/api/mcp`)
 * and emits `{ type, url }` with NO auth marker (these are no-auth servers).
 *
 * Throws if the entry is not a store-domain connector or the domain is invalid
 * (callers should gate on `requiresStoreDomain` first and surface the error).
 */
export function toAddPayloadWithDomain(
  entry: ConnectorCatalogEntry,
  rawDomain: string,
): AddMcpPayload {
  if (!requiresStoreDomain(entry)) {
    throw new Error(`Connector "${entry.slug}" is not a store-domain connector`);
  }
  const url = resolveStoreEndpoint(entry.endpointTemplate!, rawDomain);
  if (!url) {
    throw new Error(`Invalid store domain: "${rawDomain}"`);
  }
  const type = entry.transport as 'http' | 'sse';
  return { name: entry.slug, entry: { type, url } };
}

// ── Dedup against already-installed servers ──────────────────────────────────

/**
 * Drop any catalog entry whose slug OR name already appears in the installed
 * external-MCP server list (case-insensitive), so Browse never offers a
 * connector the user has already added.
 *
 * `installedNames` is the set of `McpServerInfo.name` values from
 * `listMcpServers()` (threaded in by the caller — this module stays IPC-free).
 */
export function dedupeAgainstInstalled(
  entries: ConnectorCatalogEntry[],
  installedNames: string[],
): ConnectorCatalogEntry[] {
  const installed = new Set(installedNames.map((n) => n.trim().toLowerCase()));
  return entries.filter(
    (entry) => !installed.has(entry.slug.toLowerCase()) && !installed.has(entry.name.toLowerCase()),
  );
}
