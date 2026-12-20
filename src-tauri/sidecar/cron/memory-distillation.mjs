/**
 * Nightly Memory-Distillation Cron Job — Phase 4 / 4a.
 *
 * The *compaction half* of agent accumulation memory. Where
 * `agents/agent-memory.mjs` ACCUMULATES per-agent durable facts/episodes during
 * a session (append-only, capped at the write site), this nightly cron job
 * periodically COMPACTS bundles that have grown large — merging transient
 * `kind: episode` entries into fewer durable `kind: fact` entries via a cheap
 * LLM pass, then writing the result back.
 *
 * Dispatched in-process by cron/executor.mjs::executeIsolated when
 * payload.type === 'memory-distillation' — mirrors the payload.type ===
 * 'stale-detection' branch. The built-in '0 4 * * *' job is seeded by
 * cron-service.mjs::_seedMemoryDistillationJob.
 *
 * ── HARD INVARIANTS ─────────────────────────────────────────────────────────
 *   • fs-only for the store — never writes the DB (mirrors agent-memory.mjs).
 *   • NEVER trust the LLM output: every distilled body is validated in CODE
 *     (DON'T-capture line stripping + cap re-enforcement + a strict
 *     fewer-bytes-than-original gate). On any validation failure the ORIGINAL
 *     bundle is kept untouched (fail-safe — a bad distill can never lose data).
 *   • Bundles under threshold are skipped with NO LLM call (cost discipline).
 *   • A backup is written BEFORE any write-back, so even a write that passes
 *     validation is recoverable.
 *
 * @module cron/memory-distillation
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { requireVaultRoot, getOrionHome } from "../lib/paths.mjs";
import {
  AUTO_MEMORY_MAX_LINES,
  AUTO_MEMORY_MAX_BYTES,
  enforceAgentMemoryCap,
  listAgentMemoryBundles,
} from "../agents/agent-memory.mjs";
import { routeModel } from "../engine/model-router.mjs";

/** Stable heading at the top of every per-agent bundle (mirrors agent-memory.mjs). */
const BUNDLE_HEADER = "# Agent Memory";

/**
 * A bundle is eligible for distillation when it has accumulated at least this
 * many `kind: episode` entries. Episodes are the transient, mergeable half of
 * the store — facts are kept verbatim — so the episode count is the signal
 * that the bundle has drifted toward transcript noise.
 */
export const DISTILL_MIN_EPISODES = 8;

/**
 * A bundle is ALSO eligible when it is within ~90% of either hard cap, even if
 * it has fewer than DISTILL_MIN_EPISODES episodes — at that point a single
 * append would start trimming the oldest entries, so we distill proactively.
 */
const DISTILL_FRACTION_OF_CAP = 0.9;

/**
 * System prompt for the distiller (plan §9g). Phrased as a hard contract so a
 * cheap model can follow it; the OUTPUT is still validated in code regardless.
 */
export const DISTILLATION_GUARDRAIL = `You compact an AI agent's private memory. This memory is declarative FACTS — who the user is plus durable state that reduces future steering. Merge the episode entries below into fewer durable fact entries.

NEVER capture: environment/setup failures, "tool X broken", transient errors, git SHAs, PR numbers, "Phase N done" progress notes. Drop them.

Preserve every existing \`kind: fact\` entry verbatim. Only merge \`kind: episode\` entries into facts.

Heuristic: keep what would reduce future user steering; drop transcript noise.

Output ONLY the new bundle body as provenance-stamped markdown lines in the existing \`- [kind: fact · date: … · source: agent]\` format. No preamble, no explanation.`;

// ---------------------------------------------------------------------------
// Bundle parsing — entries + episode count.
// ---------------------------------------------------------------------------

/** True for the provenance line that opens a memory entry (`- [kind: … ]`). */
function isEntryMarker(line) {
  return /^-\s*\[/.test(line);
}

/**
 * Split a raw MEMORY.md body into provenance-stamped entry blocks. Each block
 * starts at a `- [meta]` line and includes the following indented body lines up
 * to (but not including) the next marker. The `# Agent Memory` header and blank
 * separators before the first entry are dropped.
 *
 * @param {string} raw
 * @returns {{ meta: string, block: string, kind: string|null }[]}
 */
export function parseBundleEntries(raw) {
  if (typeof raw !== "string" || raw.length === 0) return [];
  const lines = raw.split("\n");
  const entries = [];
  let current = null;

  for (const line of lines) {
    if (isEntryMarker(line)) {
      if (current) entries.push(current);
      current = { meta: line, lines: [line] };
    } else if (current) {
      current.lines.push(line);
    }
    // Lines before the first marker (header, blanks) are ignored.
  }
  if (current) entries.push(current);

  return entries.map((e) => {
    const block = e.lines.join("\n").replace(/\s+$/, "");
    const kindMatch = e.meta.match(/kind:\s*([a-zA-Z]+)/);
    return { meta: e.meta, block, kind: kindMatch ? kindMatch[1].toLowerCase() : null };
  });
}

/** Count `kind: episode` entries in a parsed entry list. */
function countEpisodes(entries) {
  return entries.filter((e) => e.kind === "episode").length;
}

// ---------------------------------------------------------------------------
// Threshold selection — which bundles get an (expensive) LLM pass.
// ---------------------------------------------------------------------------

/**
 * Decide which bundles are eligible for distillation. Reads each bundle's
 * MEMORY.md, parses entries, and selects those that are over either the
 * episode-count threshold OR within ~90% of a hard cap. Bundles under
 * threshold are returned in `skipped` so the caller can report them without an
 * LLM call.
 *
 * Pure-ish: only reads the filesystem (no LLM, no DB, no writes). Injectable
 * `readFile` for tests; defaults to a UTF-8 `readFileSync`.
 *
 * @param {{ slug: string, dir: string, filePath: string }[]} bundles
 * @param {object} [opts]
 * @param {(p: string) => string} [opts.readFile]
 * @returns {{
 *   selected: { slug: string, dir: string, filePath: string, raw: string,
 *               entries: ReturnType<typeof parseBundleEntries>, episodeCount: number }[],
 *   skipped: { slug: string, episodeCount: number }[],
 * }}
 */
export function selectBundlesForDistillation(bundles, opts = {}) {
  const readFile =
    typeof opts.readFile === "function"
      ? opts.readFile
      : (p) => readFileSync(p, "utf8");

  const lineThreshold = Math.floor(AUTO_MEMORY_MAX_LINES * DISTILL_FRACTION_OF_CAP);
  const byteThreshold = Math.floor(AUTO_MEMORY_MAX_BYTES * DISTILL_FRACTION_OF_CAP);

  const selected = [];
  const skipped = [];

  for (const bundle of Array.isArray(bundles) ? bundles : []) {
    let raw;
    try {
      raw = readFile(bundle.filePath);
    } catch {
      continue; // unreadable bundle → skip silently
    }
    if (!raw || raw.trim().length === 0) {
      skipped.push({ slug: bundle.slug, episodeCount: 0 });
      continue;
    }

    const entries = parseBundleEntries(raw);
    const episodeCount = countEpisodes(entries);

    const overEpisodes = episodeCount >= DISTILL_MIN_EPISODES;
    const lineCount = raw.split("\n").length;
    const byteCount = Buffer.byteLength(raw, "utf8");
    const nearCap = lineCount >= lineThreshold || byteCount >= byteThreshold;

    if (overEpisodes || nearCap) {
      selected.push({ ...bundle, raw, entries, episodeCount });
    } else {
      skipped.push({ slug: bundle.slug, episodeCount });
    }
  }

  return { selected, skipped };
}

// ---------------------------------------------------------------------------
// DON'T-capture stripping — never trust the LLM, prune noise lines in CODE.
// ---------------------------------------------------------------------------

/**
 * Patterns for lines that must NEVER survive into the durable store. These
 * mirror the DISTILLATION_GUARDRAIL's "NEVER capture" list and are applied to
 * the model output regardless of whether the model obeyed. Conservative — only
 * clearly-noise lines are dropped.
 */
const DONT_CAPTURE_PATTERNS = [
  // An env-mention line that ALSO carries a failure signal anywhere after it
  // (e.g. "Environment variable ORION_X not set during boot"). Both signals are
  // required so a benign "the env is configured" fact survives.
  /\benv(?:ironment)?\b.*\b(?:fail|failure|error|not\s+set|unset|missing|empty)\b/i,
  /\bsetup\s+(?:fail|failure|error)/i,
  /\btool\b.*\bbroken\b/i,
  /\bbroken\b/i,
  /\b(?:transient|intermittent|flaky)\s+(?:error|failure)/i,
  /\b[0-9a-f]{7,}\b(?=\s|$|\.|,)/i, // a git SHA token (≥7 hex chars; tolerant of >40)
  /\bPhase\s+\d+\s+(?:done|complete|completed)\b/i,
  /\bPR\s?#?\d+\b/i,
];

/**
 * Drop any line matching a DON'T-capture pattern. Operates line-by-line so a
 * single noise line never poisons an otherwise-good entry's neighbours. The
 * bundle header is always preserved. Empty/blank lines pass through.
 *
 * @param {string} text
 * @returns {string}
 */
export function stripDontCapture(text) {
  if (typeof text !== "string" || text.length === 0) return text;
  const kept = text
    .split("\n")
    .filter((line) => {
      if (line.trim() === BUNDLE_HEADER) return true;
      return !DONT_CAPTURE_PATTERNS.some((re) => re.test(line));
    });
  return kept.join("\n");
}

// ---------------------------------------------------------------------------
// Default distiller — the production LLM pass (injectable for tests).
// ---------------------------------------------------------------------------


/**
 * Production distiller: resolvePiModelRoute(payload.model) →
 * runPiCompletion (Spec 6 C3) with the guardrail system prompt + the bundle's episode
 * entries as the user message. Returns `{ text, usage }` or null on any error
 * (fail-safe → original bundle kept).
 *
 * @param {object} params
 * @param {string} params.bundleText - full raw MEMORY.md (for context)
 * @param {ReturnType<typeof parseBundleEntries>} params.episodeEntries
 * @param {object} params.route - routeModel(payload.model) result
 * @param {string} params.model - payload.model string
 * @returns {Promise<{ text: string, usage?: object }|null>}
 */
export async function defaultDistill({ bundleText, episodeEntries, route, model }) {
  try {
    // Spec 6 (C3 — M19b): distillation is a UTILITY completion — resolve the
    // route via the fail-closed resolvePiModelRoute UNCONDITIONALLY
    // (adaptation 7 is not flag-gated). Bare claude ids — which the legacy
    // slash-parse silently SKIPPED — now resolve to the Pi orion-anthropic
    // transport; junk still returns null (fail-safe: original bundle kept).
    // The legacy `route` param (routeModel output) is accepted for
    // back-compat but re-resolution from `model` is authoritative.
    void route;
    let piRoute;
    try {
      const { resolvePiModelRoute } = await import("../engine/pi-model-resolver.mjs");
      piRoute = resolvePiModelRoute(model);
    } catch {
      return null;
    }

    const userBody = Array.isArray(episodeEntries)
      ? episodeEntries.map((e) => e.block).join("\n")
      : String(episodeEntries || "");

    // Spec 6 (C3 — adaptation 7): runPiCompletion with minted utility
    // authority replaces the raw completeSimple transport.
    const { runPiCompletion } = await import("../engine/pi-session-host.mjs");
    const { mintBackgroundRunPolicyContext } = await import(
      "../permissions/background-policy.mjs"
    );
    const policy = mintBackgroundRunPolicyContext({
      containmentRoot: process.env.ORION_VAULT_ROOT || process.cwd(),
      sessionType: "utility",
      entrypoint: "utility",
    });
    const result = await runPiCompletion({
      prompt:
        "Existing bundle (preserve every `kind: fact` line verbatim):\n\n" +
        String(bundleText || "") +
        "\n\nEpisode entries to merge into facts:\n\n" +
        userBody,
      route: piRoute,
      runPolicyContext: policy,
      cwd: policy.executionCwd,
      deps: {
        requestId: `distill-${Date.now()}`,
        systemPrompt: DISTILLATION_GUARDRAIL,
      },
    });
    if (result?.error) return null;
    const text = String(result?.text || "").trim();
    if (!text) return null;
    // Legacy usage field names ({input, output}) preserved for the caller's
    // token accumulation (runDistillation reads usage.input/usage.output).
    return {
      text,
      usage: {
        input: Number(result?.usage?.inputTokens) || 0,
        output: Number(result?.usage?.outputTokens) || 0,
        cost: { total: Number(result?.cost?.totalUsd) || 0 },
      },
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Validation — never write an invalid distill.
// ---------------------------------------------------------------------------

/**
 * Validate + sanitize a distilled body. Returns the final bundle text to write,
 * or null when the distill must be REJECTED (→ caller keeps the original).
 *
 * Steps: strip DON'T-capture lines → ensure a recoverable `# Agent Memory`
 * header → re-enforce the cap → require the result be STRICTLY fewer bytes than
 * the original (distillation must compact; an equal/larger output is a no-op or
 * a regression and is rejected).
 *
 * @param {string|null|undefined} distilledText
 * @param {string} originalText
 * @returns {string|null}
 */
export function validateDistilled(distilledText, originalText) {
  if (!distilledText || typeof distilledText !== "string" || !distilledText.trim()) {
    return null;
  }

  let body = stripDontCapture(distilledText).trim();
  if (!body) return null;

  // Recover/normalize the header so the result is a well-formed bundle.
  if (body.split("\n")[0]?.trim() === BUNDLE_HEADER) {
    body = body.replace(/^#\s*Agent Memory\s*\n+/, "").trim();
  }
  if (!body) return null;

  let next = `${BUNDLE_HEADER}\n\n${body}\n`;
  next = enforceAgentMemoryCap(next);
  if (!next.endsWith("\n")) next = `${next}\n`;

  // Compaction gate: the distilled bundle MUST be strictly smaller than the
  // original. Equal/larger ⇒ reject (keep original — fail-safe).
  if (Buffer.byteLength(next, "utf8") >= Buffer.byteLength(originalText, "utf8")) {
    return null;
  }

  return next;
}

// ---------------------------------------------------------------------------
// Core sweep.
// ---------------------------------------------------------------------------

/**
 * Run the nightly memory-distillation sweep.
 *
 * @param {object} payload - parsed cron payload (type='memory-distillation', model?)
 * @param {object} [deps]
 * @param {function} [deps.log]
 * @param {(args: object) => Promise<{text:string,usage?:object}|null>} [deps.distill] - injectable distiller
 * @param {Date} [deps.now] - injectable clock for the backup timestamp
 * @returns {Promise<{ scanned: number, distilled: number, episodesMerged: number,
 *   factsAfter: number, skipped?: string, summary: string, costUsd: number,
 *   inputTokens: number, outputTokens: number }>}
 */
export async function runMemoryDistillation(payload = {}, deps = {}) {
  const log = typeof deps.log === "function" ? deps.log : () => {};
  const distill = typeof deps.distill === "function" ? deps.distill : defaultDistill;
  const now = deps.now instanceof Date ? deps.now : new Date();

  // ── Vault guard (mirrors stale-detection) ─────────────────────────────────
  if (!requireVaultRoot()) {
    log(
      "[memory-distillation] ORION_VAULT_ROOT not set — no vault to scan; skipping nightly distillation",
    );
    return {
      scanned: 0,
      distilled: 0,
      episodesMerged: 0,
      factsAfter: 0,
      skipped: "no-vault-root",
      summary: "Memory-distillation skipped — no vault root configured.",
      costUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
    };
  }
  const vaultRoot = getOrionHome();
  const route = routeModel(payload?.model);

  const bundles = listAgentMemoryBundles(vaultRoot);
  const scanned = bundles.length;
  if (scanned === 0) {
    const summary = "Memory-distillation: 0 bundle(s) scanned, 0 distilled.";
    log(`[memory-distillation] ${summary}`);
    return {
      scanned: 0,
      distilled: 0,
      episodesMerged: 0,
      factsAfter: 0,
      summary,
      costUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
    };
  }

  const { selected, skipped } = selectBundlesForDistillation(bundles);
  log(
    `[memory-distillation] ${scanned} bundle(s) scanned; ${selected.length} over threshold, ${skipped.length} skipped`,
  );

  let distilled = 0;
  let episodesMerged = 0;
  let factsAfter = 0;
  let costUsd = 0;
  let inputTokens = 0;
  let outputTokens = 0;

  for (const bundle of selected) {
    const episodeEntries = bundle.entries.filter((e) => e.kind === "episode");
    let result = null;
    try {
      result = await distill({
        bundleText: bundle.raw,
        episodeEntries,
        route,
        model: payload?.model,
      });
    } catch (err) {
      log(
        `[memory-distillation] distiller threw for "${bundle.slug}" — keeping original (${err?.message || err})`,
      );
      result = null;
    }

    const distilledText = result?.text || null;
    const finalText = validateDistilled(distilledText, bundle.raw);

    if (!finalText) {
      // Fail-safe: invalid / null / not-smaller distill → keep original, no write.
      log(
        `[memory-distillation] "${bundle.slug}" distill rejected — keeping original bundle`,
      );
      continue;
    }

    // Accumulate usage from a successful distill (when the distiller reports it).
    if (result?.usage && typeof result.usage === "object") {
      inputTokens += Number(result.usage.input) || 0;
      outputTokens += Number(result.usage.output) || 0;
      costUsd += Number(result.usage.cost?.total) || 0;
    }

    // Backup BEFORE write-back so even a validated write is recoverable.
    const stamp = now.toISOString().replace(/[:.]/g, "-");
    const backupPath = join(bundle.dir, `.backup-${stamp}.md`);
    try {
      writeFileSync(backupPath, bundle.raw, "utf8");
    } catch (err) {
      log(
        `[memory-distillation] "${bundle.slug}" backup write failed — skipping write-back (${err?.message || err})`,
      );
      continue;
    }

    try {
      writeFileSync(bundle.filePath, finalText, "utf8");
    } catch (err) {
      log(
        `[memory-distillation] "${bundle.slug}" write-back failed (${err?.message || err}); backup at ${backupPath}`,
      );
      continue;
    }

    distilled += 1;
    episodesMerged += episodeEntries.length;
    factsAfter += countFacts(finalText);
    log(
      `[memory-distillation] "${bundle.slug}" distilled — ${episodeEntries.length} episode(s) → facts; backup ${backupPath}`,
    );
  }

  const summary =
    `Memory-distillation: ${scanned} bundle(s) scanned, ${distilled} distilled ` +
    `(${episodesMerged} episode(s) → ${factsAfter} fact(s)).`;
  log(`[memory-distillation] ${summary}`);

  return {
    scanned,
    distilled,
    episodesMerged,
    factsAfter,
    summary,
    costUsd,
    inputTokens,
    outputTokens,
  };
}

/** Count `kind: fact` entries in a final bundle text. */
function countFacts(text) {
  return parseBundleEntries(text).filter((e) => e.kind === "fact").length;
}

// ---------------------------------------------------------------------------
// Cron-executor entry point.
// ---------------------------------------------------------------------------

/**
 * Cron-executor entry point. Dispatched by cron/executor.mjs::executeIsolated
 * when payload.type === 'memory-distillation'. Returns the cron
 * `ExecutionResult` contract — `responseText` carries the summary so
 * cron-service writes it into `cron_runs.summary`.
 *
 * @param {object} job - cron_jobs row
 * @param {object} payload - parsed payload with type='memory-distillation'
 * @param {object} deps - cron deps (deps.log; deps.distill/deps.now for tests)
 * @returns {Promise<import('./executor.d.mts').ExecutionResult>}
 */
export async function executeMemoryDistillation(job, payload, deps = {}) {
  const log = typeof deps.log === "function" ? deps.log : () => {};
  const result = await runMemoryDistillation(payload, {
    log,
    distill: deps.distill,
    now: deps.now,
  });

  log(
    `[cron:${job?.id || "memory-distillation"}] memory-distillation → ` +
      `scanned=${result.scanned} distilled=${result.distilled} ` +
      `episodesMerged=${result.episodesMerged}` +
      (result.skipped ? ` skipped=${result.skipped}` : ""),
  );

  return {
    sessionId: null,
    costUsd: result.costUsd || 0,
    inputTokens: result.inputTokens || 0,
    outputTokens: result.outputTokens || 0,
    // responseText → cron_runs.summary (cron-service.executeJob reads this).
    responseText: result.summary,
  };
}
