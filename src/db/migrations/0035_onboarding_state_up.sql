-- Migration 0035: Onboarding state singleton table
-- Phase 0.5a Task 0.5a (IMPL-044) — Data Contract
--
-- Stores the canonical onboarding state as a single-row table (id = 1).
-- The `state` column is JSON matching the Zod schema in
-- `src/lib/onboarding/state-schema.ts` and the Rust struct in
-- `src-tauri/src/onboarding/state.rs`.
--
-- Three existing `user_preferences` keys (`onboarding_completed`,
-- `onboarding_completed_version`, `onboarding_skipped`) remain UNTOUCHED;
-- they are written from this table as fast-path mirrors by IMPL-011 Task 1.7.

CREATE TABLE IF NOT EXISTS onboarding_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),         -- singleton row constraint
  schema_version INTEGER NOT NULL DEFAULT 1,
  state TEXT NOT NULL DEFAULT '{}',              -- JSON blob matching OnboardingStateSchema
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Seed the singleton row so reads always succeed (avoids null-vs-missing
-- ambiguity in `read_onboarding_state()`). The `state` column starts as `'{}'`
-- and the application layer fills defaults via `defaultOnboardingState()`
-- (TS) or `OnboardingState::default()` (Rust).
INSERT OR IGNORE INTO onboarding_state (id, schema_version, state)
VALUES (1, 1, '{}');
