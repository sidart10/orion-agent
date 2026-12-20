import { sqliteTable, text, integer, real, index } from 'drizzle-orm/sqlite-core';
import { conversations } from './conversations';
import type { ActivityItem } from '@/components/chat/activity-types';
import type { ContentBlockParam } from '@/lib/sdk/content-blocks';
import { isImageBlockParam, isDocumentBlockParam, isTextBlockParam } from '@/lib/sdk/content-blocks';
import { logger } from '@/lib/logger';

/**
 * Messages table - stores conversation history
 * Story 3.4: Create Messages Table
 *
 * Each message belongs to a conversation and contains either
 * user input or assistant response with optional tool calls.
 */
export const messages = sqliteTable(
  'messages',
  {
    // Primary key with prefix format: msg_xxx
    id: text('id').primaryKey(),

    // Foreign key to conversations
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),

    // Message role: 'user' or 'assistant'
    role: text('role').notNull().$type<'user' | 'assistant'>(),

    // Message content (markdown text)
    content: text('content').notNull(),

    // Tool usage (JSON serialized arrays)
    toolCalls: text('tool_calls'), // JSON array of tool use blocks
    toolResults: text('tool_results'), // JSON array of tool results

    // Timestamp (ISO format)
    createdAt: text('created_at').notNull(),

    // Activity stream and token tracking (Migration 0003)
    activityStream: text('activity_stream'),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    cacheCreationTokens: integer('cache_creation_tokens'),
    cacheReadTokens: integer('cache_read_tokens'),

    // Completion stats (Migration 0014)
    costUsd: real('cost_usd'),
    durationMs: integer('duration_ms'),
    stopReason: text('stop_reason'),

    // Content blocks for multimodal messages (Migration 0017)
    contentBlocks: text('content_blocks'),
  },
  (table) => [
    // Critical index for loading conversation messages
    index('idx_messages_conversation').on(table.conversationId),
    // Composite index for chronological ordering
    index('idx_messages_conversation_created').on(
      table.conversationId,
      table.createdAt
    ),
  ]
);

// Type inference exports
export type Message = typeof messages.$inferSelect;
export type NewMessage = typeof messages.$inferInsert;

// Helper types for JSON columns
export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
}

export interface ToolResult {
  toolId: string;
  result: unknown;
  isError?: boolean;
}

// =============================================================================
// JSON Column Serialization Helpers
// =============================================================================

/**
 * Serialize tool calls array to JSON string for storage
 */
export function serializeToolCalls(calls: ToolCall[]): string {
  return JSON.stringify(calls);
}

/**
 * Deserialize tool calls from JSON string with error handling
 * Returns null on parse failure to prevent runtime crashes
 */
export function deserializeToolCalls(json: string | null): ToolCall[] | null {
  if (!json) return null;
  try {
    const parsed = JSON.parse(json);
    if (!Array.isArray(parsed)) {
      logger.warn('[DB] toolCalls is not an array:', typeof parsed);
      return null;
    }
    return parsed as ToolCall[];
  } catch (e) {
    logger.error('[DB] Failed to parse toolCalls JSON:', e);
    return null;
  }
}

/**
 * Serialize tool results array to JSON string for storage
 */
export function serializeToolResults(results: ToolResult[]): string {
  return JSON.stringify(results);
}

/**
 * Deserialize tool results from JSON string with error handling
 * Returns null on parse failure to prevent runtime crashes
 */
export function deserializeToolResults(
  json: string | null
): ToolResult[] | null {
  if (!json) return null;
  try {
    const parsed = JSON.parse(json);
    if (!Array.isArray(parsed)) {
      logger.warn('[DB] toolResults is not an array:', typeof parsed);
      return null;
    }
    return parsed as ToolResult[];
  } catch (e) {
    logger.error('[DB] Failed to parse toolResults JSON:', e);
    return null;
  }
}

/**
 * Serialize activity stream array to JSON string for storage
 */
export function serializeActivityStream(items: ActivityItem[]): string {
  return JSON.stringify(items);
}

/**
 * Deserialize activity stream from JSON string with error handling
 * Returns null on parse failure or empty string to prevent runtime crashes
 */
export function deserializeActivityStream(
  json: string | null
): ActivityItem[] | null {
  if (!json || json === '') return null;
  try {
    const parsed = JSON.parse(json);
    if (!Array.isArray(parsed)) {
      logger.warn('[DB] activityStream is not an array:', typeof parsed);
      return null;
    }
    return parsed as ActivityItem[];
  } catch (e) {
    logger.error('[DB] Failed to parse activityStream JSON:', e);
    return null;
  }
}

// =============================================================================
// Content Block Serialization Helpers (Migration 0017)
// =============================================================================

/**
 * Serialize content blocks array to JSON string for storage.
 * Validates each block with type guards before serialization (BF-1).
 */
export function serializeContentBlocks(
  blocks: ContentBlockParam[] | null
): string | null {
  if (blocks == null) return null;
  for (const block of blocks) {
    if (!isImageBlockParam(block) && !isDocumentBlockParam(block) && !isTextBlockParam(block)) {
      throw new Error(`Invalid content block type: ${(block as Record<string, unknown>)?.type ?? 'unknown'}`);
    }
  }
  return JSON.stringify(blocks);
}

/**
 * Deserialize content blocks from JSON string with error handling
 * Returns null on parse failure to prevent runtime crashes
 */
export function deserializeContentBlocks(
  json: string | null
): ContentBlockParam[] | null {
  if (!json || json === '') return null;
  try {
    const parsed = JSON.parse(json);
    if (!Array.isArray(parsed)) {
      logger.warn('[DB] contentBlocks is not an array:', typeof parsed);
      return null;
    }
    return parsed as ContentBlockParam[];
  } catch (e) {
    logger.error('[DB] Failed to parse contentBlocks JSON:', e);
    return null;
  }
}
