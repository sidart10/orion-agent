# Onboarding state: fields, writers and readers

`OnboardingState` is the persisted record of the first-run wizard. This file lists every field, the code that writes it and the code that reads it. Update it in the same PR as any change to who reads or writes a field.

## Where the state lives

- **Storage:** the single-row SQLite table `onboarding_state` (`id = 1`, a JSON `state` column, a `schema_version` column). The Rust command layer creates the table and row if they are missing (`ensure_onboarding_state_tables` in `src-tauri/src/commands/onboarding.rs`).
- **Schema, defined three times; keep them in sync:**
  1. `src/lib/onboarding/state-schema.ts`: Zod `OnboardingStateSchema`, `defaultOnboardingState()`, `migrateOnboardingStateValue()`.
  2. `src-tauri/src/onboarding/state.rs`: the Rust `OnboardingState` struct. Its `Default` impl supplies the defaults the Rust commands merge under every read.
  3. `src/db/schema/onboardingState.ts`: the Drizzle row definition.
- **Schema version:** `ONBOARDING_STATE_SCHEMA_VERSION = 2` in both the TS and Rust files.
- **Steps:** `ONBOARDING_STEPS` = `sign_in`, `name`, `ai_accounts`, `connect_verify`, `appearance`, `ready`, `done`. Normalisation (TS `migrateOnboardingStateValue()`, Rust `normalize_onboarding_state()`) drops any other value from `completed_steps`.

## Access API

Frontend code goes through `src/lib/onboarding/state-api.ts`; nothing calls the commands directly.

| Function | Tauri command | Behaviour |
| --- | --- | --- |
| `readOnboardingState()` | `read_onboarding_state` | Reads the row, normalises it over the defaults, writes the normalised state back, returns it. Returns `defaultOnboardingState()` if the payload fails Zod validation. |
| `mergeOnboardingState(partial)` | `merge_onboarding_state` | Applies `partial` with SQLite `json_patch` (RFC 7396: objects merge, arrays and scalars replace, a `null` value deletes the key so the default comes back on the next normalise). Then mirrors `onboarding_completed` (`completed_steps` contains `done`) and `onboarding_skipped` (`skipped`) into `user_preferences`, emits `onboarding:state-changed` with the full state, and returns the merged state. |
| `migrateOnboardingStateIfNeeded()` | `migrate_onboarding_state_if_needed` | Normalises and rewrites the row. Idempotent. |

The IPC payload is camelCase; `state-api.ts` (`snakeToCamel` / `camelToSnake`) and the Rust command (`camel_to_snake_value` / `snake_to_camel_value`) convert at the boundary, so callers always see the snake_case field names below.

### Consumer registration

`subscribeToOnboardingState(handler)` in `src/lib/onboarding/state-events.ts` wraps `listen('onboarding:state-changed')` with the same conversion and Zod validation. No production code calls it: every reader below does a one-time read. Use it, rather than a raw `listen()`, if you add a live subscriber, and add the subscriber to the Fields table below in the same PR.

## Fields

| Field | Written by | Read by |
| --- | --- | --- |
| `schema_version` | Rust normalise on every read and merge | nothing beyond normalisation |
| `completed_steps` | `OnboardingWizard`: `sign_in` on mount when the user is signed in; `name`, `ai_accounts`, `connect_verify`, `appearance` as each step advances (the Credits path appends `connect_verify` together with `ai_accounts`); `ready` and `done` on Meet Orion | `OnboardingGate` (done check, progress check); `OnboardingWizard` (`resolveInitialStep`, back-navigation fallback, finish on mount when `done` is present); `useGettingStarted` (`done` latches the `meet_orion` checklist item); Rust `mirror_onboarding_preferences` |
| `user_name` | `StepName` | `OnboardingGate` (progress check); `OnboardingWizard` (`/onboarding <name>` prompt); `useGettingStarted` |
| `ai_choice` (`credits` or `byok`) | `StepAiAccounts`, `StepConnectVerify` | `OnboardingGate` (progress check); `OnboardingWizard` (routing); `StepAiAccounts`; `StepReady` (summary row) |
| `theme_chosen` | `StepAppearance` | `OnboardingGate` (progress check); `OnboardingWizard` (re-applies it on resume); `StepAppearance`. The live theme stays in the theme store. |
| `notifications_enabled` | `StepReady` | `StepReady` (initial toggle value) |
| `checklist` (`dismissed`, `completed[]`) | `useGettingStarted` (latches `meet_orion`, `first_project`, `first_automation`; `dismiss()`) | `useGettingStarted`, rendered by `src/components/sidebar/GettingStartedPill.tsx` |
| `started_at` | nothing | `OnboardingGate` (progress check) |
| `last_card_seen` | nothing | `OnboardingGate` (progress check) |
| `completed_at` | `OnboardingWizard` (Meet Orion) | `OnboardingGate` (done check) |
| `skipped` | `OnboardingWizard` (`handleSkip`, after `SkipConfirmDialog`) | `OnboardingGate`; Rust `mirror_onboarding_preferences` |
| `cli_status` (`claude`, `codex`, `gemini`, `qwen`) | Rust `detect_cli_tools`, which skips the write when only `last_checked` changed | nothing |
| `system_deps` (`homebrew`, `node`, `npm`) | Rust `detect_system_deps`, same skip rule | nothing |
| `vault_path` | nothing | nothing |
| `persona` | nothing | nothing |
| `permissions_granted` | nothing | nothing |

`detect_cli_tools` and `detect_system_deps` are registered Tauri commands with wrappers in `src/lib/ipc/onboarding.ts` (`detectCliTools`, `detectSystemDeps`), but nothing in `src/` calls the wrappers. Fields with no writer keep their schema defaults: `null`, `false` or `installed: false`.

The `user_preferences` mirrors `onboarding_completed` and `onboarding_skipped` are written on every merge; nothing in `src/`, `src-tauri/src/` or `src-tauri/sidecar/` reads them.

## How the app uses it

`OnboardingGate` (`src/components/onboarding/OnboardingGate.tsx`, mounted by `src/components/layout/AppShell.tsx`) decides on launch whether to show the wizard:

1. Hydrate the legacy tour store, run `migrateOnboardingStateIfNeeded()`, then `readOnboardingState()`.
2. `completed_steps` contains `done`, or `completed_at` is set: mark the tour store complete and show the app.
3. `skipped`: mark the tour store skipped and show the app.
4. Any progress (`completed_steps` non-empty, or `started_at`, `last_card_seen`, `user_name`, `ai_choice` or `theme_chosen` set): show the wizard.
5. No progress: fall back to the tour store. The wizard shows only when the tour store is seeded, not complete, not skipped and its welcome has not been shown; otherwise the app shows.
6. Any error: show the app.

`OnboardingWizard` (`src/components/onboarding/wizard/OnboardingWizard.tsx`) keeps its working copy in React state, seeded with `defaultOnboardingState()` and replaced by the read on mount and by each merge result. On finish it marks the tour store complete, sets the `orion-onboarding-complete` key in `localStorage` (read by `src/components/auth/SignInScreen.tsx`) and, after Meet Orion, opens a chat session with an auto-sent `/onboarding <name>` prompt.

## The legacy tour store

`src/stores/onboardingTourStore.ts` is a separate store persisted under the `user_preferences` key `onboarding_tour`. It is not part of `OnboardingState`:

- `OnboardingGate` reads it as the fallback in step 5 and writes it when the canonical state says done or skipped.
- `OnboardingWizard` and `StepName` write it (`markWelcomeShown`, `completeOnboarding`, `setDisplayName`).
- `seedOnboardingProject()` in `src/lib/para/onboarding.ts` writes the initial row (`isSeeded: true`) straight into `user_preferences` when no `onboarding_tour` value exists yet. That is what makes the tour store "seeded" for the step-5 fallback.
- `src/hooks/useStreamingSession.ts` reads it when it sets up a session. While the tour is seeded, not skipped and not complete, it forwards `displayName` and `completedPhases` as `onboardingDisplayName` / `onboardingCompletedSteps`. The sidecar sets them as `ORION_ONBOARDING_NAME` / `ORION_ONBOARDING_STEPS` (`src-tauri/sidecar/query/build-query-context.mjs`), and `src-tauri/sidecar/hooks/para-context-hook.mjs` reads them to build the `onboarding-walkthrough` system reminder. The hook runs as a child process whose environment comes from `buildSafeChildEnv('pi-hook')` (`spawnHookScript` in `src-tauri/sidecar/engine/pi-hook-adapter.mjs`), which does not carry `ORION_ONBOARDING_NAME` or `ORION_ONBOARDING_STEPS`, so the reminder is not rendered today (see [hooks.md](../../../docs/architecture/hooks.md)).

No sidecar code reads `OnboardingState`.

## Tests

- `tests/unit/lib/onboarding/state-schema.spec.ts`: the Zod schema and defaults.
- `tests/unit/lib/onboarding/state-api.spec.ts`: the IPC wrappers and `subscribeToOnboardingState`.
- `src-tauri/src/onboarding/state.rs` (`#[cfg(test)]`): the Rust struct defaults and serialisation.
- `src-tauri/tests/onboarding_detect_deps.rs`: the detection DTOs and pure helpers; the live detectors have inline tests in `src-tauri/src/commands/onboarding.rs`.
