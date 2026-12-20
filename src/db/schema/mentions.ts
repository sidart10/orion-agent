/**
 * Mentions table — inbox routing for `@user` / `@agent` references
 * inside comments, task bodies, and run summaries.
 *
 * Polymorphic: `source_type` + `source_id` points to the originating record;
 * `mentioned_type` + `mentioned_id` points to the recipient (user or agent).
 * Not a FK relationship — enforced in application logic.
 *
 * Part of Multica backend port (IMPL-000, §4a).
 */

import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";

export const mentions = sqliteTable(
  "mentions",
  {
    /** Primary key, format: `mnt_<ulid>`. */
    id: text("id").primaryKey(),

    /** Origin record kind. */
    sourceType: text("source_type")
      .notNull()
      .$type<"comment" | "task" | "run_summary">(),

    /** Origin record id (no FK — polymorphic). */
    sourceId: text("source_id").notNull(),

    /** Recipient kind. */
    mentionedType: text("mentioned_type").notNull().$type<"user" | "agent">(),

    /** Recipient id. */
    mentionedId: text("mentioned_id").notNull(),

    /** Read flag (integer boolean: 0 = unread, 1 = read). */
    isRead: integer("is_read").notNull().default(0),

    createdAt: text("created_at")
      .notNull()
      .default(sql`(datetime('now'))`),
  },
  (table) => [
    index("idx_mentions_recipient").on(
      table.mentionedType,
      table.mentionedId,
      table.isRead,
    ),
  ],
);

export type Mention = typeof mentions.$inferSelect;
export type NewMention = typeof mentions.$inferInsert;
