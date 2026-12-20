/**
 * OnboardingState - Canonical Data Contract
 *
 * This is the canonical TS schema for the onboarding wizard's persisted state.
 * Storage is a single-row dedicated `onboarding_state` table (id=1, JSON `state`
 * column, integer `schema_version` column) — NOT a JSON blob in `user_preferences`.
 *
 * Two `user_preferences` keys (`onboarding_completed`, `onboarding_skipped`)
 * are written as mirrors on every merge (Rust `mirror_onboarding_preferences`
 * in `src-tauri/src/commands/onboarding.rs`).
 *
 * Schema lives in three places — keep them in sync:
 *   1. This file (TS Zod, frontend)
 *   2. `src-tauri/src/onboarding/state.rs` (Rust struct; the Tauri commands
 *      live in `src-tauri/src/commands/onboarding.rs`)
 *   3. `src/db/schema/onboardingState.ts` (SQLite storage row metadata)
 *
 * Field names use snake_case to match the storage shape (Zod schema is the
 * source of truth for the JSON serialization). The Rust struct uses
 * `#[serde(rename_all = "snake_case")]` so JSON round-trips identically.
 */

import { z } from "zod";

// =============================================================================
// Constants
// =============================================================================

/** Bump when the schema shape changes incompatibly. The Rust side keeps its own
 *  copies (`src-tauri/src/onboarding/state.rs` and
 *  `src-tauri/src/commands/onboarding.rs`), which rewrite `schema_version` on
 *  every read and merge. */
export const ONBOARDING_STATE_SCHEMA_VERSION = 2;

/** Step identifiers in canonical wizard order. Used by `completed_steps[]`.
 *  The Rust copy is `VALID_STEPS` in `normalize_onboarding_state`
 *  (`src-tauri/src/commands/onboarding.rs`); keep both lists in step. */
export const ONBOARDING_STEPS = [
  "sign_in",
  "name",
  "ai_accounts",
  "connect_verify",
  "appearance",
  "ready",
  "done",
] as const;

export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

export const AI_CHOICES = ["credits", "byok"] as const;
export type AiChoice = (typeof AI_CHOICES)[number];

/** Persona values for the `persona` field. */
export const PERSONAS = [
  "pm",
  "designer",
  "writer",
  "researcher",
  "engineer",
  "other",
] as const;
export type Persona = (typeof PERSONAS)[number];

/** Source of the most recent CLI status check — distinguishes wizard runs from
 *  startup re-detection and from a manual re-scan (Rust `DetectionSource`). */
export const CLI_CHECK_SOURCES = [
  "wizard",
  "startup_rescan",
  "manual_rescan",
] as const;
export type CliCheckSource = (typeof CLI_CHECK_SOURCES)[number];

// =============================================================================
// Sub-schemas
// =============================================================================

/**
 * Status entry for a CLI tool (claude / codex / gemini / qwen). The state
 * schema is uniform across all four CLIs.
 */
export const CliStatusEntrySchema = z.object({
  installed: z.boolean(),
  version: z.string().nullable().default(null),
  path: z.string().nullable().default(null),
  last_checked: z.string().nullable().default(null), // ISO 8601
  last_check_source: z.enum(CLI_CHECK_SOURCES).nullable().default(null),
});

export type CliStatusEntry = z.infer<typeof CliStatusEntrySchema>;

/** Status entry for a system dependency (homebrew / node / npm). */
export const SystemDepEntrySchema = z.object({
  installed: z.boolean(),
  version: z.string().nullable().default(null),
  path: z.string().nullable().default(null),
  last_checked: z.string().nullable().default(null), // ISO 8601
});

export type SystemDepEntry = z.infer<typeof SystemDepEntrySchema>;

/** TCC permission entry (notifications / screen_recording / automation). */
export const TccPermissionEntrySchema = z.object({
  granted: z.boolean(),
  asked_at: z.string().nullable().default(null), // ISO 8601 — first time we prompted
  last_checked: z.string().nullable().default(null), // ISO 8601 — most recent check
});

export type TccPermissionEntry = z.infer<typeof TccPermissionEntrySchema>;

export const GettingStartedChecklistSchema = z.object({
  dismissed: z.boolean().default(false),
  completed: z.array(z.string()).default([]),
});

export type GettingStartedChecklist = z.infer<typeof GettingStartedChecklistSchema>;

// =============================================================================
// Default factories
// =============================================================================

/** Default for a CLI tool that has not been detected yet. */
export function defaultCliStatus(): CliStatusEntry {
  return {
    installed: false,
    version: null,
    path: null,
    last_checked: null,
    last_check_source: null,
  };
}

/** Default for a system dependency that has not been detected yet. */
export function defaultSystemDep(): SystemDepEntry {
  return {
    installed: false,
    version: null,
    path: null,
    last_checked: null,
  };
}

/** Default for a TCC permission that has not been requested yet. */
export function defaultTcc(): TccPermissionEntry {
  return {
    granted: false,
    asked_at: null,
    last_checked: null,
  };
}

// =============================================================================
// Top-level schema
// =============================================================================

export const OnboardingStateSchema = z.object({
  schema_version: z
    .number()
    .int()
    .min(1)
    .default(ONBOARDING_STATE_SCHEMA_VERSION),

  /** Steps the user has completed. Append-only: the wizard adds steps
   *  (`appendSteps` in `OnboardingWizard`) and no code removes them. */
  completed_steps: z.array(z.enum(ONBOARDING_STEPS)).default([]),

  /** Display name captured on the Name step (`StepName`). */
  user_name: z.string().nullable().default(null),

  /** Filesystem path to the user's vault root. No code writes it. */
  vault_path: z.string().nullable().default(null),

  /** User persona. No code writes it. */
  persona: z.enum(PERSONAS).nullable().default(null),

  /** v4 AI-account choice. Informational only; credentials/OAuth are the source of truth. */
  ai_choice: z.enum(AI_CHOICES).nullable().default(null),

  /** v4 appearance choice. The real theme source remains the theme store/localStorage. */
  theme_chosen: z.string().nullable().default(null),

  /** In-app completion-note preference chosen on the Ready step. */
  notifications_enabled: z.boolean().nullable().default(null),

  /** Pull-based first-run checklist state. Completed items are latched. */
  checklist: GettingStartedChecklistSchema.default(() => ({
    dismissed: false,
    completed: [],
  })),

  /** Per-CLI install status (written by the Rust `detect_cli_tools` command).
   *  All four CLIs always present; unset entries default to
   *  `defaultCliStatus()`. */
  cli_status: z
    .object({
      claude: CliStatusEntrySchema,
      codex: CliStatusEntrySchema,
      gemini: CliStatusEntrySchema,
      qwen: CliStatusEntrySchema,
    })
    .default(() => ({
      claude: defaultCliStatus(),
      codex: defaultCliStatus(),
      gemini: defaultCliStatus(),
      qwen: defaultCliStatus(),
    })),

  /** System dependencies (written by the Rust `detect_system_deps` command). */
  system_deps: z
    .object({
      homebrew: SystemDepEntrySchema,
      node: SystemDepEntrySchema,
      npm: SystemDepEntrySchema,
    })
    .default(() => ({
      homebrew: defaultSystemDep(),
      node: defaultSystemDep(),
      npm: defaultSystemDep(),
    })),

  /** TCC permissions. No code writes them. */
  permissions_granted: z
    .object({
      notifications: TccPermissionEntrySchema,
      screen_recording: TccPermissionEntrySchema,
      automation: TccPermissionEntrySchema,
    })
    .default(() => ({
      notifications: defaultTcc(),
      screen_recording: defaultTcc(),
      automation: defaultTcc(),
    })),

  /** ISO 8601 timestamp the user first opened the wizard. No code writes it;
   *  `<OnboardingGate />` counts it as progress. */
  started_at: z.string().nullable().default(null),

  /** ISO 8601 timestamp set when the user finishes the wizard (Meet Orion).
   *  `user_preferences.onboarding_completed` mirrors `completed_steps`
   *  containing `done`, not this field. */
  completed_at: z.string().nullable().default(null),

  /** Most recent card the user was on. No code writes it;
   *  `<OnboardingGate />` counts it as progress. */
  last_card_seen: z.string().nullable().default(null),

  /** True if the user explicitly skipped the wizard. Mirrored to
   *  `user_preferences.onboarding_skipped`. Read by `<OnboardingGate />`. */
  skipped: z.boolean().default(false),
});

/** Inferred TS type — import this everywhere instead of restating fields. */
export type OnboardingState = z.infer<typeof OnboardingStateSchema>;

const V2_STEP_SET = new Set<string>(ONBOARDING_STEPS);

/**
 * Normalize an arbitrary persisted state blob to the current schema shape.
 * Used by tests and mirrors the Rust-side migration that runs before reads.
 */
export function migrateOnboardingStateValue(input: unknown): OnboardingState {
  const raw = input && typeof input === "object" && !Array.isArray(input)
    ? { ...(input as Record<string, unknown>) }
    : {};

  raw.schema_version = ONBOARDING_STATE_SCHEMA_VERSION;

  if (Array.isArray(raw.completed_steps)) {
    raw.completed_steps = raw.completed_steps.filter(
      (step): step is OnboardingStep =>
        typeof step === "string" && V2_STEP_SET.has(step),
    );
  }

  return OnboardingStateSchema.parse(raw);
}

// =============================================================================
// Top-level factory
// =============================================================================

/**
 * Returns a fully-populated default `OnboardingState` with all fields at sensible
 * defaults (no nulls that would crash consumers; CLI/dep `installed: false`,
 * permission `granted: false`, arrays empty, optional strings null).
 *
 * Used by:
 *   - `readOnboardingState()` / `mergeOnboardingState()` in `./state-api.ts`,
 *     as the fallback when an IPC payload fails Zod validation. (The Rust
 *     commands fill defaults from their own `OnboardingState::default()`.)
 *   - `OnboardingWizard` initial React state
 *     (`src/components/onboarding/wizard/OnboardingWizard.tsx`).
 *   - Vitest fixtures.
 */
export function defaultOnboardingState(): OnboardingState {
  return OnboardingStateSchema.parse({});
}
