/**
 * ToolWorkspace — the inline workspace for the selected tool SOURCE (studio-tools
 * pattern). The tool analog of SkillWorkspace, but tools are READ-ONLY: you can't
 * edit a tool's schema. The editable bits are operational — enable/disable a
 * server or CLI, connect/disconnect OAuth. So this is a read + control pane, not
 * a raw-file editor.
 *
 * Branches by source kind:
 *   builtin / internal  → tools tree (by category) + a rich, read-only tool detail
 *                          (description · params table · annotations · registration).
 *   external-mcp        → server config + OAuth connect/disconnect. Tools are
 *                          enumerated at runtime, so there is no static tool
 *                          tree: the tree renders from the persisted discovery
 *                          snapshot once one exists.
 *   cli                 → capabilities + install state + enable/disable.
 *
 * Descriptions render through the shared markdown layer (MarkdownView) per
 * docs/design/reference/markdown-rendering.md — never a raw dump.
 */

'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Lock, Wrench, Loader2, Download, Check } from 'lucide-react';
import { cn } from '@/lib/utils';
import { logger } from '@/lib/logger';
import { setMcpServerChatEnabled } from '@/lib/ipc/mcp';
import { useStudioStore } from '@/stores/studioStore';
import { useCliToolStore } from '@/stores/cliToolStore';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { connectorUxLabel, connectorUxReason } from '@/lib/studio/connectorUxState';
import { StudioEmptyState } from './StudioEmptyState';
import { ToolTree } from './ToolTree';
import { ConnectorLogo } from './ConnectorLogo';
import {
  annotationBadges,
  schemaToParams,
  type CatalogTool,
  type ToolSource,
  type ToolSourceStatus,
} from '@/lib/studio/toolCatalog';

const STATUS_LABEL: Record<ToolSourceStatus, string> = {
  'always-on': 'Available every session',
  connected: 'Connected',
  needs_auth: 'Sign-in required',
  authenticating: 'Authenticating…',
  error: 'Connection error',
  unreachable: 'Unreachable',
  disabled: 'Disabled',
  not_installed: 'Not installed',
  unsupported_transport: 'Transport mismatch — switch to HTTP',
  unknown: 'Checking…',
};

function statusToneClass(status: ToolSourceStatus): string {
  switch (status) {
    case 'always-on':
    case 'connected':
      return 'text-orion-success';
    case 'needs_auth':
    case 'authenticating':
    case 'unsupported_transport':
      return 'text-orion-warning';
    case 'error':
    case 'unreachable':
      return 'text-orion-error';
    default:
      return 'text-orion-fg-subtle';
  }
}

interface ToolWorkspaceProps {
  source: ToolSource | null;
  onToggle?: (source: ToolSource) => void;
  onConnect?: (source: ToolSource) => void;
  onDisconnect?: (source: ToolSource) => void;
  /** Phase B: remove a user-registered custom CLI tool (custom sources only). */
  onRemove?: (source: ToolSource) => void;
  /** Re-pull tool sources (after a user-initiated external "Load tools"). */
  onRefresh?: () => void;
  /** Browse mode: add the selected catalog connector (kind:'catalog' only). */
  onAddConnector?: (source: ToolSource) => void;
  /** P0-3: key of the connector currently mid sign-in (drives "Signing in…"). */
  connectingKey?: string | null;
}

export function ToolWorkspace({
  source,
  onToggle,
  onConnect,
  onDisconnect,
  onRemove,
  onRefresh,
  onAddConnector,
  connectingKey,
}: ToolWorkspaceProps) {
  const selectedToolName = useStudioStore((s) => s.selectedToolName);
  const selectToolName = useStudioStore((s) => s.selectToolName);

  const hasTree = !!source && source.tools.length > 0;

  // Default the per-tool selection to the first tool so the detail is never empty.
  useEffect(() => {
    if (!hasTree || !source) return;
    if (selectedToolName && source.tools.some((t) => t.name === selectedToolName)) {
      return;
    }
    selectToolName(source.tools[0].name);
  }, [hasTree, source, selectedToolName, selectToolName]);

  const selectedTool = useMemo(
    () => source?.tools.find((t) => t.name === selectedToolName) ?? null,
    [source, selectedToolName],
  );

  if (!source) {
    return (
      <div className="flex h-full min-h-0 flex-col bg-orion-bg">
        <StudioEmptyState
          icon={Wrench}
          title="Select a source"
          hint="Choose a tool source on the left to see its tools, schemas, and controls."
        />
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-orion-bg">
      {/* ── Identity + description ── */}
      <div className="px-8 pt-6">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            {(source.kind === 'external-mcp' || source.kind === 'catalog') && (
              <ConnectorLogo slug={source.key} name={source.name} size={40} />
            )}
            <h1 className="font-serif text-[26px] leading-none tracking-[-0.01em] text-orion-fg">
              {source.name}
            </h1>
            {source.locked && (
              <span className="ml-1 inline-flex items-center gap-1 rounded-pill bg-orion-bg-tertiary px-2 py-0.5 text-[10px] font-medium text-orion-fg-muted">
                <Lock className="h-2.5 w-2.5" strokeWidth={2} />
                Built-in
              </span>
            )}
          </div>
          <SourceControls
            source={source}
            onToggle={onToggle}
            onConnect={onConnect}
            onDisconnect={onDisconnect}
            onRemove={onRemove}
            onAddConnector={onAddConnector}
            onRefresh={onRefresh}
            connectingKey={connectingKey}
          />
        </div>
        <div className="mb-4 mt-2.5" style={{ maxWidth: 680 }}>
          <MarkdownView source={source.description} />
        </div>
      </div>

      {/* ── Meta strip ── */}
      <div
        className="border-y border-orion-border-subtle px-8 py-3.5"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          columnGap: 36,
          rowGap: 16,
          alignItems: 'flex-start',
        }}
      >
        <Meta label="Kind">{KIND_LABEL[source.kind]}</Meta>
        {source.engine && <Meta label="Engine">{ENGINE_LABEL[source.engine]}</Meta>}
        {source.namespace && (
          <Meta label="Namespace">
            <span className="text-orion-fg-muted">{source.namespace}</span>
          </Meta>
        )}
        <Meta label="Status">
          {source.kind === 'catalog' ? (
            source.catalog?.addable ? (
              <span className="text-orion-success">Ready to connect</span>
            ) : (
              <span className="text-orion-fg-subtle">
                {source.catalog ? connectorUxLabel(source.catalog) : 'Coming soon'}
              </span>
            )
          ) : source.kind === 'external-mcp' && source.status === 'connected' && !source.enabled ? (
            <span className="text-orion-fg-muted">Connected · paused</span>
          ) : (
            <span className={statusToneClass(source.status)}>{STATUS_LABEL[source.status]}</span>
          )}
        </Meta>
        {source.toolCount != null && <Meta label="Tools">{source.toolCount}</Meta>}
      </div>

      {/* SID-174 health-gate hint: broken-auth connectors are excluded from
          chat sessions by the sidecar until the user reconnects. */}
      {source.kind === 'external-mcp' &&
        (source.status === 'needs_auth' ||
          source.status === 'error' ||
          source.status === 'unreachable') && (
          <div
            className="px-8 pt-2 text-[11px] text-orion-fg-muted"
            data-testid={`mcp-excluded-hint-${source.key}`}
          >
            Excluded from chat sessions until reconnected.
          </div>
        )}

      {/* External-MCP connection + error + (re)load — shown whether or not a
          tool snapshot exists, so these never hide behind the tool tree. */}
      {source.kind === 'external-mcp' && (
        <ExternalMcpControls source={source} onRefresh={onRefresh} />
      )}

      {/* ── Body: branches by source kind ── */}
      {hasTree ? (
        <div
          className="min-h-0 flex-1"
          style={{ display: 'grid', gridTemplateColumns: '220px 1fr' }}
        >
          <div className="min-h-0 overflow-y-auto border-r border-orion-border-subtle bg-orion-bg-secondary">
            <ToolTree
              key={source.key}
              tools={source.tools}
              activeTool={selectedTool?.name ?? null}
              onSelect={selectToolName}
            />
          </div>
          <ToolDetail tool={selectedTool} source={source} />
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-8 py-6">
          {source.kind === 'external-mcp' ? (
            <ExternalMcpBody />
          ) : source.kind === 'cli' ? (
            <CliBody source={source} />
          ) : source.kind === 'catalog' ? (
            <CatalogBody source={source} />
          ) : null}
        </div>
      )}
    </div>
  );
}

const KIND_LABEL: Record<ToolSource['kind'], string> = {
  builtin: 'Engine built-in tools',
  internal: 'Internal MCP server',
  'orion-cli': 'Bundled CLI (via Bash)',
  'external-mcp': 'External MCP server',
  cli: 'CLI delegation tool',
  catalog: 'Connector catalog',
};

const ENGINE_LABEL: Record<NonNullable<ToolSource['engine']>, string> = {
  pi: 'Pi',
};

// ── Header controls (toggle / connect / disconnect) ───────────────────────

function SourceControls({
  source,
  onToggle,
  onConnect,
  onDisconnect,
  onRemove,
  onAddConnector,
  onRefresh,
  connectingKey,
}: ToolWorkspaceProps) {
  if (!source) return null;

  // Browse-connectors: a single gold "Add connector" for addable entries; a
  // muted, action-free note for coming-soon entries (gold scarcity).
  if (source.kind === 'catalog') {
    if (!source.catalog?.addable) {
      return (
        <span className="pt-1 text-[11px] text-orion-fg-subtle">
          {source.catalog ? connectorUxLabel(source.catalog) : 'Coming soon'}
        </span>
      );
    }
    return (
      <div className="flex items-center gap-2 pt-0.5">
        {onAddConnector && (
          <button
            type="button"
            data-testid={`connector-add-${source.key}`}
            onClick={() => onAddConnector(source)}
            className="rounded-6 bg-orion-gold px-4 py-1.5 text-[11px] font-medium text-[#1A1A1A] transition-opacity hover:opacity-90"
          >
            Add connector
          </button>
        )}
      </div>
    );
  }

  if (source.locked) {
    return (
      <span className="inline-flex items-center gap-1.5 pt-1 text-[11px] text-orion-fg-subtle">
        <Lock className="h-3 w-3" strokeWidth={2} />
        Always on
      </span>
    );
  }

  if (source.kind === 'internal') {
    return <span className="pt-1 text-[11px] text-orion-success">Always on</span>;
  }

  // external-mcp: state-aware OAuth + enable/disable. Exactly ONE gold action per
  // view (gold scarcity), pointing at the user's last move.
  if (source.kind === 'external-mcp') {
    const s = source.status;
    const connecting = s === 'authenticating' || (!!connectingKey && source.key === connectingKey);
    // health 'connected' = valid tokens on disk, INDEPENDENT of the enabled flag,
    // so a paused (disabled) but authenticated server can still be disconnected.
    const hasTokens = s === 'connected';

    const goldClass =
      'rounded-6 bg-orion-gold px-3 py-1.5 text-[11px] font-medium text-[#1A1A1A] transition-opacity hover:opacity-90 disabled:cursor-default disabled:opacity-70';
    const ghostClass =
      'rounded-6 border border-orion-border-subtle px-3 py-1.5 text-[11px] font-medium text-orion-fg-muted transition-colors';

    let primary: ReactNode = null;
    if (connecting) {
      primary = (
        <button
          type="button"
          disabled
          className={cn(goldClass, 'inline-flex items-center gap-1.5')}
        >
          <Loader2 className="h-3 w-3 animate-spin" /> Signing in…
        </button>
      );
    } else if (onConnect && s === 'needs_auth') {
      primary = (
        <button type="button" onClick={() => onConnect(source)} className={goldClass}>
          Sign in
        </button>
      );
    } else if (onConnect && s === 'error') {
      primary = (
        <button type="button" onClick={() => onConnect(source)} className={goldClass}>
          Reconnect
        </button>
      );
    } else if (onConnect && s === 'unreachable') {
      primary = (
        <button type="button" onClick={() => onConnect(source)} className={goldClass}>
          Retry
        </button>
      );
    }

    return (
      <div className="flex items-center gap-2 pt-0.5">
        {primary}
        {hasTokens && onDisconnect && (
          <button
            type="button"
            onClick={() => onDisconnect(source)}
            className={cn(ghostClass, 'hover:border-orion-error hover:text-orion-error')}
          >
            Disconnect
          </button>
        )}
        {onToggle && (
          <button
            type="button"
            onClick={() => onToggle(source)}
            className={cn(ghostClass, 'hover:border-orion-gold hover:text-orion-fg')}
          >
            {source.enabled ? 'Disable' : 'Enable'}
          </button>
        )}
        {/* SID-174: per-connector chat exposure — the user-owned seam. NOT a
            gold action (gold scarcity); status chip stays statusPresentation's. */}
        <button
          type="button"
          data-testid={`mcp-chat-toggle-${source.key}`}
          aria-pressed={source.chatEnabled !== false}
          onClick={() => {
            const next = source.chatEnabled === false; // toggling → enable when currently off
            void setMcpServerChatEnabled(source.key, next)
              .then(() => onRefresh?.())
              .catch((err) => {
                logger.error('Failed to update chat exposure:', err);
              });
          }}
          className={cn(
            ghostClass,
            source.chatEnabled !== false
              ? 'hover:border-orion-gold hover:text-orion-fg'
              : 'text-orion-fg-subtle hover:border-orion-gold hover:text-orion-fg',
          )}
        >
          {source.chatEnabled !== false ? 'In chat: On' : 'In chat: Off'}
        </button>
      </div>
    );
  }

  // cli: enable/disable (when installed) + Remove for custom registrations
  if (source.kind === 'cli') {
    const removeBtn =
      source.cli?.custom && onRemove ? (
        <button
          type="button"
          data-testid={`cli-remove-${source.key}`}
          onClick={() => onRemove(source)}
          className="rounded-6 border border-orion-border-subtle px-3 py-1.5 text-[11px] font-medium text-orion-fg-muted transition-colors hover:border-orion-error hover:text-orion-error"
        >
          Remove
        </button>
      ) : null;

    if (!source.cli?.installed) {
      return (
        <div className="flex items-center gap-2 pt-0.5">
          <span className="pt-0.5 text-[11px] text-orion-fg-subtle">Not installed</span>
          {removeBtn}
        </div>
      );
    }
    return (
      <div className="flex items-center gap-2 pt-0.5">
        {removeBtn}
        {onToggle && (
          <button
            type="button"
            onClick={() => onToggle(source)}
            className="rounded-6 border border-orion-border-subtle px-3 py-1.5 text-[11px] font-medium text-orion-fg-muted transition-colors hover:border-orion-gold hover:text-orion-fg"
          >
            {source.enabled ? 'Disable' : 'Enable'}
          </button>
        )}
      </div>
    );
  }

  return null;
}

/** Human label for a tool's permission, per source kind. */
function permissionLabel(source: ToolSource, toolName: string): string {
  switch (source.kind) {
    case 'builtin':
    case 'internal':
      return 'Auto-approved every session';
    case 'orion-cli':
      return 'Auto-approved (runs via Bash)';
    case 'external-mcp': {
      // Real per-tool policy (allow / ask / block) from the MCP permission store.
      const p = source.toolPermissions?.[toolName];
      if (p === 'allow') return 'Auto-approved every session';
      if (p === 'block') return 'Blocked';
      if (p === 'ask') return 'Asks before each use';
      return 'Asks before each use (default)';
    }
    default:
      return 'Per-server policy';
  }
}

function riskGateLabel(source: ToolSource, tool: CatalogTool): string | null {
  if (source.kind !== 'external-mcp') return null;
  if (!tool.annotations.destructive && !tool.annotations.openWorld) return null;
  const permission = source.toolPermissions?.[tool.name];
  if (permission === 'allow') return 'Explicitly allowed by you; revoke to restore prompts';
  if (permission === 'block') return 'Blocked by your permission rule';
  return 'Asks before each use unless explicitly allowed';
}

// ── Tool detail (catalog tools: builtin / internal / orion-cli / external) ──

function ToolDetail({ tool, source }: { tool: CatalogTool | null; source: ToolSource }) {
  if (!tool) {
    return (
      <div className="min-h-0 overflow-y-auto px-8 py-6">
        <p className="text-[12px] text-orion-fg-subtle">Select a tool to see its details.</p>
      </div>
    );
  }

  const params = schemaToParams(tool.inputSchema);
  const badges = annotationBadges(tool.annotations);
  const riskGate = riskGateLabel(source, tool);
  const callName =
    source.kind === 'orion-cli'
      ? `orion ${tool.name}`
      : source.namespace
        ? `mcp__${source.key}__${tool.name}`
        : tool.name;

  return (
    <div className="min-h-0 overflow-y-auto">
      {/* topbar */}
      <div className="flex items-center justify-between gap-3 border-b border-orion-border-subtle px-8 py-2">
        <span className="truncate text-[11px] font-medium text-orion-fg-muted">
          {tool.name}
          <span className="text-orion-fg-subtle"> · {source.name}</span>
        </span>
        {badges.length > 0 && (
          <div className="flex shrink-0 items-center gap-1.5">
            {badges.map((b) => (
              <span
                key={b.label}
                className={cn(
                  'rounded-pill px-2 py-0.5 text-[9px] font-medium',
                  b.tone === 'warn'
                    ? 'bg-orion-error/15 text-orion-error'
                    : b.tone === 'open'
                      ? 'bg-orion-warning/15 text-orion-warning'
                      : 'bg-orion-bg-tertiary text-orion-fg-muted',
                )}
              >
                {b.label}
              </span>
            ))}
          </div>
        )}
      </div>

      <div className="px-8 py-6" style={{ maxWidth: 720 }}>
        {/* what-card */}
        <div className="mb-5 border border-orion-border-subtle bg-orion-bg-secondary px-4 py-3">
          <MarkdownView source={tool.description} />
        </div>

        {/* parameters */}
        <SectionH>Parameters</SectionH>
        {params.length === 0 ? (
          <p className="text-[12.5px] text-orion-fg-subtle">
            {tool.inputSchema
              ? 'No parameters.'
              : source.kind === 'orion-cli'
                ? 'Flags are documented in the description above.'
                : 'No parameters — schema not published for built-in tools.'}
          </p>
        ) : (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'auto auto 1fr',
              columnGap: 16,
              rowGap: 10,
            }}
          >
            {params.map((p) => (
              <div key={p.name} style={{ display: 'contents' }}>
                <span className="pt-0.5 text-[11.5px] text-orion-fg">{p.name}</span>
                <span className="pt-0.5 text-[10.5px] text-orion-info">{p.type}</span>
                <span className="text-[12.5px] leading-snug text-orion-fg-muted">
                  {p.description}
                  {p.required && (
                    <span className="ml-1.5 text-[10px] font-medium text-orion-error">
                      required
                    </span>
                  )}
                </span>
              </div>
            ))}
          </div>
        )}

        {/* registration */}
        <SectionH className="mt-6">Registration</SectionH>
        <KvRow label="Call as">{callName}</KvRow>
        <KvRow label="Server">
          {source.name}
          {source.kind === 'internal'
            ? ' (in-process)'
            : source.kind === 'orion-cli'
              ? ' (bundled CLI)'
              : ''}
        </KvRow>
        <KvRow label="Permission">{permissionLabel(source, tool.name)}</KvRow>
        {riskGate && <KvRow label="Risk gate">{riskGate}</KvRow>}
      </div>
    </div>
  );
}

// ── External MCP body (no static tool list) ───────────────────────────────

/**
 * External-MCP connection strip: transport/URL, last error, and a user-initiated
 * (Re)load-tools control. Rendered ABOVE the body for every external source so
 * the connection details, error message, and reload affordance stay reachable
 * even after a tool snapshot exists and the tool tree takes over the body.
 */
function ExternalMcpControls({
  source,
  onRefresh,
}: {
  source: ToolSource;
  onRefresh?: () => void;
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // User-initiated enumeration: connect once, discover this server's tools, and
  // persist the rich snapshot the Tools page reads (the sidecar writes it on the
  // shared connect path). Explicit user action, so the one-off cold-spawn is
  // acceptable — it never fires on passive render (981b2a66).
  const loadTools = async () => {
    setLoading(true);
    setError(null);
    try {
      const { listMcpServerTools } = await import('@/lib/ipc/mcp');
      await listMcpServerTools(source.key);
      onRefresh?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't load tools.");
    } finally {
      setLoading(false);
    }
  };

  const canLoad = source.enabled && source.status !== 'needs_auth';
  const hasTools = source.tools.length > 0;

  return (
    <div className="border-b border-orion-border-subtle px-8 py-3">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <span className="text-[11px] text-orion-fg-subtle">
          <span className="text-orion-fg-faint">Transport</span> {source.serverType ?? '—'}
        </span>
        {source.url && (
          <span className="min-w-0 truncate text-[11px] text-orion-fg-subtle">
            <span className="text-orion-fg-faint">URL</span> {source.url}
          </span>
        )}
        <button
          type="button"
          disabled={loading || !canLoad}
          onClick={loadTools}
          className="ml-auto inline-flex items-center gap-1.5 rounded-6 border border-orion-border-subtle px-3 py-1.5 text-[11px] font-medium text-orion-fg-muted transition-colors hover:border-orion-gold hover:text-orion-fg disabled:cursor-not-allowed disabled:opacity-50"
        >
          {loading && <Loader2 className="h-3 w-3 animate-spin" strokeWidth={2} />}
          {loading ? 'Loading…' : hasTools ? 'Reload tools' : 'Load tools'}
        </button>
      </div>
      {source.lastError && (
        <p className="mt-2 text-[11.5px] text-orion-error">{source.lastError}</p>
      )}
      {error && <p className="mt-2 text-[11.5px] text-orion-error">{error}</p>}
      {!canLoad && (
        <p className="mt-2 text-[11px] text-orion-fg-subtle">
          {source.status === 'needs_auth'
            ? 'Sign in first to load tools.'
            : 'Enable the server to load tools.'}
        </p>
      )}
    </div>
  );
}

/** External-MCP body shown only when no tool snapshot exists yet. */
function ExternalMcpBody() {
  return (
    <p className="text-[12.5px] leading-relaxed text-orion-fg-subtle" style={{ maxWidth: 640 }}>
      This server&rsquo;s tools are listed once Orion has connected to it — either when an agent
      first uses it, or via &ldquo;Load tools&rdquo; above.
    </p>
  );
}

// ── Catalog body (Browse connectors: read + connect detail) ────────────────

/** Compact human label for a connector's transport (Remote/Local). */
function transportLabel(transport: string): string {
  return transport === 'stdio' ? 'Local' : 'Remote';
}

/** Compact human label for a connector's auth method. */
function authLabel(auth: string): string {
  switch (auth) {
    case 'oauth':
      return 'OAuth sign-in';
    case 'apikey':
      return 'Your own key';
    default:
      return 'No sign-in';
  }
}

/**
 * What a connector will be able to do — 1–2 honest lines derived from the
 * catalog entry. Generic read line always; a write line only when the entry is
 * flagged mutating (publish/send/pay) per the AI-WITH-YOU gate.
 */
function connectorScopeLines(cat: NonNullable<ToolSource['catalog']>): string[] {
  const lines = ['Read and search the data you authorize'];
  if (cat.mutating === 'send') {
    lines.push('Send messages or items — scoped to what you authorize');
  } else if (cat.mutating === 'publish') {
    lines.push('Create and publish content — scoped to what you authorize');
  } else if (cat.mutating === 'pay') {
    lines.push('Initiate payments — only when you explicitly confirm');
  } else {
    lines.push('Create and update items — scoped to what you authorize');
  }
  return lines;
}

/**
 * Browse-connectors detail pane: a read + connect view of a vendored catalog
 * connector. The single GOLD Add action lives in the header (SourceControls);
 * this body is the provenance + endpoint + scope read pane. Coming-soon entries
 * show a muted "not available yet" note instead of connect details.
 */
function CatalogBody({ source }: { source: ToolSource }) {
  const cat = source.catalog;
  if (!cat) return null;

  if (!cat.addable) {
    const reason = connectorUxReason(cat);
    return (
      <div style={{ maxWidth: 640 }}>
        <p className="text-[12.5px] leading-relaxed text-orion-fg-subtle">
          Not available to add yet.{reason ? ` ${reason}` : ''}
        </p>
        {cat.docsUrl && (
          <button
            type="button"
            onClick={() => void openExternalLink(cat.docsUrl!)}
            className="mt-4 inline-flex items-center gap-1.5 text-[11.5px] text-orion-fg-subtle transition-colors hover:text-orion-fg-muted"
          >
            View docs ↗
          </button>
        )}
      </div>
    );
  }

  const scopeLines = connectorScopeLines(cat);
  return (
    <div style={{ maxWidth: 640 }}>
      {/* Endpoint + connection */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
          columnGap: 32,
          rowGap: 18,
        }}
        className="mb-7"
      >
        {cat.endpoint && (
          <div className="min-w-0">
            <SectionH>Endpoint</SectionH>
            <span className="inline-block max-w-full truncate border border-orion-border-subtle bg-orion-bg-secondary px-2.5 py-1 text-[12px] text-orion-fg-muted">
              {cat.endpoint}
            </span>
          </div>
        )}
        <div className="min-w-0">
          <SectionH>Connection</SectionH>
          <span className="text-[12.5px] text-orion-fg">
            {transportLabel(cat.transport)} · {authLabel(cat.auth)}
            {cat.auth === 'oauth' ? ' · auto-registers' : ''}
          </span>
        </div>
      </div>

      {/* Scope — what Orion will be able to do */}
      <div className="mb-7">
        <SectionH>What Orion will be able to do</SectionH>
        <ul className="flex flex-col gap-1.5">
          {scopeLines.map((line) => (
            <li key={line} className="flex items-start gap-2 text-[12.5px] text-orion-fg-muted">
              <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-orion-success" strokeWidth={2} />
              <span>{line}</span>
            </li>
          ))}
        </ul>
      </div>

      {/* Provenance */}
      <div className="mb-2">
        <SectionH>Source</SectionH>
        <p className="text-[12px] leading-relaxed text-orion-fg-subtle">
          Orion connector catalog
          {cat.docsUrl ? ' · ' : ''}
          {cat.docsUrl && (
            <button
              type="button"
              onClick={() => void openExternalLink(cat.docsUrl!)}
              className="text-orion-fg-muted underline-offset-2 transition-colors hover:text-orion-fg hover:underline"
            >
              docs ↗
            </button>
          )}
        </p>
      </div>

      <p className="mt-5 text-[11px] leading-relaxed text-orion-fg-faint">
        {cat.auth === 'oauth'
          ? 'Adding stages it — you sign in in the next step. The key stays in your device keychain; Orion never sees your password.'
          : 'Adding writes the connector to your vault. You provide its key when you connect.'}
      </p>
    </div>
  );
}

// ── CLI body (capabilities + install state) ───────────────────────────────

/** Open a URL in the system browser (Tauri opener plugin; window.open fallback
    keeps Storybook/browser harmless). Same pattern as LocalModelsSection. */
async function openExternalLink(url: string): Promise<void> {
  try {
    const { openUrl } = await import('@tauri-apps/plugin-opener');
    await openUrl(url);
  } catch {
    if (typeof window !== 'undefined') {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  }
}

function CliBody({ source }: { source: ToolSource }) {
  const install = useCliToolStore((s) => s.install);
  const installing = useCliToolStore((s) => s.installing);
  const installProgress = useCliToolStore((s) => s.installProgress);
  const installError = useCliToolStore((s) => s.installError);
  const uninstall = useCliToolStore((s) => s.uninstall);
  const uninstalling = useCliToolStore((s) => s.uninstalling);
  const uninstallError = useCliToolStore((s) => s.uninstallError);
  const [confirmUninstall, setConfirmUninstall] = useState(false);

  const cli = source.cli;
  if (!cli) return null;

  // Delegation CLIs (gemini/codex/claude/qwen/opencode) are installed and
  // managed OUTSIDE Orion — no Install/Update, only an honest state + docs link.
  const isDelegation = cli.toolKind === 'delegation';

  const isInstalling = installing === source.key;
  const isUninstalling = uninstalling === source.key;
  // Uninstall is offered ONLY for Orion-MANAGED native installs — i.e. a binary
  // Orion downloaded (installSource === 'managed', tracked in the registry).
  // NOT: delegation CLIs (managed outside Orion), custom registrations (use
  // Remove — unregisters, never deletes a user binary), and crucially NOT
  // tools merely discovered on the user's PATH (installSource === 'systemPath')
  // — those are owned by the user's package manager and aren't in Orion's
  // registry, so uninstall_tool can't (and shouldn't) remove them.
  const canUninstall =
    cli.installed && cli.installSource === 'managed' && !cli.custom && !isDelegation;
  const isSystemInstalled =
    cli.installed && cli.installSource === 'systemPath' && !cli.custom && !isDelegation;
  const progressPct =
    isInstalling && installProgress?.slug === source.key ? installProgress.percent : null;

  const progressUi = (
    <div className="flex flex-col gap-2" style={{ maxWidth: 360 }}>
      <div className="flex items-center gap-2 text-[12px] text-orion-fg-muted">
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        {installProgress?.message ?? 'Installing…'}
        {progressPct != null && <span className="text-orion-fg-subtle">{progressPct}%</span>}
      </div>
      {progressPct != null && (
        <div className="h-1 w-full overflow-hidden bg-orion-bg-tertiary">
          <div
            className="h-full bg-orion-gold transition-all"
            style={{ width: `${progressPct}%` }}
          />
        </div>
      )}
    </div>
  );

  return (
    <div style={{ maxWidth: 640 }}>
      <SectionH>What it does</SectionH>
      {cli.capabilities.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {cli.capabilities.map((c) => (
            <span
              key={c}
              className="rounded-pill bg-orion-bg-tertiary px-2.5 py-0.5 text-[11.5px] text-orion-fg-muted"
            >
              {c}
            </span>
          ))}
        </div>
      ) : (
        <p className="text-[12.5px] text-orion-fg-subtle">
          Delegation endpoint — runs the {cli.binaryName} CLI in-process.
        </p>
      )}

      <SectionH className="mt-6">Install</SectionH>
      <KvRow label="Binary">{cli.binaryName}</KvRow>
      {cli.custom ? (
        <KvRow label="Source">Registered by you</KvRow>
      ) : (
        <KvRow label="Repository">{cli.githubRepo}</KvRow>
      )}
      {isDelegation && <KvRow label="Managed by">You — outside Orion</KvRow>}
      <KvRow label="State">
        {cli.installed ? (
          <span className="text-orion-success">
            Installed{cli.version ? ` · ${cli.version}` : ''}
            {cli.updateAvailable ? ' · update available' : ''}
          </span>
        ) : (
          <span className="text-orion-fg-subtle">Not installed</span>
        )}
      </KvRow>

      {/* Custom tools point at a user-provided binary — Orion can't install
          them. If the binary disappeared, the fix is re-adding with a valid
          path (Remove is in the header controls). */}
      {cli.custom && !cli.installed && (
        <p className="mt-5 text-[12.5px] leading-relaxed text-orion-fg-subtle">
          The {cli.binaryName} binary wasn&rsquo;t found. Remove this tool and re-add it with a
          valid path, or reinstall the binary.
        </p>
      )}

      {/* Delegation CLIs — never an Orion-managed install. Not-installed state
          gets a docs link; installed state keeps the header enable/disable. */}
      {isDelegation && (
        <>
          {!cli.installed && cli.docsUrl && (
            <div className="mt-5">
              <button
                type="button"
                data-testid={`cli-get-${source.key}`}
                onClick={() => void openExternalLink(cli.docsUrl!)}
                className="inline-flex items-center gap-1.5 rounded-6 border border-orion-border-subtle px-3 py-1.5 text-[12px] font-medium text-orion-fg-muted transition-colors hover:border-orion-gold hover:text-orion-fg"
              >
                Get it
                <span aria-hidden="true">→</span>
              </button>
            </div>
          )}
          <p className="mt-5 text-[12.5px] leading-relaxed text-orion-fg-subtle">
            {cli.binaryName} is a third-party AI coding CLI installed and managed outside Orion.
            Orion discovers it on your PATH and can delegate tasks to it once it&rsquo;s installed.
          </p>
        </>
      )}

      {/* Install action (native tools only, when not installed) */}
      {!cli.installed && !cli.custom && !isDelegation && (
        <div className="mt-5">
          {isInstalling ? (
            progressUi
          ) : (
            <button
              type="button"
              data-testid={`cli-install-${source.key}`}
              onClick={() => void install(source.key)}
              disabled={installing !== null}
              className="inline-flex items-center gap-1.5 rounded-6 bg-orion-gold px-3 py-1.5 text-[12px] font-medium text-[#1A1A1A] transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" strokeWidth={2} />
              Install {cli.binaryName}
            </button>
          )}
          {installError && installing === null && (
            <p className="mt-2 text-[11.5px] text-orion-error">{installError}</p>
          )}
        </div>
      )}

      {/* Update action — pin-based: reinstalling moves the install onto the
          pin that shipped with this app release. */}
      {cli.installed && cli.updateAvailable && !cli.custom && !isDelegation && (
        <div className="mt-5">
          {isInstalling ? (
            progressUi
          ) : (
            <button
              type="button"
              data-testid={`cli-update-${source.key}`}
              onClick={() => void install(source.key)}
              disabled={installing !== null}
              className="inline-flex items-center gap-1.5 rounded-6 bg-orion-gold px-3 py-1.5 text-[12px] font-medium text-[#1A1A1A] transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" strokeWidth={2} />
              Update to v{cli.latestVersion ?? 'latest'}
            </button>
          )}
          {installError && installing === null && (
            <p className="mt-2 text-[11.5px] text-orion-error">{installError}</p>
          )}
        </div>
      )}

      {/* PATH-discovered native tool: Orion found it on your PATH but didn't
          install it, so it can't uninstall it — your package manager owns it. */}
      {isSystemInstalled && (
        <p className="mt-5 text-[12.5px] leading-relaxed text-orion-fg-subtle">
          {cli.binaryName} was found on your PATH (Orion didn&rsquo;t install it), so manage it with
          whatever you installed it with — e.g.{' '}
          <span className="text-orion-fg-muted">brew uninstall {cli.binaryName}</span>.
        </p>
      )}

      {/* Uninstall action — Orion-managed native tools only. Deletes the
          managed binary (cli_tools.rs::uninstall_tool guards path containment +
          refuses system-PATH/delegation tools). Two-click confirm; reversible
          by reinstalling. */}
      {canUninstall && (
        <div className="mt-5">
          {isUninstalling ? (
            <div className="flex items-center gap-2 text-[12px] text-orion-fg-muted">
              <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2} />
              Uninstalling…
            </div>
          ) : (
            <button
              type="button"
              data-testid={`cli-uninstall-${source.key}`}
              disabled={uninstalling !== null}
              onClick={() => {
                if (confirmUninstall) {
                  setConfirmUninstall(false);
                  void uninstall(source.key);
                } else {
                  setConfirmUninstall(true);
                }
              }}
              onBlur={() => setConfirmUninstall(false)}
              className="inline-flex items-center gap-1.5 rounded-6 border border-orion-border-subtle px-3 py-1.5 text-[12px] font-medium text-orion-fg-muted transition-colors hover:border-orion-error hover:text-orion-error disabled:cursor-not-allowed disabled:opacity-50"
            >
              {confirmUninstall ? 'Click again to uninstall' : `Uninstall ${cli.binaryName}`}
            </button>
          )}
          {uninstallError && uninstalling === null && (
            <p className="mt-2 text-[11.5px] text-orion-error">{uninstallError}</p>
          )}
        </div>
      )}
    </div>
  );
}

// ── Small primitives ──────────────────────────────────────────────────────

function Meta({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span className="text-[10px] font-semibold uppercase tracking-[0.08em] text-orion-fg-muted">
        {label}
      </span>
      <div className="flex flex-wrap items-center gap-1.5 text-[12.5px] text-orion-fg">
        {children}
      </div>
    </div>
  );
}

function SectionH({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        'mb-2.5 text-[9px] font-semibold uppercase tracking-[0.1em] text-orion-fg-faint',
        className,
      )}
    >
      {children}
    </div>
  );
}

function KvRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div
      className="py-1.5"
      style={{ display: 'grid', gridTemplateColumns: '110px 1fr', columnGap: 14 }}
    >
      <span className="text-[11px] text-orion-fg-subtle">{label}</span>
      <span className="break-words text-[12.5px] text-orion-fg">{children}</span>
    </div>
  );
}
