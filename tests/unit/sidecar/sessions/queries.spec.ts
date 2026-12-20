/**
 * Unit Tests — sessions/queries.mjs
 *
 * Exercises the pure-data-access layer extracted from cli/commands/session.mjs
 * (IMPL-001) against an in-memory SQLite database seeded from the fixture at
 * `__fixtures__/session-index.sql`.
 *
 * The same module backs the upcoming MCP tools (IMPL-003), so frozen data
 * shapes here protect both surfaces from drift.
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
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

// Module-under-test: dynamic import so it's loaded after the in-memory DB
// is built and so vitest's ESM `.mjs` interop runs cleanly.
const { listSessions, sessionTranscript, sessionSummary, VALID_SESSION_TYPES } =
  await import("../../../../src-tauri/sidecar/sessions/queries.mjs");

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const FIXTURE_SQL = readFileSync(
  join(__dirname, "__fixtures__", "session-index.sql"),
  "utf-8",
);

/** Build an in-memory DB pre-seeded with the fixture. */
function makeSeededDb(): SqliteDb {
  const db = new DatabaseSync(":memory:");
  db.exec(FIXTURE_SQL);
  return db;
}

/** Build an empty DB with only the schema (no fixture data). */
function makeEmptyDb(): SqliteDb {
  const db = new DatabaseSync(":memory:");
  // Re-use just the CREATE TABLE statements from the fixture.
  // Crude but reliable — we slice up to the first INSERT keyword.
  const idx = FIXTURE_SQL.indexOf("INSERT");
  const schemaOnly = idx === -1 ? FIXTURE_SQL : FIXTURE_SQL.slice(0, idx);
  db.exec(schemaOnly);
  return db;
}

// ---------------------------------------------------------------------------
// VALID_SESSION_TYPES
// ---------------------------------------------------------------------------

describe("VALID_SESSION_TYPES", () => {
  it("exports the four canonical session types in stable order", () => {
    expect(VALID_SESSION_TYPES).toEqual(["daily", "project", "inbox", "adhoc"]);
  });
});

// ---------------------------------------------------------------------------
// listSessions
// ---------------------------------------------------------------------------

describe("listSessions", () => {
  let db: SqliteDb;

  beforeAll(() => {
    db = makeSeededDb();
  });

  afterAll(() => {
    db.close();
  });

  it("returns [] when DB has no rows", async () => {
    const empty = makeEmptyDb();
    try {
      const rows = await listSessions(empty);
      expect(rows).toEqual([]);
    } finally {
      empty.close();
    }
  });

  it("returns all 5 active sessions, ordered by lastActive DESC, excluding inactive", async () => {
    const rows = await listSessions(db);
    expect(rows).toHaveLength(5);
    // Newest first
    expect(rows[0].id).toBe("si_1");
    expect(rows[1].id).toBe("si_2");
    expect(rows[2].id).toBe("si_3");
    expect(rows[3].id).toBe("si_4");
    expect(rows[4].id).toBe("si_5");
    // Inactive session must not appear
    expect(rows.find((r) => r.id === "si_inactive")).toBeUndefined();
  });

  it("returns camelCase keys (not snake_case)", async () => {
    const rows = await listSessions(db);
    const first = rows[0];
    expect(first).toHaveProperty("id");
    expect(first).toHaveProperty("conversationId");
    expect(first).toHaveProperty("displayName");
    expect(first).toHaveProperty("title");
    expect(first).toHaveProperty("type");
    expect(first).toHaveProperty("lastActive");
    expect(first).toHaveProperty("messageCount");
    expect(first).toHaveProperty("projectId");
    expect(first).toHaveProperty("startedAt");
    // No raw snake_case leaks
    expect(first).not.toHaveProperty("conversation_id");
    expect(first).not.toHaveProperty("display_name");
    expect(first).not.toHaveProperty("last_active");
    expect(first).not.toHaveProperty("message_count");
    expect(first).not.toHaveProperty("project_id");
    expect(first).not.toHaveProperty("started_at");
  });

  it("coerces missing message_count to 0 and missing project_id/title/started_at to null", async () => {
    const rows = await listSessions(db);
    const empty = rows.find((r) => r.id === "si_3");
    expect(empty).toBeDefined();
    expect(empty!.messageCount).toBe(0);
    expect(empty!.projectId).toBeNull();
    expect(empty!.title).toBeNull();
  });

  it("filters by type=project (returns only si_1 + si_4)", async () => {
    const rows = await listSessions(db, { type: "project" });
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.id).sort()).toEqual(["si_1", "si_4"]);
    for (const r of rows) {
      expect(r.type).toBe("project");
    }
  });

  it("filters by projectId=proj_alpha (returns only si_1)", async () => {
    const rows = await listSessions(db, { projectId: "proj_alpha" });
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe("si_1");
    expect(rows[0].projectId).toBe("proj_alpha");
  });

  it("combines type + projectId filters", async () => {
    const rows = await listSessions(db, {
      type: "project",
      projectId: "proj_beta",
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe("si_4");
  });

  it("respects limit", async () => {
    const rows = await listSessions(db, { limit: 2 });
    expect(rows).toHaveLength(2);
    // Still ordered by lastActive DESC
    expect(rows[0].id).toBe("si_1");
    expect(rows[1].id).toBe("si_2");
  });

  it("uses default limit=50 when not provided", async () => {
    const rows = await listSessions(db);
    // Only 5 active sessions exist — limit is large enough
    expect(rows.length).toBeLessThanOrEqual(50);
    expect(rows).toHaveLength(5);
  });

  it("throws on invalid type (does not exit)", async () => {
    await expect(
      listSessions(db, { type: "bogus" as unknown as string }),
    ).rejects.toThrow(/Invalid session type: bogus/);
  });

  it("error message lists the valid types for surface-specific help", async () => {
    try {
      await listSessions(db, { type: "nope" as unknown as string });
      throw new Error("should have thrown");
    } catch (err) {
      const msg = (err as Error).message;
      for (const t of VALID_SESSION_TYPES) {
        expect(msg).toContain(t);
      }
    }
  });

  it("returns an empty list when projectId filter matches nothing", async () => {
    const rows = await listSessions(db, { projectId: "proj_does_not_exist" });
    expect(rows).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// sessionTranscript
// ---------------------------------------------------------------------------

describe("sessionTranscript", () => {
  let db: SqliteDb;

  beforeAll(() => {
    db = makeSeededDb();
  });

  afterAll(() => {
    db.close();
  });

  it("returns null for an unknown sessionId", async () => {
    const result = await sessionTranscript(db, "si_does_not_exist");
    expect(result).toBeNull();
  });

  it("returns metadata + messages + totalMessages + hasMore + nextOffset", async () => {
    const result = await sessionTranscript(db, "si_1");
    expect(result).not.toBeNull();
    expect(result).toHaveProperty("metadata");
    expect(result).toHaveProperty("messages");
    expect(result).toHaveProperty("totalMessages");
    expect(result).toHaveProperty("hasMore");
    expect(result).toHaveProperty("nextOffset");
  });

  it("returns all 4 messages for si_1 with default opts", async () => {
    const result = await sessionTranscript(db, "si_1");
    expect(result!.messages).toHaveLength(4);
    expect(result!.totalMessages).toBe(4);
    expect(result!.hasMore).toBe(false);
    expect(result!.nextOffset).toBe(4);
  });

  it("orders messages by created_at ASC", async () => {
    const result = await sessionTranscript(db, "si_1");
    const ids = result!.messages.map((m) => m.id);
    expect(ids).toEqual(["m_1_1", "m_1_2", "m_1_3", "m_1_4"]);
  });

  it("scrubs sk-ant- secrets from message content", async () => {
    const result = await sessionTranscript(db, "si_1");
    const first = result!.messages[0];
    expect(first.content).toContain("[REDACTED]");
    expect(first.content).not.toContain("sk-ant-abcdefghij1234567890zzzz");
  });

  it("counts tool_calls correctly (toolCallCount)", async () => {
    const result = await sessionTranscript(db, "si_1");
    const byId = new Map(result!.messages.map((m) => [m.id, m]));
    // m_1_1 (user, no tools) → 0
    expect(byId.get("m_1_1")!.toolCallCount).toBe(0);
    // m_1_2 (assistant w/ Read+Bash) → 2
    expect(byId.get("m_1_2")!.toolCallCount).toBe(2);
    // m_1_4 (assistant w/ Read) → 1
    expect(byId.get("m_1_4")!.toolCallCount).toBe(1);
  });

  it("paginates correctly: offset=1 limit=2 yields msg 2 + 3, hasMore=true", async () => {
    const result = await sessionTranscript(db, "si_1", { offset: 1, limit: 2 });
    expect(result!.messages).toHaveLength(2);
    expect(result!.messages.map((m) => m.id)).toEqual(["m_1_2", "m_1_3"]);
    expect(result!.totalMessages).toBe(4);
    expect(result!.hasMore).toBe(true);
    expect(result!.nextOffset).toBe(3);
  });

  it("returns hasMore=false when offset + limit consume the tail", async () => {
    const result = await sessionTranscript(db, "si_1", {
      offset: 3,
      limit: 100,
    });
    expect(result!.messages).toHaveLength(1);
    expect(result!.messages[0].id).toBe("m_1_4");
    expect(result!.hasMore).toBe(false);
    expect(result!.nextOffset).toBe(4);
  });

  it("returns hasMore=false and empty messages when offset >= totalMessages", async () => {
    const result = await sessionTranscript(db, "si_1", {
      offset: 10,
      limit: 5,
    });
    expect(result!.messages).toHaveLength(0);
    expect(result!.totalMessages).toBe(4);
    expect(result!.hasMore).toBe(false);
    expect(result!.nextOffset).toBe(10);
  });

  it("handles sessions with zero messages (si_3)", async () => {
    const result = await sessionTranscript(db, "si_3");
    expect(result).not.toBeNull();
    expect(result!.messages).toEqual([]);
    expect(result!.totalMessages).toBe(0);
    expect(result!.hasMore).toBe(false);
    expect(result!.nextOffset).toBe(0);
  });

  it("returns metadata in camelCase shape", async () => {
    const result = await sessionTranscript(db, "si_1");
    const meta = result!.metadata as Record<string, unknown>;
    expect(meta).toHaveProperty("id", "si_1");
    expect(meta).toHaveProperty("displayName", "Alpha Project Session");
    expect(meta).toHaveProperty("title", "Alpha Work");
    expect(meta).toHaveProperty("type", "project");
    expect(meta).toHaveProperty("lastActive");
    expect(meta).toHaveProperty("projectId", "proj_alpha");
    expect(meta).toHaveProperty("conversationId", "conv_1");
    expect(meta).toHaveProperty("startedAt");
    // Snake case must not leak
    expect(meta).not.toHaveProperty("display_name");
    expect(meta).not.toHaveProperty("last_active");
    expect(meta).not.toHaveProperty("project_id");
    expect(meta).not.toHaveProperty("conversation_id");
    expect(meta).not.toHaveProperty("started_at");
  });
});

// ---------------------------------------------------------------------------
// sessionSummary
// ---------------------------------------------------------------------------

describe("sessionSummary", () => {
  let db: SqliteDb;

  beforeAll(() => {
    db = makeSeededDb();
  });

  afterAll(() => {
    db.close();
  });

  it("returns null for an unknown sessionId", async () => {
    const result = await sessionSummary(db, "si_does_not_exist");
    expect(result).toBeNull();
  });

  it("returns metadata + first/last user messages + role counts + topToolNames", async () => {
    const result = await sessionSummary(db, "si_1");
    expect(result).not.toBeNull();
    expect(result).toHaveProperty("metadata");
    expect(result).toHaveProperty("firstUserMessage");
    expect(result).toHaveProperty("lastUserMessage");
    expect(result).toHaveProperty("messageCount");
    expect(result).toHaveProperty("userMessageCount");
    expect(result).toHaveProperty("assistantMessageCount");
    expect(result).toHaveProperty("topToolNames");
  });

  it("counts user vs assistant messages correctly for si_1", async () => {
    const result = await sessionSummary(db, "si_1");
    expect(result!.userMessageCount).toBe(2);
    expect(result!.assistantMessageCount).toBe(2);
    expect(result!.messageCount).toBe(4);
  });

  it("scrubs sk-ant- secrets from firstUserMessage", async () => {
    const result = await sessionSummary(db, "si_1");
    expect(result!.firstUserMessage).toContain("[REDACTED]");
    expect(result!.firstUserMessage).not.toContain(
      "sk-ant-abcdefghij1234567890zzzz",
    );
  });

  it("returns the most-recent user message in lastUserMessage", async () => {
    const result = await sessionSummary(db, "si_1");
    expect(result!.lastUserMessage).toBe("Also can you look at b.ts?");
  });

  it("aggregates tool names with frequency-suffixed labels", async () => {
    const result = await sessionSummary(db, "si_1");
    // si_1 has Read x2 (from m_1_2 + m_1_4) and Bash x1 (from m_1_2)
    expect(result!.topToolNames).toHaveLength(2);
    // Most-frequent first
    expect(result!.topToolNames[0]).toBe("Read (2x)");
    expect(result!.topToolNames[1]).toBe("Bash (1x)");
  });

  it("returns empty topToolNames for sessions with no tool calls (si_4)", async () => {
    const result = await sessionSummary(db, "si_4");
    expect(result!.topToolNames).toEqual([]);
    expect(result!.userMessageCount).toBe(2);
    expect(result!.assistantMessageCount).toBe(1);
  });

  it("handles sessions with zero messages (si_3)", async () => {
    const result = await sessionSummary(db, "si_3");
    expect(result).not.toBeNull();
    expect(result!.firstUserMessage).toBeNull();
    expect(result!.lastUserMessage).toBeNull();
    expect(result!.messageCount).toBe(0);
    expect(result!.userMessageCount).toBe(0);
    expect(result!.assistantMessageCount).toBe(0);
    expect(result!.topToolNames).toEqual([]);
  });

  it("handles user-only sessions (si_5: 1 user, 0 assistant)", async () => {
    const result = await sessionSummary(db, "si_5");
    expect(result!.userMessageCount).toBe(1);
    expect(result!.assistantMessageCount).toBe(0);
    expect(result!.messageCount).toBe(1);
    expect(result!.firstUserMessage).toBe("Triage this");
    expect(result!.lastUserMessage).toBe("Triage this");
    expect(result!.topToolNames).toEqual([]);
  });

  it("returns metadata in camelCase shape", async () => {
    const result = await sessionSummary(db, "si_4");
    const meta = result!.metadata as Record<string, unknown>;
    expect(meta).toHaveProperty("id", "si_4");
    expect(meta).toHaveProperty("displayName", "Beta Project Session");
    expect(meta).toHaveProperty("type", "project");
    expect(meta).toHaveProperty("projectId", "proj_beta");
    // snake_case must not leak
    expect(meta).not.toHaveProperty("display_name");
    expect(meta).not.toHaveProperty("project_id");
  });

  it("caps topToolNames at 10 entries", async () => {
    // Build a focused fixture with 11 distinct tools in one assistant message
    const focused = new DatabaseSync(":memory:");
    try {
      const idx = FIXTURE_SQL.indexOf("INSERT");
      const schemaOnly = idx === -1 ? FIXTURE_SQL : FIXTURE_SQL.slice(0, idx);
      focused.exec(schemaOnly);

      focused.exec(`
        INSERT INTO session_index VALUES
          ('si_many', 'conv_many', 'adhoc', 'Many Tools', '2026-04-19T11:00:00Z', 1, 0, 0);
        INSERT INTO conversations VALUES
          ('conv_many', NULL, NULL, NULL, 'adhoc', NULL,
           '2026-04-19T11:00:00Z', '2026-04-19T11:01:00Z', 1, NULL, 0, 0, '0.00');
      `);

      const tools = Array.from({ length: 11 }, (_, i) => ({
        name: `tool_${i}`,
      }));
      const insertMsg = focused.prepare(
        `INSERT INTO messages VALUES
          ('m_many_1', 'conv_many', 'assistant', 'using tools',
           ?, NULL, '2026-04-19T11:00:30Z', NULL, 0, 0, 0, 0, 0.0, 0, NULL, NULL)`,
      );
      insertMsg.run(JSON.stringify(tools));

      const result = await sessionSummary(focused, "si_many");
      expect(result!.topToolNames).toHaveLength(10);
      // Each entry uses "(1x)" since each tool was called once
      for (const entry of result!.topToolNames) {
        expect(entry).toMatch(/^tool_\d+ \(1x\)$/);
      }
    } finally {
      focused.close();
    }
  });

  it("skips malformed tool_calls JSON without throwing", async () => {
    const focused = new DatabaseSync(":memory:");
    try {
      const idx = FIXTURE_SQL.indexOf("INSERT");
      const schemaOnly = idx === -1 ? FIXTURE_SQL : FIXTURE_SQL.slice(0, idx);
      focused.exec(schemaOnly);

      focused.exec(`
        INSERT INTO session_index VALUES
          ('si_bad', 'conv_bad', 'adhoc', 'Bad JSON', '2026-04-19T11:00:00Z', 1, 0, 0);
        INSERT INTO conversations VALUES
          ('conv_bad', NULL, NULL, NULL, 'adhoc', NULL,
           '2026-04-19T11:00:00Z', '2026-04-19T11:01:00Z', 1, NULL, 0, 0, '0.00');
        INSERT INTO messages VALUES
          ('m_bad_1', 'conv_bad', 'assistant', 'broken tool calls',
           '{not-valid-json', NULL, '2026-04-19T11:00:30Z', NULL, 0, 0, 0, 0, 0.0, 0, NULL, NULL);
      `);

      const result = await sessionSummary(focused, "si_bad");
      expect(result).not.toBeNull();
      expect(result!.topToolNames).toEqual([]);
    } finally {
      focused.close();
    }
  });
});
