/**
 * tasks/comments.mjs unit tests (IMPL-003).
 *
 * Strategy: spin up an in-memory SQLite DB with the slice of schema needed
 * for para_task_comments (agents + para_tasks + para_task_runs + the
 * comments table including migration 0046 M2's parent_id column).
 *
 * Covers:
 *   • createComment writes a row into para_task_comments
 *   • createComment REJECTS `parent_id` / `parentId` at the API layer
 *     (locked decision #5 — flat comments v1)
 *   • createComment publishes 'comment:created' on the bus
 *   • listComments returns rows in ASC created_at order
 *   • invalid author_type / kind / empty body throw
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "module";
import { mkdtempSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";

const require_ = createRequire(import.meta.url);

import {
  createComment,
  listComments,
  getComment,
} from "../../../../src-tauri/sidecar/tasks/comments.mjs";
import {
  subscribe as busSubscribe,
  _reset as busReset,
} from "../../../../src-tauri/sidecar/events/bus.mjs";

let tempDir: string;
let dbPath: string;
let prevDbPath: string | undefined;

function setupSchema(db: any): void {
  db.exec(`
    CREATE TABLE agents (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      avatar_emoji TEXT,
      source_path TEXT NOT NULL,
      provider TEXT NOT NULL DEFAULT 'claude_sdk',
      model TEXT,
      custom_env TEXT,
      custom_args TEXT,
      mcp_config TEXT,
      max_concurrent_runs INTEGER NOT NULL DEFAULT 1,
      is_archived INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE para_tasks (
      id TEXT PRIMARY KEY,
      title TEXT,
      status TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE conversations (
      id TEXT PRIMARY KEY,
      title TEXT
    );
    CREATE TABLE para_task_runs (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES para_tasks(id) ON DELETE CASCADE,
      agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE RESTRICT,
      conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
      sdk_session_id TEXT,
      work_dir TEXT,
      status TEXT NOT NULL DEFAULT 'queued',
      source TEXT NOT NULL DEFAULT 'manual',
      error TEXT,
      result_json TEXT,
      dispatched_at TEXT,
      started_at TEXT,
      completed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE para_task_comments (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES para_tasks(id) ON DELETE CASCADE,
      author_type TEXT NOT NULL CHECK (author_type IN ('user','agent','system')),
      author_id TEXT,
      body_md TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'comment'
          CHECK (kind IN ('comment','status_change','run_summary','system')),
      task_run_id TEXT REFERENCES para_task_runs(id) ON DELETE SET NULL,
      parent_id TEXT REFERENCES para_task_comments(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    INSERT INTO para_tasks (id, title) VALUES ('task_t1', 'Test task');
  `);
}

function openTestDb(path: string) {
  const { DatabaseSync } = require_("node:sqlite");
  return new DatabaseSync(path);
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "orion-comments-test-"));
  dbPath = join(tempDir, "vault.db");
  const db = openTestDb(dbPath);
  try {
    setupSchema(db);
  } finally {
    db.close();
  }
  prevDbPath = process.env.ORION_DB_PATH;
  process.env.ORION_DB_PATH = dbPath;
  busReset();
});

afterEach(() => {
  if (prevDbPath === undefined) delete process.env.ORION_DB_PATH;
  else process.env.ORION_DB_PATH = prevDbPath;
  busReset();
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

describe("createComment — happy path", () => {
  it("writes a row with default kind='comment'", () => {
    const id = createComment({
      taskId: "task_t1",
      authorType: "user",
      authorId: "alice",
      bodyMd: "hello world",
    });
    expect(id).toMatch(/^cmt_/);

    const rows = listComments("task_t1");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id,
      taskId: "task_t1",
      authorType: "user",
      authorId: "alice",
      bodyMd: "hello world",
      kind: "comment",
      parentId: null, // flat v1 — always null
    });
  });

  it("writes with explicit kind='run_summary' + taskRunId", () => {
    const id = createComment({
      taskId: "task_t1",
      authorType: "system",
      authorId: "system",
      bodyMd: "Run run_x completed",
      kind: "run_summary",
      taskRunId: null as any,
    });
    const row = getComment(id);
    expect(row).toBeTruthy();
    expect(row.kind).toBe("run_summary");
    expect(row.parentId).toBeNull();
  });
});

describe("createComment — flat comments v1 (parent_id rejection)", () => {
  it("throws when parent_id is passed (snake_case)", () => {
    expect(() =>
      createComment({
        taskId: "task_t1",
        authorType: "user",
        authorId: "alice",
        bodyMd: "trying to reply",
        parent_id: "cmt_root",
      } as any),
    ).toThrow(/parent_id not accepted in v1/i);
  });

  it("throws when parentId is passed (camelCase)", () => {
    expect(() =>
      createComment({
        taskId: "task_t1",
        authorType: "user",
        authorId: "alice",
        bodyMd: "trying to reply",
        parentId: "cmt_root",
      } as any),
    ).toThrow(/parent_id not accepted in v1/i);
  });

  it("no row is inserted when the throw fires", () => {
    try {
      createComment({
        taskId: "task_t1",
        authorType: "user",
        bodyMd: "x",
        parentId: "cmt_root",
      } as any);
    } catch {
      /* expected */
    }
    expect(listComments("task_t1")).toHaveLength(0);
  });
});

describe("createComment — publishes 'comment:created'", () => {
  it("fires once per successful insert with the new commentId", () => {
    const events: any[] = [];
    const off = busSubscribe("comment:created", (p: any) => events.push(p));
    try {
      const id = createComment({
        taskId: "task_t1",
        authorType: "user",
        authorId: "alice",
        bodyMd: "hey @planner",
      });
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        commentId: id,
        taskId: "task_t1",
        authorType: "user",
        kind: "comment",
      });
      expect(events[0].bodyMd).toBe("hey @planner");
    } finally {
      off();
    }
  });

  it("does NOT fire when a validation error throws", () => {
    const events: any[] = [];
    const off = busSubscribe("comment:created", (p: any) => events.push(p));
    try {
      try {
        createComment({
          taskId: "task_t1",
          authorType: "invalid" as any,
          bodyMd: "x",
        });
      } catch {
        /* expected */
      }
      expect(events).toHaveLength(0);
    } finally {
      off();
    }
  });
});

describe("listComments — ordering", () => {
  it("returns rows chronologically (ASC by created_at)", async () => {
    const a = createComment({
      taskId: "task_t1",
      authorType: "user",
      authorId: "alice",
      bodyMd: "first",
    });
    // Wait a tick so created_at differs (SQLite resolution is 1s with
    // datetime('now'); we force separation by sleeping > 1000ms).
    await new Promise((r) => setTimeout(r, 1100));
    const b = createComment({
      taskId: "task_t1",
      authorType: "user",
      authorId: "alice",
      bodyMd: "second",
    });
    const rows = listComments("task_t1");
    expect(rows).toHaveLength(2);
    expect(rows[0].id).toBe(a);
    expect(rows[1].id).toBe(b);
  });
});

describe("createComment — validation", () => {
  it("throws on missing taskId", () => {
    expect(() =>
      createComment({
        authorType: "user",
        bodyMd: "x",
      } as any),
    ).toThrow(/taskId/);
  });

  it("throws on invalid authorType", () => {
    expect(() =>
      createComment({
        taskId: "task_t1",
        authorType: "bogus" as any,
        bodyMd: "x",
      }),
    ).toThrow(/invalid authorType/i);
  });

  it("throws on empty bodyMd", () => {
    expect(() =>
      createComment({
        taskId: "task_t1",
        authorType: "user",
        bodyMd: "",
      }),
    ).toThrow(/bodyMd/);
  });

  it("throws on invalid kind", () => {
    expect(() =>
      createComment({
        taskId: "task_t1",
        authorType: "user",
        bodyMd: "x",
        kind: "bogus" as any,
      }),
    ).toThrow(/invalid kind/i);
  });
});
