/**
 * Bot Pairings & Sessions Database Schema (Drizzle ORM)
 *
 * Defines SQLite tables for messaging bot integrations:
 * - bot_pairings: Paired platform users (Telegram/Discord) with pairing lifecycle
 * - bot_sessions: Conversation sessions between paired users and Orion
 */
import { sqliteTable, text, integer, index } from 'drizzle-orm/sqlite-core';

// =============================================================================
// Bot Pairings Table
// =============================================================================

/**
 * Bot pairings table - tracks platform users paired to this Orion instance.
 *
 * Lifecycle: pending (code generated) → active (code confirmed) → revoked
 */
export const botPairings = sqliteTable(
  'bot_pairings',
  {
    // Primary key with prefix format: bpair_xxx
    id: text('id').primaryKey(),

    // Platform identifier: 'telegram' | 'discord'
    platform: text('platform').notNull(),

    // Platform-specific user ID
    platformUserId: text('platform_user_id').notNull(),

    // Platform username (display name, may be null)
    platformUsername: text('platform_username'),

    // Platform chat/channel ID where pairing was initiated
    platformChatId: text('platform_chat_id').notNull(),

    // 6-character pairing code (null after confirmation)
    pairingCode: text('pairing_code'),

    // When the pairing code expires (ISO datetime, null after confirmation)
    codeExpiresAt: text('code_expires_at'),

    // Pairing status: pending, active, revoked
    status: text('status').notNull().default('pending'),

    // Timestamps (ISO format)
    createdAt: text('created_at').notNull(),
    confirmedAt: text('confirmed_at'),
  },
  (table) => [
    index('idx_bot_pairings_platform_user').on(table.platform, table.platformUserId),
    index('idx_bot_pairings_status').on(table.status),
    index('idx_bot_pairings_code').on(table.pairingCode),
  ]
);

// Type inference exports (Db prefix to avoid collision with IPC BotPairing)
export type DbBotPairing = typeof botPairings.$inferSelect;
export type DbNewBotPairing = typeof botPairings.$inferInsert;

// =============================================================================
// Bot Sessions Table
// =============================================================================

/**
 * Bot sessions table - tracks conversation sessions for paired users.
 *
 * Each session maps a bot conversation to an SDK conversationId.
 * A user can have multiple sessions (e.g., after /new command).
 */
export const botSessions = sqliteTable(
  'bot_sessions',
  {
    // Primary key
    id: text('id').primaryKey(),

    // FK to bot_pairings (weak reference)
    pairingId: text('pairing_id').notNull(),

    // Platform identifier: 'telegram' | 'discord'
    platform: text('platform').notNull(),

    // Platform chat/channel ID
    platformChatId: text('platform_chat_id').notNull(),

    // SDK conversation ID used for this session
    conversationId: text('conversation_id').notNull(),

    // SDK session ID (set after first query completes)
    sdkSessionId: text('sdk_session_id'),

    // Number of messages exchanged in this session
    messageCount: integer('message_count').notNull().default(0),

    // Last message timestamp (ISO datetime)
    lastMessageAt: text('last_message_at'),

    // Timestamp (ISO format)
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_bot_sessions_pairing').on(table.pairingId),
    index('idx_bot_sessions_platform_chat').on(table.platform, table.platformChatId),
    index('idx_bot_sessions_conversation').on(table.conversationId),
  ]
);

// Type inference exports (Db prefix to avoid collision with IPC types)
export type DbBotSession = typeof botSessions.$inferSelect;
export type DbNewBotSession = typeof botSessions.$inferInsert;
