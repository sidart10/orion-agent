# Testing guide

How the test suites in this repo are laid out, how to run each one, and which of them CI runs. The sources of truth are `vitest.config.ts`, `playwright.config.ts`, the `test*` scripts in `package.json` and `.github/workflows/test.yml`. When this guide and those files disagree, the files win.

CI job by job (runners, steps, local reproduction) is covered in [docs/development/ci-pipeline.md](../docs/development/ci-pipeline.md).

## Prerequisites

- **Node 22.** The version is pinned in `.nvmrc`; run `nvm use` before testing. The `better-sqlite3` native binary is built for Node 22's ABI, so the migration and database suites fail with a `NODE_MODULE_VERSION` mismatch under any other major.
- **Root and sidecar dependencies.** Many specs import modules from `src-tauri/sidecar/`, whose packages live in `src-tauri/sidecar/node_modules`. Install both trees: `npm ci --legacy-peer-deps`, then `npm run install:sidecar:locked`.
- **Staged Pi runtime** for the sidecar runtime-contract specs: `npm run stage:pi-runtime` (the CI unit and contract jobs run it before their tests).
- **Playwright browsers** for e2e runs: `npx playwright install chromium` (add `firefox webkit` for the full e2e matrix).

## Layers at a glance

| Layer | Location | Runner | Command | In CI |
| --- | --- | --- | --- | --- |
| Unit | `tests/unit/**/*.{test,spec}.{ts,tsx}` | Vitest project `unit` | `npm run test:unit` | Yes, blocking (`unit-tests`, 4 shards) |
| Integration | `tests/integration/**/*.{test,spec}.{ts,tsx}` | Vitest project `integration` | `npm run test:integration` | Yes, `continue-on-error: true` (`integration-tests`) |
| XState model tests | `tests/**/*.xstate-test.ts` | Vitest project `xstate-tests` | `npm run test:xstate` | No |
| Pi runtime contract | named spec list in `test.yml` | Vitest (by file path) | see [Pi runtime contract](#pi-runtime-contract) | Yes, blocking (`pi-runtime-contract`) |
| E2E | `tests/e2e/` | Playwright projects `chromium`, `firefox`, `webkit` | `npm run test:e2e` | One Chromium smoke test (`e2e-tests`) |
| API | `tests/api/` | Playwright project `api` | `npx playwright test --project=api` | No |
| Performance | `tests/performance/` | k6 against a local mock server | `npm run test:perf` | No |
| Smoke | `tests/smoke/handler-decompose-smoke.mjs` | Node script | `npm run test:smoke` | No |
| Security audit | `tests/scripts/security-audit.sh` | Bash | `./tests/scripts/security-audit.sh` | Yes, blocking (`security-audit`) |
| Rust | `src-tauri/tests/*.rs`, `#[cfg(test)]` modules | cargo | `cargo test --manifest-path src-tauri/Cargo.toml` | Selected tests only (`host-process-platform`) |
| Eval harnesses (Node) | `evals/` | see `evals/README.md` | see `evals/README.md` | No |

"Blocking" here means the `summary` job in `test.yml` exits 1 when that job does not report `success`. Which checks branch protection requires is a repository setting, not something the tree records.

## Vitest

`vitest.config.ts` defines three projects. The root `test.include` is empty on purpose, so a file runs only when a project's `include` matches it. The root `exclude` drops `tests/e2e/**`, `tests/api/**` and `tests/visual/**` (Playwright territory). All projects use the `jsdom` environment and `tests/setup.tsx` as the setup file; individual specs opt into Node with a `// @vitest-environment node` comment.

| Project | Include | Notes |
| --- | --- | --- |
| `unit` | `tests/unit/**/*.{test,spec}.{ts,tsx}` | Excludes `*.xstate-test.ts`. `testTimeout` 15 s. Inlines `src-tauri/sidecar/` modules (except `@sinclair` typebox) so `vi.mock` can intercept sidecar `.mjs` imports. |
| `integration` | `tests/integration/**/*.{test,spec}.{ts,tsx}` | `testTimeout` 30 s, `hookTimeout` 15 s. |
| `xstate-tests` | `tests/**/*.xstate-test.ts` | `testTimeout` 30 s. |

`resolve.alias` in the same file maps `@` to `src/`, `@orion/ui` to `src/components/ui`, `@a2ui-runtime` to `src/packages/a2ui-runtime` and `grammy` to the sidecar copy, and pins `@earendil-works/pi-ai/compat`, `@earendil-works/pi-coding-agent` and `@modelcontextprotocol/sdk/*` to a single physical copy (the sidecar copy when it is installed). Without the pins a `vi.mock()` registered from a test misses the copy the sidecar module imports.

### CI-only excludes

When `CI` is set, the `unit` project excludes an extra list of specs, and the `integration` project excludes `tests/integration/sidecar/pdf-export.spec.ts`. The comments in `vitest.config.ts` give the reason for each group (ESM resolution failures on Linux, stale UI or token assertions, platform-specific behaviour, specs that need the full provider tree). These specs still run locally. The lists are the `process.env.CI ? [...] : []` spreads in `vitest.config.ts`; find them with `rg -n "process.env.CI" vitest.config.ts`.

### Specs no project runs

No Vitest project's `include` matches these files, so neither `npm test` nor a direct `npx vitest run <path>` executes them:

- `tests/alias-smoke.spec.ts`
- `tests/accessibility/touch-targets.spec.tsx`
- `tests/security/canvas/bridge-adversarial.spec.ts`
- `tests/performance/session-memory-profile.spec.ts`
- `tests/fixtures/mcp-permissions.spec.ts`
- `tests/fixtures/sandbox-paths.spec.ts`

List them again with `rg --files tests -g '*.spec.ts' -g '*.spec.tsx' -g '*.test.ts' -g '*.test.tsx' | rg -v '^tests/(unit|integration|e2e|api|visual)/'`.

### Commands

```bash
npm test                          # vitest in watch mode, all three projects
npm run test:unit                 # vitest run --project=unit
npm run test:integration          # vitest run --project=integration
npm run test:xstate               # vitest run --project=xstate-tests
npm run test:coverage             # vitest run --coverage (v8; report in ./coverage)
npm run test:no-ambient           # the three no-ambient-import guard specs
npx vitest run tests/unit/path/to/file.spec.ts   # one file
npx vitest run --project=unit -t "test name"     # filter by test name
```

Count spec files with a command rather than trusting a number in a doc, for example `rg --files tests/unit -g '*.spec.ts' -g '*.spec.tsx' | wc -l`.

## Pi runtime contract

The `pi-runtime-contract` job in `.github/workflows/test.yml` runs the spec list in its `PI_RUNTIME_CONTRACT_SPECS` environment block, after checking that every listed path exists (`node scripts/verify-test-paths.mjs`). The list mixes `tests/unit/` and `tests/integration/` specs, so the integration specs on that list are blocking even though the `integration-tests` job is not. The job's other steps and how to add a spec to the list are in [ci-pipeline.md](../docs/development/ci-pipeline.md#pi-runtime-contract).

The Pi feature-parity ledger (`tests/integration/sidecar/pi-feature-parity.spec.ts` with `tests/fixtures/pi-feature-parity/expected-events.json`) is not on that list. It runs only in the `integration` project, so it does not block a merge.

## What CI runs

The "In CI" column of [Layers at a glance](#layers-at-a-glance) is the summary. The job-by-job map (runners, steps, which jobs the `summary` job counts, local reproduction) is in [ci-pipeline.md](../docs/development/ci-pipeline.md). Two facts that matter when writing tests: the unit job does not collect coverage, and the CI type check covers `src/` only (`tsconfig.src.json`), so `tests/` is not type-checked in CI. The path-filtered `canvas-restore-guard.yml` also runs `npm run check:canvas-restore`: the guard script `scripts/check-canvas-restore-guard.mjs`, then two canvas specs. Neither `xstate-tests`, the full e2e matrix, `api`, k6 nor the smoke harness runs in any workflow.

## Playwright

`playwright.config.ts` sets `testDir: ./tests` and four projects:

| Project | `testDir` | Target |
| --- | --- | --- |
| `api` | `tests/api` | HTTP requests, no browser |
| `chromium`, `firefox`, `webkit` | `tests/e2e` | the Next.js UI at `BASE_URL` (default `http://localhost:3000`) |

Shared settings: 60 s test timeout, 15 s assertion and action timeouts, traces, screenshots and video kept on failure, reports in `playwright-report/` (HTML and `junit.xml`), artifacts in `test-results/`. Under `CI` it forbids `.only`, retries twice and uses one worker.

The web servers Playwright starts depend on environment flags:

| Flag | Servers started |
| --- | --- |
| `PLAYWRIGHT_STATIC_EXPORT` | `node scripts/serve-static-export.mjs out 3000` (needs `npm run build` first; this is what CI uses) |
| `PLAYWRIGHT_E2E_ONLY` | Next.js dev server only (`npm run dev`) |
| none | Next.js dev server (`npm run dev`) |

### E2E

`tests/e2e/` holds `homepage.spec.ts`, `dark-mode.spec.ts`, `focus-states.spec.ts`, `keyboard-shortcuts.spec.ts`, `responsive/{desktop,laptop,tablet}-breakpoint.spec.ts` and `scaffold/cold-start.spec.ts`. They run the Next.js frontend in a browser, not the Tauri app, so Tauri IPC is unavailable. CI runs only the homepage load test; the comment on that step in `test.yml` records that the full suite has stale selectors.

```bash
npm run test:e2e                                        # playwright test (every project)
npm run test:e2e:headed                                 # same, headed browsers
PLAYWRIGHT_E2E_ONLY=1 npx playwright test --project=chromium
npx playwright test tests/e2e/homepage.spec.ts --debug
npx playwright show-report
```

`npm run test:e2e` runs every project, including `api`, and starts the Next.js dev server.

### API

`tests/api/session.spec.ts` imports `test` from `tests/support/fixtures/index.ts`, which merges `apiRequest` from `@seontechnologies/playwright-utils` with the in-repo fixtures in `tests/support/fixtures/custom-fixtures.ts` (`log`, `recurse`, `testEnv`, `sessionFactory`, `taskFactory`). It calls `/api/sessions` and `/api/conversations` under `API_URL` (default `http://localhost:3000/api`). The app is a static export (`output: 'export'` in `next.config.ts`) with no `src/app/api` routes, so those requests have no server to answer them. The session and task factories in `tests/support/fixtures/factories/` build objects in memory and do not call an API.

## Performance (k6)

`tests/performance/baseline.k6.js` load-tests `tests/performance/mock-server.ts`, a local Node server that imitates a streaming `POST /v1/messages` endpoint. No Orion code is on the request path, so the run measures the mock, not the app.

```bash
brew install k6                 # k6 is not an npm dependency
npm run test:perf:server        # tsx tests/performance/mock-server.ts (port 3456; override with PORT)
npm run test:perf               # k6 run tests/performance/baseline.k6.js, in a second terminal
k6 run tests/performance/baseline.k6.js --env BASE_URL=http://localhost:8080   # non-default port
k6 run tests/performance/baseline.k6.js --out json=k6-results.json             # JSON output
```

- The mock's timing is fixed in constants at the top of `mock-server.ts`: `FIRST_TOKEN_DELAY` 100 ms, `TOKEN_INTERVAL` 20 ms, `TOKENS_PER_RESPONSE` 50, `TOOL_CALL_DELAY` 500 ms, `ERROR_RATE` 0.005. Only `PORT` is read from the environment.
- The script runs three `constant-vus` scenarios on one timeline: `simple_query` (10 VUs, 30 s), `tool_call` (5 VUs, 30 s, starts at 30 s) and `error_injection` (5 VUs, 30 s, starts at 60 s). `BASE_URL` (default `http://localhost:3456`) is the only `__ENV` value it reads, so a single scenario cannot be selected from the command line.
- Thresholds: `first_token_latency` p95 < 500 ms, `tool_invocation` p95 < 2000 ms, `errors` rate < 1%, `response_time` p95 < 3000 ms. The script records `first_token_latency` as `Math.min(150, elapsed)` and `tool_invocation` as `Math.min(600, elapsed)`, so those two thresholds cannot fail. Only `errors` and `response_time` can.
- `session-memory-profile.spec.ts` in the same folder is a Vitest spec that no project includes (see [Specs no project runs](#specs-no-project-runs)).

The latency targets in `AGENTS.md` ("Performance Targets") are aspirational; no harness enforces them.

## Smoke harness

`tests/smoke/handler-decompose-smoke.mjs` spawns the real sidecar through `SidecarSpawner` (`evals/langfuse/lib/sidecar-spawner.mjs`) and checks that each scenario's IPC event stream ends in `complete` with no `error` event and no orphaned `toolStart`.

```bash
npm run test:smoke                       # dry run: lists the scenarios, exits 0
ALLOW_SMOKE_RUN=1 npm run test:smoke     # real run against live model APIs (see the note below)
```

A real run needs `ALLOW_SMOKE_RUN=1`; `--run` without it exits 2. A scenario whose required environment variables are missing is skipped, not failed. The header comment of the script lists each scenario's variables.

A real run cannot start today's sidecar. `SidecarSpawner` does not set the host-birth variables (`ORION_ACTIVE_DATABASE_PUBLICATION_V1`, `ORION_PROCESS_GENERATION`, `ORION_HOST_ROLE`) that `sdk-runner.mjs` requires before it writes `hello`, so the spawn never completes its handshake. The dry run is unaffected. Details are in [evals/langfuse/README.md](../evals/langfuse/README.md).

## Security audit

`tests/scripts/security-audit.sh` checks for plaintext API-key patterns and committed `.env` files (both fail it), and prints an informational git-history scan and Keychain report. Run it from the repo root with `./tests/scripts/security-audit.sh`. What each check matches is in [ci-pipeline.md](../docs/development/ci-pipeline.md#security-audit).

## Fixtures and helpers

| Path | Contents |
| --- | --- |
| `tests/setup.tsx` | Vitest setup: `@testing-library/jest-dom` matchers, React cleanup, jsdom polyfills (`ResizeObserver`, layout APIs used by ProseMirror, `matchMedia`, and others) |
| `tests/fixtures/` | Shared data and builders: `factories/` (typed entity factories), `database/`, `mocks/setup.ts`, `machines/streaming-stub.ts`, `helpers/tauri-ipc.ts`, `permission-wire/` (JSON wire fixtures, see its README), `pi-feature-parity/`, `vault-index-maintenance/`, plus PARA, command, file-tree, sandbox-path and MCP-permission fixtures |
| `tests/helpers/` | Mocks for the streaming session and machine, AppShell, stores, the path service and command autocomplete; `migration-runner-source.ts` |
| `tests/utils/` | Sidecar, registry, permission, question and Langfuse test helpers |
| `tests/test-utils/pi-sdk-mocks.ts` | Pi SDK mocks |
| `tests/support/fixtures/` | Playwright fixtures for the `api` project |
| `tests/snapshot/tool-surface/` | Tool-surface JSON snapshots; see `tests/snapshot/tool-surface/snapshot-baseline.md` |

Some of these are used only by their own self-test: the hook factory (`tests/fixtures/factories/hook.ts`, imported only by `tests/unit/factories/hook-factory.spec.ts`) and the Tauri IPC streaming helper (`tests/fixtures/helpers/tauri-ipc.ts`, imported only by `tests/unit/tauri-ipc-helper.spec.ts`). Check importers with `rg -l <module> tests` before building on one.

### SQLite Database Fixtures

`tests/fixtures/database/` (public API in `index.ts`, implementation in `setup.ts`) wraps `better-sqlite3`:

- `TestDatabaseFixture` opens an in-memory database (`mode: 'memory'`) or a file database and creates its fixture tables on `setup()`.
- `getUnitTestDatabase()` returns a shared in-memory fixture; `createIntegrationTestDatabase(filePath)` creates a file-backed one with WAL mode (default path `./test-integration.db`).
- `withTestTransaction(fixture?)` returns `setup`/`cleanup` functions for `beforeEach`/`afterEach`: `setup` opens a transaction and `cleanup` rolls it back. `setupTestDatabase()` and `teardownTestDatabase()` set up and tear down the shared fixture.

The tables are hand-written DDL in `setup.ts` (users, sessions, messages, skills, hooks, canvas_state, preferences), not the app schema in `src/db/`. The fixture is used by `tests/unit/database/setup.spec.ts` and `tests/unit/database/wal-mode.spec.ts`.

## Known debt

- `tests/` carries TypeScript errors and the Vitest suites carry pre-existing failures, many of them stale design-token or UI-contract assertions. Re-measure before quoting a number: `npx tsc --noEmit 2>&1 | grep -c "error TS"` for type errors, `npm run test:unit` for failures.
- The `integration-tests` job title says "5% coverage" while its step is named "Check coverage threshold (10%)"; the script enforces 5%. The comment block at the top of `test.yml` still describes 80% and 70% thresholds that no job enforces.

## Related docs

- [docs/development/ci-pipeline.md](../docs/development/ci-pipeline.md): every CI job, what fails the run, and local reproduction
- [docs/development/local-setup.md](../docs/development/local-setup.md): toolchain, installs and the bundle resources Rust tests need
- [evals/README.md](../evals/README.md): the eval harnesses, which are separate from Vitest
- [docs/development/migrations.md](../docs/development/migrations.md): migration specs and the Node 22 requirement
