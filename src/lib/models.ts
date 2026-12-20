/**
 * Centralized model-metadata resolver.
 *
 * SINGLE SOURCE OF TRUTH = the vendored models.dev catalog
 * (`src/lib/generated/models-catalog.json`, refreshed by `npm run update-models`).
 * `getModelInfo(orionId)` route-parses the id then looks the model up in the
 * catalog — ZERO hand-typed context/cost numbers (the old hand-typed `MODELS`
 * table was hallucinated: e.g. `gpt-5.4` was 1M, the catalog has the real value).
 *
 * Claude is the ONE documented exception: its base-200K vs `[1m]`-1M window is an
 * Orion routing convention carried through the Pi `orion-anthropic` transport,
 * NOT a models.dev fact — so it stays a small sourced constant layered on the
 * catalog. See docs/architecture/model-catalog.md.
 *
 * PURE / Node-safe: no client store, no notification, and no UI-framework
 * imports — so tests can import it under Node. Consumed by the chat gauges
 * (ContextCircle / ContextUsageBar / ChatInput), the settings views
 * (AutomationSettingsView / RunDetail / CostByModelTable) and chatSettingsStore.
 *
 * Curation lives elsewhere: the SET of models Orion OFFERS (ids + provider
 * grouping + labels) is the one hand-maintained datum and lives in
 * `chatSettingsStore.MODEL_REGISTRY`; everything numeric joins from here. Adding a
 * model = `npm run update-models` + add one id to the registry + a Worker rate
 * entry; `npm run check-models` must pass (full checklist:
 * docs/development/adding-a-model.md). The TASK-005 staleness guard
 * (tests/unit/lib/models-catalog.spec.ts) fails loud if any offered id does
 * not resolve here.
 */

// Static import of the SLIM committed catalog — a derived subset of the full
// vendored models.dev snapshot (src/lib/generated/models-catalog.json)
// carrying only the models Orion resolves through the catalog path (offered
// MODEL_REGISTRY Pi ids + pinned test fixtures). models.ts sits in the chat
// startup chunk, so importing the full dump would bundle and parse the whole
// snapshot at app launch. Both files are regenerated together by `npm run update-models`
// (scripts/emit-slim-models-catalog.mjs derives the slim one — no network).
// An id absent from the slim file falls through to the DEFAULT path below,
// identical to a full-catalog miss.
import catalogJson from './generated/models-catalog.slim.json';

// ── Route parsing ────────────────────────────────────────────────────────────

/**
 * Engine route for an Orion model id. Mirror of the run-path resolution in
 * `src-tauri/sidecar/engine/model-router.mjs::routeModel`.
 */
export type ModelRoute = {
  engine: 'pi';
  provider: string;
  modelId: string;
  wants1M: boolean;
};

/**
 * Pure, Node-safe port of `engine/model-router.mjs::routeModel`.
 *
 * This is a DELIBERATE copy, not an import: the sidecar `.mjs` cannot be imported
 * into a pure frontend leaf (SSG bundle + no Node-only deps), and importing it
 * would also drag in the sidecar `constants.mjs` (PI_PROVIDERS set). The TASK-005
 * parity test asserts this stays behavior-equivalent to routeModel for every
 * offered id.
 *
 * Routing rules:
 *   - 'claude-*' / 'claude'                 => Pi via `orion-anthropic`
 *   - 'provider/model' or 'pi:provider/model' => Pi with provider identity intact
 *     where provider = the segment before the FIRST '/', and modelId = the FULL
 *     remainder (so 'openrouter/z-ai/glm-5.1' => provider 'openrouter',
 *     modelId 'z-ai/glm-5.1' — matching how models.dev keys openrouter sub-vendor
 *     models).
 *
 * INTENTIONAL DIVERGENCE FROM routeModel: routeModel's Pattern-3 gate
 * `PI_PROVIDERS.has(provider)` is OMITTED here. A pure frontend leaf cannot
 * import the sidecar PI_PROVIDERS set, and re-typing it would add a second
 * drift-prone list. parseModelRoute therefore treats ANY '/'-containing id as a
 * Pi route. This is safe because getModelInfo is only ever called on offered ids
 * or engine-emitted model strings — all already-valid Pi routes — never on
 * arbitrary user input. The runtime resolver rejects unknown providers; that
 * path is unreachable for the offered ids parsed here.
 */
export function parseModelRoute(orionId: string): ModelRoute | null {
  let trimmed = typeof orionId === 'string' ? orionId.trim() : '';
  if (!trimmed) {
    return {
      engine: 'pi',
      provider: 'orion-anthropic',
      modelId: DEFAULT_MODEL_ID.replace(/\[1m\]$/, ''),
      wants1M: false,
    };
  }

  const wants1M = trimmed.endsWith('[1m]');
  if (wants1M) trimmed = trimmed.slice(0, -'[1m]'.length);
  if (trimmed === 'claude') {
    return {
      engine: 'pi',
      provider: 'orion-anthropic',
      modelId: DEFAULT_MODEL_ID.replace(/\[1m\]$/, ''),
      wants1M,
    };
  }
  if (trimmed.startsWith('claude-')) {
    return { engine: 'pi', provider: 'orion-anthropic', modelId: trimmed, wants1M };
  }
  if (trimmed.startsWith('pi:')) trimmed = trimmed.slice(3);
  const slashIdx = trimmed.indexOf('/');
  if (slashIdx <= 0 || slashIdx === trimmed.length - 1) return null;
  return {
    engine: 'pi',
    provider: trimmed.slice(0, slashIdx),
    modelId: trimmed.slice(slashIdx + 1),
    wants1M,
  };
}

// ── Resolved metadata shape ──────────────────────────────────────────────────

/** USD costs per 1M tokens (mapped from the catalog's snake_case cost block). */
export interface ModelCost {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
}

/**
 * Where a resolved ModelInfo's numbers came from.
 * `'default'` means the resolver fell through (catalog miss AND no override) —
 * the TASK-005 staleness guard fails loud on any offered id that resolves to it.
 */
export type ModelInfoSource = 'claude' | 'catalog' | 'override' | 'default';

export interface ModelInfo {
  id: string;
  label: string;
  contextWindow: number;
  maxOutput?: number;
  cost?: ModelCost;
  /** Accepted input modalities, e.g. ['text','image','pdf']. */
  modalities?: string[];
  reasoning?: boolean;
  knowledgeCutoff?: string;
  source: ModelInfoSource;
}

export const DEFAULT_MODEL_ID = 'claude-sonnet-4-6[1m]';
export const DEFAULT_CONTEXT_LIMIT = 200_000;

// ── Claude routing constants (documented Orion convention, NOT a catalog lookup) ──
//
// Claude runs through Orion's Pi `orion-anthropic` transport. The 200K-vs-1M split is
// Orion's own `context-1m` beta routing choice (`[1m]` suffix → send the beta
// header → 1M; else Anthropic's 200K default window), so it stays an explicit,
// sourced constant rather than a blind models.dev lookup. See
// docs/architecture/model-catalog.md.
const CLAUDE_BASE_CONTEXT = 200_000;
const CLAUDE_1M_CONTEXT = 1_000_000;
const CLAUDE_LABELS: Record<string, string> = {
  'claude-sonnet-4-6[1m]': 'Sonnet 4.6 (1M)',
  'claude-sonnet-4-6': 'Sonnet 4.6',
  'claude-opus-4-6[1m]': 'Opus 4.6 (1M)',
  'claude-opus-4-6': 'Opus 4.6',
};

// ── MODEL_OVERRIDES — documented escape valve (D5) ────────────────────────────
//
// Consulted BEFORE the catalog so an offered id that models.dev has not yet
// published resolves to a SOURCED value instead of the DEFAULT fallback. Every
// entry MUST carry a cited source. Keep this minimal — only ids the live catalog
// lacks. The TASK-005 staleness guard treats an override as "resolved"; a NEW
// offered id is fixed by `npm run update-models` OR by adding a cited entry here,
// never by a silent default. Verified against the vendored catalog 2026-06-02.
export const MODEL_OVERRIDES: Record<string, Partial<ModelInfo>> = {
  // OpenAI Codex (ChatGPT-subscription OAuth) models. The `openai-codex` provider
  // is NOT in the vendored models.dev snapshot (src/lib/generated/models-catalog.json),
  // so these offered ids need cited overrides to resolve in the frontend metadata
  // layer. Metadata source: the exact pinned pi-ai bundled catalog
  // (getModels('openai-codex')); openai-codex provider not in models.dev vendored snapshot.
  'openai-codex/gpt-5.4': {
    contextWindow: 272_000,
    maxOutput: 128_000,
    label: 'GPT-5.4',
    reasoning: true,
  },
  'openai-codex/gpt-5.4-mini': {
    contextWindow: 272_000,
    maxOutput: 128_000,
    label: 'GPT-5.4 Mini',
    reasoning: true,
  },
  'openai-codex/gpt-5.3-codex-spark': {
    contextWindow: 128_000,
    maxOutput: 128_000,
    label: 'GPT-5.3 Codex Spark',
    reasoning: true,
  },
};

// ── Catalog adapter (models.dev shape → ModelInfo) ────────────────────────────

interface CatalogModel {
  name?: string;
  limit?: { context?: number; output?: number };
  cost?: { input?: number; output?: number; cache_read?: number; cache_write?: number };
  modalities?: { input?: string[]; output?: string[] };
  reasoning?: boolean;
  knowledge?: string;
}
interface CatalogProvider {
  models?: Record<string, CatalogModel>;
}

// Structural cast: avoids tsc materializing the JSON literal type
// and gives the resolver a typed view. The top-level `_meta` provenance key is
// never looked up as a provider (parseModelRoute only yields real provider slugs).
const CATALOG = catalogJson as unknown as Record<string, CatalogProvider>;

function lookupCatalogModel(provider: string, modelId: string): CatalogModel | undefined {
  return CATALOG[provider]?.models?.[modelId];
}

function adaptCatalogModel(id: string, m: CatalogModel): ModelInfo | null {
  const contextWindow = m.limit?.context;
  if (typeof contextWindow !== 'number' || !Number.isFinite(contextWindow)) return null;
  const cost: ModelCost | undefined = m.cost
    ? {
        input: m.cost.input ?? 0,
        output: m.cost.output ?? 0,
        ...(m.cost.cache_read != null ? { cacheRead: m.cost.cache_read } : {}),
        ...(m.cost.cache_write != null ? { cacheWrite: m.cost.cache_write } : {}),
      }
    : undefined;
  return {
    id,
    label: m.name ?? modelTail(id),
    contextWindow,
    maxOutput: m.limit?.output,
    cost,
    modalities: m.modalities?.input,
    reasoning: m.reasoning,
    knowledgeCutoff: m.knowledge,
    source: 'catalog',
  };
}

/** Slug after the last `/` (Pi ids), else the id itself. Label fallback only. */
function modelTail(id: string): string {
  const i = id.lastIndexOf('/');
  return i >= 0 ? id.slice(i + 1) : id;
}

// ── Resolver (the single entry point) ─────────────────────────────────────────

/**
 * Resolve full metadata for an Orion model id.
 *
 * Resolution order:
 *   (1) Bare Claude id     → documented Orion routing constant (200K / [1m]→1M)
 *   (2) MODEL_OVERRIDES    → cited escape valve for ids the catalog lacks
 *   (3) vendored catalog   → catalog[provider].models[modelId] (real numbers)
 *   (4) DEFAULT fallback   → source 'default' (the staleness guard fails on it)
 *
 * Always returns a ModelInfo with a finite `contextWindow` (never null/NaN); the
 * `source` field discriminates a real resolution from the DEFAULT fallback.
 */
export function getModelInfo(orionId: string): ModelInfo {
  const id = (orionId ?? '').trim();
  const bareId = id.endsWith('[1m]') ? id.slice(0, -'[1m]'.length) : id;

  // (1) Bare Claude metadata identity is independent of its Pi transport.
  if (!bareId || bareId === 'claude' || bareId.startsWith('claude-')) {
    const contextWindow = id.endsWith('[1m]') ? CLAUDE_1M_CONTEXT : CLAUDE_BASE_CONTEXT;
    return {
      id,
      label: CLAUDE_LABELS[id] ?? modelTail(id),
      contextWindow,
      reasoning: true,
      source: 'claude',
    };
  }

  const route = parseModelRoute(id);

  // (2) MODEL_OVERRIDES — consulted BEFORE the catalog (cited sources).
  // The `...override` spread surfaces EVERY field present on the entry
  // (contextWindow, maxOutput, label, AND modalities) over the base defaults —
  // so a multimodal override (e.g. xai/grok-4 → ['text','image']) makes
  // modelSupportsAttachments see its input modalities instead of treating it as
  // text-only. Base defaults only fill fields the override omits.
  const override = MODEL_OVERRIDES[id];
  if (override) {
    return {
      id,
      label: modelTail(id),
      contextWindow: DEFAULT_CONTEXT_LIMIT,
      ...override,
      source: 'override',
    };
  }

  // (3) Vendored models.dev catalog. provider + modelId from parseModelRoute;
  //     modelId is the FULL remainder, so openrouter/z-ai/glm-5.1 looks up
  //     provider 'openrouter' + modelId 'z-ai/glm-5.1'.
  const entry = route ? lookupCatalogModel(route.provider, route.modelId) : undefined;
  if (entry) {
    const adapted = adaptCatalogModel(id, entry);
    if (adapted) return adapted;
  }

  // (4) Unresolved → DEFAULT. `source: 'default'` makes the TASK-005 guard fail loud.
  return { id, label: modelTail(id), contextWindow: DEFAULT_CONTEXT_LIMIT, source: 'default' };
}

// ── Attachment-modality guard ─────────────────────────────────────────────────

/**
 * Pre-send modality guard: does the selected model accept the attached block
 * types?
 *
 * `blockTypes` are the attachment block kinds in the outgoing turn:
 *   - 'image'    → catalog modality 'image'
 *   - 'document' → catalog modality 'pdf'  (the models.dev vocabulary uses 'pdf',
 *                  NOT 'document'; mapping is handled HERE so callers pass the
 *                  attachment-block kind verbatim)
 *
 * Modality source = `getModelInfo(orionId).modalities`, which is a FLAT
 * `string[]` of INPUT modalities (the resolver already flattens the catalog's
 * `{input,output}` to the input array — `.modalities.input` does NOT exist).
 * Catalog vocabulary is exactly `['text','image','video','pdf','audio']`.
 *
 * Two special cases:
 *   - bare Claude metadata (`source: 'claude'`): `getModelInfo` does NOT populate
 *     `modalities` (the 200K/1M window is the only Orion routing fact it carries),
 *     but every offered Claude model accepts image + pdf. So a Claude route is
 *     treated as supporting BOTH image and document. (Never block the default.)
 *   - Missing / empty modalities on a NON-Claude (Pi) route: treated
 *     conservatively as text-only — image/document are unsupported.
 *
 * Pure, no network. Returns `{ ok, unsupported }` where `unsupported` lists the
 * block types the model cannot read (empty when `ok`).
 */
export function modelSupportsAttachments(
  orionId: string,
  blockTypes: ('image' | 'document')[],
): { ok: boolean; unsupported: ('image' | 'document')[] } {
  const types = Array.from(new Set(blockTypes));
  if (types.length === 0) return { ok: true, unsupported: [] };

  const info = getModelInfo(orionId);

  // Bare Claude metadata — no catalog modalities populated, but all offered Claude
  // models accept image + pdf. Never block the default multimodal model.
  if (info.source === 'claude') return { ok: true, unsupported: [] };

  const modalities = info.modalities ?? [];
  const supports = (blockType: 'image' | 'document'): boolean => {
    const mapped = blockType === 'document' ? 'pdf' : 'image';
    return modalities.includes(mapped);
  };

  const unsupported = types.filter((t) => !supports(t));
  return { ok: unsupported.length === 0, unsupported };
}

// ── Backward-compatible helpers (delegate to the resolver) ────────────────────

/**
 * Get the display label for a model ID (catalog name, documented Claude label,
 * cited override label, or the slug tail as a last resort).
 */
export function getModelLabel(modelId: string): string {
  return getModelInfo(modelId).label;
}

/**
 * Get the context-window limit for a model ID — delegates to the resolver.
 *
 * NOTE: the previous slug-tail fallback (matching a provider-stripped id like
 * `gpt-5.4` against the offered set) was REMOVED. It is ambiguous against the
 * full models.dev catalog (the same modelId exists under many providers with
 * different windows).
 * The runtime gauge now reads the engine-supplied `contextWindow` off the
 * `complete` event (TASK-004), and the pre-turn picker always passes the FULL
 * orion id from the store, so both correct paths are preserved. An unresolved /
 * empty id falls back to DEFAULT_CONTEXT_LIMIT, as before.
 */
export function getContextLimit(modelId: string | null | undefined): number {
  if (!modelId || !modelId.trim()) return DEFAULT_CONTEXT_LIMIT;
  return getModelInfo(modelId).contextWindow;
}
