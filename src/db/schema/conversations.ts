import { sqliteTable, text, integer, index, type AnySQLiteColumn } from 'drizzle-orm/sqlite-core';

/**
 * Conversations table - stores chat session metadata
 * Story 3.3: Create Conversations Table
 */
export const conversations = sqliteTable(
  'conversations',
  {
    // Primary key with prefix format: conv_xxx
    id: text('id').primaryKey(),

    // Display metadata
    title: text('title'),

    // Claude SDK session link (legacy read surface — preserved untouched by
    // migration 0061 for downgrade/forensic safety; new reads/writes use the
    // runtime* columns below)
    sdkSessionId: text('sdk_session_id'),

    // Spec 7 (Task 12, migration 0061): Pi runtime session identity.
    // runtimeSessionId = the REAL Pi session id (JSONL header identity).
    runtimeSessionId: text('runtime_session_id'),
    // 'unknown' | 'legacy' | 'pi' — adaptation 6: a `complete` that carries
    // a runtime session id stamps 'pi', a row with no stamp stays 'unknown'
    // (the first-resume probe classifies), converted legacy conversations
    // become 'legacy'.
    runtimeKind: text('runtime_kind')
      .notNull()
      .default('unknown')
      .$type<'unknown' | 'legacy' | 'pi'>(),
    // The Claude SDK session id captured at conversion time (bridge input).
    legacySdkSessionId: text('legacy_sdk_session_id'),

    // Active request ID for concurrent session tracking (Phase 0)
    activeRequestId: text('active_request_id'),

    // Session type: 'daily', 'project', 'inbox', 'adhoc'
    type: text('type').notNull().$type<'daily' | 'project' | 'inbox' | 'adhoc'>(),

    // Optional project linkage (FK to projects table - created in Epic 4)
    projectId: text('project_id'),

    // Timestamps (ISO format)
    startedAt: text('started_at').notNull(),
    lastMessageAt: text('last_message_at'),

    // Counters
    messageCount: integer('message_count').default(0),

    // Context for compaction (FR-1.8)
    contextSummary: text('context_summary'),

    // Token tracking (Migration 0003)
    totalInputTokens: integer('total_input_tokens').default(0),
    totalOutputTokens: integer('total_output_tokens').default(0),
    totalCostUsd: text('total_cost_usd'), // TEXT for financial precision

    // G6: Fork/merge lineage
    parentConversationId: text('parent_conversation_id').references(
      (): AnySQLiteColumn => conversations.id,
      { onDelete: 'set null' },
    ),

    // --- F-005 Archive (Migration 0051, 2026-05-21) ---

    /**
     * Archive flag (integer boolean: 0 = active, 1 = archived).
     * Dual-table invariant: mirrors `session_index.is_archived`; a session
     * archive write updates BOTH tables transactionally
     * (see docs/architecture/orion-session-tables.md).
     */
    isArchived: integer('is_archived').notNull().default(0),

    /** ISO 8601 timestamp the conversation was archived; NULL when active. */
    archivedAt: text('archived_at'),
  },
  (table) => [
    index('idx_conversations_sdk_session').on(table.sdkSessionId),
    index('idx_conversations_active_request').on(table.activeRequestId),
    index('idx_conversations_type').on(table.type),
    index('idx_conversations_last_message').on(table.lastMessageAt),
    // G6: Fork/merge lineage
    index('idx_conversations_parent').on(table.parentConversationId),
  ],
);

// Type inference exports
export type Conversation = typeof conversations.$inferSelect;
export type NewConversation = typeof conversations.$inferInsert;
