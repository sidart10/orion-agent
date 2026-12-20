> Last verified against code: **2026-11-11**.

# Local development setup

This doc takes a developer from a clean clone (or a fresh worktree) to a running desktop app. It covers the toolchain pins, the install steps, the scripts that start the stack, running the Cloudflare Worker locally, the env files involved, the one-dev-server rule, and the first-run failures with their cause. `CONTRIBUTING.md` is the short entry point; this is the detailed reference. Variable meanings live in [environment-variables.md](environment-variables.md). CI is in [ci-pipeline.md](ci-pipeline.md), releases in [release-pipeline.md](release-pipeline.md), migrations in [migrations.md](migrations.md). Platform coding rules are in [cross-platform-development.md](../architecture/cross-platform-development.md).

## Toolchain

| Tool | Required version | Where it is pinned | What enforces it |
| --- | --- | --- | --- |
| Node.js | `22.23.1` | `.nvmrc`; `engines.node` `>=22.23.1` in `package.json` and `src-tauri/sidecar/package.json` | `scripts/check-node-version.mjs` warns on a major mismatch and never blocks. CI installs from `.nvmrc` (`actions/setup-node` with `node-version-file`). |
| Rust | `1.88` or newer | `rust-version` in `src-tauri/Cargo.toml` | Cargo. There is no `rust-toolchain` file; CI uses `dtolnay/rust-toolchain@stable`. |
| Tauri | crate `~2.10`, `@tauri-apps/api` `2.10.1` | `src-tauri/Cargo.toml`, `package.json` | `npm run check:tauri-pairing` (CI). Bump both together. |
| tmux | any | not pinned | `scripts/dev-local.sh` `preflight` exits with "tmux not found" when absent. Only needed for that script. |
| macOS | 12.0 or newer for the built app | `bundle.macOS.minimumSystemVersion` in `src-tauri/tauri.conf.json` | Tauri bundler. |

Windows is also a build target (CI runs the Rust job on `windows-latest`). `scripts/dev-local.sh`, `scripts/setup-dev-signing.sh` and the cargo dev-signing runner are bash scripts; on Windows run the npm scripts directly.

## First-time setup

Run from the repo root (the worktree root when working in a worktree).

1. `nvm use` — selects the Node version in `.nvmrc`. The root `better-sqlite3` dependency is a native module built for the Node ABI it was installed under, so install and test under the same Node.
2. `npm ci --legacy-peer-deps` — root dependencies. This is the root install command in `.github/workflows/test.yml` and `.github/workflows/release.yml`. `scripts/dev-local.sh setup` runs `npm install` instead.
3. `npm run install:sidecar:locked` — runs `npm ci --prefix src-tauri/sidecar --legacy-peer-deps`. The sidecar has its own `package-lock.json`; without these modules the agent runtime does not start.
4. `npm run setup:dev-signing` — macOS only, once per machine. See [Dev code signing](#dev-code-signing-macos).
5. Optional: create `.env` at the repo root (see [Env files](#env-files)).
6. Before the first Rust build (`tauri:dev`, `cargo build` or `cargo test`), stage the bundle resources (see [Bundle resources the Rust build expects](#bundle-resources-the-rust-build-expects)).

`scripts/dev-local.sh setup` does steps 2 and 3 in one command.

## Starting the stack

| Command | What runs | Port |
| --- | --- | --- |
| `npm run tauri:dev` | The whole app: Tauri runs `beforeDevCommand` (`npm run dev`), compiles and launches the Rust binary, and the Rust process spawns the Node sidecar. | 3000 |
| `npm run tauri:dev:log` | Same, with output also written to `/tmp/orion-dev.log`. npm runs no `pretauri:dev` hook for this script name; `predev` still runs through `beforeDevCommand`. | 3000 |
| `npm run dev` | Next.js dev server only (`next dev --webpack`). The browser surface, without Rust or the sidecar. | 3000 |
| `npm --prefix orion-worker run dev` | Local Cloudflare Worker (`wrangler dev`). | 8787 |

### Pre-start hooks

`npm run dev` and `npm run tauri:dev` run npm `pre` scripts before starting:

| Hook | Steps |
| --- | --- |
| `pretauri:dev` | `scripts/clear-stale-next.mjs`, then `scripts/check-node-version.mjs` |
| `predev` | the same two scripts, then `npm run generate:registry`, then `npm run stage:pi-runtime` |

Because `tauri:dev` runs `npm run dev` as its `beforeDevCommand`, both hooks run on a `tauri:dev` start.

- `clear-stale-next.mjs` stamps `.next/.built-from-sha` with `git rev-parse HEAD`. When HEAD differs from the stamp it deletes `.next` so Next compiles from scratch. It never fails the start.
- `check-node-version.mjs` compares the running Node major with `.nvmrc` and prints one `[check-node-version]` warning on a mismatch. It always exits 0.
- `generate:registry` (`scripts/generate-skill-registry.mjs`) rewrites `src/lib/slash-commands/generated-registry.ts` when its content changes.
- `stage:pi-runtime` (`scripts/stage-orion-pi-runtime.mjs`) deletes and rebuilds the gitignored `src-tauri/sidecar/orion-pi-runtime/generated/`. It copies every skill directory under `prompts/skills`, the `*.md` files in `prompts/system` and `prompts/system-reminders`, the whole `prompts/agents` tree and, when it exists and is non-empty, `prompts/prompt-templates`, then writes a hashed manifest. A directory under `prompts/skills` without a `SKILL.md` is not skipped: `buildStagePlan` throws "skill directory without SKILL.md", which fails `predev` and so the whole `dev` or `tauri:dev` start. Unless `ORION_BUILD_SOURCE_COMMIT` is set, it records the source commit as `development-unattested`.

### How the window finds the frontend

`src-tauri/tauri.conf.json` sets `build.devUrl` to `http://localhost:3000`. The dev window loads whatever is serving port 3000, even when that server belongs to another worktree.

### How the sidecar finds Node in dev

`resolve_node_binary` in `src-tauri/src/sidecar/config.rs` uses the bundled `node/bin/node` only for a bundled runtime root. In a development root it takes the first absolute `node` on the parent process `PATH`, runs `node --version`, and rejects a major below 20 with "Node.js … found but Orion requires v20+." With no `node` on `PATH` it fails with "Unable to start AI engine — Node.js not found." Start `tauri:dev` from a shell where `nvm use` has run, so the sidecar gets the pinned Node. Sidecar lifecycle: [sidecar-overview.md](../architecture/sidecar-overview.md).

## `scripts/dev-local.sh`

A bash wrapper that runs dev servers in a tmux session named `orion-dev`, one window per server. Every window runs `nvm use` first (a no-op when nvm is not installed at `$HOME/.nvm`).

| Subcommand | Behaviour |
| --- | --- |
| `up` (default) | Runs `preflight`, then starts the `app` window (`npm run tauri:dev`) and prints a port check. |
| `up --all` | Also starts `worker` (`npm --prefix orion-worker run dev`). |
| `down` | Kills the tmux session. |
| `status` | Lists the session windows and checks ports 3000, 8787 and 6006. |
| `logs <name>` | Prints a window's pane (`app`, `worker`), starting up to 400 lines back in its scrollback. |
| `restart <name>` | Kills and restarts one window. |
| `attach` | Attaches to the tmux session (`Ctrl-b d` detaches). |
| `setup` | `npm install`, then `npm run install:sidecar:locked`. |

`preflight` stops with an error when `tmux`, `npm` or `cargo` is missing, when `node_modules/` is missing, or when `src-tauri/sidecar/node_modules/` is missing. It warns, without stopping, when Node does not resolve to `v22.*`. Starting a window that already exists is skipped with a warning.

`tests/unit/scripts/release-workflow.spec.ts` asserts that this script contains `npm run install:sidecar:locked`. Keep that string when editing the script.

`setup` does not install `orion-worker/` dependencies; see the next section.

## Running the Worker locally

The app does not need a local Worker. Rust resolves the Worker base URL from `ORION_PROXY_URL` and falls back to `DEFAULT_PROXY_URL` (the deployed Worker) in `src-tauri/src/sidecar/config.rs`; `get_worker_url` in `src-tauri/src/commands/billing.rs` does the same. Several frontend modules hardcode the deployed URL instead (for example `WORKER_URL` in `src/lib/firebase/auth.ts`, `PROXY_URL` in `src/lib/auth/relink-device.ts` and the inline URL in `src/hooks/useAuth.ts`), so those requests reach the deployed Worker whatever `ORION_PROXY_URL` says. List the files that contain the URL with:

```bash
rg -l "your-proxy.example.com" src
```

To run the Worker:

1. `npm ci --prefix orion-worker` — the Worker has its own `package-lock.json`.
2. Put local secrets in `orion-worker/.dev.vars`. It is gitignored. The bindings the Worker reads are `export type Bindings` in `orion-worker/src/index.ts`, plus `AI_GATEWAY_API_KEY` and `AZURE_OPENAI_API_KEY`, which the `/config` handler reads through a cast; the comments in the `[vars]` block of `orion-worker/wrangler.toml` name only some of the secrets. Never put secret values in `wrangler.toml`. The secrets pattern is in [cloudflare-secrets-pattern.md](../architecture/cloudflare-secrets-pattern.md).
3. `npm --prefix orion-worker run dev` (or `scripts/dev-local.sh up --all`). `wrangler.toml` `[dev] port = 8787`.
4. To route the Rust and sidecar traffic to it, set `ORION_PROXY_URL=http://localhost:8787` in the repo-root `.env` or the shell that starts `tauri:dev`.

The Worker schema that runs is `orion-worker/migrations/`.

Worker architecture: [worker-overview.md](../architecture/worker-overview.md). Deploys, secrets, KV flags and D1 operations: [worker-operations.md](worker-operations.md).

## Env files

Names and readers only. What each variable does is in [environment-variables.md](environment-variables.md).

| File | Committed | Read by |
| --- | --- | --- |
| `.env.example` | yes | Nobody at runtime. A commented template; its header says to copy it to `.env` at the repo root. It lists only a few variables. |
| `.env` (repo root) | no (gitignored) | `load_dotenv` in `src-tauri/src/sidecar/config.rs`, in development builds. The first candidate is `<repo root>/.env`, taken from `CARGO_MANIFEST_DIR` at compile time, so a worktree build reads its own worktree's `.env`. The full search order is in [environment-variables.md](environment-variables.md#how-load_dotenv-picks-a-file). |
| `.env.local` | no (gitignored) | The header of `src/lib/feature-flags.ts` documents it as the place for its `NEXT_PUBLIC_*` flags (`getEnvFlag` reads `NEXT_PUBLIC_<name>`). The Rust loader does not read it. |
| `src-tauri/.env.bundle` | no (gitignored) | Packaged builds: `load_dotenv` tries `<resources>/.env.bundle`, then `<resources>/.env`. It is also listed in `bundle.resources`, so it must exist for the Rust build (see below). |
| `orion-worker/.dev.vars` | no (gitignored) | `wrangler dev`. |
| `evals/langfuse/.env.example` | yes | Template for the legacy Langfuse eval harness; see `evals/langfuse/README.md`. |

Process-environment forwarding into the sidecar is covered in [env-var-forwarding.md](../architecture/env-var-forwarding.md); what each child process of the sidecar receives is in [child-process-environment.md](../architecture/child-process-environment.md).

## Bundle resources the Rust build expects

`bundle.resources` in `src-tauri/tauri.conf.json` lists paths that a fresh checkout does not contain because they are gitignored or generated. `src-tauri/build.rs` runs `tauri_build::build()` on every cargo build of the app crate, including the one `tauri:dev` starts. In the `host-process-platform` job of `.github/workflows/test.yml`, the step "Stage generated bundle resources required by the Rust build" creates these paths before the job's `cargo test` steps. Do the same locally before your first Rust build:

```bash
npm run stage:pi-runtime
bash src-tauri/sidecar/scripts/copy-wasm-grammars.sh
touch src-tauri/.env.bundle
mkdir -p src-tauri/node/lib/node_modules/npm
touch src-tauri/node/lib/node_modules/npm/.gitkeep
```

| Resource path (under `src-tauri/`) | Created by |
| --- | --- |
| `sidecar/node_modules/` | `npm run install:sidecar:locked` |
| `sidecar/orion-pi-runtime/generated/` | `npm run stage:pi-runtime` (also run by `predev`) |
| `sidecar/wasm/` | `copy-wasm-grammars.sh`, which copies tree-sitter grammars out of `src-tauri/sidecar/node_modules/tree-sitter-wasms/out`. It exits with "tree-sitter-wasms not installed" when the sidecar dependencies are missing. |
| `.env.bundle` | `touch` (an empty file is enough for the build) |
| `node/lib/node_modules/npm/` | `mkdir` |

`src-tauri/agent-browser/bin/`, `src-tauri/node/bin/` and `src-tauri/resources/onboarding/audio/` exist in git as `.gitkeep` placeholders. Release packaging is covered in [tauri-resource-bundling.md](../architecture/tauri-resource-bundling.md) and [release-pipeline.md](release-pipeline.md).

## Dev code signing (macOS)

BYOK keys are stored in the macOS Keychain. An unsigned `tauri dev` binary changes signature on every rebuild, so the keychain ACL stops matching and macOS prompts again on each read.

1. `npm run setup:dev-signing` runs `scripts/setup-dev-signing.sh`. It creates a self-signed code-signing identity named `Orion Dev` in the login keychain, trusts it for code signing in the System keychain (asks for the admin password via `sudo`), and asks for the login keychain password to authorise `codesign`. It exits early when the identity already exists, and does nothing off macOS.
2. `src-tauri/.cargo/config.toml` sets `src-tauri/dev-codesign-runner.sh` as the cargo `runner` for `aarch64-apple-darwin` and `x86_64-apple-darwin`.
3. The runner signs each fresh binary with `Orion Dev`, identifier `com.orionagent.app` and `src-tauri/Entitlements.plist`, then execs it. When the identity is absent it execs the binary unsigned. When `codesign` fails it prints "[dev-codesign] WARNING: codesign failed — launching unsigned" and still launches.
4. After the first keychain prompt with the signed build, choose "Always Allow"; it then persists across rebuilds.

## Worktrees and the one-dev-server rule

- The primary checkout stays on `main`. Feature work happens in worktrees under `.claude/worktrees/<name>`.
- A new worktree has no `node_modules/`. Run the install steps in it before starting anything; `dev-local.sh` refuses to start without them.
- Port 3000 is shared by every worktree, and the Tauri window loads whatever owns it. Run one `tauri:dev` at a time. Before UI verification, find the server and its directory:

  ```bash
  lsof -ti :3000 -sTCP:LISTEN
  lsof -a -d cwd -p <pid>
  ```

- `.claude/launch.json` defines preview targets `next-dev` and `tauri-dev` (port 3000) and `worker-dev` (8787).
- `.next/` is per worktree and is cleared on start when HEAD moved (`clear-stale-next.mjs`).
- After a branch's PR merges, `scripts/wt-cleanup.sh <branch>` removes its worktree and deletes the branch. It refuses when any file the branch changed since its merge-base still differs from `origin/main`, unless `--force` is passed. `scripts/wt-cleanup.sh --sweep` lists local branches whose changes are all in `origin/main`. The landed check compares committed branch content only. When `git worktree remove` refuses because the worktree has uncommitted or untracked files, the script retries with `git worktree remove --force`, so those files are deleted. Commit or copy anything you need from the worktree before running it. It does not stop running dev servers; run `scripts/dev-local.sh down` or stop `tauri:dev` first.

## Git hooks

No git hook is active after a fresh install: `package.json` has no `prepare` script and no script sets `core.hooksPath`. `.husky/pre-commit` (lint-staged) and `scripts/githooks/post-commit` are opt-in; what each does and how to enable it is in [ci-pipeline.md](ci-pipeline.md#git-hooks).

## First-run failures

| Symptom | Cause | Fix |
| --- | --- | --- |
| Tests fail with a `NODE_MODULE_VERSION` mismatch | `better-sqlite3` was installed under a different Node major than the one running the tests | `nvm use`, then reinstall root dependencies |
| `[check-node-version] shell Node vN ≠ .nvmrc v22` | Shell Node differs from `.nvmrc` | `nvm use`; the start continues either way |
| `dev-local.sh`: "tmux not found", "cargo not found" | Missing tool | Install it, or run `npm run tauri:dev` directly (cargo is still required) |
| `dev-local.sh`: "Root deps missing" or "Sidecar deps missing" | `node_modules/` or `src-tauri/sidecar/node_modules/` absent (typical in a new worktree) | `scripts/dev-local.sh setup`, or steps 2 and 3 above |
| App starts but the agent reports "Unable to start AI engine — Node.js not found" or "Orion requires v20+" | No suitable `node` on the `PATH` that `tauri:dev` inherited | Start from a shell with the pinned Node active |
| The first Rust build (`tauri:dev`, `cargo build` or `cargo test`) on a fresh checkout fails | `bundle.resources` entries that CI stages first do not exist yet | Run the staging commands in [Bundle resources](#bundle-resources-the-rust-build-expects) |
| `npm run dev` or `tauri:dev` stops in `predev` with "stage-orion-pi-runtime: skill directory without SKILL.md" | A directory under `prompts/skills/` has no `SKILL.md` (for example a half-created or leftover skill folder) | Add the `SKILL.md` or remove the directory |
| `copy-wasm-grammars.sh`: "tree-sitter-wasms not installed" | Sidecar dependencies not installed | `npm run install:sidecar:locked` |
| macOS asks for the login password on every keychain read; BYOK keys do not apply | Unsigned dev binary | `npm run setup:dev-signing`, then "Always Allow" |
| The dev window shows another branch's UI | Another worktree's server owns port 3000 | Find it with the `lsof` commands above and stop it |
| Billing, auth or memory calls hit production while a local Worker runs | `ORION_PROXY_URL` unset, or the call comes from a frontend module with a hardcoded Worker URL | Set `ORION_PROXY_URL`; frontend hardcoded URLs are not affected |

## Key files

| Path | Owns |
| --- | --- |
| `.nvmrc` | Node version pin |
| `package.json` | Root scripts (`dev`, `tauri:dev`, `predev`, `pretauri:dev`, `install:sidecar:locked`, `setup:dev-signing`, `stage:pi-runtime`) and `engines` |
| `src-tauri/sidecar/package.json` | Sidecar dependencies and `engines` |
| `src-tauri/Cargo.toml` | Rust `rust-version` and the `tauri` crate pin |
| `src-tauri/tauri.conf.json` | `devUrl`, `beforeDevCommand`, `bundle.resources` |
| `src-tauri/.cargo/config.toml` | macOS dev-signing cargo runner |
| `src-tauri/dev-codesign-runner.sh` | Signs and launches each dev binary |
| `scripts/setup-dev-signing.sh` | Creates the `Orion Dev` identity |
| `scripts/dev-local.sh` | tmux-based stack launcher |
| `scripts/check-node-version.mjs` | Warn-only Node check |
| `scripts/clear-stale-next.mjs` | Clears `.next` when HEAD changes |
| `scripts/stage-orion-pi-runtime.mjs` | Stages prompts into the Pi runtime package |
| `src-tauri/sidecar/scripts/copy-wasm-grammars.sh` | Copies tree-sitter grammars to `sidecar/wasm/` |
| `src-tauri/src/sidecar/config.rs` | `load_dotenv`, `resolve_node_binary`, `DEFAULT_PROXY_URL` |
| `orion-worker/wrangler.toml` | Worker dev port and non-secret `[vars]` |
| `orion-worker/src/index.ts` | `export type Bindings`, the list of Worker bindings and secrets |
| `scripts/wt-cleanup.sh` | Worktree teardown after merge |
| `.claude/launch.json` | Preview targets |

## Related docs

- [environment-variables.md](environment-variables.md): what each variable does and where it is read
- [ci-pipeline.md](ci-pipeline.md): every CI job and its local reproduction, git hooks
- [tests/README.md](../../tests/README.md): running each test layer
- [release-pipeline.md](release-pipeline.md): tagging, building and promoting a release
- [migrations.md](migrations.md): adding a database migration
- [worker-operations.md](worker-operations.md): Worker deploys, secrets and KV flags
- [tauri-resource-bundling.md](../architecture/tauri-resource-bundling.md): bundle resources and how they ship
- [cross-platform-development.md](../architecture/cross-platform-development.md): platform coding rules
