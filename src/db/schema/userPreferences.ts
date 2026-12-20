/**
 * User Preferences Schema
 *
 * Stores global user preferences like web search opt-in.
 * Key-value store with unique keys.
 *
 * Smart Permission System - Phase 1: Global Settings
 */

import {
  sqliteTable,
  text,
  integer,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';

export const userPreferences = sqliteTable(
  'user_preferences',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    key: text('key').notNull().unique(),
    value: text('value').notNull(),
    createdAt: text('created_at').default(sql`(datetime('now'))`),
    updatedAt: text('updated_at').default(sql`(datetime('now'))`),
  },
  (table) => [uniqueIndex('unique_preference_key').on(table.key)]
);

// Type inference exports
export type UserPreference = typeof userPreferences.$inferSelect;
export type NewUserPreference = typeof userPreferences.$inferInsert;

// Preference keys as constants for type safety
export const PREFERENCE_KEYS = {
  WEB_SEARCH_ENABLED: 'web_search_enabled',
  TOOL_PERMISSION_MODE: 'tool_permission_mode',
  TELEMETRY_OPT_OUT: 'telemetry_opt_out',
  TOS_CONSENT_VERSION: 'tos_consent_version',
  TOS_CONSENT_TIMESTAMP: 'tos_consent_timestamp',
  OUTPUT_STYLE: 'output_style',
  NOTIFICATIONS_ENABLED: 'notifications_enabled',
} as const;

// Value types for preferences
export type WebSearchEnabled = 'enabled' | 'disabled' | 'prompt';
export type ToolPermissionMode = 'default' | 'paranoid' | 'trusting';
export type OutputStyle = 'default' | 'learning' | 'concise';
