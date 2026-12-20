'use client';

import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui';
import { ToggleSwitch } from '@/components/ui/toggle-switch';
import { PREFERENCE_KEYS, setPreference } from '@/lib/ipc/preferences';
import { credentialsListStatus, type ProviderStatusView } from '@/lib/ipc/credentials';
import { anthropicOAuthStatus } from '@/lib/ipc/anthropic-oauth';
import { codexOAuthStatus } from '@/lib/ipc/codex-oauth';
import { useAuthStore } from '@/stores/authStore';
import { useVaultStore } from '@/stores/vaultStore';
import { useThemeStore } from '@/stores/themeStore';
import type { WizardStepProps } from './types';

interface StepReadyProps extends WizardStepProps {
  busy?: boolean;
}

function billingLabel(choice: string | null, statuses: ProviderStatusView[], oauth: { anthropic: boolean; codex: boolean }): string {
  if (oauth.anthropic || oauth.codex) return 'Connected subscription';
  if (
    statuses.some(
      (status) =>
        (status.provider === 'anthropic' || status.provider === 'openai') &&
        status.configured &&
        status.credentialSource === 'byok',
    )
  ) {
    return 'Using your own key';
  }
  return choice === 'byok' ? 'Set up later' : 'Local / Set up later';
}

export function StepReady({ state, onAdvance, busy = false }: StepReadyProps) {
  const user = useAuthStore((s) => s.user);
  const vaultRoot = useVaultStore((s) => s.paths?.vaultRoot);
  const activeTheme = useThemeStore((s) => s.activeTheme);
  const [notifications, setNotifications] = useState(state.notifications_enabled ?? true);
  const [statuses, setStatuses] = useState<ProviderStatusView[]>([]);
  const [oauth, setOauth] = useState({ anthropic: false, codex: false });

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [nextStatuses, anthropic, codex] = await Promise.all([
        credentialsListStatus().catch(() => []),
        anthropicOAuthStatus().catch(() => ({ connected: false })),
        codexOAuthStatus().catch(() => ({ connected: false })),
      ]);
      if (!cancelled) {
        setStatuses(nextStatuses);
        setOauth({ anthropic: anthropic.connected, codex: codex.connected });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const rows = useMemo(
    () => [
      ['Profile', 'Local workspace'],
      ['Vault', vaultRoot ?? 'Default vault'],
      ['AI accounts', billingLabel(state.ai_choice, statuses, oauth)],
      ['Theme', activeTheme],
    ],
    [activeTheme, oauth, state.ai_choice, statuses, vaultRoot],
  );

  const toggleNotifications = async (checked: boolean) => {
    setNotifications(checked);
    await setPreference(PREFERENCE_KEYS.NOTIFICATIONS_ENABLED, checked ? 'true' : 'false').catch(() => {});
  };

  const submit = async () => {
    await onAdvance({ notifications_enabled: notifications });
  };

  return (
    <div className="space-y-7">
      <div className="space-y-3">
        <h2 className="text-3xl font-medium text-orion-fg">You're ready</h2>
        <p className="text-sm leading-6 text-orion-fg-muted">
          Orion is set up. Meet Orion in chat and finish the rest conversationally.
        </p>
      </div>

      <div className="overflow-hidden rounded-card border border-orion-border bg-orion-bg-secondary">
        {rows.map(([label, value]) => (
          <div key={label} className="flex items-center justify-between border-b border-orion-border-muted px-4 py-3 last:border-b-0">
            <span className="text-sm text-orion-fg-muted">{label}</span>
            <span className="text-sm font-medium text-orion-fg">{value}</span>
          </div>
        ))}
      </div>

      <div className="flex items-center justify-between rounded-card border border-orion-border bg-orion-bg-secondary p-4">
        <div>
          <p className="text-sm font-medium text-orion-fg">In-app completion notes</p>
          <p className="mt-1 text-xs text-orion-fg-muted">
            A quiet in-app note when a task finishes.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="rounded-card"
            onClick={() => toast.info('Test note - this is what a quiet in-app note looks like.')}
          >
            Send a test
          </Button>
          <ToggleSwitch checked={notifications} onChange={(checked) => void toggleNotifications(checked)} label="In-app notes" />
        </div>
      </div>

      <div className="flex items-center justify-between">
        <p className="text-xs text-orion-fg-muted">Press ⌘K anytime to open command search.</p>
        <Button type="button" className="rounded-card" onClick={() => void submit()} disabled={busy}>
          Meet Orion
        </Button>
      </div>
    </div>
  );
}
