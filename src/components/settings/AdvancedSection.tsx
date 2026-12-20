'use client';

/**
 * AdvancedSection — Settings → Advanced.
 *
 * Phase 1 (PLAN-settings-v3-completion §6): the real Advanced content —
 * the MCP servers list (config-truth from `.mcp.json` + OAuth status pills)
 * and the reset-preferences switch. The Devices block lives on Account.
 *
 * Deliberately NOT rendered (nothing backs them — never render an unwired
 * control): a sidecar-log row (NO sidecar log file exists on disk; stderr is
 * piped to eprintln!), debug/verbose toggles (no consumer).
 *
 * Data pattern mirrors useTools.ts split-state: `listMcpServers()` is a
 * milliseconds-fast disk read and renders rows immediately;
 * `listOAuthStatus()` can take 10s+ on a cold sidecar, so status pills
 * hydrate independently and never gate the rows. `list_oauth_status` only
 * returns rows for OAuth-eligible (remote) servers — stdio servers get NO
 * status row and show a neutral "local" label (config-truth: serverType
 * 'stdio' = local process — not a health claim).
 */

import { useCallback, useEffect, useState } from 'react';

import {
  listMcpServers,
  listOAuthStatus,
  type McpServerInfo,
  type OAuthStatus,
} from '@/lib/ipc/mcp';
import { resetAllPreferences } from '@/lib/ipc/preferences';
import { SettingsSectionHeader } from './SettingsSectionHeader';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { logger } from '@/lib/logger';
import {
  queryPathGrants,
  queryToolAccessRules,
  revokePathGrant,
  revokeToolAccessRule,
  saveToolAccessBlock,
  type PathAccessGrant,
  type ToolAccessRule,
} from '@/lib/ipc/permission';
import { useChatSettingsStore } from '@/stores/chatSettingsStore';
import { getAccessPolicyRollout, type AccessPolicyRollout } from '@/lib/ipc/access-policy';

const ACCESS_RULE_PAGE_SIZE = 20;

function formatUpdatedAt(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function SectionHeading({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-baseline gap-3 mb-3.5">
      <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-orion-fg-subtle">
        {children}
      </span>
      <span className="flex-1 h-px bg-orion-border" />
    </div>
  );
}

/** Status-pill color per OAuth/health state (verbatim from Rust — free-form). */
function statusPillClass(status: OAuthStatus['status']): string {
  if (status === 'connected') return 'text-orion-success';
  if (status === 'needs_auth' || status === 'error' || status === 'unreachable') {
    return 'text-orion-error';
  }
  return 'text-orion-fg-muted';
}

function McpServerRow({
  server,
  status,
}: {
  server: McpServerInfo;
  /** Matching OAuth status row, or `null` (stdio servers never get one). */
  status: OAuthStatus | null;
}) {
  const target = server.url ?? server.command ?? '';
  return (
    <div
      className="flex items-center gap-4 px-5 py-[15px] border-t border-orion-border first:border-t-0"
      data-testid={`mcp-server-row-${server.name}`}
    >
      <div className="flex-1 min-w-0">
        <div className="text-[13px] font-medium text-orion-fg mb-0.5">{server.name}</div>
        <div className="text-[11px] text-orion-fg-muted truncate">
          {server.serverType}
          {target ? ` · ${target}` : ''}
        </div>
      </div>
      {server.disabled ? (
        <span
          data-testid={`mcp-status-${server.name}`}
          className="shrink-0 text-[11px] uppercase font-bold tracking-wider text-orion-fg-muted"
        >
          Paused
        </span>
      ) : status ? (
        <span
          data-testid={`mcp-status-${server.name}`}
          className={`shrink-0 text-[11px] uppercase font-bold tracking-wider ${statusPillClass(status.status)}`}
        >
          {status.status.replace(/_/g, ' ')}
        </span>
      ) : server.serverType === 'stdio' ? (
        <span className="shrink-0 text-[11px] uppercase font-bold tracking-wider text-orion-fg-muted">
          Local
        </span>
      ) : null}
    </div>
  );
}

export function AdvancedSection() {
  // #587 Phase B: the requested profile (the legacy `accessMode` field is a
  // frozen sandboxed sentinel for N-1 binaries).
  const accessMode = useChatSettingsStore((state) => state.requestedAccessMode);
  const [accessPolicyRollout, setAccessPolicyRollout] = useState<AccessPolicyRollout | null>(null);
  const [supportCopied, setSupportCopied] = useState(false);
  const [servers, setServers] = useState<McpServerInfo[]>([]);
  const [oauthStatuses, setOauthStatuses] = useState<OAuthStatus[]>([]);
  const [accessRules, setAccessRules] = useState<ToolAccessRule[]>([]);
  const [accessRuleTotal, setAccessRuleTotal] = useState(0);
  const [allAccessRuleTotal, setAllAccessRuleTotal] = useState(0);
  const [accessRuleFilter, setAccessRuleFilter] = useState('');
  const [accessRuleDecision, setAccessRuleDecision] = useState<'' | 'allow' | 'block'>('');
  const [accessRuleOffset, setAccessRuleOffset] = useState(0);
  const [accessRuleLoading, setAccessRuleLoading] = useState(false);
  const [accessRuleError, setAccessRuleError] = useState<string | null>(null);
  // #587 Phase C2 (D2): durable, operation-bound file/folder grants.
  const [pathGrants, setPathGrants] = useState<PathAccessGrant[]>([]);
  const [pathGrantTotal, setPathGrantTotal] = useState(0);
  const [pathGrantFilter, setPathGrantFilter] = useState('');
  const [pathGrantOffset, setPathGrantOffset] = useState(0);
  const [pathGrantLoading, setPathGrantLoading] = useState(false);
  const [pathGrantError, setPathGrantError] = useState<string | null>(null);
  const [blockDialogOpen, setBlockDialogOpen] = useState(false);
  const [editingRuleId, setEditingRuleId] = useState<number | undefined>();
  const [blockToolKey, setBlockToolKey] = useState('');
  const [blockScopeKind, setBlockScopeKind] = useState<'global' | 'project'>('global');
  const [blockProjectPath, setBlockProjectPath] = useState('');
  const [blockSaving, setBlockSaving] = useState(false);
  const [blockError, setBlockError] = useState<string | null>(null);
  // Mirrors useTools.ts split-state: rows render from the fast disk read;
  // pills hydrate when (if) the slow OAuth snapshot arrives.
  const [, setOauthHydrated] = useState(false);

  const [confirmOpen, setConfirmOpen] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    // Fast path — server rows render as soon as this resolves (ms).
    listMcpServers()
      .then((list) => {
        if (!cancelled) setServers(list);
      })
      .catch((err) => {
        logger.error('[AdvancedSection] listMcpServers failed:', err);
        if (!cancelled) setServers([]);
      });
    // Slow path — status pills hydrate independently, never gating the rows.
    listOAuthStatus()
      .then((oauth) => {
        if (cancelled) return;
        setOauthStatuses(oauth);
        setOauthHydrated(true);
      })
      .catch((err) => {
        // Keep last-known statuses; mark hydrated so nothing spins forever.
        logger.error('[AdvancedSection] listOAuthStatus failed:', err);
        if (!cancelled) setOauthHydrated(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    getAccessPolicyRollout()
      .then((state) => {
        if (!cancelled) setAccessPolicyRollout(state);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const effectiveAccessMode =
    accessMode === 'unrestricted' && accessPolicyRollout &&
    (!accessPolicyRollout.enabled || accessPolicyRollout.forceSandboxed)
      ? 'sandboxed'
      : accessMode;

  const copySupportSnapshot = useCallback(async () => {
    const snapshot = {
      requestedAccessMode: accessMode,
      effectiveAccessMode,
      policyRevision: accessPolicyRollout?.revision ?? null,
      rolloutEnabled: accessPolicyRollout?.enabled ?? null,
      forceSandboxed: accessPolicyRollout?.forceSandboxed ?? null,
      savedRuleCount: allAccessRuleTotal,
    };
    await navigator.clipboard.writeText(JSON.stringify(snapshot, null, 2));
    setSupportCopied(true);
  }, [accessMode, accessPolicyRollout, allAccessRuleTotal, effectiveAccessMode]);

  const loadAccessRules = useCallback(async () => {
    setAccessRuleLoading(true);
    setAccessRuleError(null);
    try {
      const page = await queryToolAccessRules({
        filter: accessRuleFilter.trim() || undefined,
        decision: accessRuleDecision || undefined,
        limit: ACCESS_RULE_PAGE_SIZE,
        offset: accessRuleOffset,
      });
      setAccessRules(page.items);
      setAccessRuleTotal(page.total);
      if (!accessRuleFilter.trim() && !accessRuleDecision) setAllAccessRuleTotal(page.total);
      if (page.total > 0 && accessRuleOffset >= page.total) {
        setAccessRuleOffset(Math.max(0, Math.floor((page.total - 1) / ACCESS_RULE_PAGE_SIZE) * ACCESS_RULE_PAGE_SIZE));
      }
    } catch (err) {
      logger.error('[AdvancedSection] queryToolAccessRules failed:', err);
      setAccessRuleError(err instanceof Error ? err.message : 'Could not load access rules.');
    } finally {
      setAccessRuleLoading(false);
    }
  }, [accessRuleDecision, accessRuleFilter, accessRuleOffset]);

  useEffect(() => {
    void loadAccessRules();
  }, [loadAccessRules]);

  const handleRevokeRule = useCallback(
    async (id: number) => {
      try {
        if (await revokeToolAccessRule(id)) {
          await loadAccessRules();
        }
      } catch (err) {
        logger.error('[AdvancedSection] revokeToolAccessRule failed:', err);
      }
    },
    [loadAccessRules],
  );

  const loadPathGrants = useCallback(async () => {
    setPathGrantLoading(true);
    setPathGrantError(null);
    try {
      const page = await queryPathGrants({
        filter: pathGrantFilter.trim() || undefined,
        limit: ACCESS_RULE_PAGE_SIZE,
        offset: pathGrantOffset,
      });
      setPathGrants(page.items);
      setPathGrantTotal(page.total);
      // A revoke on the last page can leave the offset past the end; snap
      // back to the last real page so the remaining grants stay visible.
      if (page.total > 0 && pathGrantOffset >= page.total) {
        setPathGrantOffset(Math.max(0, Math.floor((page.total - 1) / ACCESS_RULE_PAGE_SIZE) * ACCESS_RULE_PAGE_SIZE));
      }
    } catch (err) {
      logger.error('[AdvancedSection] queryPathGrants failed:', err);
      setPathGrantError(err instanceof Error ? err.message : 'Could not load file access grants.');
    } finally {
      setPathGrantLoading(false);
    }
  }, [pathGrantFilter, pathGrantOffset]);

  useEffect(() => {
    void loadPathGrants();
  }, [loadPathGrants]);

  const handleRevokeGrant = useCallback(
    async (id: number) => {
      try {
        if (await revokePathGrant(id)) {
          await loadPathGrants();
        }
      } catch (err) {
        logger.error('[AdvancedSection] revokePathGrant failed:', err);
      }
    },
    [loadPathGrants],
  );

  const openBlockDialog = useCallback((rule?: ToolAccessRule) => {
    setEditingRuleId(rule?.id);
    setBlockToolKey(rule?.toolKey ?? '');
    setBlockScopeKind(rule?.scopeKind ?? 'global');
    setBlockProjectPath(rule?.scopeKind === 'project' ? rule.projectPath : '');
    setBlockError(null);
    setBlockDialogOpen(true);
  }, []);

  const handleSaveBlock = useCallback(async () => {
    const canonical =
      /^(builtin::[A-Za-z][A-Za-z0-9_.:-]*|mcp__[A-Za-z0-9][A-Za-z0-9_.-]*__[A-Za-z0-9][A-Za-z0-9_.:-]*)$/;
    if (!canonical.test(blockToolKey)) {
      setBlockError('Use a canonical tool key such as builtin::Bash or mcp__github__create_issue.');
      return;
    }
    if (blockScopeKind === 'project') {
      const projectPath = blockProjectPath.trim();
      if (!projectPath || !(projectPath.startsWith('/') || /^[A-Za-z]:[\\/]/.test(projectPath))) {
        setBlockError('Project scope requires an exact absolute project path.');
        return;
      }
    }
    setBlockSaving(true);
    setBlockError(null);
    try {
      await saveToolAccessBlock({
        id: editingRuleId,
        toolKey: blockToolKey,
        scopeKind: blockScopeKind,
        projectPath: blockScopeKind === 'project' ? blockProjectPath.trim() : undefined,
      });
      setBlockDialogOpen(false);
      await loadAccessRules();
    } catch (err) {
      logger.error('[AdvancedSection] saveToolAccessBlock failed:', err);
      setBlockError(err instanceof Error ? err.message : 'Could not save access block.');
    } finally {
      setBlockSaving(false);
    }
  }, [blockProjectPath, blockScopeKind, blockToolKey, editingRuleId, loadAccessRules]);

  const handleReset = useCallback(async () => {
    setResetting(true);
    setResetError(null);
    try {
      await resetAllPreferences();
      // Mounted settings components cache prefs — a reload is the honest
      // refresh (everything re-reads defaults).
      window.location.reload();
    } catch (err) {
      logger.error('[AdvancedSection] resetAllPreferences failed:', err);
      setResetError(
        err instanceof Error ? err.message : 'Could not reset preferences. Please try again.',
      );
      setResetting(false);
    }
  }, []);

  return (
    <SettingsSectionHeader
      categoryLabel="Account"
      title="Advanced"
      subtitle="MCP servers, and the reset switch."
    >
      {/* ── MCP servers ── */}
      <SectionHeading>MCP servers</SectionHeading>
      <div
        className="bg-orion-surface border border-orion-border rounded-card overflow-hidden mb-9"
        data-testid="mcp-server-list"
      >
        {servers.length === 0 ? (
          <p className="px-5 py-[15px] text-[12.5px] text-orion-fg-muted">
            No MCP servers configured.
          </p>
        ) : (
          servers.map((server) => (
            <McpServerRow
              key={server.name}
              server={server}
              status={oauthStatuses.find((s) => s.server === server.name) ?? null}
            />
          ))
        )}
      </div>

      <SectionHeading>Access rules</SectionHeading>
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <Input
          data-testid="access-rule-filter"
          value={accessRuleFilter}
          maxLength={256}
          onChange={(event) => {
            setAccessRuleFilter(event.target.value);
            setAccessRuleOffset(0);
          }}
          placeholder="Filter tool or project"
          className="min-w-[220px] flex-1"
        />
        <select
          aria-label="Filter access rules by decision"
          value={accessRuleDecision}
          onChange={(event) => {
            setAccessRuleDecision(event.target.value as '' | 'allow' | 'block');
            setAccessRuleOffset(0);
          }}
          className="h-11 border border-orion-border bg-orion-surface px-3 text-[12px] text-orion-fg"
        >
          <option value="">All decisions</option>
          <option value="allow">Allow</option>
          <option value="block">Block</option>
        </select>
        <Button size="sm" onClick={() => openBlockDialog()} data-testid="add-access-block">
          Add block
        </Button>
      </div>
      <p
        className="mb-3 text-[11px] text-orion-fg-muted"
        data-testid="access-policy-support-summary"
      >
        Requested mode: {accessMode === 'unrestricted' ? 'Unrestricted' : 'Sandboxed'} · Effective
        mode: {effectiveAccessMode === 'unrestricted' ? 'Unrestricted' : 'Sandboxed'} · Policy
        revision: {accessPolicyRollout?.revision ?? 'unavailable'} · Saved rules: {allAccessRuleTotal}.
        This privacy-safe summary excludes tool names and project paths.
      </p>
      <Button
        variant="tertiary"
        size="sm"
        className="mb-3"
        onClick={() => void copySupportSnapshot()}
        data-testid="copy-access-policy-support"
      >
        {supportCopied ? 'Copied support snapshot' : 'Copy support snapshot'}
      </Button>
      <div
        className="bg-orion-surface border border-orion-border rounded-card overflow-hidden mb-9"
        data-testid="tool-access-rules"
      >
        {accessRuleError ? (
          <p className="px-5 py-[15px] text-[12.5px] text-orion-error">{accessRuleError}</p>
        ) : accessRuleLoading && accessRules.length === 0 ? (
          <p className="px-5 py-[15px] text-[12.5px] text-orion-fg-muted">Loading access rules…</p>
        ) : accessRules.length === 0 ? (
          <p className="px-5 py-[15px] text-[12.5px] text-orion-fg-muted">No saved access rules.</p>
        ) : (
          accessRules.map((rule) => (
            <div
              key={rule.id}
              className="flex items-center gap-4 px-5 py-[15px] border-t border-orion-border first:border-t-0"
            >
              <div className="flex-1 min-w-0">
                <div className="text-[13px] font-medium text-orion-fg truncate">{rule.toolKey}</div>
                <div className="text-[11px] text-orion-fg-muted truncate">
                  {rule.decision} · {rule.scopeKind === 'global' ? 'everywhere' : rule.projectPath}{' '}
                  · {rule.state} · {rule.source ?? 'migrated'} · Updated {formatUpdatedAt(rule.updatedAt)}
                </div>
              </div>
              {rule.decision === 'block' && (
                <Button variant="tertiary" size="sm" onClick={() => openBlockDialog(rule)}>
                  Edit
                </Button>
              )}
              <Button variant="tertiary" size="sm" onClick={() => void handleRevokeRule(rule.id)}>
                Revoke
              </Button>
            </div>
          ))
        )}
      </div>
      {accessRuleTotal > ACCESS_RULE_PAGE_SIZE && (
        <div className="flex items-center justify-end gap-2 -mt-6 mb-9">
          <Button
            variant="tertiary"
            size="sm"
            disabled={accessRuleOffset === 0}
            onClick={() =>
              setAccessRuleOffset((value) => Math.max(0, value - ACCESS_RULE_PAGE_SIZE))
            }
          >
            Previous
          </Button>
          <span className="text-[11px] text-orion-fg-muted">
            {accessRuleOffset + 1}–
            {Math.min(accessRuleOffset + ACCESS_RULE_PAGE_SIZE, accessRuleTotal)} of{' '}
            {accessRuleTotal}
          </span>
          <Button
            variant="tertiary"
            size="sm"
            disabled={accessRuleOffset + ACCESS_RULE_PAGE_SIZE >= accessRuleTotal}
            onClick={() => setAccessRuleOffset((value) => value + ACCESS_RULE_PAGE_SIZE)}
          >
            Next
          </Button>
        </div>
      )}

      {/* ── File & folder access (#587 Phase C2, D2) ── */}
      <SectionHeading>File and folder access</SectionHeading>
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <Input
          data-testid="path-grant-filter"
          value={pathGrantFilter}
          maxLength={256}
          onChange={(event) => {
            setPathGrantFilter(event.target.value);
            setPathGrantOffset(0);
          }}
          placeholder="Filter by path"
          className="min-w-[220px] flex-1"
        />
      </div>
      <p className="mb-3 text-[11px] text-orion-fg-muted">
        Files and folders you approved with &ldquo;Always allow&rdquo; from a chat prompt. Each grant
        covers exactly one operation on one file or folder, in one project or everywhere. Revoking
        one means Orion asks again next time.
      </p>
      <div
        className="bg-orion-surface border border-orion-border rounded-card overflow-hidden mb-9"
        data-testid="path-access-grants"
      >
        {pathGrantError ? (
          <p className="px-5 py-[15px] text-[12.5px] text-orion-error">{pathGrantError}</p>
        ) : pathGrantLoading && pathGrants.length === 0 ? (
          <p className="px-5 py-[15px] text-[12.5px] text-orion-fg-muted">Loading file access…</p>
        ) : pathGrants.length === 0 ? (
          <p className="px-5 py-[15px] text-[12.5px] text-orion-fg-muted">
            No saved file or folder access.
          </p>
        ) : (
          pathGrants.map((grant) => (
            <div
              key={grant.id}
              data-testid={`path-access-grant-${grant.id}`}
              className="flex items-center gap-4 px-5 py-[15px] border-t border-orion-border first:border-t-0"
            >
              <div className="flex-1 min-w-0">
                <div className="text-[13px] font-medium text-orion-fg truncate" title={grant.resourcePath}>
                  {grant.resourcePath}
                  {grant.kind === 'directory' ? (grant.recursive ? '/**' : '/*') : ''}
                </div>
                <div className="text-[11px] text-orion-fg-muted truncate">
                  {grant.capability} · {grant.kind}
                  {' · '}
                  {grant.scopeKind === 'global' ? 'everywhere' : grant.projectPath} · {grant.state} ·{' '}
                  Updated {formatUpdatedAt(grant.updatedAt)}
                </div>
              </div>
              <Button
                variant="tertiary"
                size="sm"
                data-testid={`revoke-path-grant-${grant.id}`}
                onClick={() => void handleRevokeGrant(grant.id)}
              >
                Revoke
              </Button>
            </div>
          ))
        )}
      </div>
      {pathGrantTotal > ACCESS_RULE_PAGE_SIZE && (
        <div className="flex items-center justify-end gap-2 -mt-6 mb-9">
          <Button
            variant="tertiary"
            size="sm"
            disabled={pathGrantOffset === 0}
            onClick={() =>
              setPathGrantOffset((value) => Math.max(0, value - ACCESS_RULE_PAGE_SIZE))
            }
          >
            Previous
          </Button>
          <span className="text-[11px] text-orion-fg-muted">
            {pathGrantOffset + 1}–{Math.min(pathGrantOffset + ACCESS_RULE_PAGE_SIZE, pathGrantTotal)}{' '}
            of {pathGrantTotal}
          </span>
          <Button
            variant="tertiary"
            size="sm"
            disabled={pathGrantOffset + ACCESS_RULE_PAGE_SIZE >= pathGrantTotal}
            onClick={() => setPathGrantOffset((value) => value + ACCESS_RULE_PAGE_SIZE)}
          >
            Next
          </Button>
        </div>
      )}

      {/* ── Reset ── */}
      <SectionHeading>Reset</SectionHeading>
      <div className="bg-orion-surface border border-orion-border rounded-card overflow-hidden">
        <div className="flex items-center gap-4 px-5 py-[15px]" data-testid="reset-prefs-row">
          <div className="flex-1 min-w-0">
            <div className="text-[13px] font-medium text-orion-fg mb-0.5">Reset preferences</div>
            <div className="text-[11.5px] text-orion-fg-subtle leading-relaxed">
              Every preference returns to its default — model choices, telemetry, timezone, display
              name, and capability modes. Permission grants, theme, connections, keys, and your
              Terms acceptance are untouched. Takes effect immediately; background schedules pick up
              defaults at their next run.
            </div>
          </div>
          <Button
            variant="destructive"
            size="sm"
            data-testid="reset-prefs-button"
            onClick={() => {
              setResetError(null);
              setConfirmOpen(true);
            }}
          >
            Reset…
          </Button>
        </div>
      </div>

      <Dialog open={confirmOpen} onOpenChange={(v) => !resetting && setConfirmOpen(v)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Reset preferences</DialogTitle>
            <DialogDescription>
              Every preference goes back to its default. This cannot be undone.
            </DialogDescription>
          </DialogHeader>
          {resetError && (
            <p className="text-xs text-orion-error" data-testid="reset-prefs-error">
              {resetError}
            </p>
          )}
          <DialogFooter className="gap-2 sm:gap-0">
            <Button
              variant="tertiary"
              size="sm"
              onClick={() => setConfirmOpen(false)}
              disabled={resetting}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              size="sm"
              data-testid="reset-prefs-confirm"
              onClick={handleReset}
              disabled={resetting}
            >
              {resetting ? 'Resetting…' : 'Reset'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={blockDialogOpen}
        onOpenChange={(open) => !blockSaving && setBlockDialogOpen(open)}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{editingRuleId ? 'Edit access block' : 'Add access block'}</DialogTitle>
            <DialogDescription>
              Blocks override access mode and saved allows for this exact tool and scope.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <Input
              data-testid="access-block-tool-key"
              value={blockToolKey}
              onChange={(event) => setBlockToolKey(event.target.value)}
              placeholder="builtin::Bash"
              fullWidth
            />
            <select
              aria-label="Access block scope"
              value={blockScopeKind}
              onChange={(event) => setBlockScopeKind(event.target.value as 'global' | 'project')}
              className="h-11 w-full border border-orion-border bg-orion-surface px-3 text-[12px] text-orion-fg"
            >
              <option value="global">Everywhere</option>
              <option value="project">One project</option>
            </select>
            {blockScopeKind === 'project' && (
              <Input
                data-testid="access-block-project-path"
                value={blockProjectPath}
                onChange={(event) => setBlockProjectPath(event.target.value)}
                placeholder="/absolute/project/path"
                fullWidth
              />
            )}
            {blockError && (
              <p className="text-xs text-orion-error" data-testid="access-block-error">
                {blockError}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button
              variant="tertiary"
              size="sm"
              disabled={blockSaving}
              onClick={() => setBlockDialogOpen(false)}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              size="sm"
              disabled={blockSaving}
              data-testid="save-access-block"
              onClick={() => void handleSaveBlock()}
            >
              {blockSaving ? 'Saving…' : 'Save block'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </SettingsSectionHeader>
  );
}
