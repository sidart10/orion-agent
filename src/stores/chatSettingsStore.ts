import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { getModelInfo } from '@/lib/models';
import { normalizeAccessMode, type AccessMode } from '@/lib/access-mode';
export type { AccessMode } from '@/lib/access-mode';

/**
 * #587 Phase B (D3, N/N-1 persistence): the persisted `accessMode` field is
 * frozen at this sentinel forever. Older binaries (persist v7) read ONLY that
 * field, so after an upgrade → consent → rollback they stay Sandboxed. The
 * user's actual request lives in `requestedAccessMode` (v8), which the Rust
 * runtime gate reduces to Sandboxed unless a consent receipt exists.
 */
export const LEGACY_ACCESS_MODE_SENTINEL = 'sandboxed' as const;


export type EffortLevel = 'low' | 'medium' | 'high' | 'max';

export const EFFORT_OPTIONS: {
  id: EffortLevel;
  label: string;
  icon: string;
  description: string;
}[] = [
  { id: 'low', label: 'Low', icon: '○', description: 'Fast single-pass response' },
  { id: 'medium', label: 'Medium', icon: '◑', description: 'Balanced depth and speed' },
  { id: 'high', label: 'High', icon: '●', description: 'Thorough agentic reasoning' },
  { id: 'max', label: 'Max', icon: '', description: 'Maximum effort (Opus 4.6 only)' },
];

// ModelId is now a free string to support multi-provider models (e.g. 'google/gemini-2.5-pro').
// Backward-compatible: existing 4 Claude values remain valid strings.
export type ModelId = string;

// ----- Model Registry (grouped by provider) -----

export type ModelEngine = 'sdk' | 'pi';

export interface ModelOption {
  id: string;
  label: string;
  description?: string;
  default?: boolean;
}

export interface ModelGroup {
  label: string;
  engine: ModelEngine;
  models: ModelOption[];
}

// CURATION ONLY. This is the ONE hand-maintained datum: which models Orion
// OFFERS, their provider grouping, engine, display label, and the `default`
// flag. Every NUMBER a user sees (context window, cost) is DERIVED from the
// vendored models.dev catalog via getModelInfo() in @/lib/models — NOT typed
// here. Do NOT re-add hand-typed context-window prose to `description`; it drifts
// silently (the old hand-typed numbers were hallucinated). Adding a model =
// `npm run update-models` + add one id below. The group KEYS (claude/google/
// openai/xai/zai/qwen/meta/groq/mistral) + `engine` are load-bearing:
// ModelPicker presets, ModelProviderSettings, useAvailableModels, ChatInput, and
// CredentialSourceBadge (modelGroupToCredentialSlug) all read them — do NOT rename.
export const MODEL_REGISTRY: Record<string, ModelGroup> = {
  claude: {
    label: 'Claude (Anthropic)',
    engine: 'pi',
    models: [
      { id: 'claude-sonnet-4-6[1m]', label: 'Sonnet 4.6 (1M)', default: true },
      { id: 'claude-sonnet-4-6', label: 'Sonnet 4.6' },
      { id: 'claude-opus-4-8[1m]', label: 'Opus 4.8 (1M)' },
      { id: 'claude-opus-4-8', label: 'Opus 4.8' },
      { id: 'claude-opus-4-7[1m]', label: 'Opus 4.7 (1M)' },
      { id: 'claude-opus-4-7', label: 'Opus 4.7' },
      { id: 'claude-opus-4-6[1m]', label: 'Opus 4.6 (1M)' },
      { id: 'claude-opus-4-6', label: 'Opus 4.6' },
    ],
  },
  // Claude Pro/Max subscription models via Anthropic OAuth. These ids are
  // prefixed with `anthropic/` so Orion routes them through Pi's Anthropic
  // provider; bare `claude-*` ids above use Orion's Credits/BYOK Pi transport.
  anthropicOAuth: {
    label: 'Claude Pro/Max',
    engine: 'pi',
    models: [
      { id: 'anthropic/claude-fable-5', label: 'Fable 5 · Claude account' },
      { id: 'anthropic/claude-sonnet-5', label: 'Sonnet 5 · Claude account' },
      { id: 'anthropic/claude-sonnet-4-6', label: 'Sonnet 4.6 · Claude account' },
      { id: 'anthropic/claude-opus-4-8', label: 'Opus 4.8 · Claude account' },
      { id: 'anthropic/claude-opus-4-7', label: 'Opus 4.7 · Claude account' },
      { id: 'anthropic/claude-opus-4-6', label: 'Opus 4.6 · Claude account' },
      { id: 'anthropic/claude-haiku-4-5-20251001', label: 'Haiku 4.5 · Claude account' },
    ],
  },
  google: {
    label: 'Google',
    engine: 'pi',
    models: [
      { id: 'google/gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro' },
      { id: 'google/gemini-3-pro-preview', label: 'Gemini 3 Pro' },
      { id: 'google/gemini-3.1-flash-lite-preview', label: 'Gemini 3.1 Flash Lite' },
    ],
  },
  openai: {
    label: 'OpenAI',
    engine: 'pi',
    models: [
      { id: 'openai/gpt-5.6-sol', label: 'GPT-5.6 Sol' },
      { id: 'openai/gpt-5.6-terra', label: 'GPT-5.6 Terra' },
      { id: 'openai/gpt-5.6-luna', label: 'GPT-5.6 Luna' },
      { id: 'openai/gpt-5.5', label: 'GPT-5.5' },
      { id: 'openai/gpt-5.4-mini', label: 'GPT-5.4 Mini' },
      { id: 'openai/gpt-5.4-nano', label: 'GPT-5.4 Nano' },
    ],
  },
  // ChatGPT-subscription models via the OpenAI Codex OAuth provider
  // ('openai-codex' in PI_PROVIDERS — VAL-001). Billing flows to the user's own
  // ChatGPT account (reportPiUsage skips this provider — VAL-004). The curated set
  // below is confirmed runnable with the exact pinned Pi runtime and a live
  // structured-tool smoke. The openai-codex
  // provider is not in the vendored models.dev snapshot, so metadata resolves from
  // MODEL_OVERRIDES in @/lib/models.
  openaiCodex: {
    label: 'OpenAI (Codex subscription)',
    engine: 'pi',
    models: [
      { id: 'openai-codex/gpt-5.4', label: 'GPT-5.4 · ChatGPT' },
      { id: 'openai-codex/gpt-5.4-mini', label: 'GPT-5.4 Mini · ChatGPT' },
      { id: 'openai-codex/gpt-5.3-codex-spark', label: 'GPT-5.3 Codex Spark · ChatGPT' },
    ],
  },
  xai: {
    label: 'xAI',
    engine: 'pi',
    models: [
      { id: 'xai/grok-4.5', label: 'Grok 4.5' },
      { id: 'xai/grok-4.3', label: 'Grok 4.3' },
      { id: 'xai/grok-build-0.1', label: 'Grok Build 0.1' },
    ],
  },
  zai: {
    label: 'Z.ai (GLM)',
    engine: 'pi',
    models: [
      { id: 'openrouter/z-ai/glm-5.2', label: 'GLM 5.2' },
      { id: 'openrouter/z-ai/glm-5.1', label: 'GLM 5.1' },
      { id: 'openrouter/z-ai/glm-5-turbo', label: 'GLM 5 Turbo' },
    ],
  },
  qwen: {
    label: 'Qwen (Alibaba)',
    engine: 'pi',
    models: [
      { id: 'openrouter/qwen/qwen3.6-plus', label: 'Qwen 3.6 Plus' },
      { id: 'openrouter/qwen/qwen3-coder-plus', label: 'Qwen 3 Coder Plus' },
      { id: 'openrouter/qwen/qwen3-coder-flash', label: 'Qwen 3 Coder Flash' },
      { id: 'openrouter/qwen/qwen3-max', label: 'Qwen 3 Max' },
    ],
  },
  meta: {
    label: 'Meta (Llama)',
    engine: 'pi',
    models: [
      { id: 'openrouter/meta-llama/llama-4-maverick', label: 'Llama 4 Maverick' },
      { id: 'openrouter/meta-llama/llama-4-scout', label: 'Llama 4 Scout' },
    ],
  },
  groq: {
    label: 'Groq',
    engine: 'pi',
    models: [
      { id: 'groq/meta-llama/llama-4-scout-17b-16e-instruct', label: 'Llama 4 Scout (Groq)' },
      // Llama 4 Maverick (Groq) removed 2026-06-29: models.dev dropped
      // groq/meta-llama/llama-4-maverick-17b-128e-instruct from its catalog
      // (likely a Groq deprecation). Re-add via MODEL_OVERRIDES with a cited
      // ctx/output if Groq still serves it — do NOT hand-type guessed numbers.
    ],
  },
  mistral: {
    label: 'Mistral',
    engine: 'pi',
    models: [
      { id: 'mistral/mistral-large-2512', label: 'Mistral Large 3' },
      { id: 'mistral/devstral-2512', label: 'Devstral 2' },
      { id: 'mistral/codestral-latest', label: 'Codestral' },
    ],
  },
};

// Flat list of all models across all providers (for lookups)
const ALL_MODELS: ModelOption[] = Object.values(MODEL_REGISTRY).flatMap((g) => g.models);

// Backward-compat: flat array of Claude-only options (same shape as old MODEL_OPTIONS)
export const MODEL_OPTIONS: {
  id: string;
  label: string;
  description: string;
  proOnly?: boolean;
}[] = MODEL_REGISTRY.claude.models.map((m) => ({
  id: m.id,
  label: m.label,
  description: m.description ?? '',
}));

// Known Claude model IDs for migration validation
const CLAUDE_MODEL_IDS = new Set(MODEL_REGISTRY.claude.models.map((m) => m.id));

export const DEFAULT_MODEL_ID: ModelId = 'claude-sonnet-4-6[1m]';

// ----- Helpers -----

/** Look up a human-readable label for any model ID */
export function getModelLabel(modelId: string): string {
  const found = ALL_MODELS.find((m) => m.id === modelId);
  if (found) return found.label;
  // For unknown models, derive a label from the id: 'google/gemini-2.5-pro' -> 'gemini-2.5-pro'
  const slash = modelId.indexOf('/');
  return slash >= 0 ? modelId.slice(slash + 1) : modelId;
}

/** Determine which engine a model should use */
export function getModelEngine(modelId: string): ModelEngine {
  for (const group of Object.values(MODEL_REGISTRY)) {
    if (group.models.some((m) => m.id === modelId)) return group.engine;
  }
  // Spec 9: every routing decision belongs to Pi (the resolver may still reject).
  return 'pi';
}

/** Format a context window for display — mirrors ChatInput.formatCtxWindow so the
 *  picker menu meta and this description agree (e.g. 1_050_000 → "1.1M", 262_144 → "262K"). */
function formatContextWindow(n: number): string {
  if (n >= 1_000_000) return `${Number((n / 1_000_000).toFixed(1).replace(/\.0$/, ''))}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`;
  return `${n}`;
}

/**
 * Get the short description for a model ID — DERIVED from the catalog resolver
 * (getModelInfo in @/lib/models), never hand-typed. Returns a short window line.
 * `undefined` for an unresolved id (preserves the prior "unknown model →
 * undefined" contract). The drift-prone window prose was removed from
 * MODEL_REGISTRY; this is its catalog-backed replacement.
 */
export function getModelDescription(modelId: string): string | undefined {
  const info = getModelInfo(modelId);
  if (info.source === 'default') return undefined;
  return `${formatContextWindow(info.contextWindow)} context`;
}

interface ChatSettingsStore {
  /**
   * LEGACY persisted sentinel — always `'sandboxed'` (see
   * LEGACY_ACCESS_MODE_SENTINEL). Never read it for behaviour; it exists so
   * an N-1 binary rolled back onto this store stays Sandboxed.
   */
  accessMode: AccessMode;
  /**
   * The profile the user REQUESTED (persist v8). Advisory: Rust reduces
   * `unrestricted` to `sandboxed` without a current consent receipt.
   */
  requestedAccessMode: AccessMode;
  setAccessMode: (mode: AccessMode) => void;
  getAccessMode: () => AccessMode;

  selectedModel: ModelId;
  setSelectedModel: (model: ModelId) => void;
  getModelLabel: () => string;

  effort: EffortLevel;
  setEffort: (effort: EffortLevel) => void;

  /**
   * VAL-A5: Currently bound agent slug for top-level chat. Set by the
   * LaunchpadView agent-prefix pill and the composer agent-prefix pill.
   * Read by useSessionIPC.send before each StreamingSession.send to
   * forward as options.agentSlug. `undefined` means no binding (default
   * Orion identity).
   */
  selectedAgentSlug: string | undefined;
  setSelectedAgentSlug: (slug: string | undefined) => void;

  /**
   * Per-model picker visibility overrides (Cursor-style checkboxes in
   * Settings → AI Models). Only EXPLICIT user choices live here; models
   * without an entry follow the default-enabled set in @/lib/model-catalog
   * (so newly-shipped models slot into the recommended tier automatically).
   * Effective state is computed by isModelEnabled(id, providerKey, overrides).
   */
  modelPickerOverrides: Record<string, boolean>;
  setModelEnabled: (modelId: string, enabled: boolean) => void;
  resetModelPickerOverrides: () => void;

  /** Reset to initial state (Phase 9: sign-out data isolation) */
  reset: () => void;
}

export const useChatSettingsStore = create<ChatSettingsStore>()(
  persist(
    (set, get) => ({
      accessMode: LEGACY_ACCESS_MODE_SENTINEL,
      requestedAccessMode: 'sandboxed',
      setAccessMode: (mode) =>
        set({ requestedAccessMode: normalizeAccessMode(mode), accessMode: LEGACY_ACCESS_MODE_SENTINEL }),
      getAccessMode: () => get().requestedAccessMode,

      selectedModel: DEFAULT_MODEL_ID,
      setSelectedModel: (model) => {
        set({ selectedModel: model });
      },
      getModelLabel: () => getModelLabel(get().selectedModel),

      effort: 'high' as EffortLevel,
      setEffort: (effort) => set({ effort }),

      // VAL-A5: top-level agent identity binding (set from launchpad
      // pill or composer agent-prefix pill).
      selectedAgentSlug: undefined,
      setSelectedAgentSlug: (slug) => set({ selectedAgentSlug: slug }),

      modelPickerOverrides: {},
      setModelEnabled: (modelId, enabled) =>
        set({ modelPickerOverrides: { ...get().modelPickerOverrides, [modelId]: enabled } }),
      resetModelPickerOverrides: () => set({ modelPickerOverrides: {} }),

      // Phase 9: Reset to initial state on sign-out
      reset: () =>
        set({
          accessMode: LEGACY_ACCESS_MODE_SENTINEL,
          requestedAccessMode: 'sandboxed' as AccessMode,
          selectedModel: DEFAULT_MODEL_ID,
          effort: 'high' as EffortLevel,
          selectedAgentSlug: undefined,
          modelPickerOverrides: {},
        }),
    }),
    {
      name: 'orion-chat-settings',
      version: 8,
      // #587 Phase B: the legacy `accessMode` field is ALWAYS written as the
      // sandboxed sentinel. The revised UI never persists 'unrestricted' into
      // the field an N-1 binary reads.
      partialize: (state) => ({
        accessMode: LEGACY_ACCESS_MODE_SENTINEL,
        requestedAccessMode: state.requestedAccessMode,
        selectedModel: state.selectedModel,
        effort: state.effort,
        selectedAgentSlug: state.selectedAgentSlug,
        modelPickerOverrides: state.modelPickerOverrides,
      }),
      migrate: (persisted: unknown, version: number) => {
        let state = persisted as Record<string, unknown>;
        if (version === 0 || version === undefined) {
          // v0 -> v1: Convert binary isYoloMode to 3-mode
          state = {
            ...state,
            mode: state.isYoloMode ? 'yolo' : 'default',
            selectedModel: DEFAULT_MODEL_ID,
            effort: 'high',
          };
          version = 1;
        }
        if (version === 1) {
          // v1 -> v2: Add selectedModel with default
          state = {
            ...state,
            selectedModel: DEFAULT_MODEL_ID,
            effort: 'high',
          };
          version = 2;
        }
        if (version === 2) {
          // v2 -> v3: Add effort level with default
          state = {
            ...state,
            effort: 'high',
          };
          version = 3;
        }
        if (version === 3) {
          // v3 -> v4: Widen ModelId from closed union to string.
          // Validate that persisted selectedModel is still a known model.
          // Unknown values (e.g. removed models) fall back to default.
          const model = state.selectedModel as string | undefined;
          const isKnown =
            model && (CLAUDE_MODEL_IDS.has(model) || ALL_MODELS.some((m) => m.id === model));
          state = {
            ...state,
            selectedModel: isKnown ? model : DEFAULT_MODEL_ID,
          };
          version = 4;
        }
        if (version === 4) {
          // v4 -> v5: VAL-A5 — add selectedAgentSlug field (default undefined,
          // no binding so existing sessions keep generic Orion voice until
          // user picks an agent).
          state = {
            ...state,
            selectedAgentSlug: undefined,
          };
          version = 5;
        }
        if (version === 5) {
          // v5 -> v6: per-model picker visibility overrides (empty = follow
          // the default-enabled set; no explicit user choices yet).
          state = {
            ...state,
            modelPickerOverrides: {},
          };
          version = 6;
        }
        if (version === 6) {
          const legacy = state.accessMode ?? state.mode ?? state.permissionMode;
          state = {
            ...state,
            accessMode:
              legacy === 'unrestricted' || legacy === 'yolo' || legacy === 'bypassPermissions'
                ? 'unrestricted'
                : 'sandboxed',
          };
          delete state.mode;
          delete state.permissionMode;
          delete state.isYoloMode;
          version = 7;
        }
        if (version === 7) {
          // v7 -> v8 (#587 Phase B, D3): split the requested profile out of the
          // legacy field and freeze the legacy field at the sandboxed sentinel.
          // A v7 user persisted as Unrestricted becomes REQUESTED-unrestricted
          // with no consent receipt → Rust runs them Sandboxed until they
          // acknowledge (consent_pending). A blob that already carries
          // `requestedAccessMode` (upgrade → rollback → upgrade) keeps it.
          const requested = normalizeAccessMode(state.requestedAccessMode ?? state.accessMode);
          state = {
            ...state,
            requestedAccessMode: requested,
            accessMode: LEGACY_ACCESS_MODE_SENTINEL,
          };
          version = 8;
        }
        return state;
      },
    },
  ),
);
