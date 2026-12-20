/**
 * neighborhoodProse — LLM-backed 2-hop prose for the surrounding-hover popover.
 *
 * Pipeline (ISS-20260419-021 / S-6):
 *
 *   entityId
 *     → getSurroundingNeighborhood(entityId)             (Tauri, data-only)
 *     → resolveEntity(entityId) for focus name + kind    (existing resolver)
 *     → sha256(focus + sorted neighborEntityIds + sorted chunkIds)
 *     → LRU cache lookup (unless forceRegenerate)
 *     → on miss: POST to Worker `/gemini/*` proxy with the system prompt
 *         (fetched once, cached in-module) + JSON neighborhood payload
 *     → parse `// cited: a, b, c` appendix → { prose, citedChunkIds }
 *     → cache insert, return { prose, citedChunkIds, neighborhoodContentHash,
 *         generatedAt, fromCache: false }
 *
 * The LRU cache is in-module (not persisted) — rehydrating on app restart is
 * cheap and avoids a schema migration. `memory_edges` mutations clear the
 * cache coarsely via the global `orion:para-mutation` event (listened to
 * once on first call).
 *
 * NOT wired into Rust/sidecar: the Worker `/gemini/*` proxy is already
 * callable from the frontend using the device id, so a round-trip through
 * the sidecar would only add latency.
 */

import {
  getSurroundingNeighborhood,
  type MemoryEdgeRow,
  type MemorySurroundingNeighborhood,
} from "@/lib/ipc/memory";
import { resolveEntity } from "@/lib/memory/resolveEntity";

// ────────────────────────────────────────────────────────────────────────
// Types
// ────────────────────────────────────────────────────────────────────────

export interface NeighborhoodProseResult {
  prose: string;
  citedChunkIds: string[];
  neighborhoodContentHash: string;
  generatedAt: string;
  fromCache: boolean;
}

// ────────────────────────────────────────────────────────────────────────
// LRU cache — Map iteration preserves insertion order; we move-to-front on
// read (delete+set) to keep recency ordering cheap (O(1) per op).
// ────────────────────────────────────────────────────────────────────────

const MAX_CACHE_ENTRIES = 100;
const cache = new Map<string, NeighborhoodProseResult>();

function cacheKey(entityId: string, hash: string): string {
  return `${entityId}|${hash}`;
}

function cacheGet(key: string): NeighborhoodProseResult | null {
  const v = cache.get(key);
  if (!v) return null;
  // move-to-front
  cache.delete(key);
  cache.set(key, v);
  return v;
}

function cacheSet(key: string, value: NeighborhoodProseResult): void {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, value);
  while (cache.size > MAX_CACHE_ENTRIES) {
    // Evict oldest (first key in Map insertion order).
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/** Clear all cached prose. Primarily for tests and manual invalidation. */
export function clearNeighborhoodProseCache(): void {
  cache.clear();
}

let mutationListenerInstalled = false;
function ensureMutationListener(): void {
  if (mutationListenerInstalled) return;
  if (typeof window === "undefined") return;
  // Coarse eviction: any PARA/memory-edge mutation invalidates everything.
  // Cheap to regenerate so coarseness is fine for v1.
  window.addEventListener("orion:para-mutation", () => cache.clear());
  window.addEventListener("orion:memory-edge-mutation", () => cache.clear());
  mutationListenerInstalled = true;
}

// ────────────────────────────────────────────────────────────────────────
// Hashing — SHA-256 via SubtleCrypto when available, simple fallback otherwise
// ────────────────────────────────────────────────────────────────────────

async function hashNeighborhood(
  focusEntityId: string,
  neighborhood: MemorySurroundingNeighborhood,
): Promise<string> {
  const entitySet = new Set<string>();
  entitySet.add(focusEntityId);
  // 2e: the neighbor is `neighborId` (reverse edges have `toId === focus`);
  // using `toId` would collapse reverse neighbors into the focus and collide
  // the cache key.
  for (const e of neighborhood.hop1) entitySet.add(e.neighborId);
  for (const parentEdges of Object.values(neighborhood.hop2ByParent)) {
    for (const e of parentEdges) entitySet.add(e.neighborId);
  }
  const entityIds = [...entitySet].sort();
  const chunkIds = neighborhood.chunks.map((c) => c.chunkId).sort();
  const payload = `${focusEntityId}\n${entityIds.join(",")}\n${chunkIds.join(",")}`;

  if (
    typeof globalThis !== "undefined" &&
    typeof globalThis.crypto !== "undefined" &&
    globalThis.crypto.subtle
  ) {
    const buf = new TextEncoder().encode(payload);
    const digest = await globalThis.crypto.subtle.digest("SHA-256", buf);
    return [...new Uint8Array(digest)]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }
  // Non-crypto fallback — djb2. Only used in SSR/test environments where
  // SubtleCrypto isn't wired; correctness here is "stable hash", not secure.
  let h = 5381;
  for (let i = 0; i < payload.length; i++) {
    h = ((h << 5) + h + payload.charCodeAt(i)) | 0;
  }
  return `djb2_${(h >>> 0).toString(16)}`;
}

// ────────────────────────────────────────────────────────────────────────
// Prompt loading — returns the inline FALLBACK_PROMPT (the runtime source of
// truth; there is no network fetch). The static mirror lives at
// `prompts/tasks/memory-surrounding-prose.md` — a drift-guarded copy that is
// NOT loaded at runtime and NOT swept into the agent system prompt (it lives
// in prompts/tasks/, not prompts/system/ — see Phase 5.1f). Tests override via
// `__setSurroundingPromptForTest()`.
// ────────────────────────────────────────────────────────────────────────

let cachedPrompt: string | null = null;
let overridePrompt: string | null = null;

export function __setSurroundingPromptForTest(text: string | null): void {
  overridePrompt = text;
  cachedPrompt = null;
}

async function loadPrompt(): Promise<string> {
  if (overridePrompt !== null) return overridePrompt;
  if (cachedPrompt !== null) return cachedPrompt;

  // Inline prompt — the runtime source of truth (the UI must never fail
  // because a static file is missing). Ships identical content to the
  // drift-guarded mirror at prompts/tasks/memory-surrounding-prose.md.
  cachedPrompt = FALLBACK_PROMPT;
  return cachedPrompt;
}

const FALLBACK_PROMPT = `You are writing a neighborhood summary for an entity in the user's personal archive. This prose appears in a hover popover when the user hovers a mention of that entity in their own writing.

Voice: second-person archive. Speak TO the user about what you have observed about how this entity connects to the rest of their work. Plain prose. No rhetorical flourish.

Constraints:
- 50 to 70 words exactly
- Straight quotes only ("..."), never curly quotes
- No italics markup of any kind
- No em-dashes at the start of a sentence
- No hedging language; if evidence is thin, say so plainly ("the connection is light")
- Reference 2 to 3 closely-connected entity names by wrapping them in **strong** markdown
- Factual. Do not invent connections
- Never refer to this as a "neighborhood" or "graph"
- After the prose, on a new line, emit: // cited: chunk-id-1, chunk-id-2

Return ONLY the prose followed by the // cited: line. No preamble, no JSON, no markdown fences.`;

// ────────────────────────────────────────────────────────────────────────
// Worker proxy config
// ────────────────────────────────────────────────────────────────────────

const DEFAULT_WORKER_URL = process.env.NEXT_PUBLIC_ORION_PROXY_URL ?? "";

interface ProseGeneratorDeps {
  /** Override for tests. Returns `{ prose, citedChunkIds }`. */
  callLlm?: (systemPrompt: string, userMessage: string) => Promise<string>;
  /** Override device id source for tests. */
  getDeviceId?: () => Promise<string>;
  /** Worker base URL override. */
  workerUrl?: string;
}

async function defaultGetDeviceId(): Promise<string> {
  const { getDeviceId } = await import("@/lib/ipc/device");
  return getDeviceId();
}

/**
 * POST to the Worker `/gemini/v1beta/models/.../generateContent` proxy.
 *
 * The Worker swaps the device id (via `x-goog-api-key`) for the real
 * Google API key server-side. Model id is the literal
 * `google/gemini-2.5-flash` — strip the `google/` prefix for the Gemini API
 * URL.
 */
async function callGeminiViaWorker(
  systemPrompt: string,
  userMessage: string,
  deps: ProseGeneratorDeps = {},
): Promise<string> {
  const workerUrl = (deps.workerUrl ?? DEFAULT_WORKER_URL).trim();
  if (!workerUrl) {
    throw new Error("Archive prose cloud proxy is not configured in local standalone mode.");
  }
  const deviceId = await (deps.getDeviceId ?? defaultGetDeviceId)();
  // Use the cheapest routine-summary model (see cron-engine-routing.md).
  // Hardcoded literal — this prose generator is not user-configurable.
  const rawModel = "google/gemini-2.5-flash";
  const modelPath = rawModel.includes("/")
    ? rawModel.split("/").slice(1).join("/")
    : rawModel;

  const url = `${workerUrl}/gemini/v1beta/models/${modelPath}:generateContent`;
  const body = {
    systemInstruction: { parts: [{ text: systemPrompt }] },
    contents: [{ role: "user", parts: [{ text: userMessage }] }],
    generationConfig: {
      temperature: 0.2,
      maxOutputTokens: 220,
      responseMimeType: "text/plain",
    },
  };

  const resp = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": deviceId,
    },
    body: JSON.stringify(body),
  });

  if (!resp.ok) {
    throw new Error(
      `Worker /gemini returned ${resp.status}: ${await safeText(resp)}`,
    );
  }

  const json = (await resp.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
    }>;
  };
  const text =
    json.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ??
    "";
  if (!text.trim()) {
    throw new Error("Empty LLM response");
  }
  return text;
}

async function safeText(resp: Response): Promise<string> {
  try {
    return await resp.text();
  } catch {
    return "<unreadable>";
  }
}

// ────────────────────────────────────────────────────────────────────────
// Output parsing — strip the `// cited: …` appendix, extract chunk ids
// ────────────────────────────────────────────────────────────────────────

export function parseLlmOutput(raw: string): {
  prose: string;
  citedChunkIds: string[];
} {
  const trimmed = raw.trim();
  const match = trimmed.match(/\n\s*\/\/\s*cited:\s*(.+)$/im);
  if (!match) return { prose: trimmed, citedChunkIds: [] };
  const prose = trimmed.slice(0, match.index).trim();
  const citedChunkIds = match[1]
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  return { prose, citedChunkIds };
}

// ────────────────────────────────────────────────────────────────────────
// Payload builder
// ────────────────────────────────────────────────────────────────────────

function compactEdge(e: MemoryEdgeRow): Record<string, unknown> {
  return {
    // 2e: describe the neighbor opposite the focus (`neighborId`), not `toId`
    // — a reverse edge has `toId === focus`, which would mislead the LLM.
    to: e.neighborId,
    type: e.edgeType,
    strength: Number(e.strength.toFixed(2)),
    source: e.source,
  };
}

async function buildUserMessage(
  focusEntityId: string,
  neighborhood: MemorySurroundingNeighborhood,
): Promise<string> {
  const focus = await resolveEntity(focusEntityId);
  const focusName = focus?.name ?? focusEntityId;
  const focusKind = focus?.paraType ?? "entity";

  const hop1 = neighborhood.hop1.map(compactEdge);
  const hop2ByParent: Record<string, unknown[]> = {};
  for (const [parent, edges] of Object.entries(neighborhood.hop2ByParent)) {
    hop2ByParent[parent] = edges.map(compactEdge);
  }
  const chunks = neighborhood.chunks.map((c) => ({
    id: c.chunkId,
    entity: c.entityId,
    text: c.text,
  }));

  const payload = {
    focus: {
      entityId: focusEntityId,
      entityName: focusName,
      entityKind: focusKind,
    },
    hop1,
    hop2ByParent,
    chunks,
  };

  return `Focus: ${focusName} (${focusKind})\n\nNeighborhood JSON:\n${JSON.stringify(payload, null, 2)}\n\nWrite the 50-70 word prose followed by the // cited: line.`;
}

// ────────────────────────────────────────────────────────────────────────
// Public API
// ────────────────────────────────────────────────────────────────────────

/**
 * Generate (or fetch from cache) a 50-70 word prose summary of the 2-hop
 * neighborhood around `entityId`.
 *
 * @param entityId          `<paraType>:<id>` key
 * @param forceRegenerate   Bypass cache and force a fresh LLM call
 * @param deps              Test seams (LLM callable + device id + worker URL)
 */
export async function getNeighborhoodProse(
  entityId: string,
  forceRegenerate = false,
  deps: ProseGeneratorDeps = {},
): Promise<NeighborhoodProseResult> {
  ensureMutationListener();

  const neighborhood = await getSurroundingNeighborhood(entityId);
  const hash = await hashNeighborhood(entityId, neighborhood);
  const key = cacheKey(entityId, hash);

  if (!forceRegenerate) {
    const hit = cacheGet(key);
    if (hit) return { ...hit, fromCache: true };
  }

  const systemPrompt = await loadPrompt();
  const userMessage = await buildUserMessage(entityId, neighborhood);

  const caller = deps.callLlm ?? callGeminiViaWorker;
  const raw = await caller(systemPrompt, userMessage, deps as never);

  const { prose, citedChunkIds } = parseLlmOutput(raw);

  const result: NeighborhoodProseResult = {
    prose,
    citedChunkIds,
    neighborhoodContentHash: hash,
    generatedAt: new Date().toISOString(),
    fromCache: false,
  };
  cacheSet(key, result);
  return result;
}
