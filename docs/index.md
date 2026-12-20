# Orion Agent documentation map

This file maps every document under `docs/`. Each Markdown file in the tree is linked once below, with a line on what you find in it. Code wins over any doc: when a doc and the code disagree, trust the code and fix the doc.

Orion Agent is a desktop AI assistant built with Tauri 2 (Rust), Next.js 16 and React 19. Every agent query runs in-process on the Pi SDK inside a Node.js sidecar (ADR-008, under Decision records). Claude models are available through the Pi transports `anthropic` (Claude subscription OAuth) and `orion-anthropic` (Credits through the Worker proxy, or a BYOK key sent straight to `api.anthropic.com`). The repo-root `AGENTS.md` holds the developer invariants; see [Outside docs/](#outside-docs).

## Start here

- [development/local-setup.md](development/local-setup.md): from a clean clone or worktree to a running desktop app: toolchain pins, install steps, the scripts that start the stack, the local Worker, env files and first-run failures.
- [architecture/sidecar-overview.md](architecture/sidecar-overview.md): the entry point for the Node sidecar: one chat query traced from the Rust send to the terminal event, process pooling and command routing, crash and orphan safety nets, and a map of the sidecar directories.
- [architecture/product-surface-map.md](architecture/product-surface-map.md): every shipped surface the user sees (sidebar destinations, Settings sections, modal features) mapped to its route or view state, top component, stores, backend entry points and design reference, plus the gated or unreachable surfaces.

## Architecture

### Sidecar and runtime

- [architecture/host-protocol.md](architecture/host-protocol.md): the non-ordinary part of the Rust-to-Node line protocol: protocol version, birth variables, the attested `hello`/`ready` lines, the four host roles, the Prepared-to-Activated gate, the boot buffer and how each Rust reader treats a bad line.
- [architecture/sidecar-command-reference.md](architecture/sidecar-command-reference.md): every command Rust writes to a sidecar host on stdin: `type`, Rust sender, payload, Node handler, reply and whether it goes to one host or all.
- [architecture/query-helper-inventory.md](architecture/query-helper-inventory.md): the helpers in `src-tauri/sidecar/query/` that `handleQueryInternal` delegates to, and the chat query flow through them.
- [architecture/engine-module-map.md](architecture/engine-module-map.md): what each module in `src-tauri/sidecar/engine/` owns, its exports and importers, and the Pi live-session cache (fingerprints, eviction, which callers always get a fresh session).
- [architecture/orion-pi-runtime.md](architecture/orion-pi-runtime.md): the private `orion-pi-runtime` Pi package that registers Orion's tools and hooks on a Pi session, and the system prompt the host hands to Pi.
- [architecture/builtin-mcp-servers.md](architecture/builtin-mcp-servers.md): the three in-process tool servers every query gets (`orion`, `orion-tools`, `canvas`), plus web and plugin tools, their tool lists and exposure modes.
- [architecture/mcp-config-pipeline.md](architecture/mcp-config-pipeline.md): a user-configured MCP server from `.mcp.json` to the tools a live Pi session can call: config sources and precedence, per-query filtering, connection, per-route exposure and failure handling.
- [architecture/mcp-oauth-singleton-ownership.md](architecture/mcp-oauth-singleton-ownership.md): why OAuth for external HTTP MCP servers is owned by the per-process `OAuthSingleton`, and the numbered hard rules code comments cite.
- [architecture/ccw.md](architecture/ccw.md): `src-tauri/sidecar/ccw/`: the `orion-tools` server, the external coding-CLI runner, the `ccw` command, the files under `.orion/ccw/` and the assets copied into every vault.
- [architecture/orion-cli.md](architecture/orion-cli.md): the `orion` command-line tool: how a Bash call reaches it, dispatch, what each command group talks to, the credentials it needs and how it reports failure.
- [architecture/tool-suite-standard.md](architecture/tool-suite-standard.md): the client contract for the `orion media` CLI.
- [architecture/hooks.md](architecture/hooks.md): every hook the sidecar runs around a Pi turn: command hooks from `prompts/settings.json`, the adapter that turns them into Pi extension events, the in-process evaluator service and the built-in hook points.
- [architecture/model-catalog.md](architecture/model-catalog.md): model metadata from the vendored models.dev catalog through `getModelInfo()`, the price exception, and the separate server-driven picker list.
- [architecture/langfuse-tracing-architecture.md](architecture/langfuse-tracing-architecture.md): manual Langfuse v5 tracing over OpenTelemetry from the sidecar, and how to enable it.

### Rust layer and IPC

- [architecture/rust-module-index.md](architecture/rust-module-index.md): every top-level module and `commands/` file under `src-tauri/src/` with the doc that covers it, plus the small Rust surfaces no other doc covers.
- [architecture/app-lifecycle.md](architecture/app-lifecycle.md): what `run()` in `src-tauri/src/lib.rs` does before the window opens, what the `setup` hook builds, what waits for sign-in, and the shutdown order.
- [architecture/rust-sidecar-layer.md](architecture/rust-sidecar-layer.md): `src-tauri/src/sidecar/`: how Rust spawns, supervises, talks to, reads and tears down the Node sidecar processes.
- [architecture/sidecar-service-wiring-checklist.md](architecture/sidecar-service-wiring-checklist.md): the checklist for adding a Rust-managed Node service, modelled on `CronServiceManager` and `BotServiceManager`.
- [architecture/tauri-command-surface.md](architecture/tauri-command-surface.md): the Rust commands the webview calls with `invoke()`: definition, registration, naming and serde rules, error shapes and the TypeScript wrappers in `src/lib/ipc/`.
- [architecture/ipc-event-reference.md](architecture/ipc-event-reference.md): the Tauri events Rust emits to the webview: channel name, emitter, payload and TypeScript listener.
- [architecture/sdk-ipc-naming-convention.md](architecture/sdk-ipc-naming-convention.md): the camelCase rule for event tags and payload fields on the sidecar-to-Rust protocol, with `SidecarEvent` in `src-tauri/src/sidecar/events.rs` as the source of truth.
- [architecture/tauri-resource-bundling.md](architecture/tauri-resource-bundling.md): what `bundle.resources` in `src-tauri/tauri.conf.json` ships, what must exist before a build, how the app finds each resource at runtime, and the release gates that check it.

### Sessions and data

- [architecture/session-id-management.md](architecture/session-id-management.md): the ID types used across the UI, SQLite, IPC and the Pi runtime, and how they relate.
- [architecture/conversation-storage.md](architecture/conversation-storage.md): the dual-store contract: the Pi JSONL transcript (the model's memory) and SQLite (the app's memory), and the laws for resuming, switching and deleting.
- [architecture/orion-session-tables.md](architecture/orion-session-tables.md): the `session_index` and `conversations` row pair, `messages` and `session_lineage_operations`: columns, every writer and the consistency rules.
- [architecture/sessions-runtime.md](architecture/sessions-runtime.md): `src-tauri/sidecar/sessions/`: legacy-conversation conversion to Pi, fork and merge continuity, read-only session queries and the active-session registry.
- [architecture/continuity-store.md](architecture/continuity-store.md): the per-conversation continuity JSON record in `src-tauri/sidecar/continuity/`: shape, location, writers and readers, prompt rendering, retention and deletion.
- [architecture/active-database-authority.md](architecture/active-database-authority.md): which SQLite file is the active database, who decides it, how every process learns it, and what sign-in, profile switch and sign-out do to it.
- [architecture/spec9-ticket-3b-active-database-cutover.md](architecture/spec9-ticket-3b-active-database-cutover.md): the frozen contract for the sidecar's active-database publication core and adapter, cited by code, tests and the release gates.
- [architecture/migrations-log.md](architecture/migrations-log.md): the current maximum app migration and a row per recent `applyMigrationNNNN` function.
- [architecture/desktop-mobile-sync.md](architecture/desktop-mobile-sync.md): the desktop half of desktop-mobile sync. Only pairing is wired; the Socket.IO connection and the message handlers after pairing have no production caller.
- [architecture/temp-file-conventions.md](architecture/temp-file-conventions.md): where Orion writes files that are not user content, the four tiers, and who cleans each one up.

### Security and permissions

- [architecture/sdk-sandbox-and-permissions.md](architecture/sdk-sandbox-and-permissions.md): how every tool call is contained under Pi: access profile per query, capability toggles, per-call policy resolver, sandbox wrappers around native tools, and the prompt and persistence loop.
- [architecture/orion-isolation-architecture.md](architecture/orion-isolation-architecture.md): how the runtime avoids the user's global AI-tool configuration and keeps its own runtime config (`prompts/`) apart from the developer workspace (`.claude/`).
- [architecture/tauri-security-configuration.md](architecture/tauri-security-configuration.md): the webview's Tauri security settings: capability file, CSP, asset protocol scope, filesystem and opener scopes, localhost server, updater keys and macOS entitlements.
- [architecture/credentials-and-auth.md](architecture/credentials-and-auth.md): where every credential is stored, desktop sign-in, how a credential change reaches the Node hosts, and what each provider OAuth flow writes.
- [architecture/child-process-environment.md](architecture/child-process-environment.md): exactly which environment variables each kind of child process receives (Bash, `orion` CLI, hooks, plugin tools, MCP servers, external CLIs, bot hosts, PTY).
- [architecture/env-var-forwarding.md](architecture/env-var-forwarding.md): how environment variables reach the Node sidecar and the processes it starts, and why a variable set in a parent often never reaches the child.
- [architecture/outbound-data-flows.md](architecture/outbound-data-flows.md): every network destination the app, the sidecar and the Worker send data to: what, when, under which setting, through which code path, direct or through the Worker.

### Agents, prompts and plugins

- [architecture/agents-as-first-class-entities.md](architecture/agents-as-first-class-entities.md): agents as folders on disk: the layout, the three layers, the two loaders, the derived `agents` table, what top-level chat and subagent dispatch receive, and agent memory.
- [architecture/agent-config-reference.md](architecture/agent-config-reference.md): every `config.yaml` key the loaders read, its type, how a bad value is handled and what it changes on each surface.
- [architecture/skill-authoring.md](architecture/skill-authoring.md): how skills are created, edited, validated and discovered, with the bundled `skill-creator` skill as the canonical path.
- [architecture/prompt-source-parity.md](architecture/prompt-source-parity.md): the rule that prompt text teaching a code API must match the code, where prompt text lives, how it reaches the model, and the checks that catch drift.
- [architecture/design-systems-architecture.md](architecture/design-systems-architecture.md): the brand layer for agent-generated artifacts: the vendored systems in `prompts/design-systems/`, the sidecar tooling, injection, the import pipeline and the review gate.
- [architecture/plugins-runtime.md](architecture/plugins-runtime.md): how an installed plugin takes effect in the sidecar: on-disk layout, manifest fields, what each contribution feeds, enable and disable, and install, update, uninstall and verify.
- [architecture/plugin-trust-model.md](architecture/plugin-trust-model.md): the invariants of the plugin trust layer: curation, commit pins, the unverified-source opt-in, default-deny install commands and verify-on-load.

### Automation and memory

- [architecture/cron-engine-routing.md](architecture/cron-engine-routing.md): how the cron scheduler runs every job in-process on Pi through `runPiSession()`, the dispatch contract, model routing and the built-in internal jobs.
- [architecture/task-runs.md](architecture/task-runs.md): background work tied to a PARA task: `para_task_runs`, the run state machine, comments and mentions, autopilots, and the commands and events around them.
- [architecture/bot-service.md](architecture/bot-service.md): the Telegram and Discord bot host end to end: Rust supervision, the Node host, message-to-query flow, pairing and access control, Settings and failure handling.
- [architecture/memory-runtime.md](architecture/memory-runtime.md): the Node half of memory: the memory tools, the invoke bridge to Rust, the per-agent `remember` store, the episodic journal, the dream cycle and distillation jobs, and per-turn recall.
- [architecture/rust-memory-search.md](architecture/rust-memory-search.md): the Rust half of memory in `src-tauri/src/memory/`: local embeddings, tables and indexes, ingestion and chunking, the reindex queue, hybrid search and ranking, and the edge graph.

### Vault and PARA

- [architecture/vault-directory-conventions.md](architecture/vault-directory-conventions.md): where the vault and its sibling directories live, what is inside them, how code resolves the vault root, and which sites change together when a path changes.
- [architecture/vault-path-model.md](architecture/vault-path-model.md): how a Firebase UID becomes filesystem paths, which function owns each path in Rust, the sidecar and the webview, the device registry, activation and the legacy layout migration.
- [architecture/vault-index.md](architecture/vault-index.md): Vault Index Maintenance: the managed `index.md` and `log.md` regions, the scan pipeline, the change queue, the agent write guard and the OKF export planner.
- [architecture/para-runtime.md](architecture/para-runtime.md): how PARA entities, the inbox, captures and tasks are stored and kept in step: manifests, write paths, which store wins, drift detection and the `paraSync` path.

### Frontend

- [architecture/frontend-app-shell.md](architecture/frontend-app-shell.md): the static export and routes, the provider stack, the gates inside `AppShell`, the navigation model (`viewMode`), pane composition and boot order.
- [architecture/frontend-streaming-pipeline.md](architecture/frontend-streaming-pipeline.md): one chat turn through the webview: send, listener, the XState streaming machine, the activity stream, prompts, terminal outcomes and saving.
- [architecture/frontend-session-lifecycle.md](architecture/frontend-session-lifecycle.md): one conversation through the frontend: create, activate, send, restore, switch, rename, archive and delete, and the hot, warm and cold tiers.
- [architecture/frontend-stores.md](architecture/frontend-stores.md): the Zustand stores under `src/stores/`: contents, persistence, readers and the sign-out reset contract.
- [architecture/frontend-database-layer.md](architecture/frontend-database-layer.md): how the webview reads and writes SQLite through `src/db/`: the connection, query helpers, data reached through Rust commands, errors and transactions.
- [architecture/canvas-panel.md](architecture/canvas-panel.md): the canvas panel: the `canvas` MCP server, tool calls becoming tabs, the multi-canvas model, the HTML artifact path and per-conversation persistence.
- [architecture/canvas-bridge.md](architecture/canvas-bridge.md): the OrionBridge RPC channel between an HTML artifact iframe and the app: handshake, methods, authorisation and validation, and what a hostile artifact can and cannot do.
- [architecture/slash-commands.md](architecture/slash-commands.md): how a `/command` is listed, picked, classified and sent: command sources, the build-time registry, the `slash_commands` table and the palette.
- [architecture/studio.md](architecture/studio.md): the Studio view for agents, skills, design-template resources, hooks and tools: each tab, its data source and what each control writes.
- [architecture/marketplace-frontend.md](architecture/marketplace-frontend.md): the Marketplace view: screens, catalog source, pre-install information, consent dialogs, the Tauri commands behind each action and failure handling.
- [architecture/memory-ui.md](architecture/memory-ui.md): the Explore graph, the `/memory/near` local graph, the connections rail and proposal review, Ask the Archive, the entity popover and their commands.
- [architecture/onboarding.md](architecture/onboarding.md): first-run onboarding across webview, Rust and sidecar: the sign-in screen, the wizard, the `OnboardingState` record, the onboarding commands and the CLI pack installers.

### Worker and billing

- [architecture/worker-overview.md](architecture/worker-overview.md): the Cloudflare Worker in `orion-worker/`: route groups, request pipeline, bindings, KV flags, proxy allowlists and the scheduled job.
- [architecture/credits-and-tiers.md](architecture/credits-and-tiers.md): the entitlement model the Worker enforces: tiers, credit grants, holds, debits and reconciliation, Stripe objects and webhooks, auto-reload and the access gates.
- [architecture/billing-pipeline-invariants.md](architecture/billing-pipeline-invariants.md): the numbered rules that keep every billed request to exactly one D1 `usage` row.
- [architecture/cloudflare-secrets-pattern.md](architecture/cloudflare-secrets-pattern.md): how secrets live as Worker secrets, the preferred proxy-route pattern, and the legacy `/config` key hand-out.

## Development

- [development/ci-pipeline.md](development/ci-pipeline.md): every pull-request workflow and job, what it runs, whether it can fail the run, and the local command that reproduces it; also Crabbox, git hooks, CodeRabbit and ast-grep.
- [development/release-pipeline.md](development/release-pipeline.md): how a desktop release is cut, built, gated, signed, published, promoted to the stable updater channel and rolled back.
- [development/auto-update.md](development/auto-update.md): how an installed app finds, downloads, installs and relaunches into a new version, and how the Worker forces an update.
- [development/migrations.md](development/migrations.md): the procedure for changing the app SQLite schema and the Worker D1 schema: what executes, the steps, the runner's rules and the mistakes that break installs.
- [development/environment-variables.md](development/environment-variables.md): the environment variables each process reads (Rust app, sidecar hosts, frontend, Worker, CI and release, eval and research tooling), with the search commands that regenerate each table.
- [development/adding-a-model.md](development/adding-a-model.md): the procedure for offering a new model, and separately for wiring a new provider.
- [development/worker-operations.md](development/worker-operations.md): deploying and running the Worker: wrangler config, secrets, D1 and its migrations, KV operator flags, local dev, logs, cron trigger, scripts and the Stripe webhook.
- [development/legal-text-and-consent.md](development/legal-text-and-consent.md): where the Terms and Privacy text lives, which copy users see, every consent and acknowledgement point and what it records, and how to change legal text so every copy moves together.
- [architecture/cross-platform-development.md](architecture/cross-platform-development.md): the mandatory coding patterns that keep code working on macOS, Windows and the Linux CI runners.

## Design

The canonical design document is the repo-root `DESIGN.md` (see [Outside docs/](#outside-docs)).

- [design/orion.design.md](design/orion.design.md): the machine-readable token contract mirroring the CSS custom properties; `npm run design:lint` and the `design:export:*` scripts parse it.
- [design/reference/orion-design-tokens.md](design/reference/orion-design-tokens.md): which color token to use, where token values live and which value renders.
- [design/reference/theme-cascade.md](design/reference/theme-cascade.md): how a colour reaches a pixel: stylesheet load order, which custom-property block wins, how the active theme is chosen, and how Tailwind reads it.
- [design/reference/tailwind-v4-conventions.md](design/reference/tailwind-v4-conventions.md): Tailwind v4 in this repo: CSS-only configuration in `src/app/globals.css` and the cascade-layer rules for hand-written CSS.
- [design/reference/orion-component-standards.md](design/reference/orion-component-standards.md): the patterns UI code uses for buttons, status, hover, radius, banners and section headers.
- [design/reference/app-shell-layout.md](design/reference/app-shell-layout.md): the main-window layout contract: regions, widths, breakpoints, collapse and resize, z-index layers, scroll containers and the tokens behind each size.
- [design/reference/chat-stream-and-composer.md](design/reference/chat-stream-and-composer.md): the visual and interaction contract of the chat surface: turns, thinking and tool rows, permission and question cards, indicators, banners and the composer.
- [design/reference/new-chat-launchpad.md](design/reference/new-chat-launchpad.md): the long-form spec of the new-chat Command Center home and its shipped component.
- [design/reference/markdown-rendering.md](design/reference/markdown-rendering.md): the rule that markdown and source files render with a frontmatter table, styled markdown and syntax highlighting, and the components that do it.
- [design/reference/canvas-widget-rendering.md](design/reference/canvas-widget-rendering.md): the canvas tab kinds and modes, file-type routing, the HTML artifact template and the iframe sandbox.
- [design/reference/icons.md](design/reference/icons.md): how icons are rendered: libraries, shared wrappers, brand-logo resolution, desktop app icons and adding an icon.
- [design/reference/motion-conventions.md](design/reference/motion-conventions.md): the `motion` library: import path, the mandatory `useReducedMotion` gate, the token vocabulary and the boundary with plain CSS.
- [design/reference/ai-with-you-gate.md](design/reference/ai-with-you-gate.md): the long form of the AI-WITH-YOU principle: Orion stops one move before completion so the user keeps judgment and ownership.
- [design/reference/design-gates.md](design/reference/design-gates.md): every automated check that enforces the design rules: what it scans and rejects, where it runs, and how to fix a failure.

## Decision records

ADR bodies are kept as written when the decision was made. Each record's Status line, and the dated "Post-decision corrections" section where one exists, say what the code does now.

- [adr/README.md](adr/README.md): the ADR index (number, title, status, decision) and the conventions the records follow.
- [adr/ADR-001-nodejs-sidecar-for-claude-sdk.md](adr/ADR-001-nodejs-sidecar-for-claude-sdk.md): run the agent runtime in a Node.js sidecar that talks to Rust over a stdin/stdout JSON-line protocol. Amended by ADR-008.
- [adr/ADR-002-xstate-v5-for-streaming-state.md](adr/ADR-002-xstate-v5-for-streaming-state.md): XState v5 for the chat streaming state machine.
- [adr/ADR-003-tiered-session-storage.md](adr/ADR-003-tiered-session-storage.md): hot, warm and cold session storage tiers. Partly reverted.
- [adr/ADR-004-isolated-claude-configuration.md](adr/ADR-004-isolated-claude-configuration.md): load only project-scoped configuration, never the user's global `~/.claude/`. Superseded; the mechanism is now Pi's hermetic loader.
- [adr/ADR-005-sqlite-for-local-database.md](adr/ADR-005-sqlite-for-local-database.md): SQLite as the local database. Amended.
- [adr/ADR-006-tauri-2-over-electron.md](adr/ADR-006-tauri-2-over-electron.md): Tauri 2 with a Rust backend over Electron.
- [adr/ADR-007-custom-canvas-renderer.md](adr/ADR-007-custom-canvas-renderer.md): a custom canvas widget renderer over tldraw. Superseded by ADR-010.
- [adr/ADR-008-pi-only-runtime.md](adr/ADR-008-pi-only-runtime.md): Pi is the only agent runtime; Claude models stay available through the `anthropic` and `orion-anthropic` transports.
- [adr/ADR-009-orion-owned-permissions-and-sandbox.md](adr/ADR-009-orion-owned-permissions-and-sandbox.md): containment and permission decisions are Orion code in the sidecar and Rust, not a property of the agent SDK.
- [adr/ADR-010-sandboxed-html-artifact-canvas.md](adr/ADR-010-sandboxed-html-artifact-canvas.md): the agent writes HTML and the canvas renders it in a sandboxed iframe.

## Agent workflow

- [agents/issue-tracker.md](agents/issue-tracker.md): GitHub Issues on `sidart10/orion-agent` as the single tracker: where things live, the three rules that keep it honest, conventions, pull requests and epic maps.
- [agents/triage-labels.md](agents/triage-labels.md): the label set: triage roles, area labels, grouping and workflow labels, and historical labels.
- [agents/domain.md](agents/domain.md): how domain documentation is laid out (`AGENTS.md`, the ADRs and the architecture docs), and how to flag ADR conflicts.
- [agents/guardrails.md](agents/guardrails.md): what is enforced for agents and where: the Stop gate, the draft-PR hook, permission rules, the PR template, `REVIEW.md` and the shadow review gate.
- [agents/claude-ci.md](agents/claude-ci.md): Claude in GitHub Actions: the `agent:go` loop, CI auto-fix, `@claude`, the Claude review gate and the agent approval check.
- [agents/cloud-environment.md](agents/cloud-environment.md): running Claude Code on this repo in the cloud: the setup script and the SessionStart hook.

## Research

- [research/2026-11-16-ai-sdlc-factory.md](research/2026-11-16-ai-sdlc-factory.md) and [research/2026-11-16-factory-platform-plan.md](research/2026-11-16-factory-platform-plan.md): the SDLC-factory research and plan behind epic #686 (point-in-time notes, not specs).

## Legal

These Markdown files are repo copies. The pages users see are hand-written HTML in `orion-worker/src/index.ts`, and nothing generates one copy from the other; today the Markdown files are stamped version 1.1 (2026-03-12) and the served pages version 1.0 (March 2, 2026). The development guide "Legal text and consent" above maps both copies.

- [legal/terms-of-service.md](legal/terms-of-service.md): the Terms of Service, Markdown copy.
- [legal/privacy-policy.md](legal/privacy-policy.md): the Privacy Policy, Markdown copy.

## Outside docs/

- [AGENTS.md](../AGENTS.md): the project-instruction file for coding agents: architecture, invariants, commands, repo workflow and known gotchas.
- [DESIGN.md](../DESIGN.md): the canonical design document and its hard locks.
- [CONTRIBUTING.md](../CONTRIBUTING.md): the short contributor entry point.
- [README.md](../README.md): what Orion is and how to run it.
- [tests/README.md](../tests/README.md): how the test suites are laid out, how to run each one and which run in CI.
- [tests/fixtures/permission-wire/README.md](../tests/fixtures/permission-wire/README.md): the permission wire-contract fixtures asserted from both the Node and Rust sides.
- [evals/README.md](../evals/README.md): the eval workspace, separate from Vitest and not wired into CI.
- [evals/release-gates/README.md](../evals/release-gates/README.md): the pack-based release-gate eval runner skeleton.
- [evals/langfuse/README.md](../evals/langfuse/README.md): the legacy Langfuse trace harness and why a live run cannot start today's sidecar.
- [evals/skills/README.md](../evals/skills/README.md): deterministic per-skill regression checks.
- [design-system/README.md](../design-system/README.md): the two token stylesheets for Orion's own app UI (CSS only).

## Not in the tree

- Work items, epics, plans and specs live in GitHub Issues on `sidart10/orion-agent`; the conventions are in `docs/agents/issue-tracker.md` (linked under Agent workflow).
- Removed documentation is recoverable from git tags. `archive/2026-11-11/pre-docs-purge` holds the old PRD (`docs/PRD.md`), the older `docs/research/` notes and the v3 HTML mockups (`docs/design/mockups/`). Storybook, `PRODUCT.md`, `CONTEXT.md` and `.claude/rules/` were removed by #651. `archive/2026-08-19/pre-github-only` holds `thoughts/`, `.workflow/` and `.archive/`.
