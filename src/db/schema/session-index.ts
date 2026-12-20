import {
  sqliteTable,
  text,
  integer,
  index,
  type AnySQLiteColumn,
} from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";
import { conversations } from "./conversations";

/**
 * Session Index table - fast lookup for session resumption
 * Story 3.5: Create Session Index Table
 *
 * Separated from conversations for NFR-9.2 (index integrity isolation).
 * Enables <1s context restore (NFR-1.4) via optimized recency queries.
 */
export const sessionIndex = sqliteTable(
  "session_index",
  {
    // Primary key
    id: text("id").primaryKey(),

    // Foreign key to conversations
    conversationId: text("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),

    // Session type (denormalized for fast filtering)
    type: text("type")
      .notNull()
      .$type<"daily" | "project" | "inbox" | "adhoc">(),

    // Display name for session selector UI
    displayName: text("display_name").notNull(),

    // Last activity timestamp for recency sorting
    lastActive: text("last_active").notNull(),

    // Active flag (INTEGER as boolean: 0 or 1)
    isActive: integer("is_active").default(1),

    // Session outcome metrics (Phase 3G)
    tasksCompleted: integer("tasks_completed").default(0),
    capturesMade: integer("captures_made").default(0),

    // Session tags for filtering (comma-separated key:value pairs)
    tags: text("tags").default(""),

    // G6: Fork/merge lineage
    parentSessionId: text("parent_session_id").references(
      (): AnySQLiteColumn => sessionIndex.id,
      { onDelete: "set null" },
    ),
    // R3: Transaction ID for concurrent-session disambiguation
    transactionId: text("transaction_id"),

    // --- Multica Backend Port (Migration 0045, 2026-04-22) ---

    /**
     * Runtime provider for this session ('claude_sdk' | 'pi' | 'codex' | 'gemini').
     * Defaults to 'claude_sdk' for existing rows.
     */
    provider: text("provider").notNull().default("claude_sdk"),

    // Note: `para_task_run_id` column was removed in migration 0046.
    // Task-run → session binding is now available via para_task_runs.conversation_id only.

    // --- F-005 Archive (Migration 0051, 2026-05-21) ---

    /**
     * Archive flag (integer boolean: 0 = active, 1 = archived).
     * Orthogonal to `type` — an archived session keeps its original type.
     * Dual-table invariant: mirrors `conversations.is_archived`; a session
     * archive write updates BOTH tables transactionally
     * (see docs/architecture/orion-session-tables.md).
     * Read sites that list sessions for the user filter `is_archived = 0`.
     */
    isArchived: integer("is_archived").notNull().default(0),

    /** ISO 8601 timestamp the session was archived; NULL when active. */
    archivedAt: text("archived_at"),
  },
  (table) => [
    // Primary recency index for session list
    index("idx_session_index_last_active").on(table.lastActive),
    // Index for active session lookup
    index("idx_session_index_active").on(table.isActive, table.lastActive),
    // Index for type filtering
    index("idx_session_index_type").on(table.type),
    // G6: Fork/merge lineage
    index("idx_session_index_parent").on(table.parentSessionId),
    // R3: Transaction ID lookup
    index("idx_session_index_txn").on(table.transactionId),
    // Multica backend port additions (migration 0045)
    index("idx_session_provider").on(table.provider),
    // F-005 Archive (migration 0051) — PARTIAL index on the archived set.
    // The `.where()` clause MUST match the executed SQL in
    // src/db/migrations/0051_archive_columns_up.sql and runner.ts
    // (`...WHERE is_archived = 1`) — only the small archived set is indexed.
    index("idx_session_index_is_archived")
      .on(table.isArchived)
      .where(sql`is_archived = 1`),
  ],
);

// Type inference exports
export type SessionIndex = typeof sessionIndex.$inferSelect;
export type NewSessionIndex = typeof sessionIndex.$inferInsert;
