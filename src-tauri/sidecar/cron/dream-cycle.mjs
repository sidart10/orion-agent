/**
 * Nightly Dream-Cycle Cron Job.
 *
 * Compounding brain cycle scaffold. A1 wires the built-in cron row and the
 * in-process executor branch; later phases fill significanceFilter(),
 * synthesize(), and patterns().
 *
 * Hard rails live here from the start:
 * - cooldown timestamp is written only after a successful run;
 * - maxUsd is tracked before any model-backed phase can spend;
 * - writes are restricted to the active vault's `.orion/` tree;
 * - helpers write backups before replacing an existing file.
 *
 * @module cron/dream-cycle
 */

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { basename, dirname, join, resolve, sep } from "node:path";

import { requireVaultRoot } from "../lib/paths.mjs";

export const DREAM_CYCLE_JOB_ID = "cjob_builtin_dream_cycle";
export const DEFAULT_DREAM_MAX_USD = 2;
export const DEFAULT_DREAM_COOLDOWN_HOURS = 12;
export const DEFAULT_DREAM_LOOKBACK_DAYS = 7;
export const DEFAULT_DREAM_FILTER_MODEL = "google/gemini-2.5-flash";
// MUST be a provider/model route — parsePiModelRoute() has no bare-id
// fallback. The original seed value 'claude-sonnet-4-6' could NEVER run
// (silent template fallback for every reflection, 2026-06 → 07 regression).
export const DEFAULT_DREAM_SYNTH_MODEL = "anthropic/claude-sonnet-4-6";
export const DEFAULT_PATTERN_LOOKBACK_DAYS = 30;
export const DEFAULT_PATTERN_MIN_EVIDENCE = 3;
export const DEFAULT_PATTERN_MODEL = "anthropic/claude-sonnet-4-6";
// Per-LLM-call ceiling. Both Jun-24 dream-cycle runs died at the job's own
// 900s timeout with ZERO verdicts written — a single hung model call
// (no per-call timeout) ate the whole budget. One slow call must cost at
// most this, then fall back loudly.
export const DEFAULT_DREAM_LLM_TIMEOUT_MS = 60_000;
// Incremental synthesis: at most N journal days get reflections per nightly
// run (oldest first). A backlog drains over a few nights instead of one
// marathon run; steady-state is 1 day/night. Scoring stays full-lookback —
// the dream_verdicts cache makes re-scoring unchanged days free.
export const DEFAULT_DREAM_MAX_SYNTH_DAYS = 3;
// Spec 6 (C3): the raw pi-ai completeSimple transport is retired — all
// three dream phases ride runPiCompletion (see runDreamCompletion).

function asFiniteNumber(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function isoDate(now) {
  return now.toISOString().slice(0, 10);
}

export function dreamCycleStatePath(vaultRoot) {
  return join(vaultRoot, ".orion", "dream-cycle", "state.json");
}

function readJsonFile(filePath) {
  try {
    if (!existsSync(filePath)) return {};
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return {};
  }
}

function writeJsonFile(filePath, value) {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function hoursBetween(startIso, endDate) {
  const start = Date.parse(startIso || "");
  if (!Number.isFinite(start)) return Infinity;
  return (endDate.getTime() - start) / (60 * 60 * 1000);
}

export function createCostTracker(maxUsd = DEFAULT_DREAM_MAX_USD) {
  const cap = Math.max(0, asFiniteNumber(maxUsd, DEFAULT_DREAM_MAX_USD));
  let spent = 0;
  return {
    get maxUsd() {
      return cap;
    },
    get spentUsd() {
      return spent;
    },
    canCharge(amountUsd) {
      const amount = Math.max(0, asFiniteNumber(amountUsd, 0));
      return spent + amount <= cap;
    },
    charge(amountUsd) {
      const amount = Math.max(0, asFiniteNumber(amountUsd, 0));
      if (spent + amount > cap) return false;
      spent += amount;
      return true;
    },
  };
}

function canSpend(cost, pendingUsd, amountUsd) {
  if (!cost) return true;
  const pending = Math.max(0, asFiniteNumber(pendingUsd, 0));
  const amount = Math.max(0, asFiniteNumber(amountUsd, 0));
  if (Number.isFinite(cost.maxUsd) && Number.isFinite(cost.spentUsd)) {
    return cost.spentUsd + pending + amount <= cost.maxUsd;
  }
  if (typeof cost.canCharge === "function") {
    return cost.canCharge(pending + amount);
  }
  return true;
}

export function assertOrionWritePath(vaultRoot, filePath) {
  const root = resolve(vaultRoot, ".orion");
  const target = resolve(filePath);
  if (target === root || target.startsWith(`${root}${sep}`)) return target;
  throw new Error(`dream-cycle write denied outside .orion: ${filePath}`);
}

export function backupExistingFile(filePath, now = new Date()) {
  if (!existsSync(filePath)) return null;
  const stamp = now.toISOString().replace(/[:.]/g, "-");
  const backupPath = join(dirname(filePath), `.backup-${stamp}.md`);
  copyFileSync(filePath, backupPath);
  return backupPath;
}

export function writeOrionTextFile({ vaultRoot, filePath, text, now = new Date() }) {
  const target = assertOrionWritePath(vaultRoot, filePath);
  if (!text || typeof text !== "string" || !text.trim()) {
    throw new Error(`dream-cycle refusing to write empty file: ${filePath}`);
  }
  mkdirSync(dirname(target), { recursive: true });
  const backupPath = backupExistingFile(target, now);
  writeFileSync(target, text.endsWith("\n") ? text : `${text}\n`, "utf8");
  return { path: target, backupPath };
}

export function hashJournalContent(content) {
  return createHash("sha256").update(String(content || ""), "utf8").digest("hex");
}

function parseDateFromJournalName(name) {
  const match = /^(\d{4}-\d{2}-\d{2})\.md$/i.exec(name);
  if (!match) return null;
  return match[1];
}

function dateDaysAgo(now, daysAgo) {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  d.setUTCDate(d.getUTCDate() - daysAgo);
  return d.toISOString().slice(0, 10);
}

export function listJournalDayFiles(vaultRoot, opts = {}) {
  const now = opts.now instanceof Date ? opts.now : new Date();
  const lookbackDays = Math.max(
    1,
    Math.floor(asFiniteNumber(opts.lookbackDays, DEFAULT_DREAM_LOOKBACK_DAYS)),
  );
  const latest = dateDaysAgo(now, 1);
  const earliest = dateDaysAgo(now, lookbackDays);
  const dir = join(vaultRoot, ".orion", "journal");
  let entries = [];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const date = parseDateFromJournalName(entry.name);
      if (!date) return null;
      if (date < earliest || date > latest) return null;
      return { date, filePath: join(dir, entry.name) };
    })
    .filter(Boolean)
    .sort((a, b) => a.date.localeCompare(b.date));
}

function buildExcludeRegexes(patterns) {
  return (Array.isArray(patterns) ? patterns : [])
    .map((pattern) => String(pattern || "").trim())
    .filter(Boolean)
    .map((pattern) => new RegExp(`\\b${escapeRegex(pattern)}\\b`, "i"));
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchesExclude(content, regexes) {
  return regexes.some((re) => re.test(content));
}

function verdictId(filePath, contentHash) {
  return createHash("sha256")
    .update(`${filePath}\0${contentHash}`, "utf8")
    .digest("hex")
    .slice(0, 32);
}

export function getCachedDreamVerdict(db, filePath, contentHash) {
  if (!db || typeof db.prepare !== "function") return null;
  try {
    return (
      db
        .prepare(
          "SELECT * FROM dream_verdicts WHERE file_path = ? AND content_hash = ? LIMIT 1",
        )
        .get(filePath, contentHash) || null
    );
  } catch {
    return null;
  }
}

export function saveDreamVerdict(db, verdict) {
  if (!db || typeof db.prepare !== "function") return false;
  try {
    db
      .prepare(
        `INSERT OR REPLACE INTO dream_verdicts (
           id, file_path, content_hash, verdict, reason, model, scored_at,
           cost_usd, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        verdictId(verdict.filePath, verdict.contentHash),
        verdict.filePath,
        verdict.contentHash,
        verdict.verdict,
        verdict.reason || "",
        verdict.model || null,
        verdict.scoredAt,
        Number(verdict.costUsd) || 0,
        verdict.scoredAt,
      );
    return true;
  } catch {
    return false;
  }
}

function heuristicVerdict(content) {
  const signal = /\b(decided|decision|chose|changed|reversed|learned|insight|blocked|risk|launch|pricing|strategy|customer|important)\b/i;
  return signal.test(content)
    ? { verdict: "worth", reason: "contains decision or strategy signal" }
    : { verdict: "routine", reason: "no durable decision signal detected" };
}


function parseVerdictText(text) {
  const cleaned = String(text || "")
    .trim()
    .replace(/^```(?:json)?/i, "")
    .replace(/```$/i, "")
    .trim();
  try {
    const parsed = JSON.parse(cleaned);
    const verdict = parsed?.verdict === "worth" ? "worth" : "routine";
    return { verdict, reason: String(parsed?.reason || "").slice(0, 300) };
  } catch {
    return null;
  }
}

/**
 * Spec 6 (C3 — brief M19b): the local parsePiModelRoute is REPLACED by the
 * fail-closed resolvePiModelRoute, called UNCONDITIONALLY (adaptation 7 is
 * not flag-gated). Provider/model strings resolve identically; bare
 * `claude-*` ids — the historical broken seed the L35 comment documents —
 * now resolve to the Pi `orion-anthropic` transport instead of silently
 * template-falling-back. Genuinely unroutable junk still fails LOUD +
 * template (strictness preserved).
 */
async function resolveRouteOrWarn(model, phase, log) {
  try {
    const { resolvePiModelRoute } = await import("../engine/pi-model-resolver.mjs");
    return resolvePiModelRoute(model);
  } catch (err) {
    if (typeof log === "function") {
      log(
        `[dream-cycle] ${phase}: model "${model}" is not a provider/model route — ` +
          `LLM output falls back to templates. Use e.g. "anthropic/${model}". (${err?.message})`,
      );
    }
    return null;
  }
}

// Spec 6 (C3): memoized utility authority for the dream LLM passes (M14).
let _dreamPolicy = null;
async function getDreamPolicy() {
  if (_dreamPolicy) return _dreamPolicy;
  const { mintBackgroundRunPolicyContext } = await import(
    "../permissions/background-policy.mjs"
  );
  _dreamPolicy = mintBackgroundRunPolicyContext({
    containmentRoot: process.env.ORION_VAULT_ROOT || requireVaultRoot() || process.cwd(),
    sessionType: "utility",
    entrypoint: "utility",
  });
  return _dreamPolicy;
}

/** Test-only: drop the memoized policy (vault-root fixtures per test). */
export function _resetDreamPolicyForTests() {
  _dreamPolicy = null;
}

/**
 * Spec 6 (C3 — adaptation 7): ONE Pi utility completion for the three dream
 * phases. runPiCompletion (all profiles 'none', direct piAgentQuery) with
 * the memoized minted authority; withLlmTimeout keeps the exact legacy
 * budget + labels, and the AbortSignal actually cancels the underlying
 * call. Returns the legacy scalar shape ({text, usage, costUsd,
 * inputTokens, outputTokens}) — `usage` is mapped to the legacy
 * {input, output, cost:{total}} field names for downstream readers.
 */
async function runDreamCompletion({ route, phase, model, systemPrompt, userContent }) {
  const { runPiCompletion } = await import("../engine/pi-session-host.mjs");
  const policy = await getDreamPolicy();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEFAULT_DREAM_LLM_TIMEOUT_MS);
  if (timer?.unref) timer.unref();
  try {
    const result = await withLlmTimeout(
      runPiCompletion({
        prompt: userContent,
        route,
        runPolicyContext: policy,
        cwd: policy.executionCwd,
        abortSignal: controller.signal,
        deps: {
          requestId: `dream-${phase}-${Date.now()}`,
          systemPrompt,
        },
      }),
      DEFAULT_DREAM_LLM_TIMEOUT_MS,
      `${phase} (${model})`,
    );
    if (result?.error) throw new Error(String(result.error));
    const inputTokens = Number(result?.usage?.inputTokens) || 0;
    const outputTokens = Number(result?.usage?.outputTokens) || 0;
    const costUsd = Number(result?.cost?.totalUsd) || 0;
    return {
      text: String(result?.text ?? ""),
      usage: {
        input: inputTokens,
        output: outputTokens,
        cost: { total: costUsd },
      },
      costUsd,
      inputTokens,
      outputTokens,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Bound a single LLM call. Rejection is tagged so callers can log and fall
 * back instead of letting one hung provider call eat the job's whole
 * timeout_seconds budget.
 */
function withLlmTimeout(promise, ms = DEFAULT_DREAM_LLM_TIMEOUT_MS, label = "llm-call") {
  let handle = null;
  const timeout = new Promise((_, reject) => {
    handle = setTimeout(() => {
      const err = new Error(`${label} exceeded ${ms}ms`);
      err.dreamLlmTimeout = true;
      reject(err);
    }, ms);
    if (handle?.unref) handle.unref();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(handle));
}

export async function defaultScoreJournalDay({ content, model, ctx }) {
  const log = ctx?.log;
  try {
    const route = await resolveRouteOrWarn(model, "significance-filter", log);
    if (!route) return heuristicVerdict(content);

    const completion = await runDreamCompletion({
      route,
      phase: "significance-filter",
      model,
      systemPrompt:
        "Classify whether a journal day is worth nightly reflection synthesis. " +
        "Return only JSON: {\"verdict\":\"worth|routine\",\"reason\":\"short reason\"}. " +
        "Worth means durable decisions, reversals, important insights, relationship/entity updates, or open threads. " +
        "Routine means operational chatter, acknowledgements, or status with no durable meaning.",
      userContent: String(content || "").slice(0, 24_000),
    });
    const parsed = parseVerdictText(completion.text);
    if (!parsed) return heuristicVerdict(content);
    return {
      ...parsed,
      usage: completion.usage,
      costUsd: completion.costUsd,
      inputTokens: completion.inputTokens,
      outputTokens: completion.outputTokens,
    };
  } catch (err) {
    // LOUD fallback — a silent one hid a never-running model for weeks.
    if (typeof log === "function") {
      log(
        `[dream-cycle] significance-filter LLM failed (${err?.message || err}) — using heuristic verdict`,
      );
    }
    return heuristicVerdict(content);
  }
}

export async function significanceFilter(ctx = {}) {
  const payload = ctx.payload || {};
  const model = payload.filterModel || DEFAULT_DREAM_FILTER_MODEL;
  const days = listJournalDayFiles(ctx.vaultRoot, {
    now: ctx.now,
    lookbackDays: payload.lookbackDays,
  });
  const excludeRegexes = buildExcludeRegexes(payload.excludePatterns);
  const scoreJournalDay =
    typeof ctx.scoreJournalDay === "function" ? ctx.scoreJournalDay : defaultScoreJournalDay;

  const worthDays = [];
  const routineDays = [];
  const droppedDays = [];
  let scored = 0;
  let cached = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let costUsd = 0;

  for (const day of days) {
    let content = "";
    try {
      content = readFileSync(day.filePath, "utf8");
    } catch {
      continue;
    }
    if (!content.trim()) continue;
    if (matchesExclude(content, excludeRegexes)) {
      droppedDays.push({ ...day, reason: "exclude-pattern" });
      continue;
    }

    const contentHash = hashJournalContent(content);
    const cachedVerdict = getCachedDreamVerdict(ctx.db, day.filePath, contentHash);
    if (cachedVerdict) {
      cached += 1;
      const target = cachedVerdict.verdict === "worth" ? worthDays : routineDays;
      target.push({
        ...day,
        content,
        contentHash,
        verdict: cachedVerdict.verdict,
        reason: cachedVerdict.reason || "",
        cached: true,
      });
      continue;
    }

    const estimateUsd = asFiniteNumber(payload.filterEstimateUsd, 0.002);
    if (!canSpend(ctx.cost, costUsd, estimateUsd)) {
      break;
    }

    const verdict = await scoreJournalDay({ ...day, content, contentHash, model, ctx });
    const normalizedVerdict = verdict?.verdict === "worth" ? "worth" : "routine";
    const actualCost = Number(verdict?.costUsd) || 0;
    if (actualCost > 0 && !canSpend(ctx.cost, costUsd, actualCost)) {
      break;
    }
    scored += 1;
    costUsd += actualCost;
    inputTokens += Number(verdict?.inputTokens) || Number(verdict?.usage?.input) || 0;
    outputTokens += Number(verdict?.outputTokens) || Number(verdict?.usage?.output) || 0;

    const row = {
      ...day,
      content,
      contentHash,
      verdict: normalizedVerdict,
      reason: verdict?.reason || "",
      model,
      scoredAt: ctx.now instanceof Date ? ctx.now.toISOString() : new Date().toISOString(),
      costUsd: actualCost,
      cached: false,
    };
    saveDreamVerdict(ctx.db, row);
    if (normalizedVerdict === "worth") worthDays.push(row);
    else routineDays.push(row);
  }

  return {
    worthDays,
    routineDays,
    droppedDays,
    scored,
    cached,
    inputTokens,
    outputTokens,
    costUsd,
  };
}

function safeSlug(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

function reflectionSlugForDay(day) {
  const date = safeSlug(day?.date) || "unknown-date";
  const hash = String(day?.contentHash || hashJournalContent(day?.content || ""))
    .slice(0, 10)
    .toLowerCase();
  return `${date}-${hash || "nohash"}`;
}

function reflectionPathForDay(vaultRoot, day) {
  return join(vaultRoot, ".orion", "reflections", `${reflectionSlugForDay(day)}.md`);
}

function extractVerbatimQuotes(content) {
  return String(content || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#") && !line.startsWith("---"))
    .filter((line) => !/^\[kind:/.test(line))
    .map((line) => line.replace(/^[-*]\s*/, "").trim())
    .filter(Boolean)
    .slice(0, 6);
}

function fallbackReflectionBody(day) {
  const quotes = extractVerbatimQuotes(day?.content)
    .map((line) => `> ${line}`)
    .join("\n");
  const quoteBlock = quotes || "> No verbatim journal line was available.";
  return [
    `# Reflection Candidate - ${day?.date || "unknown date"}`,
    "",
    "This is a reviewable candidate shaped from the journal day. Do not treat it as durable truth until the user accepts it.",
    "",
    "## Verbatim Journal Evidence",
    "",
    quoteBlock,
    "",
    "## Candidate Synthesis",
    "",
    "Review the quoted evidence before promoting any conclusion from this candidate.",
  ].join("\n");
}


export async function defaultSynthesizeJournalDay({ day, model, ctx }) {
  const fallback = fallbackReflectionBody(day);
  const log = ctx?.log;
  try {
    const route = await resolveRouteOrWarn(model, "synthesize", log);
    if (!route) return { text: fallback };

    const completion = await runDreamCompletion({
      route,
      phase: "synthesize",
      model,
      systemPrompt:
        "Write one reviewable Orion reflection candidate from a dated journal. " +
        "Preserve user wording in verbatim block quotes. Do not promote claims to durable memory. " +
        "Return markdown body only; no YAML frontmatter.",
      userContent:
        `Date: ${day?.date || "unknown"}\n` +
        `Source journal: ${day?.filePath || ""}\n\n` +
        String(day?.content || "").slice(0, 48_000),
    });
    return {
      text: completion.text || fallback,
      usage: completion.usage,
      costUsd: completion.costUsd,
      inputTokens: completion.inputTokens,
      outputTokens: completion.outputTokens,
    };
  } catch (err) {
    if (typeof log === "function") {
      log(
        `[dream-cycle] synthesize LLM failed (${err?.message || err}) — using template reflection`,
      );
    }
    return { text: fallback };
  }
}

function reflectionMarkdown({ day, body, model, now }) {
  const sourceJournal = String(day?.filePath || "");
  const contentHash = String(day?.contentHash || hashJournalContent(day?.content || ""));
  const createdAt = (now instanceof Date ? now : new Date()).toISOString();
  const safeBody = String(body || "").trim() || fallbackReflectionBody(day);
  return [
    "---",
    "kind: reflection",
    `date: ${day?.date || ""}`,
    "source: dream-cycle",
    "status: candidate",
    `sourceJournal: ${JSON.stringify(sourceJournal)}`,
    `contentHash: ${contentHash}`,
    `model: ${JSON.stringify(model || "")}`,
    `createdAt: ${createdAt}`,
    "---",
    "",
    safeBody,
    "",
    `Provenance: shaped from your journal on ${day?.date || "unknown date"}.`,
  ].join("\n");
}

export async function synthesize(ctx = {}, worthDays = []) {
  const payload = ctx.payload || {};
  const model = payload.synthModel || DEFAULT_DREAM_SYNTH_MODEL;
  const synthesizeJournalDay =
    typeof ctx.synthesizeJournalDay === "function"
      ? ctx.synthesizeJournalDay
      : defaultSynthesizeJournalDay;
  // Incremental cap: synthesize at most maxSynthDays per run, OLDEST first,
  // so a backlog drains across nights instead of one marathon run racing the
  // job timeout. Already-written reflections are skipped below (idempotent),
  // so deferred days are picked up on the next fire.
  const maxSynthDays = Math.max(
    1,
    asFiniteNumber((ctx.payload || {}).maxSynthDays, DEFAULT_DREAM_MAX_SYNTH_DAYS),
  );
  const ordered = (Array.isArray(worthDays) ? [...worthDays] : []).sort((a, b) =>
    String(a?.date || "").localeCompare(String(b?.date || "")),
  );
  const days = ordered.slice(0, maxSynthDays);
  const reflectionsWritten = [];
  const reflectionsSkipped = ordered
    .slice(maxSynthDays)
    .map((day) => ({ ...day, reason: "deferred" }));
  let inputTokens = 0;
  let outputTokens = 0;
  let costUsd = 0;

  for (const day of days) {
    const estimateUsd = asFiniteNumber(payload.synthEstimateUsd, 0.04);
    if (!canSpend(ctx.cost, costUsd, estimateUsd)) {
      reflectionsSkipped.push({ ...day, reason: "budget" });
      break;
    }

    const contentHash = day.contentHash || hashJournalContent(day.content || "");
    const enrichedDay = { ...day, contentHash };
    const filePath = reflectionPathForDay(ctx.vaultRoot, enrichedDay);
    if (existsSync(filePath)) {
      reflectionsSkipped.push({
        ...enrichedDay,
        path: filePath,
        slug: basename(filePath, ".md"),
        reason: "exists",
      });
      continue;
    }

    const generated = await synthesizeJournalDay({ day: enrichedDay, model, ctx });
    const actualCost = Number(generated?.costUsd) || 0;
    if (actualCost > 0 && !canSpend(ctx.cost, costUsd, actualCost)) {
      reflectionsSkipped.push({ ...enrichedDay, reason: "budget" });
      break;
    }

    const text = String(generated?.text || "").trim();
    if (!text) {
      reflectionsSkipped.push({ ...enrichedDay, reason: "empty" });
      continue;
    }

    const markdown = reflectionMarkdown({
      day: enrichedDay,
      body: text,
      model,
      now: ctx.now,
    });
    const writeResult =
      typeof ctx.writeTextFile === "function"
        ? ctx.writeTextFile({ filePath, text: markdown })
        : writeOrionTextFile({ vaultRoot: ctx.vaultRoot, filePath, text: markdown, now: ctx.now });

    if (typeof ctx.invoke === "function") {
      try {
        Promise.resolve(
          ctx.invoke("index_path", {
            path: writeResult.path,
            source: "reflection",
            entityType: "document",
          }),
        ).catch(() => {});
      } catch {
        // Fail-soft: the reflection candidate already landed on disk.
      }
    }

    inputTokens += Number(generated?.inputTokens) || Number(generated?.usage?.input) || 0;
    outputTokens += Number(generated?.outputTokens) || Number(generated?.usage?.output) || 0;
    costUsd += actualCost;
    reflectionsWritten.push({
      date: enrichedDay.date,
      path: writeResult.path,
      slug: basename(writeResult.path, ".md"),
      sourceJournal: enrichedDay.filePath,
      contentHash,
      model,
      status: "candidate",
    });
  }

  return {
    reflectionsWritten,
    reflectionsSkipped,
    inputTokens,
    outputTokens,
    costUsd,
  };
}

function parseFrontmatterValue(content, key) {
  const match = new RegExp(`^${key}:\\s*(.+)$`, "m").exec(String(content || ""));
  if (!match) return "";
  return match[1].trim().replace(/^["']|["']$/g, "");
}

function dateFromReflectionFile(name, content) {
  const frontmatterDate = parseFrontmatterValue(content, "date");
  if (/^\d{4}-\d{2}-\d{2}$/.test(frontmatterDate)) return frontmatterDate;
  const match = /^(\d{4}-\d{2}-\d{2})-/.exec(name);
  return match ? match[1] : null;
}

function listReflectionFiles(vaultRoot, opts = {}) {
  const now = opts.now instanceof Date ? opts.now : new Date();
  const lookbackDays = Math.max(
    1,
    Math.floor(asFiniteNumber(opts.lookbackDays, DEFAULT_PATTERN_LOOKBACK_DAYS)),
  );
  const earliest = dateDaysAgo(now, lookbackDays);
  const latest = isoDate(now);
  const dir = join(vaultRoot, ".orion", "reflections");
  let entries = [];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => {
      if (!entry.name.toLowerCase().endsWith(".md")) return null;
      const path = join(dir, entry.name);
      let content = "";
      try {
        content = readFileSync(path, "utf8");
      } catch {
        return null;
      }
      const date = dateFromReflectionFile(entry.name, content);
      if (!date || date < earliest || date > latest) return null;
      const status = parseFrontmatterValue(content, "status") || "candidate";
      return {
        id: basename(path, ".md"),
        date,
        path,
        content,
        status,
        sourceJournal: parseFrontmatterValue(content, "sourceJournal"),
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.date.localeCompare(b.date) || a.path.localeCompare(b.path));
}

const PATTERN_STOP_WORDS = new Set([
  "about",
  "after",
  "again",
  "before",
  "candidate",
  "could",
  "dream",
  "from",
  "journal",
  "pattern",
  "reflection",
  "should",
  "source",
  "status",
  "their",
  "there",
  "these",
  "this",
  "through",
  "verbatim",
  "where",
  "which",
  "would",
]);

function uniqueStrings(values) {
  return [...new Set((Array.isArray(values) ? values : []).map((v) => String(v || "").trim()).filter(Boolean))];
}

function reflectionSignals(reflection) {
  const content = String(reflection?.content || "");
  const wikilinks = [...content.matchAll(/\[\[([^\]]+)\]\]/g)].map((m) => m[1].trim());
  const hashtags = [...content.matchAll(/(?:^|\s)#([a-z0-9_-]{3,})/gi)].map((m) =>
    m[1].toLowerCase(),
  );
  const words = content
    .toLowerCase()
    .split(/[^a-z0-9_]+/g)
    .filter((word) => word.length >= 5 && !PATTERN_STOP_WORDS.has(word))
    .slice(0, 80);
  return {
    entities: uniqueStrings(wikilinks),
    topics: uniqueStrings([...hashtags, ...words]),
  };
}

function jaccardSimilarity(setA, setB) {
  let intersection = 0;
  for (const item of setA) {
    if (setB.has(item)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function countOccurrences(values) {
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) || 0) + 1);
  return counts;
}

function buildReflectionClusters(reflections, minEvidence) {
  const parsed = reflections.map((reflection) => {
    const signals = reflectionSignals(reflection);
    return {
      ...reflection,
      _entities: signals.entities,
      _topics: signals.topics,
    };
  });
  const adjacency = new Map();
  for (let i = 0; i < parsed.length; i += 1) {
    for (let j = i + 1; j < parsed.length; j += 1) {
      const setA = new Set([...parsed[i]._entities, ...parsed[i]._topics]);
      const setB = new Set([...parsed[j]._entities, ...parsed[j]._topics]);
      if (setA.size === 0 || setB.size === 0) continue;
      if (jaccardSimilarity(setA, setB) >= 0.3) {
        if (!adjacency.has(i)) adjacency.set(i, new Set());
        if (!adjacency.has(j)) adjacency.set(j, new Set());
        adjacency.get(i).add(j);
        adjacency.get(j).add(i);
      }
    }
  }

  const visited = new Set();
  const clusters = [];
  for (let i = 0; i < parsed.length; i += 1) {
    if (visited.has(i) || !adjacency.has(i)) continue;
    const component = [];
    const queue = [i];
    visited.add(i);
    while (queue.length > 0) {
      const current = queue.shift();
      component.push(current);
      for (const neighbor of adjacency.get(current) || []) {
        if (!visited.has(neighbor)) {
          visited.add(neighbor);
          queue.push(neighbor);
        }
      }
    }
    const items = component.map((idx) => parsed[idx]);
    if (items.length < minEvidence) continue;
    const topicCounts = countOccurrences(items.flatMap((item) => item._topics));
    const entityCounts = countOccurrences(items.flatMap((item) => item._entities));
    clusters.push({
      reflections: items,
      sharedTopics: [...topicCounts.entries()].filter(([, count]) => count >= 2).map(([topic]) => topic),
      sharedEntities: [...entityCounts.entries()]
        .filter(([, count]) => count >= 2)
        .map(([entity]) => entity),
    });
  }
  return clusters;
}

function parsePatternJson(text) {
  const cleaned = String(text || "")
    .trim()
    .replace(/^```(?:json)?/i, "")
    .replace(/```$/i, "")
    .trim();
  try {
    const parsed = JSON.parse(cleaned);
    return {
      summary: String(parsed?.summary || "").trim(),
      insight: String(parsed?.insight || "").trim(),
      entities: Array.isArray(parsed?.entities) ? uniqueStrings(parsed.entities) : [],
      topics: Array.isArray(parsed?.topics) ? uniqueStrings(parsed.topics) : [],
    };
  } catch {
    return null;
  }
}

function fallbackPatternForCluster(cluster) {
  const topics = uniqueStrings(cluster.sharedTopics).slice(0, 6);
  const entities = uniqueStrings(cluster.sharedEntities).slice(0, 6);
  const topicLabel = topics[0] || entities[0] || "recurring theme";
  return {
    summary: `Recurring reflection pattern around ${topicLabel}.`,
    insight:
      "Multiple reflection candidates point at the same theme. Review the evidence before promoting this pattern to durable memory.",
    entities,
    topics,
  };
}

export async function defaultDetectPattern({ cluster, model, ctx }) {
  const fallback = fallbackPatternForCluster(cluster);
  const log = ctx?.log;
  try {
    const route = await resolveRouteOrWarn(model, "patterns", log);
    if (!route) return fallback;
    const corpus = cluster.reflections
      .map((r) => `[${r.date}] ${r.path}\n${String(r.content || "").slice(0, 4_000)}`)
      .join("\n\n---\n\n");
    const completion = await runDreamCompletion({
      route,
      phase: "patterns",
      model,
      systemPrompt:
        "Find one recurring pattern across reflection candidates. Return only JSON: " +
        "{\"summary\":\"short\", \"insight\":\"reviewable insight\", \"entities\":[], \"topics\":[]}. " +
        "Do not promote it as truth; keep it reviewable.",
      userContent: corpus,
    });
    const parsed = parsePatternJson(completion.text);
    if (!parsed?.summary) return fallback;
    return {
      ...parsed,
      usage: completion.usage,
      costUsd: completion.costUsd,
      inputTokens: completion.inputTokens,
      outputTokens: completion.outputTokens,
    };
  } catch (err) {
    if (typeof log === "function") {
      log(
        `[dream-cycle] patterns LLM failed (${err?.message || err}) — using template pattern`,
      );
    }
    return fallback;
  }
}

function patternIdFor(pattern) {
  const evidence = JSON.stringify(pattern.evidence || []);
  return `pat_${createHash("sha256")
    .update(`${pattern.summary || ""}\0${pattern.insight || ""}\0${evidence}`, "utf8")
    .digest("hex")
    .slice(0, 16)}`;
}

function patternSlug(pattern) {
  const seed =
    safeSlug(pattern.summary) ||
    safeSlug((pattern.topics || [])[0]) ||
    safeSlug((pattern.entities || [])[0]) ||
    "pattern";
  return `${seed}-${patternIdFor(pattern).slice(4, 12)}`.slice(0, 80);
}

function patternMarkdown({ pattern, now }) {
  const createdAt = (now instanceof Date ? now : new Date()).toISOString();
  const evidence = uniqueStrings(pattern.evidence);
  const entities = uniqueStrings(pattern.entities);
  const topics = uniqueStrings(pattern.topics);
  return [
    "---",
    "kind: pattern",
    "source: dream-cycle",
    "status: candidate",
    `createdAt: ${createdAt}`,
    `evidence: ${JSON.stringify(evidence)}`,
    `entities: ${JSON.stringify(entities)}`,
    `topics: ${JSON.stringify(topics)}`,
    "---",
    "",
    `# ${pattern.summary}`,
    "",
    pattern.insight || "Review the evidence before promoting this pattern to durable memory.",
    "",
    "## Evidence",
    "",
    ...evidence.map((path) => `- ${path}`),
    "",
    "Provenance: shaped from recent reflection candidates.",
  ].join("\n");
}

function storeConsolidationDirect(db, pattern) {
  if (!db || typeof db.prepare !== "function") return false;
  const id = patternIdFor(pattern);
  const sourceChunkIds = JSON.stringify(uniqueStrings(pattern.evidence));
  const entities = JSON.stringify(uniqueStrings(pattern.entities));
  const topics = JSON.stringify(uniqueStrings(pattern.topics));
  db.prepare(
    `INSERT OR IGNORE INTO memory_consolidations (
       id, source_chunk_ids, summary, insight, entities, topics
     ) VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(id, sourceChunkIds, pattern.summary, pattern.insight || null, entities, topics);
  db.prepare(
    `INSERT OR IGNORE INTO memory_consolidations_fts (
       id, summary, insight, topics
     ) VALUES (?, ?, ?, ?)`,
  ).run(id, pattern.summary, pattern.insight || null, topics);
  return true;
}

async function storeConsolidation(ctx, pattern) {
  if (typeof ctx.storeConsolidation === "function") {
    await ctx.storeConsolidation(pattern);
    return true;
  }
  const id = patternIdFor(pattern);
  if (typeof ctx.invoke === "function") {
    await ctx.invoke("memory_store_consolidation", {
      id,
      sourceChunkIds: JSON.stringify(uniqueStrings(pattern.evidence)),
      summary: pattern.summary,
      insight: pattern.insight || null,
      entities: JSON.stringify(uniqueStrings(pattern.entities)),
      topics: JSON.stringify(uniqueStrings(pattern.topics)),
    });
    return true;
  }
  return storeConsolidationDirect(ctx.db, pattern);
}

async function detectPatternsForClusters(ctx, clusters, model) {
  if (typeof ctx.detectPatterns === "function") {
    const detected = await ctx.detectPatterns({ clusters, reflections: clusters.flatMap((c) => c.reflections), model, ctx });
    return Array.isArray(detected) ? detected : [];
  }
  const out = [];
  for (const cluster of clusters) {
    const detected = await defaultDetectPattern({ cluster, model, ctx });
    if (detected?.summary) {
      out.push({
        ...detected,
        evidence: cluster.reflections.map((r) => r.path),
        entities: detected.entities?.length ? detected.entities : cluster.sharedEntities,
        topics: detected.topics?.length ? detected.topics : cluster.sharedTopics,
      });
    }
  }
  return out;
}

async function runPatterns(ctx = {}) {
  const payload = ctx.payload || {};
  const model = payload.patternModel || DEFAULT_PATTERN_MODEL;
  const minEvidence = Math.max(
    1,
    Math.floor(asFiniteNumber(payload.minEvidence, DEFAULT_PATTERN_MIN_EVIDENCE)),
  );
  const reflections = listReflectionFiles(ctx.vaultRoot, {
    now: ctx.now,
    lookbackDays: payload.patternLookbackDays || DEFAULT_PATTERN_LOOKBACK_DAYS,
  }).filter((r) => r.status === "candidate");
  const clusters = buildReflectionClusters(reflections, minEvidence);
  const patternsWritten = [];
  const patternsSkipped = [];
  let consolidationsWritten = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let costUsd = 0;

  if (clusters.length === 0) {
    return {
      patternsWritten,
      patternsSkipped,
      consolidationsWritten,
      clustersFound: 0,
      inputTokens,
      outputTokens,
      costUsd,
    };
  }

  const estimateUsd = asFiniteNumber(payload.patternEstimateUsd, 0.08);
  if (!canSpend(ctx.cost, costUsd, estimateUsd)) {
    return {
      patternsWritten,
      patternsSkipped: [{ reason: "budget" }],
      consolidationsWritten,
      clustersFound: clusters.length,
      inputTokens,
      outputTokens,
      costUsd,
    };
  }

  const detected = await detectPatternsForClusters(ctx, clusters, model);
  for (const raw of detected) {
    const evidence = uniqueStrings(raw.evidence);
    if (evidence.length < minEvidence) {
      patternsSkipped.push({ ...raw, reason: "min-evidence" });
      continue;
    }
    const actualCost = Number(raw.costUsd) || 0;
    if (actualCost > 0 && !canSpend(ctx.cost, costUsd, actualCost)) {
      patternsSkipped.push({ ...raw, reason: "budget" });
      break;
    }
    const pattern = {
      summary: String(raw.summary || "").trim(),
      insight: String(raw.insight || "").trim(),
      entities: uniqueStrings(raw.entities),
      topics: uniqueStrings(raw.topics),
      evidence,
    };
    if (!pattern.summary) {
      patternsSkipped.push({ ...raw, reason: "empty" });
      continue;
    }
    const filePath = join(ctx.vaultRoot, ".orion", "patterns", `${patternSlug(pattern)}.md`);
    if (existsSync(filePath)) {
      patternsSkipped.push({ ...pattern, path: filePath, reason: "exists" });
      continue;
    }
    const markdown = patternMarkdown({ pattern, now: ctx.now });
    const writeResult =
      typeof ctx.writeTextFile === "function"
        ? ctx.writeTextFile({ filePath, text: markdown })
        : writeOrionTextFile({ vaultRoot: ctx.vaultRoot, filePath, text: markdown, now: ctx.now });

    if (typeof ctx.invoke === "function") {
      try {
        Promise.resolve(
          ctx.invoke("index_path", {
            path: writeResult.path,
            source: "pattern",
            entityType: "document",
          }),
        ).catch(() => {});
      } catch {
        // Fail-soft: pattern candidate already landed on disk.
      }
    }

    if (await storeConsolidation(ctx, pattern)) {
      consolidationsWritten += 1;
    }
    inputTokens += Number(raw.inputTokens) || Number(raw.usage?.input) || 0;
    outputTokens += Number(raw.outputTokens) || Number(raw.usage?.output) || 0;
    costUsd += actualCost;
    patternsWritten.push({
      ...pattern,
      id: patternIdFor(pattern),
      path: writeResult.path,
      status: "candidate",
      source: "dream-cycle",
    });
  }

  return {
    patternsWritten,
    patternsSkipped,
    consolidationsWritten,
    clustersFound: clusters.length,
    inputTokens,
    outputTokens,
    costUsd,
  };
}

export async function patterns() {
  return runPatterns(...arguments);
}

function accumulateUsage(target, result) {
  target.inputTokens += Number(result?.inputTokens) || 0;
  target.outputTokens += Number(result?.outputTokens) || 0;
  const cost = Number(result?.costUsd) || 0;
  if (cost > 0) target.cost.charge(cost);
}

export async function runDreamCycle(payload = {}, deps = {}) {
  const log = typeof deps.log === "function" ? deps.log : () => {};
  const now = deps.now instanceof Date ? deps.now : new Date();
  const vaultRoot = deps.vaultRoot || requireVaultRoot();

  if (!vaultRoot) {
    log("[dream-cycle] ORION_VAULT_ROOT not set; skipping nightly cycle");
    return {
      skipped: "no-vault-root",
      summary: "Dream-cycle skipped - no vault root configured.",
      costUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
    };
  }

  const statePath = dreamCycleStatePath(vaultRoot);
  const state = readJsonFile(statePath);
  const cooldownHours = Math.max(
    0,
    asFiniteNumber(payload.cooldownHours, DEFAULT_DREAM_COOLDOWN_HOURS),
  );
  const elapsedHours = hoursBetween(state.lastSuccessAt, now);
  if (elapsedHours < cooldownHours) {
    const summary =
      `Dream-cycle skipped - cooldown active (` +
      `${elapsedHours.toFixed(1)}h/${cooldownHours}h since last success).`;
    log(`[dream-cycle] ${summary}`);
    return {
      skipped: "cooldown",
      summary,
      costUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
    };
  }

  const usage = {
    inputTokens: 0,
    outputTokens: 0,
    cost: createCostTracker(payload.maxUsd),
  };
  const ctx = {
    payload,
    vaultRoot,
    now,
    date: isoDate(now),
    log,
    db: deps.db || null,
    scoreJournalDay: deps.scoreJournalDay,
    synthesizeJournalDay: deps.synthesizeJournalDay,
    invoke: deps.invoke,
    cost: usage.cost,
    writeTextFile: (args) => writeOrionTextFile({ vaultRoot, now, ...args }),
  };

  const filter = deps.significanceFilter || significanceFilter;
  const synth = deps.synthesize || synthesize;
  const patternPhase = deps.patterns || patterns;

  const filterResult = await filter(ctx);
  accumulateUsage(usage, filterResult);
  const worthDays = Array.isArray(filterResult?.worthDays) ? filterResult.worthDays : [];

  const synthResult = await synth(ctx, worthDays);
  accumulateUsage(usage, synthResult);

  const patternResult = await patternPhase(ctx, synthResult);
  accumulateUsage(usage, patternResult);

  writeJsonFile(statePath, {
    ...state,
    lastSuccessAt: now.toISOString(),
    lastSummaryAt: now.toISOString(),
  });

  const reflections = Array.isArray(synthResult?.reflectionsWritten)
    ? synthResult.reflectionsWritten.length
    : 0;
  const patternsWritten = Array.isArray(patternResult?.patternsWritten)
    ? patternResult.patternsWritten.length
    : 0;
  const scored = Number(filterResult?.scored) || 0;
  const routine = Array.isArray(filterResult?.routineDays)
    ? filterResult.routineDays.length
    : 0;
  const summary =
    `Dream-cycle: ${scored} journal day(s) scored, ${worthDays.length} worth processing, ` +
    `${routine} routine, ${reflections} reflection candidate(s), ` +
    `${patternsWritten} pattern candidate(s).`;
  log(`[dream-cycle] ${summary}`);

  return {
    summary,
    statePath,
    costUsd: usage.cost.spentUsd,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    filter: filterResult,
    synthesize: synthResult,
    patterns: patternResult,
  };
}

export async function executeDreamCycle(job, payload, deps = {}) {
  const log = typeof deps.log === "function" ? deps.log : () => {};
  const result = await runDreamCycle(payload, deps);
  log(
    `[cron:${job?.id || DREAM_CYCLE_JOB_ID}] dream-cycle -> ` +
      (result.skipped || "completed"),
  );

  return {
    sessionId: null,
    costUsd: result.costUsd || 0,
    inputTokens: result.inputTokens || 0,
    outputTokens: result.outputTokens || 0,
    responseText: result.summary,
  };
}
