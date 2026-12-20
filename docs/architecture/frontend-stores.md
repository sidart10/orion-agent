> Last verified against code: **2026-11-11**.

# Frontend stores

This doc covers the Zustand stores under `src/stores/`: what each one holds, which ones persist and where, who reads them, and the sign-out reset contract in `src/lib/store-reset.ts`. Read it before you add a store, add account data to an existing store, or change sign-out. The streaming state machine is not a Zustand store; see [frontend-streaming-pipeline.md](frontend-streaming-pipeline.md). The view router (`viewMode` in `layoutStore`) is covered in [frontend-app-shell.md](frontend-app-shell.md). The sign-out sequence around the reset is in [credentials-and-auth.md](credentials-and-auth.md).

## How stores are built

Every store is one file, `src/stores/<name>Store.ts`, that exports a hook made with `create` from `zustand` (`package.json` pins `zustand` at `^5.0.10`). Components read with the hook and a selector. Non-React code (IPC handlers, other stores, `store-reset.ts`) uses `useXStore.getState()`.

List the current set:

```bash
ls src/stores/*.ts
```

Middleware in use:

| Middleware | Stores | Find with |
|---|---|---|
| `persist` (`zustand/middleware`) | `chatSettingsStore`, `ollamaStore`, `railUiStore` | `rg -n "import \{ persist \}" src/stores` |
| `subscribeWithSelector` | `archiveStore` | `rg -n subscribeWithSelector src/stores` |

All other stores are plain `create(...)` with no middleware.

## The barrel

`src/stores/index.ts` re-exports a subset: `useCanvasStore`, `useLayoutStore`, `useThemeStore` (plus `THEME_STORAGE_KEY`), `useConnectionStore`, `useSessionStore`, `useMarketplaceStore`, `useCommandCenterStore`, `useBillingStore`, `useVaultStore`, and some of their types.

No module in `src/` or `tests/` imports from `@/stores`. Every consumer imports the store file directly (`@/stores/sessionStore`). Do the same. Adding a store to the barrel changes nothing at runtime.

Note that the barrel's `THEME_STORAGE_KEY` is the one from `themeStore.ts` (`'theme-preference'`, the legacy key). `src/lib/themes.ts` exports a different `THEME_STORAGE_KEY` (`'orion-theme'`), which is the key the theme is actually read from first.

## Persistence

Most stores are in-memory caches of data whose source of truth is SQLite, the vault or the Rust side. The stores in this table keep something of their own between launches.

| Store | Mechanism | Storage key | What is kept |
|---|---|---|---|
| `chatSettingsStore` | `persist`, `version: 8`, `partialize`, `migrate` | localStorage `orion-chat-settings` | `requestedAccessMode`, `selectedModel`, `effort`, `selectedAgentSlug`, `modelPickerOverrides`, and `accessMode` (always written as the `LEGACY_ACCESS_MODE_SENTINEL`, `'sandboxed'`) |
| `ollamaStore` | `persist`, `version: 1`, `partialize` | localStorage `orion-ollama` | `endpoint` only. `setEndpoint` also writes `PREFERENCE_KEYS.OLLAMA_BASE_URL` through `setPreference` first and returns without changing the store if that IPC call fails |
| `railUiStore` | `persist`, no version | localStorage `orion-rail-ui` | `filesView`, `collapsed`, `width` (whole state; no `partialize`) |
| `layoutStore` | hand-written | localStorage `orion-sidebar-width` | `sidebarWidth`, written by `setSidebarWidth` and read once when the module loads (`readPersistedSidebarWidth`) |
| `themeStore` | hand-written, via `applyTheme` in `src/lib/themes.ts` | localStorage `orion-theme`, legacy `theme-preference` | the named theme; `initializeTheme` reads `orion-theme` and falls back to `theme-preference` |
| `agentInterruptStore` | hand-written `load`/`persist` | localStorage `orion.agentInterrupts.dismissed.v1` | dismissed cron-failure and low-credit card keys |
| `onboardingTourStore` | `_persist` calls `setPreference` (Tauri `set_preference`) | `user_preferences` key `onboarding_tour` | serialized tour state; `hydrate()` reads it back with `getPreference`; `setDisplayName` also writes `display_name` |

`authStore` also writes localStorage (`orion.auth.committed-clear-fence.v1`), but that is a sign-out safety fence, not store state. See [credentials-and-auth.md](credentials-and-auth.md).

`canvasStore` saves per-conversation canvas state to the database through a debounced auto-save subscriber (`serializeCanvasState`, `cancelPendingSave` in the same file). See [canvas-panel.md](canvas-panel.md).

Find every direct storage access:

```bash
rg -n "localStorage|setPreference" src/stores src/lib/themes.ts
```

### Persist migrations

`chatSettingsStore` is the only store with a `migrate` function. It walks a stored blob forward one version at a time from v0 to v8. The v7 to v8 step moves the user's choice into `requestedAccessMode` and pins `accessMode` to the sandboxed sentinel, so an older binary that reads only `accessMode` never sees `'unrestricted'`. The Rust gate decides the effective access mode; `requestedAccessMode` is only a request. See [sdk-sandbox-and-permissions.md](sdk-sandbox-and-permissions.md) for that flow.

If you change the shape of a persisted store, bump `version` and add a step to `migrate`. The `migrate` chain is the only code in the repo that upgrades a blob an existing user already has in localStorage.

## Store inventory

"Reset" says what happens on sign-out: **yes** means `resetAllStores()` calls it; **not wired** means the store has a `reset()` that nothing in `src/` calls; **none** means the store has no reset action. Consumers are the main importers; get the full list with `rg -l "@/stores/<name>" src`.

| Store | Holds | Persists | Reset | Main consumers |
|---|---|---|---|---|
| `agentBindStore` | last agent-bind result per conversation (`byConversation`) | no | none | `useStreamingSession`, `AgentPrefixPill` |
| `agentInterruptStore` | dismissed interrupt-card keys | localStorage | none | `AgentInterruptStack` |
| `archiveStore` | archived items, stale candidates, auto-archive rules for the selected category | no | not wired | `ArchiveHub`, `ArchiveCategoryDetail`, `useArchiveWithUndo`, `ChatColumn` |
| `attachmentStore` | pending attachments keyed by conversation, encoding queue | no | yes | `ChatInput`, `FilePreviewChip`, `useSessionSwitch`, `src/lib/attachments.ts` |
| `authStore` | Firebase user, ID token, device-link flags; owns `signOut()` | fence key only | none (owns sign-out) | `useAuth`, `AppShell`, `SignInScreen`, `src/lib/firebase/auth.ts` |
| `billingStore` | subscription, usage, balance, invoices | no | yes | `BillingPage`, `UsageDashboard`, `SidebarProfileBar`, `AgentInterruptStack` |
| `botStore` | Telegram and Discord status, pairings; owns an `orion://bot/update` listener (`init`/`destroy`) | no | none | `MessagingSection`, `PlatformCard` |
| `canvasStore` | open tabs, active file, canvases, HTML artifact and annotation state, editor ref | database (auto-save) | yes | `src/components/canvas/*`, `AppShell`, `ChatInput`, `useCanvasToolInterceptor`, `html-stream.ts` |
| `chatSettingsStore` | requested access mode, model, effort, bound agent, picker overrides | localStorage | yes | `ChatInput`, `ModeControl`, `useSessionIPC`, `tauri-event-handlers.ts` |
| `checkpointStore` | checkpoints per conversation, rewind status | no | yes | `src/lib/ipc/checkpoint.ts` |
| `cliToolStore` | CLI tool catalog, discovery, install progress, hidden and disabled lists | no | none | `ToolsTab`, `ToolWorkspace`, `AddCliDialog`, `useTools` |
| `commandCenterStore` | pending AskUser questions from any session | no | yes | `tauri-event-handlers.ts`, `useSessionIPC`, `CommandPaletteModal` |
| `commandStore` | slash-command rows from the database | no | yes | `useCommandAutocomplete`, `useStreamingSession` |
| `composerQueueStore` | FIFO of sends made before the session is wired | no | yes | `ChatColumn`, `Sidebar` |
| `connectionStore` | connected-service catalog and account cache from SQLite | no | yes | `AutomationSettingsView`, `useCapabilities` |
| `cronRunEventsStore` | per-run cron event buffer, capped at `MAX_EVENTS_PER_RUN` (oldest dropped) | no | not wired | `CronRunHistory`, `RunDetail`, `useCronRunEventsListener` |
| `cronStore` | cron jobs and runs | no | yes | `AutomationsColumn`, `AutomationsSection`, `useCronEvents`, `LaunchpadView` |
| `exploreGraphStore` | last memory-graph snapshot | no | yes | `ExploreView` |
| `galleryStore` | artifact list, search, project filter, open artifact | no | none | `CanvasGallery`, `ArtifactCard`, `CanvasAppView` |
| `homeModulesStore` | launchpad module data (needs-you, in-progress, projects, stats) | no | yes | `useCommandCenter`, `useNeedsAttention` |
| `layoutStore` | `viewMode`, sidebar, context rail, terminal overlay | sidebar width only | yes | `AppShell`, `Sidebar`, `KeyboardShortcutProvider`, `useSessionSwitch` |
| `libraryStore` | Library navigation and vault pins | no (pins live in the vault) | yes | `LibraryColumn`, `LibraryTree`, `PinnedView`, `useLibraryData` |
| `marketplaceStore` | installed plugins, browse listings, navigation | no | yes | `src/components/marketplace/*`, `useCommandAutocomplete` |
| `mcpStore` | MCP OAuth status per server; ref-counted event listeners | no | none | no production importer; `tests/unit/stores/mcpStore.spec.ts` only |
| `modelStore` | active model per conversation (`Map`) | no | none | `useStreamingSession`, `SessionListItem` |
| `ollamaStore` | Ollama endpoint, status, models, hardware, pull state | localStorage | not wired | `LocalModelsSection`, `ModelPicker`, `ChatInput` |
| `onboardingTourStore` | tour phase and flags | `user_preferences` | yes | `OnboardingGate`, `OnboardingWizard`, `DatabaseProvider` |
| `pendingPromptStore` | one prompt to prefill or auto-send in chat | no | yes | `ChatColumn`, `ChatInput`, `AutomationsSection`, `studioActions.ts` |
| `projectStore` | current project, landing flag, active project list | no | yes | `AppShell`, `Sidebar`, `ContextSidebar`, `useStreamingSession` |
| `railUiStore` | right-rail lens, collapsed sections, width | localStorage | not wired | `ContextSidebar`, `FilesByType`, `InstructionsCard` |
| `resourceConfigStore` | skills, agents and hooks with enabled flags | no | none | `SkillsTab`, `SkillWorkspace`, `skillIdentity.ts` |
| `sessionStore` | active session, recent sessions, active requests | no | yes | `AppShell`, `ChatColumn`, `useStreamingSession`, `useSessionSwitch` |
| `sidebarPinStore` | sidebar pins from the vault | no (pins live in the vault) | yes | `Sidebar`, `PinnedSection`, `ProjectsSection`, `SessionSelector` |
| `studioStore` | Studio tab and per-tab selection | no | not wired | `src/components/studio/*`, `ConnectionsSection` |
| `themeStore` | preference, resolved and named theme | localStorage | none | `ThemeProvider`, `AppearanceSection`, `HtmlPreview` |
| `todoStore` | todo items for one conversation | no | yes | `useStreamingSession`, `TodoPanel`, `ContextSidebar` |
| `unrestrictedConsentStore` | cache of the Rust consent receipt state | no | yes | `ModeControl`, `UnrestrictedConsentDialog` |
| `vaultStore` | active vault paths and UID | no | yes (`clearVault()`) | `VaultProvider`, `DatabaseProvider`, `AccountSection` |

Some stores call other stores: `layoutStore` calls `useCanvasStore` and `useProjectStore`, `galleryStore` calls the canvas, layout, session and project stores, and `canvasStore` dynamically imports `layoutStore`. Find these with `rg -n "@/stores/" src/stores`.

## The sign-out reset contract

`resetAllStores()` in `src/lib/store-reset.ts` has one production caller: `authStore.signOut()`.

`signOut()` runs these steps after the auth lifecycle commits (the earlier steps are in [credentials-and-auth.md](credentials-and-auth.md)):

1. `clearActiveVault()` (`src/lib/ipc/vault.ts`). Errors are swallowed.
2. `clearVaultRoot()` (`src/lib/path-service.ts`). Errors are swallowed.
3. `resetAllStores()`. Errors are swallowed.
4. Sets `authStore` to signed-out (`user: null`, `idToken: null`, device flags false, `loading: false`). If Firebase sign-out failed after the credential clear committed, it also sets `error` and then rethrows that error.

If the auth lifecycle step itself throws (the `clear_firebase_auth` command fails, or Firebase sign-out fails after a `ready` clear), `signOut()` sets `loading: true` and `error`, rethrows, and none of the four steps run: no store is reset and the previous user's state stays in memory while `loading` stays `true`.

Only this explicit path resets stores. When Firebase itself reports a signed-out user (the null branch of the `onIdTokenChanged` handler in `src/hooks/useAuth.ts`), the hook clears the `authStore` user, token and device-link flag but does not call `resetAllStores()`, `clearActiveVault()` or `clearVaultRoot()`.

`resetAllStores()` itself:

1. Calls `closeDatabase()` from `src/db/connection.ts`, so the next user gets a new database connection instead of the previous user's. A failure here is ignored.
2. Dynamically imports each registered store module. The dynamic imports avoid circular imports with the store graph.
3. Calls `reset()` on each registered store, and `clearVault()` on `vaultStore` (which sets `loading: false`; `reset()` would set it to `true`).

The calls run in sequence with no per-store `try`. If one `reset()` throws, the stores after it are not reset, and `signOut()` swallows the error, so sign-out still completes.

List the registered stores:

```bash
rg -n "getState\(\)\.(reset|clearVault)\(\)" src/lib/store-reset.ts
```

### Stores that keep state across sign-out

These stores are not registered, so their in-memory state survives a sign-out and a sign-in as another user in the same process:

| Store | What survives |
|---|---|
| `archiveStore`, `cronRunEventsStore`, `studioStore` | everything; each has a `reset()` that is not called |
| `galleryStore`, `agentBindStore`, `modelStore`, `resourceConfigStore`, `cliToolStore`, `botStore`, `mcpStore` | everything; no `reset()` exists |
| `ollamaStore`, `railUiStore` | in-memory and localStorage state; each has an uncalled `reset()` |
| `themeStore`, `agentInterruptStore` | localStorage state; no `reset()` |
| `authStore` | nothing; `signOut()` clears its own fields |

Registered stores can also keep data outside memory:

- `layoutStore.reset()` puts `sidebarWidth` back to the default in memory but leaves `orion-sidebar-width` in localStorage, so the next launch reads the old width.
- `onboardingTourStore.reset()` bumps its hydrate generation, clears the in-memory tour, and sends `setPreference('onboarding_tour', '')` without waiting; an IPC failure is ignored.
- `libraryStore`, `exploreGraphStore` and `homeModulesStore` bump a counter in `reset()` so a load that resolves after the reset is dropped.
- `canvasStore.reset()` cancels its pending HTML animation frame, clears the editor ref and resets the canvas ordinal counter. It does not call `cancelPendingSave()`; a debounced auto-save that fires later re-checks `conversationId` against the store and skips the write when it has changed.
- `billingStore.reset()` stops checkout and balance polling and clears the model metadata cache before restoring its initial state.
- `attachmentStore.reset()` aborts in-flight and queued encodes and revokes thumbnail URLs before clearing.

### Test coverage

`tests/unit/lib/store-reset.spec.ts` dirties a fixed list of stores in `beforeEach`, runs `resetAllStores()`, and checks each one; two further cases cover the `chatSettingsStore` access-mode reset and the `unrestrictedConsentStore` cache drop. `libraryStore`, `exploreGraphStore`, `homeModulesStore`, `sidebarPinStore`, `onboardingTourStore` and `composerQueueStore` are registered but not checked there. The spec does not check that every store in `src/stores/` is registered, so a new store that is left out fails no test.

## Adding a store

1. Create `src/stores/<name>Store.ts` and export `use<Name>Store`. Import it by its file path. The barrel is optional and unused.
2. Decide whether the state is account-scoped: anything loaded from the active database or vault, keyed by conversation, project or user, or derived from the signed-in identity. If it is:
   - give the store a `reset()` that restores the initial state and cancels anything in flight (timers, request counters, listeners it owns);
   - register it in `resetAllStores()`: add the dynamic import and the `getState().reset()` call;
   - add a case to `tests/unit/lib/store-reset.spec.ts`.

   If you skip this, the previous user's data stays visible after the next user signs in.
3. Do not make `reset()` throw. A throw stops every later store in `resetAllStores()` from resetting, and nothing reports it.
4. Only persist settings that belong to the device, not to the account. localStorage is shared by every account on the machine, and `resetAllStores()` removes no localStorage key. If you use `persist`, set `name`, `version` and `partialize`, and keep runtime state (status, lists fetched from IPC) out of `partialize`.
5. If the persisted shape changes later, bump `version` and add a `migrate` step.
6. If the store owns a Tauri `listen()` subscription, give it an explicit teardown (`botStore.destroy`, the ref-counted subscription in `mcpStore`) and guard against React Strict Mode mounting twice.

## Key files

| Path | Owns |
|---|---|
| `src/stores/` | one file per store |
| `src/stores/index.ts` | barrel re-exporting a subset of the stores (no importers) |
| `src/lib/store-reset.ts` | `resetAllStores()`: closes the DB connection and resets the registered stores |
| `src/stores/authStore.ts` | `signOut()`, the only caller of `resetAllStores()` |
| `src/db/connection.ts` | `closeDatabase()` |
| `src/lib/themes.ts` | `applyTheme`, the `orion-theme` localStorage key |
| `src/lib/ipc/preferences.ts` | `getPreference` / `setPreference` (`get_preference` / `set_preference`) |
| `tests/unit/lib/store-reset.spec.ts` | reset coverage for the registered stores |

## Related docs

- [credentials-and-auth.md](credentials-and-auth.md): the full sign-out sequence
- [vault-path-model.md](vault-path-model.md): vault paths that `vaultStore` caches
- [onboarding.md](onboarding.md): the tour state that `onboardingTourStore` holds
- [frontend-app-shell.md](frontend-app-shell.md): `viewMode` and the remounts that make stores necessary
- [frontend-streaming-pipeline.md](frontend-streaming-pipeline.md): the XState machine, `useStreamingSession` and the event handlers that write `sessionStore`, `commandCenterStore`, `todoStore` and `modelStore`
- [frontend-session-lifecycle.md](frontend-session-lifecycle.md): session loading and switching
- [frontend-database-layer.md](frontend-database-layer.md): the connection that `closeDatabase()` drops
- [canvas-panel.md](canvas-panel.md): `canvasStore` and canvas persistence
