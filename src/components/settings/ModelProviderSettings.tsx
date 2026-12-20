'use client';

/**
 * ModelProviderSettings — AI Model Configuration.
 *
 * Provider cards (brand mark + status) with expandable model rows. Two per-row
 * affordances:
 *  - "Set default" (click the row) — the workspace default model.
 *  - Show-in-picker toggle (Cursor-style) — whether the model appears in the
 *    chat composer dropdown. Defaults come from @/lib/model-catalog
 *    (recommended set + auto-enabled subscription/local models); explicit
 *    choices persist in chatSettingsStore.modelPickerOverrides.
 *
 * Grounded in real wiring:
 *  - Availability comes from useAvailableModels (configuredProviders +
 *    Claude Pro/Max + ChatGPT OAuth status + server model catalog).
 *  - The offered model set is the curated MODEL_REGISTRY, trimmed by the
 *    Worker's modelCatalog when present.
 *  - Role defaults: exactly TWO (Settings V3 Phase 2, confirmed by Sid
 *    2026-07-03, revising the earlier one-default-only decision): Chat
 *    (DEFAULT_MODEL pref) + Scheduled tasks (cron_default_model, resolved
 *    LIVE by the cron executor on every dispatch). The other mockup roles
 *    (Subagent / Media / Cheap) have no backing keys — their ambient
 *    services were deleted 2026-05-27; do not render them.
 *  - Provider API keys / account OAuth are managed in AI Accounts, not here.
 */

import { useState, useEffect, useCallback } from 'react';
import { Check, ChevronDown, MessageSquare, Clock, type LucideIcon } from 'lucide-react';
import {
  getPreference,
  setPreference,
  PREFERENCE_KEYS,
  BACKGROUND_TASK_DEFAULTS,
} from '@/lib/ipc/preferences';
import { useChatSettingsStore, getModelLabel } from '@/stores/chatSettingsStore';
import { useAvailableModels, type AvailableModel } from '@/hooks/useAvailableModels';
import { SUBSCRIPTION_GROUP_KEYS } from '@/lib/model-catalog';
import { ToggleSwitch } from '@/components/ui/toggle-switch';
import { ModelPicker } from './ModelPicker';
import { logger } from '@/lib/logger';

interface ProviderDisplayInfo {
  key: string;
  label: string;
  models: AvailableModel[];
  configured: boolean;
  subscription: boolean;
}

// Provider brand marks (fixed hex — brand identity, like #1A1A1A on gold).
const BRAND_COLOR: Record<string, string> = {
  claude: '#d97757',
  anthropic: '#d97757',
  anthropicOAuth: '#d97757',
  openai: '#10a37f',
  openaiCodex: '#10a37f',
  google: '#4285f4',
  gemini: '#4285f4',
  openrouter: '#8b7ec8',
  zai: '#6366f1',
  qwen: '#a855f7',
  meta: '#0866ff',
};

function brandColor(key: string): string {
  return BRAND_COLOR[key] ?? '#d4af37';
}

// Role card — icon chip + name head, description,
// then a full-width picker trigger supplied by the caller.
function RoleCard({
  slug,
  icon: Icon,
  name,
  desc,
  children,
}: {
  slug: string;
  icon: LucideIcon;
  name: string;
  desc: string;
  children: React.ReactNode;
}) {
  return (
    <div
      data-testid={`model-role-card-${slug}`}
      className="rounded-card border border-orion-border bg-orion-bg-secondary px-[18px] py-4"
    >
      <div className="flex items-center gap-2.5 mb-3">
        <div className="w-[30px] h-[30px] rounded-6 bg-orion-bg-tertiary border border-orion-border flex items-center justify-center text-orion-fg-muted shrink-0">
          <Icon className="w-[15px] h-[15px]" />
        </div>
        <span className="text-[12.5px] font-medium text-orion-fg">{name}</span>
      </div>
      <p className="text-[11px] text-orion-fg-subtle leading-relaxed mb-2.5">{desc}</p>
      {children}
    </div>
  );
}

// Section heading — label + count + flex hairline.
function ModelsSectionHeading({
  title,
  count,
  action,
}: {
  title: string;
  count: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex items-baseline gap-3 mb-3.5">
      <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-orion-fg-subtle">
        {title}
      </span>
      <span className="text-[11px] text-orion-fg-faint tabular-nums">{count}</span>
      <span className="flex-1 h-px bg-orion-border" />
      {action}
    </div>
  );
}

function ProviderCard({
  provider,
  currentDefaultModel,
  onSelectModel,
  onToggleModel,
}: {
  provider: ProviderDisplayInfo;
  currentDefaultModel: string;
  onSelectModel: (modelId: string) => void;
  onToggleModel: (modelId: string, enabled: boolean) => void;
}) {
  // Collapsed by default — an auto-expanded wall of model rows for every
  // configured provider read as clutter (Sid, 2026-07-04). The head's summary
  // line carries the state; expanding is one click.
  const [expanded, setExpanded] = useState(false);
  const count = provider.models.length;
  const enabledCount = provider.models.filter((m) => m.enabled).length;

  return (
    <div className="bg-orion-surface border border-orion-border rounded-card overflow-hidden">
      {/* Provider head */}
      <button
        onClick={() => setExpanded((e) => !e)}
        className="w-full flex items-center gap-3.5 px-5 py-4 text-left"
        data-testid={`provider-head-${provider.key}`}
      >
        <span
          className="w-8 h-8 shrink-0 flex items-center justify-center rounded-6 text-[13px] font-semibold text-[#0f0f0f]"
          style={{ background: brandColor(provider.key) }}
        >
          {provider.label.charAt(0)}
        </span>
        <div className="flex-1 min-w-0">
          <div className="text-[14px] font-medium text-orion-fg">{provider.label}</div>
          <div className="text-[11.5px] text-orion-fg-subtle flex items-center gap-1.5 mt-0.5">
            <span
              className={`w-1.5 h-1.5 rounded-dot ${provider.configured ? 'bg-orion-gold' : 'bg-orion-fg-faint'}`}
            />
            {provider.configured
              ? `${enabledCount} of ${count} in picker`
              : provider.subscription
                ? 'Account not connected'
                : 'No key · inactive'}
          </div>
        </div>
        <ChevronDown
          className={`w-4 h-4 text-orion-fg-subtle transition-transform duration-200 ${expanded ? 'rotate-180' : ''}`}
        />
      </button>

      {/* Model rows */}
      {expanded &&
        provider.models.map((model) => {
          const isSelected = model.id === currentDefaultModel;
          const canSelect = provider.configured;
          return (
            <div
              key={model.id}
              className={`w-full flex items-center gap-3.5 px-5 py-2.5 border-t border-orion-border transition-colors duration-100 ${
                canSelect ? 'hover:bg-orion-gold/[0.04]' : 'opacity-50'
              } ${isSelected ? 'bg-orion-gold/[0.06]' : ''}`}
            >
              <button
                onClick={() => canSelect && onSelectModel(model.id)}
                disabled={!canSelect}
                className={`flex-1 min-w-0 text-left ${canSelect ? 'cursor-pointer' : 'cursor-not-allowed'}`}
                data-testid={`model-row-${model.id}`}
              >
                <div className="flex items-center gap-2">
                  <span
                    className={`text-[13px] font-medium ${isSelected ? 'text-orion-gold' : 'text-orion-fg'}`}
                  >
                    {model.label}
                  </span>
                  {isSelected && (
                    <span className="text-[9px] font-semibold uppercase tracking-[0.04em] px-1.5 py-0.5 rounded-pill bg-orion-gold/[0.12] text-orion-gold">
                      Default
                    </span>
                  )}
                  {isSelected && <Check className="w-3.5 h-3.5 text-orion-gold shrink-0" />}
                </div>
                {model.description && (
                  <div className="text-[11px] text-orion-fg-subtle mt-0.5 truncate">
                    {model.description}
                  </div>
                )}
              </button>
              <ToggleSwitch
                size="sm"
                checked={model.enabled}
                disabled={!canSelect}
                label={`Show ${model.label} in the chat model picker`}
                onChange={(next) => onToggleModel(model.id, next)}
              />
            </div>
          );
        })}

      {/* Subscription groups connect in AI Accounts, not here */}
      {expanded && !provider.configured && provider.subscription && (
        <div className="px-5 py-3 border-t border-orion-border text-[11.5px] text-orion-fg-muted">
          Connect your account in{' '}
          <a href="#ai-accounts" className="text-orion-gold hover:underline">
            AI Accounts
          </a>{' '}
          to use these models — they appear in the picker automatically once connected.
        </div>
      )}
    </div>
  );
}

export function ModelProviderSettings() {
  // fresh: settings must reflect a credential the user just added/connected —
  // bypass the module-scoped cache on mount.
  const { models, groups, loading } = useAvailableModels({ fresh: true });
  const setModelEnabled = useChatSettingsStore((s) => s.setModelEnabled);
  const resetModelPickerOverrides = useChatSettingsStore((s) => s.resetModelPickerOverrides);
  const selectedModel = useChatSettingsStore((s) => s.selectedModel);
  const setSelectedModel = useChatSettingsStore((s) => s.setSelectedModel);
  const [defaultModel, setDefaultModelState] = useState<string>(selectedModel);

  useEffect(() => {
    async function init() {
      try {
        const persisted = await getPreference(PREFERENCE_KEYS.DEFAULT_MODEL);
        if (persisted) setDefaultModelState(persisted);
      } catch (err) {
        logger.warn('[ModelProviderSettings] Failed to load default model:', err);
      }
    }
    init();
  }, []);

  const providers: ProviderDisplayInfo[] = Object.keys(groups).map((key) => {
    const providerModels = models.filter((m) => m.providerKey === key);
    return {
      key,
      label: groups[key].label,
      models: providerModels,
      configured: providerModels.some((m) => m.available),
      subscription: SUBSCRIPTION_GROUP_KEYS.has(key),
    };
  });

  providers.sort((a, b) => {
    if (a.configured !== b.configured) return a.configured ? -1 : 1;
    return a.label.localeCompare(b.label);
  });

  const handleSelectModel = useCallback(
    async (modelId: string) => {
      setDefaultModelState(modelId);
      setSelectedModel(modelId);
      try {
        await setPreference(PREFERENCE_KEYS.DEFAULT_MODEL, modelId);
      } catch (err) {
        logger.warn('[ModelProviderSettings] Failed to persist default model:', err);
      }
    },
    [setSelectedModel],
  );

  const enabledTotal = models.filter((m) => m.enabled && m.available).length;

  // Chat role card change — ModelPicker persists the pref itself; this only
  // syncs the page-level state (provider-row highlight) + the composer store.
  const handleChatDefaultChange = useCallback(
    (modelId: string) => {
      setDefaultModelState(modelId);
      setSelectedModel(modelId);
    },
    [setSelectedModel],
  );

  return (
    <div>
      {/* Default per role — Chat + Scheduled tasks ONLY. The mockup's other
          roles (Subagent/Media/Cheap) have no backing preference keys. */}
      <ModelsSectionHeading title="Default per role" count="2 roles" />
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-9" data-testid="model-role-grid">
        <RoleCard
          slug="chat"
          icon={MessageSquare}
          name="Chat"
          desc="Default model when you start a new session. Picking a model row below sets this too."
        >
          <ModelPicker
            variant="card"
            label="Chat"
            prefKey={PREFERENCE_KEYS.DEFAULT_MODEL}
            defaultModelId={defaultModel}
            value={defaultModel}
            onChange={handleChatDefaultChange}
            effectNote="Applies to new chat sessions."
          />
        </RoleCard>
        <RoleCard
          slug="cron"
          icon={Clock}
          name="Scheduled tasks"
          desc="Runs automations that don't set their own model. Per-automation overrides live in Settings → Automations."
        >
          <ModelPicker
            variant="card"
            label="Scheduled tasks"
            prefKey={PREFERENCE_KEYS.CRON_DEFAULT_MODEL}
            defaultModelId={BACKGROUND_TASK_DEFAULTS.cron_default_model}
            effectNote="Applies from the next scheduled run."
          />
        </RoleCard>
      </div>

      <ModelsSectionHeading
        title="Models in your picker"
        count={loading ? 'loading…' : `${enabledTotal} enabled`}
        action={
          <button
            onClick={resetModelPickerOverrides}
            className="text-[10px] uppercase tracking-[0.08em] text-orion-fg-subtle hover:text-orion-gold transition-colors"
            data-testid="reset-model-picker"
          >
            Reset to recommended
          </button>
        }
      />

      <div className="space-y-3.5">
        {providers.map((provider) => (
          <ProviderCard
            key={provider.key}
            provider={provider}
            currentDefaultModel={defaultModel}
            onSelectModel={handleSelectModel}
            onToggleModel={setModelEnabled}
          />
        ))}
      </div>

      {/* Default + provenance note */}
      <div className="mt-8 bg-orion-bg-tertiary border border-orion-border rounded-card px-4 py-3">
        <p className="text-xs text-orion-fg-muted leading-relaxed">
          Default model:{' '}
          <strong className="text-orion-fg font-medium">{getModelLabel(defaultModel)}</strong>. The
          toggles control which models appear in the chat composer picker. Provider keys and
          subscription accounts are managed in{' '}
          <a href="#ai-accounts" className="text-orion-gold hover:underline">
            AI Accounts
          </a>
          .
        </p>
      </div>
    </div>
  );
}
