-- Down migration for 0035: Drop onboarding state singleton table
-- The three `user_preferences` mirror keys (onboarding_completed,
-- onboarding_completed_version, onboarding_skipped) were never written by
-- this migration and are left untouched.

DROP TABLE IF EXISTS onboarding_state;
