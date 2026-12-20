'use client';

/**
 * DataSection — Settings → Data v1 (scoped to what's real).
 *
 * v1 renders ONLY what pure FS reads back: the vault card (path, total size,
 * file count) and a composition bar of the top-level buckets (PARA
 * cornerstones + .orion). Backup / restore / export are a Phase 3 snapshot
 * subsystem — deliberately NOT rendered here (never an unwired control).
 */

import { useEffect, useState } from 'react';
import { Loader2, Folder } from 'lucide-react';
import { getVaultStats, type VaultStats } from '@/lib/ipc/vault';
import { SettingsSectionHeader } from './SettingsSectionHeader';
import { logger } from '@/lib/logger';

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

// Bucket accents — one gold (Projects), rest muted/status tokens.
const BUCKET_COLOR: Record<string, string> = {
  Projects: 'bg-orion-gold',
  Areas: 'bg-orion-info',
  Resources: 'bg-orion-success',
  Inbox: 'bg-orion-warning',
  Archive: 'bg-orion-fg-faint',
  '.orion': 'bg-orion-fg-subtle',
};

const BUCKET_LABEL: Record<string, string> = {
  '.orion': 'Orion data',
};

const DATA_SUBTITLE =
  'Where your vault lives and what it holds. Everything here is plain files on your disk.';

export function DataSection() {
  const [stats, setStats] = useState<VaultStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const result = await getVaultStats();
        if (!cancelled) setStats(result);
      } catch (err) {
        logger.warn('[DataSection] vault stats failed:', err);
        if (!cancelled) setError('Could not read the vault.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, []);

  if (loading) {
    return (
      <SettingsSectionHeader title="Data" subtitle={DATA_SUBTITLE}>
        <div className="flex items-center justify-center py-24 text-orion-fg-subtle">
          <Loader2 className="w-5 h-5 animate-spin" />
        </div>
      </SettingsSectionHeader>
    );
  }

  if (error || !stats) {
    return (
      <SettingsSectionHeader title="Data" subtitle={DATA_SUBTITLE}>
        <div
          data-testid="data-vault-unavailable"
          className="rounded-card border border-orion-border bg-orion-bg-secondary px-5 py-5 text-[12.5px] text-orion-fg-muted"
        >
          {error ?? 'Sign in to see your vault.'}
        </div>
      </SettingsSectionHeader>
    );
  }

  const shownBuckets = stats.buckets.filter((b) => b.bytes > 0);
  const hasContent = stats.totalBytes > 0;

  return (
    <SettingsSectionHeader title="Data" subtitle={DATA_SUBTITLE}>
      {/* Vault card */}
      <div
        data-testid="data-vault-card"
        className="rounded-card border border-orion-border bg-orion-bg-secondary px-5 py-5"
      >
        <div className="flex items-start gap-3.5">
          <span className="w-9 h-9 shrink-0 flex items-center justify-center rounded-6 bg-orion-bg-tertiary border border-orion-border text-orion-fg-muted">
            <Folder className="w-[18px] h-[18px]" strokeWidth={1.5} />
          </span>
          <div className="flex-1 min-w-0">
            <div className="text-[13px] font-medium text-orion-fg mb-0.5">Your vault</div>
            <div
              className="text-[11.5px] text-orion-fg-subtle break-all"
              data-testid="data-vault-path"
            >
              {stats.vaultRoot}
            </div>
          </div>
          <div className="text-right shrink-0">
            <div
              className="text-[15px] font-medium text-orion-fg tabular-nums"
              data-testid="data-vault-size"
            >
              {formatBytes(stats.totalBytes)}
            </div>
            <div className="text-[11px] text-orion-fg-subtle tabular-nums">
              {stats.totalFiles.toLocaleString()} files
            </div>
          </div>
        </div>

        {/* Composition bar */}
        {hasContent ? (
          <>
            <div
              className="flex h-2.5 mt-5 rounded-2 overflow-hidden bg-orion-bg-tertiary"
              data-testid="data-composition-bar"
              role="img"
              aria-label={`Vault composition: ${shownBuckets
                .map((b) => `${BUCKET_LABEL[b.name] ?? b.name} ${formatBytes(b.bytes)}`)
                .join(', ')}`}
            >
              {shownBuckets.map((bucket) => (
                <span
                  key={bucket.name}
                  data-testid={`data-composition-seg-${bucket.name}`}
                  className={`h-full ${BUCKET_COLOR[bucket.name] ?? 'bg-orion-fg-faint'}`}
                  style={{
                    width: `${Math.max((bucket.bytes / stats.totalBytes) * 100, 0.75)}%`,
                  }}
                />
              ))}
            </div>
            <div className="flex flex-wrap gap-x-5 gap-y-2 mt-3.5">
              {shownBuckets.map((bucket) => (
                <span
                  key={bucket.name}
                  className="inline-flex items-center gap-1.5 text-[11px] text-orion-fg-subtle"
                >
                  <span
                    className={`w-2 h-2 rounded-dot ${BUCKET_COLOR[bucket.name] ?? 'bg-orion-fg-faint'}`}
                  />
                  {BUCKET_LABEL[bucket.name] ?? bucket.name}
                  <span className="text-orion-fg-faint tabular-nums">
                    {formatBytes(bucket.bytes)}
                  </span>
                </span>
              ))}
            </div>
          </>
        ) : (
          <p className="mt-5 text-[12px] text-orion-fg-muted" data-testid="data-vault-empty">
            Your vault is empty so far — captured notes, projects and resources will show up here.
          </p>
        )}
      </div>
    </SettingsSectionHeader>
  );
}
