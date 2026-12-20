> Last verified against code: **2026-11-11**.

# CI pipeline

This doc maps every GitHub Actions workflow that gates pull requests, every job in it, what it runs, whether it can fail the run, and the local command that reproduces it. It also covers the remote-box workflow (Crabbox), the git hooks, the CodeRabbit config and the ast-grep rules. Read it before you push a change that touches a gate, or when a check goes red. The tag-driven build, signing and promotion workflows (`release.yml`, `promote-release.yml`) are covered in [release-pipeline.md](release-pipeline.md). Installing the toolchain is covered in [local-setup.md](local-setup.md). The gitignored bundle resources that Rust builds need are listed in [tauri-resource-bundling.md](../architecture/tauri-resource-bundling.md).

## Workflow inventory

List the workflows with `ls .github/workflows`.

| Workflow | Trigger | Purpose |
| --- | --- | --- |
| `test.yml` (name `CI Pipeline`) | `push` and `pull_request` to `main` or `develop`; `workflow_dispatch` | The main PR gate. Covered below. |
| `brand-gate-check.yml` | `pull_request` touching `src/components/ui/**` (any base branch) | Brand-rule scan of the UI primitives. |
| `canvas-restore-guard.yml` | `pull_request` to `main` and `push` to `main`, both filtered to the canvas paths listed in the file; `workflow_dispatch` | Guards the canvas toolbar, HTML preview bridge and annotation composer against stale-branch regressions. |
| `crabbox.yml` | `workflow_dispatch` only, with Crabbox lease inputs | Hydrates a self-hosted Crabbox runner. It gates nothing. |
| `release.yml` | `push` of a `v*` tag | Release build. See [release-pipeline.md](release-pipeline.md). |
| `promote-release.yml` | `workflow_dispatch` | Release promotion. See [release-pipeline.md](release-pipeline.md). |

`test.yml` and `canvas-restore-guard.yml` set `concurrency: { group: ${{ github.workflow }}-${{ github.ref }}, cancel-in-progress: true }`, so a new push to the same ref cancels the run in progress. Every `actions/setup-node` step in these workflows reads the Node version from `.nvmrc`. The Crabbox `hydrate` job has no setup-node step and uses whatever Node the self-hosted runner provides.

## Merge blocking and branch protection

Branch protection settings (which checks are required, review rules) live in the GitHub repository settings, not in the repo. Nothing in the tree says which check names are required. Check them in the repository settings or with `gh api repos/sidart10/orion-agent/branches/main/protection`.

What the YAML does show:

- `integration-tests` in `test.yml` sets `continue-on-error: true`. It is the only PR-gate job that does.
- The `summary` job in `test.yml` (`Pipeline Summary`) runs with `if: always()` and exits 1 unless every other job except `integration-tests` reports `success`. It is the single job that aggregates the run.
- `brand-gate-check.yml` and `canvas-restore-guard.yml` are path-filtered. When a PR does not touch their paths they do not run, so they produce no check at all.

## The `test.yml` jobs

Every job except `tauri-pairing`, `security-audit` and `summary` installs with `npm ci --legacy-peer-deps` and then `npm run install:sidecar:locked` (`npm ci --prefix src-tauri/sidecar --legacy-peer-deps`). Use the same two commands locally before reproducing any job.

`test.yml` sets `CI: true` for every job, and `vitest.config.ts` reads `process.env.CI`: when it is set, the `unit` project excludes a list of quarantined specs and the `integration` project excludes `tests/integration/sidecar/pdf-export.spec.ts`. A local run without `CI` set therefore runs specs that CI skips, and their failures do not reproduce a CI result. Prefix local vitest commands with `CI=true` to match CI. Read the quarantine list in the `exclude` arrays of `vitest.config.ts`. How to run each test layer (unit, integration, E2E, visual) locally is in [tests/README.md](../../tests/README.md).

| Job (check name) | Runner | Fails the summary | What it runs | Local reproduction |
| --- | --- | --- | --- | --- |
| `tauri-pairing` (Tauri Version Pairing) | ubuntu | yes | `node scripts/check-tauri-pairing.mjs` | `npm run check:tauri-pairing` |
| `unit-tests` (Unit Tests (shard N/4)) | ubuntu, 4 shards, `fail-fast: false` | yes | ESLint, prompt lint, sidecar `.d.mts` drift, `src/` type check, Pi runtime staging, unit tests | See the step table below |
| `pi-runtime-contract` (Pi Runtime Contract (exact pinned runtime)) | ubuntu | yes | Runtime, model and absence gates, then the contract spec matrix | See [Pi runtime contract](#pi-runtime-contract) |
| `pi-project-switch-platform` (Pi Project-Switch Filesystem) | ubuntu and windows | yes | `node scripts/verify-test-paths.mjs` on the spec path, then one filtered run of `tests/unit/sidecar/engine/pi-project-switch-state.spec.ts` | The `npx vitest run ...` line from the job |
| `host-process-platform` (Host Process Lifecycle) | macos and windows | yes | Rust process-supervision tests | See [Rust tests in CI](#rust-tests-in-ci) |
| `integration-tests` (Integration Tests (5% coverage)) | ubuntu | no (`continue-on-error: true`) | `npx vitest run --project=integration --coverage`, then a line-coverage floor of 5% read from `coverage/coverage-summary.json` (the step is titled "10%" but compares against 5; a missing summary file only warns and exits 0) | `CI=true npx vitest run --project=integration --coverage` |
| `e2e-tests` (E2E Tests (macOS)) | macos, `needs: [unit-tests, integration-tests]` | yes | `npm run build`, then one Playwright smoke test | See [E2E smoke](#e2e-smoke) |
| `security-audit` (Security Audit) | ubuntu, `fetch-depth: 10` | yes | `./tests/scripts/security-audit.sh` | `./tests/scripts/security-audit.sh` |
| `summary` (Pipeline Summary) | ubuntu, `if: always()` | is the aggregate | Prints each job result; exits 1 on any non-`success` except `integration-tests` | none |

### `unit-tests` steps

Each shard runs these steps in order. A failing step fails the shard.

| Step | Command | What breaks it |
| --- | --- | --- |
| Run ESLint | `npm run lint` (`eslint src/`) | Lint errors under `src/`. The sidecar is not linted here; `npm run lint:sidecar` and `npm run lint:all` exist but no workflow runs them. |
| Prompt lint | `npm run lint:prompts` | Runs `scripts/lint-no-prefixed-orion-tools.mjs`, `scripts/lint-manifest-readers.mjs`, `npm run lint:shipped-prompts` and `npm run check:generated`. `check:generated` runs the `--check` mode of the skill, agent, tools and hooks registry generators, so a stale generated registry fails here. Regenerate with `npm run generate:registry`, `generate:agents`, `generate:tools`, `generate:hooks`. |
| Sidecar type-shim drift | `npm run generate:sidecar-dts:check` | A `.d.mts` shim under `src-tauri/sidecar/` out of step with its `.mjs` exports. Regenerate with `npm run generate:sidecar-dts`. |
| Type check | `npx tsc -p tsconfig.src.json --noEmit` | Any type error in the `src/` program. `tsconfig.src.json` extends `tsconfig.json` and excludes `tests`, `src-tauri`, `orion-worker`, `prompts` and `src/**/*.stories.tsx`. A bare `npx tsc --noEmit` uses `tsconfig.json`, which includes `tests/`, so its error count is not the CI gate. |
| Stage Pi runtime | `npm run stage:pi-runtime` | Staging failure. The unit canary spec `tests/unit/sidecar/scripts/pi-runtime-contract-canary.spec.ts` validates the staged, gitignored runtime payload, so this step must run before the tests. |
| Unit tests | `npx vitest run --project=unit --shard=N/4 --reporter=dot --silent=passed-only` | Any failing unit spec. Coverage is not collected on PRs; run `npm run test:coverage` by hand when you need it. |

Run the whole unit project locally with `CI=true npm run test:unit`.

### Pi runtime contract

The `pi-runtime-contract` job sets `NPM_CONFIG_ENGINE_STRICT=true`, so an install under a Node version outside a package's `engines` range fails. Steps, in order:

1. `npm run stage:pi-runtime`.
2. `npm run check:active-db-authority-dormancy` (`src-tauri/sidecar/scripts/verify-active-db-authority-dormancy.mjs --repo-root . --json`).
3. `npm run check:runtime-compat -- --node-binary "$(command -v node)" --json` (`scripts/check-runtime-compat.mjs`).
4. `npm run check-models -- --json` (`scripts/check-offered-models.mjs`), the offered-model and tool-capability inventory.
5. `npm run check:claude-absence` (`src-tauri/sidecar/scripts/verify-claude-sdk-absence.mjs --repo-root . --sidecar-root src-tauri/sidecar --json`). This is the source-tree half of the removed Claude Agent SDK (ADR-008, Spec 9) absence contract. It reports five violation classes: a declared dependency, a lockfile entry, an installed package, a deleted Claude-only runtime file still on disk, and a live runtime import. Imports are found by parsing, so prose and comments that name the removed SDK stay legal; a file that fails to parse fails the gate. The release jobs run the same verifier against the packaged macOS app and the installed Windows tree.
6. `npm run check:pi-runtime-contract` (`src-tauri/sidecar/scripts/pi-runtime-contract-canary.mjs --sidecar-root src-tauri/sidecar --json`).
7. The blocking tool-surface matrix. The job reads the spec list from the `PI_RUNTIME_CONTRACT_SPECS` env block, runs `node scripts/verify-test-paths.mjs` on it (exit 1 if any listed path is missing or not a file), then runs those specs with `npx vitest run`.

Print the matrix spec list with:

```bash
rg "^        tests/" .github/workflows/test.yml
```

To promote a spec into the blocking matrix, add its repo-relative path as a new line in the `PI_RUNTIME_CONTRACT_SPECS` block. A misspelled or deleted path fails `verify-test-paths.mjs` before vitest runs, so the matrix cannot silently shrink. `tests/integration/sidecar/pi-feature-parity.spec.ts` is not in the list; it runs only inside `integration-tests`, which cannot fail the summary.

### Rust tests in CI

`host-process-platform` installs stable Rust (`dtolnay/rust-toolchain@stable`) and stages the gitignored bundle resources the Rust build expects: `npm run stage:pi-runtime`, `bash src-tauri/sidecar/scripts/copy-wasm-grammars.sh`, an empty `src-tauri/.env.bundle`, and a placeholder `src-tauri/node/lib/node_modules/npm/.gitkeep`. It then runs:

| Command | OS |
| --- | --- |
| `cargo test --manifest-path src-tauri/Cargo.toml --test host_process_platform -- --test-threads=1` | macOS, Windows |
| `cargo test --manifest-path src-tauri/Cargo.toml sidecar::manager::host_process_migration_contract --lib -- --test-threads=1` | macOS only |
| `cargo test --manifest-path src-tauri/Cargo.toml manager_generation_fence --lib` | macOS only |
| `cargo test --manifest-path src-tauri/Cargo.toml --test host_process_migration_contract` | macOS, Windows |

These are the only Rust commands in the PR gate. No workflow runs `cargo check`, `cargo clippy` or the other integration tests under `src-tauri/tests/` (list them with `ls src-tauri/tests`). The library still has to compile on macOS and Windows for these tests to run.

### E2E smoke

`e2e-tests` sets `NODE_OPTIONS=--max-old-space-size=4096`, installs Playwright Chromium, runs `npm run build`, then:

```bash
PLAYWRIGHT_STATIC_EXPORT=1 BASE_URL=http://127.0.0.1:3000 \
  npx playwright test --project=chromium tests/e2e/homepage.spec.ts --grep "should load the application"
```

`npm run build` triggers the `prebuild` script, so this job also runs `migrate:agents`, the four registry generators, `npm run check:handler-size` and `stage:pi-runtime`. If `handleQueryInternal` or a named helper in `src-tauri/sidecar/query/handler.mjs` exceeds its line budget (`MAX_ORCH`, `MAX_HELPER` in `scripts/check-handler-size.mjs`), the build fails here. With `PLAYWRIGHT_STATIC_EXPORT` set, `playwright.config.ts` serves the static export with `node scripts/serve-static-export.mjs out 3000`. The rest of `tests/e2e/` does not run in CI. On failure the job uploads `test-results/` and `playwright-report/` as the `playwright-results` artifact.

### Security audit

`tests/scripts/security-audit.sh` runs four checks. Two count as violations and exit 1:

1. A key-shaped string (Anthropic key body, or `ANTHROPIC_API_KEY=`, `GEMINI_API_KEY=`, `OPENROUTER_API_KEY=` followed by a long value) in `src/` (recursive grep), or in tracked `.ts`, `.tsx`, `.js`, `.mjs`, `.cjs` and `.json` files (`git grep`) excluding `tests/**`, `**/*.spec.ts` and `**/*.test.ts`.
2. A tracked `.env` at the repo root, or a tracked path anywhere that ends in `.env.local`, `.env.production` or `.env.development` (only the `.env` pattern is anchored to the root in the `git ls-files | grep -E` filter).

The other two never fail the job. Step 3 scans the last 10 commits of `git log -p` for an Anthropic key body. Its `if` tests a pipeline that ends in `head -5`, so the step prints its "[WARNING] API keys may exist in git history" line on every run, whether or not anything matched; read the lines above the warning to see whether there was a match. Step 4 prints Keychain references found under `src-tauri/src/` or `src-tauri/Cargo.toml`, or an info line when there are none.

## Path-filtered guards

### Brand gate

`brand-gate-check.yml` has two jobs; neither installs dependencies.

| Job | Command |
| --- | --- |
| `blocking-button` | `node scripts/brand-gate-check/scanner.mjs --path src/components/ui/button.tsx --blocking` |
| `blocking-sweep-ui` | `node scripts/brand-gate-check/scanner.mjs --path src/components/ui/ --blocking --format=github` |

The scanner applies the rules in `scripts/brand-gate-check/rules.mjs` to `.ts` and `.tsx` files. It exits 1 only when `--blocking` is passed and at least one finding exists. Without `--blocking` it reports and exits 0. Run either command locally; `--format` accepts `text`, `json` or `github`. This scanner is separate from `npm run design:primitives-lint`, which no workflow runs. The design-specific gates, their rules and how to fix a failure are in [design-gates.md](../design/reference/design-gates.md).

### Canvas restore guard

The `guard` job runs `npm run check:canvas-restore`, which is:

1. `node scripts/check-canvas-restore-guard.mjs`: for each file in its `checks` array (`CanvasToolbar.tsx`, `HtmlPreview.tsx`, `VisualAnnotationShell.tsx`, `html-artifact-template.ts`, `canvasStore.ts`), every listed string must appear verbatim. A missing file or a missing string exits 1.
2. `vitest run tests/unit/components/canvas/CanvasToolbar.spec.tsx tests/unit/lib/canvas/html-artifact-template.spec.ts`.

If you rename a guarded symbol, test id or label on purpose, update the matching string in `scripts/check-canvas-restore-guard.mjs` in the same PR. The workflow's path filter includes the guard script and `package.json`, so the PR re-runs the guard.

## What no workflow runs

Confirm with `rg -n "npm run (design:|ast-grep|lint:sidecar|lint:all|test:xstate|test:e2e|test:coverage|harness:check)|cargo (check|clippy)" .github/workflows`. The only hit is a comment in `test.yml` that mentions `npm run test:coverage`. None of these run in any workflow:

| Check | Local command |
| --- | --- |
| Sidecar ESLint | `npm run lint:sidecar` |
| Design token and primitive lint | `npm run design:check` (`design:lint` on `docs/design/orion.design.md`, then `design:primitives-lint`) |
| ast-grep structural rules | `npm run ast-grep:scan` |
| XState model tests | `npm run test:xstate` |
| Full E2E suite | `npm run test:e2e` |
| Coverage | `npm run test:coverage` |
| Rust check and lint (the crate is compiled only by the `host-process-platform` tests and the release builds) | `cargo check` and `cargo clippy` in `src-tauri/` |
| Worker tests and typecheck | `npm test` and `npm run typecheck` in `orion-worker/` |
| Eval harnesses (Node; none runs in CI) | see `evals/README.md` |

`release.yml` and `promote-release.yml` run their own gates on tags and dispatch; see [release-pipeline.md](release-pipeline.md).

## Crabbox

Crabbox leases remote build boxes. Two files configure it:

- `.crabbox.yaml` sets the profile (`orion-agent-check`), the Actions hookup (`actions.workflow: .github/workflows/crabbox.yml`, `job: hydrate`, runner label `crabbox`), the sync rules (it excludes `node_modules`, `.next`, `out`, `src-tauri/target`, `coverage`, `evidence` and other derived directories), the preflight tools, the env allowlist (`CI`, `NODE_OPTIONS`), SSH settings and two jobs:
  - `launch`: installs Rust if missing, runs `npm ci --legacy-peer-deps`, `bash scripts/download-bundled-node.sh`, `npm run install:sidecar:locked`, `bash src-tauri/sidecar/scripts/copy-wasm-grammars.sh`, creates `src-tauri/.env.bundle` if absent, then `npm run tauri:dev` held open (`stop: never`). The comments in the file give the `crabbox warmup`, `run`, `vnc`, `screenshot` and `stop` sequence for a macOS desktop box.
  - `detected`: `orion-worker` `npm ci && npm test`, then `bun install --frozen-lockfile && bun run test`, then `cargo test` in `scripts/tauri-signer` and `src-tauri` (`stop: auto`).
- `.github/workflows/crabbox.yml` runs one job, `hydrate`, on `[self-hosted, <crabbox_runner_label>]`. It checks out `inputs.ref` (or the dispatching ref), runs plain `npm ci` (without `--legacy-peer-deps`, unlike the root installs in `test.yml` and the `launch` job) if `package-lock.json` exists (also `pnpm install --frozen-lockfile` when `pnpm-lock.yaml` exists and `go mod download` when `go.mod` exists), writes the lease state under `$HOME/.crabbox/actions/<crabbox_id>.*`, then polls every 15 seconds until a `<crabbox_id>.stop` file appears or the keep-alive window (input `crabbox_keep_alive_minutes`, default 90; a non-numeric value falls back to 90) ends. The job's `timeout-minutes: 120` cancels it at two hours whatever the keep-alive input says. `crabbox_id` must match `[A-Za-z0-9_-]+` or the step exits 2.

`.crabbox` and `evidence` are gitignored. Crabbox is not part of the PR gate.

## Git hooks

No git hook is installed by `npm ci`. `package.json` has no `prepare` script, and `husky`, `lint-staged` and `prettier` are not in `package-lock.json`. Git runs a hook from these files only if you enable it yourself, by pointing `core.hooksPath` at its folder or, for `post-commit`, by symlinking it into `.git/hooks/`.

| File | What it does when enabled |
| --- | --- |
| `.husky/pre-commit` | Runs `npx lint-staged`, which reads `.lintstagedrc.json`: `eslint --fix` then `prettier --write` on staged `*.{ts,tsx,js,jsx}`, and `prettier --write` on staged `*.{json,md}`. Neither `lint-staged` nor `prettier` is a project dependency, so the hook works only where both are available outside the repo install. |
| `scripts/githooks/post-commit` | Reads the last commit message for `ISS-YYYYMMDD-NNN` ids and stamps `last-verified: <today>` on matching files in a fixed Claude Code memory folder under `$HOME/.claude/projects/`. It exits 0 when that folder is missing. Skip it with `SKIP_MEMORY_HOOK=1`. Its header gives two ways to enable it: `git config core.hooksPath scripts/githooks`, or a symlink at `.git/hooks/post-commit`. |

`core.hooksPath` takes one folder, so pointing it at `.husky` or at `scripts/githooks` leaves the other folder's hook inactive. The symlink route for `post-commit` avoids that only while `core.hooksPath` is unset.

## CodeRabbit

`.coderabbit.yaml` sets only `language: en-US`. It configures no path filters, review profile or tool settings.

## ast-grep rules

`sgconfig.yml` points ast-grep at `ast-grep/rules`. `@ast-grep/cli` is a dev dependency; run `npm run ast-grep:scan`. List the rules with `ls ast-grep/rules`. Each rule targets `tsx` string fragments (class strings) and carries a `fix:` rewrite:

| Rule id | Matches | Rewrites to |
| --- | --- | --- |
| `bg-red-to-orion-error` | `bg-red-400/500/600` with optional `/opacity` | `bg-orion-error` plus the opacity suffix |
| `remove-italic-classes` | the `italic` class | removes it |
| `remove-rounded-classes` | `rounded` and `rounded-sm/md/lg/xl/2xl/full/none`, skipping strings that contain `animate-spin` | removes it; the `rounded-pill`, `rounded-card` and other carve-out classes do not match |
| `text-blue-to-orion-gold` | `text-blue-400/500/600` | `text-orion-gold` (severity `warning`; the message asks you to use `text-orion-info` for informational blue) |
| `text-gray-to-orion-fg-muted` | `text-gray-300/400/500/600` | `text-orion-fg-muted` |

The design rules these encode are in `DESIGN.md` (No italics, Radius §6). No workflow runs the scan.

## Dependabot and CODEOWNERS

`.github/dependabot.yml` configures one ecosystem, `npm` at directory `/`; `src-tauri/sidecar/`, `orion-worker/`, Cargo and GitHub Actions have no entry. It sets `open-pull-requests-limit: 0` for that entry, so Dependabot opens no scheduled version-update PRs (the file's comment states that security-update PRs still open). Minor and major bumps of `@tauri-apps/api` and `@tauri-apps/cli` are ignored, so the bot does not open a minor or major bump of either package. With no `cargo` entry, the bot does not touch the `tauri` crate.

`.github/CODEOWNERS` assigns `@sidart10` to the active-database authority files, `src-tauri/src/sidecar/events.rs`, `src-tauri/src/sidecar/types.rs` and `src-tauri/tauri.conf.json`. Whether code-owner review is required depends on branch protection, which is not in the repo.

## Changing a gate safely

1. Edit the workflow and the script it calls in the same PR, and run the script locally first with the command in the tables above.
2. To add a blocking job to `test.yml`, add it to the `summary` job's `needs` list and to its `if` condition. A job missing from `summary` can only block merge if branch protection names it directly.
3. Adding `continue-on-error: true` to a job, or dropping it from the `summary` condition, makes it advisory. Say so in the PR.
4. For the Pi contract matrix, add spec paths to `PI_RUNTIME_CONTRACT_SPECS`; `verify-test-paths.mjs` rejects a path that does not exist.
5. When you bump `@tauri-apps/api`, bump the `tauri` crate in `src-tauri/Cargo.toml` (tilde requirement) and `src-tauri/Cargo.lock` to the same major.minor in the same PR. `scripts/check-tauri-pairing.mjs` fails on a split minor, on a non-exact `@tauri-apps/api` pin in `package.json`, on a non-tilde (or non-`=`) `tauri` requirement in `Cargo.toml`, and on `package-lock.json` disagreeing with `package.json`. A `@tauri-apps/cli` minor that differs from the crate only warns.

## Key files

| Path | Owns |
| --- | --- |
| `.github/workflows/test.yml` | Main PR gate: all jobs, the Pi contract spec list, the summary aggregation |
| `.github/workflows/brand-gate-check.yml` | Brand scan of `src/components/ui/` |
| `.github/workflows/canvas-restore-guard.yml` | Canvas restore guard |
| `.github/workflows/crabbox.yml` | Crabbox runner hydration |
| `.crabbox.yaml` | Crabbox profile, sync rules and the `launch` and `detected` jobs |
| `scripts/check-tauri-pairing.mjs` | Tauri crate and `@tauri-apps/api` pairing check |
| `src-tauri/sidecar/scripts/verify-claude-sdk-absence.mjs` | Absence verifier for the removed Claude Agent SDK runtime (ADR-008) |
| `src-tauri/sidecar/scripts/pi-runtime-contract-canary.mjs` | Pi runtime contract canary |
| `scripts/verify-test-paths.mjs` | Fails when a listed spec path is missing |
| `scripts/brand-gate-check/scanner.mjs`, `rules.mjs` | Brand-gate scanner and rules |
| `scripts/check-canvas-restore-guard.mjs` | Required-string checks for the canvas files |
| `tests/scripts/security-audit.sh` | Key-pattern and `.env` audit |
| `tsconfig.src.json` | The `src/` type-check program CI uses |
| `.husky/pre-commit`, `.lintstagedrc.json`, `scripts/githooks/post-commit` | Opt-in git hooks |
| `.coderabbit.yaml` | CodeRabbit settings |
| `sgconfig.yml`, `ast-grep/rules/` | ast-grep config and rules |
| `.github/dependabot.yml`, `.github/CODEOWNERS` | Dependency bot policy and code owners |

## Related docs

- [release-pipeline.md](release-pipeline.md): tag release, signing, notarization and promotion
- [local-setup.md](local-setup.md): toolchain and first build
- [tests/README.md](../../tests/README.md): the test layers and how to run each one locally
- [design-gates.md](../design/reference/design-gates.md): the brand and design gates and how to fix a failure
- [environment-variables.md](environment-variables.md): env vars the build and runtime read
- [tauri-resource-bundling.md](../architecture/tauri-resource-bundling.md): bundle resources and the gitignored ones CI stages
- [ADR-008-pi-only-runtime.md](../adr/ADR-008-pi-only-runtime.md): why the Claude Agent SDK runtime was removed and the absence gate exists
- `CONTRIBUTING.md`: the pre-PR checklist
