#!/usr/bin/env node
/**
 * Signal Detector Hook — UserPromptSubmit
 *
 * Passive, additive capture for substantive user prompts. It records exact user
 * phrasing for ideas and notable entity mentions into the dated journal so the
 * nightly dream-cycle can compound over it. It never blocks the main turn.
 */

import { createHash } from "crypto";
import { existsSync, readFileSync } from "fs";
import { pathToFileURL } from "url";
import { appendJournalEntry, resolveJournalFile } from "../agents/agent-memory.mjs";
import { openDb } from "../cli/db.mjs";
import { requireVaultRoot } from "../lib/paths.mjs";
import { storeChunk } from "../lib/memory-store-shared.mjs";

const MIN_PROMPT_CHARS = 35;
const HASH_PREFIX = "captureHash:";
const DEFAULT_MODEL = "claude-haiku-4-5-20251001";

const OPERATIONAL_PATTERNS = [
  /^(ok|okay|thanks|thank you|yep|yes|no|sure|go ahead|do it|continue|proceed)[.!?\s]*$/i,
  /^\/\S+/,
  /\b(run|show|print|open|copy|paste|fix|commit|push)\b.{0,30}\b(command|test|script|diff|file|branch)\b/i,
];

const COMMON_CAPITALIZED = new Set([
  "I",
  "Orion",
  "Claude",
  "Codex",
  "Github",
  "GitHub",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
]);

/**
 * @param {string} prompt
 * @returns {boolean}
 */
export function shouldSkipPrompt(prompt) {
  const text = String(prompt || "").trim();
  if (text.length < MIN_PROMPT_CHARS) return true;
  return OPERATIONAL_PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * Deterministic fallback extraction. The model path is richer, but this keeps
 * passive capture useful when credentials are unavailable.
 *
 * @param {string} prompt
 * @returns {{ ideas: string[], entities: { name: string, context: string }[] }}
 */
export function extractSignalsDeterministic(prompt) {
  const text = String(prompt || "").trim();
  const sentences = text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const ideaPatterns = [
    /\b(I think|I believe|my idea is|the idea is|we should|we need to|let's|it should|I want)\b/i,
    /\b(principle|strategy|approach|pattern|insight|hypothesis)\b/i,
  ];
  const ideas = sentences
    .filter((sentence) => ideaPatterns.some((pattern) => pattern.test(sentence)))
    .slice(0, 5);

  const entityNames = new Map();
  const entityPattern = /\b([A-Z][a-zA-Z0-9&.-]+(?:\s+[A-Z][a-zA-Z0-9&.-]+){0,3})\b/g;
  for (const match of text.matchAll(entityPattern)) {
    const name = match[1].trim();
    if (name.length < 3 || COMMON_CAPITALIZED.has(name)) continue;
    const start = Math.max(0, match.index - 60);
    const end = Math.min(text.length, match.index + name.length + 90);
    const context = text.slice(start, end).trim();
    if (context.split(/\s+/).length < 6) continue;
    entityNames.set(name, context);
  }

  return {
    ideas: dedupeStrings(ideas),
    entities: [...entityNames.entries()]
      .slice(0, 6)
      .map(([name, context]) => ({ name, context })),
  };
}

/**
 * Model-backed extraction — Spec 6 (C1, brief M21): the raw `/v1/messages`
 * transport moved to hooks/signal-detector-core.mjs behind ONE injected
 * `complete` callback (bound by hooks/trusted-evaluator-service.mjs to
 * runPiCompletion). This wrapper stays transport-free; without a callback
 * it degrades to the deterministic extractor.
 *
 * @param {string} prompt
 * @param {{ complete?: ((prompt: string, opts: { timeoutMs: number }) => Promise<string>)|null }} deps
 */
export async function extractSignalsWithModel(prompt, deps = {}) {
  const { extractSignalsViaComplete } = await import("./signal-detector-core.mjs");
  return extractSignalsViaComplete(prompt, {
    complete: deps.complete ?? null,
    fallback: extractSignalsDeterministic,
    normalize: normalizeSignals,
  });
}

/**
 * @param {unknown} parsed
 * @returns {{ ideas: string[], entities: { name: string, context: string }[] }}
 */
export function normalizeSignals(parsed) {
  const ideas = Array.isArray(parsed?.ideas)
    ? dedupeStrings(parsed.ideas.map((v) => String(v || "").trim()).filter(Boolean)).slice(0, 5)
    : [];
  const entities = Array.isArray(parsed?.entities)
    ? parsed.entities
      .map((entity) => ({
        name: String(entity?.name || "").trim(),
        context: String(entity?.context || "").trim(),
      }))
      .filter((entity) => entity.name && entity.context)
      .slice(0, 6)
    : [];
  return { ideas, entities };
}

/**
 * @param {{ prompt?: string, session_id?: string, sessionId?: string }} input
 * @param {{ vaultRoot?: string|null, now?: Date, extractor?: (prompt: string) => Promise<any>|any, storeSearchable?: Function|false, log?: (msg: string) => void }} deps
 */
export async function handleSignalDetectorHook(input, deps = {}) {
  const prompt = String(input?.prompt || "").trim();
  if (shouldSkipPrompt(prompt)) return { ok: true, skipped: "prefilter" };

  const extractor = deps.extractor || ((message) => extractSignalsWithModel(message));
  const signals = normalizeSignals(await extractor(prompt));
  if (signals.ideas.length === 0 && signals.entities.length === 0) {
    return { ok: true, skipped: "no-signals" };
  }

  const vaultRoot = deps.vaultRoot === undefined ? requireVaultRoot() : deps.vaultRoot;
  if (!vaultRoot) return { ok: true, skipped: "no-vault" };

  const now = deps.now || new Date();
  const hash = signalHash(prompt, signals);
  if (journalAlreadyHasHash(vaultRoot, hash, now)) {
    return { ok: true, skipped: "duplicate" };
  }

  const content = formatSignalJournalEntry({ prompt, signals, hash });
  const result = appendJournalEntry({
    vaultRoot,
    content,
    kind: "episode",
    tags: ["passive-capture", signals.ideas.length > 0 ? "idea" : "entity"],
    source: "signal-detector",
    conversationId: input?.session_id || input?.sessionId || null,
    now,
  });

  if (result.ok) {
    const storeSearchable = deps.storeSearchable === undefined
      ? storeSignalsSearchable
      : deps.storeSearchable;
    if (storeSearchable) {
      try {
        storeSearchable({
          text: content,
          hash,
          path: result.path || null,
          tags: signals.ideas.length > 0 ? "passive-capture,idea" : "passive-capture,entity",
        });
      } catch {
        // Searchability is best-effort here; the journal write is the source.
      }
    }
    deps.log?.(`[signal-detector-hook] captured ${signals.ideas.length} ideas, ${signals.entities.length} entities`);
  }
  return { ok: true, captured: Boolean(result.ok), path: result.path, reason: result.reason };
}

export function storeSignalsSearchable({ text, hash, path, tags }) {
  const db = openDb(false);
  try {
    return storeChunk({
      db,
      id: `chk_signal_${hash}`,
      source: "journal",
      path,
      text,
      hash: createHash("sha256").update(text).digest("hex"),
      memoryType: "OBSERVATION",
      tags,
      model: "signal-detector-hook",
    });
  } finally {
    db.close();
  }
}

export function formatSignalJournalEntry({ prompt, signals, hash }) {
  const lines = [`${HASH_PREFIX} ${hash}`, "", "Passive capture from user prompt.", ""];
  if (signals.ideas.length > 0) {
    lines.push("Ideas:");
    for (const idea of signals.ideas) lines.push(`- "${idea}"`);
    lines.push("");
  }
  if (signals.entities.length > 0) {
    lines.push("Entities:");
    for (const entity of signals.entities) {
      lines.push(`- ${entity.name}: ${entity.context}`);
    }
    lines.push("");
  }
  lines.push("Raw prompt:", blockquote(prompt));
  return lines.join("\n");
}

export function signalHash(prompt, signals) {
  return createHash("sha256")
    .update(JSON.stringify({ prompt, ideas: signals.ideas, entities: signals.entities }))
    .digest("hex")
    .slice(0, 16);
}

function journalAlreadyHasHash(vaultRoot, hash, now) {
  const file = resolveJournalFile({ vaultRoot, now });
  if (!file || !existsSync(file)) return false;
  try {
    return readFileSync(file, "utf8").includes(`${HASH_PREFIX} ${hash}`);
  } catch {
    return false;
  }
}

function blockquote(text) {
  return String(text)
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
}

function dedupeStrings(values) {
  return [...new Set(values.map((value) => String(value || "").trim()).filter(Boolean))];
}

async function main() {
  // Spec 6 (C1): INERT subprocess shim. Passive capture runs IN-PARENT via
  // pi-hook-adapter interception, through the TrustedEvaluatorService.
  // Running the journal write here as well would double-capture the prompt
  // (deterministic vs model signal hashes differ, defeating the dedupe).
  const chunks = [];
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => chunks.push(chunk));
  process.stdin.on("end", () => {
    process.stdout.write("{}");
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
