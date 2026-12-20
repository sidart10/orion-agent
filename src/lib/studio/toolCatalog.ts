/**
 * toolCatalog — typed access to the generated tools catalog + the unified
 * ToolSource view-model the Studio Tools tab renders.
 *
 * The generated catalog (`src/lib/generated/tools-catalog.json`, produced by
 * `scripts/generate-tools-catalog.mjs`) is the browser-safe, synchronous source
 * for the tools the frontend cannot otherwise enumerate — the in-process
 * internal MCP servers (orion / orion-tools / canvas / orion-social), the Pi
 * runtime built-ins, the PascalCase compatibility aliases and the orion CLI
 * groups (the former Claude Agent SDK runtime was removed in ADR-008).
 * `useTools()` composes this static catalog with LIVE IPC for
 * the dynamic sources (external MCP servers + OAuth status, CLI delegation
 * tools). This module owns the shared types + the catalog import + small pure
 * helpers (param extraction, category grouping).
 */

import rawCatalog from '@/lib/generated/tools-catalog.json';

// ── Catalog shapes (mirror the generator output) ──────────────────────────

export interface ToolAnnotations {
  readOnly: boolean;
  destructive: boolean;
  openWorld: boolean;
}

/** A minimal JSON-Schema fragment (only the bits the param table reads). */
export interface JsonSchemaNode {
  type?: string | string[];
  description?: string;
  enum?: unknown[];
  items?: JsonSchemaNode;
  properties?: Record<string, JsonSchemaNode>;
  required?: string[];
  [k: string]: unknown;
}

export interface CatalogTool {
  name: string;
  description: string;
  category: string;
  annotations: ToolAnnotations;
  inputSchema: JsonSchemaNode | null;
}

/** Which agent engine(s) a tool source runs on. */
// Spec 9 Task 13: Orion is Pi-only. 'claude' and 'both' were removed with the
// second engine — the generated catalog now emits 'pi' for every source.
export type ToolEngine = 'pi';

/** Per-tool permission policy (mirrors the mcp_tool_permissions store). */
export type ToolPermission = 'allow' | 'ask' | 'block';

export interface CatalogServer {
  key: string;
  name: string;
  kind: 'builtin' | 'internal' | 'orion-cli';
  /** Engine the server's tools run on — always the Pi runtime since Spec 9. */
  engine?: ToolEngine;
  namespace: string | null;
  locked: boolean;
  description: string;
  tools: CatalogTool[];
}

interface ToolCatalogFile {
  _meta: Record<string, unknown>;
  servers: CatalogServer[];
}

export const TOOL_CATALOG = rawCatalog as unknown as ToolCatalogFile;

/** The keys of the in-process internal MCP servers (auto-trusted, always on). */
export const INTERNAL_SERVER_KEYS = new Set(
  TOOL_CATALOG.servers.filter((s) => s.kind === 'internal').map((s) => s.key),
);

// ── Unified source view-model (catalog + live IPC merge) ──────────────────

export type ToolSourceKind =
  | 'builtin'
  | 'internal'
  | 'orion-cli'
  | 'external-mcp'
  | 'cli'
  // "catalog" = a Browse-connectors row sourced from the vendored MCP-connector
  // catalog (NOT an installed source). It is never part of the default
  // All/Enabled/Built-in/External/CLI views — useTools returns it on a separate
  // `catalog` field — so adding it here cannot regress those filters.
  | 'catalog';

/** Health/connection status shown on a source row + in its meta strip. */
export type ToolSourceStatus =
  | 'always-on' // builtin / internal — available every session
  | 'connected' // external MCP authenticated, or CLI installed + enabled
  | 'needs_auth' // external MCP OAuth required
  | 'authenticating'
  | 'error'
  | 'unreachable'
  | 'disabled' // toggled off (external MCP) or CLI disabled
  | 'not_installed' // CLI not present on PATH / not managed
  | 'unsupported_transport' // OAuth marked on an SSE entry (config mismatch)
  | 'unknown';

export interface ToolSource {
  /** Stable id (server key or cli slug). */
  key: string;
  name: string;
  kind: ToolSourceKind;
  /** Engine the source's tools run on (catalog sources only; undefined = N/A). */
  engine?: ToolEngine;
  /** `mcp__<key>__*` for MCP servers; null for bare-name aliases + CLI. */
  namespace: string | null;
  description: string;
  /** Locked sources (compat aliases, Pi core) cannot be toggled off. */
  locked: boolean;
  /** Effective on/off (internal+builtin always true; external = !disabled; cli = enabled). */
  enabled: boolean;
  status: ToolSourceStatus;
  /** Enumerable tools (catalog sources + CLI capabilities). Empty for external MCP. */
  tools: CatalogTool[];
  /** Count to show in the row trigger; for external MCP this is unknown → null. */
  toolCount: number | null;
  /** Short right-aligned label on the row (model for CLI, status for MCP). */
  trigger?: string;

  // ── source-specific extras for the detail pane ──
  /**
   * external-mcp: per-tool permission (allow/ask/block) keyed by bare tool name,
   * from the mcp_tool_permissions store. Populated lazily for the selected
   * external source (used by the detail pane's Permission line).
   */
  toolPermissions?: Record<string, ToolPermission>;
  /** external-mcp: 'stdio' | 'sse' | 'http'. */
  serverType?: string;
  /** external-mcp: configured URL (sse/http). */
  url?: string | null;
  /**
   * external-mcp (SID-174): per-connector chat exposure ("Active in chat").
   * false ⇔ `.mcp.json` entry carries `chatEnabled: false`; absent = enabled.
   */
  chatEnabled?: boolean;
  /** external-mcp: last OAuth error message. */
  lastError?: string | null;
  /** cli: install state + version. */
  cli?: {
    binaryName: string;
    githubRepo: string;
    category: string;
    capabilities: string[];
    installed: boolean;
    version: string | null;
    updateAvailable: boolean;
    /** Pinned version available to update onto (pin-based; null when no pin). */
    latestVersion: string | null;
    /** True for user-registered custom tools (Phase B) — removable, not installable. */
    custom: boolean;
    /** 'delegation' = managed outside Orion (no Install/Update — docs link only). */
    toolKind: 'native' | 'delegation';
    /** Official docs/install link for delegation CLIs; null for native tools. */
    docsUrl: string | null;
    /**
     * Where an installed binary came from: 'managed' = Orion downloaded it (can
     * uninstall), 'systemPath' = discovered on the user's PATH (Orion must NOT
     * uninstall — the package manager owns it). null when not installed.
     */
    installSource: 'managed' | 'systemPath' | null;
  };
  /**
   * catalog: Browse-connectors metadata (kind === "catalog" only). The read +
   * connect detail pane (ToolWorkspace's `catalog` branch) renders from here;
   * the one-click "Add connector" gate is `addable`. Mirrors the vendored
   * connectorCatalog entry without bloating the top-level ToolSource.
   */
  catalog?: {
    /** Remote endpoint URL, or null (needs-endpoint / stdio). */
    endpoint: string | null;
    /** 'http' | 'sse' | 'stdio'. */
    transport: string;
    /** 'oauth' | 'apikey' | 'none'. */
    auth: string;
    /** Supports anonymous OAuth Dynamic Client Registration (gates addability). */
    dcr: boolean;
    /** 'stable' | 'beta' | 'needs-endpoint'. */
    maturity: string;
    /** Gallery grouping bucket. */
    category: string;
    /** Official docs / install link, or null. */
    docsUrl: string | null;
    /** Write-to-the-world meaning ('publish'|'send'|'pay') or null (read-only). */
    mutating: 'publish' | 'send' | 'pay' | null;
    /** True iff the one-click Add flow can wire this connector in v1. */
    addable: boolean;
  };
}

// ── Pure helpers ──────────────────────────────────────────────────────────

export interface ParamRow {
  name: string;
  type: string;
  description: string;
  required: boolean;
}

/** Render a JSON-Schema node's type as a compact human string. */
export function jsonType(node: JsonSchemaNode | undefined): string {
  if (!node) return 'any';
  if (Array.isArray(node.enum) && node.enum.length > 0) {
    return node.enum.map((e) => JSON.stringify(e)).join(' | ');
  }
  if (node.type === 'array') return `${jsonType(node.items)}[]`;
  if (Array.isArray(node.type)) return node.type.join(' | ');
  return (node.type as string) ?? 'object';
}

/** Flatten an input schema's top-level properties into param rows. */
export function schemaToParams(schema: JsonSchemaNode | null): ParamRow[] {
  if (!schema || !schema.properties) return [];
  const required = new Set(schema.required ?? []);
  return Object.entries(schema.properties).map(([name, def]) => ({
    name,
    type: jsonType(def),
    description: def?.description ?? '',
    required: required.has(name),
  }));
}

/** Group a server's tools by their `category`, preserving first-seen order. */
export function groupToolsByCategory(
  tools: CatalogTool[],
): { category: string; tools: CatalogTool[] }[] {
  const order: string[] = [];
  const byCat = new Map<string, CatalogTool[]>();
  for (const t of tools) {
    const cat = t.category || 'General';
    if (!byCat.has(cat)) {
      byCat.set(cat, []);
      order.push(cat);
    }
    byCat.get(cat)!.push(t);
  }
  return order.map((category) => ({ category, tools: byCat.get(category)! }));
}

/** Human label for an annotation set (badge text). */
export function annotationBadges(
  a: ToolAnnotations,
): { label: string; tone: 'read' | 'warn' | 'open' }[] {
  const out: { label: string; tone: 'read' | 'warn' | 'open' }[] = [];
  if (a.readOnly) out.push({ label: 'Read-only', tone: 'read' });
  if (a.destructive) out.push({ label: 'Destructive', tone: 'warn' });
  if (a.openWorld) out.push({ label: 'Network', tone: 'open' });
  return out;
}
