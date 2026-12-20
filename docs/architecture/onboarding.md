> Last verified against code: **2026-11-11**.

# Onboarding flow and state contract

This doc covers first-run onboarding across the three layers: the sign-in screen and the wizard the webview renders, the persisted `OnboardingState` record and who reads and writes each field, the Rust onboarding module and its Tauri commands, and the sidecar scripts that install agent and skill packs for external CLIs. It also covers the older tour store that still runs beside the wizard. Read it before you change a wizard step, add a field to the state, or call one of the onboarding commands. Neighbouring subjects: the gate order inside `AppShell` is in [frontend-app-shell.md](frontend-app-shell.md), the legal consent gate that runs just before onboarding is in [legal-text-and-consent.md](../development/legal-text-and-consent.md), credential storage and OAuth are in [credentials-and-auth.md](credentials-and-auth.md), the theme mechanics of the appearance step are in [theme-cascade.md](../design/reference/theme-cascade.md), and how a queued `/onboarding` prompt resolves is in [slash-commands.md](slash-commands.md).

## Where onboarding sits in the app

`AppShell` (`src/components/layout/AppShell.tsx`) renders, in order: the app-config guard (kill switch, forced update), the auth loading state (or the auth-error panel), `SignInScreen` when there is no signed-in user, and then the provider tree `VaultProvider` → `DatabaseProvider` → `ParaProvider` → `OnboardingGate` → `AppShellContent`. Onboarding therefore starts after sign-in and after the database is ready.

The UI counts five steps. Step 1 is the sign-in screen; steps 2 to 5 are the wizard.

| Display | Screen | Component | Persisted step id |
| --- | --- | --- | --- |
| 1 of 5 | Sign in | `src/components/auth/SignInScreen.tsx` | `sign_in` (recorded later, by the wizard) |
| 2 of 5 | Name | `wizard/StepName.tsx` | `name` |
| 3 of 5 | AI accounts | `wizard/StepAiAccounts.tsx` | `ai_accounts` |
| 3 of 5 | Connect & verify (only for `byok`) | `wizard/StepConnectVerify.tsx` | `connect_verify` |
| 4 of 5 | Appearance | `wizard/StepAppearance.tsx` | `appearance` |
| 5 of 5 | Ready | `wizard/StepReady.tsx` | `ready`, then `done` |

Display numbers and labels come from `STEP_DISPLAY` and `STEP_LABEL` in `src/components/onboarding/wizard/types.ts`. `SignInScreen` draws the "1 of 5" chrome only while the `localStorage` key `orion-onboarding-complete` is not `'1'`; once the wizard has finished on this machine it shows the plain sign-in card. `LegalConsentScreen` (`src/components/auth/LegalConsentScreen.tsx`, rendered by `ConsentGate` in `AppShell.tsx`) also draws "1 of 5" with the label "Sign in", unconditionally, so a user who has not accepted the current terms sees step 1 twice: once to sign in, once to consent.

## The launch decision: `OnboardingGate`

`OnboardingGate` (`src/components/onboarding/OnboardingGate.tsx`) renders a blank full-screen panel while it decides, then either the wizard or the app:

1. Hydrate the legacy tour store (`useOnboardingTourStore.getState().hydrate()`).
2. Call `migrateOnboardingStateIfNeeded()`, then `readOnboardingState()`.
3. If `completed_steps` contains `done` or `completed_at` is set: mark the tour store welcome-shown and complete, show the app.
4. Else if `skipped` is true: call the tour store's `skipTour()`, show the app.
5. Else if the state shows any progress (`hasCanonicalProgress`: `completed_steps` non-empty, or any of `started_at`, `last_card_seen`, `user_name`, `ai_choice`, `theme_chosen` set): show the wizard.
6. Else fall back to the tour store: show the wizard only when the tour store is seeded and is not complete, not skipped and has not shown its welcome. Otherwise show the app.
7. If any step throws: show the app.

The gate fails open. A database or IPC error never blocks the app behind the wizard; it skips the wizard for that launch.

Step 6 is what sends a brand-new user into the wizard. A new database has no onboarding progress, and on its first run (`onboarding_project_seeded` not yet `'true'`) `seedOnboardingProject()` (`src/lib/para/onboarding.ts`, run from `src/db/init.ts`) writes the tour store's first `onboarding_tour` row with `isSeeded: true` when no such row exists. A user whose database was never seeded, or whose tour store is already complete, skipped or welcome-shown, goes straight to the app. `src/db/init.ts` catches and logs a seeding failure, and the tour row is written only after the project and task inserts succeed, so a brand-new user whose seeding throws gets no tour row and skips the wizard.

## The wizard: `OnboardingWizard`

`OnboardingWizard` (`src/components/onboarding/wizard/OnboardingWizard.tsx`) keeps its working copy of the state in React state, seeded with `defaultOnboardingState()` and replaced by the read on mount and by every merge result.

### On mount

1. Run `migrateOnboardingStateIfNeeded()` and `readOnboardingState()`.
2. If the user is signed in and `sign_in` is not in `completed_steps`, merge it in.
3. If `completed_steps` already contains `done`, run the finish routine without a chat hand-off and return.
4. Pick the first step with `resolveInitialStep`: `name`, then `ai_accounts`, then `connect_verify` (only when `ai_choice` is `byok`), then `appearance`, else `ready`.
5. Apply a temporary theme: unless the first step is `ready`, it remembers the current theme (`getCurrentThemeName()`) so skip and unmount can restore it. When the first step comes before `appearance` it forces Obsidian with `applyThemeToDocument('obsidian', false)`; on a resume at `appearance` or `ready` it re-applies `theme_chosen` if one is stored. The details are in [theme-cascade.md](../design/reference/theme-cascade.md).
6. If any of these calls throws, start at `name` with the default working copy.

### Steps

Each step calls `onAdvance(partial)`. The wizard merges `partial` together with the step's id appended to `completed_steps` (`appendSteps` de-duplicates), stores the merged result and moves on. Back navigation uses an in-memory history of this run, with `fallbackPreviousStep` for a resumed run.

| Step | What the user does | What it writes |
| --- | --- | --- |
| Name | Enters a name or picks "I'll decide later". The field is pre-filled from the `display_name` preference, else the first word of the auth display name. | With a name: `user_name`, plus the tour store's `setDisplayName`, which also writes the `display_name` preference. Without: only the step id. |
| AI accounts | Picks Orion Credits or own accounts. With no persisted choice, it pre-selects own accounts when an Anthropic or Codex OAuth connection or a BYOK Anthropic or OpenAI key already exists (`hasExistingAiAccount`). "Decide later" submits `credits`. | `ai_choice`. For `credits` the wizard appends both `ai_accounts` and `connect_verify` and jumps to Appearance. For `byok` it appends `ai_accounts` and goes to Connect & verify. |
| Connect & verify | Signs in with Claude or ChatGPT, or pastes an API key that must pass `credentialsVerify` before Save. Continue is enabled once any of the four connections exists. "Use credits instead" first deletes the Anthropic and OpenAI BYOK credentials and disconnects both OAuth logins. | `ai_choice` (`byok` or `credits`). Credentials and OAuth tokens go through the credential commands, not the onboarding state. |
| Appearance | Picks Parchment or Obsidian; the choice applies to the window at once. | `theme_chosen`. The live theme stays in the theme store. |
| Ready | Reviews a summary (signed-in email, vault root, AI account label, theme), toggles in-app completion notes, clicks Meet Orion. | The toggle writes the `notifications_enabled` preference immediately. Meet Orion merges `notifications_enabled`, appends `ready` and `done`, and sets `completed_at`. |

`ai_choice` is informational. Which model transport a query uses is decided by the stored credentials and OAuth state, not by this field.

### Finish and skip

The finish routine runs once per wizard mount (guarded by `completedRef`):

1. After Meet Orion only: create an ad-hoc session named "Meet Orion", make it the active session, and queue the prompt `/onboarding <name>` in `usePendingPromptStore` with `autoSend: true`. The name is `user_name`, else the tour store's `displayName`, else the first word of the auth display name, else `there`. A failure here is logged and does not stop the finish.
2. Mark the tour store welcome-shown and complete.
3. Set `localStorage['orion-onboarding-complete'] = '1'`.
4. Switch the layout to chat view, leave any project view, and hand control back to the gate, which renders the app.

"Skip setup" (every step except Ready) opens `SkipConfirmDialog`. Confirming restores the persisted theme, merges `skipped: true`, and runs the finish routine without the chat hand-off.

The bundled skill the prompt names is `prompts/skills/onboarding/SKILL.md` (`name: onboarding`).

### Failure behaviour

- A rejected `mergeOnboardingState` leaves the wizard on the current step with the busy state cleared. Only Connect & verify catches it and shows a message; the other steps show nothing. A rejected skip merge leaves the wizard open with the persisted theme already restored. "Use credits instead" runs the two credential deletes and the two OAuth disconnects in parallel (`resetAiAccountsToCredits`, a `Promise.all`) before it merges. A rejected merge leaves them removed while the step shows its error; a rejected delete or disconnect skips the merge, and the other three calls may already have completed.
- A response that fails Zod validation comes back as `defaultOnboardingState()` (see the access API below), so the wizard's working copy can reset to defaults after a bad payload. The same holds after a failed read on mount. Because each step sends `completed_steps` built from the working copy and arrays replace on merge, the next successful step then overwrites the stored step list with one built from the defaults.

## The state record

### Storage

`OnboardingState` is one JSON document in the single-row SQLite table `onboarding_state` (`id = 1`, `CHECK (id = 1)`), with `state` (JSON text), `schema_version`, `created_at` and `updated_at`. Migration 0042 (`applyMigration0042` in `src/db/migrations/runner.ts`) creates the table and seeds the row with `schema_version = 1` and `state = '{}'`; its hand-written SQL artifact is `src/db/migrations/0035_onboarding_state_{up,down}.sql`, a different number from the runner's. The Rust command layer also creates the table, the row and `user_preferences` if they are missing (`ensure_onboarding_state_tables`), and rewrites `schema_version` to 2 on every read and merge.

The schema is defined three times. Keep them in step:

1. `src/lib/onboarding/state-schema.ts`: the Zod `OnboardingStateSchema`, `defaultOnboardingState()`, `migrateOnboardingStateValue()`, `ONBOARDING_STEPS` and `ONBOARDING_STATE_SCHEMA_VERSION`.
2. `src-tauri/src/onboarding/state.rs`: the Rust `OnboardingState` struct (`snake_case` serde) and its `Default` impl, which supplies the defaults Rust merges under every read. Its test `matches_expected_default_json_shape` pins the default JSON.
3. `src/db/schema/onboardingState.ts`: the Drizzle row definition.

The Rust command file keeps its own copies of the schema version (`ONBOARDING_STATE_SCHEMA_VERSION` in `src-tauri/src/commands/onboarding.rs`) and of the step list (`VALID_STEPS` in `normalize_onboarding_state`). Rust normalisation drops any `completed_steps` entry not in `VALID_STEPS` on every read and merge, so a new step id added to the TS list alone is silently deleted on the next read. The TS mirror, `migrateOnboardingStateValue()`, applies the same filter but only tests call it.

### Fields, writers and readers

| Field | Written by | Read by |
| --- | --- | --- |
| `schema_version` | Rust normalisation on every read and merge | nothing beyond normalisation |
| `completed_steps` | `OnboardingWizard` (see the step table) | `OnboardingGate`; `OnboardingWizard` (`resolveInitialStep`, `fallbackPreviousStep`, finish on mount); `useGettingStarted` (`done` latches `meet_orion`); Rust `mirror_onboarding_preferences` |
| `user_name` | `StepName` | `OnboardingGate` (progress); `OnboardingWizard` (prompt name); `useGettingStarted` |
| `ai_choice` | `StepAiAccounts`, `StepConnectVerify` | `OnboardingGate` (progress); `OnboardingWizard` (routing); `StepAiAccounts`; `StepReady` (summary label) |
| `theme_chosen` | `StepAppearance` | `OnboardingGate` (progress); `OnboardingWizard` (resume); `StepAppearance` (initial selection) |
| `notifications_enabled` | `StepReady` | `StepReady` (initial toggle value) |
| `checklist` (`dismissed`, `completed[]`) | `useGettingStarted` | `useGettingStarted`, rendered by `src/components/sidebar/GettingStartedPill.tsx` |
| `completed_at` | `OnboardingWizard` (Meet Orion) | `OnboardingGate` |
| `skipped` | `OnboardingWizard` (`handleSkip`) | `OnboardingGate`; Rust `mirror_onboarding_preferences` |
| `started_at`, `last_card_seen` | nothing | `OnboardingGate` (progress) |
| `cli_status` (`claude`, `codex`, `gemini`, `qwen`) | Rust `detect_cli_tools` | nothing |
| `system_deps` (`homebrew`, `node`, `npm`) | Rust `detect_system_deps` | nothing |
| `vault_path`, `persona`, `permissions_granted` | nothing | nothing |

Fields with no writer keep their defaults: `null`, `false`, an empty array, or entries with `installed: false` / `granted: false`. No sidecar code reads `OnboardingState`.

To re-derive the frontend callers, run `rg -n "readOnboardingState|mergeOnboardingState" src -g '!src/lib/onboarding/**'`.

The in-tree contract next to the code is [`src/lib/onboarding/STATE-CONSUMERS.md`](../../src/lib/onboarding/STATE-CONSUMERS.md); a change to who writes or reads a field updates it in the same PR.

### The Getting Started checklist

`useGettingStarted` (`src/hooks/useGettingStarted.ts`) latches three items into `checklist.completed`: `meet_orion` when `completed_steps` contains `done`, `first_project` when `para_projects` has a non-archived project other than the seeded onboarding project, and `first_automation` when `cron_jobs` has a row with `created_by = 'user'`. Latched items are never removed. It refreshes on mount, on the `para-entity-synced` window event, on session-store changes and when the job or recent-session counts change, and writes only when a new item latches. `dismiss()` sets `checklist.dismissed`.

## Access API

Frontend code goes through `src/lib/onboarding/state-api.ts`. The IPC payload is camelCase; `state-api.ts` (`snakeToCamel`, `camelToSnake`) and the Rust commands (`camel_to_snake_value`, `snake_to_camel_value`) convert at the boundary, so callers always see the snake_case field names. The conversion rule is described in [sdk-ipc-naming-convention.md](sdk-ipc-naming-convention.md).

| Function | Tauri command | Behaviour |
| --- | --- | --- |
| `readOnboardingState()` | `read_onboarding_state` | Reads the row, normalises it over the Rust defaults, writes the normalised state back, returns it. If the payload fails Zod validation it logs a warning and returns `defaultOnboardingState()`. An IPC rejection (a poisoned database mutex, which Rust reports as "Database temporarily unavailable", or a SQLite error) propagates to the caller. |
| `mergeOnboardingState(partial)` | `merge_onboarding_state` | Normalises the row, applies `partial` with SQLite `json_patch`, normalises and writes again, mirrors two `user_preferences` keys, emits `onboarding:state-changed` with the full camelCase state, and returns the merged state. Zod failure returns defaults, as above. |
| `migrateOnboardingStateIfNeeded()` | `migrate_onboarding_state_if_needed` | Normalises and rewrites the row. Idempotent. |

Merge semantics follow SQLite `json_patch`: objects merge key by key, arrays and scalars replace, and a `null` value deletes the key, so the default comes back on the next normalisation. To add one step id, send the whole `completed_steps` array; the wizard does this with `appendSteps`. Inside `checklist`, `dismissed` merges as a key but `completed` is an array and replaces, so send the full latched list; `useGettingStarted` sends both keys.

`mirror_onboarding_preferences` writes `onboarding_completed` (`"true"` when `completed_steps` contains `done`) and `onboarding_skipped` into `user_preferences` on every merge. Nothing in `src/`, `src-tauri/src/` or `src-tauri/sidecar/` reads either key.

### The change event

`merge_onboarding_state_internal` emits the Tauri event `onboarding:state-changed` after every successful merge, including merges made by the detection commands. `subscribeToOnboardingState(handler)` in `src/lib/onboarding/state-events.ts` wraps `listen()` with the same key conversion and Zod validation, drops invalid payloads, and returns a synchronous unsubscribe function. No production code calls it; every reader above does a one-time read. A new live subscriber should use this helper rather than a raw `listen()`.

## Rust onboarding module and commands

`src-tauri/src/onboarding/` holds only the storage struct (`mod.rs` declares `pub mod state`). The commands live in `src-tauri/src/commands/onboarding.rs` and are registered in `src-tauri/src/lib.rs`; list them with `rg -n "commands::onboarding::" src-tauri/src/lib.rs`. TypeScript wrappers for everything except the state commands are in `src/lib/ipc/onboarding.ts`.

| Command | What it does | Frontend caller |
| --- | --- | --- |
| `read_onboarding_state`, `merge_onboarding_state`, `migrate_onboarding_state_if_needed` | State access, described above. | `state-api.ts` |
| `detect_system_deps` | Detects Homebrew (macOS only: an architecture-ordered probe of `/opt/homebrew/bin/brew` and `/usr/local/bin/brew`, then a login-shell `command -v brew`), Node (present and major version at least `NODE_MIN_MAJOR` = 22) and npm. Merges `system_deps` unless the result equals the stored one. Returns the detected status even when the merge fails. | none |
| `detect_cli_tools` | Detects `claude`, `codex`, `gemini` and `qwen` through `which_path` (login shell `/bin/sh -l -c 'command -v …'` on Unix, `where.exe` on Windows), `<slug> --version`, and an identity-keyword match on the version output that rejects unrelated binaries with the same name. Takes an optional `source` (`wizard`, `startupRescan`, `manualRescan`; default `wizard`) and stores it in `last_check_source` as `wizard`, `startup_rescan` or `manual_rescan` (`cli_check_source_to_storage`), the values the Zod `CLI_CHECK_SOURCES` enum accepts. Same skip-if-unchanged rule as above. | none |
| `spawn_install_pty`, `cancel_install_pty` | Runs one of seven fixed install commands (`install_command_for`: `homebrew`, `node`, `npm`, `claude`, `codex`, `gemini`, `qwen`) as `/bin/bash -lc <cmd>` in a PTY in the home directory, by delegating to `commands::pty::pty_spawn`; cancel delegates to `pty_kill`. The webview passes only the step name, never a shell string. Output arrives on the shared `pty:data` and `pty:exit` events, filtered by the returned id. | none |
| `install_agent_pack`, `install_skill_pack` | Run the sidecar pack installers (next section) and return an `InstallReport`. | none |

Only the three state commands have production callers today; `rg -n -t ts "detectSystemDeps|detectCliTools|spawnInstallPty|cancelInstallPty|installAgentPack|installSkillPack" src -g '!src/lib/ipc/onboarding.ts'` prints nothing. The environment an install PTY inherits is described in [child-process-environment.md](child-process-environment.md).

## Sidecar pack installers

`src-tauri/sidecar/onboarding/` holds standalone Node scripts. They are not part of the sidecar's protocol host; Rust runs each one as a separate process.

`spawn_pack_installer` in `src-tauri/src/commands/onboarding.rs`:

1. Resolves the Node binary (`crate::sidecar::resolve_node_binary`), the project root (`resolve_project_root`) and the script path (`resolve_sidecar_file`, which accepts `sidecar/onboarding/<script>` under the bundled root or `src-tauri/sidecar/onboarding/<script>` in a checkout).
2. Runs `node <script> --target <claude|codex|gemini|qwen>` with the inherited environment.
3. On a non-zero exit returns an error carrying the script's stderr. Otherwise parses the trimmed stdout as `InstallReport`; a parse failure is an error.

Each script finds the Orion root itself (`resolveOrionRoot`): it takes `CLAUDE_PROJECT_DIR || ORION_PROJECT_DIR`, and only when neither is set walks up at most eight levels from the script looking for `prompts/agents/` (agent installer) or `prompts/skills/` (skill installer). A non-empty `CLAUDE_PROJECT_DIR` wins even when `ORION_PROJECT_DIR` is also set. If the chosen variable does not point at such a directory the script exits 1; there is no fallback to the walk. Rust passes the app's inherited environment, so a `CLAUDE_PROJECT_DIR` inherited from the process that launched the app decides where the packs come from, or makes the install fail.

| Script | `claude` | `codex` | `gemini`, `qwen` |
| --- | --- | --- | --- |
| `agent-pack-installer.mjs` | Copies every `*.md` under `prompts/agents/` (recursive) to `~/.claude/agents/orion/<relative path>`. | Copies nothing. Returns `count: 0` and one `ERROR:` entry saying the md-to-toml converter is not implemented; `destination` is `~/.codex/agents`. | No-op; `destination` is `(not applicable — uses context file)`. |
| `skill-pack-installer.mjs` | Copies every file, recursively, of each skill directory `prompts/skills/<slug>/` (skipping skill directories whose name starts with `.` or `_`) to `~/.claude/skills/orion/<slug>/`. | Same copy to `~/.codex/skills/<slug>/`, with no `orion/` namespace: a user skill directory with the same name receives Orion's files, and any of its files not newer than the Orion source is overwritten. | No-op, as above. |

Every copy goes through `copyWithSkip` in `mtime-skip.mjs`. When the destination exists and its mtime is strictly newer than the source, the file is left alone, `skipped` is incremented and `SKIPPED:<dest>` is added to `errors`; otherwise the parent directory is created and the file copied, and `count` is incremented. A copy that throws adds `ERROR:<dest>: <message>` and the run continues. `InstallReport.errors` therefore mixes preserved-file sentinels and real failures; callers tell them apart by the `SKIPPED:` prefix. A run that returns `ERROR:` entries still exits 0. The copy is a plain `copyFile`, which gives the destination a fresh mtime, so a second run against unchanged sources reports every previously installed file as `SKIPPED:`; a destination file is refreshed only when its source has been modified after the last copy.

`cli-context-generator.mjs` renders `templates/GEMINI.md.hbs` or `templates/QWEN.md.hbs` into `<vault-root>/GEMINI.md` or `QWEN.md` from `--target`, `--persona` (one of `pm`, `designer`, `writer`, `researcher`, `engineer`, `other`) and `--vault-root`, substituting `{{persona}}`, `{{vault_path}}` and `{{orion_version}}` (the root `package.json` version) and keeping only the `{{#if (eq persona '…')}}` block that matches. It prints the written path. No Rust command spawns it: `rg -n "cli-context-generator" src-tauri/src` prints nothing.

These installers write into the user's global `~/.claude` and `~/.codex` directories, outside Orion's isolated runtime config; see [orion-isolation-architecture.md](orion-isolation-architecture.md). `bundle.resources` in `src-tauri/tauri.conf.json` ships them inside `sidecar/` together with `prompts/agents/` and `prompts/skills/`; see [tauri-resource-bundling.md](tauri-resource-bundling.md).

## The legacy tour store

`src/stores/onboardingTourStore.ts` is a separate Zustand store persisted as JSON under the `user_preferences` key `onboarding_tour`. It is not part of `OnboardingState`. It tracks a two-phase tour (`tour-tasks`, `tour-chat`) plus the flags `isSeeded`, `isSkipped`, `isComplete`, `welcomeShown`, `tourActive` and a `displayName`. `deserializeState` upgrades older persisted shapes on hydrate.

| Code | Use |
| --- | --- |
| `seedOnboardingProject()` (`src/lib/para/onboarding.ts`) | Writes the first row with `isSeeded: true` when none exists, while seeding the "Onboarding" project (`proj_getting_started`) and its tasks. |
| `DatabaseProvider`, `OnboardingGate` | Call `hydrate()`; concurrent calls share one promise. |
| `OnboardingGate` | Reads the flags as the step-6 fallback; writes complete or skipped to match the canonical state. |
| `OnboardingWizard`, `StepName` | Write `markWelcomeShown`, `completeOnboarding`, `setDisplayName`. |
| `ChatColumn` | Completes `tour-chat` on the first message while the tour is active. `KanbanBoard` (`src/components/command-center/`) would complete `tour-tasks` when a `task_onboard_*` task moves to in progress, but no page renders `KanbanBoard`, so nothing completes `tour-tasks` today. |
| `TaskCard` | Shows `OnboardingTooltip` while the tour is active and not complete. `TaskCard` is rendered only by the unmounted `KanbanBoard`. |
| `useStreamingSession` | While the tour is seeded, not skipped and not complete, forwards `displayName` and the comma-joined `completedPhases` on the session. |
| `resetAllStores()` (`src/lib/store-reset.ts`, called on sign-out) | Calls `reset()`, which clears the store in memory and sends a best-effort `set_preference` writing an empty `onboarding_tour` value to whichever database the Rust `DbState` holds at that moment. `hydrate()` treats an empty value like a missing row (`isSeeded` stays false), so in a database whose row was emptied this way the gate's step-6 fallback shows the app. |

No code calls `startOnboarding()` or `resumeTour()`. `tourActive` is true only when `hydrate()` restores it from a persisted row.

The forwarded values travel as the send-message fields `onboarding_display_name` and `onboarding_completed_steps` (`src-tauri/src/commands/chat.rs`, `src-tauri/src/sidecar/types.rs`). `query/build-query-context.mjs` sets them as `ORION_ONBOARDING_NAME` and `ORION_ONBOARDING_STEPS` on the sidecar's `process.env` for each query. `hooks/para-context-hook.mjs` reads those two variables to render the `onboarding-walkthrough` system reminder (`prompts/system-reminders/onboarding-walkthrough.md`), but the hook runs as a child process whose environment is `buildSafeChildEnv('pi-hook')` (`spawnHookScript` in `engine/pi-hook-adapter.mjs`), which carries neither variable, so the reminder is never rendered today. See [hooks.md](hooks.md).

## Returning and signed-out users

- **Returning user who finished or skipped:** the gate's step 3 or 4 shows the app with no wizard, and the sign-in screen (if they sign out) shows the plain card.
- **Returning user who quit mid-wizard:** any progress field sends them back into the wizard at the first incomplete step (`resolveInitialStep`); the previous run's back history is gone, so Back uses `fallbackPreviousStep`.
- **Signed-out user:** `AppShell` shows `SignInScreen` and does not mount `OnboardingGate`. Sign-out runs `resetAllStores()`, which resets the tour store (see the tour-store table). `VaultProvider` is keyed by the user id, so the next sign-in remounts the gate and it decides again from that user's state. The `orion-onboarding-complete` marker lives in webview `localStorage`, is not cleared on sign-out, and is not tied to an account, so it only controls the sign-in screen's chrome.

## Changing onboarding safely

- **New field:** add it to the Zod schema, the Rust struct and its `Default`, and the expected JSON in `matches_expected_default_json_shape`. A field missing from the Rust defaults is still stored, but Rust will not supply its default on read.
- **New step id:** add it to `ONBOARDING_STEPS`, to `VALID_STEPS` in `normalize_onboarding_state`, to `WizardStep`, `STEP_DISPLAY` and `STEP_LABEL`, and to `resolveInitialStep` and `fallbackPreviousStep`. Missing from `VALID_STEPS`: Rust drops the id on the next read, so the wizard reopens at that step on every launch. Missing from `ONBOARDING_STEPS`: the Zod enum rejects the stored array, the whole payload fails validation, and every read returns `defaultOnboardingState()`, which hides all progress from the gate and the wizard.
- **Schema version bump:** change the constant in `state-schema.ts`, `state.rs` and `commands/onboarding.rs`, and the literal `2` in the table default and seed row of `ensure_onboarding_state_tables`. Rust writes its own constant on every read, so a mismatch is overwritten silently.
- **Reading state elsewhere:** call `readOnboardingState()`; do not query the table. For live updates use `subscribeToOnboardingState`.
- **Partial merges:** remember that arrays replace; send the full array.
- **Gate changes:** keep the fail-open catch. A gate that throws into the wizard on a database error locks a user out of the app.

## Tests

| Test | Covers |
| --- | --- |
| `tests/unit/lib/onboarding/state-schema.spec.ts` | Zod schema, defaults, enum validation |
| `tests/unit/lib/onboarding/state-api.spec.ts` | IPC wrappers, key conversion, `subscribeToOnboardingState`, `migrateOnboardingStateValue` |
| `tests/unit/components/onboarding/*.spec.tsx` | Gate, wizard, each step, tooltip |
| `tests/unit/components/auth/SignInScreen.spec.tsx` | Sign-in chrome |
| `tests/unit/hooks/useGettingStarted.spec.ts`, `tests/unit/components/sidebar/GettingStartedPill.spec.tsx` | Checklist |
| `tests/unit/stores/onboardingTourStore-phase3.spec.ts`, `tests/unit/lib/para/onboarding.spec.ts` | Tour store and project seeding |
| `tests/unit/sidecar/onboarding/agent-pack-installer.spec.ts`, `tests/unit/sidecar/onboarding/cli-context-generator.spec.ts` | Sidecar scripts |
| `src-tauri/src/onboarding/state.rs` and `src-tauri/src/commands/onboarding.rs` (`#[cfg(test)]`), `src-tauri/tests/onboarding_detect_deps.rs` | Rust struct, detection helpers, install table, script resolution |

## Key files

| Path | Owns |
| --- | --- |
| `src/components/onboarding/OnboardingGate.tsx` | Launch decision: wizard or app |
| `src/components/onboarding/wizard/OnboardingWizard.tsx` | Step routing, merges, finish and skip |
| `src/components/onboarding/wizard/Step*.tsx`, `SkipConfirmDialog.tsx`, `types.ts` | The individual steps and step metadata |
| `src/components/auth/SignInScreen.tsx` | Step 1 and the completion-marker check |
| `src/lib/onboarding/state-schema.ts` | Zod schema, step list, defaults |
| `src/lib/onboarding/state-api.ts`, `state-events.ts` | Read, merge, migrate, subscribe |
| `src/lib/ipc/onboarding.ts` | Wrappers for detection, install PTY and pack commands |
| `src/hooks/useGettingStarted.ts` | Getting Started checklist |
| `src/stores/onboardingTourStore.ts` | Legacy tour store |
| `src/lib/para/onboarding.ts` | Onboarding project, tasks, docs resource and the first tour-store row |
| `src/db/schema/onboardingState.ts`, `src/db/migrations/runner.ts` (`applyMigration0042`) | Table definition and creation |
| `src-tauri/src/onboarding/state.rs` | Rust state struct and defaults |
| `src-tauri/src/commands/onboarding.rs` | State commands, detection, install PTY, pack installer spawn |
| `src-tauri/sidecar/onboarding/` | Pack installers, mtime skip, CLI context generator and templates |

## Related docs

- [frontend-app-shell.md](frontend-app-shell.md): the gate order inside `AppShell`
- [frontend-stores.md](frontend-stores.md): the tour store among the other stores and the sign-out reset
- [credentials-and-auth.md](credentials-and-auth.md): the credentials and OAuth logins the AI steps create
- [slash-commands.md](slash-commands.md): how the queued `/onboarding` prompt resolves
- [theme-cascade.md](../design/reference/theme-cascade.md): the appearance step's theme mechanics
- [tauri-command-surface.md](tauri-command-surface.md): every Tauri command by module
- [orion-isolation-architecture.md](orion-isolation-architecture.md): why the pack installers sit outside Orion's runtime config
