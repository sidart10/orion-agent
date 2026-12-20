# AGENTS.md

> The single project-instruction file for coding agents (Claude Code, Codex, …) working on this repo. Claude Code reads it directly **only while no `CLAUDE.md`, `.claude/CLAUDE.md` or `CLAUDE.local.md` exists** — adding any of those silently stops this file from loading, so don't.

## Project Overview

**Orion Agent** is a full-featured desktop AI assistant built with Tauri 2 + Next.js + a **Pi agent runtime**. It includes skills, agents, media generation (Gemini Image, Veo Video), a memory/RAG pipeline, cron scheduler, sandboxed HTML artifact canvas, plugin marketplace, and the desktop half of desktop-mobile sync (only pairing is wired; see `docs/architecture/desktop-mobile-sync.md`).

**Stack:** Next.js 16 (SSG) + React 19 + Tailwind v4 + Tauri 2.x (Rust) + SQLite (Drizzle ORM) + XState v5 + Zustand. Exact Tauri version: `src-tauri/Cargo.toml` — a **"Tauri Version Pairing" CI gate** requires the `tauri` crate and `@tauri-apps/api` versions to match; never bump one without the other.

**One agent engine (core architectural fact):** every query runs on the **Pi SDK** (`@earendil-works/pi-ai` + `@earendil-works/pi-coding-agent`; Orion uses the `pi-ai/compat` entrypoint for the legacy model helpers), in-process via `piAgentQuery`. `routeModel(model)` (`src-tauri/sidecar/engine/model-router.mjs`, called from `query/build-query-context.mjs`) delegates unconditionally to the Pi resolver and always returns an `engine: 'pi'` descriptor.

The Claude Agent SDK runtime was REMOVED in Spec 9 (ADR-008). **Claude models are still fully available** — through two Pi transports that both remain:

- **`anthropic`** — Pi's built-in provider on the user's **Claude subscription OAuth**.
- **`orion-anthropic`** — the **Credits / BYOK** route: Credits goes through the Worker proxy (`ANTHROPIC_BASE_URL` + `ANTHROPIC_AUTH_TOKEN`), a BYOK key (`ANTHROPIC_API_KEY`) goes straight to `https://api.anthropic.com` (`src-tauri/sidecar/engine/pi-model-registry.mjs`). A bare `claude-*` id resolves here; an explicit `anthropic/<id>` keeps its provider identity.

Absence of the old runtime is enforced mechanically by `src-tauri/sidecar/scripts/verify-claude-sdk-absence.mjs` (`npm run check:claude-absence`), which also gates both release matrix legs (macOS, Windows). SDK versions live in `src-tauri/sidecar/package.json` (`grep -E "pi-ai|pi-coding-agent" src-tauri/sidecar/package.json`).

**Note:** This project is being developed in **2026**.

## Documentation

- **Map of everything:** `docs/index.md` — start here to find any doc.
- **How each subsystem works:** `docs/architecture/` — one reference doc per subsystem (sidecar, Rust, frontend, Worker, data, security); find the one you need through `docs/index.md`.
- **Setup, CI, release, migrations, environment variables:** `docs/development/`.
- **Design:** repo-root `DESIGN.md` is the single design truth; `docs/design/orion.design.md` is the token contract; `docs/design/reference/` holds the long-form UI reference docs.
- **Decisions:** `docs/adr/` (index: `docs/adr/README.md`; ADR-008 is the Pi-only runtime decision).
- **Agent workflow docs:** `docs/agents/` — issue tracker, triage labels, domain docs (see Agent skills below).
- **Legal text:** `docs/legal/` (privacy policy, terms of service).
- **Contributing:** repo-root `CONTRIBUTING.md`.
- **Work items, epics, plans, specs, research:** **GitHub Issues only** — see `docs/agents/issue-tracker.md`. The tree holds no plans or handoffs; `docs/research/` keeps only the two 2026-11-16 SDLC-factory notes behind epic #686.
- **Removed material:** the old PRD, older research notes and HTML mockups are at tag `archive/2026-11-11/pre-docs-purge`; Storybook, `PRODUCT.md`, `CONTEXT.md` and `.claude/rules/` were removed in #651; `thoughts/`, `.workflow/` and `.archive/` are at `archive/2026-08-19/pre-github-only`.

## Agent skills

### Issue tracker

Issues, PRDs, epics and specs are tracked in GitHub Issues for `sidart10/orion-agent` via `gh` — the single tracker. See `docs/agents/issue-tracker.md` (where things live + the three rules that keep it honest).

### Triage labels

Default five-role vocabulary (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

This is a single-context repo: system decisions live under `docs/adr/`. See `docs/agents/domain.md`.

### Guardrails and done

A Stop hook (`scripts/claude/stop-gate.sh`) blocks finishing while your changes fail the `src/` typecheck, related unit tests, or the Worker suite. Deny rules forbid pushing to `main`, force-push, merging and secrets; push work to a `claude/*` branch and open a **draft** PR using the PR template (`Closes #N`, Evidence, Merge danger). Reviews follow `REVIEW.md`. Full table: `docs/agents/guardrails.md`.

### Installed skill packs — open the row that matches what you're doing

Claude Code loads these from `.claude/settings.json` (pinned to a reviewed commit, owner decision 2026-11-28; updating a pack is a one-line `ref` bump in a PR): **product-engineering** (`product`, `ai-shipping`, `agent-teams`, `agent-harness`, `app-stack`, `work-humanizer`) and **mattpocock-skills**. Other agents (Codex, Cursor) and CI's Claude sessions (every workflow that runs `claude-code-action` switches them off with `--settings`) don't load them; the repo's own skills are in `.agents/skills/`. Where both packs have a skill for the same job, use the one named here.

| When you are… | The rule that's easy to miss | Open |
| --- | --- | --- |
| starting a session with no clear next step | Find where the work stands before building | `/product:start-here` |
| fixing a bug | Reproduce it first; the fix lands with a test that failed before it. After two fixes that leave the symptom, stop and get one observation | `ai-shipping:test-harness` § When a fix doesn't land |
| turning an idea into a spec or issues | One issue per PR; labels from `docs/agents/triage-labels.md` | `mattpocock-skills:to-spec`, `to-tickets`, `triage` |
| reviewing code, or asked "is this safe" | `REVIEW.md` is the standard (the CI reviewer and `/code-review` use it). `/ai-shipping:code-review` is the deeper local pass against it; before merge, a fresh reviewer that never saw the build | `ai-shipping:code-review`, `ai-shipping:independent-review`, `REVIEW.md` |
| handing work to a subagent or another model | Brief it fully; verify its report before relying on it | `agent-teams:delegation` |
| touching screens, or making a mock of one | `DESIGN.md` is the design truth | `app-stack:ui-design` |
| tagging a release (`v*`) or calling a stage done | The owner's go comes before anything outward-facing | `ai-shipping:release-gate` |
| restructuring code | One area at a time, never code the planned pi-durable run engine is about to replace; tests must be trustworthy first | `.agents/skills/untangle-codebase`, `mattpocock-skills:improve-codebase-architecture` |
| deleting tests | Delete only tests that guard no behaviour | `.agents/skills/prune-tests` |
| adding a rule to this file, or a rule keeps being broken | A rule that depends on memory becomes a hook or a test | `agent-harness:agent-instructions`, `agent-harness:guardrail-hooks` |
| ending a session, or the same friction came up twice | Hand over or retro; use agent-harness's `retro`, not mattpocock's | `/agent-harness:handover`, `/agent-harness:retro` |

## Quick Commands

```bash
# Development
npm run dev                    # Next.js dev server (port 3000)
npm run tauri:dev              # Tauri + Next.js dev mode

# Testing
npx vitest run                 # All Vitest projects, one pass (`npm run test` is bare `vitest`: watch mode in a terminal)
npm run test:unit              # Unit tests only
npm run test:integration       # Integration tests only
npx vitest run tests/unit/path/to/test.spec.ts  # Single test

# Model catalog (model metadata = single source of truth)
npm run update-models          # Refresh src/lib/generated/models-catalog.json from models.dev/api.json

# Type checking
npx tsc -p tsconfig.src.json --noEmit   # src/ gate CI runs — must stay 0 errors (plain `npx tsc --noEmit` also checks tests/)
```

Database migrations run inside the app (see Database Migrations); `npm run db:generate` / `db:migrate` are drizzle-kit scripts (`drizzle.config.ts`, local `./orion-dev.db`) that the app does not run.

## Model Metadata (single source of truth)

Context window, output limit, modalities, reasoning, cutoff come from the vendored models.dev catalog (`src/lib/generated/models-catalog.json`, DO-NOT-EDIT), resolved by `getModelInfo()` in `src/lib/models.ts`. **Never hand-type model metadata.** Prices are separate hand-maintained tables: billing rates in `orion-worker/src/credits.ts` `MODEL_REGISTRY`, picker prices in `src/lib/model-pricing.ts` `MODEL_PRICING`. Adding a model = `npm run update-models` + one id in `chatSettingsStore.MODEL_REGISTRY` (unpublished ids need a cited `MODEL_OVERRIDES` entry) + a Worker rate entry; `npm run check-models` (PR CI and release) must pass. A staleness spec fails loud on unresolved ids. Full contract: `docs/architecture/model-catalog.md`; step-by-step checklist (model or provider): `docs/development/adding-a-model.md`.

## Architecture

### SDK Runner Sidecar

The **Node.js sidecar process** hosts the Pi agent runtime and communicates with Rust via a stdin/stdout JSON-line protocol. Every query runs in-process via `piAgentQuery`; `query/run-pi-engine.mjs` is a thin adapter into `runPiSession` (`engine/pi-session-host.mjs`), which orchestrates the run.

- **Entry:** `sdk-runner.mjs` (protocol host + boot init — ~2k LOC, NOT a thin shim) → **Core:** `query/handler.mjs` (hosts `handleQueryInternal`; F-007 decomposed it into the `query/` helpers — inventory + invariants: `docs/architecture/query-helper-inventory.md`)
- **Modules:** `ls -d src-tauri/sidecar/*/` (the set grows — list it). Long-standing load-bearing ones: `query/`, `engine/` (pi-session-host, model-router, pi-sandbox), `agents/`, `cron/`, `memory/`, `permissions/`, `prompts/`, `tasks/`, `ccw/`, `cli/`, `hooks/`, `autopilot/`, `observability/` — plus `protocol/` (host birth/handshake), `continuity/`, `okf/`, `onboarding/`, `sessions/`, `subagent/`, `bot/`, `plugins/`, `orion-pi-runtime/`.

**IPC events:** all **camelCase**, defined in the `SidecarEvent` enum in `src-tauri/src/sidecar/events.rs` — **the enum is the source of truth; don't trust any prose list or count.** Families: `text`/`thinking`/`tool*`, `complete`/`error`/`cancelled`, `usageUpdate`, `permissionRequest`, `subagent*`, `mcpOAuth*`/`anthropicOAuth*`/`codexOAuth*`, `cronRunEvent`, `taskRun*`, `autopilot*`, `compactBoundary`. **CRITICAL:** an unknown (e.g. snake_case) tag is silently ignored (`#[serde(other)] Unknown`). A line that fails to decode depends on the reader: the per-conversation chat reader (`registry/routing.rs::stdout_reader_for_conversation`, every chat query) logs `event=parse_error`, sends a Sentry warning and drops the line — the host lives on, so a payload bug shows up as a missing UI update; the legacy `SidecarManager` reader (`manager.rs`) and the cron/bot readers (`cron_service.rs`, `bot_service.rs`) treat it as a `runtime_lifetime_violation` and end that generation. See `docs/architecture/sdk-ipc-naming-convention.md`.

### Built-in MCP Servers

**3 internal servers** per query, auto-trusted: `orion` (memory + PARA task CRUD), `orion-tools` (CCW workflow, file and delegation tools), `canvas` (panel control) — plus `exa`/`firecrawl` when web search is not disabled AND `EXA_API_KEY`/`FIRECRAWL_API_KEY` is set. `buildNeutralMcpCatalog` (`query/neutral-mcp-catalog.mjs`) builds the catalog; `query/handler.mjs` threads it as `mcpCatalog` through `runPiEngine` into `runPiSession` (`engine/pi-session-host.mjs`), which feeds `catalog.internalToolGroups` to `buildPiCustomTools` (`engine/mcp-bridge.mjs`, package mode) and hands the resulting `packageSurface` to `buildPiHostServices` (`engine/pi-host-services.mjs`) — the services the `orion-pi-runtime/adapters/` register as tools. Cron (`cron/executor.mjs`) and autopilot (`autopilot/dispatcher.mjs`) build their own catalog the same way. Tool names: see Gotcha 9. Table: `docs/architecture/builtin-mcp-servers.md`.

### Isolation Architecture

Orion runtime config is fully isolated from both user global config and the developer workspace. Pi runs with a **hermetic resource loader** (`engine/orion-runtime-package.mjs` + `engine/pi-session.mjs`: hermetic `agentDir`, `noContextFiles`, untrusted project, skills limited to an allowlist from `skillDiscoveryRootsFor()` in `lib/paths.mjs`), so agents, skills, hooks (`prompts/settings.json`, `command` hooks only) and system prompts resolve from `prompts/` + the vault/plugin layers — **never** from the user's global `~/.claude` or `~/.pi`. MCP: an optional app-root `.mcp.json` (none ships today) + the vault `.mcp.json` that Settings writes (`config/mcp-loader.mjs`). The SDK-era `CLAUDE_CONFIG_DIR` is set nowhere; `query/build-sandbox-and-env.mjs` has no production callers. **Key distinction: `.claude/` = developer workspace; `prompts/` = Orion runtime.** Full table: `docs/architecture/orion-isolation-architecture.md`.

### Permissions & Sandbox

Containment is Orion's own code (the #587 overhaul, PRs #615–#618), not an SDK sandbox. Two access profiles — **Sandboxed** (default) and **Unrestricted**, which Rust only honours with a current consent receipt (`unrestricted_consent::gate_access_mode`, migration 0064). Each query carries a frozen **RunPolicyContext v2** (`permissions/run-policy-context.mjs`: access mode + `tool_access_rules` + durable `path_access_grants` from migration 0065); `decideToolAccess` (`permissions/decide-tool-access.mjs`) resolves every call, and file paths go through CanonicalPathPolicy over the built-in roots from `engine/pi-sandbox/known-folders.mjs::resolveBuiltInRoots`. Explicit blocks and hard floors deny even under Unrestricted. Full flow: `docs/architecture/sdk-sandbox-and-permissions.md`.

### Agent Folder Architecture

Folder-per-agent layout (`AGENTS.md` + `config.yaml` + optional `SOUL.md`/`MEMORY.md`; `type: utility` in `config.yaml` drops `SOUL.md`). **Two loaders read the folders.** (1) `resolveAgentLayered()` in `agents/loader.mjs` — three layers, lowest to highest: built-in `prompts/agents/<slug>/` → plugin-contributed → user `<vault>/agents/<slug>/`, a higher layer **replacing** a lower one wholesale per slug; it serves top-level chat (`resolveTopLevelAgentBody`, full AGENTS+SOUL+MEMORY body) and the DB reconcile (`agents/initLoader.mjs`). (2) `loadAgentCatalog()` in `engine/pi-agent-loader.mjs` — its own scan (built-in dir, then the plugin/vault dirs callers pass, overriding by name), a module-level cache cleared by `clearAgentCache()`, filtered to dispatchable, non-archived agents; it serves subagent dispatch and `agents_list`/`agent_info`. Both share the file parsing (`readAgentWorkspace`/`assembleAgentBody`). Subagent dispatch gets `AGENTS.md` only (D9). The `agents` SQLite table is a derived index (D7), not a state store. Full contract: `docs/architecture/agents-as-first-class-entities.md`.

### State Management

- **XState v5** for streaming: `src/machines/streaming/machine.ts` (decomposed into `streaming/` with actions, types, context, events, helpers)
- **Zustand** for UI state: `ls src/stores/*.ts` (plus an `index.ts` barrel; the set drifts — list it, don't memorize it)

### PARA Filesystem

User data in `~/Orion/vaults/{firebase_uid}/`: `Projects/`, `Areas/`, `Resources/`, `Archive/`, `Inbox/` (uppercase). Metadata: new entities write an `index.md` frontmatter manifest (legacy entities keep `_meta.yaml`, which writers update in place); projects also get a `CLAUDE.md` working-context file (the `orion para` CLI writes one for every entity type). Contract: `docs/architecture/para-runtime.md`. Task CRUD via MCP tools in the `orion` server; tasks live in SQLite only (`para_tasks`, handled by `src-tauri/src/sidecar/registry/task_invoke.rs`).

### Design Systems (brand layer for generated artifacts)

**Three similarly-named trees — don't mix them up:**
- `prompts/design-systems/` — the **57 vendored brand systems** + `index.json` (the data; count with `ls -d prompts/design-systems/*/ | wc -l`)
- `src-tauri/sidecar/design-systems/` — the **tooling only** (import/extract, inject, lint-artifact, loader, pending, token-contract `.mjs` modules — `ls` it); contains zero systems
- `design-system/` (repo root) — the stylesheets for Orion's own app UI (`styles/globals.css` + `styles/themes.css`); CSS only

The active system (per-project override, else user default) plus its craft docs (`prompts/craft/`: a core set and whatever loaded skills require) are injected into the system prompt; `orion design import/crystallize/author/list` CLI; all additions land **review-gated** in Settings → Design Systems → Pending (D.4 — only the user can accept); anti-slop lint gate on canvas HTML (B2). `prompts/design-systems/`, `prompts/craft/` and `prompts/design-templates/` MUST stay in `tauri.conf.json` `bundle.resources` (the feature silently vanishes from the shipped .app otherwise). Full architecture: `docs/architecture/design-systems-architecture.md`. Canonical design truth: root `DESIGN.md`.

### Memory / Brain-Compounding

The compounding memory engine layers on the knowledge substrate (semantic recall): a nightly **dream-cycle** consolidation (`cron/dream-cycle.mjs`, `0 5 * * *`) synthesizes the episodic journal (`.orion/journal/`, fed by the always-on `signal-detector-hook.mjs` capture); reflections and patterns stage as `status: candidate` files in `.orion/reflections/` and `.orion/patterns/` (no code promotes them); significance verdicts cache in `dream_verdicts` (0058) so unchanged days skip re-scoring. Node-side flow: `docs/architecture/memory-runtime.md`.

## Project Structure

Six top-level trees (run `ls` for current contents — don't trust a hardcoded listing):

- **`src/`** — Next.js frontend. `components/`, `hooks/` (`useStreamingSession.ts` is the main streaming hook), `lib/` (`ipc/`, `sdk/`, `canvas/`, `para/`, `plugins/`, `slash-commands/`), `machines/streaming/`, `stores/`, `db/schema/` (Drizzle).
- **`src-tauri/src/`** — Rust. `commands/` (one module per IPC surface), `sidecar/` (process manager: `manager.rs`, `events.rs`, `cron_service.rs`, `bot_service.rs`, `registry/`, `host_protocol.rs`), `credentials/`, `db/`, `memory/` (fastembed + sqlite-vec), `sync/` (NaCl + WebSocket), `vault/`, `para/`, `onboarding/`.
- **`src-tauri/sidecar/`** — the Node.js Pi runtime host (see Architecture above).
- **`prompts/`** — Orion's RUNTIME config, not dev config: `agents/`, `skills/`, `design-templates/` (query-scoped renderable resources — Studio → Resources), `system/`, `system-reminders/`, `design-systems/`, `craft/`, `rules/`, `tasks/`.
- **`orion-worker/`** — Cloudflare Worker (Hono): proxy, auth, billing, usage, rate-limit, gemini/muapi proxies, webhooks.
- **`evals/`** — Node eval harnesses, separate from Vitest and not wired into CI or `package.json`: `skills/` (per-skill deterministic packs), `release-gates/` (pack runner skeleton, `--list-packs`/`--dry-run` only), `langfuse/` (legacy trace harness, `--dry-run` only). Status per folder: `evals/README.md`.

Also: `ast-grep/` (structural lint rules), `scripts/` (`dev-local.sh` brings up the local stack, `wt-cleanup.sh` tears down worktrees) and `tools/` (`freshness-report.sh`; `ouros_harness.py` + `exa_search.py`/`nia_docs.py`, a sandboxed Python research REPL whose `tools/.venv` is **not** provisioned by default: `uv venv tools/.venv --python 3.12 && uv pip install --python tools/.venv/bin/python -r tools/requirements.txt`).

## Code Conventions

| Context          | Convention                 | Example                  |
| ---------------- | -------------------------- | ------------------------ |
| Components       | PascalCase                 | `ChatInput.tsx`          |
| Hooks            | camelCase + `use`          | `useStreamingSession.ts` |
| DB columns       | snake_case                 | `runtime_session_id`     |
| IPC events       | camelCase                  | `toolStart`              |
| Rust commands    | snake_case                 | `send_message`           |
| Rust serde (IPC) | `rename_all = "camelCase"` | TS must match            |

## Database Migrations

App-side migrations live at `src/db/migrations/<NNNN>_<name>_{up,down}.sql`. The `.sql` files are artifacts — the **executed** migration path is the inlined `applyMigrationNNNN` chain in `src/db/migrations/runner.ts` (every shipped migration is a TS function chained in `applyMigrations()`; `src/db/init.ts` is the sole entry point). When adding a migration, write the `applyMigrationNNNN` function in `runner.ts`, chain it in all three paths of `applyMigrations()` (full chain, repair path, fast path — fully migrated installs take the fast path), bump `LATEST_MIGRATION_VERSION`, and hand-write the `.sql` pair for artifact consistency. Never run `npm run db:generate:ts`: it overwrites `initialSchema` in `src/db/migrations/sql.ts`, the boot schema `init.ts` executes. Worker-side: `orion-worker/migrations/`.

**Current max:** `grep LATEST_MIGRATION_VERSION src/db/migrations/runner.ts`. Recent migrations are logged in `docs/architecture/migrations-log.md`; step-by-step procedure: `docs/development/migrations.md`.

## Cron System

Cron jobs run on Pi, like every other query — `executeIsolated` in `cron/executor.mjs` is a Pi-only dispatcher: in-process `runPiSession()` (PiSessionHost, fresh-never-cached), cancellation via `abortController.abort()`, billing prefix `cron-pi-*`. A `claude-*` job model resolves to the `orion-anthropic` transport, so Claude-model cron jobs still work. Preference keys (`config/constants.mjs`): `cron_default_model` (default `claude-haiku-4-5-20251001`, resolved per-dispatch, set in Settings → AI Models → Scheduled tasks; a job's own `payload.model`, set with `orion cron create/update --model`, overrides it) plus `cron_default_fallback_enabled` / `cron_default_fallback_model`. Full architecture: `docs/architecture/cron-engine-routing.md`.

## Common Tasks

**Add Tauri Command:** define in `src-tauri/src/commands/{module}.rs` → declare the module in `src-tauri/src/commands/mod.rs` (`pub mod`, plus `pub use {module}::*;` unless you register by full path `commands::{module}::name`) → add it to the `generate_handler!` list in `src-tauri/src/lib.rs` → wrapper in `src/lib/ipc/{module}.ts`. Full map: `docs/architecture/tauri-command-surface.md`.

**Add IPC Event Type:** follow the six-site checklist (emit site, mostly `engine/*` — camelCase! → `SidecarEvent` in `events.rs` → `json!` re-emit in `registry/routing.rs` → `sync/protocol/event_router.rs` → `src/lib/ipc/chat-types.ts` + `chat-subscription.ts` → `machines/streaming/`). `events.rs` is hash-pinned; update its SHA-256 in `src-tauri/dormant-sidecar/active-database-dormancy-manifest.json` in the same change.

**Add MCP Tool:** add it to the right `build*ToolDefs` builder (e.g. `memory/tools.mjs`) that `buildNeutralMcpCatalog` (`query/neutral-mcp-catalog.mjs`) assembles; its exposed name follows Gotcha 9.

**Re-verify a memory/reference entry:** `./tools/freshness-report.sh` lists memory files whose `verify-by` has passed, rules and reference docs (`docs/architecture/`, `docs/development/`, `docs/design/reference/`) whose last-verified stamp is older than 60 days or missing, and lines that describe the removed Claude Agent SDK as current → re-read against current code, fix the body, then bump the date. MEMORY.md must stay ≤200 lines — the loader truncates past that.

## Repo workflow

- The primary checkout `/Users/example/Desktop/orion-agent` stays on `main`. Feature work happens in throwaway worktrees (the app creates them under `.claude/worktrees/<name>`). Concurrent sessions share this tree: check `git branch --show-current`, stage explicit paths, never `git add -A`.
- Before any UI verification: `lsof -ti :3000` — confirm WHICH worktree's dev server is running. One `tauri:dev` at a time.
- Orion squash-merges, so `git branch --merged` lies. "Has it landed?" = `git diff origin/main..<branch>` prints nothing. Teardown right after merge: `scripts/wt-cleanup.sh <branch>` (`--sweep` lists zombies).
- A branch >5 days stale that touches `src-tauri/sidecar/engine/*` or `query/handler.mjs`: port, don't cherry-pick — `git tag archive/$(date +%F)/<branch>` first.
- Before deleting code: grep the filename AND every exported symbol, barrel re-exports, type unions, route/mode maps, orphaned deps. Every removal here has needed 3–11 extra sites.
- Claims: read the file, trace the behavior, mark ✓ verified / ? inferred / ✗ uncertain. Grep-only claims ran 80% false in this repo. Counts come from the tool (`npx tsc -p tsconfig.src.json --noEmit 2>&1 | grep -c "error TS"`), never estimates.
- If fix #1 didn't land, stop: add logging at the failure point and verify each link in the chain before fix #2. N>10 errors → cluster by root cause first (554 TS errors were 5 causes).
- Library-first: check what a library already ships before building around 10% of it.

**Developer harness (`.claude/`)** — configures Claude Code for working *on* Orion; it is not the shipped runtime (that's `prompts/`). Tracked: `settings.json` (the allow/ask/deny permission rules, the hooks — the `stop-gate.sh` Stop gate, the `require-draft-pr.sh` PreToolUse guard and the cloud `session-start.sh` SessionStart setup — and `claudeMdExcludes`, which keeps the product `AGENTS.md`/`CLAUDE.md` files under `prompts/` and `ccw/assets/` from being read as dev instructions), `launch.json` (`preview_start` targets) and `skills/` (`agent-implement`, `prune-tests`, `untangle-codebase`). Full table: `docs/agents/guardrails.md`. There is deliberately no `CLAUDE.md` (see the note at the top).

## Known Gotchas

1. **IPC camelCase** - `toolStart` not `tool_start`. A misspelled tag is silently ignored; a known event with a bad payload is dropped on the chat path and ends the generation on the legacy manager, cron and bot readers (see IPC events above).
2. **React 19 Strict Mode** - Effects run twice. The streaming actor lives in `StreamingSession` (cached by `SessionManager`), not in a component: keep `assign` callbacks pure, never `createActor`/`listen()` in an unguarded effect, never stop the actor in effect cleanup. See `docs/architecture/frontend-streaming-pipeline.md`.
3. **Tauri 2.0 Dotfiles** - On macOS and Linux a scope glob such as `$HOME/Orion/**` does not match dot-names (`require_literal_leading_dot` defaults to true on Unix, false on Windows), so a Windows-only test hides a missing entry. Add an explicit entry per dot-directory. See `docs/architecture/tauri-security-configuration.md`.
4. **Session ID Flow** - First message carries no runtime identity (Pi creates the session). Follow-ups carry `runtimeSessionId`/`runtimeKind`, but the DB row is authoritative — `send_message` fails closed on a mismatch. See `docs/architecture/session-id-management.md`.
5. **Dual table updates** - Session `type` changes must update BOTH `session_index` and `conversations`.
6. **Tailwind v4 layers** - Unlayered CSS beats all Tailwind utilities. Use `@layer base` for element selectors.
7. **Session persistence** - Pi owns session persistence (`engine/pi-session-host.mjs`). A conversation lives in two stores by design: the Pi JSONL under `pi-sessions/{conv}/` is the *model's* memory, SQLite is the *app's* memory — the UI can look intact while the model has lost everything. Never archive/delete the JSONL outside real conversation deletion (`delete_conversation`); a project switch keeps the transcript (#613/#614). Laws: `docs/architecture/conversation-storage.md`.
8. **Sandbox paths** - In Sandboxed mode, a path outside the built-in roots (`engine/pi-sandbox/known-folders.mjs::resolveBuiltInRoots` — one list feeds both the in-process path check and the OS sandbox profile) prompts on file tools and fails at the OS level for Bash. `additionalDirectories` is SDK-era and governs nothing.
9. **MCP namespace** - by default every tool on server `X` is exposed as `mcp__X__toolName`. Two exceptions: on OpenAI Responses routes (`isOpenAiResponsesModel` in `engine/model-router.mjs`) internal tools sit behind one `mcp` proxy tool, and external tools fall back to the lazy `mcp` proxy when their count exceeds `ORION_MCP_FLATTEN_MAX` (default 60, `engine/mcp-bridge.mjs`). `createSdkMcpServer` survives only as a DI capture shim in the tool modules — it is not the SDK.
10. **Host protocol handshake** - The first two stdout lines of any sidecar host MUST be the attested `hello`/`ready` pair; non-protocol events emitted before `ready` must go through the boot buffer in `protocol/emit.mjs`. Full contract: `docs/architecture/host-protocol.md`.
11. **Tauri version pairing** - CI fails if the `tauri` crate and `@tauri-apps/api` versions diverge.

## Testing

- **Node version:** the test suite requires **Node 22** (pinned in `.nvmrc`). The `better-sqlite3` native binary is built for Node 22's ABI — running tests under other majors fails the migration/DB suites with a `NODE_MODULE_VERSION` mismatch. Run `nvm use` before testing.
- **Unit:** `tests/unit/` · **Integration:** `tests/integration/` · **E2E:** `tests/e2e/` (Playwright)
- **Pi feature-parity ledger (Spec 8):** `tests/integration/sidecar/pi-feature-parity.spec.ts` + `tests/fixtures/pi-feature-parity/expected-events.json` — the 20-row capability ledger. It runs in the `integration` vitest project, but **that job carries `continue-on-error: true`, so the ledger is not a BLOCKING gate.** Re-promoting it means naming the spec in the `pi-runtime-contract` matrix. Companion slim-smoke harness: `npm run build:pi-only-candidate` / `verify:pi-only-bundle` / `smoke:pi-installed`.
- **Evals:** `evals/` (see Project Structure) — separate from Vitest and not a CI gate.
- **Baseline:** `npx tsc -p tsconfig.src.json --noEmit` = **0 errors — the enforced bar** (CI _Unit Tests_ job). Known debt, tracked separately: `tests/` carries type errors and Vitest has pre-existing failures that can mask real ones. Re-measure before relying on any count.

## Performance Targets (aspirational — no benchmark harness currently enforces these)

- First token: <500ms (p95) · Tool call: <2s (p95) · App launch: <3s · Session restore: <1s
