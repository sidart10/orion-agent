'use client';

/**
 * AccountSection — Settings → Account (Local Profile).
 *
 * Manages local display name, timezone (read live by scheduled automations),
 * and local device / mobile sync settings.
 */

import { useState, useEffect, useCallback, useMemo } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { TimezonePicker } from './TimezonePicker';
import { useAuthStore } from '@/stores/authStore';
import { useVaultStore } from '@/stores/vaultStore';
import { getPreference, setPreference, PREFERENCE_KEYS } from '@/lib/ipc/preferences';
import { SettingsSectionHeader } from './SettingsSectionHeader';
import { DeviceSection } from './DeviceSection';
import { DeviceSyncSection } from './DeviceSyncSection';
import { Button } from '@/components/ui/button';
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

function Row({
  label,
  description,
  children,
  testId,
}: {
  label: string;
  description: React.ReactNode;
  children?: React.ReactNode;
  testId?: string;
}) {
  return (
    <div
      className="flex items-center gap-4 px-5 py-[15px] border-t border-orion-border first:border-t-0"
      data-testid={testId}
    >
      <div className="flex-1 min-w-0">
        <div className="text-[13px] font-medium text-orion-fg mb-0.5">{label}</div>
        <div className="text-[11.5px] text-orion-fg-subtle leading-relaxed">{description}</div>
      </div>
      {children && <div className="shrink-0">{children}</div>}
    </div>
  );
}

export function AccountSection() {
  const authUser = useAuthStore((s) => s.user);
  const vaultPaths = useVaultStore((s) => s.paths);

  const [savedDisplayName, setSavedDisplayName] = useState('');
  const [draftDisplayName, setDraftDisplayName] = useState('');
  const [savedTimezone, setSavedTimezone] = useState('');
  const [draftTimezone, setDraftTimezone] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [syncExpanded, setSyncExpanded] = useState(false);

  useEffect(() => {
    getPreference(PREFERENCE_KEYS.DISPLAY_NAME)
      .then((value) => {
        if (value) {
          setSavedDisplayName(value);
          setDraftDisplayName(value);
        }
      })
      .catch((err) => logger.error('[AccountSection] Failed to load display_name:', err));
    getPreference(PREFERENCE_KEYS.TIMEZONE)
      .then((value) => {
        if (value) {
          setSavedTimezone(value);
          setDraftTimezone(value);
        }
      })
      .catch((err) => logger.error('[AccountSection] Failed to load timezone:', err));
  }, []);

  const dirty = draftDisplayName.trim() !== savedDisplayName || draftTimezone !== savedTimezone;

  const handleSave = useCallback(async () => {
    setSaving(true);
    setSaveError(null);
    try {
      const trimmedName = draftDisplayName.trim();
      if (trimmedName !== savedDisplayName) {
        await setPreference(PREFERENCE_KEYS.DISPLAY_NAME, trimmedName);
        setSavedDisplayName(trimmedName);
      }
      setDraftDisplayName(trimmedName);
      if (draftTimezone !== savedTimezone) {
        await setPreference(PREFERENCE_KEYS.TIMEZONE, draftTimezone);
        setSavedTimezone(draftTimezone);
      }
    } catch (err) {
      logger.error('[AccountSection] Failed to save account preferences:', err);
      setSaveError("Couldn't save. Check the app is running normally and try again.");
    } finally {
      setSaving(false);
    }
  }, [draftDisplayName, draftTimezone, savedDisplayName, savedTimezone]);

  const handleDiscard = useCallback(() => {
    setDraftDisplayName(savedDisplayName);
    setDraftTimezone(savedTimezone);
    setSaveError(null);
  }, [savedDisplayName, savedTimezone]);

  const profileName = draftDisplayName || authUser?.displayName || 'Local Profile';
  const initials = useMemo(() => {
    const source = (draftDisplayName || authUser?.displayName || 'O').trim();
    const parts = source.split(/[\s@._-]+/).filter(Boolean);
    return (
      parts
        .slice(0, 2)
        .map((p) => p[0])
        .join('')
        .toUpperCase() || 'O'
    );
  }, [draftDisplayName, authUser?.displayName]);

  return (
    <SettingsSectionHeader
      categoryLabel="Personal"
      title="Account"
      subtitle="Your local profile, timezone, and devices."
    >
      {/* ── Profile ── */}
      <div
        className="flex items-center gap-5 p-6 bg-orion-surface border border-orion-border rounded-card mb-9"
        data-testid="account-profile-card"
      >
        <div className="w-16 h-16 shrink-0 flex items-center justify-center rounded-dot bg-orion-bg-tertiary border border-orion-border font-serif text-[22px] text-orion-fg-muted">
          {initials}
        </div>
        <div className="flex-1 min-w-0">
          <div className="font-serif text-[22px] leading-[1.2] text-orion-fg mb-0.5 truncate">
            {profileName}
          </div>
          <div className="text-[12.5px] text-orion-fg-subtle truncate">
            Local-first workspace — all data stays on this device
          </div>
        </div>
        <span className="shrink-0 text-[10px] font-semibold uppercase tracking-[0.04em] px-[9px] py-[3px] rounded-pill bg-orion-gold/[0.12] text-orion-gold border border-orion-gold/30">
          Local
        </span>
      </div>

      {/* ── Personal info ── */}
      <SectionHeading>Personal info</SectionHeading>
      <div className="bg-orion-surface border border-orion-border rounded-card overflow-hidden mb-9">
        <Row label="Display name" description="Orion addresses you by this name in conversation.">
          <input
            type="text"
            value={draftDisplayName}
            onChange={(e) => setDraftDisplayName(e.target.value)}
            placeholder="How should Orion address you?"
            data-testid="display-name-input"
            className="w-[240px] bg-orion-bg-secondary border border-orion-border rounded-6 px-3 py-[7px] text-[12.5px] text-orion-fg placeholder:text-orion-fg-muted/50 focus:border-orion-gold focus:outline-hidden transition-colors"
          />
        </Row>
        <Row
          label="Timezone"
          description="Used by scheduled automations without their own timezone. Existing schedules pick up a change at their next run or app restart."
        >
          <TimezonePicker value={draftTimezone} onChange={setDraftTimezone} />
        </Row>
      </div>

      {/* ── Devices ── */}
      <SectionHeading>Devices</SectionHeading>
      {vaultPaths?.vaultRoot && (
        <p className="text-[11px] text-orion-fg-muted mb-3 truncate">
          Vault on this device: <span className="tabular-nums">{vaultPaths.vaultRoot}</span>
        </p>
      )}
      <div
        className="bg-orion-surface border border-orion-border rounded-card overflow-hidden mb-9 px-5 py-[15px]"
        data-testid="devices-block"
      >
        <DeviceSection />
        <div className="border-t border-orion-border mt-4 pt-4">
          <button
            onClick={() => setSyncExpanded(!syncExpanded)}
            className="flex items-center gap-2 text-[10px] uppercase tracking-wider font-semibold text-orion-fg-faint hover:text-orion-gold transition-colors duration-200"
            data-testid="mobile-sync-toggle"
          >
            {syncExpanded ? (
              <ChevronDown className="w-3 h-3" />
            ) : (
              <ChevronRight className="w-3 h-3" />
            )}
            Mobile Sync
          </button>
          {syncExpanded && (
            <div className="mt-4">
              <DeviceSyncSection />
            </div>
          )}
        </div>
      </div>

      {/* ── Sticky save bar (only when dirty) ── */}
      {dirty && (
        <div
          className="sticky bottom-0 z-10 -mx-2 mt-6 flex items-center gap-3 bg-orion-surface/95 px-4 py-3 shadow-[0_-8px_24px_rgba(0,0,0,0.18)] backdrop-blur-sm"
          data-testid="account-save-bar"
        >
          <span className="inline-flex items-center gap-2 text-[12px] text-orion-fg-muted">
            <span className="rounded-dot h-1.5 w-1.5 bg-orion-gold" />
            You have unsaved changes
          </span>
          {saveError && (
            <span className="text-[12px] text-orion-error" data-testid="account-save-error">
              {saveError}
            </span>
          )}
          <span className="flex-1" />
          <Button variant="tertiary" size="sm" onClick={handleDiscard} disabled={saving}>
            Discard
          </Button>
          <Button variant="default" size="sm" onClick={handleSave} disabled={saving}>
            {saving ? 'Saving…' : 'Save changes'}
          </Button>
        </div>
      )}
    </SettingsSectionHeader>
  );
}
