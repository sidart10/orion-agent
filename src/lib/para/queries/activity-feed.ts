/**
 * Project activity feed — a unified, provenance-tagged event stream for the
 * Home "Activity" section, scoped to one project.
 *
 * Built from the FIRST-CLASS tables (session_index + para_task_runs + cron_jobs),
 * NOT the legacy `para_tasks.activity` JSON column (dead write-path, superseded by
 * para_task_runs). File / decision / contact / milestone events arrive with the
 * W7 capture layer (TASK-007); until then the feed truthfully shows sessions,
 * agent task-runs, and cron runs only — gate-on-real-data, nothing fabricated.
 */

import { db } from "@/db";
import { logger } from "@/lib/logger";

// =============================================================================
// Types
// =============================================================================

export type ActivityKind = "user" | "agent" | "cron";
export type ActivitySource = "session" | "task_run" | "cron";

export interface ProjectActivityRow {
  /** Event time, epoch ms (local-formatted into `time`/`dayKey`/`dayLabel`). */
  at: number;
  kind: ActivityKind;
  source: ActivitySource;
  time: string; // "HH:MM" (local)
  dayKey: string; // local YYYY-MM-DD — grouping key
  dayLabel: string; // "Today" | "Yesterday" | "Tue, Apr 15"
  // Structured payload — JSX rendering happens in the .tsx mapper, not here.
  sessionTitle?: string;
  taskSeq?: number | null;
  taskTitle?: string;
  agentName?: string;
  runEvent?: "started" | "completed";
  runStatus?: string;
  cronName?: string;
  cronStatus?: string | null;
  sessionId: string | null;
  taskId: string | null;
}

// =============================================================================
// Raw row shapes.
//
// IMPORTANT: OrionDatabase.select() (src/db/client.ts) camelCases every returned
// column key to match Drizzle types — so a `SELECT … AS session_id` comes back as
// `sessionId`. These interfaces (and the field reads below) MUST be camelCase even
// though the SQL aliases are snake_case. (TS won't catch a mismatch — db.select<T>
// casts the result.)
// =============================================================================

interface SessionRow {
  sessionId: string;
  title: string | null;
  displayName: string;
  startedAt: string | null;
  lastActive: string;
}
interface RunRow {
  runId: string;
  taskId: string;
  agentId: string;
  status: string;
  source: string;
  startedAt: string | null;
  completedAt: string | null;
  taskTitle: string;
  taskSeq: number | null;
  agentName: string | null;
}
interface CronRow {
  id: string;
  name: string;
  lastRunAt: string | null;
  lastStatus: string | null;
}

// =============================================================================
// Helpers (pure)
// =============================================================================

/**
 * Parse a timestamp to epoch ms. App-written timestamps are ISO (with `T`/`Z`);
 * SQLite `datetime('now')` defaults are "YYYY-MM-DD HH:MM:SS" in UTC with no
 * zone marker — normalize those so Date.parse doesn't read them as local time.
 * Returns 0 (sorts oldest) on unparseable input rather than NaN-poisoning sort.
 */
function parseTs(s: string | null | undefined): number {
  if (!s) return 0;
  const sqliteUtc = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(s);
  const norm = sqliteUtc ? s.replace(" ", "T") + "Z" : s;
  const ms = Date.parse(norm);
  return Number.isFinite(ms) ? ms : 0;
}

/** "agent_research-analyst" → "research-analyst". */
function stripAgentPrefix(id: string | null | undefined): string {
  if (!id) return "";
  return id.startsWith("agent_") ? id.slice(6) : id;
}

function formatEventTime(at: number): {
  time: string;
  dayKey: string;
  dayLabel: string;
} {
  const d = new Date(at);
  const pad = (n: number) => String(n).padStart(2, "0");
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const dayKey = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const startOfDay = (x: Date) =>
    new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diffDays = Math.round((startOfDay(new Date()) - startOfDay(d)) / 86_400_000);
  let dayLabel: string;
  if (diffDays === 0) dayLabel = "Today";
  else if (diffDays === 1) dayLabel = "Yesterday";
  else {
    // Deterministic "Wed, Jun 3" form (matches the mockup's "Tue, Apr 15"),
    // not locale-dependent day/month ordering.
    const weekday = d.toLocaleDateString("en-US", { weekday: "short" });
    const month = d.toLocaleDateString("en-US", { month: "short" });
    dayLabel = `${weekday}, ${month} ${d.getDate()}`;
  }
  return { time, dayKey, dayLabel };
}

// =============================================================================
// Query
// =============================================================================

/** Per-source row cap before the post-UNION merge/sort/slice. */
const PER_SOURCE = 30;

/**
 * Fetch a project's recent activity as a flat, time-sorted (DESC) event list.
 * Each event carries structured fields; the rendering layer maps them to JSX.
 */
export async function getProjectActivity(
  projectId: string,
  limit = 40,
): Promise<ProjectActivityRow[]> {
  if (!projectId) return [];

  try {
    const [sessions, runs, crons] = await Promise.all([
      db.select<SessionRow>(
        `SELECT si.id AS session_id, c.title AS title, si.display_name AS display_name,
                c.started_at AS started_at, si.last_active AS last_active
           FROM session_index si
           INNER JOIN conversations c ON c.id = si.conversation_id
          WHERE c.project_id = ? AND si.is_active = 1
          ORDER BY si.last_active DESC
          LIMIT ?`,
        [projectId, PER_SOURCE],
      ),
      db.select<RunRow>(
        `SELECT r.id AS run_id, r.task_id AS task_id, r.agent_id AS agent_id,
                r.status AS status, r.source AS source,
                r.started_at AS started_at, r.completed_at AS completed_at,
                t.title AS task_title, t.seq AS task_seq, a.name AS agent_name
           FROM para_task_runs r
           INNER JOIN para_tasks t ON t.id = r.task_id
           LEFT JOIN agents a ON a.id = r.agent_id
          WHERE t.project_id = ?
          ORDER BY COALESCE(r.completed_at, r.started_at, r.created_at) DESC
          LIMIT ?`,
        [projectId, PER_SOURCE],
      ),
      db.select<CronRow>(
        `SELECT id, name, last_run_at, last_status
           FROM cron_jobs
          WHERE project_id = ? AND enabled = 1 AND last_run_at IS NOT NULL
          ORDER BY last_run_at DESC
          LIMIT ?`,
        [projectId, PER_SOURCE],
      ),
    ]);

    type Event = Omit<ProjectActivityRow, "time" | "dayKey" | "dayLabel">;
    const events: Event[] = [];

    // ----- sessions ("Opened session …") -----
    for (const s of sessions) {
      const at = parseTs(s.startedAt ?? s.lastActive);
      if (!at) continue;
      events.push({
        at,
        kind: "user",
        source: "session",
        sessionTitle: s.title || s.displayName || "Untitled session",
        sessionId: s.sessionId,
        taskId: null,
      });
    }

    // ----- task runs (started + completed are distinct events) -----
    for (const r of runs) {
      const agentName = r.agentName || stripAgentPrefix(r.agentId) || "agent";
      const startedAt = parseTs(r.startedAt);
      if (startedAt) {
        events.push({
          at: startedAt,
          kind: "agent",
          source: "task_run",
          runEvent: "started",
          taskSeq: r.taskSeq,
          taskTitle: r.taskTitle,
          agentName,
          sessionId: null,
          taskId: r.taskId,
        });
      }
      const completedAt = parseTs(r.completedAt);
      if (completedAt) {
        events.push({
          at: completedAt,
          kind: "agent",
          source: "task_run",
          runEvent: "completed",
          runStatus: r.status,
          taskSeq: r.taskSeq,
          taskTitle: r.taskTitle,
          agentName,
          sessionId: null,
          taskId: r.taskId,
        });
      }
    }

    // ----- cron (only runs that actually fired) -----
    for (const c of crons) {
      const at = parseTs(c.lastRunAt);
      if (!at) continue;
      events.push({
        at,
        kind: "cron",
        source: "cron",
        cronName: c.name,
        cronStatus: c.lastStatus,
        sessionId: null,
        taskId: null,
      });
    }

    events.sort((a, b) => b.at - a.at);
    return events
      .slice(0, limit)
      .map((e) => ({ ...e, ...formatEventTime(e.at) }));
  } catch (error) {
    logger.error(`[activity-feed] Failed for project ${projectId}:`, error);
    return [];
  }
}
