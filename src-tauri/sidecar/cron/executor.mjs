/**
 * Cron Executor
 *
 * Executes scheduled LLM work through the in-process Pi lifecycle.
 *
 * H10 refactor (v5 hardening): prompt + toolset assembly moved to
 * cron/context.mjs. This module now owns only dispatch (executeIsolated +
 * executePiIsolated + prompt builders local to
 * dispatch) and re-exports the context helpers for backwards compatibility
 * with existing external importers (heartbeat.mjs, memory-extractor.mjs,
 * session-log-writer.mjs, cron-service.mjs, and test files that mock
 * executor.mjs directly).
 *
 * Dependency direction: executor → context (one-way). context.mjs MUST NOT
 * import from this file — that would create a circular import.
 *
 * See: docs/architecture/cron-engine-routing.md
 */

import { join } from "path";
import { existsSync, readFileSync, readdirSync, statSync, mkdirSync } from "fs";
import { promises as fsPromises } from "fs";
import { DEFAULT_MODEL } from "../config/constants.mjs";
import { getOrionHome } from "../lib/paths.mjs";
import { routeModel } from "../engine/model-router.mjs";
import { resolveBackgroundModel } from "../lib/preferences.mjs";
import { reportPiUsage } from "../usage-reporter.mjs";
import { buildPreapprovedToolRules } from "../engine/pi-access-profile.mjs";
import { isLangfuseEnabled, startObservation } from "../observability/index.mjs";
import { validateCronPayload } from "./schedule-helpers.mjs";
import {
  loadBackgroundPathGrantSnapshot,
  loadBackgroundRuleSnapshot,
  mergeRuleSnapshots,
} from "../permissions/rule-snapshot-store.mjs";
// VAL-1B-CLICRON: both-format PARA manifest reader — `resolveProjectDir`
// matches an entity by frontmatter `id` from either index.md or legacy
// _meta.yaml without mis-reading a markdown body line.
import { readManifest } from "../para/manifest-frontmatter.mjs";

// ============================================================================
// H7: Pi-path defensive timeout (per-effort mapping)
// ============================================================================

/**
 * Per-effort timeout ceiling for the Pi cron dispatch path (milliseconds).
 *
 * The Pi path runs in-process and relies on `controller.abort()`; this ceiling
 * caps how long we wait
 * for a provider to honor that abort (or to respond at all). A Composio cold
 * start that never resolves, or a wedged upstream provider, would hold a cron
 * concurrency slot indefinitely.
 *
 * Values are keyed by the existing `payload.effort` field (validated at
 * create/update time by IMPL-004 in the predecessor WFS). Unknown or missing
 * effort falls back to `low` (most conservative ceiling — fail-fast by
 * default).
 *
 * Per user decision 2026-04-17, `payload.timeoutMs` override is deferred
 * to v2.
 *
 * @type {Readonly<{low:number, medium:number, high:number, max:number}>}
 */
export const PI_TIMEOUT_BY_EFFORT = Object.freeze({
  low: 120_000, // 2 min — heartbeat-class jobs
  medium: 180_000, // 3 min — standard background work
  high: 300_000, // 5 min — research / tool-heavy
  max: 600_000, // 10 min — exceptional long-running jobs (hard ceiling)
});

/**
 * Watchdog grace period after `controller.abort()` fires. If the Pi promise
 * still hasn't settled within this window, we log a warning — this flags
 * provider SDKs that don't honor AbortSignal so we can file follow-ups.
 */
const PI_ABORT_WATCHDOG_MS = 10_000;

// ============================================================================
// IMPL-4: Cron Run Event Streaming (Pi branch only)
// ============================================================================
//
// The Pi cron branch previously passed `emit: () => {}` — every tool /
// text / thinking event emitted during a background agent run was discarded.
// Now those events are:
//   1. Persisted to a per-run JSONL artifact (disk, replayable)
//   2. Forwarded live over IPC as `cronRunEvent` so the Run History UI can
//      render them in real time while the run is in flight
//
// The emit function MUST be synchronous (fire-and-forget) so Pi's
// session.subscribe callback is never blocked on disk I/O. Per F-02 of the
// plan verification, we serialize writes per-run via a Promise chain — this
// preserves event ordering without using `fs.writeFileSync`.
//
// JSONL storage path: {ORION_APP_DATA_DIR}/cron-run-events/{runId}.jsonl.
// Cleanup: files older than 30 days are deleted on sidecar startup by
// cron-service.mjs::_cleanupCronRunEvents. See IMPL-4 spec.

/**
 * Compute the JSONL artifact path for a given cron run. Returns null when
 * ORION_APP_DATA_DIR isn't set (tests / bootstrap edge cases) — callers
 * should treat null as "events disabled for this run" and skip emit wiring.
 *
 * @param {string} runId - Cron run UUID (from cron-service.executeJob)
 * @returns {string|null} Absolute JSONL path or null if disabled
 */
export function computeCronEventsPath(runId) {
  if (!runId || typeof runId !== "string") return null;
  const appDataDir = process.env.ORION_APP_DATA_DIR;
  if (!appDataDir) return null;
  return join(appDataDir, "cron-run-events", `${runId}.jsonl`);
}

/**
 * Ensure the directory for cron-run-events exists. Idempotent — safe to call
 * on every run. Silent on errors (disk full, readonly FS) — the emit itself
 * will surface the failure as a background appendFile rejection.
 *
 * @returns {string|null} The directory path if ORION_APP_DATA_DIR is set,
 *                       else null.
 */
export function ensureCronEventsDir() {
  const appDataDir = process.env.ORION_APP_DATA_DIR;
  if (!appDataDir) return null;
  const dir = join(appDataDir, "cron-run-events");
  try {
    mkdirSync(dir, { recursive: true });
  } catch {
    /* best-effort; if this fails appendFile will surface the error */
  }
  return dir;
}

/**
 * Build a synchronous, fire-and-forget emit function for a cron run.
 *
 * Contract:
 *   - emit(event) MUST return immediately (no await). Pi's subscribe callback
 *     must not block on disk I/O.
 *   - Events are serialized per-run: the returned `flush()` promise resolves
 *     when all queued writes have completed. Call flush() before marking the
 *     run completed so the JSONL file is fully written before replay.
 *   - Write failures are swallowed individually (logged via `log`) so a
 *     single bad write doesn't poison the chain for later events.
 *   - Also forwards each event over IPC via parentEmit wrapped as
 *     `{ type: "cronRunEvent", runId, event }` — the Rust sidecar routes
 *     this to the `orion://cron/update` channel which the frontend
 *     cronRunEventsStore consumes.
 *
 * @param {object} opts
 * @param {string} opts.runId       - Cron run UUID
 * @param {string|null} opts.eventsPath - JSONL artifact path (null → skip disk)
 * @param {function} opts.parentEmit   - Upstream emit (cron-service._emit)
 * @param {function} [opts.log]        - Logger for async write errors
 * @returns {{ emit: function, flush: () => Promise<void> }}
 */
export function createCronEmit({
  runId,
  eventsPath,
  parentEmit,
  log = () => {},
}) {
  // Per-run write-queue: each append chains onto the previous via .then(),
  // preserving line-order and never returning rejected promises to the chain
  // (so one bad write doesn't block later writes).
  let queue = Promise.resolve();

  const emit = (event) => {
    if (!event || typeof event !== "object") return;

    // 1) Fire-and-forget disk write — always scheduled first so the JSONL
    //    file captures the exact wire-order the Pi session produced.
    if (eventsPath) {
      const line = JSON.stringify(event) + "\n";
      queue = queue.then(() =>
        fsPromises.appendFile(eventsPath, line, "utf8").catch((err) => {
          try {
            log(
              `[cron-emit] appendFile failed (run=${runId}): ${err?.message || String(err)}`,
            );
          } catch {
            /* logging is best-effort */
          }
        }),
      );
    }

    // 2) Fire-and-forget IPC forward — wrapped so the sidecar stdout reader
    //    can route it to the frontend cronRunEventsStore (channel:
    //    orion://cron/update, with type=cronRunEvent + runId + event fields).
    //    parentEmit is itself fire-and-forget (JSON.stringify + stdout.write).
    if (typeof parentEmit === "function") {
      try {
        parentEmit({ type: "cronRunEvent", runId, event });
      } catch {
        /* IPC emit is best-effort; never fail the run */
      }
    }
  };

  const flush = () => queue;

  return { emit, flush };
}

// H10: prompt + toolset assembly lives in context.mjs. We import the helpers
// executePiIsolated uses and re-export the full surface for backwards
// compatibility (external callers still `import { CRON_TOOLS_CHEATSHEET, ... }
// from './executor.mjs'`).
import {
  CRON_TOOLS_CHEATSHEET,
  buildCronAppend,
  buildSystemPromptForJob,
  buildCronSystemPrompt,
  buildCronPiToolset,
  loadEntityClaudeMd,
} from "./context.mjs";
// Note: piAgentQuery is loaded LAZILY (dynamic import inside executePiIsolated)
// because pi-session.mjs eagerly calls tmpdir()/mkdirSync() at module load. We
// avoid paying that cost (and breaking tests that mock 'os' partially) when no
// Pi-routed job runs. See `engine/pi-session.mjs` line ~100.

// ============================================================================
// Re-exports (H10 — backwards compatibility for external importers)
// ============================================================================

// Context helpers live in ./context.mjs after the H10 extraction. Re-exporting
// them here keeps heartbeat.mjs / memory-extractor.mjs / session-log-writer.mjs
// / cron-service.mjs / test mocks working without forced churn. New call sites
// SHOULD import directly from './context.mjs' — the 3 external cron importers
// were updated to prefer the direct path (cleaner dep graph).
export {
  CRON_TOOLS_CHEATSHEET,
  buildCronAppend,
  buildSystemPromptForJob,
  buildCronSystemPrompt,
  buildCronPiToolset,
  loadEntityClaudeMd,
};

// ============================================================================
// executeIsolated — Pi-only dispatcher
// ============================================================================

/**
 * Execute a cron job through the single in-process Pi lifecycle. Model labels,
 * including bare Claude labels and recipe payloads, are normalized by
 * routeModel() before entering executePiIsolated exactly once.
 *
 * @param {object} job - The cron job row from SQLite
 * @param {object} deps - Dependencies (see executor.d.mts)
 * @returns {Promise<import('./executor.d.mts').ExecutionResult>}
 */
export async function executeIsolated(job, deps) {
  const payload = JSON.parse(job.payload);

  // WFS-multica-backend-port IMPL-004: Autopilot dispatch.
  // Autopilot-typed payloads are handled by sidecar/autopilot/runner.mjs,
  // which owns the proposal / auto-enqueue state machine. They skip
  // validateCronPayload (no model/effort) and the model-routing logic below.
  if (payload?.type === "autopilot") {
    return executeAutopilotIsolated(job, payload, deps);
  }

  // F-005 Archive IMPL-015: nightly stale-detection sweep. The built-in
  // '0 3 * * *' job (seeded by cron-service.mjs::_seedStaleDetectionJob)
  // carries payload.type='stale-detection'. Like the autopilot path it is
  // internal bookkeeping — no child sidecar, no LLM work — so it skips
  // validateCronPayload + model routing. The sweep writes archive candidates
  // as autopilot_runs proposed rows (C2) and NEVER moves files.
  if (payload?.type === "stale-detection") {
    return executeStaleDetectionIsolated(job, payload, deps);
  }

  // Phase 4 / 4a: nightly memory-distillation sweep. The built-in '0 4 * * *'
  // job (seeded by cron-service.mjs::_seedMemoryDistillationJob) carries
  // payload.type='memory-distillation'. Like stale-detection it is internal
  // bookkeeping over the per-agent MEMORY.md bundles — no child sidecar — but
  // it MAY make a cheap in-process Pi LLM call per over-threshold bundle. It
  // skips validateCronPayload + model routing (the handler routes payload.model
  // itself when distilling).
  if (payload?.type === "memory-distillation") {
    return executeMemoryDistillationIsolated(job, payload, deps);
  }

  // Brain compounding: nightly dream-cycle sweep. Internal cron module with
  // its own phase-level model calls/cost rails, so it dispatches before generic
  // model routing and never spawns a child sidecar for the job wrapper itself.
  if (payload?.type === "dream-cycle") {
    return executeDreamCycleIsolated(job, payload, deps);
  }

  // IMPL-004 (cron): defensive validation of effort + sessionMode on every
  // dispatch. The MCP tool already validates at create/update time, but jobs
  // may have been hand-edited or persisted before validation existed. Reject
  // at run time so invalid values surface immediately rather than silently
  // being ignored downstream.
  validateCronPayload(payload);

  // IMPL-006: three-level model precedence:
  //   1. payload.model            (per-job override, set by the user/agent)
  //   2. cron_default_model pref  (user's default for unspecified cron jobs)
  //   3. DEFAULT_MODEL            (hardcoded fallback in constants.mjs)
  // deps.db is supplied by cron-service.executeJob; bare callers (tests) get
  // DEFAULT_MODEL straight through when payload.model is absent.
  const resolvedModel =
    payload.model ||
    (deps?.db
      ? resolveBackgroundModel(deps.db, "cron_default_model", {
          log: deps?.log,
        })
      : null) ||
    DEFAULT_MODEL;

  const route = routeModel(resolvedModel);
  payload.model = resolvedModel;
  return executePiIsolated(job, payload, route, deps);
}

// ============================================================================
// executeAutopilotIsolated — WFS-multica IMPL-004 autopilot path
// ============================================================================

/**
 * Dispatch an autopilot cron fire to sidecar/autopilot/runner.mjs. No child
 * sidecar is spawned; runner.fireAutopilot does a direct vault-DB write
 * against the existing process's DB path.
 *
 * Returns a synthetic ExecutionResult (no sessionId, zero tokens/cost) —
 * autopilot fires are internal bookkeeping, not LLM work. The work only
 * happens when a user accepts a proposal (which creates a para_task_run
 * that flows through the normal chat pipeline).
 *
 * @param {object} job - cron job row
 * @param {object} payload - parsed payload with type='autopilot'
 * @param {object} deps
 * @returns {Promise<import('./executor.d.mts').ExecutionResult>}
 */
async function executeAutopilotIsolated(job, payload, { log = () => {} } = {}) {
  if (!payload?.autopilotId || typeof payload.autopilotId !== "string") {
    throw new Error(
      `executeAutopilotIsolated: payload.autopilotId required (job ${job.id})`,
    );
  }
  // Import lazily so the rest of the cron pipeline has no static dep on
  // autopilot/*. Keeps the module graph clean and lets tests mock the
  // runner by stubbing the import map.
  const { fireAutopilot } = await import("../autopilot/runner.mjs");

  const result = fireAutopilot(payload.autopilotId, {
    triggerId: payload.triggerId || null,
    source: "schedule",
  });

  log(
    `[cron:${job.id}] autopilot dispatch → ${result.status} (runId=${result.autopilotRunId || "none"})`,
  );

  return {
    sessionId: null,
    costUsd: 0,
    inputTokens: 0,
    outputTokens: 0,
    // Surface the autopilot runId so the cron_run_logs row carries it.
    result: JSON.stringify({
      kind: "autopilot",
      autopilotRunId: result.autopilotRunId,
      status: result.status,
      title: result.title || null,
    }),
  };
}

// ============================================================================
// executeStaleDetectionIsolated — F-005 Archive IMPL-015 (C2)
// ============================================================================

/**
 * Dispatch the nightly stale-detection cron fire to cron/stale-detection.mjs.
 * No child sidecar is spawned — the sweep does direct vault-DB writes against
 * the current process's DB handle (deps.db, supplied by cron-service).
 *
 * The sweep writes archive candidates as `autopilot_runs` rows with
 * status='proposed' (C2 routing) and NEVER moves a file — the AI-WITH-YOU
 * suggest-never-archives invariant (regression-gated by IMPL-016).
 *
 * Returns the cron ExecutionResult contract — `responseText` carries the
 * summary so cron-service writes it into `cron_runs.summary`. Zero tokens/cost.
 *
 * @param {object} job - cron job row
 * @param {object} payload - parsed payload with type='stale-detection'
 * @param {object} deps - cron deps (deps.db is the live vault DB handle)
 * @returns {Promise<import('./executor.d.mts').ExecutionResult>}
 */
async function executeStaleDetectionIsolated(job, payload, deps = {}) {
  // Import lazily so the rest of the cron pipeline has no static dep on
  // stale-detection.mjs — keeps the module graph clean and lets tests mock
  // the sweep by stubbing the import map.
  const { executeStaleDetection } = await import("./stale-detection.mjs");
  return executeStaleDetection(job, payload, deps);
}

// ============================================================================
// executeMemoryDistillationIsolated — Phase 4 / 4a
// ============================================================================

/**
 * Dispatch the nightly memory-distillation cron fire to
 * cron/memory-distillation.mjs. No child sidecar is spawned — the sweep reads
 * + compacts the per-agent MEMORY.md bundles in-process (and may make a cheap
 * in-process Pi LLM call per over-threshold bundle).
 *
 * Returns the cron ExecutionResult contract — `responseText` carries the
 * summary so cron-service writes it into `cron_runs.summary`.
 *
 * @param {object} job - cron job row
 * @param {object} payload - parsed payload with type='memory-distillation'
 * @param {object} deps - cron deps
 * @returns {Promise<import('./executor.d.mts').ExecutionResult>}
 */
async function executeMemoryDistillationIsolated(job, payload, deps = {}) {
  // Import lazily so the rest of the cron pipeline has no static dep on
  // memory-distillation.mjs — keeps the module graph clean and lets tests mock
  // the sweep by stubbing the import map.
  const { executeMemoryDistillation } = await import("./memory-distillation.mjs");
  return executeMemoryDistillation(job, payload, deps);
}

// ============================================================================
// executeDreamCycleIsolated — brain compounding
// ============================================================================

/**
 * Dispatch the nightly dream-cycle cron fire to cron/dream-cycle.mjs.
 *
 * @param {object} job - cron job row
 * @param {object} payload - parsed payload with type='dream-cycle'
 * @param {object} deps - cron deps
 * @returns {Promise<import('./executor.d.mts').ExecutionResult>}
 */
async function executeDreamCycleIsolated(job, payload, deps = {}) {
  const { executeDreamCycle } = await import("./dream-cycle.mjs");
  return executeDreamCycle(job, payload, deps);
}

// ============================================================================
// executePiIsolated — Pi engine path (in-process piAgentQuery)  (IMPL-001)
// ============================================================================

/**
 * Execute a cron job in-process via the Pi engine. This does NOT spawn a
 * child sidecar — it calls `runPiSession()` (`engine/pi-session-host.mjs`)
 * inside the cron-service process. Cancellation is via AbortController (T3).
 *
 * piCwd resolution (T4):
 *   - deps.piCwd (set by heartbeat / memory-extractor — vault root for Write/Edit)
 *   - falls back to deps.projectDir (default cron callers)
 *
 * Return-shape mapping (T6):
 *   Pi returns { text, usage:{inputTokens, outputTokens}, cost:{totalUsd}, ... }
 *   Cron contract is { sessionId, costUsd, inputTokens, outputTokens, responseText }.
 *   Heartbeat reads `responseText` (heartbeat.mjs:~617) to decide HEARTBEAT_OK
 *   suppression — populating it from `text` is critical.
 *
 * In-process tick concurrency: cron-service.mjs ticks fire-and-forget jobs via
 * `executeJob(job).catch(...)` (cron-service.mjs:419) and gates concurrency on
 * `_runningChildren.size >= _maxConcurrentChildren`. Pi calls don't block the
 * tick loop because the dispatch is also async — but they DO occupy a slot,
 * which is the desired behavior (same backpressure model as Claude path).
 *
 * @param {object} job - The cron job row from SQLite
 * @param {object} payload - Pre-parsed job payload
 * @param {{engine:'pi', provider:string, modelId:string}} route - Routing decision from routeModel()
 * @param {object} deps
 * @param {function} deps.log - Logging function
 * @param {string} deps.projectDir - Project directory path (Claude default cwd)
 * @param {string} [deps.orionDir] - Orion repo root containing prompts/ (required for Pi parity)
 * @param {string[]} [deps.skillsPaths] - Skill discovery roots (Pi ResourceLoader)
 * @param {string} [deps.piCwd] - Override cwd for Pi tools — heartbeat/memory-extractor
 *                                pass getOrionHome() so Read/Write/Edit can reach
 *                                vault CLAUDE.md files (T4)
 * @param {object} [deps.sandboxPolicy] - User capability override for pi_sandbox
 * @param {{abortController: AbortController|null, aborted: boolean}} [deps.childRef] - Pi cancellation handle
 * @param {string} [deps.runId] - Cron run UUID (IMPL-4 — enables event streaming to Run History)
 * @param {function} [deps.emitUpstream] - Parent emit channel (IMPL-4 — forwards cronRunEvent to UI)
 * @returns {Promise<import('./executor.d.mts').ExecutionResult & {engine:'pi', provider:string, modelId:string, eventsJsonlPath?: string|null}>}
 */
async function executePiIsolated(job, payload, route, deps) {
  const {
    log = () => {},
    projectDir,
    orionDir,
    skillsPaths,
    piCwd,
    sandboxPolicy,
    childRef,
    buildSystemPrompt,
    runId,
    emitUpstream,
  } = deps;
  void skillsPaths;

  const conversationId = `cron_${job.id}`;
  const requestId = `cron_${job.id}`;

  // IMPL-4: Per-run event sink for Run History streaming.
  //   - eventsPath: JSONL artifact on disk (replay for completed runs)
  //   - cronEmit.emit: sync, fire-and-forget (Pi subscribe callback never blocks)
  //   - cronEmit.flush: awaitable — called before we return so the JSONL is
  //     complete when the UI later calls get_cron_run_events.
  // If ORION_APP_DATA_DIR is unset (boot-edge / misconfigured tests), eventsPath
  // is null and disk writes are skipped; IPC forwarding still works if
  // emitUpstream was passed.
  ensureCronEventsDir();
  const eventsPath = runId ? computeCronEventsPath(runId) : null;
  const cronEmit = createCronEmit({
    runId: runId || requestId,
    eventsPath,
    parentEmit: emitUpstream,
    log,
  });

  // H1: sessionMode='project' resolution.
  //   - 'project' → resolve job.project_id to vault Projects/{slug} cwd AND
  //                 load entity CLAUDE.md for the system prompt append.
  //   - resolution failure → fall back to isolated mode (fail-open) with warn log.
  //   - 'isolated' / 'persistent' → unchanged.
  //
  // piCwd from heartbeat / memory-extractor takes precedence — those jobs
  // explicitly target the vault root for Read/Write/Edit, not a specific
  // project directory. Only the default (no piCwd) path switches on 'project'.
  let effectiveCwd = piCwd || projectDir;
  let projectClaudeMd = null;
  if (payload.sessionMode === "project" && !piCwd) {
    const projRes = resolveProjectCwd(job?.project_id, {
      vaultRoot: getOrionHome(),
    });
    if (projRes.ok) {
      effectiveCwd = projRes.cwd;
      projectClaudeMd = projRes.claudeMd;
      log(
        `[job:${job.id}] sessionMode=project resolved project_id=${job.project_id} → cwd=${effectiveCwd} claudeMd=${projectClaudeMd ? "loaded" : "absent"}`,
      );
    } else {
      log(
        `[cron] sessionMode=project requested but project ${job?.project_id || "<none>"} did not resolve; falling back to isolated. reason=${projRes.reason}`,
      );
    }
  }
  // Spec 6 (B3): canonicalize BEFORE rule building + policy minting so
  // project-scoped rule snapshots normalize against the exact path the
  // branded context validates with. PI BRANCH ONLY (BR-3): the Claude
  // branch mints no background policy and must stay byte-identical to
  // origin/main flag-off — its child cwd passes through uncanonicalized.
  try {
    const { realpathSync } = await import("node:fs");
    effectiveCwd = realpathSync(effectiveCwd);
  } catch {
    /* missing dir fails loud inside the mint */
  }
  const projectPath = payload.sessionMode === "project" ? effectiveCwd : null;
  const activeRules = mergeRuleSnapshots(
    buildPreapprovedToolRules(job.approved_tools, projectPath),
    loadBackgroundRuleSnapshot({ db: deps.db, projectPath }),
  );
  // #587 Phase C2: saved file/folder grants apply to background runs too.
  const pathGrants = loadBackgroundPathGrantSnapshot({ db: deps.db, projectPath });

  // T3: Pi cancellation uses the lifecycle AbortController.
  const controller = new AbortController();
  if (childRef) {
    childRef.abortController = controller;
    if (childRef.aborted) {
      // Already cancelled before we even got going — fail fast.
      controller.abort();
      throw new Error("Job cancelled by user");
    }
  }

  // Build the Pi system prompt (plain string, post-IMPL-000b).
  //
  // Cross-engine parity (WFS-B Codex-Review P1 fix):
  //   Callers like heartbeat / memory-extractor / session-log-writer pass a
  //   specialized `deps.buildSystemPrompt` that encodes task-specific context
  //   (entity snapshots, candidate events, conversation messages). The Claude
  //   prior isolated execution honored that override; the Pi lifecycle must
  //   preserve the same task-specific system prompt contract.
  //
  //   cron-service passes `buildSystemPromptForJob` as the default wiring —
  //   treat reference-equal match as "no override" so the default Pi path
  //   continues to use `buildCronSystemPrompt` (which prepends Pi personality
  //   via buildOrionSystemPrompt). Any non-default function is a real override.
  //
  // H1: when project-mode resolution succeeded and returned a CLAUDE.md, we
  // append it AFTER the cron-specific framing so the LLM sees the project's
  // entity context in the same well-known position as interactive project
  // sessions.
  const isDefaultSystemPromptBuilder =
    !buildSystemPrompt || buildSystemPrompt === buildSystemPromptForJob;
  let systemPrompt = isDefaultSystemPromptBuilder
    ? await buildCronSystemPrompt(job, {
        orionDir,
        vaultRoot: getOrionHome(),
        // Phase 5b (lite-plan/mcp-proxy-model-gate-2026-04-29): forward the
        // Pi route so buildCronSystemPrompt can gate the proxy section on
        // isOpenAiResponsesModel(route) — symmetric with buildCronPiToolset
        // below (which now also gates `proxyInternalMcp` model-awarely).
        route,
        cwd: effectiveCwd,
      })
    : await buildSystemPrompt(job);
  if (projectClaudeMd) {
    systemPrompt += `\n\n<project-claude-md>\n${projectClaudeMd}\n</project-claude-md>`;
  }

  log(
    `[job:${job.id}] pi-engine route=${route.provider}/${route.modelId} cwd=${effectiveCwd}`,
  );

  // Spec 6 (B3 — mega-plan Task 9): cron enters the PiSessionHost. Both
  // legacy branches (direct piAgentQuery + the taskRunId runPiAgentQuery
  // hook) collapse into ONE runPiSession call:
  //   - authority: sidecar-minted fail-closed background policy (M14) built
  //     ONLY from Rust-persisted job rows (approved_tools snapshot + rule
  //     store) — replaces canUseTool:null with the typed no-user closure;
  //   - fresh-through-host, never cached (M15 — the host's null cacheHooks
  //     gate for sessionType 'cron' stands; persistent-mode continuity
  //     rides ctx.isContinue + on-disk SessionManager resume);
  //   - billing: the lifecycle is the SINGLE reporter with the 'cron-pi'
  //     prefix (M20 — the legacy post-hoc executor report is DELETED; the
  //     zero-token timeout row below stays executor-side);
  //   - tool surface: the host builds the same composition the legacy
  //     buildCronPiToolset produced (needsComposio threaded; external MCP
  //     stays absent under the sessionType 'cron' manager gate — M16);
  //   - H7/VAL-007 timeout + watchdog machinery wraps the host call
  //     unchanged; abort rides runPiSession's abortSignal seam (B1).
  const { runPiSession } = await import("../engine/pi-session-host.mjs");
  const { mintBackgroundRunPolicyContext, buildBackgroundCanUseTool } =
    await import("../permissions/background-policy.mjs");

  const runPolicyContext = mintBackgroundRunPolicyContext({
    containmentRoot: effectiveCwd,
    ...(projectPath ? { projectPath } : {}),
    sessionType: "cron",
    entrypoint: "cron",
    activeRules,
    pathGrants,
  });
  const hostCwd = runPolicyContext.executionCwd;
  const cronInternalServers = new Set([
    "orion",
    "canvas",
    "orion-tools",
  ]);
  const boundCanUseTool = buildBackgroundCanUseTool(runPolicyContext, {
    requestId,
    conversationId,
    internalServers: cronInternalServers,
  });

  // H7: resolve per-effort timeout ceiling. Unknown effort → low (safe default).
  const effortKey = payload.effort;
  const timeoutMs =
    (effortKey && PI_TIMEOUT_BY_EFFORT[effortKey]) || PI_TIMEOUT_BY_EFFORT.low;
  const effortLabel = effortKey || "low";
  const cronLangfuseEnabled =
    process.env.ORION_TELEMETRY_OPT_IN === "true" && isLangfuseEnabled();
  const cronTraceMetadata = {
    jobId: typeof job?.id === "string" ? job.id : null,
    jobName: typeof job?.name === "string" ? job.name : null,
    executionMode:
      typeof payload?.executionMode === "string"
        ? payload.executionMode
        : typeof job?.execution_mode === "string"
          ? job.execution_mode
          : null,
  };

  let timeoutHandle = null;
  let watchdogHandle = null;
  let timedOut = false;
  let piSettled = false;

  // Spec 7 (C1/M9): per-dispatch neutral catalog with the EXPLICIT empty
  // plugin override — zero background surface delta (internal groups only,
  // no plugin groups); the surfaceDigest goes non-null so Task 13's trace
  // field is real for background entrypoints. Non-fatal: a catalog failure
  // falls back to today's no-catalog ctx (host extract seam).
  let cronMcpCatalog = null;
  try {
    const { buildNeutralMcpCatalog } = await import(
      "../query/neutral-mcp-catalog.mjs"
    );
    cronMcpCatalog = await buildNeutralMcpCatalog(
      {
        id: requestId,
        options: { conversationId, sessionType: "cron" },
        orionDir,
        effectiveCwd: hostCwd,
        registryCliSlugs: [],
        disabledCliTools: new Set(),
        oauthSingleton: null,
        installedPlugins: [],
      },
      { activeMemoryBridges: new Map() },
    );
  } catch (catalogErr) {
    log(
      `[cron-executor] neutral catalog build failed (non-fatal): ${catalogErr?.message}`,
    );
  }

  const cronCtx = {
    id: requestId,
    command: { prompt: buildAgentPrompt(payload) },
    options: {
      conversationId,
      sessionType: "cron",
      effort: payload.effort || "low",
      capabilities: sandboxPolicy ? { pi_sandbox: sandboxPolicy } : {},
      ...(payload.taskRunId ? { preCreatedTaskRunId: payload.taskRunId } : {}),
    },
    route,
    startTime: performance.now(),
    effectiveCwd: hostCwd,
    runPolicyContext,
    orionDir,
    orionHome: getOrionHome(),
    cliConfigPath: null,
    mcpConfig: null,
    installedPlugins: [],
    pluginToolDefs: [],
    subagentWriter: null,
    webServersEnabled: [],
    webMcpServers: {},
    activeMemoryBridges: new Map(),
    langfuseEnabled: cronLangfuseEnabled,
    startObs: cronLangfuseEnabled ? startObservation : null,
    cronTraceMetadata,
    internalServers: cronInternalServers,
    externallyDefinedServers: new Set(),
    // Spec 7 (C1/M9): the per-dispatch catalog + its REAL digest.
    mcpCatalog: cronMcpCatalog,
    mcpSurfaceDigest: cronMcpCatalog?.surfaceDigest ?? null,
    nativeCliSlugs: [],
    disabledCliTools: [],
    // Spec 6 (B3) host seams:
    systemPromptOverride: systemPrompt,
    needsComposio: !!payload.needsComposio,
    usageReportPrefix: "cron-pi",
    isContinue: payload.sessionMode === "persistent",
  };
  const cronEngineDeps = {
    setActiveQuery: () => {},
    deleteActiveQuery: () => {},
    generateTitle: () => Promise.resolve(),
    checkBalanceWarning: () => {},
    getTurnCount: () => 0,
    getAndIncrementTurn: () => 1,
    trackModelSwitch: () => {},
    getContinuityRoot: null,
  };

  const piPromise = runPiSession({
    entrypoint: "cron",
    command: cronCtx.command,
    route,
    runPolicyContext,
    cwd: hostCwd,
    sessionType: "cron",
    userAvailable: false,
    toolProfile: "standard",
    packageProfile: "standard",
    hookProfile: "standard",
    abortSignal: controller.signal,
    deps: {
      ctx: cronCtx,
      perms: { boundCanUseTool, runPolicyContext },
      engine: cronEngineDeps,
      piEmit: cronEmit.emit,
    },
  });
  // Track settlement for the post-abort watchdog. `.then(...).catch(...)` does
  // NOT create an unhandled-rejection because we await piPromise (or its race
  // wrapper) immediately below — the watchdog only reads this flag.
  piPromise.then(
    () => {
      piSettled = true;
    },
    () => {
      piSettled = true;
    },
  );

  const timeoutPromise = new Promise((_, reject) => {
    timeoutHandle = setTimeout(() => {
      // VAL-007: post-settlement guard. If pi has already resolved/rejected,
      // the controller MUST NOT be aborted — that would mark a successful
      // run as cancelled. The race window is narrow (Pi settles → microtask
      // sets piSettled=true → Promise.race resolves → finally clearTimeout)
      // but real, and the watchdog at line ~919 already relies on this same
      // flag for its log-only check. Promote piSettled to a hard gate on the
      // abort itself so we are correct even if clearTimeout is delayed by
      // scheduler interleaving or any code path that bypasses the finally.
      if (piSettled) return;
      timedOut = true;
      const reason = new Error(
        `cron pi timeout after ${timeoutMs}ms (effort=${effortLabel})`,
      );
      log(
        `[job:${job.id}] pi-timeout: aborting after ${timeoutMs}ms (effort=${effortLabel}, provider=${route.provider}/${route.modelId})`,
      );
      // Abort the Pi controller — pi-session wires this to session.abort().
      try {
        controller.abort(reason);
      } catch {
        /* older Node: abort() ignores the reason arg — still aborts */
      }
      // Watchdog: if piAgentQuery hasn't settled within the grace window,
      // the provider likely doesn't honor AbortSignal. Log so we can follow up.
      watchdogHandle = setTimeout(() => {
        if (!piSettled) {
          log(
            `[cron-pi] job ${job.id} did not honor abort within ${PI_ABORT_WATCHDOG_MS}ms (provider=${route.provider}/${route.modelId})`,
          );
        }
      }, PI_ABORT_WATCHDOG_MS);
      // Unref so the watchdog never blocks process exit.
      if (watchdogHandle?.unref) watchdogHandle.unref();
      reject(reason);
    }, timeoutMs);
    // Unref so the timeout never blocks process exit.
    if (timeoutHandle?.unref) timeoutHandle.unref();
  });

  let result;
  try {
    result = await Promise.race([piPromise, timeoutPromise]);
  } catch (err) {
    if (!timedOut) {
      // Not a timeout — some other error from piAgentQuery. Re-throw so
      // cron-service's catch block records it as a normal failure.
      clearTimeout(timeoutHandle);
      // IMPL-4: drain pending JSONL writes so the partial stream is replayable
      // even on failure. Errors from flush are swallowed in createCronEmit.
      try {
        await cronEmit.flush();
      } catch {
        /* flush is best-effort */
      }
      throw err;
    }
    // Timeout path: piAgentQuery may or may not have settled (watchdog logs
    // that). Write a billing row for zero partial tokens — the unique
    // request_id prefix guarantees we don't collide with a later successful
    // run, and the 0-token row gives us a visible failure mark in D1.
    try {
      await reportPiUsage({
        model: route.modelId,
        provider: route.provider,
        inputTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        requestIdPrefix: "cron-pi",
      });
    } catch (billingErr) {
      log(
        `[job:${job.id}] pi-billing-error (timeout path): ${billingErr?.message || String(billingErr)}`,
      );
    }
    // IMPL-4: drain pending JSONL writes before returning so replay has the
    // full event sequence the Pi session emitted pre-abort.
    try {
      await cronEmit.flush();
    } catch {
      /* flush is best-effort */
    }
    return {
      sessionId: null,
      costUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
      responseText: "",
      engine: "pi",
      provider: route.provider,
      modelId: route.modelId,
      status: "timeout",
      error: `Pi path exceeded ${timeoutMs}ms (effort=${effortLabel})`,
      eventsJsonlPath: eventsPath,
    };
  } finally {
    clearTimeout(timeoutHandle);
    // Spec 6 (B3): the abort→close seam moved into runPiSession (B1) — the
    // executor no longer holds its own listener.
  }

  // Spec 6 (B3, M20): the legacy post-hoc success report is DELETED — the
  // lifecycle inside the host is the SINGLE per-turn reporter, carrying the
  // 'cron-pi' prefix via ctx.usageReportPrefix. Reporting it here again was
  // the cron taskRunId DOUBLE-REPORT ('pi' from the lifecycle + 'cron-pi'
  // here — distinct request ids, no D1 dedupe). The zero-token TIMEOUT row
  // above stays executor-side: an unsettled query never reached the
  // lifecycle reporter.

  // IMPL-4: drain pending JSONL writes so the JSONL file is complete when
  // the cron_runs row gets events_jsonl_path set by the caller. Without this
  // drain, the UI could open the detail view before the last few events land.
  try {
    await cronEmit.flush();
  } catch {
    /* flush is best-effort — createCronEmit swallows individual write errors */
  }

  // Budget guardrail (parity with the Claude path's maxBudgetUsd): the Pi
  // path previously ignored job.max_budget_usd entirely. Classify an
  // over-budget run as a failure so cron-service applies backoff + the
  // auto-disable counter to repeat offenders. Single-run spend stays bounded
  // by the per-effort timeout; aborting MID-run would need cost plumbing
  // inside pi-session (follow-up). Actual usage is still billed above.
  const totalCostUsd = result?.cost?.totalUsd ?? result?.costUsd ?? 0;
  const budgetCap = Number.parseFloat(job.max_budget_usd);
  const budgetExceeded =
    Number.isFinite(budgetCap) && budgetCap > 0 && totalCostUsd > budgetCap;
  if (budgetExceeded) {
    log(
      `[job:${job.id}] pi budget exceeded: $${totalCostUsd.toFixed(4)} > max_budget_usd $${budgetCap}`,
    );
  }

  // T6: Map Pi return shape → cron contract. responseText is critical for
  // heartbeat.mjs which reads it to decide HEARTBEAT_OK suppression.
  return {
    sessionId: null,
    costUsd: totalCostUsd,
    inputTokens: result?.usage?.inputTokens ?? result?.inputTokens ?? 0,
    outputTokens: result?.usage?.outputTokens ?? result?.outputTokens ?? 0,
    responseText: result?.responseText ?? result?.text ?? "",
    engine: "pi",
    provider: route.provider,
    modelId: route.modelId,
    ...(budgetExceeded
      ? {
          status: "budget_exceeded",
          error: `Run cost $${totalCostUsd.toFixed(4)} exceeded max_budget_usd $${budgetCap}`,
        }
      : {}),
    // IMPL-4: Used by cron-service to persist events_jsonl_path into the
    // cron_runs row. Null when ORION_APP_DATA_DIR is unset.
    eventsJsonlPath: eventsPath,
  };
}

// ============================================================================
// buildAgentPrompt
// ============================================================================

/**
 * Build a prompt for agent-mode execution.
 * If the payload contains a structured workflow, inject it with framing
 * that tells Claude to follow steps exactly. Otherwise fall back to the
 * raw message (backward compatible with pre-workflow automations).
 *
 * @param {object} payload - Parsed job payload { message, workflow?, model? }
 * @returns {string} Agent execution prompt
 */
export function buildAgentPrompt(payload) {
  if (payload.workflow) {
    return `Execute the following automation workflow. Follow each step exactly as described.

<automation-workflow>
${payload.workflow}
</automation-workflow>

IMPORTANT: Follow the steps in order. Use the exact tools and parameters specified. Do not improvise or add extra steps. If a step fails, follow the error handling instructions in the workflow.`;
  }
  // Legacy fallback: raw prompt for automations without a structured workflow
  return payload.message;
}

// ============================================================================
// resolveProjectCwd (H1 — sessionMode='project' support)
// ============================================================================

/**
 * Resolve a project_id to its vault directory + CLAUDE.md contents.
 *
 * Used by executeIsolated when payload.sessionMode === 'project' to switch
 * the Pi cwd to the project's vault folder AND append its
 * CLAUDE.md into the system prompt (parity with interactive project mode).
 *
 * project_id format ambiguity (by design):
 *   - Slug directly matching directory name (e.g. 'getting-started') — fast path
 *   - `id:` field inside `_meta.yaml` (e.g. 'proj_getting_started') — fallback scan
 * Both are attempted before declaring failure.
 *
 * Fail-open semantics: on ANY error (missing project_id, unknown slug/id,
 * missing vault root), returns `{ ok: false, reason }`. Callers log a warning
 * and fall back to isolated mode — a cron job MUST NEVER fail-closed on a
 * misconfigured project association.
 *
 * Missing CLAUDE.md is NOT a failure — `claudeMd: null` is returned and the
 * cwd is still used. Only directory existence is required for success.
 *
 * Cross-platform: all path handling via path.join — no hardcoded separators.
 *
 * @param {string|null|undefined} projectId - Job's project_id (slug or proj_* id)
 * @param {{ vaultRoot?: string }} [deps] - Override vault root (tests pass /tmp paths)
 * @returns {{ ok: true, cwd: string, claudeMd: string|null } | { ok: false, reason: string }}
 */
export function resolveProjectCwd(projectId, deps = {}) {
  if (!projectId || typeof projectId !== "string") {
    return { ok: false, reason: "no project_id on job" };
  }

  let vaultRoot;
  try {
    vaultRoot = deps.vaultRoot || getOrionHome();
  } catch {
    return { ok: false, reason: "vault root unavailable" };
  }
  if (!vaultRoot) {
    return { ok: false, reason: "vault root unavailable" };
  }

  const projectsDir = join(vaultRoot, "Projects");

  // Path 1: project_id is the directory slug (fast, cheap).
  const directPath = join(projectsDir, projectId);
  let resolvedDir = null;
  try {
    if (existsSync(directPath) && statSync(directPath).isDirectory()) {
      resolvedDir = directPath;
    }
  } catch {
    // stat() can EACCES on weird symlinks — treat as not-found
  }

  // Path 2: scan manifests for a matching frontmatter `id` field. Prefers the
  // new index.md manifest, falls back to legacy _meta.yaml.
  if (!resolvedDir) {
    try {
      const entries = readdirSync(projectsDir);
      for (const entry of entries) {
        if (entry.startsWith(".")) continue;
        const entryDir = join(projectsDir, entry);
        const indexPath = join(entryDir, "index.md");
        const metaPath = join(entryDir, "_meta.yaml");
        const manifestPath = existsSync(indexPath)
          ? indexPath
          : existsSync(metaPath)
            ? metaPath
            : null;
        if (!manifestPath) continue;
        try {
          const manifestContent = readFileSync(manifestPath, "utf-8");
          // readManifest surfaces ONLY the fence (index.md) / whole-file
          // (_meta.yaml) `id` — never a body line that looks like `id: foo`.
          const id = readManifest(manifestContent).data?.id;
          if (id != null && String(id).trim() === projectId) {
            resolvedDir = entryDir;
            break;
          }
        } catch {
          // Unreadable manifest — skip this entry
          continue;
        }
      }
    } catch {
      // Projects/ directory doesn't exist or is unreadable — fall through
    }
  }

  if (!resolvedDir) {
    return {
      ok: false,
      reason: `project ${projectId} not found in Projects/`,
    };
  }

  // Load CLAUDE.md — missing is NOT an error.
  let claudeMd = null;
  const claudeMdPath = join(resolvedDir, "CLAUDE.md");
  try {
    if (existsSync(claudeMdPath)) {
      claudeMd = readFileSync(claudeMdPath, "utf-8");
    }
  } catch {
    // Unreadable CLAUDE.md — treat as absent, don't fail resolution
    claudeMd = null;
  }

  return { ok: true, cwd: resolvedDir, claudeMd };
}
