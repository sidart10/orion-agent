'use client';

/**
 * ConnectionsSection — Settings → Connections.
 *
 * Read-only status summary (PLAN-settings-finishline-2026-07-03, Decision #3):
 * the page answers "what's connected, and is it healthy?" at a glance, with
 * exactly ONE action — "Open Studio Tools". All management (add/remove/
 * sign-in/configure) lives in Studio → Tools; the old in-Settings management
 * panel was removed 2026-06-15 as a redundant, status-poor duplicate.
 *
 * Data pattern mirrors AdvancedSection / useTools.ts split-state:
 * `listMcpServers()` is a milliseconds-fast disk read and renders rows
 * immediately; `listOAuthStatus()` can take 10s+ on a cold sidecar, so status
 * pills hydrate independently and never gate the rows. `list_oauth_status`
 * only returns rows for OAuth-eligible (remote) servers — stdio servers get a
 * neutral "Configured" pill (config-truth, not a health claim).
 *
 * Deliberately NOT rendered (locked, SID-174 interplay): chat exposure
 * (`McpServerInfo.chatEnabled`) and the chat auth health-gate are Studio →
 * Tools concerns. A server that is connected but chat-disabled still shows
 * "Connected" here.
 */

import { useEffect, useState } from 'react';

import { ArrowUpRight } from 'lucide-react';
import {
  listMcpServers,
  listOAuthStatus,
  type McpServerInfo,
  type OAuthStatus,
} from '@/lib/ipc/mcp';
import { Button } from '@/components/ui';
import { useLayoutStore } from '@/stores/layoutStore';
import { useStudioStore } from '@/stores/studioStore';
import { SettingsSectionHeader } from './SettingsSectionHeader';
import { logger } from '@/lib/logger';

/**
 * Full 7-state pill map (plan §Item-1). `null` status = stdio or
 * pre-hydration — both render the neutral "Configured" pill.
 */
function pillFor(status: OAuthStatus['status'] | null): {
  label: string;
  className: string;
} {
  switch (status) {
    case 'connected':
      return { label: 'Connected', className: 'text-orion-success' };
    case 'needs_auth':
      return { label: 'Needs sign-in', className: 'text-orion-warning' };
    case 'error':
      return { label: 'Error', className: 'text-orion-error' };
    case 'unreachable':
      return { label: 'Unreachable', className: 'text-orion-error' };
    case 'unsupported_transport':
      return { label: 'Config issue', className: 'text-orion-warning' };
    case 'authenticating':
      return { label: 'Connecting…', className: 'text-orion-fg-muted' };
    default:
      // 'unknown', pre-hydration, or stdio (never in the oauth snapshot).
      return { label: 'Configured', className: 'text-orion-fg-muted' };
  }
}

/** Attention states for the "M need attention" summary count. */
const ATTENTION_STATES: ReadonlySet<OAuthStatus['status']> = new Set([
  'needs_auth',
  'error',
  'unreachable',
  'unsupported_transport',
]);

function ConnectionRow({
  server,
  status,
}: {
  server: McpServerInfo;
  /** Matching OAuth/health status row, or `null` (stdio / not yet hydrated). */
  status: OAuthStatus | null;
}) {
  const target = server.url ?? server.command ?? '';
  const pill = server.disabled
    ? { label: 'Off', className: 'text-orion-fg-subtle' }
    : pillFor(status?.status ?? null);

  return (
    <div
      className={`flex items-center gap-4 px-5 py-[15px] border-t border-orion-border first:border-t-0 ${
        server.disabled ? 'opacity-50' : ''
      }`}
      data-testid={`connection-row-${server.name}`}
    >
      <div className="flex-1 min-w-0">
        <div className="text-[13px] font-medium text-orion-fg mb-0.5">{server.name}</div>
        <div className="text-[11px] text-orion-fg-muted truncate">
          {server.serverType}
          {target ? ` · ${target}` : ''}
        </div>
      </div>
      <span
        data-testid={`connection-status-${server.name}`}
        className={`shrink-0 text-[11px] uppercase font-bold tracking-wider ${pill.className}`}
      >
        {pill.label}
      </span>
    </div>
  );
}

export function ConnectionsSection() {
  const setViewMode = useLayoutStore((s) => s.setViewMode);
  const setActiveTab = useStudioStore((s) => s.setActiveTab);

  const [servers, setServers] = useState<McpServerInfo[]>([]);
  const [oauthStatuses, setOauthStatuses] = useState<OAuthStatus[]>([]);

  useEffect(() => {
    let cancelled = false;
    // Fast path — rows render as soon as this resolves (ms).
    listMcpServers()
      .then((list) => {
        if (!cancelled) setServers(list);
      })
      .catch((err) => {
        logger.error('[ConnectionsSection] listMcpServers failed:', err);
        if (!cancelled) setServers([]);
      });
    // Slow path — status pills hydrate independently, never gating the rows.
    listOAuthStatus()
      .then((oauth) => {
        if (!cancelled) setOauthStatuses(oauth);
      })
      .catch((err) => {
        logger.error('[ConnectionsSection] listOAuthStatus failed:', err);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const openStudioTools = () => {
    setActiveTab('tools');
    setViewMode('studio');
  };

  const statusFor = (name: string): OAuthStatus | null =>
    oauthStatuses.find((s) => s.server === name) ?? null;

  // Counting rules (plan §Item-1, pinned): disabled rows count in NEITHER
  // bucket; N = `connected` only; M = the four attention states. stdio,
  // `authenticating`, `unknown`, and pre-hydration rows count in neither.
  const active = servers.filter((s) => !s.disabled);
  const connectedCount = active.filter((s) => statusFor(s.name)?.status === 'connected').length;
  const attentionCount = active.filter((s) => {
    const st = statusFor(s.name);
    return st != null && ATTENTION_STATES.has(st.status);
  }).length;

  const studioButton = (
    <Button variant="secondary" onClick={openStudioTools} data-testid="open-studio-tools">
      Open Studio Tools
      <ArrowUpRight className="ml-1.5 h-4 w-4" />
    </Button>
  );

  return (
    <SettingsSectionHeader
      title="Connections"
      subtitle="External services Orion can reach. Connect, sign in, and configure in Studio → Tools."
      maxWidth={920}
    >
      {servers.length === 0 ? (
        <div
          className="flex flex-col items-start gap-4 rounded-card border border-orion-border-subtle bg-orion-surface p-6"
          data-testid="connections-empty"
        >
          <div>
            <div className="text-sm font-medium text-orion-fg">No connectors yet</div>
            <p className="text-xs text-orion-fg-muted">
              Browse connectors and sign in from Studio → Tools.
            </p>
          </div>
          {studioButton}
        </div>
      ) : (
        <>
          <div className="flex items-center justify-between mb-3.5">
            <span className="text-[12px] text-orion-fg-muted" data-testid="connections-summary">
              {connectedCount} connected
              {attentionCount > 0
                ? ` · ${attentionCount} need${attentionCount === 1 ? 's' : ''} attention`
                : ''}
            </span>
            {studioButton}
          </div>
          <div
            className="bg-orion-surface border border-orion-border rounded-card overflow-hidden"
            data-testid="connections-list"
          >
            {servers.map((server) => (
              <ConnectionRow key={server.name} server={server} status={statusFor(server.name)} />
            ))}
          </div>
        </>
      )}
    </SettingsSectionHeader>
  );
}
