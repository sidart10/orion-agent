'use client';

/**
 * ModelPicker — single-select model dropdown for a background-task preference
 * (IMPL-007).
 *
 * Reads/writes a single `user_preferences` row via the existing
 * `getPreference`/`setPreference` IPC. Models without configured credentials
 * are shown but greyed; clicking one still saves the preference (user intent
 * preserved) and surfaces a toast pointing at Connections — the sidecar
 * falls back to a known-good model until creds arrive.
 *
 * Design tokens only — no raw Tailwind colours. Follows the editorial
 * dropdown pattern used by ModelProviderSettings.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, ExternalLink } from 'lucide-react';
import { toast } from 'sonner';

import { getPreference, setPreference, type ModelRolePreferenceKey } from '@/lib/ipc/preferences';
import {
  useAvailableModels,
  type AvailableModel,
  type ModelTier,
} from '@/hooks/useAvailableModels';
import { logger } from '@/lib/logger';
import { Button } from '@/components/ui/button';
import { useOllamaStore } from '@/stores/ollamaStore';

// =============================================================================
// Types
// =============================================================================

/**
 * Engine filter — restricts the visible model list to a provider family.
 *
 * - `'all'` (default): show every registered model
 * - `'google-only'`: only models from the Google provider (enrichment /
 *   consolidation pipelines currently call `@google/genai` SDK directly and
 *   silently fall back to `gemini-2.5-flash` for non-Google selections)
 * - `'claude-only'`: only Claude/Anthropic models (aliases handled)
 * - `'pi-only'`: non-Claude models (i.e. everything routed through Pi)
 *
 * Unknown values fall through to `'all'` with a `console.warn` so typos don't
 * silently hide the full list.
 */
export type ModelEngineFilter = 'all' | 'google-only' | 'claude-only' | 'pi-only';

/**
 * Preset (IMPL-009) — global per-page directive that pins ALL pickers on a
 * Settings → Background Tasks page to a single provider family, plus the
 * 'all-ollama' shortcut that swaps the catalogue for live Ollama models.
 *
 * - `'mixed'` (or `undefined`): default — no restriction, normal `engineFilter`
 *   behaviour applies and the picker remains fully interactive
 * - `'all-claude'`: only models from `MODEL_REGISTRY.claude.models`
 * - `'all-gemini'`: only models from `MODEL_REGISTRY.google.models`
 * - `'all-openai'`: only models from `MODEL_REGISTRY.openai.models`
 * - `'all-ollama'`: catalogue is replaced with live Ollama models from
 *   `useOllamaStore().models`; cloud-provider models are NOT shown
 *
 * When a preset other than `'mixed'` is active, a banner renders above the
 * picker explaining the preset and offering an override toggle that the user
 * can flip ON to temporarily restore individual selection across all
 * registered models for this picker only. The override is local component
 * state — it does NOT mutate the parent preset preference.
 *
 * Verified 2026-05-02 (TIGER-2 mitigation): `ModelOption` (chatSettingsStore.ts:25-30)
 * has only `{id, label, description, default}` — there is NO `provider` field
 * on individual models. Provider info lives on the GROUP key. Filter logic
 * therefore reads from `MODEL_REGISTRY` group keys, NOT from any per-model
 * provider field. For 'all-ollama' the registry is bypassed entirely and the
 * Ollama daemon's live model list (via `ollamaStore`) is mapped into the
 * `AvailableModel` shape locally.
 */
export type ModelPickerPreset = 'mixed' | 'all-claude' | 'all-gemini' | 'all-openai' | 'all-ollama';

/**
 * Human-readable banner text for each non-mixed preset. Plain Inter, no
 * italics (rule_no_italics), no Cardo (rule_cardo_scope — this is body UI).
 */
const PRESET_BANNER_LABEL: Record<Exclude<ModelPickerPreset, 'mixed'>, string> = {
  'all-claude': 'All background tasks pinned to Claude models',
  'all-gemini': 'All background tasks pinned to Google Gemini models',
  'all-openai': 'All background tasks pinned to OpenAI models',
  'all-ollama': 'All background tasks pinned to local Ollama models (zero cloud cost)',
};

/**
 * MODEL_REGISTRY group key for each cloud-provider preset. 'all-ollama' has
 * no entry because Ollama models do not live in MODEL_REGISTRY — they are
 * pulled from `useOllamaStore().models` at render time.
 */
const PRESET_GROUP_KEY: Record<Exclude<ModelPickerPreset, 'mixed' | 'all-ollama'>, string> = {
  'all-claude': 'claude',
  'all-gemini': 'google',
  'all-openai': 'openai',
};

export interface ModelPickerProps {
  /** Display label, e.g. "Heartbeat". */
  label: string;
  /** Helper text under the label. */
  description?: string;
  /** Preference key — a background-task key or the workspace chat default. */
  prefKey: ModelRolePreferenceKey;
  /** Hardcoded default model id (shown when no preference is set). */
  defaultModelId: string;
  /** Optional callback when navigating to Connections to add an API key. */
  onConfigureCredentials?: () => void;
  /**
   * Layout variant. `'row'` (default) is the original settings-row layout —
   * label left, 320px trigger right. `'card'` renders a bare full-width
   * trigger for embedding inside a role card that supplies its own
   * icon/name/description chrome (Models page role grid).
   */
  variant?: 'row' | 'card';
  /**
   * Controlled selection. When provided, the parent owns the displayed
   * value (e.g. the Chat role card syncing with the provider-row
   * "Set default" affordance); the picker still persists on select.
   */
  value?: string;
  /** Called after a selection persists successfully. */
  onChange?: (modelId: string) => void;
  /**
   * Truthful when-does-this-apply line for the save toast. Callers MUST
   * describe the real consumption point (e.g. cron reads the pref live on
   * every dispatch → "Applies from the next scheduled run.").
   */
  effectNote?: string;
  /**
   * Restrict the dropdown to a provider family. Defaults to `'all'` —
   * backward compatible for existing callers.
   *
   * Set to `'google-only'` for tasks whose runtime bypasses the engine
   * router (enrichment + consolidation currently hit `@google/genai`
   * directly) so users aren't shown models that will silently fall back.
   */
  engineFilter?: ModelEngineFilter;
  /**
   * Optional global preset (IMPL-009). When set to anything other than
   * `'mixed'` (or undefined), the picker:
   *   1. Renders a banner above the trigger explaining the preset
   *   2. Filters the model list to that preset's provider family
   *   3. Allows the user to override locally via a toggle in the banner
   *      (override is component state only — it does NOT change the
   *      parent's preset preference)
   *
   * Mutually-additive with `engineFilter`: when both are set, the preset
   * wins (it's the more specific intent). If you need a per-pipeline filter
   * within the preset, do that filtering in the parent before passing the
   * model list down.
   */
  preset?: ModelPickerPreset;
}

// =============================================================================
// Engine filter helper (pure)
// =============================================================================

/**
 * Return true if the model passes the given engine filter.
 *
 * Handles the Claude provider-key aliases. Bare Claude SDK models use the
 * `'claude'` registry key; Claude Pro/Max subscription models use
 * `'anthropicOAuth'`; older/worker-facing code may still use `'anthropic'`.
 * All three should match `'claude-only'` for future-proofing.
 *
 * Unknown filter values fall through to `'all'` with a warning so typos
 * don't silently hide the full list.
 */
export function matchesEngineFilter(
  model: AvailableModel,
  filter: ModelEngineFilter | undefined,
): boolean {
  if (!filter || filter === 'all') return true;
  const providerKey = model.providerKey;
  if (filter === 'google-only') {
    return providerKey === 'google';
  }
  if (filter === 'claude-only') {
    return (
      providerKey === 'claude' || providerKey === 'anthropicOAuth' || providerKey === 'anthropic'
    );
  }
  if (filter === 'pi-only') {
    return (
      providerKey !== 'claude' && providerKey !== 'anthropicOAuth' && providerKey !== 'anthropic'
    );
  }
  console.warn(`[ModelPicker] unknown engineFilter: ${String(filter)}, defaulting to 'all'`);
  return true;
}

// Human-readable label for the hint shown above the dropdown when a filter is active.
const ENGINE_FILTER_HINT: Record<Exclude<ModelEngineFilter, 'all'>, string> = {
  'google-only': 'Google models only — more providers coming in v2',
  'claude-only': 'Claude models only',
  'pi-only': 'Non-Claude models only',
};

// =============================================================================
// Pricing display (H9)
// =============================================================================

/**
 * Format a per-M-token cost for inline display in the dropdown row.
 *
 * Uses `.toFixed(2)` for stable alignment ("$3.00/M", "$0.08/M"). Callers
 * MUST pre-guard against `undefined` — this formatter assumes a real number.
 */
function formatPerMTok(cost: number): string {
  return `$${cost.toFixed(2)}/M`;
}

/**
 * Render the price suffix for a model row (the ` · $X.XX/M in · $X.XX/M out`
 * portion). Returns `null` when either cost is missing so the caller renders
 * the model name alone — never "$undefined/M" or "$0.00/M" artifacts.
 *
 * Uses U+00B7 middle dot (`·`) as separator per editorial style.
 */
export function formatPricingSuffix(
  inputCost: number | undefined | null,
  outputCost: number | undefined | null,
): string | null {
  if (
    inputCost === undefined ||
    inputCost === null ||
    outputCost === undefined ||
    outputCost === null
  ) {
    return null;
  }
  return ` · ${formatPerMTok(inputCost)} in · ${formatPerMTok(outputCost)} out`;
}

// =============================================================================
// Tier metadata
// =============================================================================

const TIER_META: Record<ModelTier, { label: string; order: number }> = {
  cheap: { label: 'Cheap & Fast', order: 0 },
  balanced: { label: 'Balanced', order: 1 },
  premium: { label: 'Premium', order: 2 },
};

// =============================================================================
// Ollama tier classifier (preset='all-ollama')
// =============================================================================

/**
 * Classify an Ollama model into cheap / balanced / premium based on its
 * parameter-size string (e.g. "7B", "13B", "70B"). Best-effort — falls
 * through to 'balanced' for anything unparseable. Mirrors the cloud-side
 * `classifyTier` heuristic in useAvailableModels.ts so the dropdown groups
 * Ollama rows by the same UX bands users see for cloud models.
 */
function classifyOllamaTier(parameterSize: string | undefined): ModelTier {
  if (!parameterSize) return 'balanced';
  const match = parameterSize.match(/^(\d+(?:\.\d+)?)\s*([BMK])?/i);
  if (!match) return 'balanced';
  const n = parseFloat(match[1] ?? '0');
  const unit = (match[2] ?? 'B').toUpperCase();
  // Normalise to billions (B). M and K are sub-1B → 'cheap'.
  const billions = unit === 'B' ? n : 0;
  if (billions === 0) return 'cheap';
  if (billions < 8) return 'cheap';
  if (billions < 30) return 'balanced';
  return 'premium';
}

// =============================================================================
// PresetBanner (IMPL-009)
// =============================================================================

interface PresetBannerProps {
  preset: Exclude<ModelPickerPreset, 'mixed'>;
  override: boolean;
  onOverrideChange: (next: boolean) => void;
  prefKey: ModelRolePreferenceKey;
}

/**
 * Banner shown above the picker trigger when a non-mixed preset is active.
 *
 * Editorial style:
 * - Inter only (no Cardo — body UI per rule_cardo_scope)
 * - No italics (rule_no_italics)
 * - Orion design tokens only (no raw Tailwind colours per
 *   docs/design/reference/orion-design-tokens.md)
 * - <Button variant='tertiary' size='sm'> for the override toggle (no raw
 *   <button> per docs/design/reference/orion-component-standards.md)
 * - No rounded-* classes (silently ignored anyway)
 */
function PresetBanner({ preset, override, onOverrideChange, prefKey }: PresetBannerProps) {
  const label = PRESET_BANNER_LABEL[preset];
  return (
    <div
      data-testid={`modelpicker-preset-banner-${prefKey}`}
      data-preset={preset}
      data-override={override ? 'true' : 'false'}
      className="mb-3 px-3 py-2 bg-orion-bg-tertiary border border-orion-border-subtle flex items-center justify-between gap-3"
    >
      <div className="min-w-0 flex-1">
        <p className="text-xs text-orion-fg-muted leading-relaxed">
          {override ? (
            <>
              Override active for this row only.{' '}
              <span className="text-orion-fg-faint">{label}.</span>
            </>
          ) : (
            <>{label}.</>
          )}
        </p>
      </div>
      <Button
        variant="tertiary"
        size="sm"
        type="button"
        onClick={() => onOverrideChange(!override)}
        data-testid={`modelpicker-preset-override-${prefKey}`}
        aria-pressed={override}
      >
        {override ? 'Restore preset' : 'Override'}
      </Button>
    </div>
  );
}

// =============================================================================
// Component
// =============================================================================

export function ModelPicker({
  label,
  description,
  prefKey,
  defaultModelId,
  onConfigureCredentials,
  engineFilter = 'all',
  preset = 'mixed',
  variant = 'row',
  value,
  onChange,
  effectNote,
}: ModelPickerProps) {
  const { models: allModels, loading: modelsLoading } = useAvailableModels();

  // Local override toggle — when true, the preset is bypassed FOR THIS PICKER
  // ONLY and the user can pick from any registered model. Component state on
  // purpose: the override is a per-row escape hatch, not a global preference
  // mutation.
  const [presetOverride, setPresetOverride] = useState(false);

  // Subscribe to live Ollama model list — only the `models` slice + endpoint,
  // so unrelated state changes (pulls in progress, capabilities) don't
  // re-render this picker. Selector hook ensures the dropdown updates when
  // the user installs / removes a model in Settings → Local Models.
  const ollamaModels = useOllamaStore((s) => s.models);
  const ollamaEndpoint = useOllamaStore((s) => s.endpoint);
  const ollamaStatus = useOllamaStore((s) => s.status);

  // Effective preset: the override toggle short-circuits to 'mixed' so the
  // entire downstream filter chain behaves as if no preset were set.
  const effectivePreset: ModelPickerPreset = presetOverride ? 'mixed' : preset;

  // -------------------------------------------------------------------------
  // Model list derivation (TIGER-2 mitigation: GROUP-iteration, not flat-filter)
  //
  // - 'mixed'  → existing behaviour (engineFilter applied to full registry)
  // - cloud    → take ONLY the matching MODEL_REGISTRY group's models
  // - ollama   → replace registry entirely with live Ollama models
  // -------------------------------------------------------------------------
  const models = useMemo<AvailableModel[]>(() => {
    if (effectivePreset === 'mixed') {
      // Default path — preserves existing engineFilter behaviour.
      return allModels.filter((m) => matchesEngineFilter(m, engineFilter));
    }

    if (effectivePreset === 'all-ollama') {
      // Ollama models are NOT in MODEL_REGISTRY (they live in the local
      // daemon and are surfaced via ollamaStore). Map each into the
      // AvailableModel shape so downstream rendering / sort / tier-grouping
      // works without special-casing.
      return ollamaModels.map<AvailableModel>((om) => {
        // Compose a description from the parameter size + on-disk size so the
        // user can eyeball "is this model going to fit in RAM" at a glance.
        // Bytes → GB with one decimal; never show "0.0 GB" for tiny rows.
        const sizeGb = om.size > 0 ? (om.size / 1024 ** 3).toFixed(1) : null;
        const params = om.details?.parameterSize?.trim();
        const descParts: string[] = [];
        if (params) descParts.push(params);
        if (sizeGb) descParts.push(`${sizeGb} GB on disk`);
        const description = descParts.length > 0 ? descParts.join(' · ') : undefined;

        return {
          id: om.name,
          label: om.name,
          description,
          providerKey: 'ollama',
          providerLabel: 'Ollama (local)',
          // Local models are always enabled in the picker (the user pulled
          // them deliberately; visibility is gated by daemon connectivity).
          enabled: true,
          // Engine is 'pi' — Ollama runs through the Pi SDK as an
          // OpenAI-compatible provider when OLLAMA_ENABLED=true.
          engine: 'pi',
          // Tier heuristic: <8B params reads as 'cheap', 8-30B as 'balanced',
          // 30B+ as 'premium'. Falls through to 'balanced' when the daemon
          // doesn't report parameter_size.
          tier: classifyOllamaTier(params),
          // Always available when the daemon is connected — Ollama needs no
          // cloud credential. When the daemon is disconnected, models will
          // be empty so this branch never runs.
          available: ollamaStatus === 'connected',
          missingCredential: ollamaStatus === 'connected' ? undefined : 'Ollama daemon',
          // Local models have no per-token cost. Leave undefined so the
          // pricing suffix renders empty (not "$0.00/M") per H9 contract.
          inputCostUsdPer1MToken: undefined,
          outputCostUsdPer1MToken: undefined,
        };
      });
    }

    // Cloud preset: pick exactly one MODEL_REGISTRY group.
    const groupKey = PRESET_GROUP_KEY[effectivePreset];
    return allModels.filter((m) => m.providerKey === groupKey);
  }, [allModels, effectivePreset, engineFilter, ollamaModels, ollamaStatus]);

  const [selectedId, setSelectedId] = useState<string>(defaultModelId);
  const [open, setOpen] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  // Suppress unused-var lint when callers don't need endpoint debug — kept
  // here so future debug toasts can include the endpoint without re-querying.
  void ollamaEndpoint;

  // Load preference on mount (uncontrolled mode only — a controlled parent
  // already knows the persisted value and owns the display).
  useEffect(() => {
    if (value !== undefined) return;
    let cancelled = false;
    async function loadPref() {
      try {
        const persisted = await getPreference(prefKey);
        if (!cancelled && persisted) {
          setSelectedId(persisted);
        }
      } catch (err) {
        logger.warn(`[ModelPicker:${prefKey}] failed to load preference:`, err);
      }
    }
    loadPref();
    return () => {
      cancelled = true;
    };
  }, [prefKey, value]);

  // Controlled mode: mirror the parent-owned value into local display state.
  useEffect(() => {
    if (value !== undefined) setSelectedId(value);
  }, [value]);

  // Close on outside click
  useEffect(() => {
    if (!open) return;
    function handleClick(evt: MouseEvent) {
      if (!containerRef.current) return;
      if (!containerRef.current.contains(evt.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [open]);

  const selectedModel: AvailableModel | undefined = useMemo(
    () => models.find((m) => m.id === selectedId),
    [models, selectedId],
  );

  // For the dropdown, group by tier and (optionally) cap to recommended count
  const grouped = useMemo(() => {
    const buckets: Record<ModelTier, AvailableModel[]> = {
      cheap: [],
      balanced: [],
      premium: [],
    };
    for (const m of models) buckets[m.tier].push(m);
    return buckets;
  }, [models]);

  const visibleModels = useMemo(() => {
    if (showAll) return models;
    // Recommended view: top 3 cheap + top 2 balanced + top 1 premium (per tier mitigation)
    const recommended: AvailableModel[] = [
      ...grouped.cheap.slice(0, 3),
      ...grouped.balanced.slice(0, 2),
      ...grouped.premium.slice(0, 1),
    ];
    // Make sure the currently selected model is always visible
    if (selectedModel && !recommended.find((m) => m.id === selectedModel.id)) {
      recommended.push(selectedModel);
    }
    return recommended;
  }, [grouped, models, showAll, selectedModel]);

  // Sort visible models inside each tier so the selected model floats up
  const sortedVisible = useMemo(() => {
    return [...visibleModels].sort((a, b) => {
      const tierDelta = TIER_META[a.tier].order - TIER_META[b.tier].order;
      if (tierDelta !== 0) return tierDelta;
      // available before unavailable, then alphabetical
      if (a.available !== b.available) return a.available ? -1 : 1;
      return a.label.localeCompare(b.label);
    });
  }, [visibleModels]);

  const handleSelect = useCallback(
    async (model: AvailableModel) => {
      setSelectedId(model.id);
      setOpen(false);
      try {
        await setPreference(prefKey, model.id);
      } catch (err) {
        logger.error(`[ModelPicker:${prefKey}] failed to save preference:`, err);
        toast.error('Could not save preference', {
          description: err instanceof Error ? err.message : String(err),
        });
        return;
      }
      if (!model.available) {
        // Save user intent but warn — sidecar will fall back until creds arrive
        toast.warning(`${model.providerLabel} key needed`, {
          description: `${label} will use the safe-harbour model until you add your ${model.missingCredential ?? model.providerLabel} API key.`,
          action: onConfigureCredentials
            ? { label: 'Add key', onClick: onConfigureCredentials }
            : undefined,
        });
      } else {
        toast.success(`${label} model saved`, {
          description: effectNote ?? 'Takes effect on the next sidecar restart.',
        });
      }
      onChange?.(model.id);
    },
    [label, onConfigureCredentials, prefKey, effectNote, onChange],
  );

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  // Model display name only — the provider prefix duplicated the grouping and
  // truncated the actual model name in card triggers.
  const triggerLabel = selectedModel ? selectedModel.label : selectedId;
  // 'Loading…' only while the model list hasn't resolved yet — a resolved
  // model with no description gets an empty sub-line, not a stuck spinner.
  const triggerSub = selectedModel ? (selectedModel.description ?? '') : 'Loading…';

  // Banner active when caller passed a non-mixed preset. Note: we render the
  // banner even if the user has flipped the override ON — the banner is the
  // affordance that lets them flip it back OFF, so it must stay visible.
  const presetActive = preset !== 'mixed';

  // Special-case: preset='all-ollama' with no models from the daemon. Surface
  // an empty-state hint instead of an empty dropdown so the user understands
  // they need to install models first (M3 — no silent fallbacks).
  const ollamaEmpty = effectivePreset === 'all-ollama' && models.length === 0;

  const isCard = variant === 'card';

  return (
    <div className={isCard ? '' : 'py-5 border-b border-orion-border-subtle last:border-b-0'}>
      {presetActive && (
        <PresetBanner
          preset={preset as Exclude<ModelPickerPreset, 'mixed'>}
          override={presetOverride}
          onOverrideChange={setPresetOverride}
          prefKey={prefKey}
        />
      )}
      <div className={isCard ? '' : 'flex items-start justify-between gap-6'}>
        {/* Label + description — row variant only; a card supplies its own
            head/description chrome around the bare trigger. */}
        {!isCard && (
          <div className="flex-1 min-w-0">
            <p
              className="text-sm font-medium text-orion-fg"
              data-testid={`modelpicker-label-${prefKey}`}
            >
              {label}
            </p>
            {description && (
              <p className="text-xs text-orion-fg-muted mt-1 leading-relaxed">{description}</p>
            )}
            {ollamaEmpty && (
              <p
                className="text-xs text-orion-warning mt-2 leading-relaxed"
                data-testid={`modelpicker-ollama-empty-${prefKey}`}
              >
                No Ollama models installed. Install at least one model in Settings → Local Models to
                use this preset.
              </p>
            )}
          </div>
        )}

        {/* Dropdown */}
        <div ref={containerRef} className={`relative ${isCard ? 'w-full' : 'w-[320px] shrink-0'}`}>
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            disabled={modelsLoading || ollamaEmpty}
            data-testid={`modelpicker-trigger-${prefKey}`}
            aria-haspopup="listbox"
            aria-expanded={open}
            aria-label={isCard ? `${label} model` : undefined}
            className="w-full flex items-center justify-between gap-3 px-3 py-2 text-left bg-orion-surface border border-orion-border hover:border-orion-gold/40 hover:bg-orion-gold/[0.04] transition-colors duration-100 disabled:opacity-50"
          >
            <div className="min-w-0 flex-1">
              <p className="text-sm text-orion-fg truncate">{triggerLabel}</p>
              {triggerSub && (
                <p className="text-[11px] text-orion-fg-muted truncate mt-0.5">{triggerSub}</p>
              )}
            </div>
            <ChevronDown
              className={`w-4 h-4 text-orion-fg-muted shrink-0 transition-transform duration-200 ${
                open ? 'rotate-180' : ''
              }`}
            />
          </button>

          {open && (
            <div
              role="listbox"
              data-testid={`modelpicker-listbox-${prefKey}`}
              className={`absolute z-20 mt-1 max-h-[420px] overflow-y-auto bg-orion-surface border border-orion-border shadow-lg ${
                isCard ? 'left-0 w-full' : 'right-0 w-[420px]'
              }`}
            >
              {/* Engine filter hint — only when a non-default filter is active */}
              {engineFilter !== 'all' && (
                <div
                  data-testid={`modelpicker-filter-hint-${prefKey}`}
                  className="px-3 pt-3 pb-2 border-b border-orion-border-subtle"
                >
                  <p className="text-xs text-orion-fg-muted leading-relaxed">
                    {ENGINE_FILTER_HINT[engineFilter]}
                  </p>
                </div>
              )}
              {/* Tier groups */}
              {(['cheap', 'balanced', 'premium'] as ModelTier[]).map((tier) => {
                const inTier = sortedVisible.filter((m) => m.tier === tier);
                if (inTier.length === 0) return null;
                return (
                  <div key={tier}>
                    <div className="px-3 pt-3 pb-1">
                      <span className="text-[10px] uppercase tracking-wider font-semibold text-orion-fg-faint small-caps">
                        {TIER_META[tier].label}
                      </span>
                    </div>
                    {inTier.map((model) => {
                      const isSelected = model.id === selectedId;
                      const pricingSuffix = formatPricingSuffix(
                        model.inputCostUsdPer1MToken,
                        model.outputCostUsdPer1MToken,
                      );
                      return (
                        <button
                          key={model.id}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          onClick={() => handleSelect(model)}
                          data-testid={`modelpicker-option-${prefKey}-${model.id}`}
                          data-available={model.available ? 'true' : 'false'}
                          className={`w-full text-left px-3 py-2 flex items-start gap-3 transition-colors duration-100 hover:bg-orion-gold/[0.04] ${
                            isSelected ? 'bg-orion-gold/10' : ''
                          } ${model.available ? '' : 'opacity-60'}`}
                        >
                          <div className="flex-1 min-w-0">
                            <div className="flex items-baseline justify-between gap-2">
                              <p
                                className={`text-sm leading-snug ${
                                  isSelected ? 'text-orion-gold font-medium' : 'text-orion-fg'
                                }`}
                              >
                                {model.label}
                                {pricingSuffix && (
                                  <span
                                    className="text-orion-fg-muted text-xs font-normal whitespace-nowrap"
                                    data-testid={`modelpicker-price-${prefKey}-${model.id}`}
                                  >
                                    {pricingSuffix}
                                  </span>
                                )}
                              </p>
                              {isSelected && (
                                <Check className="w-3.5 h-3.5 text-orion-gold shrink-0" />
                              )}
                            </div>
                            {model.description && (
                              <p className="text-[11px] text-orion-fg-muted mt-0.5 truncate">
                                {model.description}
                              </p>
                            )}
                            {!model.available && (
                              <span
                                className="inline-flex items-center gap-1 mt-1 text-[11px] text-orion-warning"
                                data-testid={`modelpicker-missing-${prefKey}-${model.id}`}
                              >
                                Configure {model.missingCredential ?? 'API'} key
                                <ExternalLink className="w-3 h-3" />
                              </span>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                );
              })}

              {!showAll && models.length > visibleModels.length && (
                <button
                  type="button"
                  onClick={() => setShowAll(true)}
                  data-testid={`modelpicker-showall-${prefKey}`}
                  className="w-full text-center px-3 py-2 text-[11px] uppercase tracking-wider font-medium text-orion-fg-muted hover:text-orion-gold hover:bg-orion-gold/[0.04] transition-colors duration-100 border-t border-orion-border-subtle"
                >
                  Show all {models.length} models
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
