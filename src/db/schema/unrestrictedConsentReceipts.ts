/**
 * Unrestricted-mode consent receipts (Migration 0064, #587 Phase B, D3).
 *
 * One row per (contract version, signed-in identity, profile database
 * identity). Rust (`src-tauri/src/unrestricted_consent.rs`) is the sole
 * writer and the runtime authority: a requested `unrestricted` access mode is
 * reduced to `sandboxed` unless a row for the CURRENT version exists.
 * `profile_instance_id` is the 0063 `orion_database_identity.instance_id`.
 */

import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';

export const unrestrictedConsentReceipts = sqliteTable(
  'unrestricted_consent_receipts',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    consentVersion: integer('consent_version').notNull(),
    userIdentity: text('user_identity').notNull(),
    profileInstanceId: text('profile_instance_id').notNull(),
    copyDigest: text('copy_digest').notNull(),
    acknowledgedAt: text('acknowledged_at').notNull().default(sql`(datetime('now'))`),
  },
  (table) => [
    uniqueIndex('unique_unrestricted_consent_receipt').on(
      table.consentVersion,
      table.userIdentity,
      table.profileInstanceId,
    ),
    index('idx_unrestricted_consent_lookup').on(
      table.userIdentity,
      table.profileInstanceId,
      table.consentVersion,
    ),
  ],
);

export type UnrestrictedConsentReceipt = typeof unrestrictedConsentReceipts.$inferSelect;
export type NewUnrestrictedConsentReceipt = typeof unrestrictedConsentReceipts.$inferInsert;
