> Last verified against code: **2026-11-11**.

# Tauri Resource Bundling

The installed app contains only what `bundle.resources` in `src-tauri/tauri.conf.json` lists, plus the compiled binary and the static frontend. The sidecar, its `node_modules`, the bundled Node.js runtime, the `prompts/` runtime config and the onboarding assets all reach users through that map. This doc covers what the map contains, how the bundler treats it, what must exist before a build, how the app finds each resource at runtime, and which release gates check the result.

## Resource map

Source paths are relative to `src-tauri/`; destinations are relative to the resource directory (`Orion.app/Contents/Resources/` on macOS, the install directory on Windows).

| Source | Destination | Produced by | Gitignored |
| --- | --- | --- | --- |
| `sidecar/` | `sidecar/` | committed source | partly (children below) |
| `sidecar/node_modules/` | `sidecar/node_modules/` | `npm run install:sidecar:locked` | yes (`node_modules/`) |
| `sidecar/wasm/` | `sidecar/wasm/` | `bash src-tauri/sidecar/scripts/copy-wasm-grammars.sh` | yes |
| `sidecar/orion-pi-runtime/generated/` | same | `npm run stage:pi-runtime` (`scripts/stage-orion-pi-runtime.mjs`) | yes |
| `node/` | `node/` | `scripts/download-bundled-node.sh` (local) or the release workflow | yes (`src-tauri/node/*`, `src-tauri/node/bin/*`) |
| `node/lib/node_modules/npm/` | same | same as `node/` | yes |
| `agent-browser/` | `agent-browser/` | release workflow download | `agent-browser/bin/*` only |
| `../prompts/agents/` | `prompts/agents/` | committed | no |
| `../prompts/system/` | `prompts/system/` | committed | no |
| `../prompts/system-reminders/` | `prompts/system-reminders/` | committed | no |
| `../prompts/skills/` | `prompts/skills/` | committed | no |
| `../prompts/craft/` | `prompts/craft/` | committed | no |
| `../prompts/design-systems/` | `prompts/design-systems/` | committed | no |
| `../prompts/design-templates/` | `prompts/design-templates/` | committed | no |
| `../prompts/settings.json` | `prompts/settings.json` | committed | no |
| `.env.bundle` | `.env.bundle` | release workflow ("Generate runtime env for Langfuse observability") | yes |
| `resources/onboarding/` | `onboarding/` | committed (only `audio/.gitkeep` is tracked) | no |

Gitignore entries are in the root `.gitignore`.

### `prompts/` is mapped per directory

Each `prompts/` directory has its own entry. A new `prompts/<dir>/` is not in the installed app until you add a mapping. `prompts/rules/`, `prompts/tasks/` and `prompts/README.md` are unmapped, and no runtime code reads them (see `prompts/README.md`).

**`../prompts/design-systems/` and `../prompts/craft/` must stay in the map.** The sidecar reads them through `bundledDesignSystemsDir()` (`src-tauri/sidecar/lib/paths.mjs`) and `buildCraftSection` (`src-tauri/sidecar/design-systems/inject.mjs`), and both readers treat a missing directory as empty. Dropping either mapping produces no build or runtime error; the design-system feature just disappears from the installed app.

## How the bundler treats the map

`src-tauri/build.rs` calls `tauri_build::build()`, which copies every mapped source into the target directory at compile time. Tauri walks each source path with `walkdir`/`glob` (`tauri-utils`, `src/resources.rs`) and applies no `.gitignore` filtering. Two consequences:

- **A gitignored file under a mapped directory ships if it exists on disk.** `node/bin/node`, `agent-browser/bin/*` and `.env.bundle` are all gitignored and all ship.
- **A mapped source path that does not exist fails the Rust build** (`ResourcePathNotFound`). The nested mappings (`sidecar/node_modules/`, `sidecar/wasm/`, `sidecar/orion-pi-runtime/generated/`, `node/lib/node_modules/npm/`) repeat content the parent mapping already carries. Their effect is an existence check: the build stops if the step that produces them did not run.

The real hazard is a clean checkout: gitignored inputs are absent until a build step creates them. `cargo build`, `cargo test` and `tauri build` all fail without them.

## Inputs that must exist before the Rust build

| Input | Local command | Release workflow step (`.github/workflows/release.yml`) |
| --- | --- | --- |
| `src-tauri/sidecar/node_modules/` | `npm run install:sidecar:locked` | "Install sidecar dependencies"; also in `beforeBuildCommand` |
| `src-tauri/sidecar/wasm/` | `bash src-tauri/sidecar/scripts/copy-wasm-grammars.sh` | `beforeBuildCommand` |
| `src-tauri/sidecar/orion-pi-runtime/generated/` | `npm run stage:pi-runtime` | "Verify Pi runtime contract before release action"; also `prebuild` |
| `src-tauri/node/bin/node[.exe]` and `src-tauri/node/lib/node_modules/npm/` | `scripts/download-bundled-node.sh` | "Download bundled Node.js runtime" (version from `.nvmrc`, SHA-256 checked) |
| `src-tauri/agent-browser/bin/<binary>` | none (optional) | "Download bundled agent-browser binary" (`continue-on-error: true`) |
| `src-tauri/.env.bundle` | `touch src-tauri/.env.bundle` | "Generate runtime env for Langfuse observability" |

`agent-browser/` itself is committed (`bin/.gitkeep`), so a failed download does not break the build; the release ships without the binary and nothing gates it.

The Windows Node archive keeps npm at `{root}/node_modules/npm`; the release workflow copies it to `node/lib/node_modules/npm` so the layout is the same on every OS. `scripts/download-bundled-node.sh` handles macOS and Linux tarballs only.

For `cargo test`, `.github/workflows/test.yml` ("Stage generated bundle resources required by the Rust build") runs `npm run stage:pi-runtime`, runs `copy-wasm-grammars.sh`, touches `.env.bundle` and creates a placeholder `node/lib/node_modules/npm/`. Do the same locally before running Rust tests on a clean checkout.

### Build chain

`build.beforeBuildCommand` in `tauri.conf.json` is:

```
npm run install:sidecar:locked && npm run build && bash src-tauri/sidecar/scripts/copy-wasm-grammars.sh
```

`npm run build` triggers the `prebuild` script in `package.json`: `migrate:agents`, the `generate:registry`, `generate:agents`, `generate:tools` and `generate:hooks` generators, `check:handler-size`, then `stage:pi-runtime`. The Node.js runtime and agent-browser are not part of this chain; download them first.

## How the app finds resources at runtime

| Resource | Resolver |
| --- | --- |
| Resource directory | `run()` in `src-tauri/src/lib.rs` calls `tauri::utils::platform::resource_dir` and stores the result with `initialize_resource_dir` (`src-tauri/src/sidecar/config.rs`); `resolve_resources_dir` returns it |
| App root | `resolve_project_root` (`config.rs`). An executable that is not a Cargo test harness or a debug build inside Cargo's target directory (`current_executable_uses_development_resource_authority`) uses the resource directory and fails closed if it is unavailable. Development builds use the repo root (detected by `prompts/agents/`), else the current directory |
| Sidecar files | `resolve_sidecar_file`: `<root>/sidecar/<path>`, then `<root>/src-tauri/sidecar/<path>`, and only if the result stays inside the root |
| Node.js | `resolve_node_binary`: in a bundled runtime only `<root>/node/bin/node` (`node.exe` on Windows); in development a `node` of v20 or newer on `PATH` |
| npm | `resolve_npm` (`src-tauri/src/commands/cli_tools.rs`): bundled `node/lib/node_modules/npm/bin/npm-cli.js` beside the resolved node, else `npm` on `PATH` |
| agent-browser | `resolve_agent_browser_binary` (`config.rs`): `agent-browser/bin/<binary>` next to the executable, then under the resource directory, then `PATH`; absent means browser automation is unavailable |
| `.env.bundle` | `dotenv_candidate_paths` (`config.rs`): `<resources>/.env.bundle`, then `<resources>/.env` |
| `prompts/` (sidecar) | Rust passes the app root as `CLAUDE_PROJECT_DIR` (`configure_sidecar_env`); sidecar code reads `<root>/prompts` (`bundledPromptsDir()` in `lib/paths.mjs`) |
| `prompts/` (Rust commands) | `resolve_prompts_dir` (`src-tauri/src/commands/capability.rs`): repo root, then the resource directory, then the current directory |
| CCW assets | `resolve_ccw_assets_dir_from_root` (`src-tauri/src/commands/vault.rs`): `<root>/sidecar/ccw/assets`, then `<root>/src-tauri/sidecar/ccw/assets`, only inside the root |

A resource directory counts as a packaged runtime as soon as any of `sidecar/`, `prompts/`, `node/` or `.env.bundle` exists in it (`is_bundled_runtime_root`). From then on resolution stays inside that directory and fails if an individual resource is missing; it never falls back to a source checkout.

## Release verification gates

| Gate (`.github/workflows/release.yml`) | Platform | What it checks |
| --- | --- | --- |
| "Verify sidecar resources bundled in Orion.app" | macOS, hard | 13 required paths under `Contents/Resources/sidecar/`: `sdk-runner.mjs`, `memory/extract.mjs`, `node_modules/unpdf`, `node_modules/readdown`, the two Pi SDK entry points, `engine/pi-tool-registration.mjs`, `orion-pi-runtime/package.json`, `orion-pi-runtime/generated/manifest.sha256`, the canary and absence-verifier scripts, `package.json`, `package-lock.json` |
| "Verify packaged Pi runtime contract (macOS)" | macOS, hard | Runs the canary with the bundled `node/bin/node`, so a missing Node binary fails here |
| "Verify active-database publication boundary in Orion.app" | macOS, hard | `verify-active-db-authority-dormancy.mjs` against the resource tree |
| "Verify Claude runtime absence in Orion.app" | macOS, hard | `verify-claude-sdk-absence.mjs` run from the bundle |
| "Verify Windows resource layout" | Windows, informational | Lists five paths at the build output; prints "Resource verification is informational only." |
| "Verify installed Pi runtime contract (Windows)" and the two following steps | Windows, hard | Silently installs the NSIS setup, then runs the canary, the active-database verifier and the absence verifier from the installed tree |

Not checked by any gate: the `prompts/` directories, bundled npm, the agent-browser binary, `onboarding/` and `.env.bundle` on macOS.

The full release gate list, including the non-bundle gates, is in [release-pipeline.md](../development/release-pipeline.md#release-gates).

## Adding a bundled resource

1. Add the mapping to `bundle.resources` in `src-tauri/tauri.conf.json`. Every new `prompts/` directory needs its own entry. `tauri.conf.json` is SHA-256 pinned, so the same change updates its hash in `src-tauri/dormant-sidecar/active-database-dormancy-manifest.json` (see [tauri-security-configuration.md](tauri-security-configuration.md#where-the-settings-live)).
2. If the content is gitignored or generated, add the step that produces it to the release workflow before `tauri-apps/tauri-action`, to `beforeBuildCommand` or `prebuild` for local builds, and to the "Stage generated bundle resources" step in `test.yml` (the Rust build fails without it).
3. If losing the resource would break the app, add its path to the `required` list of the macOS hard gate in `release.yml`.
4. Resolve it at runtime from the app root (`resolve_project_root` in Rust, `CLAUDE_PROJECT_DIR` in the sidecar), never from `__dirname` climbs: the source tree and the bundle place `prompts/` at different depths relative to `sidecar/`.
5. Verify a real release build. macOS: `ls src-tauri/target/release/bundle/macos/Orion.app/Contents/Resources/<path>`. Windows: resources are packed into the NSIS installer, so install it (for example to a temporary directory with `/S /D=<dir>`) and inspect the installed tree. `npm run tauri:dev` runs from the source tree and does not exercise the bundle.

## Related docs

- [release-pipeline.md](../development/release-pipeline.md): the release workflow that stages, builds and verifies the bundle
- [ci-pipeline.md](../development/ci-pipeline.md): the `test.yml` jobs, including the staging step for `cargo test`
- [local-setup.md](../development/local-setup.md): preparing a clean checkout for local builds
- [tauri-security-configuration.md](tauri-security-configuration.md): `tauri.conf.json`, its hash pin and the asset scope over `$RESOURCE`
- [app-lifecycle.md](app-lifecycle.md): how `run()` resolves the resource directory at boot
- [orion-isolation-architecture.md](orion-isolation-architecture.md): how the sidecar resolves `prompts/` without user config
- [design-systems-architecture.md](design-systems-architecture.md): the feature that depends on the `design-systems/` and `craft/` mappings
