/**
 * Integration: comment → mention parse → mention rows → events (IMPL-003).
 *
 * Posts a comment containing both a user mention (@planner) and an agent
 * mention (@agent:scout). Verifies the bus subscriber:
 *   1. Inserts two `mentions` rows (one user, one agent).
 *   2. Publishes 'mention:created' once per inserted row.
 *   3. Recipient type/id correctly populated (scout → agents.id lookup).
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "module";
import { mkdtempSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";

const require_ = createRequire(import.meta.url);

import {
  subscribe as busSubscribe,
  _reset as busReset,
} from "../../src-tauri/sidecar/events/bus.mjs";
import {
  initDefaultSubscribers,
  _resetSubscribers,
} from "../../src-tauri/sidecar/events/subscribers.mjs";
import { createComment } from "../../src-tauri/sidecar/tasks/comments.mjs";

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
    CREATE TABLE mentions (
      id TEXT PRIMARY KEY,
      source_type TEXT NOT NULL CHECK (source_type IN ('comment','task','run_summary')),
      source_id TEXT NOT NULL,
      mentioned_type TEXT NOT NULL CHECK (mentioned_type IN ('user','agent')),
      mentioned_id TEXT NOT NULL,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    INSERT INTO para_tasks (id, title) VALUES ('task_t1', 'Mention test task');
    INSERT INTO agents (id, name, slug, source_path)
      VALUES ('agent_scout_id', 'Scout', 'scout', 'prompts/agents/scout.md');
  `);
}

function openTestDb(path: string) {
  const { DatabaseSync } = require_("node:sqlite");
  return new DatabaseSync(path);
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "orion-mention-flow-test-"));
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
  _resetSubscribers();
  initDefaultSubscribers();
});

afterEach(() => {
  if (prevDbPath === undefined) delete process.env.ORION_DB_PATH;
  else process.env.ORION_DB_PATH = prevDbPath;
  _resetSubscribers();
  busReset();
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

describe("comment → mention flow", () => {
  it("inserts exactly 2 mentions for '@planner cc @agent:scout'", () => {
    const events: any[] = [];
    const off = busSubscribe("mention:created", (p: any) => events.push(p));
    let commentId = "";
    try {
      commentId = createComment({
        taskId: "task_t1",
        authorType: "user",
        authorId: "alice",
        bodyMd: "please check this @planner cc @agent:scout",
      });
    } finally {
      off();
    }

    // DB shape
    const db = openTestDb(dbPath);
    try {
      const rows = db
        .prepare(
          "SELECT source_type, source_id, mentioned_type, mentioned_id FROM mentions WHERE source_id = ? ORDER BY mentioned_type ASC",
        )
        .all(commentId);
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({
        source_type: "comment",
        source_id: commentId,
        mentioned_type: "agent",
        mentioned_id: "agent_scout_id",
      });
      expect(rows[1]).toMatchObject({
        source_type: "comment",
        source_id: commentId,
        mentioned_type: "user",
        mentioned_id: "planner",
      });
    } finally {
      db.close();
    }

    // Event shape
    expect(events).toHaveLength(2);
    const kinds = events.map((e: any) => e.recipientType).sort();
    expect(kinds).toEqual(["agent", "user"]);
    const byKind = Object.fromEntries(
      events.map((e: any) => [e.recipientType, e]),
    );
    expect(byKind.user).toMatchObject({
      commentId,
      recipientType: "user",
      recipientId: "planner",
    });
    expect(byKind.agent).toMatchObject({
      commentId,
      recipientType: "agent",
      recipientId: "agent_scout_id",
    });
    expect(byKind.user.mentionId).toMatch(/^mnt_/);
    expect(byKind.agent.mentionId).toMatch(/^mnt_/);
  });

  it("skips agent mentions whose slug does not exist", () => {
    const commentId = createComment({
      taskId: "task_t1",
      authorType: "user",
      authorId: "alice",
      bodyMd: "ping @agent:ghost-not-a-real-slug",
    });
    const db = openTestDb(dbPath);
    try {
      const rows = db
        .prepare("SELECT * FROM mentions WHERE source_id = ?")
        .all(commentId);
      // Unknown agent slug → skipped. User-kind still matches on @alice
      // semantics only when the handle is present; here no other mentions.
      expect(rows).toHaveLength(0);
    } finally {
      db.close();
    }
  });

  it("writes zero mentions when body has none", () => {
    const events: any[] = [];
    const off = busSubscribe("mention:created", (p: any) => events.push(p));
    try {
      createComment({
        taskId: "task_t1",
        authorType: "user",
        authorId: "alice",
        bodyMd: "just a status update, no pings",
      });
    } finally {
      off();
    }
    expect(events).toHaveLength(0);
    const db = openTestDb(dbPath);
    try {
      const count = db
        .prepare("SELECT COUNT(*) AS c FROM mentions")
        .get() as any;
      expect(count.c).toBe(0);
    } finally {
      db.close();
    }
  });
});
