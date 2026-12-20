> Last verified against code: **2026-11-11**.

# Product surface map

This doc maps what the user sees in the desktop app to the code behind it: one row per shipped surface (each sidebar destination, each Settings section, each modal-level feature), with its route or view state, its top component, the stores it reads, its backend entry points and the design reference that governs it. It also lists the surfaces that exist in code but are gated or unreachable, and describes the Automations UI end to end. Read it when you need to find the code for a screen, or before you add, move or retire one. How navigation works (routes, `viewMode`, the project landing, the trip to Settings and back) is in [frontend-app-shell.md](frontend-app-shell.md); this doc does not repeat it. Store internals are in [frontend-stores.md](frontend-stores.md), and Tauri commands in general are in [tauri-command-surface.md](tauri-command-surface.md). This doc states only what is wired. Design rules per component directory are in `DESIGN.md` §12 and §14 ([DESIGN.md](../../DESIGN.md)).

## How a surface is reached

There are three kinds of surface:

| Kind | Selected by | Where to read the current set |
|---|---|---|
| Next.js route | The URL path. The app is a static export. | `find src/app -name page.tsx` |
| Main view | `useLayoutStore.viewMode` (`src/stores/layoutStore.ts`), rendered by `ActiveView` in `src/components/layout/AppShell.tsx` on the `/` route | `rg -n -A9 "export type ViewMode" src/stores/layoutStore.ts` |
| Settings section | The URL hash on `/settings`, mapped by `useSettingsHash()` | `rg -n "id: '" src/components/settings/settings-sections.ts` |

Modal-level features (command palette, bug report, terminal, banners, dialogs) are mounted in `src/app/layout.tsx`, in `KeyboardShortcutProvider`, at the bottom of `AppShellContent`, or inside the component that opens them; the table under [Modal-level features](#modal-level-features) names the mount point of each.

## Main window surfaces

The sidebar (`src/components/sidebar/Sidebar.tsx`) shows a New Session button, five nav items, the Pinned and Projects groups, the recent-sessions list and the profile bar. List the nav items with `rg -n '^\s+label="' src/components/sidebar/Sidebar.tsx` (a bare `label="` pattern also matches the `aria-label` attributes). Each nav item calls `setViewMode(...)` and then `useProjectStore.getState().exitProjectView()`.

| Surface | Reached from | View state | Top component | Stores | Backend entry points | Design reference |
|---|---|---|---|---|---|---|
| Chat and home launchpad | New Session button, a session row, Cmd+N (`orion:new-session` event) | `viewMode` `chat` | `ChatColumn` (`src/components/chat/ChatColumn.tsx`); `LaunchpadView` when the session has no messages | `sessionStore`, the streaming machine via `StreamingProvider`, `pendingPromptStore`, `composerQueueStore`, `projectStore`, `billingStore` | `send_message` through `src/lib/ipc/chat-commands.ts`; stream events through `src/lib/ipc/chat-subscription.ts` | [new-chat-launchpad.md](../design/reference/new-chat-launchpad.md), [chat-stream-and-composer.md](../design/reference/chat-stream-and-composer.md), [markdown-rendering.md](../design/reference/markdown-rendering.md), [ai-with-you-gate.md](../design/reference/ai-with-you-gate.md) |
| Chat right rail | Shown with chat | `viewMode` `chat` and no project landing | `ContextSidebar` (`src/components/context/`) | `projectStore`, `sessionStore`, `todoStore`, `railUiStore` | `useProjectContext`, `useProjectFiles` hooks | `DESIGN.md` §10 Cards & rows |
| Canvas panel | Agent `canvas` tool calls, Cmd+], chat chrome | `useCanvasStore.isCanvasOpen`; never shown on a view where `isCanvasSuppressedView(viewMode)` is true | `CanvasColumn` (`src/components/canvas/`) | `canvasStore` | The `canvas` MCP server, read from completed tool calls; see [canvas-panel.md](canvas-panel.md) | [canvas-widget-rendering.md](../design/reference/canvas-widget-rendering.md) |
| Library | Sidebar "Library"; Settings Archive Rules actions | `viewMode` `resources`; inner selection is `libraryStore.selection.kind` (`pinned`, `file`, `resources`, `contacts`, `media`, `archive`) | `LibraryColumn` (`src/components/library/LibraryColumn.tsx`) | `libraryStore`, `archiveStore`, `projectStore` | `src/lib/ipc/library.ts` (`library_list_pins`, `library_set_pin`), `src/lib/ipc/filesystem.ts`, `src/lib/ipc/archive.ts` | `DESIGN.md` §12 Library and Archive |
| Explore | Sidebar "Explore" | `viewMode` `explore` | `ExploreView` (`src/components/explore/ExploreView.tsx`) with `ConnectionsRail` (`variant="explore"`) | `exploreGraphStore` | `memory_graph_snapshot` through `fetchGlobalGraph` in `src/lib/memory/graph.ts`; per-entity edges through `src/lib/ipc/memory.ts` | `DESIGN.md` §12 Explore; [memory-ui.md](memory-ui.md) |
| Studio | Sidebar "Studio"; Settings "Agents" redirect row. Settings Connections "Open Studio Tools" sets `activeTab` `tools` and `viewMode` `studio` but stays on `/settings` | `viewMode` `studio`; tab is `studioStore.activeTab` (default `agents`) | `StudioColumn` (`src/components/studio/StudioColumn.tsx`) | `studioStore`, `resourceConfigStore`, `cliToolStore` | See the Studio tab table below | `DESIGN.md` §12 Studio; [studio.md](studio.md) |
| Automations | Sidebar "Automations"; Settings "Automations" redirect row; the Automations block on the launchpad | `viewMode` `automations`; sub-view is local state in `AutomationsColumn` | `AutomationsColumn` (`src/components/automations/AutomationsColumn.tsx`) | `cronStore`, `cronRunEventsStore`, `pendingPromptStore`, `sessionStore` | `src/lib/ipc/cron.ts`; the `orion://cron/update` event. See [Automations UI](#automations-ui) | `DESIGN.md` §12 Automations |
| Marketplace | Sidebar "Marketplace" | `viewMode` `marketplace`; screen picked from `marketplaceStore.selectedBrowseItem` and `selectedPluginName` | `MarketplaceColumn` (`src/components/marketplace/MarketplaceColumn.tsx`) | `marketplaceStore` | `src/lib/ipc/plugins.ts` (`plugin_install_*`, `plugin_uninstall`, `plugin_update`, `plugin_toggle`, `plugin_verify_integrity`) | `DESIGN.md` §12 Marketplace; [marketplace-frontend.md](marketplace-frontend.md) |
| Project landing | Sidebar Projects or Pinned group, a project row on the launchpad, entity navigation | `projectStore.isViewingProjectLanding`, which overrides `viewMode` | `ProjectDashboard` (`src/components/project/ProjectDashboard.tsx`); right rail `ProjectContextSidebar`. Tabs: `home`, `tasks`, `sessions`, `files`, `settings` (`ProjectTabBar.tsx`) | `projectStore`, `canvasStore` | `src/lib/ipc/task-commands.ts`, `src/lib/ipc/filesystem.ts`, the PARA queries under `src/lib/para/queries/`; hooks `useProjectTasks`, `useProjectSessions`, `useRecentProjectFiles`, `useTaskExecution` | `DESIGN.md` §12 Projects |
| Settings | Profile bar "Settings" and its Upgrade link (`#billing`), Cmd+,, command palette, billing and usage prompts in chat (`#billing`, `#usage`), the composer model picker's "Manage models…" link in `ChatInput` (`#models`), the canvas HTML preview (`#design`). List the entry points with `rg -n "['\"]/settings" src` | Route `/settings` with a hash | `src/app/settings/page.tsx` in `SettingsLayout` | Per section, see below | Per section, see below | `DESIGN.md` §12 Settings |

### Studio tabs

`StudioColumn` lazy-loads one tab per `studioStore.activeTab`. List the tabs with `rg -n "id: '" src/components/studio/StudioTabBar.tsx`.

| Tab | Component | Data source |
|---|---|---|
| Agents | `AgentsTab` | `useAgents` → `listAgents` in `src/lib/ipc/agents.ts` |
| Skills | `SkillsTab` | `resourceConfigStore` → `src/lib/ipc/skills.ts` |
| Resources | `ResourcesTab` | `getStudioDesignTemplates` in `src/lib/studio/designTemplates.ts` over the bundled catalog in `src/lib/design-templates/` |
| Hooks | `HooksTab` | `src/lib/studio/hookCatalog.ts` over the generated `src/lib/generated/hooks-catalog.json` (`npm run generate:hooks`) |
| Tools | `ToolsTab` | `useTools` → `src/lib/ipc/mcp.ts`, `src/lib/ipc/cli-tools.ts`, `cliToolStore` |

## Settings sections

`SETTINGS_SECTIONS` in `src/components/settings/settings-sections.ts` is the nav registry. `src/app/settings/page.tsx` renders exactly one section for the active hash; each section component is a `next/dynamic` chunk. Rows with a `redirect` field are not sections: they set `viewMode`, call `exitProjectView()` and push `/`. The landing section is `DEFAULT_SECTION` (`account`). `HASH_ALIASES` maps the retired hashes `your-orion`, `privacy` and `automations-archive` to `account`, `capabilities` and `archive-rules`.

| Hash | Nav label | Group | Component | Stores | IPC wrappers |
|---|---|---|---|---|---|
| `account` | Account | Personal | `AccountSection`, which also mounts `DeviceSection` and, behind a "Mobile Sync" toggle, `DeviceSyncSection` | `authStore`, `billingStore`, `vaultStore` | `preferences.ts`, `device.ts`, `sync.ts` |
| `appearance` | Appearance | Personal | `AppearanceSection` | `themeStore` | none |
| `privacy-data` | Privacy & Data | Personal | `PrivacyDataSection` | `vaultStore` | `preferences.ts`, `filesystem.ts` |
| `models` | AI Models | Orion | `ModelProviderSettings` and `LocalModelsSection` | `chatSettingsStore`, `ollamaStore` | `preferences.ts`, `ollama.ts` |
| `capabilities` | Capabilities | Orion | `CapabilitiesSection` | none | `preferences.ts` |
| `memory` | Memory | Orion | `MemorySettingsView` | none | `preferences.ts`, `memory.ts` |
| `design` | Design Systems | Orion | `DesignSystemSection` | none | `design-systems.ts` |
| `archive-rules` | Archive Rules | Orion | `AutomationsArchiveSection` | `archiveStore` | `archive.ts` (through the store) |
| `agents` | Agents | Orion | Redirect to `viewMode` `studio` | `layoutStore` | none |
| `automations` | Automations | Orion | Redirect to `viewMode` `automations` | `layoutStore` | none |
| `ai-accounts` | AI Accounts | Integrations | `AiAccountsSection` | none | `credentials.ts`, `anthropic-oauth.ts`, `codex-oauth.ts` |
| `connections` | Connections | Integrations | `ConnectionsSection` | `layoutStore`, `studioStore` | `mcp.ts` |
| `messaging` | Messaging | Integrations | `MessagingSection` | `botStore` | `bot.ts` |
| `billing` | Billing | Account | `BillingPage`; for a Pro subscription it mounts `CostByModelTable`, `ExtraUsageSection` (which mounts `AutoReloadModal`) and `InvoicesTable`, otherwise an "Upgrade to Pro" prompt | `billingStore`, `chatSettingsStore` | `billing.ts` |
| `usage` | Usage | Account | `UsageDashboard` | `billingStore` | `billing.ts` |
| `data` | Data | Account | `DataSection` | none | `vault.ts` |
| `about` | About | Account | `AboutSection` | none | `credentials.ts` |
| `advanced` | Advanced (muted in the nav) | Account | `AdvancedSection` | `chatSettingsStore` | `mcp.ts`, `preferences.ts`, `permission.ts`, `access-policy.ts` |

IPC wrapper files are under `src/lib/ipc/`. Regenerate the per-file imports with `rg -o "@/(stores|lib/ipc)/[A-Za-z0-9_-]+" src/components/settings -g "!**/*.stories.*" --sort path`. The neighbouring subjects for these sections are in [credentials-and-auth.md](credentials-and-auth.md) (AI Accounts), [bot-service.md](bot-service.md) (Messaging), [desktop-mobile-sync.md](desktop-mobile-sync.md) (Mobile Sync), [credits-and-tiers.md](credits-and-tiers.md) (Billing, Usage) and [design-systems-architecture.md](design-systems-architecture.md) (Design Systems).

`/settings/memory` is a separate page that calls `router.replace('/settings#memory')` on mount.

## Modal-level features

| Feature | Opened by | Mounted in | Backend entry point |
|---|---|---|---|
| Kill switch, forced update | `useAppConfigGuard()` status `kill_switch` or `update_required` | `AppShell`, before auth (`KillSwitchOverlay`, `UpdateRequiredOverlay`) | `check_app_config` (`src-tauri/src/commands/config.rs`). It runs once per app process (module-level cache in `src/hooks/useAppConfigGuard.ts`). Both layers fail open: a network, HTTP or parse error returns no block, and `AppShell` shows the toast "Could not reach Orion cloud services" when the IPC call itself fails. |
| Sign-in, onboarding wizard | No signed-in user; onboarding not done. While auth is loading with an error set, `AppShell` shows an "Authentication needs attention" alert instead of the spinner | `AppShell` gates: `SignInScreen`, `OnboardingGate` → `OnboardingWizard` | See [onboarding.md](onboarding.md) |
| Command palette | Cmd+K | `CommandPaletteModal` in `src/app/layout.tsx` | Commands `new-chat`, `toggle-sidebar`, `toggle-canvas`, `settings`, `terminal`, `bug-report`, plus an "Ask AI" prompt through `QuickPromptInput`. `bug-report` dispatches the window event `orion:open-bug-report`, and nothing in `src/` listens for it (`rg -n "orion:open-bug-report" src`). |
| Bug report | Cmd+Shift+B; profile bar menu and bug icon | `BugReportModal`, mounted by `KeyboardShortcutProvider` and by `SidebarProfileBar` | `submit_bug_report` (`src-tauri/src/commands/feedback.rs`) |
| Terminal overlay | Cmd+`; command palette | `TerminalOverlay` inside `ChatColumn`, so it is visible only while the chat surface is showing | `pty_spawn`, `pty_write`, `pty_resize`, `pty_kill` and the `pty:data` / `pty:exit` events, through `src/lib/terminal/pty-bridge.ts` |
| BYOK failure banner | A BYOK credential failure | `ByokFailureBanner` in `AppShellContent` | `src/lib/ipc/credentials.ts` |
| Archive open-tasks dialog | A project archive blocked on open tasks (`archiveStore.pendingTaskDecision`) | `ArchiveOpenTasksDialog` in `AppShellContent` | `archiveStore`, which calls `src/lib/ipc/archive.ts` |
| Attachment switch dialog | Switching session from a project dashboard with unsent attachments | `AttachmentSwitchDialog` in `AppShellContent` | none; clears `attachmentStore` |
| Profile bar menu | Profile trigger at the sidebar foot | `SidebarProfileBar` | Settings, Report a Bug, Sign Out |

## Gated or unreachable surfaces

These exist in code and build, but the running app gives the user no path to them, or shows them only behind a gate.

| Surface | Code | Gate or reason | Verify with |
|---|---|---|---|
| Gallery | `viewMode` `gallery` → `CanvasGallery` (`src/components/gallery/`) | No sidebar item. The only writer of `gallery` is `galleryStore.closeApp()`, which runs from `CanvasAppView`. | `rg -n "setViewMode\('gallery'\)" src` |
| Canvas app viewer | `viewMode` `canvas-app` → `CanvasAppView` (`src/components/canvas-app/`) | Set only by `galleryStore.openAsApp()`, called only from `ArtifactCard` inside the Gallery. | `rg -n "openAsApp" src` |
| `/ask` | `src/app/ask/page.tsx` → `AskArchive` | No link in the app points at it. `askArchive.ts` calls the Worker `/gemini` proxy directly from the webview. | `rg -n "(push\(\|href=).{0,3}/(explore\|ask)" src` (no output) |
| `/explore` | `src/app/explore/page.tsx` → `ExploreView` | No link points at it; the shell reaches Explore through `viewMode`. | Same command as `/ask` |
| `/memory/near` | `src/app/memory/near/page.tsx` | Linked only by `ConnectionsRail` when `variant` is not `explore`. The only non-explore mount is inside `/memory/near` itself. | `rg -n "<ConnectionsRail" src -A6` |
| `/memory/filter-demo` | `src/app/memory/filter-demo/page.tsx` | Not linked. `NEXT_PUBLIC_ORION_ENABLE_EDGES_AUDIT` controls only a warning banner; the page renders in every build. | `rg -n "filter-demo" src` (only the page's own comment) |
| Billing controls | `BillingPage` | Shown only when `billingStore` reports `subscription.tier === 'pro'`; other users see an "Upgrade to Pro" button that opens checkout. | `rg -n "isProTier" src/components/settings/BillingPage.tsx` |
| Mobile Sync | `DeviceSyncSection` under Settings → Account | Collapsed behind a "Mobile Sync" toggle. What works after pairing is in [desktop-mobile-sync.md](desktop-mobile-sync.md). | `rg -n "DeviceSyncSection" src/components/settings` |
| Command-center board | `src/components/command-center/KanbanBoard.tsx`, `FilterBar.tsx`, `TaskCard.tsx` | No page mounts them. `QuickPromptInput`, `TaskDetailPanel`, `InlineTaskForm` and `DateChip` from the same folder are used by the palette and the project views. | `rg -n "from '@/components/command-center" src` |
| Autopilots UI | `src/lib/ipc/autopilots.ts` | No file imports it, so there is no autopilot screen. Autopilots are covered in [task-runs.md](task-runs.md). | `rg -n "lib/ipc/autopilots" src` |
| `feature_agents_v2` flag | `src/lib/tasks/feature-flag.ts` | Its reader has no consumer, so it gates nothing. | `rg -n "useFeatureAgentsV2\|featureAgentsV2Sync" src` |

`src/lib/feature-flags.ts` (`FEATURES`) holds runtime behaviour flags read from `NEXT_PUBLIC_*` env vars (session limits, tiered session storage, memory watchdog, floating permissions, message queue, `DEV_SHOW_COMPLETION_STATS`). None of them hides a sidebar destination or a Settings section.

## Automations UI

The Automations view is the UI for the user's `cron_jobs`. The scheduler itself is in [cron-engine-routing.md](cron-engine-routing.md). The view reuses Settings components; Settings itself only has a redirect row for it.

### Sub-views

`AutomationsColumn` keeps `selectedJobId`, `subView` (`list`, `detail`, `runs`) and `failureJobId` in React state. There is no hash routing.

| Sub-view | Component | Opened by |
|---|---|---|
| List | `AutomationsSection` (`AutomationStatSentence` from `CronSummaryBar.tsx`, `AutomationFilters`, grouped `AutomationRow`s) | Default; Back from detail |
| Detail | `AutomationSettingsView` | Clicking a row (`onNavigateToSettings`); Edit in the failure dialog; Back from runs |
| Runs | `RunsView` from `CronRunHistory.tsx`, with `RunDetail` | "View all runs" in the detail (`onViewAllRuns`) |
| Failure detail (dialog over the list) | `AutomationFailureDetail`, with Edit, Disable (`toggleJob(id, false)`) and Retry (`runJobNow`) | Clicking a failing row's status (`onOpenFailure`) |

### Data flow

1. On mount `AutomationsSection` and `AutomationSettingsView` call `useCronStore.loadJobs()`, which calls `listCronJobs` → `cron_list_jobs`. Both also mount `useCronEvents()`, as does `RunsView`.
2. `useCronEvents()` listens on `orion://cron/update`. It accepts `jobStarted`, `jobCompleted`, `jobFailed` and `jobAutoDisabled`, maps the `cronJob*` aliases of those four names onto them, and passes the result to the matching `cronStore` handler. It ignores the other known event types on that channel and logs a warning for an unknown one.
3. `CronRunHistory.tsx` and `AutomationSettingsView` mount `useCronRunEventsListener()` (`src/hooks/useCronRunEventsListener.ts`), which listens on the same channel and appends `cronRunEvent` envelopes to `cronRunEventsStore` by `runId`. A finished run with no events in the store and an events JSONL path is replayed with `getCronRunEvents` → `get_cron_run_events`. Both paths keep at most `MAX_EVENTS_PER_RUN` (500) events per run and drop the oldest.
4. Row and detail actions go through `cronStore`: pause or resume is `toggleJob` → `updateCronJob` → `cron_update_job`; delete is `deleteJob` → `cron_remove_job`; run now is `runJobNow` → `cron_run_now`, with an optimistic `runningAtMs` that is reverted on failure. `toggleJob`, `deleteJob` and `runJobNow` each show a toast on success and on failure; `loadJobs` failure sets `cronStore.error` and shows no toast. Cancel in `CronRunHistory.tsx` calls `cancelCronRun` → `cron_cancel_run` directly, not through the store.
5. The Rust commands are in `src-tauri/src/commands/cron.rs`. `orion://cron/update` is emitted by `src-tauri/src/sidecar/cron_service.rs`.

### Create and edit go through chat

The view has no job form. "New automation" and the example hint call `navigateToChat` in `AutomationsSection` with the message `/create-automation` (plus example text for the hint). Edit in `AutomationSettingsView` stages a prompt with an `automationContext`. Both paths create a session with `createSession('adhoc')`, make it the active session, stage the prompt in `pendingPromptStore` and call `router.push('/')`; `ChatColumn` consumes the pending prompt. Neither path sets `viewMode`. Started from the Automations view (already on `/`), `viewMode` stays `automations`, and `ChatColumn` stays mounted but hidden.

The two paths fail differently. The list path stages the prompt only after `createSession` succeeds; on failure it shows the toast "Failed to start automation session" and does not navigate. The edit path stages the prompt first; on failure it only logs the error and still calls `router.push('/')`.

## Changing a surface safely

- **New main view.** Add the value to `ViewMode`, add a case to `ActiveView` and the value to `NON_CHAT_VIEWS` in `AppShell.tsx`, and decide whether it belongs in `FULL_PAGE_VIEWS`. A value missing from `NON_CHAT_VIEWS` never renders: `isChatView` stays true, so `ActiveView` is not mounted and the chat column shows instead. A value in `FULL_PAGE_VIEWS` closes the canvas in `setViewMode`. The rules are in [frontend-app-shell.md](frontend-app-shell.md).
- **New sidebar item.** Call both `setViewMode(...)` and `exitProjectView()`. Without `exitProjectView()` a project landing stays on screen, because it overrides `viewMode`.
- **New Settings section.** Add a row to `SETTINGS_SECTIONS` and a matching `activeSection === '<id>'` branch in `src/app/settings/page.tsx`. A row with no branch shows an empty page. A row that should leave Settings needs `redirect`, not a branch. Redirect rows are left out of `SECTION_IDS`, so `useSettingsHash` maps their hash to `DEFAULT_SECTION`.
- **Leaving Settings for a main view.** Set the store, then `router.push('/')`. Setting only the store leaves the user on `/settings` until they press the back link.
- **Retiring a surface.** Grep for the component, its store actions and every `setViewMode('<value>')` writer before deleting. Then update this doc and `DESIGN.md` §12 and §14.

## Key files

| Path | Owns |
|---|---|
| `src/components/sidebar/Sidebar.tsx` | Sidebar nav items and their `viewMode` writes |
| `src/components/sidebar/SidebarProfileBar.tsx` | Profile menu: Settings, What's New, Report a Bug, Legal, Sign Out |
| `src/stores/layoutStore.ts` | `ViewMode`, `FULL_PAGE_VIEWS`, `isCanvasSuppressedView`, terminal state |
| `src/components/layout/AppShell.tsx` | Gates, `ActiveView`, `NON_CHAT_VIEWS`, shell-level dialogs and banners |
| `src/app/settings/page.tsx` | Settings section rendering and redirect handling |
| `src/components/settings/settings-sections.ts` | Settings nav registry, `HASH_ALIASES`, `DEFAULT_SECTION` |
| `src/components/automations/AutomationsColumn.tsx` | Automations sub-view state |
| `src/components/settings/AutomationsSection.tsx`, `AutomationSettingsView.tsx`, `CronRunHistory.tsx`, `RunDetail.tsx`, `AutomationFailureDetail.tsx` | Automations list, detail, runs and failure UI |
| `src/stores/cronStore.ts`, `src/stores/cronRunEventsStore.ts`, `src/hooks/useCronEvents.ts`, `src/hooks/useCronRunEventsListener.ts` | Automations state and the `orion://cron/update` subscriptions |
| `src/components/studio/StudioColumn.tsx`, `src/stores/studioStore.ts` | Studio tab switching |
| `src/components/providers/KeyboardShortcutProvider.tsx` | Global shortcuts and the bug report modal |
| `src/components/modals/CommandPaletteModal.tsx` | Command palette commands |
| `src/stores/galleryStore.ts` | The only writers of `gallery` and `canvas-app` |

## Related docs

- [frontend-app-shell.md](frontend-app-shell.md): routes, `viewMode`, project landing, Settings round trip
- [frontend-stores.md](frontend-stores.md): store inventory
- [tauri-command-surface.md](tauri-command-surface.md): the Tauri commands named here
- [ipc-event-reference.md](ipc-event-reference.md): the events named here
- [cron-engine-routing.md](cron-engine-routing.md): how a scheduled job runs
- [app-shell-layout.md](../design/reference/app-shell-layout.md): sizes and breakpoints of the shell
- [DESIGN.md](../../DESIGN.md): §12 (surface rules) and §14 (component directory to design section)

Per-surface depth (Marketplace, Studio, Memory, Canvas, onboarding) is linked from the rows above.
