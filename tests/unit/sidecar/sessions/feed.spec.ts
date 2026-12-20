/**
 * Unit Tests — sessions/queries.mjs :: crossProjectFeed (IMPL-011)
 *
 * What's exercised:
 *   - Function exists, returns the unified row shape
 *   - UNIONs all 3 sources (para_tasks.activity, session_index, cron_jobs)
 *   - Pagination via {limit, beforeTs} (not offset)
 *   - Filters: projectIds[], sinceTs, provenanceFilter
 *   - Provenance tagging from para_tasks.activity[].by
 *   - No result caching: a write between two calls is visible (#335)
 *   - Missing-table tolerance (returns [] for that source, not throws)
 *
 * What's NOT exercised here (deferred to integration phase):
 *   - Perf benchmark (100 projects × 50 tasks × 1000 msgs) — too slow for unit
 *   - TTL expiry by elapsed time (would require fake timers, brittle)
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "module";

const _require = createRequire(import.meta.url);
const { DatabaseSync } = _require("node:sqlite") as {
  DatabaseSync: new (path: string, opts?: { readOnly?: boolean }) => SqliteDb;
};

interface SqliteDb {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

interface SqliteStatement {
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): { changes: number };
}

// Module-under-test
const { crossProjectFeed } =
  (await import("../../../../src-tauri/sidecar/sessions/queries.mjs")) as {
    crossProjectFeed: (
      db: SqliteDb,
      opts?: {
        projectIds?: string[] | null;
        sinceTs?: number | null;
        beforeTs?: number | null;
        provenanceFilter?: "user" | "agent" | "cron" | null;
        limit?: number;
      },
    ) => Promise<
      Array<{
        at: number;
        source: "task" | "session" | "cron";
        projectId: string | null;
        projectName: string | null;
        provenance: "user" | "agent" | "cron";
        actorType: string;
        title: string;
        detail: string | null;
        taskId: string | null;
        sessionId: string | null;
      }>
    >;
  };

// ---------------------------------------------------------------------------
// Schema + fixture builder
// ---------------------------------------------------------------------------

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS para_projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT,
  priority TEXT,
  path TEXT
);

CREATE TABLE IF NOT EXISTS para_tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  priority INTEGER DEFAULT 3,
  project_id TEXT,
  area_id TEXT,
  source_path TEXT,
  created_at TEXT,
  updated_at TEXT,
  activity TEXT,
  session_id TEXT,
  is_archived INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  title TEXT,
  type TEXT,
  project_id TEXT,
  started_at TEXT,
  last_message_at TEXT,
  message_count INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS session_index (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  type TEXT NOT NULL,
  display_name TEXT NOT NULL,
  last_active TEXT NOT NULL,
  is_active INTEGER DEFAULT 1
);

CREATE TABLE IF NOT EXISTS cron_jobs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  project_id TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  next_run_at TEXT,
  last_run_at TEXT,
  last_status TEXT,
  created_by TEXT,
  schedule_kind TEXT NOT NULL DEFAULT 'cron',
  schedule_config TEXT NOT NULL DEFAULT '0 * * * *',
  payload TEXT NOT NULL DEFAULT '{}'
);
`;

/**
 * Build an in-memory DB with the 5-table schema and a fixture covering all
 * 3 sources (tasks, sessions, cron) across 2 projects.
 *
 * Times are spread across 2026-04-19 so the timeline can be sorted DESC and
 * pagination cursors land predictably.
 */
function makeDb(): SqliteDb {
  const db = new DatabaseSync(":memory:");
  db.exec(SCHEMA_SQL);

  // Projects ----------------------------------------------------------------
  db.prepare(
    `INSERT INTO para_projects (id, name, status, priority, path) VALUES (?, ?, ?, ?, ?)`,
  ).run("proj_alpha", "Alpha", "active", "high", "/v/Projects/Alpha");
  db.prepare(
    `INSERT INTO para_projects (id, name, status, priority, path) VALUES (?, ?, ?, ?, ?)`,
  ).run("proj_beta", "Beta", "active", "medium", "/v/Projects/Beta");

  // para_tasks with activity logs ------------------------------------------
  // Task 1: Alpha, 3 activity entries (user create, agent edit, cron close)
  const taskActivity1 = JSON.stringify([
    { at: "2026-04-19T08:00:00Z", action: "created", by: "user" },
    { at: "2026-04-19T09:00:00Z", action: "edited", by: "agent:planner" },
    { at: "2026-04-19T10:00:00Z", action: "closed", by: "cron" },
  ]);
  db.prepare(
    `INSERT INTO para_tasks (id, title, status, project_id, source_path, created_at, updated_at, activity, session_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    "task_1",
    "Ship feature",
    "done",
    "proj_alpha",
    "/v/Projects/Alpha",
    "2026-04-19T08:00:00Z",
    "2026-04-19T10:00:00Z",
    taskActivity1,
    "si_1",
  );

  // Task 2: Beta, 1 activity entry (user)
  const taskActivity2 = JSON.stringify([
    { at: "2026-04-19T07:00:00Z", action: "created", by: "user" },
  ]);
  db.prepare(
    `INSERT INTO para_tasks (id, title, status, project_id, source_path, created_at, updated_at, activity) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    "task_2",
    "Review PR",
    "todo",
    "proj_beta",
    "/v/Projects/Beta",
    "2026-04-19T07:00:00Z",
    "2026-04-19T07:00:00Z",
    taskActivity2,
  );

  // Task with NULL activity — must be ignored by the feed
  db.prepare(
    `INSERT INTO para_tasks (id, title, status, project_id, source_path, created_at, updated_at, activity) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    "task_noactivity",
    "Empty",
    "todo",
    "proj_alpha",
    "/v/Projects/Alpha",
    "2026-04-19T06:00:00Z",
    "2026-04-19T06:00:00Z",
    null,
  );

  // session_index + conversations -----------------------------------------
  db.prepare(
    `INSERT INTO conversations (id, title, type, project_id, started_at, last_message_at, message_count) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    "conv_1",
    "Alpha session",
    "project",
    "proj_alpha",
    "2026-04-19T11:00:00Z",
    "2026-04-19T11:30:00Z",
    5,
  );
  db.prepare(
    `INSERT INTO session_index (id, conversation_id, type, display_name, last_active, is_active) VALUES (?, ?, ?, ?, ?, ?)`,
  ).run("si_1", "conv_1", "project", "Alpha Work", "2026-04-19T11:30:00Z", 1);

  db.prepare(
    `INSERT INTO conversations (id, title, type, project_id, started_at, last_message_at, message_count) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    "conv_2",
    "Adhoc chat",
    "adhoc",
    null,
    "2026-04-19T05:00:00Z",
    "2026-04-19T05:30:00Z",
    2,
  );
  db.prepare(
    `INSERT INTO session_index (id, conversation_id, type, display_name, last_active, is_active) VALUES (?, ?, ?, ?, ?, ?)`,
  ).run("si_2", "conv_2", "adhoc", "Quick Q", "2026-04-19T05:30:00Z", 1);

  // Inactive session — must be excluded
  db.prepare(
    `INSERT INTO conversations (id, title, type, project_id, started_at, last_message_at, message_count) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    "conv_x",
    "Old",
    "adhoc",
    null,
    "2026-04-18T05:00:00Z",
    "2026-04-18T05:00:00Z",
    1,
  );
  db.prepare(
    `INSERT INTO session_index (id, conversation_id, type, display_name, last_active, is_active) VALUES (?, ?, ?, ?, ?, ?)`,
  ).run("si_x", "conv_x", "adhoc", "Stale", "2026-04-18T05:00:00Z", 0);

  // cron_jobs --------------------------------------------------------------
  db.prepare(
    `INSERT INTO cron_jobs (id, name, project_id, enabled, last_run_at, next_run_at, last_status, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    "cjob_1",
    "Daily digest",
    "proj_alpha",
    1,
    "2026-04-19T12:00:00Z",
    "2026-04-20T12:00:00Z",
    "ok",
    "user",
  );
  db.prepare(
    `INSERT INTO cron_jobs (id, name, project_id, enabled, last_run_at, next_run_at, last_status, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    "cjob_2",
    "Beta enrich",
    "proj_beta",
    1,
    null,
    "2026-04-19T04:00:00Z",
    null,
    "user",
  );
  // Disabled cron — should NOT appear
  db.prepare(
    `INSERT INTO cron_jobs (id, name, project_id, enabled, last_run_at, next_run_at, last_status, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    "cjob_off",
    "Disabled",
    "proj_alpha",
    0,
    "2026-04-19T03:00:00Z",
    null,
    "ok",
    "user",
  );

  return db;
}

// ---------------------------------------------------------------------------
// Test setup — reset env between runs
// ---------------------------------------------------------------------------

let originalFlag: string | undefined;

beforeEach(() => {
  originalFlag = process.env.ORION_CROSS_PROJECT_FEED;
});

afterEach(() => {
  if (originalFlag === undefined) {
    delete process.env.ORION_CROSS_PROJECT_FEED;
  } else {
    process.env.ORION_CROSS_PROJECT_FEED = originalFlag;
  }
});

// ---------------------------------------------------------------------------
// Shape + UNION
// ---------------------------------------------------------------------------

describe("crossProjectFeed — shape", () => {
  it("returns rows with the unified shape (10 keys)", async () => {
    const db = makeDb();
    try {
      const rows = await crossProjectFeed(db, { limit: 100 });
      expect(rows.length).toBeGreaterThan(0);
      const keys = Object.keys(rows[0]).sort();
      expect(keys).toEqual(
        [
          "actorType",
          "at",
          "detail",
          "projectId",
          "projectName",
          "provenance",
          "sessionId",
          "source",
          "taskId",
          "title",
        ].sort(),
      );
      // `at` is epoch ms, not ISO
      expect(typeof rows[0].at).toBe("number");
    } finally {
      db.close();
    }
  });

  it("UNIONs all 3 sources (task + session + cron)", async () => {
    const db = makeDb();
    try {
      const rows = await crossProjectFeed(db, { limit: 100 });
      const sources = new Set(rows.map((r) => r.source));
      expect(sources.has("task")).toBe(true);
      expect(sources.has("session")).toBe(true);
      expect(sources.has("cron")).toBe(true);
    } finally {
      db.close();
    }
  });

  it("expands para_tasks.activity[] into one feed row per entry", async () => {
    const db = makeDb();
    try {
      const rows = await crossProjectFeed(db, { limit: 100 });
      const taskRows = rows.filter((r) => r.source === "task");
      // task_1 has 3 entries, task_2 has 1, task_noactivity has 0 → 4 total
      expect(taskRows.length).toBe(4);
    } finally {
      db.close();
    }
  });

  it("excludes inactive sessions and disabled cron jobs", async () => {
    const db = makeDb();
    try {
      const rows = await crossProjectFeed(db, { limit: 100 });
      expect(rows.find((r) => r.sessionId === "si_x")).toBeUndefined();
      expect(rows.find((r) => r.title === "Disabled")).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it("joins project name from para_projects", async () => {
    const db = makeDb();
    try {
      const rows = await crossProjectFeed(db, {
        projectIds: ["proj_alpha"],
        limit: 100,
      });
      const named = rows.filter((r) => r.projectId === "proj_alpha");
      expect(named.length).toBeGreaterThan(0);
      for (const r of named) {
        expect(r.projectName).toBe("Alpha");
      }
    } finally {
      db.close();
    }
  });
});

// ---------------------------------------------------------------------------
// Sort + pagination
// ---------------------------------------------------------------------------

describe("crossProjectFeed — sort + pagination", () => {
  it("sorts DESC by `at` (newest first)", async () => {
    const db = makeDb();
    try {
      const rows = await crossProjectFeed(db, { limit: 100 });
      for (let i = 1; i < rows.length; i++) {
        expect(rows[i].at).toBeLessThanOrEqual(rows[i - 1].at);
      }
    } finally {
      db.close();
    }
  });

  it("respects limit cap", async () => {
    const db = makeDb();
    try {
      const rows = await crossProjectFeed(db, { limit: 3 });
      expect(rows).toHaveLength(3);
    } finally {
      db.close();
    }
  });

  it("paginates via beforeTs cursor (excludes rows with at >= beforeTs)", async () => {
    const db = makeDb();
    try {
      const all = await crossProjectFeed(db, { limit: 100 });
      // Pick a cursor in the middle
      const cursorAt = all[1].at;
      const page = await crossProjectFeed(db, {
        limit: 100,
        beforeTs: cursorAt,
      });
      // Every returned row must be strictly before the cursor
      for (const r of page) {
        expect(r.at).toBeLessThan(cursorAt);
      }
      // Must NOT contain the row(s) at the cursor
      expect(page.find((r) => r.at === cursorAt)).toBeUndefined();
    } finally {
      db.close();
    }
  });
});

// ---------------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------------

describe("crossProjectFeed — filters", () => {
  it("scopes by projectIds[]", async () => {
    const db = makeDb();
    try {
      const rows = await crossProjectFeed(db, {
        projectIds: ["proj_alpha"],
        limit: 100,
      });
      // Every row must be either Alpha or unscoped (cron with no project)
      for (const r of rows) {
        expect([null, "proj_alpha"]).toContain(r.projectId);
      }
      expect(rows.find((r) => r.projectId === "proj_beta")).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it("filters by sinceTs (excludes older rows)", async () => {
    const db = makeDb();
    try {
      const cutoff = Date.parse("2026-04-19T10:00:00Z");
      const rows = await crossProjectFeed(db, {
        sinceTs: cutoff,
        limit: 100,
      });
      for (const r of rows) {
        expect(r.at).toBeGreaterThanOrEqual(cutoff);
      }
    } finally {
      db.close();
    }
  });

  it("filters by provenanceFilter='user'", async () => {
    const db = makeDb();
    try {
      const rows = await crossProjectFeed(db, {
        provenanceFilter: "user",
        limit: 100,
      });
      expect(rows.length).toBeGreaterThan(0);
      for (const r of rows) {
        expect(r.provenance).toBe("user");
      }
    } finally {
      db.close();
    }
  });

  it("filters by provenanceFilter='agent'", async () => {
    const db = makeDb();
    try {
      const rows = await crossProjectFeed(db, {
        provenanceFilter: "agent",
        limit: 100,
      });
      // task_1 has one agent:planner entry
      expect(rows.length).toBeGreaterThan(0);
      for (const r of rows) {
        expect(r.provenance).toBe("agent");
      }
    } finally {
      db.close();
    }
  });

  it("filters by provenanceFilter='cron'", async () => {
    const db = makeDb();
    try {
      const rows = await crossProjectFeed(db, {
        provenanceFilter: "cron",
        limit: 100,
      });
      expect(rows.length).toBeGreaterThan(0);
      for (const r of rows) {
        expect(r.provenance).toBe("cron");
      }
    } finally {
      db.close();
    }
  });
});

// ---------------------------------------------------------------------------
// No result caching (#335 — the flag-gated TTL cache was deleted)
// ---------------------------------------------------------------------------

describe("crossProjectFeed — no result caching", () => {
  it("reflects a write made between two identical calls, even with the old ORION_CROSS_PROJECT_FEED flag set", async () => {
    process.env.ORION_CROSS_PROJECT_FEED = "1";
    const db = makeDb();
    try {
      const before = await crossProjectFeed(db, { limit: 50 });
      expect(before.find((r) => r.title === "Fresh job")).toBeUndefined();

      db.prepare(
        `INSERT INTO cron_jobs (id, name, project_id, enabled, last_run_at, next_run_at, last_status, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        "cjob_new",
        "Fresh job",
        "proj_alpha",
        1,
        "2026-04-19T13:00:00Z",
        null,
        "ok",
        "user",
      );

      const after = await crossProjectFeed(db, { limit: 50 });
      expect(after.find((r) => r.title === "Fresh job")).toBeDefined();
    } finally {
      db.close();
    }
  });
});

// ---------------------------------------------------------------------------
// Tolerance for missing tables (test envs)
// ---------------------------------------------------------------------------

describe("crossProjectFeed — missing-table tolerance", () => {
  it("returns [] (not throws) when source tables don't exist", async () => {
    const empty = new DatabaseSync(":memory:");
    try {
      const rows = await crossProjectFeed(empty as SqliteDb, { limit: 10 });
      expect(rows).toEqual([]);
    } finally {
      empty.close();
    }
  });
});
