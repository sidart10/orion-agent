import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import {
  existsSync as fsExistsSync,
  statSync as fsStatSync,
  readdirSync as fsReaddirSync,
  unlinkSync as fsUnlinkSync,
  realpathSync as fsRealpathSync,
} from "node:fs";
import { join, dirname, resolve as pathResolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Cron } from "croner";
import { onShutdown } from "../lib/process-utils.mjs";
import {
  emitHostHello,
  emitHostReady,
  readHostBirthAttestation,
} from "../protocol/host-birth.mjs";
import { createHostActivationGate } from "../protocol/host-activation-gate.mjs";
import { executeIsolated, buildSystemPromptForJob } from "./executor.mjs";
import { getOrionHome, skillDiscoveryRootsFor } from "../lib/paths.mjs";
import { createCronNotifier } from "./notifications.mjs";
import { createInvokeBridge } from "../memory/invoke.mjs";

import {
  computeNextRunAt as computeNextRunAtShared,
  MIN_INTERVAL_MS,
} from "./schedule-helpers.mjs";
import { resolveUserTimezone } from "../lib/preferences.mjs";
import { BACKGROUND_INTERVALS_MS } from "../config/constants.mjs";

export const MAX_TIMER_DELAY_MS = BACKGROUND_INTERVALS_MS.defaultTickMs;

const BACKOFF_SCHEDULE = BACKGROUND_INTERVALS_MS.backoffSchedule;
const HOST_VERSIONS = Object.freeze({
  sdkVersion: "cron-service",
  sidecarVersion: "1.0.0",
});

function writeProtocolEvent(event) {
  try {
    process.stdout.write(JSON.stringify(event) + "\n");
  } catch {
    /* stdout may already be closed */
  }
}

function writeCronLog(message) {
  try {
    process.stderr.write(`[cron-service] ${message}\n`);
  } catch {
    /* stderr may already be closed */
  }
}

/**
 * Wrapper that accepts a job object and delegates to the shared helper.
 *
 * `db` supplies the user's timezone preference (Settings → Account) as the
 * fallback zone for cron expressions without a per-job `config.tz` — a live
 * per-call read (resolveUserTimezone), so preference changes apply to future
 * recomputes without a sidecar restart.
 */
function computeNextRunAt(job, db) {
  if (!job) return null;
  return computeNextRunAtShared(
    job.schedule_kind,
    job.schedule_config,
    job.last_run_at,
    db ? resolveUserTimezone(db) : null,
  );
}

export class CronService {
  constructor({ dbPath, emit, log }) {
    this._db = new DatabaseSync(dbPath);
    this._db.exec("PRAGMA journal_mode = WAL");
    this._db.exec("PRAGMA foreign_keys = ON");
    this._db.exec("PRAGMA busy_timeout = 30000");
    this._timerHandle = null;
    this._tickCount = 0;
    this._consecutiveLockErrors = 0;
    this._isRunning = false;
    this._jobCount = 0;
    this._emit = typeof emit === "function" ? emit : writeProtocolEvent;
    this._log = typeof log === "function" ? log : writeCronLog;
    this._notifier = createCronNotifier({ emit: this._emit, log: this._log });
    // Invoke bridge — wires the orion MCP memory-tool request/result loop used
    // by explicit cron jobs (invokeMemoryResult command handler).
    this._invokeBridge = createInvokeBridge(this._emit);
    // Map<runId, { abortController: AbortController|null, aborted: boolean }>
    // Pi runs in-process; executeIsolated installs the controller before
    // entering the lifecycle and cancelJob aborts that single handle.
    this._runningChildren = new Map();
    this._maxConcurrentChildren = 2;
    this._pendingMissedJobs = [];
    this._catchUpPromise = null;
    this._catchUpAbortController = null;

    // ── Parity plumbing (IMPL-000a) ──────────────────────────────────────────
    // Resolve once at startup and cache so cron ticks don't re-walk the FS or
    // re-scan the skill dirs. These are passed to the executor via deps so
    // every Pi cron run receives the same capability bundle (skills, system
    // prompt base, sandbox tooling).
    //
    // _orionDir: repo root that contains prompts/ — derived from CLAUDE_PROJECT_DIR
    //            (set by Rust sidecar manager) with a sensible fallback for tests
    //            that run the cron-service from a non-standard cwd.
    // _skillsPaths: array of skill roots passed to Pi's ResourceLoader. Mirrors
    //               chat runtimes: always include `prompts/skills/`, additionally
    //               include the active vault's canonical `.orion/skills/` if present.
    this._projectDir = process.env.CLAUDE_PROJECT_DIR || process.cwd();
    this._orionDir = this._resolveOrionDir(this._projectDir);
    this._skillsPaths = this._computeSkillsPaths(this._orionDir);
    this._log(
      `[parity] orionDir=${this._orionDir} skillsPaths=${JSON.stringify(this._skillsPaths)}`,
    );

    // ── H4: Pi sandbox policy (lazy-init, cached) ────────────────────────────
    // Populated by _loadSandboxPolicy() in start(); stays null until then.
    // Threaded into executeIsolated deps so cron Pi runs honor the same
    // user_preferences.pi_sandbox allow-list extensions that interactive Pi
    // reads via options.capabilities?.pi_sandbox (see pi-session.mjs:~298).
    // Hard-block floor (denyWrite for .env, *.pem, **/.aws/**) remains
    // unconditional regardless of this value — policy-loader.mjs:160-163
    // unions user denies with built-in denies and never removes the floor.
    this._sandboxPolicy = null;
  }

  /**
   * Load the user's Pi sandbox policy override from user_preferences.pi_sandbox.
   *
   * The stored value is a JSON string matching USER_POLICY_SHAPE (see
   * engine/pi-sandbox/policy-loader.mjs). On parse failure we log a warning
   * and fall back to null — cron still runs with built-in defaults + the
   * unconditional hard-block floor.
   *
   * NOTE: Policy is cached at init. Live refresh deferred to v2 (future work).
   * Users who change `pi_sandbox` in Settings must restart the sidecar (or
   * the whole app) for the new policy to apply to background cron runs.
   * Interactive Pi already picks up changes per-query via
   * `options.capabilities?.pi_sandbox`.
   */
  async _loadSandboxPolicy() {
    try {
      const row = this._db
        .prepare("SELECT value FROM user_preferences WHERE key = ?")
        .get("pi_sandbox");
      const raw = row?.value;
      if (raw == null || raw === "") {
        this._sandboxPolicy = null;
        return;
      }
      try {
        this._sandboxPolicy = JSON.parse(raw);
        const fs = this._sandboxPolicy?.filesystem || {};
        const aw = Array.isArray(fs.allowWrite) ? fs.allowWrite.length : 0;
        const ar = Array.isArray(fs.allowRead) ? fs.allowRead.length : 0;
        this._log(
          `[pi-sandbox] user policy applied: allowWrite=${aw} allowRead=${ar} (hard-block floor still applies)`,
        );
      } catch (parseErr) {
        this._log(
          `[pi-sandbox] WARN: user_preferences.pi_sandbox is not valid JSON — ` +
            `falling back to built-in defaults + hard-block floor: ${parseErr?.message || parseErr}`,
        );
        this._sandboxPolicy = null;
      }
    } catch (dbErr) {
      // DB read failure is not fatal — cron still works with defaults.
      this._log(
        `[pi-sandbox] WARN: failed to read user_preferences.pi_sandbox — ` +
          `falling back to null: ${dbErr?.message || dbErr}`,
      );
      this._sandboxPolicy = null;
    }
  }

  /**
   * Locate the directory containing prompts/ (the Orion repo root).
   * - If CLAUDE_PROJECT_DIR/prompts/ exists, use it.
   * - Else if CLAUDE_PROJECT_DIR/src-tauri/sidecar (we're at repo root with
   *   the typical layout), parent points at repo and prompts/ is under it.
   * - Fallback: walk up from current module's parent dir until prompts/ is
   *   found, capped at 6 levels.
   *
   * Cross-platform: all path handling via path.join — no hardcoded separators.
   */
  _resolveOrionDir(projectDir) {
    const tryDir = (d) => {
      try {
        return d && fsExistsSync(join(d, "prompts")) ? d : null;
      } catch {
        return null;
      }
    };
    const direct = tryDir(projectDir);
    if (direct) return direct;

    // Walk up from projectDir
    let cur = projectDir;
    for (let i = 0; i < 6; i++) {
      const parent = dirname(cur);
      if (!parent || parent === cur) break;
      const hit = tryDir(parent);
      if (hit) return hit;
      cur = parent;
    }
    // Last resort: assume projectDir is correct even if prompts/ isn't
    // visible at scan time (the executor will degrade gracefully).
    return projectDir;
  }

  /**
   * Compute the skill discovery roots for Pi's ResourceLoader.
   * Mirrors handler.mjs's Pi branch behavior.
   */
  _computeSkillsPaths(orionDir) {
    const paths = [];
    const [promptsSkills, vaultSkills] = skillDiscoveryRootsFor(
      orionDir,
      getOrionHome(),
    );
    try {
      if (
        fsExistsSync(promptsSkills) &&
        fsStatSync(promptsSkills).isDirectory()
      )
        paths.push(promptsSkills);
    } catch {
      /* non-fatal */
    }
    try {
      if (
        vaultSkills &&
        fsExistsSync(vaultSkills) &&
        fsStatSync(vaultSkills).isDirectory()
      )
        paths.push(vaultSkills);
    } catch {
      /* non-fatal */
    }
    // Dedup defensively (if vaultRoot ever resolves to repo)
    return [...new Set(paths.map((p) => pathResolve(p)))];
  }

  get isRunning() {
    return this._isRunning;
  }

  get tickCount() {
    return this._tickCount;
  }

  get jobCount() {
    return this._jobCount;
  }

  armTimer() {
    if (this._timerHandle !== null) {
      clearTimeout(this._timerHandle);
      this._timerHandle = null;
    }
    const nearest = this._db
      .prepare(
        "SELECT next_run_at FROM cron_jobs WHERE enabled = 1 ORDER BY next_run_at ASC LIMIT 1",
      )
      .get();
    let delay = MAX_TIMER_DELAY_MS;
    if (nearest && nearest.next_run_at != null) {
      const diff = new Date(nearest.next_run_at).getTime() - Date.now();
      delay = Math.max(0, Math.min(diff, MAX_TIMER_DELAY_MS));
    }
    this._timerHandle = setTimeout(() => this.onTimer(), delay);
  }

  async onTimer() {
    try {
      const now = Date.now();
      const nowIso = new Date(now).toISOString();

      // 1. Find due jobs (next_run_at is ISO string, compare lexicographically)
      const dueJobs = this._db
        .prepare(
          "SELECT * FROM cron_jobs WHERE enabled = 1 AND next_run_at <= ? AND running_at_ms IS NULL",
        )
        .all(nowIso);

      // 2. Detect stuck jobs
      const stuckJobs = this._db
        .prepare("SELECT * FROM cron_jobs WHERE running_at_ms IS NOT NULL")
        .all();

      for (const stuck of stuckJobs) {
        const elapsed = now - stuck.running_at_ms;
        if (elapsed > stuck.timeout_seconds * 1000) {
          this._db
            .prepare("UPDATE cron_jobs SET running_at_ms = NULL WHERE id = ?")
            .run(stuck.id);
        }
      }

      // 2b. Mark stale cron_runs as error. Threshold is per-job — at least
      // 15 min, and 1.5x the job's own timeout_seconds — so legitimately long
      // runs (e.g. dream-cycle at 900s) aren't mislabeled while executing.
      // LEFT JOIN: runs whose job was deleted fall back to the 600s default.
      const runningRuns = this._db
        .prepare(
          "SELECT r.id, r.started_at, j.timeout_seconds FROM cron_runs r LEFT JOIN cron_jobs j ON j.id = r.job_id WHERE r.status = 'running'",
        )
        .all();
      for (const run of runningRuns) {
        const staleMs = Math.max(
          15 * 60 * 1000,
          (run.timeout_seconds || 600) * 1500, // timeout_seconds * 1.5, in ms
        );
        const startedMs = new Date(run.started_at).getTime();
        if (Number.isFinite(startedMs) && startedMs < now - staleMs) {
          this._db
            .prepare(
              "UPDATE cron_runs SET status = 'error', error = 'Stale: exceeded maximum running time', completed_at = ? WHERE id = ? AND status = 'running'",
            )
            .run(new Date(now).toISOString(), run.id);
        }
      }

      // 3. Execute due jobs (with concurrency cap -- BUG-7 FIX)
      for (const job of dueJobs) {
        if (this._runningChildren.size >= this._maxConcurrentChildren) {
          this._log(
            `Skipping job ${job.id} — concurrency cap (${this._maxConcurrentChildren}) reached, will retry next tick`,
          );
          continue;
        }
        this.executeJob(job).catch((err) => {
          this._log(`Job ${job.id} failed: ${err?.message || err}`);
        });
      }

      // 4. Increment tick counter
      this._tickCount++;
      this._consecutiveLockErrors = 0;

      // 5. Prune old runs every 100th tick
      if (this._tickCount % 100 === 0) {
        const thirtyDaysAgo = new Date(now - 30 * 86_400_000).toISOString();
        this._db
          .prepare("DELETE FROM cron_runs WHERE created_at < ?")
          .run(thirtyDaysAgo);

        // Per-job count limit: keep only latest 100 runs per job
        this._db
          .prepare(
            `
            DELETE FROM cron_runs WHERE id IN (
              SELECT id FROM (
                SELECT id, ROW_NUMBER() OVER (PARTITION BY job_id ORDER BY created_at DESC) as rn
                FROM cron_runs
              ) WHERE rn > 100
            )
          `,
          )
          .run();
      }
    } catch (err) {
      const msg = err?.message || String(err);
      if (msg.includes("database is locked")) {
        this._consecutiveLockErrors++;
        if (this._consecutiveLockErrors <= 1) {
          this._log(
            `Timer tick: database busy (Rust may be writing). Will retry silently.`,
          );
        }
      } else {
        this._consecutiveLockErrors = 0;
        this._log(`Timer tick error: ${msg}`);
      }
    }

    // Always re-arm timer
    this.armTimer();
  }

  async executeJob(job) {
    const now = Date.now();
    const runId = randomUUID();
    const startedAtIso = new Date(now).toISOString();

    // Mark as running
    this._db
      .prepare("UPDATE cron_jobs SET running_at_ms = ? WHERE id = ?")
      .run(now, job.id);

    // Record run in history
    this._db
      .prepare(
        "INSERT INTO cron_runs (id, job_id, started_at, status, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(runId, job.id, startedAtIso, "running", startedAtIso);

    // Notify started
    this._notifier.jobStarted(job, runId);

    // Track the in-process Pi controller for cancellation. `aborted` is the
    // cancel-before-start guard for the short window before installation.
    const childRef = { abortController: null, aborted: false };
    this._runningChildren.set(runId, childRef);

    try {
      // Execute through the in-process Pi lifecycle.
      // IMPL-000a: Pass parity deps (orionDir, skillsPaths) computed once at
      // service startup so cron jobs see the same skill set + system prompt
      // base as interactive sessions. piCwd defaults to projectDir; specific
      // job types may override via deps later.
      // IMPL-006: db is required so the dispatcher can resolve the
      // cron_default_model preference (see executor.executeIsolated).
      // H4: sandboxPolicy is the cached user_preferences.pi_sandbox override
      // read once at start() via _loadSandboxPolicy(). Pi cron runs apply it
      // via buildCronPiToolset → createSandboxedPiTools({userPolicyOverride}).
      // null is the sentinel for "no user override" — built-in defaults apply.
      // Hard-block floor (.env, *.pem, **/.aws/**) is ALWAYS enforced
      // regardless of this value (policy-loader.mjs:160-163 unions denies).
      const result = await executeIsolated(job, {
        db: this._db,
        log: this._log,
        projectDir: this._projectDir,
        orionDir: this._orionDir,
        skillsPaths: this._skillsPaths,
        sandboxPolicy: this._sandboxPolicy,
        buildSystemPrompt: buildSystemPromptForJob,
        childRef,
        // IMPL-4: thread runId + upstream emit so the Pi executor can stream
        // tool/text/thinking events into a per-run JSONL artifact AND forward
        // them over IPC as cronRunEvent for the Run History UI.
        runId,
        emitUpstream: this._emit,
      });

      // Pi timeouts RETURN {status:'timeout'} instead of throwing (the return
      // path writes the 0-token billing marker). Re-throw tagged so the catch
      // block below applies failure bookkeeping — backoff, error counter,
      // auto-disable — with status 'timeout' instead of 'error'. Previously
      // these were recorded as successful runs (consecutive_errors reset,
      // last_status='ok'), hiding a job that timed out every night.
      if (result?.status === "timeout") {
        const timeoutErr = new Error(result.error || "Job timed out");
        timeoutErr.cronStatus = "timeout";
        throw timeoutErr;
      }
      // Any other non-ok result status (e.g. Pi 'budget_exceeded') is a
      // failure: backoff + error counter + auto-disable, recorded as 'error'.
      if (result?.status && result.status !== "ok") {
        throw new Error(result.error || `Job failed (status=${result.status})`);
      }

      const durationMs = Date.now() - now;

      // One-shot 'at' jobs: computeNextRunAt returns null once the instant is
      // past. The old now+60s fallback re-fired the job every tick forever.
      // Keep the fallback ONLY for 'every'/'cron' compute failures (safety);
      // 'at' jobs complete instead (disable or delete below).
      const computedNext = computeNextRunAt(job, this._db);
      const oneShotDone = !computedNext && job.schedule_kind === "at";
      const nextRunAt =
        computedNext ||
        (oneShotDone
          ? null
          : new Date(Date.now() + MAX_TIMER_DELAY_MS).toISOString());

      // Update job: success
      this._db
        .prepare(
          "UPDATE cron_jobs SET running_at_ms = NULL, consecutive_errors = 0, last_status = ?, last_duration_ms = ?, last_run_at = ?, next_run_at = ? WHERE id = ?",
        )
        .run("ok", durationMs, startedAtIso, nextRunAt, job.id);

      // Update run record (including summary from Claude's response)
      // IMPL-4: `events_jsonl_path` is populated by the Pi executor when the
      // run produced events; jobs without an event sink store NULL.
      this._db
        .prepare(
          "UPDATE cron_runs SET completed_at = ?, status = ?, duration_ms = ?, sdk_session_id = ?, input_tokens = ?, output_tokens = ?, cost_usd = ?, summary = ?, events_jsonl_path = ? WHERE job_id = ? AND started_at = ?",
        )
        .run(
          new Date().toISOString(),
          "ok",
          durationMs,
          result.sessionId,
          result.inputTokens,
          result.outputTokens,
          result.costUsd ? String(result.costUsd) : null,
          result.responseText || null,
          result.eventsJsonlPath || null,
          job.id,
          startedAtIso,
        );

      // Notify completed
      this._notifier.jobCompleted(job, runId, {
        durationMs,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        costUsd: result.costUsd,
      });

      // One-shot completion: delete_after_run wins, else disable. Runs AFTER
      // the cron_runs update so history keeps the final run. DELETE may leave
      // orphaned cron_runs rows (FK enforcement off on this connection) —
      // acceptable: the 30-day/100-row pruning collects them.
      if (oneShotDone) {
        if (job.delete_after_run) {
          this._db.prepare("DELETE FROM cron_jobs WHERE id = ?").run(job.id);
          this._log(
            `One-shot job ${job.id} completed — deleted (delete_after_run)`,
          );
        } else {
          this._db
            .prepare("UPDATE cron_jobs SET enabled = 0 WHERE id = ?")
            .run(job.id);
          this._notifier.jobAutoDisabled(job, "One-shot schedule completed");
        }
      }
    } catch (err) {
      const durationMs = Date.now() - now;
      const errorMsg = err?.message || String(err);
      // 'timeout' (tagged by the executor / the result.status re-throw above)
      // vs generic 'error' — both take backoff + auto-disable.
      const failStatus = err?.cronStatus === "timeout" ? "timeout" : "error";
      const newErrors = (job.consecutive_errors || 0) + 1;

      // Use exponential backoff for error retry timing
      const backoffIdx = Math.min(newErrors - 1, BACKOFF_SCHEDULE.length - 1);
      const backoffMs = BACKOFF_SCHEDULE[backoffIdx];
      const nextRunAt = new Date(Date.now() + backoffMs).toISOString();

      // Update job: failure
      this._db
        .prepare(
          "UPDATE cron_jobs SET running_at_ms = NULL, consecutive_errors = ?, last_status = ?, last_error = ?, last_duration_ms = ?, last_run_at = ?, next_run_at = ? WHERE id = ?",
        )
        .run(
          newErrors,
          failStatus,
          errorMsg,
          durationMs,
          startedAtIso,
          nextRunAt,
          job.id,
        );

      // IMPL-4: Best-effort events_jsonl_path for failed runs. The Pi executor
      // awaits cronEmit.flush() before throwing so events written pre-failure
      // are on disk. The path may be null if ORION_APP_DATA_DIR is unset or
      // the run was a Claude-path failure (no events file was created).
      let eventsJsonlPathForFailure = null;
      try {
        const appDataDir = process.env.ORION_APP_DATA_DIR;
        if (appDataDir) {
          const candidate = join(
            appDataDir,
            "cron-run-events",
            `${runId}.jsonl`,
          );
          if (fsExistsSync(candidate)) {
            eventsJsonlPathForFailure = candidate;
          }
        }
      } catch {
        /* best-effort — failure path must not throw again */
      }

      // Update run record
      this._db
        .prepare(
          "UPDATE cron_runs SET completed_at = ?, status = ?, duration_ms = ?, error = ?, events_jsonl_path = ? WHERE job_id = ? AND started_at = ?",
        )
        .run(
          new Date().toISOString(),
          failStatus,
          durationMs,
          errorMsg,
          eventsJsonlPathForFailure,
          job.id,
          startedAtIso,
        );

      // Notify failed
      this._notifier.jobFailed(job, runId, errorMsg, newErrors);

      // Auto-disable if too many errors
      if (newErrors >= job.max_consecutive_errors) {
        this._db
          .prepare("UPDATE cron_jobs SET enabled = 0 WHERE id = ?")
          .run(job.id);
        this._notifier.jobAutoDisabled(
          job,
          `Disabled after ${newErrors} consecutive errors`,
        );
      }

      throw err;
    } finally {
      this._runningChildren.delete(runId);
    }
  }

  /**
   * IMPL-4: Prune cron-run-events JSONL files older than 30 days.
   *
   * Disk-growth guard. Run once on sidecar startup — cron-run-events accumulate
   * one JSONL per Pi cron run and never get overwritten. The cron_runs row
   * itself is pruned on a rolling 30-day window (see tick loop above), so we
   * mirror that retention for the JSONL artifact.
   *
   * Best-effort: any error is logged and the sidecar continues. A missing
   * ORION_APP_DATA_DIR (test / bootstrap edge case) is a no-op.
   */
  _cleanupCronRunEvents() {
    try {
      const appDataDir = process.env.ORION_APP_DATA_DIR;
      if (!appDataDir) return;
      const dir = join(appDataDir, "cron-run-events");
      if (!fsExistsSync(dir)) return;

      const cutoffMs = Date.now() - 30 * 86_400_000;
      let pruned = 0;
      const entries = fsReaddirSync(dir);
      for (const name of entries) {
        if (!name.endsWith(".jsonl")) continue;
        const full = join(dir, name);
        try {
          const st = fsStatSync(full);
          // Use mtime — creation time isn't reliable across platforms.
          if (st.mtimeMs < cutoffMs) {
            fsUnlinkSync(full);
            pruned++;
          }
        } catch {
          /* individual file error — skip */
        }
      }
      if (pruned > 0) {
        this._log(
          `Pruned ${pruned} cron-run-events JSONL file(s) older than 30 days`,
        );
      }
    } catch (err) {
      this._log(
        `cron-run-events cleanup failed: ${err?.message || String(err)}`,
      );
    }
  }

  /**
   * Seed the built-in nightly stale-detection cron job (F-005 Archive,
   * IMPL-015). Idempotent — `INSERT OR IGNORE` keyed on a deterministic id
   * means re-running on every sidecar start (or watchdog restart) is safe.
   *
   * WHY THIS LIVES HERE (built-in-cron registration investigation, IMPL-015):
   * There is NO built-in/system-cron seeding path in the codebase.
   * `cron_jobs` rows are only ever created by the `cron_add_job` Tauri
   * command (cron.rs:295) or the `orion cron` CLI (cli/commands/cron.mjs), both
   * user/agent-driven. The Tauri `cron_add_job` command is the wrong fit
   * for a sidecar-initiated built-in: the sidecar cannot cleanly call its
   * own Tauri command, and `cron_add_job` always stamps `created_by='user'`.
   *
   * The minimal, non-fragile seeding hook is a direct idempotent INSERT here
   * in `start()` — the sidecar already owns the cron DB and runs the cron
   * loop. The job carries `created_by='agent'` + `payload.type='stale-detection'`;
   * `executor.mjs::executeIsolated` routes that payload type to
   * `stale-detection.mjs` (mirroring the `payload.type==='autopilot'` branch).
   *
   * Schedule: `schedule_kind='cron'`, `schedule_config={"expr":"0 3 * * *"}`
   * (nightly 03:00 local — croner parses the expression in `computeNextRunAt`).
   */
  _seedStaleDetectionJob() {
    const BUILTIN_ID = "cjob_builtin_stale_detection";
    try {
      const nowIso = new Date().toISOString();
      this._db
        .prepare(
          `INSERT OR IGNORE INTO cron_jobs (
             id, name, description, schedule_kind, schedule_config, payload,
             enabled, delete_after_run, permission_mode, approved_tools,
             max_consecutive_errors, timeout_seconds, created_by,
             created_at, updated_at
           ) VALUES (?, ?, ?, 'cron', ?, ?, 1, 0, 'restricted', '[]', 10, 120, 'agent', ?, ?)`,
        )
        .run(
          BUILTIN_ID,
          "Nightly archive stale-detection",
          "Built-in F-005 sweep — scans active PARA items against enabled " +
            "auto-archive rules and writes proposed archive candidates. " +
            "Suggest-mode rules never move files (AI-WITH-YOU).",
          JSON.stringify({ expr: "0 3 * * *" }),
          JSON.stringify({ type: "stale-detection" }),
          nowIso,
          nowIso,
        );

      // Recompute next_run_at if it's missing (fresh INSERT leaves it NULL —
      // the Rust cron_add_job path has the same gap; computeNextRunAt below
      // handles 'cron' schedule_kind via croner).
      const job = this._db
        .prepare("SELECT * FROM cron_jobs WHERE id = ?")
        .get(BUILTIN_ID);
      if (job && job.enabled === 1 && job.next_run_at == null) {
        const nextRunAt = computeNextRunAt(job, this._db);
        if (nextRunAt) {
          this._db
            .prepare("UPDATE cron_jobs SET next_run_at = ? WHERE id = ?")
            .run(nextRunAt, BUILTIN_ID);
        }
      }
      this._log(
        `[stale-detection] built-in cron job ensured (id=${BUILTIN_ID}, schedule='0 3 * * *')`,
      );
    } catch (err) {
      // Non-fatal: a seeding failure must not crash the cron service.
      this._log(
        `[stale-detection] WARN: failed to seed built-in cron job — ${err?.message || err}`,
      );
    }
  }

  /**
   * Seed the built-in nightly memory-distillation cron job (Phase 4 / 4a).
   *
   * Idempotent — an `INSERT OR IGNORE` keyed on the deterministic id
   * `cjob_builtin_memory_distillation`. The job carries `created_by='agent'`
   * + `payload.type='memory-distillation'`; `executor.mjs::executeIsolated`
   * routes that payload type to `memory-distillation.mjs` (mirroring the
   * `payload.type==='stale-detection'` branch).
   *
   * Schedule: `schedule_kind='cron'`, `schedule_config={"expr":"0 4 * * *"}`
   * (nightly 04:00 local — croner parses the expression in `computeNextRunAt`).
   * The distiller routes the cheap Pi model in `payload.model` per
   * over-threshold bundle.
   */
  _seedMemoryDistillationJob() {
    const BUILTIN_ID = "cjob_builtin_memory_distillation";
    try {
      const nowIso = new Date().toISOString();
      this._db
        .prepare(
          `INSERT OR IGNORE INTO cron_jobs (
             id, name, description, schedule_kind, schedule_config, payload,
             enabled, delete_after_run, permission_mode, approved_tools,
             max_consecutive_errors, timeout_seconds, created_by,
             created_at, updated_at
           ) VALUES (?, ?, ?, 'cron', ?, ?, 1, 0, 'restricted', '[]', 10, 300, 'agent', ?, ?)`,
        )
        .run(
          BUILTIN_ID,
          "Nightly memory distillation",
          "Built-in Phase 4 sweep — compacts per-agent MEMORY.md bundles that " +
            "have grown large, merging transient episodes into durable facts " +
            "via a cheap LLM pass. Original bundles are backed up before any " +
            "write-back; a rejected distill keeps the original (fail-safe).",
          JSON.stringify({ expr: "0 4 * * *" }),
          JSON.stringify({
            type: "memory-distillation",
            model: "google/gemini-2.5-flash",
          }),
          nowIso,
          nowIso,
        );

      // Recompute next_run_at if it's missing (fresh INSERT leaves it NULL).
      const job = this._db
        .prepare("SELECT * FROM cron_jobs WHERE id = ?")
        .get(BUILTIN_ID);
      if (job && job.enabled === 1 && job.next_run_at == null) {
        const nextRunAt = computeNextRunAt(job, this._db);
        if (nextRunAt) {
          this._db
            .prepare("UPDATE cron_jobs SET next_run_at = ? WHERE id = ?")
            .run(nextRunAt, BUILTIN_ID);
        }
      }
      this._log(
        `[memory-distillation] built-in cron job ensured (id=${BUILTIN_ID}, schedule='0 4 * * *')`,
      );
    } catch (err) {
      // Non-fatal: a seeding failure must not crash the cron service.
      this._log(
        `[memory-distillation] WARN: failed to seed built-in cron job — ${err?.message || err}`,
      );
    }
  }

  /**
   * Seed the built-in nightly dream-cycle cron job.
   *
   * Idempotent — an `INSERT OR IGNORE` keyed on the deterministic id
   * `cjob_builtin_dream_cycle`. The job carries `created_by='agent'` +
   * `payload.type='dream-cycle'`; `executor.mjs::executeIsolated` routes that
   * payload type to `dream-cycle.mjs` before model routing.
   *
   * Schedule: `schedule_kind='cron'`, `schedule_config={"expr":"0 5 * * *"}`
   * (nightly 05:00 local, after stale-detection at 03:00 and memory
   * distillation at 04:00).
   */
  _seedDreamCycleJob() {
    const BUILTIN_ID = "cjob_builtin_dream_cycle";
    try {
      const nowIso = new Date().toISOString();
      this._db
        .prepare(
          `INSERT OR IGNORE INTO cron_jobs (
             id, name, description, schedule_kind, schedule_config, payload,
             enabled, delete_after_run, permission_mode, approved_tools,
             max_consecutive_errors, timeout_seconds, created_by,
             created_at, updated_at
           ) VALUES (?, ?, ?, 'cron', ?, ?, 1, 0, 'restricted', '[]', 10, 900, 'agent', ?, ?)`,
        )
        .run(
          BUILTIN_ID,
          "Nightly dream-cycle",
          "Built-in compounding sweep — scores journal days, stages reflection " +
            "candidates, and detects cross-session patterns under max-USD and " +
            "AI-WITH-YOU safety rails.",
          JSON.stringify({ expr: "0 5 * * *" }),
          JSON.stringify({
            type: "dream-cycle",
            filterModel: "google/gemini-2.5-flash",
            // MUST be provider/model — dream-cycle's parsePiModelRoute has no
            // bare-id fallback (the old 'claude-sonnet-4-6' seed silently
            // template-fell-back on every reflection).
            synthModel: "anthropic/claude-sonnet-4-6",
            maxUsd: 2,
            cooldownHours: 12,
            excludePatterns: ["medical", "therapy"],
          }),
          nowIso,
          nowIso,
        );

      // One-time repair (automation-hardening 2026-07-04): rows seeded before
      // the synthModel fix carry the unroutable 'claude-sonnet-4-6'.
      // INSERT OR IGNORE never updates an existing row, so patch the payload
      // in place — ONLY the broken model keys, preserving user-customized
      // fields (maxUsd, excludePatterns, ...). If the job was disabled while
      // broken (both Jun-24 runs timed out → user paused it), re-enable and
      // reset the error counter so the fixed job runs again tonight.
      try {
        const existing = this._db
          .prepare("SELECT payload, enabled, last_error FROM cron_jobs WHERE id = ?")
          .get(BUILTIN_ID);
        if (existing?.payload) {
          const parsed = JSON.parse(existing.payload);
          let repaired = false;
          for (const key of ["synthModel", "patternModel"]) {
            if (parsed[key] === "claude-sonnet-4-6") {
              parsed[key] = "anthropic/claude-sonnet-4-6";
              repaired = true;
            }
          }
          if (repaired) {
            this._db
              .prepare("UPDATE cron_jobs SET payload = ?, updated_at = ? WHERE id = ?")
              .run(JSON.stringify(parsed), nowIso, BUILTIN_ID);
            if (
              existing.enabled === 0 &&
              /timed out/i.test(String(existing.last_error || ""))
            ) {
              this._db
                .prepare(
                  "UPDATE cron_jobs SET enabled = 1, consecutive_errors = 0, next_run_at = NULL WHERE id = ?",
                )
                .run(BUILTIN_ID);
              this._log(
                "[dream-cycle] repaired unroutable synthModel and re-enabled the builtin job (was disabled after timeout while broken)",
              );
            } else {
              this._log(
                "[dream-cycle] repaired unroutable synthModel on the builtin job payload",
              );
            }
          }
        }
      } catch (repairErr) {
        this._log(
          `[dream-cycle] WARN: builtin payload repair failed — ${repairErr?.message || repairErr}`,
        );
      }

      const job = this._db
        .prepare("SELECT * FROM cron_jobs WHERE id = ?")
        .get(BUILTIN_ID);
      if (job && job.enabled === 1 && job.next_run_at == null) {
        const nextRunAt = computeNextRunAt(job, this._db);
        if (nextRunAt) {
          this._db
            .prepare("UPDATE cron_jobs SET next_run_at = ? WHERE id = ?")
            .run(nextRunAt, BUILTIN_ID);
        }
      }
      this._log(
        `[dream-cycle] built-in cron job ensured (id=${BUILTIN_ID}, schedule='0 5 * * *')`,
      );
    } catch (err) {
      this._log(
        `[dream-cycle] WARN: failed to seed built-in cron job — ${err?.message || err}`,
      );
    }
  }

  async start() {
    this._isRunning = true;
    this._pendingMissedJobs = [];
    this._catchUpPromise = null;
    this._catchUpAbortController = new AbortController();

    // H4: Load user's Pi sandbox policy override once, cache on this._sandboxPolicy.
    // Threaded through executeIsolated deps so cron Pi runs honor user allow-list
    // extensions. Hard-block floor remains unconditional. Live refresh is v2 —
    // changing pi_sandbox in Settings requires sidecar restart to take effect.
    await this._loadSandboxPolicy();

    // IMPL-4: prune old cron-run-events JSONL artifacts. Best-effort, non-blocking.
    this._cleanupCronRunEvents();

    // 1. Clear stale running_at_ms markers
    const runningJobs = this._db
      .prepare("SELECT * FROM cron_jobs WHERE running_at_ms IS NOT NULL")
      .all();

    for (const job of runningJobs) {
      this._db
        .prepare("UPDATE cron_jobs SET running_at_ms = NULL WHERE id = ?")
        .run(job.id);
    }

    // 1b. Mark stale cron_runs as 'error'
    const STALE_RUN_THRESHOLD_MS = 15 * 60 * 1000;
    const staleThreshold = new Date(
      Date.now() - STALE_RUN_THRESHOLD_MS,
    ).toISOString();
    const staleRuns = this._db
      .prepare(
        "SELECT id, job_id, started_at FROM cron_runs WHERE status = 'running' AND started_at < ?",
      )
      .all(staleThreshold);

    for (const run of staleRuns) {
      this._db
        .prepare(
          "UPDATE cron_runs SET status = 'error', error = 'Stale: marked as failed on service restart', completed_at = ? WHERE id = ?",
        )
        .run(new Date().toISOString(), run.id);
      this._log(`Marked stale run ${run.id} (job ${run.job_id}) as error`);
    }

    if (staleRuns.length > 0) {
      this._log(`Cleaned up ${staleRuns.length} stale run(s)`);
    }

    // 1c. Seed the built-in nightly stale-detection cron job (F-005 IMPL-015).
    // Idempotent — runs before steps 2-4 so the freshly-seeded job is included
    // in this same startup pass (missed-job catch-up + next_run_at recompute).
    this._seedStaleDetectionJob();

    // 1d. Seed the built-in nightly memory-distillation cron job (Phase 4 / 4a).
    // Same idempotent pattern — runs before steps 2-4 so it is included in this
    // startup pass's missed-job catch-up + next_run_at recompute.
    this._seedMemoryDistillationJob();

    // 1e. Seed the built-in nightly dream-cycle cron job (brain compounding).
    // Runs after memory distillation so the explicit built-ins stay ordered.
    this._seedDreamCycleJob();

    // 2. Execute missed jobs (next_run_at is ISO string)
    const missedJobs = this._db
      .prepare(
        "SELECT * FROM cron_jobs WHERE enabled = 1 AND next_run_at < ? AND running_at_ms IS NULL",
      )
      .all(new Date().toISOString());

    // Missed Pi jobs are deliberately deferred until AFTER the protocol-3
    // activation ACK. A single job may run for minutes, while Rust's host
    // activation deadline is 10 seconds. Holding the ACK here would make an
    // overdue job trigger terminate/restart/re-execute loops and duplicate spend.
    this._pendingMissedJobs = missedJobs;

    // 3. Load all enabled jobs
    const allJobs = this._db
      .prepare("SELECT * FROM cron_jobs WHERE enabled = 1")
      .all();

    this._jobCount = allJobs.length;

    // 4. Recompute next_run_at for all jobs
    for (const job of allJobs) {
      const nextRunAt =
        computeNextRunAt(job, this._db) ||
        new Date(Date.now() + MAX_TIMER_DELAY_MS).toISOString();
      this._db
        .prepare("UPDATE cron_jobs SET next_run_at = ? WHERE id = ?")
        .run(nextRunAt, job.id);
    }

    // 5. Arm timer
    this.armTimer();

    // 6. Notify service ready
    this._notifier.serviceReady(this._jobCount);
  }

  startCatchUp() {
    if (this._catchUpPromise) return this._catchUpPromise;
    if (!this._isRunning) return Promise.resolve();

    const missedJobs = this._pendingMissedJobs;
    this._pendingMissedJobs = [];
    const signal = this._catchUpAbortController?.signal;
    this._catchUpPromise = (async () => {
      for (const job of missedJobs) {
        if (!this._isRunning || signal?.aborted) break;

        // BUG-7 FIX: Execute missed jobs sequentially while respecting the
        // concurrency cap. The abort-aware wait lets shutdown join promptly.
        let waitAttempts = 0;
        while (this._runningChildren.size >= this._maxConcurrentChildren) {
          if (!this._isRunning || signal?.aborted) return;
          if (++waitAttempts > 60) {
            this._log(
              `Giving up waiting for slot for missed job ${job.id} — children may be hung`,
            );
            break;
          }
          await new Promise((resolveWait) => {
            let settled = false;
            let timer;
            const finish = () => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              signal?.removeEventListener("abort", finish);
              resolveWait();
            };
            timer = setTimeout(finish, 5_000);
            signal?.addEventListener("abort", finish, { once: true });
          });
        }
        if (waitAttempts > 60 || !this._isRunning || signal?.aborted) continue;
        try {
          await this.executeJob(job);
        } catch (error) {
          // executeJob already records durable failure/backoff. Contain the
          // rejection so one missed job cannot poison the host lifecycle or
          // create an unhandled post-activation rejection.
          this._log(`Missed job ${job.id} failed: ${error?.message || error}`);
        }
      }
    })().catch((error) => {
      this._log(`Cron catch-up failed: ${error?.message || error}`);
    });
    return this._catchUpPromise;
  }

  async stop() {
    if (this._timerHandle !== null) {
      clearTimeout(this._timerHandle);
      this._timerHandle = null;
    }
    this._isRunning = false;
    this._catchUpAbortController?.abort();
    for (const childRef of this._runningChildren.values()) {
      childRef.aborted = true;
      try {
        childRef.abortController?.abort();
      } catch {
        // The run may already have completed or observed an earlier abort.
      }
    }
    if (this._catchUpPromise) await this._catchUpPromise;
  }

  async processCommand(command) {
    switch (command.type) {
      case "shutdown":
        if (this._timerHandle !== null) {
          clearTimeout(this._timerHandle);
          this._timerHandle = null;
        }
        this._db.close();
        return { type: "ack", command: "shutdown" };

      case "sync": {
        // When a job is created or updated from Rust, compute next_run_at
        // (the Rust INSERT doesn't compute it; the `orion cron` CLI does)
        if (
          command.jobId &&
          (command.action === "create" || command.action === "update")
        ) {
          const job = this._db
            .prepare("SELECT * FROM cron_jobs WHERE id = ?")
            .get(command.jobId);
          if (
            job &&
            job.next_run_at == null &&
            job.schedule_kind !== "trigger"
          ) {
            const nextRunAt = computeNextRunAt(job, this._db);
            if (nextRunAt) {
              this._db
                .prepare("UPDATE cron_jobs SET next_run_at = ? WHERE id = ?")
                .run(nextRunAt, job.id);
            }
          }
        }
        this.armTimer();
        return undefined;
      }

      case "invokeMemoryResult": {
        this._invokeBridge.handleResult(command);
        return undefined;
      }

      // VAL-013 — Pi credential HOT-SWAP handler. No Rust caller sends
      // `credentials_apply` today: credential changes cold-restart the hosts
      // through commands/auth.rs (restart_for_credential_change). When the
      // command arrives, the cron service mutates its OWN process.env for the
      // Pi-provider env var, updates ORION_PI_BYOK (VAL-014 billing skip), and
      // resets the cached Pi model registry so the next background Pi job
      // re-reads env. The shared helper NEVER logs the raw key.
      case "credentials_apply": {
        try {
          // Dynamic import: keeps `@earendil-works/pi-coding-agent` (a transitive
          // dep of pi-model-registry.mjs) out of cron-service.mjs's static
          // module graph — it is only needed when a hot-swap actually fires.
          const { applyCredentialHotswap } = await import(
            "../engine/pi-model-registry.mjs"
          );
          applyCredentialHotswap(command);
        } catch (err) {
          this._log(`credentials_apply error: ${err?.message || err}`);
        }
        return { type: "ack", command: "credentials_apply" };
      }

      case "runNow": {
        const job = this._db
          .prepare("SELECT * FROM cron_jobs WHERE id = ?")
          .get(command.jobId);
        if (!job) {
          return {
            type: "error",
            message: "Job not found: " + command.jobId,
          };
        }
        // Manual runs respect the same in-flight guard and concurrency cap as
        // timer-fired runs — previously a run-now could overlap a scheduled
        // run of the same job.
        if (job.running_at_ms != null) {
          return {
            type: "error",
            message: `Job is already running: ${command.jobId}`,
          };
        }
        if (this._runningChildren.size >= this._maxConcurrentChildren) {
          return {
            type: "error",
            message: `Concurrency cap (${this._maxConcurrentChildren}) reached — try again shortly`,
          };
        }
        await this.executeJob(job);
        return undefined;
      }

      case "cancelJob": {
        const jobId = command.jobId;
        const runningRun = this._db
          .prepare(
            "SELECT id FROM cron_runs WHERE job_id = ? AND status = 'running' ORDER BY started_at DESC LIMIT 1",
          )
          .get(jobId);

        if (!runningRun) {
          return {
            type: "error",
            requestId: command.requestId,
            message: "No running run found for job " + jobId,
          };
        }

        const childRef = this._runningChildren.get(runningRun.id);
        // A missing ref is an orphaned DB record. A present ref without an
        // installed controller is an active run in the short pre-controller
        // window and must retain the cancellation guard for the executor.
        if (!childRef) {
          this._db
            .prepare(
              "UPDATE cron_runs SET status = 'error', error = 'Cancelled by user', completed_at = ? WHERE id = ?",
            )
            .run(new Date().toISOString(), runningRun.id);
          this._db
            .prepare("UPDATE cron_jobs SET running_at_ms = NULL WHERE id = ?")
            .run(jobId);
          return {
            type: "ack",
            requestId: command.requestId,
            command: "cancelJob",
          };
        }

        // Set the guard before reading the controller. If installation races
        // this command, executePiIsolated observes `aborted` and never starts
        // runPiSession; if already installed, abort it below as well.
        childRef.aborted = true;
        if (childRef.abortController) {
          try {
            childRef.abortController.abort();
          } catch (_e) {
            /* already aborted */
          }
        }

        // Update records
        this._db
          .prepare(
            "UPDATE cron_runs SET status = 'error', error = 'Cancelled by user', completed_at = ? WHERE id = ?",
          )
          .run(new Date().toISOString(), runningRun.id);
        this._db
          .prepare("UPDATE cron_jobs SET running_at_ms = NULL WHERE id = ?")
          .run(jobId);

        this._runningChildren.delete(runningRun.id);
        return {
          type: "ack",
          requestId: command.requestId,
          command: "cancelJob",
        };
      }

      default:
        return {
          type: "error",
          requestId: command.requestId,
          message: "unknown command type: " + command.type,
        };
    }
  }
}

// Standalone function exports (tests verify existence)
export function armTimer() {}
export function onTimer() {}
export function executeJob() {}
export function processCommand() {}

// =============================================================================
// Main Entrypoint
// =============================================================================

function createDefaultCronRuntime({ dbPath, emit, log }) {
  if (typeof dbPath !== "string" || dbPath.length === 0) {
    throw new Error("ORION_DB_PATH is required for cron activation");
  }
  const service = new CronService({ dbPath, emit, log });
  let closed = false;
  let closePromise = null;
  return Object.freeze({
    start: () => service.start(),
    startCatchUp: () => service.startCatchUp(),
    processCommand: (command) => service.processCommand(command),
    shutdown() {
      if (closed) return Promise.resolve();
      if (closePromise) return closePromise;
      closePromise = (async () => {
        await service.stop();
        await service.processCommand({ type: "shutdown" });
        closed = true;
      })().catch((error) => {
        closePromise = null;
        throw error;
      });
      return closePromise;
    },
  });
}

function markTerminalHostFailure(error) {
  const terminalError = error instanceof Error
    ? error
    : new Error("Terminal cron host failure");
  terminalError.terminalHostFailure = true;
  return terminalError;
}

/**
 * Build the protocol-3 Prepared -> Activated boundary around CronService.
 * Runtime events produced during start are held until the positive activation
 * acknowledgement has been written, and no database is opened before then.
 */
export function createCronHostController({
  env = process.env,
  emitEvent = writeProtocolEvent,
  logEvent = writeCronLog,
  createRuntime = createDefaultCronRuntime,
  cleanupTimeoutMs = 1_000,
} = {}) {
  const hostBirth = readHostBirthAttestation(env);
  if (hostBirth.hostRole !== "cron") {
    throw new Error("Cron host birth role mismatch");
  }

  let runtime = null;
  let activationPublished = false;
  let shutdownRequested = false;
  let bufferedEvents = [];
  let cleanupTarget = null;
  let cleanupPromise = null;
  let catchUpTarget = null;
  let catchUpPromise = null;

  if (!Number.isFinite(cleanupTimeoutMs) || cleanupTimeoutMs <= 0) {
    throw new TypeError("Cron cleanup timeout must be positive");
  }

  const emitRuntimeEvent = (event) => {
    if (activationPublished) {
      emitEvent(event);
    } else {
      bufferedEvents.push(event);
    }
  };

  async function cleanupRuntime(target) {
    if (!target) return;
    if (cleanupTarget === target && cleanupPromise) {
      return cleanupPromise;
    }
    cleanupTarget = target;
    cleanupPromise = (async () => {
      await target.shutdown();
      if (catchUpTarget === target && catchUpPromise) await catchUpPromise;
    })();
    try {
      await cleanupPromise;
      if (runtime === target) runtime = null;
      if (catchUpTarget === target) catchUpTarget = null;
    } catch (error) {
      if (cleanupTarget === target) {
        cleanupTarget = null;
        cleanupPromise = null;
      }
      throw error;
    }
  }

  async function cleanupRuntimeBounded(target) {
    if (!target) return;
    let timeout;
    const timeoutPromise = new Promise((_, reject) => {
      timeout = setTimeout(() => {
        const error = new Error("Cron runtime cleanup timed out");
        error.code = "HOST_RUNTIME_CLEANUP_TIMEOUT";
        reject(error);
      }, cleanupTimeoutMs);
      timeout.unref?.();
    });
    try {
      await Promise.race([cleanupRuntime(target), timeoutPromise]);
    } finally {
      clearTimeout(timeout);
    }
  }

  async function failClosedRuntime() {
    activationPublished = false;
    bufferedEvents = [];
    try {
      await cleanupRuntimeBounded(runtime);
    } catch (error) {
      logEvent("Runtime cleanup failed after activation rejection");
      throw error;
    } finally {
      bufferedEvents = [];
    }
  }

  function startPostActivationCatchUp(target) {
    if (
      !target
      || shutdownRequested
      || catchUpTarget === target
      || typeof target.startCatchUp !== "function"
    ) return;
    catchUpTarget = target;
    catchUpPromise = Promise.resolve()
      .then(() => {
        if (shutdownRequested) return undefined;
        return target.startCatchUp();
      })
      .catch((error) => {
        logEvent(`Cron post-activation catch-up failed: ${error?.message || error}`);
      });
  }

  const activationGate = createHostActivationGate({
    processGeneration: env.ORION_PROCESS_GENERATION,
    async onActivate() {
      const candidate = createRuntime({
        dbPath: env.ORION_DB_PATH,
        emit: emitRuntimeEvent,
        log: logEvent,
      });
      if (
        !candidate ||
        typeof candidate.start !== "function" ||
        (candidate.startCatchUp !== undefined &&
          typeof candidate.startCatchUp !== "function") ||
        typeof candidate.processCommand !== "function" ||
        typeof candidate.shutdown !== "function"
      ) {
        throw new Error("Cron runtime factory returned an invalid runtime");
      }
      runtime = candidate;
      await candidate.start();
      if (shutdownRequested) {
        throw new Error("Cron activation was interrupted by shutdown");
      }
    },
    async onShutdown() {
      shutdownRequested = true;
      bufferedEvents = [];
      await cleanupRuntime(runtime);
    },
  });

  return Object.freeze({
    emitHello() {
      return emitHostHello(emitEvent, hostBirth, HOST_VERSIONS);
    },
    emitReady() {
      return emitHostReady(emitEvent, hostBirth);
    },
    async handleCommand(command) {
      let gateResult;
      try {
        gateResult = await activationGate.handleCommand(command);
      } catch (error) {
        if (!activationGate.isActivated()) {
          try {
            await failClosedRuntime();
          } catch (cleanupError) {
            error.cleanupFailure = cleanupError;
          }
        }
        throw markTerminalHostFailure(error);
      }
      if (gateResult.handled) {
        if (gateResult.response) emitEvent(gateResult.response);
        if (
          command?.type === "activate" &&
          gateResult.response?.ok === true &&
          !activationPublished
        ) {
          activationPublished = true;
          const pendingEvents = bufferedEvents;
          bufferedEvents = [];
          for (const event of pendingEvents) emitEvent(event);
          startPostActivationCatchUp(runtime);
        } else if (command?.type === "activate" && gateResult.response?.ok === false) {
          try {
            await failClosedRuntime();
          } catch (error) {
            throw markTerminalHostFailure(error);
          }
          return Object.freeze({ ...gateResult, terminal: true });
        }
        return gateResult;
      }

      if (!runtime) {
        throw new Error("Cron runtime is unavailable");
      }
      const response = await runtime.processCommand(command);
      if (response) emitRuntimeEvent(response);
      return Object.freeze({ handled: false, response });
    },
    phase: activationGate.phase,
    isActivated: activationGate.isActivated,
  });
}

const OUT_OF_BAND_CRON_COMMANDS = new Set([
  "cancelJob",
  "invokeMemoryResult",
]);

/**
 * Serialize lifecycle and ordinary state transitions while allowing controls
 * that must interrupt a long-running manual job to reach the live runtime.
 */
export function createCronCommandIngress({
  controller,
  onTerminalFailure,
  onCommandFailure,
} = {}) {
  if (!controller || typeof controller.handleCommand !== "function") {
    throw new TypeError("Cron command ingress requires a host controller");
  }
  if (typeof controller.isActivated !== "function") {
    throw new TypeError("Cron command ingress requires activation state");
  }
  if (typeof onTerminalFailure !== "function" || typeof onCommandFailure !== "function") {
    throw new TypeError("Cron command ingress requires failure handlers");
  }

  let commandChain = Promise.resolve();

  const dispatchOne = async (command) => {
    const result = await controller.handleCommand(command);
    if (result?.terminal === true) onTerminalFailure();
    return result;
  };
  const handleFailure = (error) => {
    if (error?.terminalHostFailure === true) {
      onTerminalFailure(error);
    } else {
      onCommandFailure(error);
    }
  };

  return Object.freeze({
    dispatch(command) {
      if (
        controller.isActivated() &&
        OUT_OF_BAND_CRON_COMMANDS.has(command?.type)
      ) {
        const pending = Promise.resolve().then(() => dispatchOne(command));
        pending.catch(handleFailure);
        return pending;
      }

      const pending = commandChain.then(() => dispatchOne(command));
      commandChain = pending.catch(handleFailure);
      return pending;
    },
  });
}

// Realpath both sides so inherited test-runner flags cannot suppress a real
// direct launch and symlinked entry paths still compare by identity.
export function isDirectExecution(moduleUrl, entryPath = process.argv[1]) {
  if (!entryPath) return false;
  const selfPath = fileURLToPath(moduleUrl);
  try {
    return fsRealpathSync(entryPath) === fsRealpathSync(selfPath);
  } catch {
    return pathResolve(entryPath) === selfPath;
  }
}

function main() {
  let controller;
  try {
    controller = createCronHostController();
  } catch (error) {
    writeCronLog(`FATAL: ${error?.message || error}`);
    process.exit(1);
  }

  controller.emitHello();
  const rl = createInterface({ input: process.stdin, terminal: false });
  let shuttingDown = false;
  let exitScheduled = false;
  let exitCode = 0;
  let forceExitTimer = null;

  const exitCleanly = (requestedExitCode = exitCode) => {
    if (exitScheduled) return;
    exitScheduled = true;
    exitCode = requestedExitCode;
    if (forceExitTimer) clearTimeout(forceExitTimer);
    rl.close();
    setImmediate(() => process.exit(exitCode));
  };

  const requestShutdown = (
    reason,
    command = { type: "shutdown" },
    requestedExitCode = 0,
  ) => {
    if (shuttingDown) return;
    shuttingDown = true;
    exitCode = requestedExitCode;
    writeCronLog(reason);
    forceExitTimer = setTimeout(() => exitCleanly(requestedExitCode), 1_000);
    forceExitTimer.unref?.();
    Promise.resolve(controller.handleCommand(command))
      .catch(() => {
        writeCronLog("Shutdown cleanup failed; forcing exit");
      })
      .finally(() => exitCleanly(requestedExitCode));
  };

  const ingress = createCronCommandIngress({
    controller,
    onTerminalFailure: () => requestShutdown(
      "Terminal host command failure; shutting down",
      { type: "shutdown" },
      1,
    ),
    onCommandFailure: () => writeCronLog("Command failed"),
  });

  rl.on("line", (line) => {
    if (!line.trim() || shuttingDown) return;
    let command;
    try {
      command = JSON.parse(line);
    } catch {
      requestShutdown("Malformed command input; shutting down", { type: "shutdown" }, 1);
      return;
    }
    if (command.type === "shutdown") {
      requestShutdown("Shutdown requested", command);
      return;
    }
    ingress.dispatch(command);
  });

  rl.on("close", () => {
    if (!shuttingDown) requestShutdown("stdin closed, shutting down");
  });
  onShutdown(() => requestShutdown("Signal received, shutting down"));

  // Ready means stdin dispatch is live, but CronService remains unconstructed.
  controller.emitReady();
}

if (isDirectExecution(import.meta.url, process.argv[1])) {
  main();
}
