/**
 * Onboarding State Schema (Drizzle ORM)
 *
 * Phase 0.5a Task 0.5a (IMPL-044) — Data Contract
 *
 * Single-row dedicated table storing the canonical onboarding state.
 * The `state` column is a JSON blob matching the Zod schema in
 * `src/lib/onboarding/state-schema.ts` (`OnboardingStateSchema`).
 *
 * Singleton constraint enforced by `CHECK (id = 1)` in migration 0042
 * (`applyMigration0042` in `src/db/migrations/runner.ts`, which mirrors the
 * `0035_onboarding_state_up.sql` artifact).
 *
 * Two `user_preferences` key/value rows mirror this table:
 * `onboarding_completed` and `onboarding_skipped`, written on every merge by
 * `mirror_onboarding_preferences` in `src-tauri/src/commands/onboarding.rs`.
 */

import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";

export const onboardingState = sqliteTable("onboarding_state", {
  id: integer("id").primaryKey(), // CHECK (id = 1) enforced by migration
  schemaVersion: integer("schema_version").notNull().default(2),
  state: text("state").notNull().default("{}"), // JSON: OnboardingState
  createdAt: text("created_at")
    .notNull()
    .default(sql`(datetime('now'))`),
  updatedAt: text("updated_at")
    .notNull()
    .default(sql`(datetime('now'))`),
});

export type OnboardingStateRow = typeof onboardingState.$inferSelect;
export type NewOnboardingStateRow = typeof onboardingState.$inferInsert;
