'use client';

/**
 * PrivacyDataSection — Settings → Privacy & Data.
 *
 * Phase 1 scope (PLAN-settings-v3-completion §6 + §3 row 5): the runtime-true
 * promise card, ONE real telemetry toggle (existing `telemetry_opt_out` pref,
 * now genuinely opt-IN per decision #6 — the default flip + the chat.rs
 * forwarding fix ship with this page), and where-data-lives rows from real
 * vault paths.
 *
 * Deliberately NOT rendered (nothing backs them — never render an unwired
 * control): export-all-data, wipe-everything, delete-sessions/delete-telemetry
 * danger zone (no bulk-delete plumbing exists), sample-payload card (no
 * captured-event source), masking-level badge (MASK_LEVEL has no IPC).
 *
 * KEY SEMANTICS ARE INVERTED: the pref is `telemetry_opt_out` —
 * 'false' = telemetry ON (user opted in), 'true' or unset = OFF.
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import { useVaultStore } from '@/stores/vaultStore';
import { getPreference, setPreference, PREFERENCE_KEYS } from '@/lib/ipc/preferences';
import { revealInFinder } from '@/lib/ipc/filesystem';
import { retrySentryAfterOptIn } from '@/lib/sentry';
import { SettingsSectionHeader } from './SettingsSectionHeader';
import { logger } from '@/lib/logger';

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

function PathRow({
  label,
  description,
  path,
  testId,
}: {
  label: string;
  description: string;
  path: string;
  testId: string;
}) {
  const handleReveal = useCallback(async () => {
    try {
      await revealInFinder(path);
    } catch (err) {
      logger.error('[PrivacyDataSection] Failed to reveal path:', err);
    }
  }, [path]);

  return (
    <div
      className="flex items-center gap-4 px-5 py-[15px] border-t border-orion-border first:border-t-0"
      data-testid={testId}
    >
      <div className="flex-1 min-w-0">
        <div className="text-[13px] font-medium text-orion-fg mb-0.5">{label}</div>
        <div className="text-[11.5px] text-orion-fg-subtle leading-relaxed mb-1">{description}</div>
        <div className="text-[11px] text-orion-fg-muted tabular-nums truncate">{path}</div>
      </div>
      <button
        type="button"
        onClick={handleReveal}
        data-testid={`${testId}-reveal`}
        className="shrink-0 text-[11.5px] px-[11px] py-[5px] bg-orion-bg-secondary border border-orion-border rounded-6 text-orion-fg-subtle hover:text-orion-fg hover:border-orion-border-strong transition-colors cursor-pointer"
      >
        Reveal
      </button>
    </div>
  );
}

export function PrivacyDataSection() {
  const vaultPaths = useVaultStore((s) => s.paths);

  // INVERTED key: enabled = stored value === 'false'. Deterministic SSR
  // default is DISABLED (the opt-in default); the real value loads in the
  // mount effect (client-only reads in initializers cause hydration
  // mismatches).
  const [telemetryEnabled, setTelemetryEnabled] = useState(false);
  // A click before the mount-load resolves must win — the late load result
  // would otherwise clobber the user's choice.
  const interactedRef = useRef(false);

  useEffect(() => {
    getPreference(PREFERENCE_KEYS.TELEMETRY_OPT_OUT)
      .then((value) => {
        if (!interactedRef.current) {
          setTelemetryEnabled(value === 'false');
        }
      })
      .catch((err) => logger.error('[PrivacyDataSection] Failed to load telemetry_opt_out:', err));
  }, []);

  const toggleTelemetry = useCallback(async () => {
    interactedRef.current = true;
    const next = !telemetryEnabled;
    setTelemetryEnabled(next);
    try {
      // Explicit values only — an explicit row survives the opt-in default
      // flip for existing users (decision #6).
      await setPreference(PREFERENCE_KEYS.TELEMETRY_OPT_OUT, next ? 'false' : 'true');
      if (next) {
        // Opting IN starts interface crash reporting without a restart
        // (the SentryProvider poll terminates once opted out).
        retrySentryAfterOptIn().catch((err) =>
          logger.error('[PrivacyDataSection] Sentry re-init after opt-in failed:', err),
        );
      }
    } catch (err) {
      setTelemetryEnabled(!next);
      logger.error('[PrivacyDataSection] Failed to save telemetry_opt_out:', err);
    }
  }, [telemetryEnabled]);

  return (
    <SettingsSectionHeader
      categoryLabel="Personal"
      title="Privacy & Data"
      subtitle="What stays on this machine, what can leave it, and the one switch that controls it."
    >
      {/* ── Promise card (every sentence runtime-true) ── */}
      <div
        className="p-6 bg-orion-surface border border-orion-border rounded-card mb-9"
        data-testid="privacy-promise-card"
      >
        <div className="font-serif text-[18px] leading-[1.2] text-orion-fg mb-2">
          Private by default.
        </div>
        <div className="text-[12.5px] text-orion-fg-subtle leading-relaxed max-w-[520px]">
          Telemetry is opt-in. Unless you turn it on, no traces of your conversations leave this
          machine. When tracing is on, OAuth tokens and secrets are always scrubbed.
        </div>
      </div>

      {/* ── Telemetry ── */}
      <SectionHeading>Telemetry</SectionHeading>
      <div className="bg-orion-surface border border-orion-border rounded-card overflow-hidden mb-9">
        <div className="flex items-center gap-4 px-5 py-[15px]" data-testid="telemetry-row">
          <div className="flex-1 min-w-0">
            <div className="text-[13px] font-medium text-orion-fg mb-0.5">
              Share usage telemetry
            </div>
            <div className="text-[11.5px] text-orion-fg-subtle leading-relaxed">
              Anonymized traces of agent runs, used to improve quality. Applies to new queries
              immediately. Also gates the interface&apos;s crash reports — turning those off takes
              effect after a restart.
            </div>
          </div>
          <button
            type="button"
            onClick={toggleTelemetry}
            role="switch"
            aria-checked={telemetryEnabled}
            aria-label={`Usage telemetry: ${telemetryEnabled ? 'On' : 'Off'}. Click to change.`}
            data-testid="telemetry-toggle"
            className={`shrink-0 text-[11px] uppercase font-bold tracking-wider transition-colors cursor-pointer hover:opacity-80 ${
              telemetryEnabled ? 'text-orion-success' : 'text-orion-fg-muted'
            }`}
          >
            {telemetryEnabled ? 'On' : 'Off'}
          </button>
        </div>
      </div>

      {/* ── Where your data lives ── */}
      <SectionHeading>Where your data lives</SectionHeading>
      {vaultPaths ? (
        <div className="bg-orion-surface border border-orion-border rounded-card overflow-hidden">
          <PathRow
            label="Vault"
            description="Your projects, areas, resources, and memory. Plain files you own."
            path={vaultPaths.vaultRoot}
            testId="data-row-vault"
          />
          <PathRow
            label="Local database"
            description="Sessions, tasks, and settings. Never uploaded."
            path={vaultPaths.dbPath}
            testId="data-row-db"
          />
          <PathRow
            label="Agent sessions"
            description="Conversation transcripts from agent runs."
            path={vaultPaths.sdkSessionsDir}
            testId="data-row-sessions"
          />
        </div>
      ) : (
        <p className="text-[12.5px] text-orion-fg-muted" data-testid="data-rows-signed-out">
          Sign in to see where your data lives.
        </p>
      )}
    </SettingsSectionHeader>
  );
}
