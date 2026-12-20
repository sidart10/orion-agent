/**
 * Integration: cross_project_feed MCP tool (IMPL-012)
 * ============================================================================
 * Closes the feed arm of PLAN-command-center-session-tools.md by exercising
 * the full chain that surfaces a unified, provenance-tagged activity timeline:
 *
 *   1. Orion calls mcp__orion__cross_project_feed
 *   2. Tool resolves scope: explicit projectIds > scope='global' > caller registry
 *   3. Calls queries.crossProjectFeed (IMPL-011) with normalized opts
 *   4. crossProjectFeed UNIONs para_tasks.activity[], session_index, cron_jobs
 *   5. Returns envelope { rows, count, scopeApplied, [noCallerContext] }
 *
 * Tests:
 *   (a) scope='current' + caller registry entry with projectId='p1' → only p1 rows
 *   (b) scope='global' → all 3 projects' rows
 *   (c) provenanceFilter='user' → only user-provenance rows
 *   (d) sinceTs filter → only rows whose `at` >= sinceTs
 *   (e) Pagination: {limit:5} then {beforeTs:<lastRow.at>} produces no overlap
 *
 * (Perf benchmark deferred per IMPL-011 summary — would need 100×50×1000 fixture
 * and would not add coverage beyond the unit tests.)
 *
 * Owner: PLAN-command-center-session-tools.md / IMPL-012
 */

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { createRequire } from "module";

// ---------------------------------------------------------------------------
// In-memory SQLite — schema covers the 5 tables crossProjectFeed reads from
// ---------------------------------------------------------------------------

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

// Single in-memory DB shared across all openDb() calls in a test run.
// Each openDb() invocation gets the SAME instance — the MCP tool opens its
// own connection, runs the query, then closes in finally. Re-using one DB
// per test keeps fixture state coherent across multiple tool invocations
// (e.g. the pagination test does two calls and then asserts on shared state).
let sharedDb: SqliteDb | null = null;

function makeFreshDb(): SqliteDb {
  const db = new DatabaseSync(":memory:");
  // Mirrors the schema used by tests/unit/sidecar/sessions/feed.spec.ts. We
  // intentionally use the same column shape so what passes there will also
  // pass here through the MCP envelope — guarding against drift between the
  // unit and integration layers.
  db.exec(`
    CREATE TABLE para_projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      status TEXT,
      priority TEXT,
      path TEXT
    );

    CREATE TABLE para_tasks (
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

    CREATE TABLE conversations (
      id TEXT PRIMARY KEY,
      title TEXT,
      type TEXT,
      project_id TEXT,
      started_at TEXT,
      last_message_at TEXT,
      message_count INTEGER DEFAULT 0
    );

    CREATE TABLE session_index (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      type TEXT NOT NULL,
      display_name TEXT NOT NULL,
      last_active TEXT NOT NULL,
      is_active INTEGER DEFAULT 1
    );

    CREATE TABLE cron_jobs (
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
  `);
  return db;
}

// Mock cli/db so the MCP tool's openDb() always hits our shared in-memory DB.
// close() is a no-op so consecutive openDb()/close() cycles in the same test
// still see live data — the shared DB is closed in afterEach.
vi.mock("../../../src-tauri/sidecar/cli/db.mjs", () => ({
  openDb: () => {
    if (!sharedDb) sharedDb = makeFreshDb();
    const real = sharedDb!;
    return {
      exec: (sql: string) => real.exec(sql),
      prepare: (sql: string) => real.prepare(sql),
      close: () => {
        // no-op; afterEach owns sharedDb teardown
      },
    };
  },
}));

// ---------------------------------------------------------------------------
// Langfuse stub — cross_project_feed doesn't open spans, but the module
// transitively imports langfuse-helpers which lazy-loads the init module.
// Stubbing keeps the import graph clean even if no spans are produced.
// ---------------------------------------------------------------------------

vi.mock("../../../src-tauri/sidecar/observability/langfuse-init.mjs", () => ({
  startObservation: vi.fn(),
  startActiveObservation: vi.fn(),
  propagateAttributes: vi.fn(),
  getActiveTraceId: vi.fn(() => "trace-test"),
  isLangfuseEnabled: () => false,
  getLangfuseProcessor: () => null,
  getLangfuseClient: () => null,
  getLangfuseSampleRate: () => 1.0,
  getLangfuseFlushConfig: () => ({ batchSize: 10, intervalMs: 30000 }),
}));

process.env.LANGFUSE_PUBLIC_KEY = process.env.LANGFUSE_PUBLIC_KEY || "test-pub";
process.env.LANGFUSE_SECRET_KEY = process.env.LANGFUSE_SECRET_KEY || "test-sec";

// Enable the registry singleton so scope='current' inference can succeed.
// Without this, getRegistry() returns the no-op shim and .get() always
// returns null — the tool would then fall back to noCallerContext=true and
// the (a) test would not exercise the real inference path.
process.env.ORION_ACTIVE_SESSIONS_REGISTRY = "1";

// ---------------------------------------------------------------------------
// MCP server DI shim — captures handlers by tool name (mirrors spawn-session)
// ---------------------------------------------------------------------------

interface CapturedTool {
  name: string;
  description: string;
  schema: { parse?: (input: unknown) => unknown };
  handler: (input: unknown) => Promise<{
    content: Array<{ type: string; text: string }>;
    isError?: boolean;
  }>;
  annotations?: Record<string, unknown>;
}

interface CapturedServer {
  name: string;
  version: string;
  tools: CapturedTool[];
}

async function loadOrionServer(
  opts: {
    callerId?: string;
  } = {},
): Promise<CapturedServer> {
  const { createMemoryMcpServer } =
    await import("../../../src-tauri/sidecar/memory/tools.mjs");

  const callerId = opts.callerId ?? "conv-caller";

  const server = createMemoryMcpServer({
    log: vi.fn(),
    tool: (
      name: string,
      description: string,
      schema: { parse?: (input: unknown) => unknown },
      handler: CapturedTool["handler"],
      options?: { annotations?: Record<string, unknown> },
    ) => ({
      name,
      description,
      schema,
      handler,
      annotations: options?.annotations,
    }),
    createSdkMcpServer: (config: CapturedServer) => config,
    invoke: vi.fn(),
    emit: vi.fn(),
    getRequestId: () => "req-test",
    getConversationId: () => callerId,
    sessionType: "chat",
    spawnDepth: 0,
    allowSpawn: false, // not exercised here — feed tool is unconditional
  }) as unknown as CapturedServer;

  return server;
}

function findTool(server: CapturedServer, name: string): CapturedTool {
  const t = server.tools.find((x) => x.name === name);
  if (!t) {
    throw new Error(
      `Tool '${name}' not registered. Registered: ${server.tools
        .map((x) => x.name)
        .join(", ")}`,
    );
  }
  return t;
}

// ---------------------------------------------------------------------------
// Fixture seeder — 3 projects × tasks/sessions/cron with varied timestamps
// ---------------------------------------------------------------------------

/**
 * Anchor "now" at module load so individual fixture rows can reference
 * `NOW - N*MIN` and the (d) sinceTs test can choose a window that bisects
 * the activity log deterministically.
 */
const NOW = Date.now();
const MIN = 60_000;

function isoMinutesAgo(mins: number): string {
  return new Date(NOW - mins * MIN).toISOString();
}

/**
 * Seed 3 projects (p1/p2/p3) × ~5 task activity entries each + ~3 sessions
 * total + ~2 cron jobs. Activity entries are spread across `NOW - 5min`
 * through `NOW - 240min` so sinceTs / pagination tests have enough material
 * to bisect.
 */
function seedFixture(db: SqliteDb): void {
  // Projects
  for (const p of [
    { id: "p1", name: "Alpha" },
    { id: "p2", name: "Beta" },
    { id: "p3", name: "Gamma" },
  ]) {
    db.prepare(
      `INSERT INTO para_projects (id, name, status, priority, path) VALUES (?, ?, ?, ?, ?)`,
    ).run(p.id, p.name, "active", "high", `/v/Projects/${p.name}`);
  }

  // ── para_tasks with activity[] entries ────────────────────────────────
  // p1: 2 tasks. Task A has 3 entries (user / agent / cron), Task B has 2
  //     entries (user / agent). All entries fall within NOW-30min..NOW-5min
  //     so they pass the sinceTs=NOW-30min cutoff in the (d) test.
  const p1TaskA = JSON.stringify([
    { at: isoMinutesAgo(25), action: "created", by: "user" },
    { at: isoMinutesAgo(15), action: "edited", by: "agent:planner" },
    { at: isoMinutesAgo(5), action: "closed", by: "cron" },
  ]);
  db.prepare(
    `INSERT INTO para_tasks (id, title, status, project_id, source_path, created_at, updated_at, activity) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    "p1_taskA",
    "Ship feature",
    "done",
    "p1",
    "/v/Projects/Alpha",
    isoMinutesAgo(25),
    isoMinutesAgo(5),
    p1TaskA,
  );

  const p1TaskB = JSON.stringify([
    { at: isoMinutesAgo(20), action: "created", by: "user" },
    { at: isoMinutesAgo(10), action: "noted", by: "agent" },
  ]);
  db.prepare(
    `INSERT INTO para_tasks (id, title, status, project_id, source_path, created_at, updated_at, activity) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    "p1_taskB",
    "Review draft",
    "doing",
    "p1",
    "/v/Projects/Alpha",
    isoMinutesAgo(20),
    isoMinutesAgo(10),
    p1TaskB,
  );

  // p2: 1 task with old activity (NOW-180min and NOW-120min) — will be
  // EXCLUDED by sinceTs=NOW-30min in test (d) but visible in scope tests.
  const p2TaskA = JSON.stringify([
    { at: isoMinutesAgo(180), action: "created", by: "user" },
    { at: isoMinutesAgo(120), action: "closed", by: "cron" },
  ]);
  db.prepare(
    `INSERT INTO para_tasks (id, title, status, project_id, source_path, created_at, updated_at, activity) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    "p2_taskA",
    "Old task",
    "done",
    "p2",
    "/v/Projects/Beta",
    isoMinutesAgo(180),
    isoMinutesAgo(120),
    p2TaskA,
  );

  // p3: 1 task with mixed-age activity to add cross-project material.
  const p3TaskA = JSON.stringify([
    { at: isoMinutesAgo(45), action: "created", by: "user" },
    { at: isoMinutesAgo(8), action: "edited", by: "agent:writer" },
  ]);
  db.prepare(
    `INSERT INTO para_tasks (id, title, status, project_id, source_path, created_at, updated_at, activity) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    "p3_taskA",
    "Plan launch",
    "doing",
    "p3",
    "/v/Projects/Gamma",
    isoMinutesAgo(45),
    isoMinutesAgo(8),
    p3TaskA,
  );

  // ── conversations + session_index (3 sessions, all 'user' provenance) ─
  // p1: 1 session, recent. p2: 1 session, slightly older. p3: 1 session.
  for (const s of [
    {
      conv: "conv_p1",
      sidx: "si_p1",
      title: "Alpha review",
      type: "project",
      proj: "p1",
      lastActiveMin: 12,
    },
    {
      conv: "conv_p2",
      sidx: "si_p2",
      title: "Beta planning",
      type: "project",
      proj: "p2",
      lastActiveMin: 60,
    },
    {
      conv: "conv_p3",
      sidx: "si_p3",
      title: "Gamma sync",
      type: "project",
      proj: "p3",
      lastActiveMin: 7,
    },
  ]) {
    db.prepare(
      `INSERT INTO conversations (id, title, type, project_id, started_at, last_message_at, message_count) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      s.conv,
      s.title,
      s.type,
      s.proj,
      isoMinutesAgo(s.lastActiveMin + 30),
      isoMinutesAgo(s.lastActiveMin),
      4,
    );
    db.prepare(
      `INSERT INTO session_index (id, conversation_id, type, display_name, last_active, is_active) VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(s.sidx, s.conv, s.type, s.title, isoMinutesAgo(s.lastActiveMin), 1);
  }

  // ── cron_jobs: 1 enabled per project p1 + p2 (= 2 total) ──────────────
  db.prepare(
    `INSERT INTO cron_jobs (id, name, project_id, enabled, last_run_at, next_run_at, last_status, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    "cron_p1",
    "p1 daily digest",
    "p1",
    1,
    isoMinutesAgo(3),
    isoMinutesAgo(-60), // 60 min in the future
    "ok",
    "user",
  );
  db.prepare(
    `INSERT INTO cron_jobs (id, name, project_id, enabled, last_run_at, next_run_at, last_status, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    "cron_p2",
    "p2 enrich",
    "p2",
    1,
    isoMinutesAgo(150),
    isoMinutesAgo(-90),
    "ok",
    "user",
  );
}

// ---------------------------------------------------------------------------
// Setup / teardown
// ---------------------------------------------------------------------------

beforeAll(() => {
  // No-op — module-scoped mocks already in effect.
});

afterAll(() => {
  // No-op — vitest tears down workers per file.
});

beforeEach(async () => {
  sharedDb = null; // forces makeFreshDb() on next openDb()
  // Ensure registry is clean between tests.
  const { __resetRegistryForTests } =
    await import("../../../src-tauri/sidecar/sessions/registry.mjs");
  __resetRegistryForTests();
});

afterEach(async () => {
  if (sharedDb) {
    try {
      sharedDb.close();
    } catch {
      /* ignore */
    }
    sharedDb = null;
  }
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface FeedRow {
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
}

interface FeedEnvelope {
  rows: FeedRow[];
  count: number;
  scopeApplied: { projectIds?: string[]; all?: boolean };
  noCallerContext?: boolean;
  diagnostic?: string;
  inferredFromCallerId?: string;
}

function parseEnvelope(result: {
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
}): FeedEnvelope {
  expect(result.isError).toBeUndefined();
  expect(result.content).toHaveLength(1);
  expect(result.content[0].type).toBe("text");
  return JSON.parse(result.content[0].text) as FeedEnvelope;
}

/**
 * Force the shared DB to exist + seed it. The MCP tool will reuse this same
 * instance via the openDb() mock above.
 */
function primeFixture(): SqliteDb {
  if (!sharedDb) sharedDb = makeFreshDb();
  seedFixture(sharedDb);
  return sharedDb;
}

// ===========================================================================
// (a) scope='current' + caller registry entry → only that project's rows
// ===========================================================================

describe("cross_project_feed — scope='current' inference from registry", () => {
  it("returns ONLY rows for the caller's projectId when registry has an entry", async () => {
    primeFixture();

    // Pre-register the caller WITH projectId='p1'. The tool's scope-current
    // path will look this entry up via getRegistry().get(callerId).
    const { getRegistry } =
      await import("../../../src-tauri/sidecar/sessions/registry.mjs");
    const registry = getRegistry();
    registry.upsert({
      sessionId: "conv-caller",
      conversationId: "conv-caller",
      agentId: "orion",
      projectId: "p1",
      state: "running",
      startedAt: Date.now(),
      lastMessageAt: Date.now(),
      currentTool: null,
      messageCount: 0,
      spawnDepth: 0,
      parentSessionId: null,
    });

    const server = await loadOrionServer({ callerId: "conv-caller" });
    const tool = findTool(server, "cross_project_feed");

    const result = await tool.handler({ scope: "current", limit: 100 });
    const envelope = parseEnvelope(result);

    // Scope diagnostics: we DID infer from the caller, so noCallerContext
    // must NOT be set, and scopeApplied must show projectIds=['p1'].
    expect(envelope.noCallerContext).toBeUndefined();
    expect(envelope.inferredFromCallerId).toBe("conv-caller");
    expect(envelope.scopeApplied).toEqual({ projectIds: ["p1"] });

    // Every row's projectId must be 'p1' (no p2/p3 leakage).
    expect(envelope.rows.length).toBeGreaterThan(0);
    for (const row of envelope.rows) {
      expect(row.projectId).toBe("p1");
    }

    // Sanity: we should see all 3 sources for p1 (taskA + taskB activity
    // entries, the p1 session, and the p1 cron).
    const sources = new Set(envelope.rows.map((r) => r.source));
    expect(sources.has("task")).toBe(true);
    expect(sources.has("session")).toBe(true);
    expect(sources.has("cron")).toBe(true);
  });
});

// ===========================================================================
// (b) scope='global' → all 3 projects' rows
// ===========================================================================

describe("cross_project_feed — scope='global'", () => {
  it("returns rows from ALL projects when scope='global' is passed", async () => {
    primeFixture();

    const server = await loadOrionServer({ callerId: "conv-caller" });
    const tool = findTool(server, "cross_project_feed");

    const result = await tool.handler({ scope: "global", limit: 100 });
    const envelope = parseEnvelope(result);

    // scope='global' means projectIds is undefined → scopeApplied={ all: true }.
    expect(envelope.scopeApplied).toEqual({ all: true });
    expect(envelope.noCallerContext).toBeUndefined();

    const projectIdsSeen = new Set(
      envelope.rows.map((r) => r.projectId).filter((x) => x != null),
    );
    expect(projectIdsSeen.has("p1")).toBe(true);
    expect(projectIdsSeen.has("p2")).toBe(true);
    expect(projectIdsSeen.has("p3")).toBe(true);
  });
});

// ===========================================================================
// (c) provenanceFilter='user' → only user-provenance rows
// ===========================================================================

describe("cross_project_feed — provenanceFilter='user'", () => {
  it("returns ONLY rows where provenance='user'", async () => {
    primeFixture();

    const server = await loadOrionServer({ callerId: "conv-caller" });
    const tool = findTool(server, "cross_project_feed");

    const result = await tool.handler({
      scope: "global",
      provenanceFilter: "user",
      limit: 100,
    });
    const envelope = parseEnvelope(result);

    expect(envelope.rows.length).toBeGreaterThan(0);
    for (const row of envelope.rows) {
      expect(row.provenance).toBe("user");
    }

    // Sanity: we know the fixture has agent + cron provenance rows that
    // would have shown up without the filter — confirm by running again
    // without the filter and checking that the unfiltered count is greater.
    const unfiltered = await tool.handler({ scope: "global", limit: 100 });
    const unfilteredEnv = parseEnvelope(unfiltered);
    expect(unfilteredEnv.rows.length).toBeGreaterThan(envelope.rows.length);
  });
});

// ===========================================================================
// (d) sinceTs filter → only recent rows return
// ===========================================================================

describe("cross_project_feed — sinceTs filter", () => {
  it("excludes rows older than sinceTs (~30 minutes ago)", async () => {
    primeFixture();

    const server = await loadOrionServer({ callerId: "conv-caller" });
    const tool = findTool(server, "cross_project_feed");

    const sinceTs = NOW - 30 * MIN; // 30 minutes ago
    const result = await tool.handler({
      scope: "global",
      sinceTs,
      limit: 100,
    });
    const envelope = parseEnvelope(result);

    // Every row's `at` must be >= sinceTs (filter is inclusive on lower bound).
    expect(envelope.rows.length).toBeGreaterThan(0);
    for (const row of envelope.rows) {
      expect(row.at).toBeGreaterThanOrEqual(sinceTs);
    }

    // The fixture's p2_taskA has activity entries at NOW-180min and NOW-120min.
    // Both must be excluded.
    const p2TaskRows = envelope.rows.filter(
      (r) => r.source === "task" && r.taskId === "p2_taskA",
    );
    expect(p2TaskRows).toHaveLength(0);

    // p2's cron last_run_at is NOW-150min — also excluded.
    const p2CronRows = envelope.rows.filter(
      (r) => r.source === "cron" && r.projectId === "p2",
    );
    expect(p2CronRows).toHaveLength(0);

    // p1's recent activity (NOW-25min..NOW-5min) MUST be present.
    const p1TaskRows = envelope.rows.filter(
      (r) => r.source === "task" && r.projectId === "p1",
    );
    expect(p1TaskRows.length).toBeGreaterThan(0);
  });
});

// ===========================================================================
// (e) Pagination: {limit:5} then {beforeTs:<lastRow.at>} → no overlap
// ===========================================================================

describe("cross_project_feed — pagination via beforeTs cursor", () => {
  it("second page (beforeTs=lastRow.at) returns no rows from the first page", async () => {
    primeFixture();

    const server = await loadOrionServer({ callerId: "conv-caller" });
    const tool = findTool(server, "cross_project_feed");

    // Page 1: top 5 newest rows across all projects.
    const r1 = await tool.handler({ scope: "global", limit: 5 });
    const env1 = parseEnvelope(r1);
    expect(env1.rows).toHaveLength(5);

    // Sort desc is enforced by the underlying query — verify and grab cursor.
    for (let i = 1; i < env1.rows.length; i++) {
      expect(env1.rows[i].at).toBeLessThanOrEqual(env1.rows[i - 1].at);
    }
    const lastTs = env1.rows[env1.rows.length - 1].at;

    // Page 2: rows strictly OLDER than lastTs (filter is `r.at < beforeTs`).
    const r2 = await tool.handler({
      scope: "global",
      limit: 5,
      beforeTs: lastTs,
    });
    const env2 = parseEnvelope(r2);

    // Identity-based overlap check. The feed rows have a deterministic
    // identity tuple (source, taskId|sessionId|null, at). Build a Set of
    // page-1 identities and assert page-2 has zero collisions.
    function identity(r: FeedRow): string {
      return `${r.source}::${r.taskId ?? r.sessionId ?? ""}::${r.at}`;
    }
    const page1Ids = new Set(env1.rows.map(identity));
    for (const r of env2.rows) {
      expect(page1Ids.has(identity(r))).toBe(false);
      // Also: every page-2 row must satisfy the cursor predicate.
      expect(r.at).toBeLessThan(lastTs);
    }
  });
});
