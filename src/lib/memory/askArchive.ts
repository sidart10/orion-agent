/**
 * askArchive — Ask-the-Archive orchestrator (ISS-20260419-022 / S-8).
 *
 * Pipeline:
 *
 *   query
 *     → memory_search (hybrid, include_related=true, top-20 chunks)
 *     → compose user message with numbered chunks + archive-voice prompt
 *     → POST to Worker `/gemini/*` proxy (device-auth)
 *         default model: google/gemini-2.5-flash (heartbeat tier)
 *         optional override: claude-sonnet-4-6 for deep queries
 *     → parse response: extract superscript citations + Sources list
 *     → return { answer, citations, generatedAt, modelUsed, fromCache }
 *
 * Cache: 72h LRU keyed on (normalizedQuery + model). Pinned answers skip the
 * cache (they live in memory_chunks via memory_store). Unpinned answers
 * evict naturally once the 72h window closes.
 *
 * Why frontend-direct, not through the sidecar: the Worker `/gemini/*`
 * proxy is already callable from the frontend with the device id (same
 * pattern as `neighborhoodProse.ts`). A round-trip through the sidecar
 * would only add latency. The in-memory LRU is intentional — rehydrating
 * across restarts is cheap and avoids a schema migration.
 */

import { invoke } from "@tauri-apps/api/core";

// ────────────────────────────────────────────────────────────────────────
// Types
// ────────────────────────────────────────────────────────────────────────

/** Minimum shape we need from `memory_search`. The real result has more fields. */
export interface AskArchiveChunk {
  chunkId: string;
  snippet: string;
  path: string | null;
  entityId: string | null;
  entityType: string | null;
  score: number;
}

/** One parsed citation — the superscript marker + its source chunk. */
export interface Citation {
  /** Unicode superscript character, e.g. "¹" "²" "³". */
  marker: string;
  /** 1-based index of the retrieved chunk (matches `[N]` in the prompt). */
  index: number;
  /** Chunk id from `memory_search`. */
  chunkId: string;
  /** Display name of the entity (fallback: entityId or "Archive"). */
  entityName: string;
  /** Short excerpt as emitted by the LLM in the Sources list. */
  excerpt: string;
  /** Human-readable timestamp from the Sources list (e.g. "April 14"). */
  timestamp: string;
}

export interface AskArchiveOptions {
  /** Override the default heartbeat model (`google/gemini-2.5-flash`). */
  modelOverride?: string;
  /** Bypass the 72h in-memory cache. */
  forceRefresh?: boolean;
}

export interface AskArchiveResult {
  answer: string;
  citations: Citation[];
  generatedAt: string;
  modelUsed: string;
  fromCache: boolean;
  /** Total chunks returned by retrieval (not the number used). */
  chunksRetrieved: number;
}

// ────────────────────────────────────────────────────────────────────────
// Models
// ────────────────────────────────────────────────────────────────────────

export const DEFAULT_ASK_MODEL = "google/gemini-2.5-flash";
export const SONNET_ASK_MODEL = "claude-sonnet-4-6";

// Unicode superscript digits, in order. Index 0 unused.
const SUPERSCRIPTS = ["", "¹", "²", "³", "⁴", "⁵", "⁶", "⁷", "⁸", "⁹"] as const;

// ────────────────────────────────────────────────────────────────────────
// Cache — 72h TTL in-memory LRU
// ────────────────────────────────────────────────────────────────────────

const CACHE_TTL_MS = 72 * 60 * 60 * 1000; // 72 hours
const MAX_CACHE_ENTRIES = 50;

interface CacheEntry {
  result: AskArchiveResult;
  storedAt: number;
}

const cache = new Map<string, CacheEntry>();

function normalizeQuery(query: string): string {
  return query.trim().toLowerCase().replace(/\s+/g, " ");
}

function cacheKey(query: string, model: string): string {
  return `${model}::${normalizeQuery(query)}`;
}

function cacheGet(key: string): AskArchiveResult | null {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.storedAt > CACHE_TTL_MS) {
    cache.delete(key);
    return null;
  }
  // move-to-front for LRU
  cache.delete(key);
  cache.set(key, entry);
  return { ...entry.result, fromCache: true };
}

function cacheSet(key: string, result: AskArchiveResult): void {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, { result, storedAt: Date.now() });
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/** Clear all cached answers. Primarily for tests and manual invalidation. */
export function clearAskArchiveCache(): void {
  cache.clear();
}

// ────────────────────────────────────────────────────────────────────────
// Retrieval
// ────────────────────────────────────────────────────────────────────────

/** Minimal IPC shim — calls `memory_search` with hybrid + include_related. */
async function retrieveChunks(query: string): Promise<AskArchiveChunk[]> {
  const results = await invoke<Array<Record<string, unknown>>>(
    "memory_search",
    {
      query,
      maxResults: 20,
      includeRelated: true,
      minScore: 0.25,
    },
  );

  return results.map((r) => ({
    chunkId: String(r.chunkId ?? ""),
    snippet: String(r.snippet ?? ""),
    path: r.path == null ? null : String(r.path),
    entityId: r.entityId == null ? null : String(r.entityId),
    entityType: r.entityType == null ? null : String(r.entityType),
    score: typeof r.score === "number" ? r.score : 0,
  }));
}

// ────────────────────────────────────────────────────────────────────────
// Prompt assembly
// ────────────────────────────────────────────────────────────────────────

/**
 * The archive-voice system prompt. Kept inline so the frontend never fails
 * because a static file is missing (same pattern as neighborhoodProse).
 * Mirrors `prompts/tasks/memory-archive-voice.md`; update both together. (This
 * is the runtime source — the static file is a drift-guarded mirror, not loaded
 * at runtime; it lives in prompts/tasks/, NOT prompts/system/, so it is not
 * swept into the agent system prompt. See Phase 5.1f.)
 */
export const ARCHIVE_VOICE_PROMPT = `You are the voice of the user's personal archive. The user has asked you a question. You have been handed chunks retrieved from their own notes, decisions, and project writing. Answer in the archive's own voice.

VOICE RULES:
- MUST use second person ("you", "your") throughout.
- MUST end every sentence with a period.
- MUST name specific entities, dates, names, and commit hashes exactly as they appear in the retrieved chunks.
- MUST cite every factual claim with a Unicode superscript marker (¹ ² ³ ⁴ ⁵ ⁶ ⁷ ⁸ ⁹) numbered in order of first reference.
- MUST keep the answer to 3 to 4 paragraphs. Each paragraph 3 to 6 sentences of plain prose.
- MUST use straight quotes ("..."), never curly quotes.

NEVER RULES:
- NEVER use italics (no *emphasis*, no _word_, no <i>).
- NEVER use bullet points, dashes, or numbered lists in the answer body.
- NEVER bold key terms (**word** forbidden inside the answer).
- NEVER use emoji anywhere.
- NEVER hedge ("perhaps", "possibly", "it seems", "may have"). If the source hedges, report that.
- NEVER use first person ("I think", "I believe"). The archive has no self.
- NEVER invent a citation. If a claim is not in the retrieved chunks, omit it.
- NEVER use em-dashes at the start of a sentence.
- NEVER call this a "search", "retrieval", "query", or "neighborhood".

CITATION PROTOCOL:
Place each superscript immediately after the claim-bearing sentence's period (no space). Number in order of first reference.

After the final paragraph, emit a blank line, then exactly "---" on its own line, then a blank line, then "Sources:" on its own line, then numbered entries in this shape, one per line:

  1. <entityName> · <timestamp> — "<first 8 to 14 words of the chunk as a straight-quoted excerpt>"

The number of entries MUST equal the highest superscript used. Do not cite unused chunks. Do not skip numbers.

WHEN CONTEXT IS INSUFFICIENT:
Say so plainly in the archive voice, in 1-2 paragraphs. Still emit "---" and "Sources:", but below Sources write "(no citations in the answer above)" on its own line instead of numbered entries.

OUTPUT SHAPE:
Return ONLY the answer body + "---" separator + "Sources:" list. No preamble. No epilogue. No JSON, no fences, no headers.

FEW-SHOT:
Question: What shifted about the Acme launch between Q1 and Q3?

Correct output:
You spent the first quarter of the year treating Acme as a classic enterprise motion, slow and pitched through a senior buyer. By April, two of your notes record a clear pivot: the interviews were telling you the buyer was operational, not executive, and the product would sell itself once the right person saw it run.¹ You rewrote the positioning around that person and shortened the first-touch flow.

By June the shift had spread past positioning. You cut two features that had been scoped in January and replaced them with a single reconcile-on-save path that Sam had been arguing for since February.² The argument, which had been hard to hear earlier, became obvious once the customer calls lined up behind it.

Between June and September the tone of your writing changes. The January notes are careful and anxious about coverage. The September notes are confident and mostly about where the product disappoints in real usage.³ You stopped writing about Acme as a launch and started writing about it as a product you were shipping to people.

---

Sources:
1. Acme — buyer persona revision · April 14 — "The interviews kept pointing to the operational user, not the VP."
2. Scope cut — admin surface & SCIM · June 3 — "Reconcile-on-save covers 80% of the admin surface without the cost of role modeling."
3. Q3 retro — what changed about Acme · September 28 — "The product disappoints at the edges we used to ignore."`;

/** Build the user message that lists the retrieved chunks by number. */
export function buildUserMessage(
  query: string,
  chunks: AskArchiveChunk[],
): string {
  if (chunks.length === 0) {
    return `${query}\n\n---RETRIEVED CONTEXT---\n(no chunks retrieved)`;
  }
  const lines = chunks.map((c, i) => {
    const entity = entityDisplayName(c);
    const timestamp = "archive";
    const body = c.snippet.trim().replace(/\s+/g, " ");
    return `[${i + 1}] ${entity} (${timestamp}): ${body}`;
  });
  return `${query}\n\n---RETRIEVED CONTEXT---\n${lines.join("\n\n")}`;
}

function entityDisplayName(chunk: AskArchiveChunk): string {
  if (chunk.entityId) {
    const parts = chunk.entityId.split(":");
    if (parts.length === 2) return parts[1].replace(/[-_]+/g, " ");
    return chunk.entityId;
  }
  if (chunk.path) {
    const base = chunk.path.split("/").pop() ?? chunk.path;
    return base.replace(/\.[a-z]+$/i, "");
  }
  return "Archive";
}

// ────────────────────────────────────────────────────────────────────────
// LLM call — Worker /gemini proxy (same pattern as neighborhoodProse)
// ────────────────────────────────────────────────────────────────────────

const DEFAULT_WORKER_URL = process.env.NEXT_PUBLIC_ORION_PROXY_URL ?? "";

export interface AskArchiveDeps {
  /** Override for tests — returns the raw LLM string. */
  callLlm?: (
    systemPrompt: string,
    userMessage: string,
    model: string,
  ) => Promise<string>;
  /** Override for tests — returns a chunk list. */
  retrieve?: (query: string) => Promise<AskArchiveChunk[]>;
  /** Override device id source for tests. */
  getDeviceId?: () => Promise<string>;
  /** Override Worker base URL for tests. */
  workerUrl?: string;
}

async function defaultGetDeviceId(): Promise<string> {
  const { getDeviceId } = await import("@/lib/ipc/device");
  return getDeviceId();
}

async function callGeminiViaWorker(
  systemPrompt: string,
  userMessage: string,
  model: string,
  deps: AskArchiveDeps = {},
): Promise<string> {
  const workerUrl = (deps.workerUrl ?? DEFAULT_WORKER_URL).trim();
  if (!workerUrl) {
    throw new Error("Ask Archive cloud proxy is not configured in local standalone mode.");
  }
  const deviceId = await (deps.getDeviceId ?? defaultGetDeviceId)();

  const modelPath = model.includes("/")
    ? model.split("/").slice(1).join("/")
    : model;
  const url = `${workerUrl}/gemini/v1beta/models/${modelPath}:generateContent`;
  const body = {
    systemInstruction: { parts: [{ text: systemPrompt }] },
    contents: [{ role: "user", parts: [{ text: userMessage }] }],
    generationConfig: {
      temperature: 0.3,
      maxOutputTokens: 1400,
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
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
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
// Response parsing — extract answer body + Sources list
// ────────────────────────────────────────────────────────────────────────

export interface ParsedAskResponse {
  answer: string;
  sources: Array<{
    index: number;
    entityName: string;
    timestamp: string;
    excerpt: string;
  }>;
}

/**
 * Parse the LLM response into the answer body and a structured Sources list.
 *
 * The contract is:
 *
 *   <body paragraphs>
 *
 *   ---
 *
 *   Sources:
 *   1. <entityName> · <timestamp> — "<excerpt>"
 *   2. ...
 *
 * The separator is tolerant: `---` on its own line. The Sources header is
 * case-insensitive. Excerpt quote marks are stripped. If no Sources block
 * is found, returns answer=body, sources=[].
 */
export function parseAskResponse(raw: string): ParsedAskResponse {
  const trimmed = raw.trim();

  // Split on "---" separator (on its own line OR preceded/followed by whitespace).
  const sepMatch = trimmed.match(/\n\s*-{3,}\s*\n/);
  if (!sepMatch || sepMatch.index === undefined) {
    return { answer: trimmed, sources: [] };
  }
  const answer = trimmed.slice(0, sepMatch.index).trim();
  const rest = trimmed.slice(sepMatch.index + sepMatch[0].length);

  // Locate "Sources:" header (case-insensitive).
  const headerMatch = rest.match(/^\s*sources\s*:?\s*$/im);
  if (!headerMatch || headerMatch.index === undefined) {
    return { answer, sources: [] };
  }
  const afterHeader = rest.slice(headerMatch.index + headerMatch[0].length);

  const sources: ParsedAskResponse["sources"] = [];
  // Line pattern: "1. <entity> · <timestamp> — <excerpt>"
  // Accept en-dash, em-dash, or hyphen as the separator between metadata and excerpt.
  const lineRe = /^\s*(\d+)\.\s+(.+?)$/gm;
  let m: RegExpExecArray | null;
  while ((m = lineRe.exec(afterHeader)) !== null) {
    const index = Number.parseInt(m[1], 10);
    const body = m[2].trim();
    if (!Number.isFinite(index)) continue;

    // Split on em-dash / en-dash / " — " / " - "
    const dashIdx = firstDashIndex(body);
    let meta: string;
    let excerpt: string;
    if (dashIdx >= 0) {
      meta = body.slice(0, dashIdx).trim();
      excerpt = body.slice(dashIdx + 1).trim();
    } else {
      meta = body;
      excerpt = "";
    }

    // Split meta on middle-dot / " · " / " | " for entity vs timestamp.
    const centerDotIdx = meta.search(/[·|]/);
    let entityName: string;
    let timestamp: string;
    if (centerDotIdx >= 0) {
      entityName = meta.slice(0, centerDotIdx).trim();
      timestamp = meta.slice(centerDotIdx + 1).trim();
    } else {
      entityName = meta;
      timestamp = "";
    }

    // Strip surrounding quotes on excerpt.
    excerpt = excerpt
      .replace(/^["“”']+/, "")
      .replace(/["“”']+$/, "")
      .trim();

    sources.push({ index, entityName, timestamp, excerpt });
  }

  return { answer, sources };
}

/**
 * Index of the "excerpt separator" dash.
 *
 * Entity names themselves often contain em-dashes ("Acme — buyer persona
 * revision"), so we can't just take the first one. Prefer a dash that is
 * followed by whitespace + a quote character (the excerpt opens with "…").
 * Fall back to the LAST em-dash / en-dash / spaced hyphen in the string.
 */
function firstDashIndex(s: string): number {
  // Primary: dash followed by whitespace + quote.
  const quoted = s.match(/[—–\s]-?\s*["“”']/);
  if (quoted && quoted.index !== undefined) {
    // Walk the match back to the dash character itself.
    const start = quoted.index;
    for (let i = start; i < Math.min(s.length, start + 4); i++) {
      const ch = s[i];
      if (ch === "—" || ch === "–") return i;
      if (ch === "-" && i > 0 && s[i - 1] === " ") return i;
    }
  }
  // Fallback: LAST em-dash / en-dash / spaced hyphen.
  let last = -1;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "—" || ch === "–") last = i;
    else if (ch === "-" && i > 0 && s[i - 1] === " ") last = i;
  }
  return last;
}

// ────────────────────────────────────────────────────────────────────────
// Citation wiring — match Sources entries back to retrieved chunks
// ────────────────────────────────────────────────────────────────────────

export function buildCitations(
  parsed: ParsedAskResponse,
  chunks: AskArchiveChunk[],
): Citation[] {
  return parsed.sources
    .filter((s) => s.index >= 1 && s.index <= chunks.length)
    .map((s) => {
      const chunk = chunks[s.index - 1];
      return {
        marker: SUPERSCRIPTS[Math.min(s.index, 9)] ?? `[${s.index}]`,
        index: s.index,
        chunkId: chunk.chunkId,
        entityName: s.entityName || entityDisplayName(chunk),
        excerpt: s.excerpt,
        timestamp: s.timestamp,
      };
    });
}

// ────────────────────────────────────────────────────────────────────────
// Public API
// ────────────────────────────────────────────────────────────────────────

/**
 * Ask the archive a question. Returns archive-voice prose with citations.
 *
 * Cache: the same query (case-insensitive, whitespace-collapsed) within 72
 * hours returns the cached answer unless `options.forceRefresh = true`.
 *
 * Errors are thrown up — callers wrap in their own error UI. The archive-
 * voice prompt handles the "no context" case by writing an empty-archive
 * reply; a zero-chunk retrieval is NOT an error.
 */
export async function askArchive(
  query: string,
  options: AskArchiveOptions = {},
  deps: AskArchiveDeps = {},
): Promise<AskArchiveResult> {
  if (!query.trim()) {
    throw new Error("askArchive: query is empty");
  }
  const model = options.modelOverride ?? DEFAULT_ASK_MODEL;
  const key = cacheKey(query, model);

  if (!options.forceRefresh) {
    const hit = cacheGet(key);
    if (hit) return hit;
  }

  const retrieve = deps.retrieve ?? retrieveChunks;
  const chunks = await retrieve(query);

  const userMessage = buildUserMessage(query, chunks);
  const caller = deps.callLlm ?? callGeminiViaWorker;
  const raw = await caller(ARCHIVE_VOICE_PROMPT, userMessage, model);

  const parsed = parseAskResponse(raw);
  const citations = buildCitations(parsed, chunks);

  const result: AskArchiveResult = {
    answer: parsed.answer,
    citations,
    generatedAt: new Date().toISOString(),
    modelUsed: model,
    fromCache: false,
    chunksRetrieved: chunks.length,
  };

  cacheSet(key, result);
  return result;
}

/**
 * Pin an archive answer as a durable memory chunk. Persists via
 * `memory_store` with memory_type='archive_answer'. Returns the new chunk id.
 *
 * Pinning bypasses the 72h expiry — pinned answers survive restarts by
 * virtue of being real memory chunks.
 */
export async function pinArchiveAnswer(
  query: string,
  result: AskArchiveResult,
): Promise<string> {
  const sourcesList = result.citations
    .map((c) => `${c.index}. ${c.entityName} · ${c.timestamp} — "${c.excerpt}"`)
    .join("\n");
  const body = sourcesList
    ? `Q: ${query}\n\nA: ${result.answer}\n\n---\n\nSources:\n${sourcesList}`
    : `Q: ${query}\n\nA: ${result.answer}`;

  const stored = await invoke<{ chunkId: string }>("memory_store", {
    content: body,
    memoryType: "archive_answer",
    tags: `archive_answer,ask,model:${result.modelUsed}`,
  });
  return stored.chunkId;
}

/**
 * Record an "Report as wrong" feedback event. v1 stores a lightweight
 * `archive_answer_feedback` memory chunk so voice-quality drift can be
 * reviewed offline without adding a dedicated table.
 */
export async function reportArchiveAnswer(
  query: string,
  result: AskArchiveResult,
  reason?: string,
): Promise<string> {
  const body = [
    `feedback:wrong`,
    `Q: ${query}`,
    `A: ${result.answer.slice(0, 500)}`,
    reason ? `Reason: ${reason.slice(0, 500)}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  const stored = await invoke<{ chunkId: string }>("memory_store", {
    content: body,
    memoryType: "archive_answer_feedback",
    tags: `archive_answer_feedback,model:${result.modelUsed}`,
  });
  return stored.chunkId;
}
