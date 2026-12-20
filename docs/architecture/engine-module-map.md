> Last verified against code: **2026-11-11**.

# Sidecar engine module map

This doc maps `src-tauri/sidecar/engine/`: what each module owns, its main exports, and who imports it. It also documents the Pi live-session cache: what is cached, what the two fingerprints contain, what evicts an entry, and which callers always get a fresh session. Read it before you change anything under `engine/`. Neighbouring subjects live elsewhere: the query lifecycle above the engine in [sidecar-overview.md](sidecar-overview.md), the `@orion/pi-runtime` package and its adapters in [orion-pi-runtime.md](orion-pi-runtime.md), permission decisions and the sandbox flow in [sdk-sandbox-and-permissions.md](sdk-sandbox-and-permissions.md), the JSONL-versus-SQLite storage laws in [conversation-storage.md](conversation-storage.md), and MCP OAuth ownership in [mcp-oauth-singleton-ownership.md](mcp-oauth-singleton-ownership.md).

## Listing the tree

The module set drifts. Regenerate the inventory instead of trusting a count:

```bash
find src-tauri/sidecar/engine -name '*.mjs' -type f | sort      # runtime modules
ls src-tauri/sidecar/engine/pi-sandbox src-tauri/sidecar/engine/mcp-oauth
rg -l 'pi-session-host\.mjs' src-tauri/sidecar                  # files that name one module
```

The `rg -l` line also matches files that only mention the module in a comment. Open each hit and confirm a static `from "./…"` import or a dynamic `import("./…")` before you treat it as a caller.

Many modules have a sibling `.d.mts` file (`find src-tauri/sidecar/engine -name '*.d.mts'`). These are test-only type shims that give every export an `any` type. `scripts/generate-sidecar-dts.mjs` rewrites the shims that already exist; it never creates one. Regenerate with `npm run generate:sidecar-dts` after you change the exports of a shimmed module (`npm run generate:sidecar-dts:check` compares without writing). To shim a new module, create an empty `<name>.d.mts` beside it first, then regenerate. Runtime code never loads them.

## Entry points into the engine

Every Pi turn enters through `engine/pi-session-host.mjs`. It has two public session functions.

| Function | Purpose | Callers (entrypoint value) |
| --- | --- | --- |
| `runPiSession(input)` | Full agent turn: tools, package, hooks, cache decision | `query/run-pi-engine.mjs::runPiEngine` (`chat`), `cron/executor.mjs` (`cron`), `autopilot/dispatcher.mjs` (`autopilot`), `ccw/services/ccw-subquery.mjs` (`ccw`), `engine/pi-subagent-runner.mjs` (`subagent`) |
| `runPiCompletion(input)` | Utility completion: no tools, no middleware, no hook extension, `runtimePackage: null`, no `conversationId` | `query/title-generator.mjs`, `query/task-prompt-generator.mjs`, `hooks/trusted-evaluator-service.mjs`, `cron/memory-distillation.mjs`, `cron/dream-cycle.mjs` |

`runPiSession` requires `input.entrypoint` to be one of the values in `PI_SESSION_ENTRYPOINTS` (`chat`, `cron`, `autopilot`, `subagent`, `ccw`). A missing or unknown value throws `PiPackageContextError` before the lock is taken or any session is built. `runPiCompletion` calls `piAgentQuery` in `engine/pi-session.mjs` directly, so it never reaches the task-run machinery in `engine/pi-query-lifecycle.mjs`.

Model routing happens before the host. `routeModel(model)` in `engine/model-router.mjs` delegates to `resolvePiModelRoute` in `engine/pi-model-resolver.mjs` and always returns an `engine: 'pi'` descriptor or throws `PiModelRouteError` (`PI_MODEL_ROUTE_INVALID`). Callers: `query/build-query-context.mjs`, `cron/executor.mjs`, `cron/context.mjs`, `cron/memory-distillation.mjs`, `autopilot/dispatcher.mjs`, `ccw/services/ccw-subquery.mjs`. Model and provider changes are covered in [adding-a-model.md](../development/adding-a-model.md).

## Turn sequence in `runPiSession`

1. `assertTrustedRunPolicyContext(runPolicyContext)` runs first, before model resolution, tool creation or any cache read.
2. The host records the tool, package and hook profiles (`standard` or `none`) on the context; they become fingerprint inputs.
3. It checks the entrypoint and the conversation-id namespace. `cron` and `autopilot` require a `cron_` or `autopilot_` prefix. `subagent` requires a `subagent_` prefix and `sessionType: 'subagent'`. Any other entrypoint must not use those prefixes, and `sessionType: 'subagent'` is refused on any entrypoint other than `subagent`. A violation throws `PiPackageContextError`.
4. If `input.abortSignal` is already aborted, it returns a cancelled result (`cancelled: true`, `piStopReason: 'aborted'`, zero tokens) without building anything.
5. It takes the per-conversation lock `pi:<conversationId>` through `acquireConversationLock` (`query/active-queries.mjs`). Every entrypoint takes this lock, so two entrypoints on the same id serialize.
6. On `chat` turns, when `ORION_APP_DATA_DIR` is set and `ORION_PROCESS_GENERATION` is a positive integer, it calls `consumePiProjectSwitchPreparedReceipt`. A `seed` receipt supplies a seed payload. A `seed` or `resume` receipt sets the adopted runtime session id, which the cached path must then match (reuse check 5 below). See [conversation-storage.md](conversation-storage.md) for that machinery.
7. Non-subagent turns wait for any pending construction on the same id (`getOrWaitForSession`), then try `runPiEngineCached`. A hit returns there.
8. On a miss, it calls `markSessionCreating`, runs `runPiEngineFresh`, then resolves or rejects the pending entry and clears it with `clearPendingCreation`. Subagent turns go straight to `runPiEngineFresh` and never touch the cache module.
9. The `finally` block removes the abort listener, releases the media-credentials getter and the lock, and releases lifecycle handlers (`releasePiHostLifecycleHandlers`) for every non-cacheable session, and for a cacheable session that never reached the cache.

## The Pi live-session cache

### What is cached

`engine/pi-live-session-cache.mjs` holds a module-level `Map` keyed by the Pi conversation id (`ctx.options.conversationId || ctx.id`). The map lives in the memory of one sidecar process. Rust runs a sidecar per conversation (`SidecarRegistry` in `src-tauri/src/sidecar/registry/mod.rs`), so an entry never outlives the process that holds it. Each entry is `{ session, metadata, manager }`:

- `session` is the live Pi `AgentSession`.
- `manager` is the session-scoped `ExternalMcpManager`, or `null`. The fresh path hands it over with `attachManager`. The fresh turn still runs `mcpManager.closeAll()` in its `finally`; the cached turn re-syncs the retained object with `updateServerDefs` before dispatch.
- `metadata` is written by `pi-session.mjs` through the host's `noteFreshSession` hook: provider, modelId, runtimeSessionId, wants1M, timestamps, agentSlug, accessMode, securityProfileRevision, securityFingerprint, runPolicyIdentity, the turn binding, and the tool-registration contract (`toolRegistration`). The host adds `authorityFingerprint`, `executionFingerprint` and the secret-free `fingerprintComponents` map. `noteModelSwitch` adds a diagnostic `liveModel` that the fingerprint match never reads.

`engine/pi-session-host.mjs` is the only production module allowed to import the cache. `tests/unit/sidecar/engine/pi-live-session-cache-ownership.spec.ts` enforces this by scanning imports. Other modules evict through the host exports `evictPiSession`, `removeAllPiSessions` and `evictPiSessionForProjectSwitchArchive`.

### Which sessions are cacheable

`isHostCacheableSession(ctx)` returns false for `sessionType` `cron`, `utility` and `subagent`. Those sessions get `cacheHooks: null`, so `pi-session.mjs` disposes them at query end.

| Caller | sessionType | Cached |
| --- | --- | --- |
| `query/run-pi-engine.mjs` (`chat`) | from the query options | Yes, unless the type is one of the three above |
| `cron/executor.mjs` | `cron` | No |
| `autopilot/dispatcher.mjs` | `cron` | No |
| `ccw/services/ccw-subquery.mjs` | `utility` | No |
| `engine/pi-subagent-runner.mjs` | `subagent` | No; the cache is never read either, and the session home is in-memory |
| `runPiCompletion` callers | `utility` | No; no `conversationId` is passed |

### The two fingerprints

`engine/pi-session-fingerprint.mjs` is a pure module (crypto only). Reuse requires an exact match of both fingerprints. `computePiSessionFingerprints(ctx, perms)` in the host builds both.

Authority fingerprint (`buildAuthorityFingerprint`): `policyIdentity`, `accessMode`, `workspaceRoot`, `projectPath`, `executionCwd`, `securityProfileRevision`, `activeRulesDigest` (a digest of each active rule's `toolKey`, `decision`, `scopeKind`, `projectPath`) and `userAvailable`. The run-policy values come from the trusted RunPolicyContext; the access values come from `buildPiAccessProfile` in `engine/pi-access-profile.mjs`.

Execution fingerprint (`buildExecutionFingerprint`), with inputs built by `computePiExecutionComponents` in the host:

| Component | Source |
| --- | --- |
| `provider`, `modelId`, `wants1M` | `ctx.route` |
| `orionModelId` | `ctx.options.model`, else `provider/modelId` |
| `transportMode`, `accountIdentity` | `derivePiTransportDescriptor` (table below) |
| `reasoning` | `mapEffortToReasoningLevel(effort)`: `low`, `medium`, `high` map to themselves, `max` maps to `xhigh`, anything else to `medium` |
| `outputLimit` | always `null` today |
| `agentSlug` | `ctx.options.agentSlug` |
| `systemPromptDigest` | SHA-256 of the system prompt assembled with an empty custom-tool list and no cross-engine context, plus one context file from the execution cwd (`CLAUDE.md`, else `AGENTS.md`) and, when the vault root differs from the cwd, one from the vault root (`AGENTS.md`, else `CLAUDE.md`). A string `systemPromptOverride` is hashed instead; a function override is called and its output hashed. Every cached turn re-assembles the prompt to compute this |
| `packageManifestDigest` | contents of `generated/manifest.sha256` resolved from the parent of the engine directory (`src-tauri/sidecar/generated/` in the source tree), read once per process; `null` when the file is absent. `npm run stage:pi-runtime` writes its manifest to `src-tauri/sidecar/orion-pi-runtime/generated/`, a different directory |
| `toolProfile`, `packageProfile`, `hookProfile` | host profiles, default `standard` |
| `toolSurfaceDigest` | `computePiToolSurfaceDigest`: hash of the registration contract version, the `PI_TOOL_SURFACE_EPOCH` constant and the tool/package profiles |
| `mcpSurfaceDigest` | `ctx.mcpSurfaceDigest`, the neutral MCP catalog's `surfaceDigest` |
| `capabilityProfile` | object with keys `codeExecutionMode`, `fileEditMode`, `modelSwitchMode` (from the `code_execution_mode`, `file_edit_mode`, `model_switch_mode` capability settings), `piSandbox` (normalized `pi_sandbox`), `commandPrefixBypass` (sorted CLI bypass slugs), `deniedCommandPrefixes` (sorted), `memoryBridgeAvailable` |

`derivePiTransportDescriptor(provider, env)` never reads key material into identity:

| Condition | `transportMode` | `accountIdentity` |
| --- | --- | --- |
| `orion-anthropic` with `ANTHROPIC_BASE_URL` and `ANTHROPIC_AUTH_TOKEN` set | `credits` | device id (`ORION_DEVICE_ID`, else `DEVICE_ID`) |
| `orion-anthropic` with `ANTHROPIC_API_KEY` set | `byok` | `null` |
| `orion-anthropic` otherwise | `unconfigured` | `null` |
| `anthropic` or `openai-codex` | `oauth-subscription` | `null` |
| provider is BYOK (`isPiProviderByok` in `src-tauri/sidecar/usage-reporter.mjs`) | `byok` | `null` |
| provider is proxied (`isPiProviderProxied` in `engine/pi-proxy-config.mjs`) | `pooled-proxy` | `getPiProxyIdentity` device id, else the device id |
| anything else | `env-key` | `null` |

Canonicalization is strict. Object keys and arrays are sorted. `undefined`, functions, symbols, non-finite numbers, duplicate array entries and any string starting with `sk-` or `Bearer ` throw `PiFingerprintInputError` (`PI_FINGERPRINT_INPUT_INVALID`). `buildExecutionFingerprint` also throws on a missing or unknown component key (`EXECUTION_COMPONENT_KEYS`). The host runs capability settings through `normalizeCapabilityValue` first, so duplicated user settings degrade to a normalized value instead of failing every query.

### Reuse checks, in order

Before any check, `runPiEngineCached` calls `requirePiRunPolicyContext`. It throws `PiPackageContextError` (the turn fails; it does not fall back to a fresh session) when the permission context is not the same object as the query's RunPolicyContext, when `perms.boundCanUseTool` is missing, or when `ctx.effectiveCwd` differs from the context's `executionCwd`.

`runPiEngineCached` returns `null` (fresh path) at the first failing check. For checks 2 to 5 the reason is stored on `ctx.hostCacheInvalidation` and reaches the trace context as `cacheInvalidationReason`.

1. `getSession` revalidates the stored tool registration against the live session. A mismatch evicts with reason `tool_surface_mismatch`. This happens inside the cache module, so the reason is logged by the cache but not written to `ctx.hostCacheInvalidation`; the turn looks like a plain miss.
2. The cached turn binding must be a branded binding (`engine/pi-turn-binding.mjs`) whose policy identity equals `metadata.runPolicyIdentity`. Otherwise: `turn_binding_missing`.
3. Both stored fingerprints must exist. Otherwise: `fingerprint_missing`.
4. Both fingerprints must match. Otherwise the reason is the first differing component named by `diffFingerprintComponents`, for example `authority:projectPath` or `execution:capabilityProfile.memoryBridgeAvailable`, or `fingerprint_mismatch` when no component differs.
5. When a project-switch receipt pinned a runtime session id, the cached `runtimeSessionId` must equal it. Otherwise: `runtime_session_id_missing` or `runtime_session_id_mismatch`.

On a miss after step 2, the old binding is poisoned (activated and never released), so its retained tool closures can never run again. On a hit, attachments are checked first (`resolvePiAttachments`): an attachment the model cannot read emits an `ATTACHMENT_UNSUPPORTED` error event and the turn returns without dispatch, keeping the cached entry. Otherwise the host refreshes the binding with the current turn's emit, `canUseTool`, memory bridge and paths, activates it for the duration of the turn, and dispatches `runPiAgentQuery` with `existingSession` and `isContinue: true`.

### What evicts an entry

| Trigger | Path | Reason logged |
| --- | --- | --- |
| Reuse check fails | `runPiEngineCached` | the reason from the list above |
| A reused turn throws | `pi-session.mjs` calls `cacheHooks.evictOnError` | `error` |
| A fresh session is stored over an old one | `setCachedSession` | `replaced` |
| Idle for more than 30 minutes | `cleanupIdle`, run every 5 minutes on an unref'd interval | logged as `Cleaned up idle session` |
| `credentials_apply` command (handled in `sdk-runner.mjs` and `cron/cron-service.mjs`; the bot host's spelling is `credentialsApply`). No Rust code sends either today ([sidecar-command-reference.md](sidecar-command-reference.md)) | `applyCredentialHotswap` in `engine/pi-model-registry.mjs` sets or deletes the env var, resets the model registry, then calls `removeAllPiSessions` through a dynamic import without awaiting it | `credential_hotswap` |
| Sidecar stdin closes | the `close` handler in `sdk-runner.mjs` calls `removeAllPiSessions` | `shutdown` |
| Conversation delete | `deleteSession` in `engine/pi-session-manager.mjs` calls `evictPiSession` | `conversation_deleted` |
| Single-source lineage clone or seed | `sessions/pi-lineage-bridge.mjs` calls `evictPiSession` on the source conversation (its `evictSource` dependency), while holding the `pi:` locks through `withPiConversationLocks` on the prepare path | `lineage_prepare`, `lineage_seed` |
| Project-switch archive | `evictPiSessionForProjectSwitchArchive` from `engine/pi-project-switch-state.mjs` | awaited disposal; failure throws `PiArchiveEvictionError` (`PI_ARCHIVE_EVICTION_FAILED`) |

`deleteSession` is only called from `cleanup-conversation.mjs`, which runs on the `cleanup_conversation` stdin command. Rust has no sender for that command. `delete_conversation` (`src-tauri/src/commands/conversation/crud.rs`) first kills the conversation's sidecar through `sidecar_registry.kill`, so the cached session goes with the process, then removes the files itself (`cleanup_conversation_files`). The project-switch archive is reached only through the `archivePiProjectSwitch` command, which Rust builds only in a test. A real project switch changes `projectPath` and `executionCwd`, so the authority fingerprint evicts the entry on the next turn.

Every eviction except the project-switch archive disposes the session and calls `manager.closeAll()` on the retained manager without awaiting it. Errors in either are swallowed. The archive path awaits both and keeps a failed component for a retry on the next call. `removeAll` (behind `removeAllPiSessions`, so both shutdown and credential hot-swap) also tombstones in-flight constructions, so a construction that finishes afterwards cannot publish into the cache (`PI_SESSION_CREATION_INVALIDATED`).

Per-conversation lifecycle handlers (the `onTerminal` registry in `engine/pi-host-services.mjs`) are released by `evictPiSession`, `evictOnError`, `removeAllPiSessions`, `evictPiSessionForProjectSwitchArchive` and the settle step of `runPiSession`. The reuse-check misses in `runPiEngineCached`, the `replaced` overwrite in `setCachedSession` and the idle sweep call the cache's own removal directly and do not release them.

### Log lines

| Line prefix | Meaning |
| --- | --- |
| `[pi-agent] Reusing cached session for` | cache hit |
| `[pi-agent] Session identity drift (` | fingerprint mismatch, with the reason |
| `[pi-agent] Cached turn binding is unavailable` | binding check failed |
| `[pi-session] Cached session for conversationId=` | a fresh session was stored |
| `[pi-live-session-cache] Removed session:` | eviction, with the reason |
| `[pi-session-host] Removing all cached Pi sessions (` | `removeAllPiSessions`, with the reason (`shutdown`, `credential_hotswap`) |
| `[pi-session-host:evict]` | an eviction was skipped because the host import failed |

## Module inventory

Callers below are production importers inside `src-tauri/sidecar/`. Re-run the `rg -l` command above for any module before you rely on its row.

### Session host, session and cache

| Module | Responsibility | Main exports | Callers |
| --- | --- | --- | --- |
| `pi-session-host.mjs` | Single construction path for Pi sessions: authority check, entrypoint rules, lock, cached-versus-fresh decision, fingerprints, eviction API | `runPiSession`, `runPiCompletion`, `runPiEngineCached`, `runPiEngineFresh`, `computePiSessionFingerprints`, `derivePiTransportDescriptor`, `evictPiSession`, `removeAllPiSessions`, `withPiConversationLocks` | `query/run-pi-engine.mjs`, `cron/*`, `autopilot/dispatcher.mjs`, `ccw/services/ccw-subquery.mjs`, `hooks/trusted-evaluator-service.mjs`, `query/title-generator.mjs`, `query/task-prompt-generator.mjs`, `sessions/pi-lineage-bridge.mjs`, `sdk-runner.mjs`, `pi-subagent-runner.mjs`, `pi-session-manager.mjs`, `pi-model-registry.mjs`, `pi-project-switch-state.mjs` |
| `pi-live-session-cache.mjs` | In-memory live-session map, pending-construction guard, idle sweep | `getSession`, `cacheSession`, `attachManager`, `removeSession`, `removeAll`, `markSessionCreating`, `getOrWaitForSession` | `pi-session-host.mjs` only |
| `pi-session-fingerprint.mjs` | Authority and execution fingerprints, canonicalization, component diff | `buildAuthorityFingerprint`, `buildExecutionFingerprint`, `diffFingerprintComponents`, `mapEffortToReasoningLevel` | `pi-session-host.mjs`, `pi-session-utils.mjs` |
| `pi-turn-binding.mjs` | Branded per-turn delegate set (emit, `canUseTool`, memory, paths) that a cached session's tools call through; refresh refuses a policy-identity change | `createPiTurnBinding`, `refreshPiTurnBinding`, `activatePiTurnBinding` | `pi-session-host.mjs` |
| `pi-query-lifecycle.mjs` | Turn loop around `piAgentQuery`: active-query registration, cancellation, title and balance hooks, task-run bookkeeping | `runPiAgentQuery` | `pi-session-host.mjs` |
| `pi-session.mjs` | Builds the Pi `AgentSession` (session manager, sandboxed tools, hooks, registration) and runs one turn | `piAgentQuery`, `detectSkillRead` | `pi-session-host.mjs`, `pi-query-lifecycle.mjs` |
| `pi-session-manager.mjs` | JSONL persistence under `{appData}/pi-sessions/{conversationId}/`: create, `continueRecent`, exact-runtime open, probes, delete | `createOrResumeSession`, `hasUsableSessionFiles`, `probePiSession`, `deleteSession`, `buildCrossEngineContext` | `pi-session.mjs`, `pi-session-host.mjs`, `pi-query-lifecycle.mjs`, `sessions/*`, `bot/session-manager.mjs`, `cleanup-conversation.mjs`, `pi-project-switch-state.mjs` |
| `pi-session-utils.mjs` | Small shared helpers kept out of `pi-session.mjs` | `mapEffortToThinking`, `ensureNullAgentDir`, `applySystemPromptOverride` | `pi-session.mjs`, `pi-subagent-runner.mjs` |
| `pi-tool-registration.mjs` | Tool registration contract: expected names, fingerprint, assertion against the live session | `preparePiToolRegistration`, `assertPiToolRegistration`, `PiToolSurfaceMismatchError` | `pi-session.mjs`, `pi-session-host.mjs`, `pi-live-session-cache.mjs` |
| `pi-errors.mjs` | Typed Pi error classes and stable codes | `PI_ERROR_CODES`, `PiSessionStaleError`, `PiPackageContextError`, `classifyErrorCode` | engine modules, `permissions/*`, `query/handle-engine-error.mjs` |
| `pi-events.mjs` | Pi-event-to-IPC translator with a per-request task-run text accumulator. The live stream translation is inline in `piAgentQuery` (`pi-session.mjs`), not here | `translatePiEvent`, `clearTaskRunAccumulator` | `pi-query-lifecycle.mjs` (imports `clearTaskRunAccumulator` only); `translatePiEvent` has no production caller and is only re-exported by `index.mjs` |
| `pi-tool-complete-side-effects.mjs` | PARA side effects after a tool completes | `runPiToolCompleteSideEffects` | `pi-session.mjs` |
| `pi-project-switch-state.mjs` | Crash-recoverable archive and consume state for project switches | `consumePiProjectSwitchPreparedReceipt`, `archivePiProjectSwitchPersistence` | `pi-session-host.mjs`, `pi-project-switch-control.mjs` |
| `pi-project-switch-control.mjs` | Builds the response event for the `archivePiProjectSwitch` command | `preparePiProjectSwitchArchivedEvent` | `sdk-runner.mjs` |

### Model routing, resolvers and transports

| Module | Responsibility | Main exports | Callers |
| --- | --- | --- | --- |
| `model-router.mjs` | Public routing entry; marks OpenAI Responses-API providers | `routeModel`, `isOpenAiResponsesModel`, `OPENAI_RESPONSES_API_PROVIDERS` | see Entry points; also `mcp-bridge.mjs`, `pi-session-host.mjs` |
| `pi-model-resolver.mjs` | Fail-closed model-string parsing: default model, `[1m]` strip and capability check, bare `claude-*` to `orion-anthropic` | `resolvePiModelRoute`, `PiModelRouteError` | `model-router.mjs`, `pi-errors.mjs`, `cron/*`, `hooks/trusted-evaluator-service.mjs`, `query/title-generator.mjs`, `query/task-prompt-generator.mjs` |
| `pi-model-registry.mjs` | Process-wide Pi `ModelRegistry`, the `orion-anthropic` provider, credential hot-swap | `getOrCreateModelRegistry`, `registerOrionAnthropicProvider`, `applyCredentialHotswap` | `pi-session.mjs`, `pi-tools.mjs`, `anthropic-oauth.mjs`, `codex-oauth.mjs`, `sdk-runner.mjs`, `cron/cron-service.mjs`, `bot/bot-service.mjs` |
| `pi-extra-models.mjs` | Model descriptors missing from the bundled pi-ai catalog | `EXTRA_PI_MODELS`, `resolveExtraPiModel` | `pi-session.mjs`, `pi-query-lifecycle.mjs` |
| `pi-providers.mjs` | Provider-to-env-var map | `PROVIDER_ENV_MAP` | `pi-auth.mjs`, `pi-model-registry.mjs` |
| `pi-auth.mjs` | Provider key detection from env | `getConfiguredProviders`, `hasProviderKey` | `index.mjs` only |
| `pi-proxy-config.mjs` | Pooled Worker proxy wiring from `ORION_PI_PROXY_PROVIDERS` | `isPiProviderProxied`, `getPiProxyIdentity`, `buildProxiedPiBaseUrl` | `pi-model-registry.mjs`, `pi-session-host.mjs`, `query/pi-billing-gate.mjs`, `usage-reporter.mjs` |
| `pi-provider-containment.mjs` | Fail-closed provider allowlist shared by every model-selection path | `assertPiProviderAllowed`, `PiProviderContainedError` | `pi-session.mjs`, `pi-subagent-runner.mjs`, `pi-tools.mjs`, `pi-errors.mjs` |
| `openrouter-guard.mjs` | Pins OpenRouter BYOK requests to a provider and disables silent fallback | `applyOpenRouterGuard`, `buildOpenRouterProviderField` | `pi-session.mjs` |
| `anthropic-oauth.mjs` | Claude subscription login through Pi's `AuthStorage` | `startAnthropicLogin`, `getAnthropicConnectionStatus`, `disconnectAnthropic` | `sdk-runner.mjs` |
| `codex-oauth.mjs` | ChatGPT (Codex) subscription login | `startCodexLogin`, `getCodexConnectionStatus`, `disconnectCodex` | `sdk-runner.mjs` |
| `codex-cli-import.mjs` | Reads the official Codex CLI auth file | `resolveCodexCliCredential`, `getCodexCliAuthPath` | `codex-oauth.mjs`, `pi-model-registry.mjs` |

Credential storage and the OAuth flows are covered in [credentials-and-auth.md](credentials-and-auth.md).

### Access profile, middleware and sandbox

| Module | Responsibility | Main exports | Callers |
| --- | --- | --- | --- |
| `pi-access-profile.mjs` | Pi view of the access contract (mode, user availability, security revision, fingerprint) | `buildPiAccessProfile`, `buildPiSecurityFingerprint` | `pi-session-host.mjs`, `pi-subagent-runner.mjs`, `cron/executor.mjs`, `permissions/background-policy.mjs`, `query/compose-pi-tool-middleware.mjs` |
| `pi-permission-middleware.mjs` | Wraps tool `execute()` with the permission check | `applyPermissionMiddleware`, `wrapWithPermission`, `classifyTool` | `query/compose-pi-tool-middleware.mjs` |
| `pi-hooks.mjs` | Tool middleware: env isolation, project detection, lifecycle | `createEnvIsolationMiddleware`, `createProjectDetectMiddleware`, `createLifecycleMiddleware`, `applyMiddleware` | `pi-session.mjs`, `pi-session-host.mjs`, `query/compose-pi-tool-middleware.mjs` |
| `pi-sandbox/index.mjs` | Builds the sandboxed file tools plus Bash in one call | `createSandboxedPiTools` (plus re-exports) | `pi-session.mjs`, `pi-subagent-runner.mjs`, `cron/context.mjs` |
| `pi-sandbox/fs-wrappers.mjs` | In-process path checks for Read/Write/Edit/Grep/Find/Ls | `createSandboxedFsTools` | `pi-sandbox/index.mjs` |
| `pi-sandbox/bash-wrapper.mjs` | Bash through the OS sandbox, or a prompt per command when unavailable | `createSandboxedBashTool`, `PiCommandCancelledError` | `pi-sandbox/index.mjs` |
| `pi-sandbox/canonical-path-policy.mjs` | Single path-containment seam (canonicalize, roots, grants) | `resolveCanonicalPath`, `assessPathAccess`, `findMatchingPathGrant` | `fs-wrappers.mjs`, `pi-permission-middleware.mjs`, `pi-tools.mjs`, `permissions/canUseTool.mjs` |
| `pi-sandbox/path-policy.mjs` | Pattern matching and symlink-walk checks | `assertSandboxPath`, `isAllowedRead`, `isAllowedWrite`, `SandboxViolationError` | `canonical-path-policy.mjs`, `mcp-bridge.mjs`, `permissions/*`, `config/secret-path-floor.mjs` |
| `pi-sandbox/policy-loader.mjs` | Merges capability settings with built-in defaults into a policy | `buildPolicy`, `toSandboxRuntimeConfig`, `credentialFloorAbsolutePaths` | `pi-sandbox/index.mjs`, `pi-session-host.mjs`, `ccw/cli/executor.mjs` |
| `pi-sandbox/known-folders.mjs` | Built-in roots: writable roots are the vault, OS temp and the existing Desktop/Documents/Downloads (XDG names on Linux); readable roots add `~/.config`, `~/.cache`, `~/.local` | `resolveBuiltInRoots`, `resolveKnownFolders` | `policy-loader.mjs` |
| `pi-sandbox/sandbox-runtime.mjs` | Wrapper over `@carderne/sandbox-runtime` | `initSandbox`, `wrapCommand`, `isSandboxAvailable` | `bash-wrapper.mjs`, `pi-sandbox/index.mjs`, `ccw/cli/executor.mjs` |
| `pi-sandbox/prompt-bridge.mjs` | Turns sandbox misses into synthetic `canUseTool` prompts | `createSandboxPromptBridge`, `createNoUserBridge` | `pi-sandbox/index.mjs` |
| `pi-sandbox/env-hardening.mjs` | Strips dangerous env vars from Bash env | `validateHostEnv`, `DANGEROUS_ENV_VARS` | `bash-wrapper.mjs`, `pi-sandbox/index.mjs` |

How these modules decide is the subject of [sdk-sandbox-and-permissions.md](sdk-sandbox-and-permissions.md).

### MCP services

| Module | Responsibility | Main exports | Callers |
| --- | --- | --- | --- |
| `mcp-bridge.mjs` | Converts Zod MCP tools to Pi tool definitions; builds the custom tool set (flatten or `mcp` proxy) | `buildPiCustomTools`, `bridgeMcpTools`, `bridgeExternalMcpTools`, `extractMcpToolDefs` | `pi-session-host.mjs`, `pi-host-services.mjs`, `pi-mcp-services.mjs`, `cron/context.mjs`, other engine MCP modules |
| `pi-mcp-services.mjs` | `listTools` / `callTool` over the neutral MCP catalog | `buildPiMcpServicesSurface`, `listTools`, `callTool` | `pi-host-services.mjs` |
| `pi-host-services.mjs` | Services surface handed to the runtime package adapters; per-session lifecycle handler registry | `buildPiHostServices`, `releasePiHostLifecycleHandlers` | `pi-session-host.mjs` |
| `external-mcp-manager.mjs` | Lazy connections to user-configured MCP servers | `ExternalMcpManager`, `filterServerToolDefs` | `pi-session-host.mjs`, `pi-tools.mjs`, `config/mcp-probe.mjs`, `sdk-runner.mjs` |
| `internal-mcp-manager.mjs` | Same interface over the internal servers, for the `mcp` proxy | `InternalMcpManager` | `mcp-bridge.mjs`, `pi-tools.mjs` |
| `combined-mcp-manager.mjs` | Facade that federates external and internal managers for the proxy | `CombinedMcpManager` | `mcp-bridge.mjs`, `pi-tools.mjs` |
| `mcp-runtime-exposure-snapshot.mjs` | Records how MCP tools are exposed for a run | `buildPiMcpExposureSnapshot`, `namespacedMcpToolName` | `mcp-bridge.mjs`, `pi-session-host.mjs` |
| `mcp-error-sanitize.mjs` | Flattens and redacts MCP error text | `sanitizeError`, `redactCredentials` | `external-mcp-manager.mjs`, `config/mcp-probe.mjs` |
| `osv-malware-check.mjs` | OSV `MAL-*` lookup before spawning `npx`/`uvx` stdio servers | `checkPackageForMalware` | `external-mcp-manager.mjs` |
| `stdio-safe-env.mjs` | Filtered env for stdio MCP subprocesses | `buildSafeStdioEnv` | `external-mcp-manager.mjs` |
| `mcp-oauth/index.mjs` | Barrel for the OAuth modules | `getOAuthSingleton` and re-exports | `pi-session-host.mjs`, `sdk-runner.mjs` |
| `mcp-oauth/oauth-singleton.mjs` | Process-scoped OAuth owner | `OAuthSingleton`, `getOAuthSingleton` | `external-mcp-manager.mjs`, `mcp-oauth/index.mjs` |
| `mcp-oauth/orion-oauth-provider.mjs` | MCP SDK `OAuthClientProvider` bridge to vault storage | `OrionOAuthProvider` | `external-mcp-manager.mjs`, OAuth modules |
| `mcp-oauth/callback-server.mjs` | Shared OAuth redirect listener | `CallbackServer`, `OAUTH_CALLBACK_PORT` | OAuth modules |
| `mcp-oauth/token-storage.mjs` | Vault-scoped token files | `TokenStorage` | OAuth modules |
| `mcp-oauth/status-snapshot.mjs` | Per-server OAuth status for Settings | `collectOAuthStatuses` | `sdk-runner.mjs` |
| `mcp-oauth/claude-header-injection.mjs` | Token helpers for HTTP MCP defs; only `detectBrokenOAuth` has a production caller | `detectBrokenOAuth`, `injectOAuthHeaders`, `getValidAccessToken` | `query/neutral-mcp-catalog.mjs` |

Server inventory: [builtin-mcp-servers.md](builtin-mcp-servers.md). Config loading: [mcp-config-pipeline.md](mcp-config-pipeline.md). OAuth ownership rules: [mcp-oauth-singleton-ownership.md](mcp-oauth-singleton-ownership.md).

### Runtime package, resource loader and prompt

| Module | Responsibility | Main exports | Callers |
| --- | --- | --- | --- |
| `orion-runtime-package.mjs` | Hermetic `DefaultResourceLoader` for `src-tauri/sidecar/orion-pi-runtime/`; serialized package load | `buildOrionRuntimeLoader`, `loadOrionRuntimePackage`, `createOrionRuntimeSettingsManager`, `resolveHermeticAgentDir` | `pi-session-host.mjs` |
| `pi-skills-budget.mjs` | Caps injected skill text (`MAX_SKILLS_RAW_CHARS`) | `createSkillsBudgetFilter` | `orion-runtime-package.mjs`, `pi-session.mjs` |
| `pi-system-prompt.mjs` | Assembles Orion's system prompt | `buildOrionSystemPrompt`, `buildAutoMemorySection` | `pi-session-host.mjs`, `cron/context.mjs`, `autopilot/dispatcher.mjs` |
| `pi-hook-adapter.mjs` | Pi extension that runs the command hooks from `prompts/settings.json` | `createOrionHookExtension`, `loadHooksConfig` | `pi-session.mjs`, `pi-session-host.mjs`, `orion-pi-runtime/extensions/orion-runtime.mjs` |
| `pi-prompt-adapter.mjs` | Strips Claude-specific patterns from agent bodies for child sessions | `adaptPromptForPi`, `stripClaudePatterns` | `pi-subagent-runner.mjs` |

`buildOrionRuntimeLoader` uses one in-memory `SettingsManager` with `projectTrusted: false`, a hermetic agent dir (`{ORION_APP_DATA_DIR}/pi-null-agent`, else `{tmpdir}/orion-pi-null`), `noContextFiles: true`, `noThemes: true`, and a skill filter that keeps only skills under the package root or the explicit `additionalSkillPaths`. `loadOrionRuntimePackage` chains every load on a module-level promise so concurrent constructions cannot see each other's runtime context. The package itself is covered in [orion-pi-runtime.md](orion-pi-runtime.md); isolation in [orion-isolation-architecture.md](orion-isolation-architecture.md); hooks in [hooks.md](hooks.md).

### Tools, agents and subagents

| Module | Responsibility | Main exports | Callers |
| --- | --- | --- | --- |
| `pi-tools.mjs` | Orion custom tools (`spawn_subagent`, `ask_user_question` and others) and the `mcp` proxy tool | `createOrionTools`, `createSpawnSubagentTool`, `createAskUserQuestionTool` | `mcp-bridge.mjs`, `tool-manifest.mjs`, `index.mjs` |
| `pi-child-tool-policy.mjs` | Tools a child session may not have | `UNSAFE_FOR_CHILDREN`, `filterChildSafeTools`, `populateChildToolset` | `pi-tools.mjs`, `pi-subagent-runner.mjs`, `pi-session-host.mjs` |
| `pi-subagent-runner.mjs` | Runs a named agent as a child turn through `runPiSession` (`subagent`), with model fallback and a depth guard | `runSubagent`, `checkSubagentDepth`, `buildModelCandidates` | `pi-tools.mjs`, `pi-chain-executor.mjs`, `pi-parallel-executor.mjs` |
| `pi-chain-executor.mjs` | Sequential agent chain with a shared chain dir | `executeChain` | `pi-tools.mjs` |
| `pi-parallel-executor.mjs` | Bounded parallel fan-out (`MAX_CONCURRENCY` is 4) | `executeParallel`, `mapConcurrent` | `pi-tools.mjs` |
| `pi-agent-loader.mjs` | Agent catalog scan for dispatch and `agents_list` | `loadAgentCatalog`, `getAgentDefForSubagent`, `clearAgentCache` | `pi-session-host.mjs`, `pi-subagent-runner.mjs`, `pi-tools.mjs`, `pi-host-services.mjs`, `sdk-runner.mjs` |
| `agent-model.mjs` | Reads a `model` field from agent frontmatter | `resolveAgentsDir`, `getAgentModel` | `pi-agent-loader.mjs` (`resolveAgentsDir` only), `index.mjs` |
| `resolve-agent-tools.mjs` | Maps agent tool names to Pi tool names | `resolveAgentTools`, `CLAUDE_TO_PI_TOOLS` | `pi-subagent-runner.mjs` |

Agent folders and the two loaders are covered in [agents-as-first-class-entities.md](agents-as-first-class-entities.md).

### Modules outside the Pi turn

| Module | Responsibility | Callers |
| --- | --- | --- |
| `index.mjs` | Barrel re-export of a subset of engine modules | none; nothing imports it |
| `tool-manifest.mjs` | Passive reflection of the tool surface (`buildToolManifest`) | `tests/unit/sidecar/tool-surface-snapshot.spec.ts`, `scripts/generate-tool-surface-drift.mjs` |
| `event-normalizer.mjs` | Maps CCW CLI output units to IPC event payloads (`normalizeCliUnit`) | `ccw/cli/executor.mjs` |
| `transaction-id.mjs` | Transaction ids for cross-CLI tracing | `query/build-query-context.mjs`, `query/handler.mjs` |

## Changing the engine safely

- **Cache access.** Import `pi-live-session-cache.mjs` only from `pi-session-host.mjs`. Any other importer fails `pi-live-session-cache-ownership.spec.ts`. Evict through the host exports.
- **Transport access.** `tests/unit/sidecar/engine/pi-transport-ownership.spec.ts` restricts who may import `pi-session.mjs` and `runPiAgentQuery`, and freezes the set of raw `completeSimple(` / `streamSimple(` call sites. Route new work through `runPiSession` or `runPiCompletion`.
- **New construction input.** If a setting changes how a session is built, add it to `EXECUTION_COMPONENT_KEYS` and to `computePiExecutionComponents` together. One without the other makes `buildExecutionFingerprint` throw on every Pi turn. Leaving it out of both lets a cached session keep running with the old value.
- **Secrets in identity.** Never feed key material into a fingerprint. A string starting with `sk-` or `Bearer ` throws. Transport identity is the mode plus a non-secret device id.
- **Tool surface changes.** Changing `PI_TOOL_SURFACE_EPOCH` or `PI_TOOL_REGISTRATION_CONTRACT_VERSION` changes `toolSurfaceDigest`, so every cached session is rebuilt on its next turn.
- **New entrypoint.** Add it to `PI_SESSION_ENTRYPOINTS` and decide its conversation-id namespace and `sessionType`. A background entrypoint must use a non-cacheable `sessionType`, or its sessions will be cached and keep lifecycle handlers.
- **Exports.** After changing the exports of a module that has a `.d.mts` shim, run `npm run generate:sidecar-dts` so tests see the new surface.
- **Tests.** Engine specs live in `tests/unit/sidecar/engine/`; the cache and fingerprint behaviour is covered by `pi-session-host.spec.ts`, `pi-session-host-cache-integration.spec.ts`, `pi-session-fingerprint.spec.ts`, `pi-live-session-cache.spec.ts`, `pi-session-reuse.spec.ts` and `credential-hotswap.spec.ts`.

## Key files

| Path | Owns |
| --- | --- |
| `src-tauri/sidecar/engine/pi-session-host.mjs` | Session entry points, cache decision, fingerprint inputs, eviction API |
| `src-tauri/sidecar/engine/pi-live-session-cache.mjs` | Live-session map, pending constructions, idle sweep |
| `src-tauri/sidecar/engine/pi-session-fingerprint.mjs` | Fingerprint construction and canonicalization |
| `src-tauri/sidecar/engine/pi-session.mjs` | `AgentSession` construction and one turn |
| `src-tauri/sidecar/engine/pi-query-lifecycle.mjs` | Turn lifecycle around `piAgentQuery` |
| `src-tauri/sidecar/engine/pi-session-manager.mjs` | JSONL session persistence |
| `src-tauri/sidecar/engine/model-router.mjs` | Model routing entry |
| `src-tauri/sidecar/engine/orion-runtime-package.mjs` | Hermetic package loader |
| `src-tauri/sidecar/engine/mcp-bridge.mjs` | Pi custom tool set from MCP definitions |
| `src-tauri/sidecar/engine/pi-sandbox/index.mjs` | Sandboxed Pi tool set |
| `src-tauri/sidecar/query/run-pi-engine.mjs` | Chat adapter into `runPiSession` |
| `tests/unit/sidecar/engine/pi-live-session-cache-ownership.spec.ts` | Cache import gate |
| `tests/unit/sidecar/engine/pi-transport-ownership.spec.ts` | Transport import gates |

## Related docs

- [sidecar-overview.md](sidecar-overview.md) — query lifecycle above the engine
- [orion-pi-runtime.md](orion-pi-runtime.md) — the runtime package and adapters
- [sessions-runtime.md](sessions-runtime.md) — lineage and legacy-session bridges
- [conversation-storage.md](conversation-storage.md) — JSONL and SQLite laws, project-switch machinery
- [query-helper-inventory.md](query-helper-inventory.md) — the `query/` helpers that call into the engine
- [sdk-sandbox-and-permissions.md](sdk-sandbox-and-permissions.md) — access modes, permission decisions, sandbox flow
- [builtin-mcp-servers.md](builtin-mcp-servers.md) — the MCP servers the bridge exposes
- [../development/adding-a-model.md](../development/adding-a-model.md) — model and provider changes
