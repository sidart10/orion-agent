> Last verified against code: **2026-11-11**.

# Frontend app shell and navigation

This doc covers how the webview app is put together: the Next.js static export and its routes, the provider stack in `src/app/layout.tsx`, the gates and providers inside `AppShell`, the navigation model (which screens are routes and which are `viewMode` values in a store), how the sidebar, main pane and canvas pane are composed, and the order in which all of this boots. Read it before you add a screen, add a provider, or move a gate. Pixel sizes and breakpoints are in [app-shell-layout.md](../design/reference/app-shell-layout.md). What each surface does is in [product-surface-map.md](product-surface-map.md). The streaming machine behind `StreamingProvider` is in [frontend-streaming-pipeline.md](frontend-streaming-pipeline.md), the stores are in [frontend-stores.md](frontend-stores.md), and the first-run wizard is in [onboarding.md](onboarding.md).

## Static export

`next.config.ts` sets `output: 'export'`, `images.unoptimized: true` and `reactCompiler: true`. `npm run build` runs `next build --webpack` and writes the static site to `out/`. `src-tauri/tauri.conf.json` points `build.frontendDist` at `../out` and `build.devUrl` at `http://localhost:3000`, with `beforeDevCommand` set to `npm run dev` (`next dev --webpack`). The single window entry in `app.windows` declares no `url`.

Consequences of the static export that the code already works around:

- There is no server. Every page is a client page or a client component inside a static shell.
- A dynamic path segment such as `[entityId]` cannot serve ids that are only known at runtime. `/memory/near` therefore takes its entity as a query parameter (`?entityId=`), and its page wraps the client component in `<Suspense>` because `useSearchParams()` needs one under export.
- `next/dynamic` options must be an inline object literal. `src/app/settings/page.tsx` notes that a shared const breaks `next build`.

## Routes

List the routes with:

```bash
find src/app -name page.tsx
```

| Route | Page | What it renders | Inside `AppShell`? |
| --- | --- | --- | --- |
| `/` | `src/app/page.tsx` | `<AppShell />`. Every main surface lives here and is chosen by `viewMode`. | Yes |
| `/settings` | `src/app/settings/page.tsx` | `SettingsLayout` with one section, chosen by the URL hash. | No |
| `/settings/memory` | `src/app/settings/memory/page.tsx` | Calls `router.replace('/settings#memory')` on mount and renders `MemorySettingsView` until the replace lands. | No |
| `/explore` | `src/app/explore/page.tsx` | `ExploreView` on its own. The page comment calls it a deep-link and dev fallback; the shell reaches Explore through `viewMode`. | No |
| `/ask` | `src/app/ask/page.tsx` | `AskArchive` on its own. Deep-link and dev fallback. | No |
| `/memory/near` | `src/app/memory/near/page.tsx` | `MemoryNearClient`: the two-hop local graph for `?entityId=`, or an empty state when the parameter is missing. Clicking a node pushes `/memory/near?entityId=<id>`. | No |
| `/memory/filter-demo` | `src/app/memory/filter-demo/page.tsx` | An engineering page that runs `memoryEdgeQueryComposed` from the `FilterChipBar` query. Nothing links to it. It shows a warning banner unless `NEXT_PUBLIC_ORION_ENABLE_EDGES_AUDIT` is `1` in a production build; it renders in every build. | No |

`src/app/error.tsx` is the route-segment error boundary: it reports to Sentry with tag `boundary: 'route'` and offers "Try again" (`reset`). `src/app/global-error.tsx` replaces the root layout when the layout itself throws; it carries its own `<html>`, inline fallback styles, and reports through a dynamic `@sentry/browser` import with tag `boundary: 'global'`.

A page outside `/` gets only the root-layout providers. It has no auth gate, no `VaultProvider`, no `DatabaseProvider`, no `ParaProvider`, no consent or onboarding gate, and no sidebar. Code on those pages must not call `useVault()`, `useDatabaseStatus()` or `useParaStatus()`, which throw outside their providers.

## Root layout and its provider stack

`src/app/layout.tsx` renders the `<html>` element with the Inter font variable, `data-orion-theme="parchment"` and `suppressHydrationWarning`. In `<head>` it adds a `color-scheme` meta tag and an inline script (`themeFlashPreventionScript`) that runs before hydration. The script reads `localStorage['orion-theme']` (`parchment` or `obsidian`), falls back to the legacy `theme-preference` key, and sets `data-orion-theme` and the `light`/`dark` class on `<html>`. Theme mechanics after that are in [theme-cascade.md](../design/reference/theme-cascade.md).

The body nests the providers in this order, outermost first:

| # | Provider | File | What it does at mount |
| --- | --- | --- | --- |
| 1 | `SentryProvider` | `src/components/providers/SentryProvider.tsx` | Sets the `app-launch-start` performance mark and calls `initSentry()`. Every 5 s it calls `reinitSentry()` until Sentry is initialized or the user is opted out. |
| 2 | `AuthProvider` | `src/components/auth/AuthProvider.tsx` | Calls `useAuth()`, which subscribes to Firebase `onIdTokenChanged` and writes `user`, `loading` and `error` into `useAuthStore`. Renders no UI. The auth lifecycle is in [credentials-and-auth.md](credentials-and-auth.md). |
| 3 | `ThemeProvider` | `src/components/providers/ThemeProvider.tsx` | Calls `useThemeStore().initializeTheme()`, and in `system` mode listens to `prefers-color-scheme`. |
| 4 | `ExternalLinkProvider` | `src/components/providers/ExternalLinkProvider.tsx` | A capture-phase document click listener. A click on an `<a>` whose `href` starts with `http://`, `https://` or `mailto:` is cancelled and opened with `openUrl` from `@tauri-apps/plugin-opener` (falling back to `window.open`). Any other `href` is not intercepted. |
| 5 | `KeyboardShortcutProvider` | `src/components/providers/KeyboardShortcutProvider.tsx` | Registers the global shortcuts through `useKeyboardShortcuts`, owns the command-palette and bug-report open state (`useKeyboardShortcutContext`), and renders `BugReportModal`. |
| 6 | `UpdateProvider` | `src/components/providers/UpdateProvider.tsx` | Holds the updater state that consumers read through `useUpdateController()`. In Tauri, and outside its preview mode, it reads the app version and runs an automatic check after `autoCheckDelayMs` (default 5000 ms). See [auto-update.md](../development/auto-update.md). |
| 7 | `StreamingProvider` | `src/components/providers/StreamingProvider.tsx` | Runs `useStreamingMachineWrapper()` and exposes it two ways: `useStreamingContext()` (re-renders the consumer on every stream tick) and the stable `useStreamingStore()` / `useStreamingSelector()` handle. |

Inside `StreamingProvider` the layout renders the page (`children`), then `CommandPaletteModal` and the `sonner` `Toaster` (`position="bottom-right"`). Both are therefore present on every route.

Why `StreamingProvider` sits in the root layout: `/` and `/settings` are different pages, so going to Settings unmounts `AppShell`. The streaming machine lives above the page, so its subscription and in-memory messages survive the round trip `/` → `/settings` → `/`. Moving it into `AppShell` would tear the machine down on every Settings visit.

## Inside `AppShell`: the gates

`AppShell` (`src/components/layout/AppShell.tsx`) decides what fills the window before any app chrome appears. It checks, in this order:

1. **App config guard.** `useAppConfigGuard()` (`src/hooks/useAppConfigGuard.ts`) invokes the Tauri command `check_app_config` (`src-tauri/src/commands/config.rs`) and caches whatever result the command returns at module level, so later mounts in the same process skip the IPC. `kill_switch` renders `KillSwitchOverlay`. `update_required` renders `UpdateRequiredOverlay` with `minVersion` and `currentVersion`. The command fails open itself: a missing auth config, direct-API mode, an HTTP error, a non-2xx response or an unparseable body all return `safe_defaults()` (no kill switch, no update required). That result is a success to the hook, so it is cached as `ok` for the rest of the process and no toast appears. Only when the `invoke` call itself rejects (for example outside Tauri) does the hook set status `ok` and `configFetchFailed`, which makes `AppShell` show an 8-second info toast; that path is not cached, so the next mount invokes again.
2. **Loading.** While the config status is `loading` or `useAuthStore.loading` is true, `AppShell` shows a spinner. If auth is loading and `useAuthStore.error` is set, it shows an "Authentication needs attention" alert with the error text instead. `useAuth()` sets loading back to true together with an error when a sign-in or sign-out lifecycle step fails, so this alert stays up until auth recovers.
3. **Sign-in.** No `user` renders `SignInScreen`.
4. **Signed in.** `AppShell` renders the per-user provider tree below.

```text
VaultProvider key={uid}
  DatabaseProvider
    ParaProvider
      OnboardingGate
        AppShellContent
```

| Layer | File | Blocks children? | Failure behaviour |
| --- | --- | --- | --- |
| `VaultProvider` | `src/components/providers/VaultProvider.tsx` | Yes. Shows "Loading your vault..." until ready. | Calls `ensureVaultDirs(uid)` and `setActiveVault(uid)`, then `setVault` in `useVaultStore` and `setVaultRoot`. If `check_vault_migration_needed` returns true it renders `VaultMigrationScreen` and re-runs init when that completes. An error shows the message and a Retry button. A failed migration check is ignored. Outside Tauri it renders children with no vault context. |
| `DatabaseProvider` | `src/components/providers/DatabaseProvider.tsx` | Yes. Shows "Initializing database..." | Opens the vault DB from `useVaultStore.paths.dbPath` (`db.close()` then `db.initWithVaultPath()`), then registers the request-registry shutdown hook. If the singleton is already open on that path it starts `ready` synchronously. With no DB path (sign-out in progress) it skips init and stays on its loading screen. Outside Tauri it goes straight to `ready`. An error shows "Database Error" with Retry. After `ready` it runs deferred work: hydrate the onboarding tour store, reconcile the service catalog, subscribe to checkpoint events, register PARA slash commands, subscribe to skill-changed events. Details: [frontend-database-layer.md](frontend-database-layer.md). |
| `ParaProvider` | `src/components/providers/ParaProvider.tsx` | No while initializing; yes on error. | Runs `initPathService()` and `initializeParaFilesystem()` in the background and renders children at once. Components that need PARA paths check `isPathServiceReady()`. An error renders "Workspace Setup Failed" with Retry in place of the whole subtree, so an init failure that lands after the app has rendered replaces the app. `NEXT_PUBLIC_PARA_INIT=false`, or running outside Tauri, skips init. `useParaSync` is called with `enabled` true once status is `ready`. |
| `OnboardingGate` | `src/components/onboarding/OnboardingGate.tsx` | Yes. Renders a blank full-screen cover while it decides. | Renders `OnboardingWizard` or the app. Any error in its checks lets the app through. See [onboarding.md](onboarding.md). |

`key={authUser.uid}` on `VaultProvider` remounts the whole per-user tree when the signed-in account changes. Sign-out resets the stores through `resetAllStores()` in `src/lib/store-reset.ts`, which includes `useLayoutStore.reset()`.

There is no Terms and Privacy consent gate. It was removed on 2026-12-19 (#743); see [legal-text-and-consent.md](../development/legal-text-and-consent.md).

## `AppShellContent`: the chrome

`AppShellContent` runs the app-wide hooks once:

| Hook or effect | Purpose |
| --- | --- |
| `useSessionLoader()` | Loads the session on launch. See [frontend-session-lifecycle.md](frontend-session-lifecycle.md). |
| `useNotificationListener()` | Listens for sidecar notification events. |
| `useEntityNavigation()` | The single `orion:navigate-entity` window-event listener. A `project` entity that resolves calls `useProjectStore.enterProjectView(id)` and `setViewMode('chat')`. Other entity types are ignored, so the user stays on Explore. |
| `useBillingStore.startBalancePolling()` | Starts on mount, stops on unmount. |
| `switchCanvasSession(conversationId)` | Swaps canvas state when the active session's `conversationId` changes. |
| `orion:new-session` listener | Runs `handleNewSession`. `KeyboardShortcutProvider` dispatches this event for Cmd+N, and `CommandPaletteModal` dispatches it for "New chat". This is the only listener, so on any route other than `/` both do nothing. |

Two null-rendering or narrow hosts keep per-tick streaming re-renders out of the shell. `StreamingSideEffectsHost` reads `activityStream` through `useStreamingSelector` and runs `useCanvasToolInterceptor` and `useBackgroundNotifications`. `ChatColumnHost` is the only shell component that calls `useStreamingContext()`; it passes the result to `ChatColumn`. `AppShellContent` itself reads only the stable `useStreamingStore()` handle and calls `getSnapshot()` inside event handlers. If you consume `useStreamingContext()` anywhere else in the shell, that component re-renders on every stream tick.

After the main layout `AppShellContent` renders four app-wide hosts: `AttachmentSwitchDialog` (when a project-dashboard session switch would drop unsent attachments), `ArchiveOpenTasksDialog`, `GlobalSurroundingPopoverHost` and `ByokFailureBanner`.

## Navigation model

There is one real route for the app (`/`) and one for Settings (`/settings`). Every other main surface is view state.

### `viewMode`

`useLayoutStore.viewMode` (`src/stores/layoutStore.ts`) picks the main pane. It starts as `chat` and is not persisted. Read the current union with:

```bash
rg -n -A9 "export type ViewMode" src/stores/layoutStore.ts
```

| `viewMode` | Main pane | In `FULL_PAGE_VIEWS` (closes canvas on entry) | Canvas suppressed (`isCanvasSuppressedView`) | Set by |
| --- | --- | --- | --- | --- |
| `chat` | `ChatColumn` (it shows `LaunchpadView` while the conversation has no messages, no open question and no error) | No | No | New Session, session switch, entity navigation, many "open in chat" actions |
| `resources` | `LibraryColumn` (lazy) | No | No | Sidebar "Library", Settings archive actions |
| `explore` | `ExploreView` (lazy) | Yes | Yes | Sidebar "Explore" |
| `studio` | `StudioColumn` (lazy) | Yes | Yes | Sidebar "Studio", Settings "Agents" redirect row, `ConnectionsSection` |
| `automations` | `AutomationsColumn` (lazy) | Yes | Yes | Sidebar "Automations", Settings "Automations" redirect row, `ChatColumn` |
| `marketplace` | `MarketplaceColumn` (lazy) | Yes | Yes | Sidebar "Marketplace" |
| `gallery` | `CanvasGallery` (lazy) | Yes | Yes | Only `galleryStore.closeApp()`, which runs from `CanvasAppView` |
| `canvas-app` | `CanvasAppView` (lazy), full width | Yes | No | Only `galleryStore.openAsApp()`, which runs from a gallery `ArtifactCard` |

The sidebar has no Gallery item, so `gallery` and `canvas-app` have no entry point from the running UI today. Find every writer with:

```bash
rg -n "setViewMode\(" src
```

`setViewMode(mode)` calls `useCanvasStore.closeCanvas()` first when `mode` is in `FULL_PAGE_VIEWS`, then sets the mode. It does not touch the project landing; every sidebar item calls `useProjectStore.exitProjectView()` next to `setViewMode`. `navigateToChat()` does both in one call, but nothing outside the store calls it today.

### Project landing

`useProjectStore.isViewingProjectLanding` overrides `viewMode`. When it is true and the current project resolves, the main pane shows `ProjectDashboard` and the right rail shows `ProjectContextSidebar`, whatever `viewMode` says. `enterProjectView(projectId)` sets it; `exitProjectView()` clears it and keeps `currentProjectId` so the sidebar can highlight the project. Callers of `enterProjectView`: `ProjectsSection`, `PinnedSection`, `ChatColumn` and `useEntityNavigation`. Any navigation that should leave a project page must call `exitProjectView()`; setting `viewMode` alone leaves the dashboard on screen.

### Settings

Settings is a route, not a view. It is opened with `router.push('/settings')` or `/settings#<section>` from the sidebar profile bar, the command palette, Cmd+, billing and usage prompts in chat (`ChatColumn`, `AgentInterruptStack`), and the canvas HTML preview (`/settings#design`). `ChatInput` also links `/settings#models` through a `next/link` `Link`. Find every opener with `rg -n "/settings" src`.

`useSettingsHash()` (`src/hooks/useSettingsHash.ts`) maps the hash to a section. It starts at `DEFAULT_SECTION` (`account`), reads the hash after mount, and reads it again on the next macrotask, because a cross-page `router.push` commits the URL after the page's mount effect. `HASH_ALIASES` maps retired hashes to current ones. `setSection` writes the hash with `history.replaceState`. List the sections and aliases in `src/components/settings/settings-sections.ts`.

A section with a `redirect` field is not hash-addressable. Clicking it sets `viewMode` to the redirect view, calls `exitProjectView()` and pushes `/`. The archive-rules section uses the same pattern to land on the Library's archive surface (`/#stale-candidates`). To leave Settings for a main surface, set the store first and then push `/`; the store survives the route change and `AppShell` reads it on remount.

### What survives the trip to Settings and back

Going to `/settings` unmounts `AppShell` and the per-user provider tree. Coming back remounts them:

- Zustand stores, including `viewMode`, keep their values. They are module singletons.
- The streaming machine keeps running in `StreamingProvider`.
- `useAppConfigGuard` serves the cached result with no IPC.
- `DatabaseProvider` starts `ready` when the DB singleton is still open on the same path.
- `VaultProvider` starts in `loading` again and re-runs `ensureVaultDirs` and `setActiveVault`, so its loading screen shows until those return.
- `OnboardingGate` re-runs its checks (blank cover) before `AppShellContent` mounts again.

## Composition of the main window

`AppShellContent` renders one row: the left `Sidebar`, then the main area inside `AppErrorBoundary` (`fallbackLabel="Chat panel encountered an error"`, reports to Sentry). Breakpoint flags come from `useBreakpoint()` in `src/hooks/useMediaQuery.ts`; the sizes are in [app-shell-layout.md](../design/reference/app-shell-layout.md).

**Sidebar.** With `isSidebarOverlay` the sidebar is a fixed overlay opened by `HamburgerMenu`, with a `Backdrop` that closes it. Otherwise it is in flow and collapsed when the breakpoint forces it (`isSidebarCollapsed`) or the user collapsed it (`isSidebarManuallyCollapsed`, Cmd+[). The expanded width is `useLayoutStore.sidebarWidth`, clamped between `SIDEBAR_WIDTH_MIN` and `SIDEBAR_WIDTH_MAX` and stored in `localStorage['orion-sidebar-width']`. `Sidebar.tsx` holds the New Session button, the five nav items, `GettingStartedPill`, `PinnedSection`, `ProjectsSection`, `SessionSelector` and `SidebarProfileBar`.

**Main area.** The chat column is always mounted. `ChatColumnHost` sits in a wrapper that is `hidden` whenever another surface is active, so returning to chat does not remount `ChatColumn` or re-render its history. `isChatView` is false when the project landing is showing or `viewMode` is in the local `NON_CHAT_VIEWS` set; in that case `ActiveView` renders beside the hidden chat. `NON_CHAT_VIEWS` must list every case in `ActiveView`'s switch, because the switch's default case returns `null` and relies on chat being visible.

**Right rail.** `ContextSidebar`, or `ProjectContextSidebar` on a project landing, renders only when `viewMode` is `chat` or the project landing is showing. When the canvas opens, `AppShellContent` collapses the context rail; when the canvas closes it re-expands the rail only if the shell was the one that collapsed it.

**Canvas.** The main area takes one of two shapes:

| Shape | When | Structure |
| --- | --- | --- |
| Resizable | `isCanvasOpen` and not `isCanvasOverlay` and `viewMode !== 'canvas-app'` and not `isCanvasSuppressedView(viewMode)` | A `react-resizable-panels` `Group` with a `chat` panel (chat host, `ActiveView`, right rail), `CanvasResizeHandle`, and a `canvas` panel holding `CanvasColumn isResizable`. The split is persisted under the `useDefaultLayout` id `orion-canvas-split-v1`, except while the canvas is fullscreen. An effect calls `setLayout` with `{ chat: 0, canvas: 100 }` while the canvas is fullscreen and `{ chat: 50, canvas: 50 }` otherwise; it runs when fullscreen toggles and when the resizable shape is entered. Leaving the resizable shape while fullscreen turns fullscreen off. |
| Flat | Every other case | A flex row with the chat host, `ActiveView`, the right rail, and `CanvasColumn` with `isOverlay` and `isFullWidth` from the breakpoint. `CanvasColumn` is skipped when `isCanvasSuppressedView(viewMode)` is true. |

`ActiveView` therefore appears at two render sites, one per shape. Keep both in sync when you change its props.

The canvas has two guards against showing on a full-page view. `setViewMode` closes it on entry to a `FULL_PAGE_VIEWS` mode. `isCanvasSuppressedView` blocks rendering however `isCanvasOpen` became true (a session switch, an agent canvas tool, a background run). `tests/unit/stores/layout-canvas-suppression.spec.ts` pins the relation between the two. `switchCanvasSession` in `src/stores/canvasStore.ts` restores a saved canvas state but sets `isCanvasOpen` to false when the current `viewMode` is in `FULL_PAGE_VIEWS`, so a session switch on `canvas-app` also leaves the canvas closed. `resources` is in neither set, so the canvas can stay open beside the Library. Canvas internals are in [canvas-panel.md](canvas-panel.md).

## New Session

`handleNewSession` in `AppShellContent` runs for the sidebar button, `GettingStartedPill`, Cmd+N and the command palette's "New chat":

1. If the active session is ephemeral and has no messages in the store or the streaming snapshot and no active request, it only sets `viewMode` to `chat` and exits the project landing. No new session is created.
2. Otherwise it builds an ephemeral session in memory: `orion-adhoc-{uuid}` and `conv_adhoc-{uuid}`, `ephemeral: true`. If `useProjectStore.currentProjectId` is set, the session gets `type: 'project'` and that project. `exitProjectView()` keeps `currentProjectId`, so a New Session started after leaving a project page still inherits that project.
3. It calls `setActiveSession`, sets `viewMode` to `chat` and calls `exitProjectView()`. Nothing is written to the database and the session is not added to the recent list. The session persists on its first reply. See [orion-session-tables.md](orion-session-tables.md).
4. If any step throws, it logs the error and calls `reset()` on the streaming snapshot.

From a project dashboard, starting a session instead calls `createSession('project', projectId)` over IPC, stores the typed message in `usePendingPromptStore`, and switches to chat. Selecting a project session calls `load_session`, guarded by the attachment dialog and a re-entry flag.

## Boot order

On a cold start of `/`:

1. The inline theme script sets the theme class and attribute.
2. The root-layout providers mount: Sentry init and launch mark, the Firebase auth subscription, theme init, the link interceptor, the shortcuts, the updater (auto-check after 5 s in Tauri), the streaming machine.
3. `AppShell` waits for the config guard and auth. It shows the overlay, spinner, auth alert or sign-in screen as needed.
4. `VaultProvider` activates the user's vault.
5. `DatabaseProvider` opens the vault DB, registers the shutdown hook, sets status `ready`, then sets the `app-launch-end` mark and logs the launch time. Once children render it starts its deferred work.
6. `ParaProvider` starts PARA init in the background.
7. `OnboardingGate` decides between the wizard and the app.
8. `AppShellContent` mounts: session loader, listeners, balance polling, sidebar, main area.

The Rust and sidecar side of startup is in [app-lifecycle.md](app-lifecycle.md).

## Changing the shell safely

- **New main surface.** Add the value to `ViewMode`. Add a `case` to `ActiveView` (lazy-load it like the others). Add it to `NON_CHAT_VIEWS`; a value missing there keeps `isChatView` true, so `ActiveView` is never mounted and the chat column shows instead. Decide whether it belongs in `FULL_PAGE_VIEWS`; if it does, the canvas closes on entry and is suppressed there. Add a nav item that also calls `exitProjectView()`. Extend `tests/unit/stores/layout-canvas-suppression.spec.ts`.
- **New route.** Only for a deep link or a dev page. The route renders without the per-user providers and without the auth gate. A dynamic segment will not work for runtime ids under `output: 'export'`; use a query parameter.
- **New provider.** If it must survive the trip to Settings or wrap every route, put it in `layout.tsx`. If it needs the signed-in user, the vault or the database, put it in the `AppShell` tree below the layer it depends on. A hook that calls `useDatabaseStatus()` above `DatabaseProvider` throws.
- **New gate.** Put it above `AppShellContent` and below the providers it reads, as `OnboardingGate` does, so that the content's hooks stay unconditional.
- **Shortcuts.** Global shortcuts are registered in one array in `KeyboardShortcutProvider`. Escape closes, in priority order, the command palette, the bug report, the terminal, then the canvas.
- **Stores in the shell.** Zustand selectors that return a new object need `useShallow`, as the layout selector in `AppShellContent` does.

## Key files

| Path | Owns |
| --- | --- |
| `next.config.ts` | Static export, React Compiler, webpack aliases and the dev source-map workaround |
| `src/app/layout.tsx` | Root `<html>`, theme flash script, root provider stack, global modals and toaster |
| `src/app/page.tsx` | `/`, renders `AppShell` |
| `src/app/settings/page.tsx` | `/settings`, hash-routed sections and the redirects back to `/` |
| `src/app/error.tsx`, `src/app/global-error.tsx` | Route and root error boundaries |
| `src/components/layout/AppShell.tsx` | Gates, per-user provider tree, `AppShellContent`, `ActiveView`, `NON_CHAT_VIEWS`, New Session |
| `src/components/layout/AppErrorBoundary.tsx` | Error boundary around the main area |
| `src/stores/layoutStore.ts` | `ViewMode`, `FULL_PAGE_VIEWS`, `isCanvasSuppressedView`, sidebar and context-rail state, terminal state |
| `src/stores/projectStore.ts` | Project landing (`enterProjectView`, `exitProjectView`) |
| `src/components/sidebar/Sidebar.tsx` | Nav items, sidebar resize, overlay behaviour |
| `src/components/providers/` | Root-layout and per-user providers |
| `src/hooks/useAppConfigGuard.ts` | Kill switch and forced-update check |
| `src-tauri/src/commands/config.rs` | `check_app_config` and its fail-open `safe_defaults()` |
| `src/hooks/useSettingsHash.ts`, `src/components/settings/settings-sections.ts` | Settings hash routing |
| `src/hooks/useEntityNavigation.ts` | `orion:navigate-entity` listener |
| `src/hooks/useMediaQuery.ts` | `useBreakpoint()` flags |

## Related docs

- [app-shell-layout.md](../design/reference/app-shell-layout.md): pane sizes and breakpoints
- [product-surface-map.md](product-surface-map.md): what each surface is for
- [frontend-streaming-pipeline.md](frontend-streaming-pipeline.md): the machine behind `StreamingProvider`
- [frontend-stores.md](frontend-stores.md): store inventory and sign-out reset
- [frontend-database-layer.md](frontend-database-layer.md): what `DatabaseProvider` opens
- [frontend-session-lifecycle.md](frontend-session-lifecycle.md): session load and switch
- [vault-path-model.md](vault-path-model.md): what `VaultProvider` activates
- [onboarding.md](onboarding.md): `OnboardingGate` and the wizard
