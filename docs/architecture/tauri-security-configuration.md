> Last verified against code: **2026-11-11**.

# Tauri security configuration

This doc describes the Tauri-level security settings Orion ships with: the capability file, the content security policy, the asset protocol scope, the filesystem and opener scopes, the localhost server, the updater keys and the macOS entitlements. For each setting it says what the setting protects and what breaks if you change it. It is for anyone who edits `src-tauri/tauri.conf.json`, `src-tauri/capabilities/` or the plugin list in `src-tauri/src/lib.rs`. It does not cover how the agent's own tool calls are allowed or denied; that is in [sdk-sandbox-and-permissions.md](sdk-sandbox-and-permissions.md). Signing and publishing a release are in [release-pipeline.md](../development/release-pipeline.md). Bundled resources are in [tauri-resource-bundling.md](tauri-resource-bundling.md). The sandboxed HTML artifact iframe is in [ADR-010](../adr/ADR-010-sandboxed-html-artifact-canvas.md).

The settings here apply to the webview, meaning the Next.js frontend. Orion's own Rust commands and the Node sidecar do not go through these scopes; a path the webview cannot reach through `fs:*` can still be reached by a Rust command that reads it with `std::fs`. The full command list is in `src-tauri/src/lib.rs` (`generate_handler!`).

## Where the settings live

| File | What it holds |
| --- | --- |
| `src-tauri/tauri.conf.json` | Window list, `withGlobalTauri`, `csp`, `devCsp`, `dangerousDisableAssetCspModification`, `assetProtocol`, `plugins.updater`, `plugins.shell`, `bundle.createUpdaterArtifacts`, `bundle.macOS.infoPlist` |
| `src-tauri/capabilities/default.json` | The only capability file. Lists every permission the webview gets. |
| `src-tauri/Cargo.toml` | The `tauri` crate features (`protocol-asset`) and the plugin crates |
| `src-tauri/src/lib.rs` (`run`) | The `.plugin(...)` calls that register plugins at runtime |
| `src-tauri/Info.plist` | macOS folder-access usage strings |
| `src-tauri/Entitlements.plist`, `src-tauri/node-entitlements.plist` | macOS hardened-runtime entitlements |

`src-tauri/tauri.conf.json` is pinned by SHA-256 in `src-tauri/dormant-sidecar/active-database-dormancy-manifest.json` (role `tauri-resource-boundary`). `npm run check:active-db-authority-dormancy` runs `src-tauri/sidecar/scripts/verify-active-db-authority-dormancy.mjs`, which fails with `hash-mismatch` when the file bytes differ from the manifest. `.github/workflows/test.yml` runs that script. Any edit to `tauri.conf.json` has to update the manifest hash in the same change, or CI fails. `.github/CODEOWNERS` assigns `src-tauri/tauri.conf.json` to the repo owner.

## Plugins

`run` in `src-tauri/src/lib.rs` registers the plugins in this order. List them with:

```bash
rg -n '\.plugin\(' src-tauri/src/lib.rs
```

| Plugin | Registered | Capability permission | Frontend use |
| --- | --- | --- | --- |
| `tauri-plugin-sentry` | always, with `init_with_no_injection` | `sentry:default` | `src/lib/sentry.ts` does its own browser init |
| `tauri-plugin-localhost` | always, port `1420` | none | see [Localhost server](#localhost-server-on-port-1420) |
| `tauri-plugin-sql` | always | `sql:allow-execute`, `sql:allow-select`, `sql:allow-load` | `src/db/` |
| `tauri-plugin-fs` | always | scoped `fs:*` entries (count: `rg -c '"identifier": "fs:' src-tauri/capabilities/default.json`) | PARA, file tree, canvas file I/O |
| `tauri-plugin-opener` | always | `opener:allow-open-url`, `opener:allow-open-path` | external links, "open in" actions |
| `tauri-plugin-system-info` | always | `system-info:default` | `src/lib/sdk/session-limits.ts` (through the npm package `tauri-plugin-system-info-api`) |
| `tauri-plugin-updater` | always | `updater:default` | `src/components/providers/UpdateProvider.tsx` |
| `tauri-plugin-process` | always | `process:default` | `relaunch` in `UpdateProvider.tsx` |
| `tauri-plugin-dialog` | always | `dialog:default` | `src/components/sidebar/CreateProjectDialog.tsx` |
| `tauri-plugin-os` | always | `os:default` | `src/lib/terminal/shell.ts`, `UpdateProvider.tsx`, `src/components/settings/AboutSection.tsx` |
| `tauri-plugin-agent-control` | debug builds only (`#[cfg(debug_assertions)]`) | `agent-control:default` | none; it is an HTTP bridge on `127.0.0.1:9876` for driving the UI during development |

No shell plugin is a dependency. `src-tauri/Cargo.toml` has no `tauri-plugin-shell` and `package.json` has no `@tauri-apps/plugin-shell`. The `plugins.shell.open: true` key in `tauri.conf.json` is read by nothing. No deep-link plugin is a dependency, `src-tauri/Info.plist` declares no URL scheme, and `src-tauri/src` registers no custom URI scheme. The only custom protocol is Tauri's built-in asset protocol, enabled by the `protocol-asset` feature on the `tauri` crate.

`agent-control:default` stays in the capability file for release builds too. In release builds the plugin is not registered, so the permission grants nothing.

## The capability

`src-tauri/capabilities/default.json` defines one capability, `identifier: "default"`, with `windows: ["main"]`. The single entry in `app.windows` has no `label`, so Tauri gives it the default label `main`. Every permission therefore applies to the one app window. Besides the plugin permissions in the table above, the capability grants `core:default`.

A window created later with another label is not covered by this capability. Add its label to `windows`, or give it its own capability file.

List the permissions with:

```bash
rg -n '"identifier": "[a-z-]+:|^    "[a-z-]+:[a-z-]+"' src-tauri/capabilities/default.json
```

### Filesystem scopes

Each `fs:*` permission carries its own `allow` list. There is no `deny` list. The lists fall into three groups.

| Path group | Entries | Permissions that include it |
| --- | --- | --- |
| Orion tree | `$HOME/Orion`, `$HOME/Orion/**`, plus explicit dot-directory entries: `$HOME/Orion/.orion`, `$HOME/Orion/vaults/**/.orion`, `.../.orion/**/.process`, `$HOME/Orion/vaults/**/.workflow`, `.../.workflow/.team`, `$HOME/Orion/vaults/**/.claude`, each with and without `/**` | every `fs:*` permission |
| macOS app data | `$HOME/Library/Application Support/com.orionagent.app` and `/**` | read only: `allow-read-text-file`, `allow-read-file`, `allow-exists`, `allow-read-dir`, `allow-stat` |
| Temp | `$TEMP/**`, `/tmp/**`, `/private/tmp/**` | `allow-read-text-file`, `allow-write-text-file`, `allow-read-file`, `allow-write-file`, `allow-create`, `allow-exists`, `allow-read-dir`, `allow-stat` |

`allow-remove`, `allow-rename`, `allow-mkdir` and `allow-watch` cover the Orion tree only.

What each group protects and what changes break:

- **Orion tree.** The webview can remove, rename and create directories only inside `~/Orion`; it can read, write and create files there and in the temp directories. A path outside those entries fails with a forbidden-path error from the plugin. `resolveVaultPath` in `src/lib/path-service.ts` turns relative paths into absolute ones before fs calls, because the scope entries are absolute and a relative path is rejected even when the file exists. Narrowing the Orion entries breaks every frontend fs call outside the narrowed set, including the dot-directory entries the file tree and canvas read. Widening them to `$HOME/**` lets any script in the webview delete user files outside Orion.
- **macOS app data.** Only read permissions list it. The path is macOS-specific. On Windows and Linux it matches nothing, so frontend fs reads of the app data directory are denied there. The Settings capabilities section (`src/components/settings/CapabilitiesSection.tsx`) opens that folder through the Rust command `reveal_in_finder`, which is outside these scopes.
- **Temp.** The canvas writes artifact copies to the temp directory (`handleOpenInBrowser` in `src/components/canvas/editors/HtmlPreview.tsx` writes `orion-artifact-<timestamp>.html` under `tempDir()`). Removing the temp entries breaks that write.

An fs command with no `fs:allow-*` permission in the capability is refused for every path. `fs:allow-copy-file` is not granted, so `copyFile` from `@tauri-apps/plugin-fs` fails. Its callers are `safeBackup` in `src/lib/para/fs-helpers.ts` and the `.bak` step of `writeParaEntity` and `deleteParaEntity` in `src/lib/para/write.ts` (`createBackup` defaults to `true`; the failure returns a `BACKUP_ERROR` result). Add the permission, with the same scope list, before relying on any of them.

`fs:allow-watch` is granted, but the `watch` cargo feature of `tauri-plugin-fs` is not enabled. `src-tauri/Cargo.toml` declares `tauri-plugin-fs = "2"` with no features, and the `tauri-plugin-fs` entry in `src-tauri/Cargo.lock` lists no `notify` dependency. The plugin's `watch` command is therefore not compiled. The `watch()` calls in `src/hooks/useFileTree.ts` and `src/hooks/useProjectFiles.ts` reject, both hooks catch the error and log a warning, and the file trees do not refresh live.

### Dotfiles and globs

Tauri's scope matcher sets `require_literal_leading_dot`. In `tauri::scope::fs::Scope` (used by the asset protocol and by the opener's path check) and in `tauri-plugin-fs`, the default is `true` on Unix and `false` on Windows. Neither `tauri.conf.json` nor the capability file overrides it.

On macOS and Linux this means a `*` or `**` segment never matches a name that starts with a dot. `$HOME/Orion/**` does not match `~/Orion/.orion/...`, `~/Orion/vaults/<uid>/.orion/...`, or a file named `.mcp.json`. That is why the capability and the asset scope list each dot-directory the webview needs as its own entry. A nested dot-directory needs its own entry too: `.../.orion/**` does not reach `.../.orion/x/.process/...`, so `.../.orion/**/.process/**` is listed separately.

When the webview starts reading a new dot-directory, add a literal entry for it to every `fs:*` permission that needs it and, if it serves media, to `assetProtocol.scope`. Without the entry the call fails on macOS and Linux but works on Windows, so a Windows-only test misses it.

On Windows the same globs do match dot-names. There, `$HOME/**` in the asset scope reaches every dot-directory in the user profile, and `$RESOURCE/**` reaches `$RESOURCE/.env.bundle`.

### SQL plugin

`sql:allow-load`, `sql:allow-execute` and `sql:allow-select` carry no path scope, and the fs scopes do not apply to them. In `tauri-plugin-sql` a `sqlite:` URL is joined onto the app config directory (`path_mapper`), so `sqlite:orion.db` opens `orion.db` there, and an absolute path such as the vault database that `src/db/connection.ts` loads replaces that directory entirely. A missing database file is created. Any script in the main webview can therefore open or create a SQLite file at any absolute path the app process can write, and run any SQL in it.

### Opener scopes

| Permission | Allow list |
| --- | --- |
| `opener:allow-open-url` | `https://**`, `http://**`, `mailto:*` |
| `opener:allow-open-path` | `$HOME/**` |

`ExternalLinkProvider` (`src/components/providers/ExternalLinkProvider.tsx`) catches clicks on `<a>` elements whose `href` starts with `http://`, `https://` or `mailto:` and hands them to `openUrl`, so links open in the system browser instead of replacing the app page. Removing `http://**` or `https://**` breaks those links. `openUrl` callers also include billing, provider sign-in and Firebase desktop sign-in (`src/lib/firebase/auth.ts`). `file:` URLs are not allowed.

`openPath` opens a local file or folder in its default app. Callers include `FallbackPreview.tsx`, `PptxViewer.tsx`, `HtmlPreview.tsx`, `ProjectResources.tsx` and `src/components/context/FileActionMenu.tsx` (every opener importer: `rg -n "plugin-opener'" src`). A path outside `$HOME` is refused by the plugin. On macOS and Linux a path that passes through a dot-directory (for example `~/Orion/vaults/<uid>/.orion/...`) is refused too, because `$HOME/**` does not match dot-names and the open-path list has no dot-directory entries. `HtmlPreview.tsx` opens a file it wrote under `tempDir()`, which works only where the temp directory is inside `$HOME`.

## Content security policy

`app.security.csp` applies to the built frontend (`build.frontendDist` is `../out`). `app.security.devCsp` applies when the window loads `build.devUrl` (`http://localhost:3000`). The two differ in one way: `devCsp` adds `http://localhost:*` to `script-src` and `img-src`. Keep every other directive identical in both, or a feature works in dev and fails in the shipped app.

| Directive | Allows | What uses it |
| --- | --- | --- |
| `default-src` | `'self' 'unsafe-inline' 'unsafe-eval'`, `ipc:` and `http://ipc.localhost`, `asset:` and `http://asset.localhost`, `data:`, `blob:` | IPC and asset protocol fallbacks for directives not listed |
| `script-src` | `'self' 'unsafe-inline' 'unsafe-eval'`, the asset protocol, `cdn.tailwindcss.com`, `unpkg.com`, `fonts.googleapis.com`, `esm.sh`, `cdn.jsdelivr.net`, `cdnjs.cloudflare.com` | `src/lib/canvas/html-artifact-template.ts` loads artifact libraries from `cdn.tailwindcss.com` and `unpkg.com`, and its own iframe CSP lists the other script CDNs |
| `img-src`, `media-src` | `'self'`, asset protocol, `data:`, `blob:`, any `https://` host | Local media through `convertFileSrc`, remote images |
| `connect-src` | `'self'`, IPC, `ws://localhost:*`, `wss://localhost:*`, `http://localhost:*`, any `https://` host | `fetch` and WebSocket calls |
| `font-src` | `'self'`, `data:`, `fonts.gstatic.com`, `fonts.googleapis.com` | |
| `style-src` | `'self' 'unsafe-inline'`, `fonts.googleapis.com` | |
| `frame-src` | `'self'`, `www.youtube-nocookie.com`, `www.youtube.com`, and `http`/`https` on `localhost`, `127.0.0.1` and `[::1]`, any port | The canvas localhost browser (`src/components/canvas/browser/LocalhostBrowserPanel.tsx`) |

What the policy protects: scripts can load only from the app itself, the asset protocol and the six listed hosts. Frames can load only the app, two YouTube hosts and loopback addresses. Arbitrary remote pages cannot be framed, and remote scripts from unlisted hosts do not run.

What it does not protect: `'unsafe-inline'` and `'unsafe-eval'` are allowed, and `connect-src`, `img-src` and `media-src` allow any HTTPS host. A script that runs in the main webview can send data to any HTTPS endpoint. Because `script-src` includes `'unsafe-eval'`, a function built through the canvas bridge's Comlink endpoint (for example via a `.constructor` path) runs in the main webview; see "Comlink's raw surface" in [canvas-bridge.md](canvas-bridge.md).

Change rules:

- **`frame-src` loopback entries.** `normalizeLocalhostUrl` in `src/components/canvas/browser/localhost-url.ts` accepts `localhost`, `127.0.0.1` and `[::1]` over `http` or `https`. The CSP must list the same hosts in both policies, or the iframe renders blank with no error. The test "CV-011: frame-src allows the IPv6 loopback [::1] in both csp and devCsp" in `tests/unit/scaffold/config-validation.spec.ts` (a second, unrelated test in that file also carries the id `CV-011`) checks `http://` and `https://` `[::1]` plus `http://localhost:*` and `http://127.0.0.1:*` in both `csp` and `devCsp`, and fails on a bare `[::]:*` wildcard. It does not check the `https://` IPv4 or `localhost` entries.
- **YouTube hosts.** No file under `src/` references them (`rg -n "youtube-nocookie|youtube\.com/embed" src` prints nothing).
- **CDN hosts.** Before removing one, check the `<script src>` tags and the `<meta http-equiv="Content-Security-Policy">` in `html-artifact-template.ts`. Artifacts are rendered in a `srcDoc` iframe with `sandbox="allow-scripts"` (`HtmlPreview.tsx`); see [ADR-010](../adr/ADR-010-sandboxed-html-artifact-canvas.md).

### `dangerousDisableAssetCspModification: true`

At runtime Tauri adds nonces and hashes for inline `<script>` and `<style>` to `script-src` and `style-src` before serving an asset. `dangerousDisableAssetCspModification: true` turns that off for both directives: Tauri's manager calls `replace_csp_nonce` only when `can_modify(...)` returns true. The configured `script-src` and `style-src` are served exactly as written. If you set it to `false`, Tauri adds nonce and hash sources to those directives. Re-test inline scripts and styles in the built app before shipping that change.

### `withGlobalTauri: true`

This injects `window.__TAURI__` into the webview. The frontend uses `'__TAURI__' in window` as its "running inside Tauri" check (`src/db/connection.ts`, `src/db/client.ts`, `src/lib/sentry.ts`, `src/hooks/useStreamingSession.ts`, `src/components/providers/DatabaseProvider.tsx`, `VaultProvider.tsx`, `ParaProvider.tsx`, `UpdateProvider.tsx` and others; list them with `rg -n "'__TAURI__' in window" src`). Setting it to `false` makes every one of those checks report "not in Tauri". For example, `initDb` in `DatabaseProvider.tsx` then logs "Not in Tauri environment, skipping init" and never opens the database. It also means any script in the main webview can call `window.__TAURI__` directly, within the capability's permissions.

## Asset protocol

`app.security.assetProtocol.enable` is `true`. The webview reaches local files through `convertFileSrc` from `@tauri-apps/api/core`, which yields `http://asset.localhost/<encoded path>` (the form `src/lib/canvas/bridge/handlers.ts` also builds by hand). Callers include `AgentMessage.tsx` (images in chat), `MediaCard.tsx`, `MediaLightbox.tsx`, `PdfPreview.tsx`, `HtmlPreview.tsx`, `ProjectFilesView.tsx` and `src/lib/canvas/media-url.ts`.

The scope is read-only and wider than the fs scope:

| Entries | Reach |
| --- | --- |
| `$HOME/**`, `$DOWNLOAD/**`, `$DESKTOP/**`, `$DOCUMENT/**`, `$PICTURE/**`, `$VIDEO/**`, `$TEMP/**`, `$RESOURCE/**` | Any non-dot path under these folders on macOS and Linux; any path on Windows |
| `$HOME/Orion/.orion/**`, `$HOME/Orion/.device/**`, `$HOME/Orion/vaults/**/.orion/**`, `.../.orion/**/.process/**`, `$HOME/Orion/vaults/**/.workflow/**`, `.../.workflow/.team/**`, `$HOME/Orion/vaults/**/.claude/**` | Dot-directories that `$HOME/**` does not match on macOS and Linux |

Any script in the main webview can read any file in this scope by URL. On macOS `~/Library` is not a dot-name, so `$HOME/**` includes it, along with the app config directory `~/Library/Application Support/com.orionagent.app`. Narrowing `$HOME/**` to `$HOME/Orion/**` breaks chat images and previews for files the agent wrote or the user attached outside `~/Orion`, such as `~/Downloads` and `~/Desktop`.

## Localhost server on port 1420

`run` registers `tauri_plugin_localhost::Builder::new(1420)`. The comment above it says it serves the app from `http://localhost:1420` in production so Firebase popup sign-in works. On setup the plugin starts an HTTP server on `localhost:1420` in a background thread. It answers every request whose path matches a bundled frontend asset, with the asset's CSP header and `Cache-Control: no-cache`. Any local process can request those assets. If the port is taken, the plugin's server thread panics with "Unable to spawn server"; `src-tauri/Cargo.toml` sets no `panic = "abort"` profile, so only that thread ends.

The window config sets no `url`, and no code in `src-tauri/src` points the `main` window at port 1420. `scripts/run-pi-installed-smoke.mjs` polls `http://localhost:1420` to prove an installed build launched, and fails when another process already holds the port. The Worker allows `http://localhost:1420` as a CORS origin (`orion-worker/src/index.ts`).

## Updater

These settings are the trust anchor for updates. The check, download, install and relaunch flow is in [auto-update.md](../development/auto-update.md).

| Setting | Value | Purpose |
| --- | --- | --- |
| `plugins.updater.endpoints` | `https://your-proxy.example.com/update/latest.json` | Where the app fetches the update manifest |
| `plugins.updater.pubkey` | a base64 minisign public key | The plugin checks every downloaded archive's signature against it before installing (`verify_signature` in `tauri-plugin-updater`) |
| `bundle.createUpdaterArtifacts` | `"v1Compatible"` | Build writes updater archives and `.sig` files |
| capability | `updater:default`, `process:default` | Lets `UpdateProvider.tsx` check, download and relaunch |

The private signing key never lives in the repo. Release builds read it from the secrets `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. An installed app verifies updates only against the `pubkey` it shipped with. Signing a release with a different private key makes every installed app reject that update, and losing the private key means installed apps can never accept a new update. In release builds the updater plugin rejects a non-HTTPS endpoint unless `dangerousInsecureTransportProtocol` is set (`validate_endpoints`); it is not set. The endpoint URL is also hard-coded in the release workflows; [release-pipeline.md](../development/release-pipeline.md) lists every place to change together.

## macOS entitlements and usage strings

| File | Entitlements | Applied by |
| --- | --- | --- |
| `src-tauri/Entitlements.plist` | `com.apple.security.cs.allow-jit`, `com.apple.security.cs.allow-unsigned-executable-memory` | `.github/workflows/release.yml` re-signs `Contents/MacOS/orion-agent` and the `.app` with it; `src-tauri/dev-codesign-runner.sh` signs dev binaries with it |
| `src-tauri/node-entitlements.plist` | the same two keys | `release.yml` re-signs the bundled `Contents/Resources/node/bin/node` with it |

The release build signs with `--options runtime` (hardened runtime). The comment in `release.yml` says the bundled Node needs JIT entitlements for V8. Removing these keys from `node-entitlements.plist` therefore affects the sidecar, which runs on that Node binary. Neither file sets `com.apple.security.app-sandbox` or any network or file-access entitlement. `tauri.conf.json` sets no `bundle.macOS.entitlements`, so the Tauri bundler itself applies none; the entitlements come only from the workflow and the dev runner.

`src-tauri/Info.plist` (merged through `bundle.macOS.infoPlist`) sets `NSDesktopFolderUsageDescription`, `NSDocumentsFolderUsageDescription` and `NSDownloadsFolderUsageDescription`. macOS shows these strings when it asks the user to allow access to those folders.

## Other window settings

`app.windows[0].dragDropEnabled` is `false`, which turns off Tauri's native file-drop handling for the window.

## Changing a setting safely

1. Edit `src-tauri/tauri.conf.json` or `src-tauri/capabilities/default.json`.
2. If you edited `tauri.conf.json`, update its `sha256` in `src-tauri/dormant-sidecar/active-database-dormancy-manifest.json` and run `npm run check:active-db-authority-dormancy`.
3. For a CSP change, apply it to both `csp` and `devCsp` unless the difference is the localhost dev server, then run `npx vitest run tests/unit/scaffold/config-validation.spec.ts`.
4. For a new dot-directory, add a literal entry (with and without `/**`) to each `fs:*` permission and to `assetProtocol.scope`, then test on macOS.
5. For a new plugin, add the crate to `src-tauri/Cargo.toml`, the `.plugin(...)` call in `src-tauri/src/lib.rs`, the npm package to `package.json`, and its permissions to the capability.
6. Run a built app (`csp`, not `devCsp`, applies there) on macOS and on Windows. The dotfile rule differs between them.

## Key files

| Path | Owns |
| --- | --- |
| `src-tauri/tauri.conf.json` | CSP, asset scope, `withGlobalTauri`, updater endpoint and key, window list |
| `src-tauri/capabilities/default.json` | All webview permissions and fs/opener scopes |
| `src-tauri/src/lib.rs` | Plugin registration (`run`) |
| `src-tauri/Cargo.toml` | `tauri` features and plugin crates |
| `src-tauri/Info.plist` | macOS folder usage strings |
| `src-tauri/Entitlements.plist`, `src-tauri/node-entitlements.plist` | macOS hardened-runtime entitlements |
| `src-tauri/dormant-sidecar/active-database-dormancy-manifest.json` | SHA-256 pin of `tauri.conf.json` |
| `tests/unit/scaffold/config-validation.spec.ts` | Config checks, including the loopback `frame-src` test |
| `src/lib/path-service.ts` | `resolveVaultPath` (absolute paths for scoped fs calls) |
| `src/components/providers/ExternalLinkProvider.tsx` | Routes external links through the opener |
| `src/components/canvas/browser/localhost-url.ts` | Loopback URL rules that `frame-src` must match |

## Related docs

- [sdk-sandbox-and-permissions.md](sdk-sandbox-and-permissions.md): access decisions for agent tool calls
- [ADR-010: Sandboxed HTML artifacts in the canvas](../adr/ADR-010-sandboxed-html-artifact-canvas.md)
- [release-pipeline.md](../development/release-pipeline.md): signing, notarization and updater artifacts
- [auto-update.md](../development/auto-update.md): update check and install flow
- [tauri-command-surface.md](tauri-command-surface.md): app commands, which the capability's plugin scopes do not govern
- [canvas-bridge.md](canvas-bridge.md): the canvas bridge's Comlink surface, which `'unsafe-eval'` lets run constructed code
- [tauri-resource-bundling.md](tauri-resource-bundling.md): bundled resources
- [vault-path-model.md](vault-path-model.md): `~/Orion` and app-data paths
