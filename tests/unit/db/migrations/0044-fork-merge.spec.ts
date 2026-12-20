/**
 * Migration 0044: Fork/Merge Session Lineage (G6)
 * WFS-ccw-orion-integration IMPL-007
 *
 * Tests verify:
 * - up migration adds parent_session_id + transaction_id to session_index
 * - up migration adds parent_conversation_id to conversations
 * - 3 indexes exist after up migration (via PRAGMA index_list)
 * - ON DELETE SET NULL: deleting parent nulls child FK
 * - down migration reverts to pre-0044 column set
 *
 * Uses better-sqlite3 in-memory DB for fast, isolated execution.
 *
 * Test ID Convention: MIG-0044-{SEQ}
 */

import { describe, it, expect, beforeEach } from "vitest";
import Database from "better-sqlite3";
import { readFileSync } from "fs";
import { join } from "path";

// =============================================================================
// Helpers
// =============================================================================

type ColumnInfo = {
  name: string;
  type: string;
  notnull: number;
  dflt_value: string | null;
  pk: number;
};
type IndexInfo = {
  name: string;
  unique: number;
  origin: string;
  partial: number;
};

/** Apply the full baseline schema so ALTER TABLE statements have tables to modify. */
function createBaselineSchema(db: Database.Database): void {
  // conversations must be created before session_index (FK dependency)
  db.exec(`
    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      title TEXT,
      sdk_session_id TEXT,
      active_request_id TEXT,
      type TEXT NOT NULL,
      project_id TEXT,
      started_at TEXT NOT NULL,
      last_message_at TEXT,
      message_count INTEGER DEFAULT 0,
      context_summary TEXT,
      total_input_tokens INTEGER DEFAULT 0,
      total_output_tokens INTEGER DEFAULT 0,
      total_cost_usd TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_conversations_sdk_session ON conversations(sdk_session_id);
    CREATE INDEX IF NOT EXISTS idx_conversations_active_request ON conversations(active_request_id);
    CREATE INDEX IF NOT EXISTS idx_conversations_type ON conversations(type);
    CREATE INDEX IF NOT EXISTS idx_conversations_last_message ON conversations(last_message_at);

    CREATE TABLE IF NOT EXISTS session_index (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      type TEXT NOT NULL,
      display_name TEXT NOT NULL,
      last_active TEXT NOT NULL,
      is_active INTEGER DEFAULT 1,
      tasks_completed INTEGER DEFAULT 0,
      captures_made INTEGER DEFAULT 0,
      tags TEXT DEFAULT '',
      FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_session_index_last_active ON session_index(last_active);
    CREATE INDEX IF NOT EXISTS idx_session_index_active ON session_index(is_active, last_active);
    CREATE INDEX IF NOT EXISTS idx_session_index_type ON session_index(type);

    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
}

/** Strip SQL line comments then split into executable statements. */
function parseSql(sql: string): string[] {
  // Remove line comments first, then split on semicolons
  const stripped = sql
    .split("\n")
    .map((line) => {
      const commentIdx = line.indexOf("--");
      return commentIdx >= 0 ? line.slice(0, commentIdx) : line;
    })
    .join("\n");
  return stripped
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** Apply the up SQL migration file against the database. */
function applyUp(db: Database.Database): void {
  const sql = readFileSync(
    join(process.cwd(), "src/db/migrations/0044_fork_merge_lineage_up.sql"),
    "utf-8",
  );
  for (const stmt of parseSql(sql)) {
    db.exec(stmt);
  }
}

/** Apply the down SQL migration file against the database. */
function applyDown(db: Database.Database): void {
  const sql = readFileSync(
    join(process.cwd(), "src/db/migrations/0044_fork_merge_lineage_down.sql"),
    "utf-8",
  );
  for (const stmt of parseSql(sql)) {
    db.exec(stmt);
  }
}

function getColumns(db: Database.Database, table: string): string[] {
  return (db.pragma(`table_info(${table})`) as ColumnInfo[]).map((r) => r.name);
}

function getIndexNames(db: Database.Database, table: string): string[] {
  return (db.pragma(`index_list(${table})`) as IndexInfo[]).map((r) => r.name);
}

// =============================================================================
// Test Suite
// =============================================================================

describe("Migration 0044: Fork/Merge Session Lineage", () => {
  let db: Database.Database;

  beforeEach(() => {
    db = new Database(":memory:");
    db.pragma("foreign_keys = ON");
    createBaselineSchema(db);
  });

  // ---------------------------------------------------------------------------
  // MIG-0044-001: up migration adds columns to session_index
  // ---------------------------------------------------------------------------

  it("MIG-0044-001: up migration adds parent_session_id to session_index", () => {
    applyUp(db);
    const cols = getColumns(db, "session_index");
    expect(cols).toContain("parent_session_id");
  });

  it("MIG-0044-002: up migration adds transaction_id to session_index", () => {
    applyUp(db);
    const cols = getColumns(db, "session_index");
    expect(cols).toContain("transaction_id");
  });

  // ---------------------------------------------------------------------------
  // MIG-0044-003: up migration adds column to conversations
  // ---------------------------------------------------------------------------

  it("MIG-0044-003: up migration adds parent_conversation_id to conversations", () => {
    applyUp(db);
    const cols = getColumns(db, "conversations");
    expect(cols).toContain("parent_conversation_id");
  });

  // ---------------------------------------------------------------------------
  // MIG-0044-004 – 006: 3 indexes exist after up migration
  // ---------------------------------------------------------------------------

  it("MIG-0044-004: idx_session_index_parent exists after up migration", () => {
    applyUp(db);
    const indexes = getIndexNames(db, "session_index");
    expect(indexes).toContain("idx_session_index_parent");
  });

  it("MIG-0044-005: idx_session_index_txn exists after up migration", () => {
    applyUp(db);
    const indexes = getIndexNames(db, "session_index");
    expect(indexes).toContain("idx_session_index_txn");
  });

  it("MIG-0044-006: idx_conversations_parent exists after up migration", () => {
    applyUp(db);
    const indexes = getIndexNames(db, "conversations");
    expect(indexes).toContain("idx_conversations_parent");
  });

  // ---------------------------------------------------------------------------
  // MIG-0044-007: ON DELETE SET NULL — deleting parent nulls child FK
  // ---------------------------------------------------------------------------

  it("MIG-0044-007: ON DELETE SET NULL nulls parent_session_id when parent deleted", () => {
    applyUp(db);

    // Insert a conversation first (required by session_index FK)
    db.exec(`
      INSERT INTO conversations (id, type, started_at)
      VALUES ('conv-1', 'adhoc', '2026-01-01');
    `);

    // Insert parent session
    db.exec(`
      INSERT INTO session_index (id, conversation_id, type, display_name, last_active)
      VALUES ('parent-1', 'conv-1', 'adhoc', 'Parent', '2026-01-01');
    `);

    // Insert another conversation for child
    db.exec(`
      INSERT INTO conversations (id, type, started_at)
      VALUES ('conv-2', 'adhoc', '2026-01-01');
    `);

    // Insert child session referencing the parent
    db.exec(`
      INSERT INTO session_index (id, conversation_id, type, display_name, last_active, parent_session_id)
      VALUES ('child-1', 'conv-2', 'adhoc', 'Child', '2026-01-01', 'parent-1');
    `);

    // Delete the parent — ON DELETE SET NULL should null the child's FK
    db.exec(`DELETE FROM session_index WHERE id = 'parent-1';`);

    const row = db
      .prepare(
        "SELECT parent_session_id FROM session_index WHERE id = 'child-1'",
      )
      .get() as { parent_session_id: string | null };

    expect(row.parent_session_id).toBeNull();
  });

  // ---------------------------------------------------------------------------
  // MIG-0044-008: down migration reverts session_index columns
  // ---------------------------------------------------------------------------

  it("MIG-0044-008: down migration removes parent_session_id from session_index", () => {
    applyUp(db);
    applyDown(db);
    const cols = getColumns(db, "session_index");
    expect(cols).not.toContain("parent_session_id");
  });

  it("MIG-0044-009: down migration removes transaction_id from session_index", () => {
    applyUp(db);
    applyDown(db);
    const cols = getColumns(db, "session_index");
    expect(cols).not.toContain("transaction_id");
  });

  it("MIG-0044-010: down migration removes parent_conversation_id from conversations", () => {
    applyUp(db);
    applyDown(db);
    const cols = getColumns(db, "conversations");
    expect(cols).not.toContain("parent_conversation_id");
  });

  // ---------------------------------------------------------------------------
  // MIG-0044-011: down migration preserves pre-0044 columns in session_index
  // ---------------------------------------------------------------------------

  it("MIG-0044-011: down migration preserves all pre-0044 session_index columns", () => {
    applyUp(db);
    applyDown(db);
    const cols = getColumns(db, "session_index");
    const expected = [
      "id",
      "conversation_id",
      "type",
      "display_name",
      "last_active",
      "is_active",
      "tasks_completed",
      "captures_made",
      "tags",
    ];
    for (const col of expected) {
      expect(
        cols,
        `expected column '${col}' to survive down migration`,
      ).toContain(col);
    }
  });

  // ---------------------------------------------------------------------------
  // MIG-0044-012: down migration removes the 3 new indexes
  // ---------------------------------------------------------------------------

  it("MIG-0044-012: down migration removes all 3 new indexes", () => {
    applyUp(db);
    applyDown(db);
    expect(getIndexNames(db, "session_index")).not.toContain(
      "idx_session_index_parent",
    );
    expect(getIndexNames(db, "session_index")).not.toContain(
      "idx_session_index_txn",
    );
    expect(getIndexNames(db, "conversations")).not.toContain(
      "idx_conversations_parent",
    );
  });

  // ---------------------------------------------------------------------------
  // MIG-0044-013: original indexes survive down migration
  // ---------------------------------------------------------------------------

  it("MIG-0044-013: original session_index indexes survive down migration", () => {
    applyUp(db);
    applyDown(db);
    const indexes = getIndexNames(db, "session_index");
    expect(indexes).toContain("idx_session_index_last_active");
    expect(indexes).toContain("idx_session_index_active");
    expect(indexes).toContain("idx_session_index_type");
  });
});
