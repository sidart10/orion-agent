> Last verified against code: **2026-11-11**.

# Plugin Trust Model (curation + commit-pinning)

**Context:** The plugin marketplace install surface has a trust layer: curation, commit pins, an unverified-source opt-in, default-deny install commands and verify-on-load. This doc states its invariants. Read it before touching any plugin install, update or load path.

Sidecar paths below are relative to `src-tauri/sidecar/`.

## The one load-bearing idea

**Curation is the trust control. Commit-pinning is identity, NOT authenticity.**

- Pinning a git SHA gives a *verifiable identity*. It does NOT make an arbitrary repo trustworthy.
- Only the curated `orion-official` marketplace (`sidart10/orion-marketplace`, `plugins/known_marketplaces.json`) is `verified`.
- Never present "pinned", "resolves" or "installs" as "trusted".
- There is no cryptographic signing.

## Three tiers — `verified` is DERIVED, never hand-set as trust

`verified` comes from `deriveVerified(plugin, _deps)` in `plugins/plugin-registry.mjs` and is surfaced as `InstalledPlugin.verified`:

| Source | `verified` | Why |
| --- | --- | --- |
| `marketplace` | `true` | the curated repo is the authenticity boundary |
| bundled (`installPath` under `PLUGIN_CACHE_DIR/orion-bundled/`) | `true` | first-party; checked **before** the fall-through, because bundled entries carry `source.type:'local'`. The bundled seed in `plugins/plugin-loader.mjs` also writes `verified: true` directly |
| `github` / user `local` | `false` | arbitrary / unverified |

`listPlugins` re-derives a missing `verified` on read; never trust a missing field. The UI chips that render these tiers are in `src/components/marketplace/trust/TrustChips.tsx`.

## Install and update entry points

| Entry point | UI | IPC → Rust → sidecar |
| --- | --- | --- |
| Curated marketplace | `InstallDialogFlow` (`src/components/marketplace/install-dialog/`), mounted from `PreInstallSidebar.tsx` | `installFromMarketplace` → `plugin_install_marketplace` |
| GitHub repo | `GithubInstallInput.tsx` → `InstallDialogFlow` → `InstallConfirmDialog`, which shows the `UnverifiedOptIn` checkbox for an unverified source and passes `allowUnverifiedSource: true` only after it is ticked | `installPluginGithub` (`src/lib/ipc/plugins.ts`) → `plugin_install_github` (`src-tauri/src/commands/plugins.rs`) → `plugin_install_github` case in `sdk-runner.mjs` → `installFromGithub` |
| Local path | none; the IPC wrapper `installPluginLocal` has no UI caller | `plugin_install_local` → `plugin_install` case in `sdk-runner.mjs` → `installPlugin` |
| Update | `useInstalledTrust.ts` probes GitHub rows only with `updatePlugin(name, false)` and applies a found advance with `updatePlugin(name, true)` (`applyUpdate`, wired to the update action of an `InstalledRow` in `InstalledTab.tsx`'s "Updates available" group); `InstallDialogFlow` has an update state that shows `UpdateConfirmDialog` and then calls `updatePlugin(name, true)`, but no caller passes `updateDescriptor`, so the shipped app never reaches that state. `AgentDetailSidebar.tsx` calls `updatePlugin(name)` with no flag: a GitHub plugin is only probed, while a marketplace or local plugin is reinstalled (see invariant 2) | `updatePlugin` → `plugin_update` (`confirm_advance`) → `updatePlugin(name, {confirmAdvance})` |

## Invariants (do NOT regress)

1. **A github install fails CLOSED without a pin.** `installFromGithub` validates the repo, ref and any `pinSha`, clones into a temp dir (argv-only `git`, no shell), and resolves `HEAD`. It refuses to continue unless the SHA passes `isValidCommitSha` and is not blocked. Only then does it call `installPlugin`. `gitCommitSha` is the authoritative pin.
   - The registry write happens in two steps: `installPlugin` writes the entry as `source.type:'local'`, then `installFromGithub` re-reads the registry and writes `source`, `gitCommitSha` and `verified`. There is no rollback between the two writes; a failure in the second leaves a pin-less `local` entry.
2. **An unverified github HEAD never silently advances.**
   - `updatePlugin(name, {confirmAdvance})` resolves the ref with `git ls-remote` (argv, unauthenticated, so public repos only). Without `confirmAdvance` it returns `{updateAvailable, fromSha, toSha}` and installs NOTHING.
   - An advance materializes the EXACT resolved SHA: it does a branch clone, then `fetch` + `checkout` of `pinSha`, then asserts the checked-out HEAD equals the pin. It never runs `git clone --branch <sha>`.
   - If resolution fails, nothing advances (fail safe). The curated marketplace MAY advance; it re-syncs and reinstalls.
   - A `local` source has no pin: `updatePlugin` reinstalls from `source.path`.
3. **The unverified-source gate is provenance honesty, NOT a security control.**
   - `allowUnverifiedSource` (default false) on the `plugin_install` (local path) and `plugin_install_github` sidecar handlers in `sdk-runner.mjs` forces an explicit opt-in; without it the handler rejects the install.
   - It is threaded through `src-tauri/src/commands/plugins.rs` and `src/lib/ipc/plugins.ts`. For GitHub installs the user sets it through the `UnverifiedOptIn` checkbox (see the table above).
   - The real controls are the `verified` field, the commit pin, and curation.
4. **Install-time code is default-deny.**
   - A manifest `postInstall.command`, or an auto-detected npm/pip build, runs only when a `requestInstallConsent` handler approves it.
   - The default is `denyInstallConsent`, and no production caller passes a handler, so in the shipped app install commands never run. Files are installed, and the skipped command is recorded on the entry as `postInstallSkipped` (`command`, `cwd`, `kind`, `reason`).
   - A post-install `cwd` that escapes the plugin dir is rejected, and the command falls back to the install path.
5. **Verify-on-load: only `modified`/`missing` of MANIFESTED files counts as tamper.**
   - `installPlugin` writes an `integrityManifest` for every local and github install; marketplace installs write their own.
   - `verifyPluginForLoad` runs inside `discoverPlugins` (`plugins/plugin-loader.mjs`). `discoverPlugins` is called per query from `query/neutral-mcp-catalog.mjs` and at agent reconcile from `sdk-runner.mjs` (plugin agent staging). Results are cached per process by `(installPath, dir mtime)`.
   - `added` files are NOT tamper; a plugin may write logs or caches in its own dir.
   - An entry with no `integrityManifest` is trusted. Bundled plugins pass this way: the bundled seed writes no manifest. There is no separate bundled check.
   - A tampered plugin is EXCLUDED from the load. It is never written back as `enabled:false` in the registry.
6. **Known-bad deny-list.** `isBlockedCommit` (seeded empty, injectable) refuses a blocked pinned commit at install, at advance (the update is not even offered) and at load. There is no runtime revocation feed. The CLI catalog is likewise frozen at build time with `include_str!` (`src-tauri/src/commands/cli_tools.rs`).

## Gotchas

- **The verify cache keys on the plugin directory's mtime.** Editing an existing file in place usually leaves the dir mtime unchanged, so tamper introduced after the first verify in a process may not be detected until the sidecar restarts.
- **If `verifyPluginForLoad` throws, the loader logs a warning and still loads the plugin** (fail-open on verifier error).

## Key files

- **Code:** `src-tauri/sidecar/plugins/{plugin-registry,plugin-loader}.mjs`, `src-tauri/sidecar/sdk-runner.mjs`, `src-tauri/src/commands/plugins.rs`, `src/lib/ipc/plugins.ts`, `src/components/marketplace/install-dialog/`, `src/components/marketplace/useInstalledTrust.ts`.
- **Tests:** `tests/unit/sidecar/plugin-registry.spec.ts`, `tests/unit/sidecar/plugins/plugin-loader.spec.ts`.

## Related docs

- [plugins-runtime.md](plugins-runtime.md) — layout, discovery, contributions, install and update mechanics
- [marketplace-frontend.md](marketplace-frontend.md) — screens, the unverified-source checkbox, update triggers
- [sidecar-command-reference.md](sidecar-command-reference.md) — the `plugin_*` sidecar commands
- [../development/legal-text-and-consent.md](../development/legal-text-and-consent.md) — every consent surface, including the plugin opt-in
- [outbound-data-flows.md](outbound-data-flows.md) — marketplace and plugin clones as network traffic
