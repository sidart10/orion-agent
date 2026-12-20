/**
 * Cron Helpers
 *
 * Shared formatting utilities for cron jobs and automations.
 * Centralized module consumed by the Automations surfaces and cronStore.
 *
 * @see src/stores/cronStore.ts — primary consumer
 * @see src/components/settings/AutomationsSection.tsx — UI consumer
 */

import cronstrue from 'cronstrue';
import { formatDateTime } from '@/lib/date-helpers';
import type { CronJobRecord, CronRunRecord, ScheduleKind } from '@/lib/ipc/cron';

// =============================================================================
// Time Formatting
// =============================================================================

// formatRelativeTime + formatDateTime live in date-helpers (dependency-free)
// so light surfaces (e.g. LaunchpadView) don't pull cronstrue; re-exported
// here for back-compat with existing consumers.
export { formatRelativeTime, formatDateTime } from '@/lib/date-helpers';

/**
 * Format a duration in milliseconds to a human-readable string.
 * "350ms", "4.2s", "1m 30s", "2h 15m"
 */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  if (minutes < 60) {
    return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  const remainMin = minutes % 60;
  return remainMin > 0 ? `${hours}h ${remainMin}m` : `${hours}h`;
}

/**
 * Format a cost in USD. "$0.47", "$1.23", "$0.0012"
 */
export function formatCost(usd: string | number): string {
  const n = typeof usd === 'number' ? usd : parseFloat(usd);
  if (isNaN(n)) return typeof usd === 'string' ? usd : '--';
  if (n < 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(2)}`;
}

/**
 * Format a token count with K/M suffixes.
 * "1.2K", "45K", "1.3M", "850"
 */
export function formatTokens(count: number): string {
  if (count < 1000) return `${count}`;
  if (count < 1_000_000) return `${(count / 1000).toFixed(1)}K`;
  return `${(count / 1_000_000).toFixed(1)}M`;
}

// =============================================================================
// Schedule Formatting
// =============================================================================

/**
 * Describe a cron expression in human language using cronstrue.
 * Falls back to the raw expression on parse error.
 */
export function describeCronExpression(expr: string, tz?: string): string {
  try {
    const description = cronstrue.toString(expr, {
      use24HourTimeFormat: false,
      verbose: false,
    });
    return tz ? `${description} (${tz})` : description;
  } catch {
    return expr;
  }
}

/**
 * Format a schedule config into a human-readable string.
 * Enhanced to handle trigger-based schedules.
 */
export function formatSchedule(kind: ScheduleKind | string, configJson: string): string {
  try {
    const config = JSON.parse(configJson);
    switch (kind) {
      case 'at':
        return `One-time: ${formatDateTime(config.at)}`;
      case 'every': {
        const ms = config.everyMs;
        if (ms >= 86_400_000) return `Every ${Math.round(ms / 86_400_000)} day(s)`;
        if (ms >= 3_600_000) return `Every ${Math.round(ms / 3_600_000)} hour(s)`;
        return `Every ${Math.round(ms / 60_000)} minute(s)`;
      }
      case 'cron':
        return describeCronExpression(config.expr, config.tz);
      case 'trigger':
        return config.triggerName || config.slug || 'Event trigger';
      default:
        return kind;
    }
  } catch {
    return kind;
  }
}

/**
 * Get a unified schedule description for a job, handling both
 * time-based and trigger-based schedules.
 */
export function getScheduleDescription(job: CronJobRecord): string {
  if (isTriggerBased(job) && job.triggerSlug) {
    const slug = job.triggerSlug.replace(/_/g, ' ').toLowerCase();
    return `On: ${slug}`;
  }
  return formatSchedule(job.scheduleKind, job.scheduleConfig);
}

// =============================================================================
// Job Status & Health
// =============================================================================

export type JobHealthStatus = 'healthy' | 'warning' | 'error' | 'disabled' | 'running';

/**
 * A last_status value that means the run did not succeed. 'timeout' is
 * distinct from 'error' in the DB (own CHECK value) but both are failures
 * for health/attention purposes.
 */
export function isFailingStatus(status: string | null | undefined): boolean {
  return status === 'error' || status === 'timeout';
}

/**
 * Derive the health status of a cron job based on its current state.
 */
export function getJobHealthStatus(job: CronJobRecord): JobHealthStatus {
  if (job.runningAtMs != null) return 'running';
  if (!job.enabled) return 'disabled';
  if (isFailingStatus(job.lastStatus) || job.consecutiveErrors >= job.maxConsecutiveErrors)
    return 'error';
  if (job.consecutiveErrors > 0) return 'warning';
  return 'healthy';
}

// =============================================================================
// Trigger Helpers
// =============================================================================

/**
 * Check if a job is time-based (at, every, cron).
 */
export function isTimeBased(job: CronJobRecord): boolean {
  return job.scheduleKind !== 'trigger';
}

/**
 * Check if a job is trigger-based (event-driven).
 */
export function isTriggerBased(job: CronJobRecord): boolean {
  return job.scheduleKind === 'trigger';
}

/**
 * Get display service slugs for a job, preferring explicit services field
 * over derived slugs from approvedTools.
 *
 * Priority:
 * 1. Explicit services field (new, set at creation time)
 * 2. Derive from approvedTools (legacy fallback)
 * 3. Enrich with trigger/recipe toolkit slugs
 */
export function getServiceSlugs(job: CronJobRecord): string[] {
  // Priority 1: Explicit services field
  try {
    const services: string[] = JSON.parse(job.services || '[]');
    if (services.length > 0) return services;
  } catch {
    /* fall through */
  }

  // Priority 2: Derive from approvedTools (legacy)
  const derived = deriveToolkitSlugs(job.approvedTools).filter((s) => s !== 'rube');

  // Priority 3: Trigger/recipe toolkit
  if (job.triggerSlug) {
    const triggerToolkit = job.triggerSlug.split('_')[0]?.toLowerCase();
    if (triggerToolkit && !derived.includes(triggerToolkit)) {
      derived.unshift(triggerToolkit);
    }
  }
  if (job.recipeSlug) {
    const recipeToolkit = job.recipeSlug.split('_')[0]?.toLowerCase();
    if (recipeToolkit && !derived.includes(recipeToolkit)) {
      derived.push(recipeToolkit);
    }
  }

  return derived;
}

/**
 * Map health status to a CSS color class for the health progress bar.
 */
export const HEALTH_BAR_COLORS: Record<JobHealthStatus, string> = {
  healthy: 'bg-orion-success',
  warning: 'bg-orion-warning',
  error: 'bg-orion-error',
  disabled: 'bg-orion-fg-muted/50',
  running: 'bg-orion-gold',
};

/**
 * Format a createdBy field to a display string.
 */
export function formatCreatedBy(createdBy: 'user' | 'agent'): string {
  return createdBy === 'agent' ? 'Orion Agent' : 'You';
}

// =============================================================================
// Toolkit / Service Slug Helpers
// =============================================================================

/**
 * Derive toolkit slugs from the approvedTools JSON array.
 * e.g., ["GMAIL_SEND_EMAIL", "GMAIL_READ_EMAIL", "SLACK_POST"] -> ["gmail", "slack"]
 */
export function deriveToolkitSlugs(approvedToolsJson: string): string[] {
  try {
    const tools: string[] = JSON.parse(approvedToolsJson);
    const slugs = new Set<string>();
    for (const tool of tools) {
      // Convention: TOOLKIT_ACTION_NAME -> toolkit
      const parts = tool.split('_');
      if (parts.length >= 2) {
        slugs.add(parts[0].toLowerCase());
      }
    }
    return Array.from(slugs).sort();
  } catch {
    return [];
  }
}

// =============================================================================
// Resolved Schedule Sentence (read-only display)
// =============================================================================

/**
 * Resolve a job's schedule into a single English sentence prefixed with
 * "Resolves to:", suitable for a read-only schedule display.
 *
 * Reuses {@link describeCronExpression} / {@link formatSchedule} — does NOT
 * compute future occurrences (no cron-occurrence library exists; the single
 * next run is read from `job.nextRunAt` by the consumer). Trigger-based jobs
 * fall back to their unified schedule description.
 *
 * Examples:
 *   cron  "0 7 * * 1-5"  -> "Resolves to: At 07:00 AM, Monday through Friday"
 *   every (daily)        -> "Resolves to: Every 1 day(s)"
 *   at    (one-time)     -> "Resolves to: One-time: Apr 18, 7:00 AM"
 */
export function describeScheduleResolved(job: CronJobRecord): string {
  if (isTriggerBased(job)) {
    return `Resolves to: ${getScheduleDescription(job)}`;
  }

  try {
    const config = JSON.parse(job.scheduleConfig);
    if (job.scheduleKind === 'cron' && config.expr) {
      return `Resolves to: ${describeCronExpression(config.expr, config.tz)}`;
    }
  } catch {
    /* fall through to the unified description */
  }

  return `Resolves to: ${formatSchedule(job.scheduleKind, job.scheduleConfig)}`;
}

/**
 * Extract the raw cron expression from a job's schedule config, when the job
 * is cron-kind and has a valid `expr`. Returns null otherwise (e.g. `at` /
 * `every` / `trigger` kinds, or unparseable config). Used to render the
 * read-only cron-string chip on the schedule display.
 */
export function getCronExpression(job: CronJobRecord): string | null {
  if (job.scheduleKind !== 'cron') return null;
  try {
    const config = JSON.parse(job.scheduleConfig);
    return typeof config.expr === 'string' && config.expr.trim() ? config.expr.trim() : null;
  } catch {
    return null;
  }
}

// =============================================================================
// Run Telemetry — derived from per-run JSONL events (TASK-003)
// =============================================================================

/**
 * A raw cron-run event. Mirrors whatever the Pi session emitted — we keep it
 * as a loose record and narrow on `type` when deriving telemetry. This matches
 * the `CronRunEvent` shape in `cronRunEventsStore` without coupling to it.
 */
export type RunEvent = Readonly<Record<string, unknown>>;

/**
 * Format a byte count as a human-readable size string.
 * "512 B", "4.2 KB", "1.3 MB". Returns "--" for null/NaN/negative.
 */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || isNaN(bytes) || bytes < 0) return '--';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Format an ISO timestamp into the run-hero meta line: full date + time + a
 * short timezone abbreviation. e.g. "Apr 17, 2026 · 7:00:04 am PT".
 * Returns "--" for null/unparseable. The timezone abbreviation is derived from
 * the runtime locale (best-effort; falls back to no TZ if unavailable).
 */
export function formatFullTimestamp(iso: string | null | undefined): string {
  if (!iso) return '--';
  const date = new Date(iso);
  if (isNaN(date.getTime())) return iso;
  try {
    const datePart = date.toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
    const timePart = date
      .toLocaleTimeString(undefined, {
        hour: 'numeric',
        minute: '2-digit',
        second: '2-digit',
        hour12: true,
      })
      .toLowerCase();
    // Best-effort short timezone (e.g. "PT", "GMT+1"). Some runtimes omit it.
    let tz = '';
    try {
      const parts = new Intl.DateTimeFormat(undefined, {
        timeZoneName: 'short',
      }).formatToParts(date);
      tz = parts.find((p) => p.type === 'timeZoneName')?.value ?? '';
    } catch {
      /* tz stays empty */
    }
    return tz ? `${datePart} · ${timePart} ${tz}` : `${datePart} · ${timePart}`;
  } catch {
    return iso;
  }
}

/**
 * Group a run into a coarse date-bucket label for the run list:
 * "Today" / "Yesterday" / "This week" / "Last week" / "Earlier".
 * All comparisons use local time. Returns "Earlier" for null/unparseable.
 */
export function runDateGroupLabel(iso: string | null | undefined): string {
  if (!iso) return 'Earlier';
  const date = new Date(iso);
  if (isNaN(date.getTime())) return 'Earlier';

  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const ts = date.getTime();
  const dayMs = 86_400_000;

  if (ts >= startOfToday) return 'Today';
  if (ts >= startOfToday - dayMs) return 'Yesterday';
  if (ts >= startOfToday - 7 * dayMs) return 'This week';
  if (ts >= startOfToday - 14 * dayMs) return 'Last week';
  return 'Earlier';
}

/**
 * Count the number of tool invocations in a run's JSONL events. Counts only
 * `toolStart` events (each tool call begins with exactly one). Returns 0 when
 * there are no events. Callers should only display the count when the run
 * actually captured JSONL (`eventsJsonlPath != null`); a 0 from an empty list
 * is NOT meaningful for a Claude-path run that never recorded events.
 */
export function deriveToolCallCount(events: RunEvent[]): number {
  let count = 0;
  for (const event of events) {
    if (event && event.type === 'toolStart') count++;
  }
  return count;
}

/** A derived output artifact produced during a run. */
export interface RunArtifact {
  /** File name (basename) or a best-effort label. */
  name: string;
  /** One-line description / source tool, when derivable. */
  description: string | null;
  /** Byte size when the event carried one; null otherwise. */
  sizeBytes: number | null;
}

/**
 * Extract the path-like string written by a file-producing tool event, if any.
 * Inspects common arg shapes the Write / library tools emit. Returns null when
 * no obvious output path is present.
 */
function extractWritePath(event: RunEvent): string | null {
  const candidates: unknown[] = [];
  // Tool args are commonly nested under input/args/arguments.
  for (const key of ['input', 'args', 'arguments', 'params']) {
    const v = event[key];
    if (v && typeof v === 'object') {
      const obj = v as Record<string, unknown>;
      candidates.push(
        obj.file_path,
        obj.filePath,
        obj.path,
        obj.file,
        obj.notebook_path,
        obj.target,
      );
    }
  }
  // Some emitters flatten the path onto the event itself.
  candidates.push(event.file_path, event.filePath, event.path);
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim()) return c.trim();
  }
  return null;
}

/** Pull a byte size off a tool event when one is present. */
function extractByteSize(event: RunEvent): number | null {
  const candidates: unknown[] = [event.bytes, event.size, event.byteSize];
  for (const key of ['input', 'args', 'arguments', 'result']) {
    const v = event[key];
    if (v && typeof v === 'object') {
      const obj = v as Record<string, unknown>;
      candidates.push(obj.bytes, obj.size, obj.byteSize);
    }
  }
  for (const c of candidates) {
    if (typeof c === 'number' && !isNaN(c) && c >= 0) return c;
  }
  return null;
}

/**
 * Derive the list of output artifacts a run produced, from its JSONL events.
 * Detects file-writing tool calls — `Write`, `NotebookEdit`, and any
 * `library.*` / `mcp__*__*write*` style tool whose args carry a target path.
 * De-duplicates by path (a tool may emit start + complete for the same file).
 *
 * Returns an empty array when no write-style events are present. Callers should
 * only render an Output section when the run captured JSONL — an empty array
 * from a Claude-path run (no events) is not the same as "produced nothing".
 */
export function deriveRunArtifacts(events: RunEvent[]): RunArtifact[] {
  const byPath = new Map<string, RunArtifact>();

  for (const event of events) {
    if (!event) continue;
    const type = typeof event.type === 'string' ? event.type : '';
    if (type !== 'toolStart' && type !== 'toolComplete') continue;

    const toolName =
      typeof event.name === 'string'
        ? event.name
        : typeof event.toolName === 'string'
          ? event.toolName
          : '';

    const lower = toolName.toLowerCase();
    const isWriteTool =
      lower === 'write' ||
      lower === 'notebookedit' ||
      lower.includes('write') ||
      lower.includes('library.') ||
      lower.includes('create_file') ||
      lower.includes('save');
    if (!isWriteTool) continue;

    const path = extractWritePath(event);
    if (!path) continue;

    // basename across POSIX + Windows separators (cross-platform rule)
    const name = path.split(/[/\\]/).pop() || path;
    const size = extractByteSize(event);
    const existing = byPath.get(path);
    if (existing) {
      // Prefer a size if a later (complete) event carries one.
      if (existing.sizeBytes == null && size != null) existing.sizeBytes = size;
    } else {
      byPath.set(path, {
        name,
        description: `Written by ${toolName}`,
        sizeBytes: size,
      });
    }
  }

  return Array.from(byPath.values());
}

// =============================================================================
// Execution-log level classification (TASK-003)
// =============================================================================

/** A run-detail execution-log line, normalized from a raw JSONL event. */
export interface LogLine {
  /** HH:MM:SS local time, or "" when no timestamp on the event. */
  time: string;
  /** Short level word shown in the level column (start/tool/text/done/error…). */
  level: string;
  /** The human-readable message for the line. */
  message: string;
  /** Tone bucket controlling color: info | task | done | warn | error. */
  tone: 'info' | 'task' | 'done' | 'warn' | 'error';
  /** True for milestone-level lines (shown in the Milestones tab). */
  milestone: boolean;
  /** True for error lines (shown in the Errors tab). */
  isError: boolean;
}

/** Format an event timestamp field (ISO or ms) as HH:MM:SS, or "". */
function eventTime(event: RunEvent): string {
  const raw = event.timestamp ?? event.time ?? event.ts ?? event.at;
  if (raw == null) return '';
  const date = typeof raw === 'number' ? new Date(raw) : new Date(String(raw));
  if (isNaN(date.getTime())) return '';
  return date.toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

/**
 * Normalize a single raw JSONL event into a display LogLine, or null when the
 * event carries nothing worth showing (e.g. an empty text delta).
 *
 * Tone/level mapping mirrors the mock-up's level vocabulary:
 *   toolStart/toolStarting     → "tool"      (task tone, milestone)
 *   toolComplete (ok)          → "done"      (done tone, milestone)
 *   toolComplete (error)       → "error"     (error tone, milestone + error)
 *   text                       → "text"      (info tone)
 *   thinking                   → "thinking"  (info tone)
 *   compacting/compactBoundary → "context"   (warn tone)
 *   error                      → "error"     (error tone, milestone + error)
 *   <other>                    → the type    (info tone)
 */
export function eventToLogLine(event: RunEvent): LogLine | null {
  const type = typeof event.type === 'string' ? event.type : 'unknown';
  const time = eventTime(event);

  const toolName =
    typeof event.name === 'string'
      ? event.name
      : typeof event.toolName === 'string'
        ? event.toolName
        : 'tool';

  if (type === 'toolStart' || type === 'toolStarting') {
    return {
      time,
      level: 'tool',
      message: toolName,
      tone: 'task',
      milestone: true,
      isError: false,
    };
  }

  if (type === 'toolComplete') {
    const isError = event.isError === true;
    return {
      time,
      level: isError ? 'error' : 'done',
      message: toolName,
      tone: isError ? 'error' : 'done',
      milestone: true,
      isError,
    };
  }

  if (type === 'toolProgress') {
    return {
      time,
      level: 'tool',
      message: toolName,
      tone: 'task',
      milestone: false,
      isError: false,
    };
  }

  if (type === 'text' || type === 'thinking') {
    const content = typeof event.content === 'string' ? event.content : '';
    if (!content.trim()) return null;
    const preview = content.length > 160 ? content.slice(0, 157) + '…' : content.trim();
    return {
      time,
      level: type === 'thinking' ? 'thinking' : 'text',
      message: preview,
      tone: 'info',
      milestone: false,
      isError: false,
    };
  }

  if (type === 'compacting' || type === 'compactBoundary') {
    return {
      time,
      level: 'context',
      message: 'Context trimmed',
      tone: 'warn',
      milestone: false,
      isError: false,
    };
  }

  if (type === 'error') {
    const msg =
      typeof event.message === 'string'
        ? event.message
        : typeof event.error === 'string'
          ? event.error
          : 'Error';
    return {
      time,
      level: 'error',
      message: msg,
      tone: 'error',
      milestone: true,
      isError: true,
    };
  }

  // Fallback — keep unknown events visible so the log is never silently empty.
  return {
    time,
    level: type,
    message: '',
    tone: 'info',
    milestone: false,
    isError: false,
  };
}

// =============================================================================
// Failure detail — templated summary + derived meta (TASK-004)
//
// All values here are DERIVED from real fields (the job record + listCronRuns
// history) or TEMPLATED — never model-generated and never fabricated. A field
// that cannot be derived is returned as null and OMITTED by the caller (the
// failure modal), per the AI-WITH-YOU grounding contract. There is no
// per-attempt retry/backoff column in cron_runs, so the modal renders a
// "recent failed runs" list (see deriveRecentFailures) rather than inventing a
// backoff-interval timeline.
// =============================================================================

/** A treated failure run for the recent-failures list. */
export interface FailureRun {
  /** Run id (stable list key). */
  id: string;
  /** ISO start timestamp (when the attempt began). */
  startedAt: string;
  /** Raw error string for this run, when recorded. */
  error: string | null;
  /** Execution duration in ms, when recorded. */
  durationMs: number | null;
}

/**
 * The 2x2 meta grid for the failure modal, derived from run history.
 * Any field that cannot be derived from the available runs is left null so the
 * caller can OMIT its cell — never fabricate a value. Tone is carried so the UI
 * can color a cell without re-deriving (success/streak = gold; failure = error).
 */
export interface FailureMeta {
  /** When the current failure streak began (oldest consecutive failure). */
  firstFailedAt: string | null;
  /** Most recent attempt (newest run regardless of status). */
  lastAttemptAt: string | null;
  /** Most recent successful run, when one exists in the loaded window. */
  lastSuccessAt: string | null;
  /**
   * Success rate over the loaded window, e.g. "9 of 12 runs". Null when there
   * are no runs to summarize.
   */
  successStreak: string | null;
}

/** A run is a failure when its status is a terminal non-success state. */
function isFailureRun(run: CronRunRecord): boolean {
  return run.status === 'error' || run.status === 'timeout';
}

/**
 * Derive the recent FAILED runs from a job's run history, newest-first.
 *
 * `cron_runs` records one row per execution with startedAt/status/error/
 * durationMs — there is NO per-attempt retry/backoff column, so this list (each
 * row a real failed execution) stands in for the mockup's fabricated
 * "retry-with-backoff timeline". Returns an empty array when the job has no
 * recorded failures. Caller should sort/limit input via listCronRuns; this
 * additionally sorts defensively by startedAt desc and caps at `limit`.
 */
export function deriveRecentFailures(runs: CronRunRecord[], limit = 5): FailureRun[] {
  return runs
    .filter(isFailureRun)
    .slice()
    .sort((a, b) => {
      const at = new Date(a.startedAt).getTime() || 0;
      const bt = new Date(b.startedAt).getTime() || 0;
      return bt - at;
    })
    .slice(0, limit)
    .map((run) => ({
      id: run.id,
      startedAt: run.startedAt,
      error: run.error,
      durationMs: run.durationMs,
    }));
}

/**
 * Derive the 2x2 meta grid (first-failed / last-attempt / last-success /
 * success-streak) from a job's run history. Un-derivable fields are null and
 * MUST be omitted by the caller — nothing here is fabricated.
 *
 *  - firstFailedAt: the start of the most recent UNBROKEN failure streak (walk
 *    newest→oldest while runs keep failing; the oldest consecutive failure).
 *  - lastAttemptAt: the newest run's start, regardless of status.
 *  - lastSuccessAt: the newest `ok` run's start, or null when none in the window.
 *  - successStreak: "<ok> of <total> runs" over the loaded window, or null when
 *    there are no runs.
 */
export function deriveFailureMeta(runs: CronRunRecord[]): FailureMeta {
  if (!runs.length) {
    return {
      firstFailedAt: null,
      lastAttemptAt: null,
      lastSuccessAt: null,
      successStreak: null,
    };
  }

  // Sort newest-first so streak/last-* derivations are order-independent of the
  // caller's input ordering.
  const sorted = runs.slice().sort((a, b) => {
    const at = new Date(a.startedAt).getTime() || 0;
    const bt = new Date(b.startedAt).getTime() || 0;
    return bt - at;
  });

  const lastAttemptAt = sorted[0]?.startedAt ?? null;

  const lastSuccess = sorted.find((r) => r.status === 'ok');
  const lastSuccessAt = lastSuccess?.startedAt ?? null;

  // First failure of the current unbroken streak: walk newest→oldest while the
  // run keeps failing; the last one we keep is the oldest consecutive failure.
  let firstFailedAt: string | null = null;
  for (const run of sorted) {
    if (isFailureRun(run)) {
      firstFailedAt = run.startedAt;
    } else {
      break;
    }
  }

  const okCount = sorted.filter((r) => r.status === 'ok').length;
  const successStreak = `${okCount} of ${sorted.length} ${sorted.length === 1 ? 'run' : 'runs'}`;

  return { firstFailedAt, lastAttemptAt, lastSuccessAt, successStreak };
}

/**
 * The plain-language failure summary shown at the top of the failure modal.
 *
 * TEMPLATED from the job record (agent/job name + consecutiveErrors +
 * lastError) — NOT model-generated. Returns a single sentence. The `agentLabel`
 * (e.g. a linked agent slug) is preferred when supplied; otherwise the job name
 * is used. When `lastError` is absent the summary degrades gracefully without
 * inventing a cause.
 */
export function templateFailureSummary(job: CronJobRecord, agentLabel?: string | null): string {
  const subject = (agentLabel && agentLabel.trim()) || job.name;
  const n = job.consecutiveErrors;
  const times = n <= 1 ? 'most recently' : n === 2 ? 'twice in a row' : `${n} times in a row`;

  const base = n <= 1 ? `${subject} failed on its last run.` : `${subject} has failed ${times}.`;

  const detail =
    job.lastError && job.lastError.trim()
      ? ` The last attempt reported: "${truncateError(job.lastError)}".`
      : ' No error detail was recorded.';

  return `${base}${detail} Review it before you disable or re-run.`;
}

/**
 * Build the failure-window kicker ("Failed Nx in 2 hours") from the consecutive
 * error count + the span between the first-failed and last-attempt timestamps.
 * Falls back to a count-only kicker when the window cannot be derived, and to a
 * generic "Automation failed" when even the count is unavailable.
 */
export function buildFailureKicker(
  consecutiveErrors: number,
  firstFailedAt: string | null,
  lastAttemptAt: string | null,
): string {
  const n = consecutiveErrors;
  if (n <= 0) return 'Automation failed';

  const ordinal =
    n === 1 ? '1st time' : n === 2 ? '2nd time' : n === 3 ? '3rd time' : `${n}th time`;

  if (firstFailedAt && lastAttemptAt) {
    const first = new Date(firstFailedAt).getTime();
    const last = new Date(lastAttemptAt).getTime();
    if (!isNaN(first) && !isNaN(last) && last >= first) {
      const window = formatFailureWindow(last - first);
      if (window) return `Automation failed · ${ordinal} in ${window}`;
    }
  }

  return `Automation failed · ${ordinal}`;
}

/**
 * Format a span of milliseconds as a coarse failure-window phrase ("2 hours",
 * "35 minutes", "3 days"). Returns null for a zero/sub-minute span so the
 * caller drops the window clause rather than printing "0 minutes".
 */
function formatFailureWindow(ms: number): string | null {
  if (ms < 60_000) return null;
  const min = Math.round(ms / 60_000);
  if (min < 60) return `${min} ${min === 1 ? 'minute' : 'minutes'}`;
  const hr = Math.round(min / 60);
  if (hr < 48) return `${hr} ${hr === 1 ? 'hour' : 'hours'}`;
  const days = Math.round(hr / 24);
  return `${days} ${days === 1 ? 'day' : 'days'}`;
}

/** Trim a raw error string to a single-line preview for the templated summary. */
function truncateError(error: string, max = 140): string {
  const oneLine = error.replace(/\s+/g, ' ').trim();
  return oneLine.length > max ? `${oneLine.slice(0, max - 1)}…` : oneLine;
}
