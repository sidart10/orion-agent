> Last verified against code: **2026-11-11**.

# Marketplace frontend

This doc covers the Marketplace view in the webview: how it is reached, which screens it shows, where the catalog comes from, what the user sees before installing, the install and update consent dialogs, which Tauri commands each action calls, and how failures surface. Read it before changing anything under `src/components/marketplace/`, `src/stores/marketplaceStore.ts`, `src/lib/plugins/` or `src/lib/ipc/plugins.ts`. The trust rules (the `verified` tier, commit pins, the unverified-source gate, install-command consent, verify-on-load) are in [plugin-trust-model.md](plugin-trust-model.md). What the sidecar does on install, update, uninstall and toggle, and how an installed plugin takes effect, is in [plugins-runtime.md](plugins-runtime.md). The Tauri side of the commands is in [tauri-command-surface.md](tauri-command-surface.md).

## Entry point

1. The sidebar "Marketplace" item (`src/components/sidebar/Sidebar.tsx`) calls `useLayoutStore.getState().setViewMode('marketplace')` and `useProjectStore.getState().exitProjectView()`.
2. `ActiveView` in `src/components/layout/AppShell.tsx` renders the lazily imported `MarketplaceColumn` for `viewMode === 'marketplace'`. `marketplace` is one of the `NON_CHAT_VIEWS`, so the chat column stays mounted but hidden. A project landing takes priority over every view mode. See [frontend-app-shell.md](frontend-app-shell.md).
3. `MarketplaceColumn` picks one of three screens from `useMarketplaceStore`:

| Condition (checked in order) | Screen |
| --- | --- |
| `selectedBrowseItem` is set and `!selectedBrowseItem.isInstalled` | `PreInstallDetail` |
| `selectedPluginName` is set | `AgentDetailPage` (installed plugin detail) |
| otherwise | `MarketplaceBrowse` |

`MarketplaceBrowse` holds two tabs, `installed` and `browse` (`activeTab`, initial value `installed`). `MarketplaceHeader` renders one ghost button that switches to the other tab. Both tabs sit under the same "Marketplace" header.

## State

All marketplace state lives in `useMarketplaceStore` (`src/stores/marketplaceStore.ts`) except the dialog state, which is local `useState` in the dialog components.

| Store slice | Filled by | Source |
| --- | --- | --- |
| `plugins`, `loading`, `error` | `loadPlugins` | `listPlugins()` in `src/lib/plugins/plugin-manager.ts` |
| `browseItems`, `featuredItems`, `browseLoading`, `browseError` | `loadBrowseItems` | `listMarketplacePlugins()` plus `BROWSE_CATALOG` |
| `selectedPluginName`, `selectedDetail`, `detailLoading`, `detailError`, `detailSection` | `selectPlugin` | `getPluginDetail(name)` |
| `expandedItem`, `viewerContent`, `viewerFilePath`, `viewerLoading`, `viewerMode` | `loadFileContent` | `readPluginFileContent(installPath, kind, name)` |
| `selectedBrowseItem` | `selectBrowseItem` | a `MarketplaceItem` from the browse grid |
| `searchQuery` | `setSearchQuery` | the Browse search input |

`activeCategory`, `sortBy` and `filteredBrowseItems()` are in the store, but `MarketplaceBrowse` does not use them: it filters by a UI-local `BrowseTypeFilter` from `CategoryPills` and by `searchQuery` in its own `useMemo`.

`resetAllStores()` (`src/lib/store-reset.ts`) calls `useMarketplaceStore.getState().reset()` on sign-out. `useCommandAutocomplete` (`src/hooks/useCommandAutocomplete.ts`) also reads `plugins` and calls `loadPlugins` and `selectPlugin`, so the slash-command palette and the Marketplace share this store. A plugin the palette selects stays in `selectedPluginName`, so the next visit to the Marketplace opens on that plugin's detail page instead of `MarketplaceBrowse`. Only `selectPlugin(null)` (the detail page's back and uninstall actions) or `reset()` clears it. Store conventions are in [frontend-stores.md](frontend-stores.md).

### Reads go to disk, writes go to the sidecar

- Every read of installed plugins is a direct file read through `@tauri-apps/plugin-fs` in `src/lib/plugins/plugin-manager.ts`. `readRegistry` reads `<getOrionRoot()>/.orion/plugins/installed_plugins.json` and returns `{ version: 1, plugins: [] }` when the file is missing or is not valid JSON. `listPlugins` and `getPluginDetail` then read each plugin's manifest (`.claude-plugin/plugin.json`, else a root `plugin.json`), `CONNECTORS.md`, `skills/<name>/` folders and `agents/*.md` files.
- Every write goes through a Tauri command in `src/lib/ipc/plugins.ts`. `setPluginEnabled` in `plugin-manager.ts` is a re-export of `togglePlugin` from that module. The frontend never writes the registry file.

The frontend `parseConnectorsMd` in `plugin-manager.ts` is a separate parser from the sidecar's `parseConnectorsMd` (`src-tauri/sidecar/plugins/connector-resolver.mjs`). It keeps any table row with at least four cells whose fourth cell is `mcp-http` or `mcp-stdio`, without looking for a `## Categories` heading. The counts the UI shows can therefore differ from what the runtime loads.

## Catalog source (Browse tab)

`loadBrowseItems` runs from an effect in `MarketplaceBrowse` whenever it mounts or `activeTab` changes while `activeTab` is `browse`:

1. If `plugins` is empty and not loading, await `loadPlugins()`.
2. Import `BROWSE_CATALOG` from `src/lib/plugins/browse-catalog.ts`. It is an empty array.
3. Call `listMarketplacePlugins()` (default marketplace `orion-official`), which invokes `plugin_list_marketplace`. The sidecar syncs the clone when its index is stale and lists it (see [plugins-runtime.md](plugins-runtime.md#marketplace-sync)). A returned `syncError` is logged with `logger.warn` and not shown. A thrown error is logged and leaves the curated list empty; no error banner is set.
4. Map each listing with `curatedListingToMarketplaceItem` (`src/lib/plugins/marketplace-mapper.ts`): `id` and `name` are the manifest name, `marketplace: 'orion-official'`, `dirName`, `sourceKind: 'curated-marketplace'`, `installState: 'installable'`, `isFeatured: true`, pricing `FREE`, `creator.name` from `author` (default `Orion`), and the agent, skill and connector counts (default 0).
5. Drop any `BROWSE_CATALOG` plugin whose `id` matches a curated `id`, concatenate curated first, and set `isInstalled` for plugin items by matching `id` against installed plugin names.

`browseError` is set only when something outside step 3 throws. It renders a "Retry" link that calls `loadBrowseItems` again.

The sidecar listing carries `agentCount`, `skillCount` and `commandCount` but no `connectorCount` (`rg -n "connectorCount" src-tauri/sidecar` prints nothing). Curated items therefore always have `connectorCount: 0`, and the "Connectors" type pill never matches a curated item.

### What Browse renders

| Block | Component | Contents |
| --- | --- | --- |
| Bring your own | `GithubInstallInput` | An `owner/repo` input and an "Add plugin" button |
| Toolbar | `CategoryPills` + search input | Type pills All, Plugins, Agents, Skills, Connectors; free-text search over name, description, keywords and creator |
| Curated | `FeaturedSection` | Items where `marketplaceSourceKind(item) === 'curated-marketplace'`; renders nothing when empty |
| Community | `SectionGrid` labelled "Community · GitHub" | Items where `marketplaceSourceKind(item) === 'github'`; renders nothing when empty |
| Empty | `BrowseEmptyState` | Shown when both lanes are empty: a "No curated plugins yet" panel, or a "No plugins match" line while searching |
| Coming soon | `ComingSoonSection` | The hard-coded `COMING_SOON` cards (`BrowseExtras.tsx`), with no install action; rendered whenever Browse is not loading and has no error, including next to the empty state |

Every curated item has `sourceKind: 'curated-marketplace'` and `BROWSE_CATALOG` is empty, so the Community lane has no items today. The GitHub input is the only GitHub install path a user can reach.

Clicking a card calls `selectBrowseItem(item)`. An installed plugin item is routed to `selectPlugin(item.id)` (the installed detail page). Any other item becomes `selectedBrowseItem` and opens `PreInstallDetail`.

The helpers in `src/lib/plugins/marketplace-item-state.ts` decide labels and gates for a `MarketplaceItem`:

| Helper | Rule |
| --- | --- |
| `marketplaceSourceKind` | `item.sourceKind`, else `curated-marketplace` when `item.marketplace` is set, else `github` |
| `marketplaceVerified` | `true` only for `curated-marketplace` |
| `marketplaceCanUseGithubInstall` | `github` kind and no `item.marketplace` |
| `marketplaceCanInstall` | `false` when installed or coming soon |
| `marketplaceActionLabel` | `Installed`, `Coming Soon` or `Install` |

## What the user sees before install

`PreInstallDetail` shows, for the selected browse item: name, `by <creator>`, a `SourceTypeChip` (`marketplace` or `github`), a `VerifiedChip` ("Verified" or "Unverified source"), the version, a `ContributionSummary` of the counts, the description, and a "What you get" list of the non-zero agent, skill and connector counts. `PreInstallSidebar` adds the price panel, an "Install Now" button (disabled unless `marketplaceCanInstall`), a requirements list and the creator.

For a curated item every count and field comes from the marketplace manifest index. Nothing is read from the plugin's files before install, so connector names, CLI dependencies and install-time commands are not shown.

## Install flow

`InstallDialogFlow` (`src/components/marketplace/install-dialog/InstallDialogFlow.tsx`) owns the dialog. It is mounted in two places (`rg -n "<InstallDialogFlow" src`):

| Mount | Opened by | `githubSource` | Install call |
| --- | --- | --- | --- |
| `PreInstallSidebar` | "Install Now" | `undefined` for a curated item; for a GitHub item, parsed from `item.id` with `parseGithubInput` | `installFromMarketplace(item.marketplace, item.dirName)` or `installPluginGithub(...)` |
| `GithubInstallInput` | "Add plugin", or Enter in the input | `{ repo, ref }` from `parseGithubInput` | `installPluginGithub(repo, ref, undefined, allowUnverifiedSource)` |

`parseGithubInput` tries two patterns. The first matches any input that contains `github.com/<owner>/<repo>` at its end (with or without a scheme), with an optional `.git` and `@ref`. The second matches the short form `owner/repo` or `owner/repo@ref`. Input that matches neither returns `null` and keeps the button disabled. Neither pattern rejects every malformed repo; the sidecar validates the repo and ref again before cloning (see [plugin-trust-model.md](plugin-trust-model.md) invariant 1). For the GitHub input the dialog gets a synthetic item from `githubItem(repo)`: name is the last path segment, creator is the owner, and all counts are absent.

`verified` inside the flow is `!githubSource`. The flow states are `confirm`, `update`, `installing`, `connect` and `closed`:

1. **confirm** renders `InstallConfirmDialog`. It shows the plugin name, `v<version>` when known, `by <publisher>`, `VerifiedChip`, `SourceTypeChip`, the description, and an "Adds to your workspace" list of the non-zero counts. For an unverified source it also shows an "Unverified source" panel naming `github.com/<repo>` and puts the `UnverifiedOptIn` checkbox ("I understand this source isn't verified") in the footer.
2. The confirm button reads "Install" (verified) or "Install anyway" (unverified). It is disabled for an unverified source until the checkbox is ticked. On click it calls `onConfirm({ allowUnverifiedSource: !verified })`.
3. **installing**: `runInstall` sets the state, then awaits `installPluginGithub(repo, ref, undefined, allowUnverifiedSource)` when `githubSource` is set, else `installFromMarketplace(item.marketplace, item.dirName)`. A curated item without `marketplace` or `dirName` throws `Missing marketplace coordinates for this plugin` before any IPC. While the call is pending, `InstallProgress` marks "Cloned the source" and "Pinned the commit" as done and shows an active "Installing CLI tools" step. These steps are derived from `running` and `cliResults` only; they do not track sidecar progress.
4. On success the flow stores `result.cliDependencyResults`, awaits `loadPlugins()`, then either moves to **connect** (when it has disclosure connectors) or shows the toast `Installed "<name>"` and closes. It does not call `loadBrowseItems` or update `selectedBrowseItem`, so after an install from `PreInstallDetail` that page stays open with `isInstalled: false` and an enabled "Install Now" until the user goes back and Browse reloads.
5. **connect** renders `ConnectAccountsStep`, which lists the connectors whose slug matches an MCP OAuth server from `listOAuthStatus()` and starts a flow with `startOAuthFlow(serverName)` (`useConnectorOAuth`). The OAuth singleton is described in [mcp-oauth-singleton-ownership.md](mcp-oauth-singleton-ownership.md).

The disclosure inputs of `InstallConfirmDialog` ("This plugin can access": `connectors`, `cliTools`, `vaultScope`) and the `pinnedSha` pill are props the flow can pass, but neither mount passes `connectors` or a `pinnedSha`, and the flow never passes `cliTools` or `vaultScope`. In the shipped app the "This plugin can access" block does not render, no pin is shown before install, and the **connect** step is never reached: a successful install always toasts and closes. `rg -n -A6 "<InstallDialogFlow" src` prints each mount with the props it passes.

### What the consent step does and does not gate

- The checkbox is the only consent input. It controls one boolean, `allowUnverifiedSource`, which Rust forwards to the `plugin_install_github` sidecar handler. Without it the sidecar throws an `unverified source — ...` error. Its meaning is set by [plugin-trust-model.md](plugin-trust-model.md) invariant 3.
- A curated install sends no consent flag. `plugin_install_marketplace` takes only `marketplace` and `pluginDirName`.
- Install-time commands are not consented here. They are default-deny in the sidecar and are recorded as `postInstallSkipped`.
- After the sidecar returns, the Rust command installs `catalog`-source CLI dependencies and reports other sources as `deferred` (`install_plugin_cli_deps` in `src-tauri/src/commands/plugins.rs`). This runs without a further prompt. The UI does not show the result on success, because the dialog closes as soon as `loadPlugins()` returns.

## Installed tab

`InstalledTab` renders the store's `filteredPlugins()` (on this tab, `plugins` filtered by `searchQuery`), joined to trust data by `useInstalledTrust` (`src/components/marketplace/useInstalledTrust.ts`):

- **Registry join.** For each plugin name it calls `getPlugin(name)` (a direct registry read) and derives `sourceType` (`source.type`, default `local`), `verified` (the registry field, else `source.type === 'marketplace'`) and `gitCommitSha`.
- **Integrity probe.** After the join, an effect calls `verifyPluginIntegrity(name)` (`plugin_verify_integrity`) for one verified row that has no result yet. Each result re-runs the effect, so every verified row is checked in turn. `valid` is `result.valid` with zero `modified` plus `missing` files; `added` files do not count. A thrown error is recorded as `{ valid: true, tamperedCount: 0 }`. Unverified rows are never probed.
- **Update probe.** "Check for updates" (`checkForUpdates`) calls `updatePlugin(name, false)` for rows whose `sourceType` is `github` only. A result with `updateAvailable`, `fromSha` and `toSha` is kept. The toast reports the count or "Everything is up to date". With no GitHub rows it shows "No GitHub plugins to check" and makes no call.

Each `InstalledRow` shows a monogram, name, author, counts, `SourceTypeChip`, `VerifiedChip`, a `PinnedShaPill` (or the version), an `IntegrityBadge` for verified rows once probed, and for GitHub rows the line "From github.com/<repo> — review before you trust it." The switch calls `togglePlugin(name, enabled)`. An enabled row has a "Settings" button and a disabled row an "Enable" button (`togglePlugin(name, true)`); the overflow button on every row and "Settings" call `selectPlugin(name)`.

Rows with a found update also appear in an "Updates available" group, with a `ShaAdvance` from `fromSha` to `toSha` and a "Review & update" button.

## Update flow

| Trigger | Call | What happens |
| --- | --- | --- |
| Installed tab, "Check for updates" | `updatePlugin(name, false)` per GitHub row | The sidecar resolves the ref with `git ls-remote` and installs no plugin code. A result with `updateAvailable: true` returns as is. Any other result (up to date, ref not resolvable, blocked commit) goes through `install_plugin_cli_deps` in Rust, so the registry entry's `catalog` CLI dependencies are reconciled on a probe that finds nothing |
| Installed tab, "Review & update" on an update row | `applyUpdate(name)` → `updatePlugin(name, true)` | Only the name and the flag cross IPC, not the `toSha` the row shows. The sidecar runs `git ls-remote` again; if the ref still differs from the pin and the commit is not blocked, it installs that freshly resolved SHA, which can be newer than the row's `toSha`. If the ref now equals the pin, cannot be resolved or is blocked, nothing is installed, yet the call resolves. Either way the row leaves the update group and the toast says "Plugin updated" |
| Detail page sidebar, "Check for Updates" | `updatePlugin(selectedDetail.name)` (no flag, so `confirmAdvance` is `false`) | Depends on `source.type`; see below |
| `InstallDialogFlow` `update` state | `updatePlugin(item.name, true)` from `UpdateConfirmDialog` | Only entered when a caller passes `updateDescriptor`; no caller does |

Update differs from install in four ways:

- It is keyed by the installed plugin name, not by marketplace coordinates or a repo.
- The "Review & update" button on an update row applies the advance directly. It does not open `UpdateConfirmDialog`; the row itself, with its `ShaAdvance`, is the confirmation surface.
- `confirmAdvance` only matters for a `github` source. On any `plugin_update`, with or without the flag, the sidecar (`updatePlugin` in `src-tauri/sidecar/plugins/plugin-registry.mjs`) reinstalls a `local` source from its path and re-syncs then reinstalls a `marketplace` source. Any other source type throws `Cannot update plugin from <type> source`. The detail-page "Check for Updates" button therefore reinstalls a curated or local plugin, and always toasts "Plugin is up to date" when the call resolves, including for a GitHub plugin whose result carries `updateAvailable: true`.
- `plugin_update` has a 60 s Rust timeout, while a GitHub install has 120 s (`src-tauri/src/commands/plugins.rs`). A confirmed GitHub advance runs a fresh clone inside the shorter window.

The update result is not reloaded into the store: `applyUpdate` and the detail-page button do not call `loadPlugins()`, and the registry join in `useInstalledTrust` re-runs only when the list of plugin names changes. The pinned SHA shown on a row stays at the old value until the tab remounts.

## Installed plugin detail

`AgentDetailPage` renders `AgentDetailSidebar`, a `StatusBanner` from `selectedDetail.enabled`, and one of three sections from `detailSection`:

| Section | Component | Data |
| --- | --- | --- |
| `overview` | `OverviewSection` | Name, author, `source.type`, `verified`, version, pinned SHA, counts, an enable or disable switch (`togglePlugin`), a "Needs access to" block listing `CONNECTORS.md` rows and manifest `cliDependencies`, the description, the agent and skill names, an "At a glance" rail and an "Integrity" rail |
| `capabilities` | `CapabilitiesSection` | `ConnectorsSection`, `SkillsSection`, `AgentsSection`; clicking a skill or agent calls `loadFileContent` and shows it in `ContentViewer` |
| `changelog` | `ChangelogSection` | Version, pinned SHA, `installedAt` and `updatedAt`; there is no changelog source |

The "Integrity" rail renders `IntegrityBadge` with `valid={true}` as a constant. It does not call `verifyPluginIntegrity`; only the Installed tab does.

The sidebar holds "Check for Updates" (above) and "Uninstall". Uninstall asks `window.confirm("Uninstall <display name>? This cannot be undone.")` (the name passed through `pluginDisplayName`), calls `uninstallPlugin(name)` (`plugin_uninstall`), toasts, and calls `selectPlugin(null)`. Returning to `MarketplaceBrowse` remounts it, and its mount effect calls `loadPlugins()`.

## Tauri commands called

Every wrapper is in `src/lib/ipc/plugins.ts`. Rust and sidecar behaviour, routing to an idle chat sidecar or `__system__`, and timeouts are in [plugins-runtime.md](plugins-runtime.md#install-update-uninstall-verify).

| Wrapper | Tauri command | Called from |
| --- | --- | --- |
| `listMarketplacePlugins(marketplace = 'orion-official')` | `plugin_list_marketplace` | `loadBrowseItems` |
| `installFromMarketplace(marketplace, pluginDirName)` | `plugin_install_marketplace` | `InstallDialogFlow` (curated) |
| `installPluginGithub(repo, gitRef?, scope?, allowUnverifiedSource = false)` | `plugin_install_github` | `InstallDialogFlow` (GitHub) |
| `installPluginLocal(sourcePath, scope?, allowUnverifiedSource = false)` | `plugin_install_local` | no UI caller |
| `updatePlugin(name, confirmAdvance = false)` | `plugin_update` | `useInstalledTrust`, `AgentDetailSidebar`, `InstallDialogFlow` |
| `uninstallPlugin(name)` | `plugin_uninstall` | `AgentDetailSidebar` |
| `verifyPluginIntegrity(name)` | `plugin_verify_integrity` | `useInstalledTrust` |
| `togglePlugin(name, enabled)` (as `setPluginEnabled`) | `plugin_toggle` | `togglePlugin` store action |

On a sidecar error each Rust command returns `Err("<Action> failed: <message>")`, for example `GitHub install failed: ...` or `Marketplace install failed: ...`. A timeout or routing failure returns `Err("Failed to <action>: ...")`. The invoke promise rejects with that string.

## Error states

| Where | Failure | What the user sees |
| --- | --- | --- |
| Installed tab | `listPlugins` throws | "Failed to load agent packs" and a "Retry" link |
| Installed tab | No plugins | "No plugins installed yet" |
| Installed tab | Search has no match | "No plugins match ..." |
| Installed tab | Integrity probe throws | Logged; the row shows the badge as valid |
| Installed tab | Update probe throws for one plugin | Logged; that plugin is treated as up to date |
| Installed tab | "Review & update" fails | Toast "Failed to update plugin" |
| Browse tab | Marketplace listing fails or sync degrades | Logged only; the curated lane is empty and `BrowseEmptyState` shows |
| Browse tab | Anything else in `loadBrowseItems` throws | The error message and a "Retry" link |
| Install dialog | The install call rejects | Toast `Install failed: <message>`; `InstallProgress` stays open with the "Install failed" heading and the line "The install did not complete. Nothing was added to your workspace." The footer has no buttons; the dialog's close button, Escape or a backdrop click closes it |
| Install dialog | "Cancel" while installing | Returns to the confirm step. The IPC call is not aborted; when it resolves, the flow still reloads plugins, toasts and closes |
| Install dialog | Closed while installing | The dialog unmounts. The IPC call continues; when it resolves, `loadPlugins()` runs and the success or failure toast still appears |
| Detail page | `getPluginDetail` returns `null` | `Agent pack "<name>" not found` and "Back to Marketplace", but only when no earlier detail is in the store. `selectPlugin(name)` does not clear `selectedDetail`, so if another plugin's detail is loaded (for example after the palette selected one), that detail stays on screen and the error is not shown |
| Detail page | `getPluginDetail` throws | "Failed to load agent pack details", with the same caveat |
| Detail page | Toggle fails | The optimistic change is reverted and a toast says "Failed to update agent pack" |
| Detail page | Update call rejects | Toast "Update check failed" |
| Detail page | Uninstall rejects | Toast "Uninstall failed" |

## Changing this safely

- Keep reads and writes split. A new mutation needs a Tauri command and a sidecar handler; never write `installed_plugins.json` from the webview.
- A curated item's `id` must equal the plugin's manifest `name`. `isInstalled` and the post-install registry lookups join on it. `curatedListingToMarketplaceItem` already does this; a static `BROWSE_CATALOG` entry must too.
- `allowUnverifiedSource` must stay tied to the checkbox. Passing `true` from any other path skips the only explicit opt-in.
- Never probe a non-GitHub plugin with `updatePlugin(name, false)` as a "check". For `marketplace` and `local` sources the sidecar reinstalls on every `plugin_update`.
- To show real access disclosures before install, the data has to exist first: the marketplace index carries no connector list, CLI dependencies or install-time commands today.
- Zustand selectors here return store fields or `useShallow` results. A selector that builds a new array each render loops under React 19 (see the comment in `MarketplaceBrowse`).
- Tests: `tests/unit/components/marketplace/`, `tests/unit/stores/marketplaceStore.spec.ts`, `tests/unit/lib/plugins/` (list the folders for the current set).

## Key files

| Path | Owns |
| --- | --- |
| `src/components/marketplace/MarketplaceColumn.tsx` | Screen selection |
| `src/components/marketplace/MarketplaceBrowse.tsx` | Tabs, Browse filtering, lane split |
| `src/components/marketplace/MarketplaceHeader.tsx` | Header and tab switch |
| `src/components/marketplace/GithubInstallInput.tsx` | `parseGithubInput`, the GitHub install entry |
| `src/components/marketplace/PreInstallDetail.tsx`, `PreInstallSidebar.tsx` | Pre-install view and the "Install Now" entry |
| `src/components/marketplace/install-dialog/InstallDialogFlow.tsx` | Dialog state machine and install or update IPC |
| `src/components/marketplace/install-dialog/InstallConfirmDialog.tsx`, `UnverifiedOptIn.tsx` | Confirm step and the unverified opt-in |
| `src/components/marketplace/install-dialog/InstallProgress.tsx` | Progress and failure display |
| `src/components/marketplace/install-dialog/UpdateConfirmDialog.tsx` | Update confirm dialog (no production caller) |
| `src/components/marketplace/install-dialog/ConnectAccountsStep.tsx`, `useConnectorOAuth.ts`, `install-data.ts` | Post-install connect step |
| `src/components/marketplace/InstalledTab.tsx`, `InstalledRow.tsx`, `useInstalledTrust.ts` | Installed list, update probe and apply, integrity probe |
| `src/components/marketplace/AgentDetailPage.tsx`, `AgentDetailSidebar.tsx`, `sections/` | Installed plugin detail, update check, uninstall |
| `src/components/marketplace/trust/` | Trust chips, SHA pills, integrity badge, connector logos |
| `src/stores/marketplaceStore.ts` | Marketplace state and actions |
| `src/lib/plugins/plugin-manager.ts` | Direct registry and plugin-folder reads |
| `src/lib/plugins/marketplace-mapper.ts`, `marketplace-item-state.ts`, `browse-catalog.ts`, `types.ts` | Browse item mapping, gates and types |
| `src/lib/ipc/plugins.ts` | Tauri command wrappers |
| `src-tauri/src/commands/plugins.rs` | Rust commands, CLI-dependency install |

## Related docs

- [plugin-trust-model.md](plugin-trust-model.md) — trust tiers, pins, the unverified-source gate, verify-on-load
- [plugins-runtime.md](plugins-runtime.md) — sidecar install, update, uninstall and runtime effects
- [tauri-command-surface.md](tauri-command-surface.md) — the Tauri command surface
- [frontend-app-shell.md](frontend-app-shell.md) — view modes and the app shell
- [frontend-stores.md](frontend-stores.md) — Zustand store conventions
- [mcp-oauth-singleton-ownership.md](mcp-oauth-singleton-ownership.md) — the MCP OAuth flow used by the connect step
- [../design/reference/ai-with-you-gate.md](../design/reference/ai-with-you-gate.md) — the user-owned seam rule the dialogs follow
