'use client';

/**
 * AboutSection — Settings → About for Orion Agent.
 *
 * Brand mark hero, quick jump cards into core Settings sections,
 * recent local credential activity, version/platform/license details,
 * and a GitHub Releases link.
 *
 * @module components/settings/AboutSection
 */

import { useState, useEffect } from 'react';
import {
  User,
  Cpu,
  KeyRound,
  Plug,
  ShieldCheck,
  ArrowRight,
  ExternalLink,
} from 'lucide-react';
import { logger } from '@/lib/logger';
import { credentialsGetAuditLog, type CredentialAuditEntry } from '@/lib/ipc/credentials';
import { formatRelativeTime } from './AiAccountsSection';

const GITHUB_RELEASES_URL = 'https://github.com/sidart10/orion-agent/releases';

function useAppVersion(): string {
  const [version, setVersion] = useState<string>('0.1.35');
  useEffect(() => {
    async function load() {
      try {
        if (typeof window !== 'undefined' && '__TAURI__' in window) {
          const { getVersion } = await import('@tauri-apps/api/app');
          setVersion(await getVersion());
        }
      } catch (err) {
        logger.debug('[about] Could not read app version:', err);
      }
    }
    void load();
  }, []);
  return version;
}

function usePlatformInfo(): string | null {
  const [info, setInfo] = useState<string | null>(null);
  useEffect(() => {
    async function load() {
      try {
        if (typeof window !== 'undefined' && '__TAURI__' in window) {
          const { platform, arch } = await import('@tauri-apps/plugin-os');
          setInfo(`${platform()} ${arch()}`);
        }
      } catch (err) {
        logger.debug('[about] Could not read platform info:', err);
      }
    }
    void load();
  }, []);
  return info;
}

function useRecentCredentialActivity(limit = 4): {
  entries: CredentialAuditEntry[];
  loaded: boolean;
} {
  const [entries, setEntries] = useState<CredentialAuditEntry[]>([]);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const rows = await credentialsGetAuditLog(limit);
        if (!cancelled) setEntries(rows ?? []);
      } catch (err) {
        logger.debug('[about] Could not read credential activity:', err);
      } finally {
        if (!cancelled) setLoaded(true);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [limit]);
  return { entries, loaded };
}

const ACTIVITY_VERB: Record<CredentialAuditEntry['action'], string> = {
  set: 'Set',
  delete: 'Removed',
  verify: 'Verified',
};

const PROVIDER_DISPLAY: Record<string, string> = {
  openai: 'OpenAI',
  xai: 'xAI',
  deepseek: 'DeepSeek',
  openrouter: 'OpenRouter',
};

function activityLabel(entry: CredentialAuditEntry): string {
  const provider =
    PROVIDER_DISPLAY[entry.provider] ??
    (entry.provider.length > 0
      ? entry.provider[0].toUpperCase() + entry.provider.slice(1)
      : entry.provider);
  const verb = ACTIVITY_VERB[entry.action] ?? entry.action;
  return `${verb} ${provider} key${entry.success ? '' : ' — failed'}`;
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

const JUMP_CARDS: {
  id: string;
  title: string;
  sub: string;
  Icon: typeof User;
}[] = [
  { id: 'account', title: 'Account', sub: 'Local profile, timezone, devices', Icon: User },
  { id: 'models', title: 'AI Models', sub: 'Providers, Ollama, default model', Icon: Cpu },
  { id: 'ai-accounts', title: 'AI Accounts', sub: 'API keys, OAuth, and local models', Icon: KeyRound },
  { id: 'connections', title: 'Connections', sub: 'MCP servers and tools', Icon: Plug },
  {
    id: 'capabilities',
    title: 'Capabilities',
    sub: 'Permissions and sandbox rules',
    Icon: ShieldCheck,
  },
];

interface AboutSectionProps {
  onNavigate?: (id: string) => void;
}

export function AboutSection({ onNavigate }: AboutSectionProps) {
  const version = useAppVersion();
  const platformInfo = usePlatformInfo();
  const { entries: activity, loaded: activityLoaded } = useRecentCredentialActivity();

  const openReleases = async () => {
    try {
      const { openUrl } = await import('@tauri-apps/plugin-opener');
      await openUrl(GITHUB_RELEASES_URL);
    } catch {
      window.open(GITHUB_RELEASES_URL, '_blank', 'noopener,noreferrer');
    }
  };

  return (
    <div className="max-w-[760px] mx-auto px-14 py-12 pb-20" data-testid="about-card">
      {/* ── Hero ── */}
      <section className="flex items-start gap-6 mb-10">
        <div className="relative w-[88px] h-[88px] shrink-0 flex items-center justify-center bg-gradient-to-br from-[#1a1a1a] to-[#2c2c2c] shadow-[0_4px_12px_rgba(0,0,0,0.25)]">
          <span className="absolute top-[18px] right-[18px] w-[9px] h-[9px] rounded-dot bg-orion-gold shadow-[0_0_12px_rgba(212,175,55,0.4)]" />
          <span className="font-serif text-[38px] text-[#f0eee9] leading-none">O</span>
        </div>
        <div className="flex-1 min-w-0">
          <h1 className="font-serif text-[34px] leading-[1.05] tracking-[-0.01em] text-orion-fg mb-1.5">
            Orion Agent
          </h1>
          <p className="text-sm text-orion-fg-muted mb-4 max-w-[46ch]">
            Your local-first AI Second Brain for personal productivity — built around your PARA
            vault, compounding memory, and knowledge graph.
          </p>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[11.5px] text-orion-fg-subtle">
            <span className="px-2.5 py-[3px] bg-orion-bg-tertiary border border-orion-border tabular-nums">
              v{version}
            </span>
          </div>
        </div>
      </section>

      {/* ── Jump to ── */}
      <SectionHeading>Jump to</SectionHeading>
      <div className="grid grid-cols-2 gap-2.5 mb-10">
        {JUMP_CARDS.map(({ id, title, sub, Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => onNavigate?.(id)}
            data-testid={`about-jump-${id}`}
            className="group flex items-center gap-3.5 px-[18px] py-4 bg-orion-surface border border-orion-border hover:bg-orion-gold/[0.06] hover:border-orion-border-strong transition-colors text-left cursor-pointer"
          >
            <span className="w-9 h-9 shrink-0 flex items-center justify-center bg-orion-bg-tertiary border border-orion-border text-orion-fg-muted">
              <Icon className="w-[18px] h-[18px]" strokeWidth={1.5} />
            </span>
            <span className="flex-1 min-w-0">
              <span className="block text-[13px] font-medium text-orion-fg">{title}</span>
              <span className="block text-[11.5px] text-orion-fg-subtle truncate">{sub}</span>
            </span>
            <ArrowRight className="w-3.5 h-3.5 text-orion-fg-faint group-hover:text-orion-gold transition-colors" />
          </button>
        ))}
      </div>

      {/* ── Recent credential activity ── */}
      {activityLoaded && activity.length > 0 && (
        <>
          <SectionHeading>Recent credential activity</SectionHeading>
          <div
            className="bg-orion-surface border border-orion-border mb-10"
            data-testid="about-credential-activity"
          >
            {activity.map((entry, i) => (
              <div
                key={`${entry.timestamp}-${entry.provider}-${entry.action}-${i}`}
                className="flex items-center gap-4 px-[18px] py-[11px] border-t border-orion-border first:border-t-0 text-[12.5px]"
              >
                <span className="w-[64px] shrink-0 text-[11px] text-orion-fg-faint tabular-nums">
                  {formatRelativeTime(entry.timestamp)}
                </span>
                <span
                  className={`flex-1 min-w-0 truncate ${entry.success ? 'text-orion-fg-muted' : 'text-orion-error'}`}
                >
                  {activityLabel(entry)}
                </span>
                <button
                  type="button"
                  onClick={() => onNavigate?.('ai-accounts')}
                  className="text-[11.5px] text-orion-fg-subtle hover:text-orion-gold transition-colors cursor-pointer"
                  data-testid={`about-activity-view-${i}`}
                >
                  View →
                </button>
              </div>
            ))}
          </div>
        </>
      )}

      {/* ── About ── */}
      <SectionHeading>About</SectionHeading>
      <div className="bg-orion-surface border border-orion-border">
        <div className="flex items-center gap-4 px-[18px] py-[13px]">
          <span className="w-[120px] shrink-0 text-[11px] uppercase tracking-[0.06em] font-medium text-orion-fg-subtle">
            Version
          </span>
          <span className="flex-1 text-[13px] text-orion-fg tabular-nums" data-testid="app-version">
            {version}
          </span>
          <button
            type="button"
            onClick={() => void openReleases()}
            className="text-[11.5px] text-orion-fg-subtle px-2.5 py-[3px] border border-orion-border bg-orion-bg-tertiary hover:text-orion-fg hover:border-orion-border-strong transition-colors cursor-pointer inline-flex items-center gap-1.5"
            data-testid="view-releases-btn"
          >
            <ExternalLink className="w-3 h-3" />
            Releases on GitHub
          </button>
        </div>

        {platformInfo && (
          <div className="flex items-center gap-4 px-[18px] py-[13px] border-t border-orion-border">
            <span className="w-[120px] shrink-0 text-[11px] uppercase tracking-[0.06em] font-medium text-orion-fg-subtle">
              Platform
            </span>
            <span className="flex-1 text-[13px] text-orion-fg" data-testid="app-platform">
              {platformInfo}
            </span>
          </div>
        )}

        <div className="flex items-center gap-4 px-[18px] py-[13px] border-t border-orion-border">
          <span className="w-[120px] shrink-0 text-[11px] uppercase tracking-[0.06em] font-medium text-orion-fg-subtle">
            License
          </span>
          <span className="flex-1 text-[13px] text-orion-fg">
            PolyForm Noncommercial 1.0.0
          </span>
        </div>
      </div>
    </div>
  );
}
