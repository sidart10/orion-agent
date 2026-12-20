> Last verified against code: **2026-11-11**.

# Cron Engine Routing (Pi-only)

Orion's cron scheduler runs every background job in-process on Pi via `runPiSession()` (`engine/pi-session-host.mjs` — fresh, never cached). There is one dispatch path; the former Claude Agent SDK path was removed in Spec 9 ([ADR-008](../adr/ADR-008-pi-only-runtime.md)). `routeModel()` still picks the Pi provider transport for each job: a `claude-*` model resolves to the `orion-anthropic` transport, so Claude-model jobs run normally.

Cron runs user-scheduled `cron_jobs` rows plus three built-in internal jobs (stale detection, memory distillation, dream cycle).

The cron host is a separate Node process (`cron/cron-service.mjs`) that Rust spawns and supervises; its Rust manager, event routing and restart watchdog are in [rust-sidecar-layer.md](rust-sidecar-layer.md). `tests/unit/shared/background-model-parity.spec.ts` keeps `BACKGROUND_MODEL_DEFAULTS` / `BACKGROUND_MODEL_FALLBACKS` in sync with the frontend copies in `src/lib/ipc/preferences.ts`.

## The Dispatch Contract (`cron/executor.mjs`)

```
executeIsolated(job, deps)
  ├─ payload.type === 'autopilot'           → executeAutopilotIsolated   (fireAutopilot in autopilot/runner.mjs; an 'auto' autopilot then dispatches a Pi run in this host)
  ├─ payload.type === 'stale-detection'     → executeStaleDetectionIsolated (built-in '0 3 * * *'; no LLM)
  ├─ payload.type === 'memory-distillation' → executeMemoryDistillationIsolated (built-in '0 4 * * *')
  ├─ payload.type === 'dream-cycle'         → executeDreamCycleIsolated (built-in '0 5 * * *'; cron/dream-cycle.mjs)
  └─ otherwise:
       validateCronPayload(payload)                     ← effort + sessionMode, every dispatch
       model = payload.model
             || resolveBackgroundModel(db, 'cron_default_model')   ← per-dispatch DB read
             || DEFAULT_MODEL
       route = routeModel(model)                        ← always { engine: 'pi', provider, modelId }
       executePiIsolated(job, payload, route, deps)
         → childRef.abortController = new AbortController()
         → runPiSession({ entrypoint: 'cron', … ctx.usageReportPrefix: 'cron-pi',
                          ctx.isContinue: sessionMode === 'persistent' })
         → per-effort timeout (PI_TIMEOUT_BY_EFFORT; unknown effort → low)
```

`sessionMode` is one of `isolated` (default) / `persistent` / `project` (`VALID_SESSION_MODES` in `cron/schedule-helpers.mjs`). `project` resolves `job.project_id` to a vault project cwd and appends that project's `CLAUDE.md` to the system prompt; if it does not resolve, the run falls back to isolated with a log line. `effort` defaults to `low`. `payload.executionMode` is recorded in trace metadata only; it does not change the engine or model.

**Timeouts:** `PI_TIMEOUT_BY_EFFORT` is `low` 2 min, `medium` 3 min, `high` 5 min, `max` 10 min. On timeout the executor aborts the Pi controller and logs a watchdog warning if Pi has not settled 10 s later.

**Permissions:** each run mints a fail-closed background policy (`mintBackgroundRunPolicyContext` / `buildBackgroundCanUseTool` in `permissions/background-policy.mjs`) from the job's `approved_tools` snapshot, the stored rule snapshot and saved path grants. No user is available to answer prompts. The internal MCP servers are `orion`, `canvas`, `orion-tools`.

**Memory tools:** the cron catalog gets its own empty `activeMemoryBridges` map, and the cron host routes `invokeMemoryResult` only to `CronService._invokeBridge`, so a memory tool call that goes over the invoke bridge from a cron Pi run gets no reply and fails with the JS `Invoke timeout` after 15 s. Details in [memory-runtime.md](memory-runtime.md).

**System prompt:** `buildCronSystemPrompt` (`cron/context.mjs`) = `buildOrionSystemPrompt` + the cron framing for the job, unless the caller passes its own `deps.buildSystemPrompt`.

**Billing:** an LLM cron run reports through the Pi lifecycle with the `cron-pi` prefix (`reportPiUsage`), subject to the same skips as interactive Pi usage: no client report for `orion-anthropic` (the default `claude-*` cron models; billed server-side by the Worker Anthropic proxy), subscription providers, BYOK providers or Worker-proxied providers. On timeout the executor calls `reportPiUsage` with 0 tokens and `costUsd: 0`, but that never produces a D1 row: either the client skips the report, or the Worker prices it at $0 and skips the row (`usageReport.ts`). The timeout call adds no failure mark in D1; tokens the run already spent before the abort are billed, if at all, only through the normal paths above.

**Agent visibility:** cron and autopilot dispatch do not check agent visibility. The visibility gate (`AgentNotDispatchableError`, using `agents/visibility.mjs`) applies only to subagent dispatch in `engine/pi-subagent-runner.mjs`. See "Agent visibility model" in `agents-as-first-class-entities.md`.

## Per-Task User Preference

| Key | Default (`BACKGROUND_MODEL_DEFAULTS`) | Consumed by |
| --- | --- | --- |
| `cron_default_model` | `claude-haiku-4-5-20251001` | `cron/executor.mjs` (when `payload.model` is omitted) |

`resolveBackgroundModel()` (`lib/preferences.mjs`) does a keyed `user_preferences` SELECT on each call, so a changed preference applies to the next dispatch; an empty or unknown stored value falls back to the default. Constants: `src-tauri/sidecar/config/constants.mjs` (`BACKGROUND_MODEL_DEFAULTS`, `BACKGROUND_MODEL_FALLBACKS`, `BACKGROUND_MODEL_KEYS`; `DEFAULT_MODEL = 'claude-sonnet-4-6'`).

`BACKGROUND_MODEL_FALLBACKS.cron_default_model` (`claude-sonnet-4-6`) is not applied at runtime: the executor does not retry a failed run on another model, and `resolveFallbackPolicy` (`lib/preferences.mjs`) has no production caller. `npm run check-models` still audits the fallback id.

## Automations UI

- Default model for jobs without their own: Settings → AI Models, "Scheduled tasks" card (`src/components/settings/ModelProviderSettings.tsx`, preference key `cron_default_model`).
- Job list, detail and run history: `src/components/automations/AutomationsColumn.tsx` (opened from the main sidebar via `AppShell.tsx`), which reuses `AutomationsSection`, `AutomationSettingsView`, `AutomationFailureDetail` and `CronRunHistory` from `src/components/settings/`. The detail view shows the job's model; its "Change agent" button hands the edit to chat rather than offering a picker. A per-job model is set as `payload.model`, e.g. `orion cron create --model …`.
- State: `src/stores/cronStore.ts` (jobs) and `src/stores/cronRunEventsStore.ts`, which buffers live `cronRunEvent` IPC events per run and keeps the newest `MAX_EVENTS_PER_RUN` (500). IPC wrappers: `src/lib/ipc/cron.ts`.

## Choosing a Model for a Cron Job

| Signal | Example model |
| --- | --- |
| Routine summary, digest, scan, monitor; cost-sensitive / many runs a day; local vault file ops | `google/gemini-3.1-flash-lite-preview`, `openai/gpt-5.4-mini` |
| Deep reasoning, nuanced writing, heavy tool orchestration | `claude-sonnet-4-6` |
| Complex Composio workflows with judgment, cheaper | `claude-haiku-4-5-20251001` |

## Adding a New Model

Follow [adding-a-model.md](../development/adding-a-model.md). For cron the billing-relevant part is the Worker rate entry: add a `MODEL_REGISTRY` entry in `orion-worker/src/credits.ts` of the form `{ displayName, category: 'text', provider, billing: { type: 'token', inputPerMTok, outputPerMTok, cacheReadPerMTok?, cacheWritePerMTok? } }`, then deploy the Worker (`cd orion-worker && npm run deploy`). If a model is missing from the Worker registry, `/usage/report` bills the client-supplied `costUsd` (`calculateCredits`). If the model needs an API key not yet wired, see `cloudflare-secrets-pattern.md`.

## Cancellation Contract

`cron-service.mjs` handles the `cancelJob` command: it looks up `_runningChildren.get(run.id)`, sets `childRef.aborted = true` (so a not-yet-started `executePiIsolated` throws before calling `runPiSession`) and calls `childRef.abortController.abort()` if installed. There is no process-kill branch. Tests: `tests/unit/sidecar/cron-cancel-job.spec.ts`.

## Common Pitfalls

| Pitfall | Symptom | Fix |
| --- | --- | --- |
| Assuming `BACKGROUND_MODEL_FALLBACKS` retries a failed run | The run just fails | Pick a model whose credentials are configured |
| `payload.model: 'gemini-3.1-flash-lite-preview'` (no provider) | `orion cron` rejects it at create/update; a hand-edited row makes `routeModel` throw `PiModelRouteError` at dispatch | Use `'google/gemini-3.1-flash-lite-preview'` |
| Omitting `--model` on `orion cron create` | Uses `cron_default_model` (Haiku) — pricier than expected | Specify a cheap model for routine jobs |
| `effort: 'high'` on a routine summary | Large cost, no quality gain; longer timeout ceiling | Leave the `low` default |
| `sessionMode: 'persistent'` on a job that should be fresh | Stale context bleeds across runs | Default `isolated` unless accumulating state is the goal |
| New billing path without a unique `requestId` prefix | Double-billing risk | Distinct prefix (`billing-pipeline-invariants.md` #4) |

## Known Constraints

Accepted behaviour, not bugs. Close any issue that rediscovers them as "known-debt" unless the trade-off has changed. Code and tests cite these by number.

### 1. Pi's own prompt-template / extension / theme discovery is disabled

`engine/pi-session.mjs` (search `new DefaultResourceLoader`) sets `noExtensions`, `noThemes`, `noPromptTemplates` all `true` and uses a null `agentDir`, so Pi never merges templates, extensions, or agents from `~/.pi/`, `~/.claude/`, or the project into an Orion session. Locked by `tests/unit/sidecar/engine/pi-session.spec.ts` (`it('sets noExtensions, noThemes, noPromptTemplates')`).

The sanctioned replacement is `engine/orion-runtime-package.mjs`: a package-only loader for `@orion/pi-runtime` with `noExtensions: false` + `noSkills: false`, made safe by `projectTrusted: false` on one in-memory `SettingsManager`, a hermetic `agentDir`, and a path-origin `skillsOverride` allowlist; `noPromptTemplates` and `noThemes` stay `true`. When the host threads a runtime package, `pi-session.mjs` uses that loader instead of building its own. Hermeticity locked by `tests/unit/sidecar/engine/orion-runtime-package.spec.ts`.

**Consequence:** Pi-SDK-native slash commands (e.g. pi-coding-agent's `/compact`) are unavailable, and there is no `prompts/commands/` surface (commands are Skills). If a native command is ever needed, expose it through the Orion tool surface, not by re-enabling discovery.

### 2. `mcp__orion__knowledge_search` collapses to bare `knowledge_search`

On the non-proxy path an internal MCP tool whose bare name matches a tool the host registers directly is dropped: in package mode (the default) by `packageVisibleInternalTools` in `engine/pi-host-services.mjs`, and on the `packageProfile: 'none'` path by the `existingNames` loop in `createOrionTools` (`engine/pi-tools.mjs`). Today that only hits `knowledge_search` (direct tool `createKnowledgeSearchTool` vs bridged `mcp__orion__knowledge_search`) — the bare name wins. The proxy path is enabled only for OpenAI Responses-API routes (`proxyInternalMcp = isOpenAiResponsesModel(route)`, `engine/model-router.mjs`: `openai`, `openai-codex`, `azure-openai-responses`).

**Author rule:** reference the bare `knowledge_search` in agent `config.yaml` / skill tool lists, never `mcp__orion__knowledge_search`. `scripts/lint-no-prefixed-orion-tools.mjs` (part of `npm run lint:prompts`) blocks reintroduction. Adding a second colliding direct tool means updating that lint's banned names and this section.

## Key Files

- `src-tauri/sidecar/cron/executor.mjs` — `executeIsolated` dispatcher + `executePiIsolated`, `PI_TIMEOUT_BY_EFFORT`
- `src-tauri/sidecar/cron/cron-service.mjs` — scheduling, built-in job seeding, `_runningChildren` cancellation
- `src-tauri/sidecar/cron/schedule-helpers.mjs` — `validateCronPayload`, `VALID_SESSION_MODES`
- `src-tauri/sidecar/cron/context.mjs` — `buildCronSystemPrompt`
- `src-tauri/sidecar/engine/model-router.mjs` / `pi-model-resolver.mjs` — `routeModel`, `PiModelRouteError`
- `src-tauri/sidecar/engine/pi-system-prompt.mjs` — `buildOrionSystemPrompt` + `buildAutoMemorySection`
- `src-tauri/sidecar/config/constants.mjs`, `lib/preferences.mjs` — background-model constants + resolver
- `orion-worker/src/credits.ts` — `MODEL_REGISTRY`, `calculateCredits`

## Related docs

- [rust-sidecar-layer.md](rust-sidecar-layer.md): the Rust cron host manager, event routing and restart watchdog
- [task-runs.md](task-runs.md): autopilots, the `autopilot` payload branch and the runs it dispatches
- [memory-runtime.md](memory-runtime.md): the dream-cycle and memory-distillation jobs
- [sdk-sandbox-and-permissions.md](sdk-sandbox-and-permissions.md): the background run policy
- [billing-pipeline-invariants.md](billing-pipeline-invariants.md): request id prefixes
- [model-catalog.md](model-catalog.md): model metadata and the offered-model gate
- [orion-cli.md](orion-cli.md): `orion cron` create and update rules
