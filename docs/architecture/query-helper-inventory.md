> Last verified against code: **2026-11-11**.

# `query/` helper inventory

`src-tauri/sidecar/query/handler.mjs` exports `handleQuery`, which wraps the private orchestrator `handleQueryInternal`. The orchestrator delegates to the helpers below, all in `src-tauri/sidecar/query/` (paths in this doc are relative to `src-tauri/sidecar/`). Regenerate the file list with `ls src-tauri/sidecar/query/*.mjs` and the orchestrator's helper imports with `rg -n "from \"\./" src-tauri/sidecar/query/handler.mjs`.

## Chat query flow

`sdk-runner.mjs` → `dispatchQueryCommand` (`query-profile-authority-ingress.mjs`) → `handleQuery` → `handleQueryInternal`, which runs, in order: `buildQueryContext` → `buildNeutralMcpCatalog` → `buildPostMcpContext` → `buildPermissionContext` → `runPiEngine` → `engine/pi-session-host.mjs::runPiSession`. Errors thrown on that path go to `handleEngineError`. The end-to-end trace, from the Rust send to the terminal event, is in [sidecar-overview.md](sidecar-overview.md#one-query-end-to-end).

`runPiSession` is the only Pi session construction path; it owns the live-session cache and the fingerprint reuse identity. Other callers enter it directly with their own entrypoint tag: `cron/executor.mjs`, `autopilot/dispatcher.mjs`, `ccw/services/ccw-subquery.mjs` and `engine/pi-subagent-runner.mjs`. One-shot completions (titles, task prompts, hook evaluators in `hooks/trusted-evaluator-service.mjs`, dream cycle, memory distillation) use `runPiCompletion` from the same module. Background callers take their policy from `permissions/background-policy.mjs` (list its importers with `rg -l "background-policy.mjs" src-tauri/sidecar`).

## Helpers

| File | Role |
| --- | --- |
| `handler.mjs` | `handleQuery` and `handleQueryInternal`; also exports `ORION_INTERNAL_ENV_VARS` (= `ENV_STRIP_LIST`), `isAuthError`, `isBillingError`, `getBillingErrorMessage`, `_findSessionDir`, `createBypassCanUseTool`, `createEnvIsolationHook`, `createMediaTracingHook`, `buildSdkPrompt`, `handleInvokeMemoryResult`, `maybeInjectTxnId` (from `engine/transaction-id.mjs`) and re-exports from `session-config.mjs` and `active-queries.mjs` |
| `query-profile-authority-ingress.mjs` | `dispatchQueryCommand`: binds the active-database authority (`lib/active-database-authority.mjs`) around `handleQuery`. Imported by `sdk-runner.mjs` |
| `build-query-context.mjs` | `buildQueryContext` (paths, `process.env` setup, the per-conversation runtime dir via `ensureRuntimeConfigDir`, the per-query `orion-cli-{id}.json` and `orion-media-creds-{id}.json` files) and `buildPostMcpContext` (model route via `routeModel`, active-sessions registry, `SubagentJsonlWriter`). Throws when neither `ORION_APP_DATA_DIR` nor `UV_CACHE_DIR` gives an app data dir |
| `neutral-mcp-catalog.mjs` | `buildNeutralMcpCatalog`: built-in, plugin, web and external MCP catalog; `computeSurfaceDigest`. See [builtin-mcp-servers.md](builtin-mcp-servers.md) |
| `build-permission-context.mjs` | `buildPermissionContext`: asserts the trusted RunPolicyContext and builds the per-query `canUseTool` closure (`permissions/canUseTool.mjs`) |
| `run-pi-engine.mjs` | `runPiEngine`: runs `assertPiBillingGate`, builds `createPiEmit`, classifies legacy history (`sessions/legacy-history-resolver.mjs`, `sessions/legacy-session-bridge.mjs`), then calls `runPiSession` with entrypoint `"chat"` and all three profiles `"standard"`. Unusable Pi persistence (`PI_SESSION_STALE`) with no legacy identity degrades to a normal dispatch |
| `pi-billing-gate.mjs` | `assertPiBillingGate`: billing check for pooled Pi providers (`POOLED_PI_PROVIDERS`), run before both the cached and fresh paths; returns without a request when `ORION_DEVICE_ID` is unset (always, in an app-spawned sidecar) |
| `compose-pi-tool-middleware.mjs` | `composePiToolMiddleware`: env isolation (`engine/pi-hooks.mjs::createEnvIsolationMiddleware`), then project detection (`createProjectDetectMiddleware`, only when a vault root is set), then `engine/pi-permission-middleware.mjs::applyPermissionMiddleware` in every access mode. Throws if composition fails, so the query aborts instead of running tools unprotected |
| `handle-engine-error.mjs` | `handleEngineError`, in order: mark any open task run failed; `maybeEmitByokCredentialFailure`; Worker billing errors (status 402 or 403, or a Worker code: `FREE_QUOTA_EXCEEDED` → 4003, `MODEL_RESTRICTED` → 4004, `CREDITS_EXHAUSTED` → 4005, `NO_PAYMENT_METHOD` → 4006, `RELOAD_FAILED` → 4007, anything else including `SUBSCRIPTION_REQUIRED` and a bare 402/403 → 4002; non-recoverable); otherwise the generic `error` event with a scrubbed message |
| `byok-failure.mjs` | `classifyCredentialFailure`, `detectByokCredentialFailure`, `maybeEmitByokCredentialFailure` (detection only; never falls back to another credential) |
| `capability-normalizer.mjs` | `normalizeCapabilities`: user preferences → Pi `options.capabilities` (file edit, code execution) |
| `memory-enrichment.mjs` | `triggerMemoryEnrichment` / `scheduleMemoryEnrichment` (keyword `memory_search` on the prompt, results written to `{orionHome}/.cache/memory-enrichment/{conversationId}.json`) and `forwardMemoryEnrichmentResult` (routes `invoke` results back to the memory bridge) |
| `live-turn-media-creds.mjs` | Per-conversation registry of the current turn's media-creds path getter (`registerTurnMediaCredsGetter`, `resolveTurnMediaCredsPath`) |
| `session-config.mjs` | Per-conversation config dirs (`ensureRuntimeConfigDir`; `ensureSessionConfigDir`), `ensureLink`, `mergeSettings`, and GC (`cleanupOldRuntimeConfigDirs`, `cleanupOldSessionDirs`, `cleanupDeadWeight`) |
| `conversation-context.mjs` | Rolling per-conversation summary in `context/{conversationId}.json` under the app data dir (`recordPiCompletedTurn`, `buildContextSummary`, `persistConversationSeed`, `snapshotPiConversationContext`), used as a last-resort reseed |
| `active-queries.mjs` | Active-query registry (`getActiveQuery`, `setActiveQuery`, `deleteActiveQuery`, `safeCloseQuery`), per-conversation locks (`acquireConversationLock`) and the lock timer (`pauseLockTimer`, `resumeLockTimer`) |
| `interrupts.mjs` | `handleInterrupt`, `handleCancel`, `handleRewind` |
| `title-generator.mjs` | `generateTitle` via `runPiCompletion` |
| `task-prompt-generator.mjs` | `generateTaskPrompt` via `runPiCompletion` |
| `index.mjs` | Barrel with no importers. It re-exports `getCommandsEmitted` / `setCommandsEmitted` from `handler.mjs`, which does not export them, so importing the barrel would fail |
| `build-sandbox-and-env.mjs` | No production importer. Still the only file that assigns `CLAUDE_CONFIG_DIR` and `ORION_SESSION_SCOPED`. Deleting it requires updating the specs that reference it: `rg -l "build-sandbox-and-env" tests` |

`handler.mjs` also still exports `createEnvIsolationHook`, which has only a test caller; Pi env isolation is `createEnvIsolationMiddleware` above.

## Changing this safely

- `buildNeutralMcpCatalog` must run before `buildPostMcpContext` and `buildPermissionContext`: the permission closure captures `internalServerNames` and `externallyDefinedServerNames` by reference.
- Keep env isolation first in `composePiToolMiddleware`, so the `unset` prefix is in place before the permission layer and the tool body run.
- Never catch composition failures in `composePiToolMiddleware` and continue; the chain is the only carrier of env isolation and per-tool permission checks for Pi.

## Related docs

- [sidecar-overview.md](sidecar-overview.md): the query lifecycle from the Rust send to the terminal event
- [engine-module-map.md](engine-module-map.md): `runPiSession`, the live-session cache and the other engine modules
- [builtin-mcp-servers.md](builtin-mcp-servers.md): the MCP catalog `buildNeutralMcpCatalog` assembles
- [sdk-sandbox-and-permissions.md](sdk-sandbox-and-permissions.md): what the `canUseTool` closure decides
- [child-process-environment.md](child-process-environment.md): what the env-isolation middleware and the per-query files hand to Bash
- [billing-pipeline-invariants.md](billing-pipeline-invariants.md): the billing gate and Worker error codes
