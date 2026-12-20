> Last verified against code: **2026-11-11**.

# The orion-pi-runtime package

This doc covers `src-tauri/sidecar/orion-pi-runtime/`, the private Pi package through which Orion registers its tools and hooks on a Pi session, and the system prompt the host hands to Pi alongside it. Read it before you add or change an adapter, a host service, or a `prompts/system/` file. The loader's isolation guarantees are in [orion-isolation-architecture.md](orion-isolation-architecture.md). The rules for keeping prompt text true to code are in [prompt-source-parity.md](prompt-source-parity.md). The tool groups the adapters register are in [builtin-mcp-servers.md](builtin-mcp-servers.md). The query path that reaches the package is in [sidecar-overview.md](sidecar-overview.md) and [engine-module-map.md](engine-module-map.md). The hook commands the package installs are in [hooks.md](hooks.md).

## What the package is

`orion-pi-runtime/package.json` declares a Pi package named `@orion/pi-runtime`:

| Key | Value | Effect |
| --- | --- | --- |
| `private` | `true` | Never published. |
| `keywords` | `["pi-package"]` | Marks it as a Pi package. |
| `pi.extensions` | `["./extensions/orion-runtime.mjs"]` | The one extension Pi loads from it. |
| `pi.skills` | `["./generated/skills"]` | Skills staged from `prompts/skills/`. |
| `peerDependencies` | `@earendil-works/pi-ai`, `@earendil-works/pi-coding-agent`, `typebox` | Resolved from the sidecar's own `node_modules`. |
| `orionRuntime` | `schemaVersion`, `piAiVersion`, `piCodingAgentVersion` | Pins checked by the contract canary against `src-tauri/sidecar/package.json`. |

It is a separate package because the host loads Pi resources through a hermetic `DefaultResourceLoader` whose only package entry is this folder (`createOrionRuntimeSettingsManager` in `engine/orion-runtime-package.mjs` sets `packages: [packageRoot]`). In package mode the MCP-group tools, `spawn_subagent`, `ask_user_question` and the Orion hooks enter the session through Pi's own extension channel. The host-registered residue tools do not: `runPiEngineFresh` passes them to `runPiAgentQuery` as `customTools`. The package holds no product logic: every adapter calls a host service passed in at load time.

### Files

| Path | Role |
| --- | --- |
| `orion-pi-runtime/package.json` | Pi package manifest (above). |
| `orion-pi-runtime/extensions/orion-runtime.mjs` | Extension entry point. Default export `orionRuntimeExtension(pi)`. |
| `orion-pi-runtime/runtime-context.mjs` | `withOrionRuntimeContext(context, fn)` and `requireOrionRuntimeContext()`. |
| `orion-pi-runtime/adapters/adapter-registry.mjs` | The fixed adapter list, `registerOrionAdapters`, `createMcpProxyTool`, `normalizeToolDefList`, `SOURCE_PACKAGE`. |
| `orion-pi-runtime/adapters/*.mjs` | One file per adapter, next to `adapter-registry.mjs`. List them with `ls src-tauri/sidecar/orion-pi-runtime/adapters/`. |
| `orion-pi-runtime/*.d.mts`, `adapters/*.d.mts` | Test-only type shims written by `scripts/generate-sidecar-dts.mjs`. Do not edit. |
| `orion-pi-runtime/generated/` | Staged payload. Git-ignored; produced by `npm run stage:pi-runtime`. |

## Load sequence

The host loads the package once per fresh session construction. A cache hit in `runPiEngineCached` (`engine/pi-session-host.mjs`) reuses the live session and does not load it again.

1. `runPiSession` (`engine/pi-session-host.mjs`) records `toolProfile`, `packageProfile` and `hookProfile` on the context. Package mode is on when `packageProfile` is `"standard"` and `toolProfile` is not `"none"`.
2. In package mode, `buildPiCustomTools` (`engine/mcp-bridge.mjs`) runs with `packageMode: true`. It returns only the host-registered residue tools in `tools`, and returns the gate-filtered MCP groups as `packageSurface` plus the real `spawn_subagent` and `ask_user_question` definitions as `adapterDelegates`.
3. `buildPiHostServices` (`engine/pi-host-services.mjs`) wraps those into the services object the adapters call.
4. The host assembles the system prompt (see [System prompt assembly on Pi](#system-prompt-assembly-on-pi)).
5. `buildOrionRuntimeLoader` (`engine/orion-runtime-package.mjs`) builds the hermetic loader with `systemPromptOverride` returning that prompt and `agentsFilesOverride` returning the context files.
6. `loadOrionRuntimePackage(loader, context)` binds a frozen runtime context and calls `loader.reload()`. The context carries `hooksConfig`, `hookOptions`, `services`, and two empty arrays: `registrationReceipt` and `registeredToolDefs`.
7. Pi imports `extensions/orion-runtime.mjs`. It reads the context with `requireOrionRuntimeContext()`, calls `registerOrionAdapters`, then installs the hook extension with `createOrionHookExtension(hooksConfig, hookOptions)(pi)` from `engine/pi-hook-adapter.mjs`.
8. The host stores `{ loader, settingsManager, extensionToolDefs, registrationReceipt }` as `runtimePackage` and passes it to `runPiAgentQuery`.
9. `piAgentQuery` (`engine/pi-session.mjs`) uses `runtimePackage.loader` instead of building its own loader and hook factory, passes `runtimePackage.settingsManager` to `createAgentSession`, and adds the `extensionToolDefs` names to the session's `tools` allowlist through `extendPreparedWithPackageTools`. A package tool missing from that allowlist is not active on the session, and the post-creation tool-surface assertion checks the package definitions too.

### The runtime context slot

`withOrionRuntimeContext` writes the context to `globalThis[Symbol.for('orion.pi-runtime-context')]` for the duration of `fn` and restores the previous value afterwards. The module comment explains why it is a global slot and not `AsyncLocalStorage`: the extension can be evaluated in a second module graph, and a global symbol is visible from both.

- Everything except `registrationReceipt` and `registeredToolDefs` is deep-frozen (`deepFreeze`): nested objects and function objects cannot be reassigned during the load. The two arrays stay mutable because the registry appends to them.
- `loadOrionRuntimePackage` is the only caller that binds the slot around `loader.reload()`. A module-level promise chain (`loadChain`) serializes every load, so a cron construction and a chat construction never see each other's context. A failed load does not break the chain.
- The branded `RunPolicyContext` is never put in the slot. Services close over the permission closure host-side.

### Who loads it

| Caller | Entrypoint | Package loaded | Notes |
| --- | --- | --- | --- |
| `query/run-pi-engine.mjs` | `chat` | yes | All profiles `"standard"`. |
| `cron/executor.mjs` | `cron` | yes | All profiles `"standard"`. |
| `autopilot/dispatcher.mjs` | `autopilot` | yes | All profiles `"standard"`. |
| `engine/pi-subagent-runner.mjs` | `subagent` | yes, child-shaped | `runPiEngineFresh` routes a `sessionType: "subagent"` context to `runPiSubagentFresh` (`engine/pi-session-host.mjs`): `packageSurface: null`, `adapterDelegates: null`, `hooksConfig: {}`, compaction off, retry `maxRetries: 3`. No residue tool build and no prompt assembly; the runner supplies the child tools and prompt. |
| `ccw/services/ccw-subquery.mjs` | `ccw` | no | `packageProfile: "none"` with `toolProfile: "standard"`, so `buildPiCustomTools` runs with `packageMode: false` and registers the MCP groups host-side. |
| `runPiCompletion` (`engine/pi-session-host.mjs`) | none | no | Calls `piAgentQuery` directly with `runtimePackage: null`, `toolProfile: "none"`, `hookProfile: "none"`. |
| `src-tauri/sidecar/scripts/pi-runtime-contract-canary.mjs` | none | yes | Release and CI contract check (see below). |

After a chat load, `runPiEngineFresh` appends the guard-wrapped package tool definitions to `toolsRef.current`, which is where children inherit their custom tools from. For a subagent child, `filterChildExtensionToolDefs` removes `spawn_subagent` and `ask_user_question` from the expected tool set, so those two package tools are not active in a child session.

When the package is not loaded (`packageProfile: "none"`), `piAgentQuery` builds its inline `DefaultResourceLoader` and inline hook extension. On that path the host's `hookProfile` is not consulted: `runPiAgentQuery` does not forward it, and `piAgentQuery` defaults to `"standard"`.

## The adapter registry

`registerOrionAdapters({ pi, services, registrationReceipt, registeredToolSink })` runs the adapters in this fixed order:

| # | Adapter id | File | Required services | Registers |
| --- | --- | --- | --- | --- |
| 1 | `memory-para` | `memory-para.mjs` | `mcp.listTools`, `mcp.callTool` | One proxy tool per def on server `orion`. Capability `memory-para:mcp-view` when the view is empty. |
| 2 | `canvas-mcp` | `canvas-mcp.mjs` | `mcp.listTools`, `mcp.callTool` | One proxy tool per def on server `canvas`. Capability `canvas-mcp:mcp-view` when empty. |
| 3 | `mcp-surface` | `mcp-surface.mjs` | `mcp.listServers`, `mcp.listTools`, `mcp.callTool`, `mcp.surfaceDigest` | Proxy tools for every other server in `mcp.listServers()`. Capability `mcp-surface:digest`; receipt extra `surfaceDigest`. |
| 4 | `permissions` | `permissions.mjs` | `permissions.authorize` | No tools. Returns the `toolGuard` the registry wraps around every tool. Capability `permissions:tool-guard`. The guard calls `authorize` before `execute`; anything but `behavior: 'allow'` returns a text result with `details: { permissionDenied: true, behavior: 'deny' }` and the tool body never runs. An allow with `updatedInput` replaces the params. |
| 5 | `billing-models` | `billing-models.mjs` | `usage.report`, `models.requestSwitch` | Pi events `turn_end` (calls `usage.report`) and `model_select` (calls `models.requestSwitch`). |
| 6 | `ask-user-question` | `ask-user-question.mjs` | `questions.request` | Tool `ask_user_question`. |
| 7 | `agents-subagents` | `agents-subagents.mjs` | `agents.list`, `subagents.spawn` | Tool `spawn_subagent`. Receipt extra `agentCount`. |
| 8 | `lifecycle-ipc` | `lifecycle-ipc.mjs` | `ipc.emit`, `lifecycle.onTerminal` | A terminal-run handler that calls `ipc.emit('taskRunStatusChanged', …)`. Capability `lifecycle:terminal-subscription`. |

The registry's contract, in order:

1. **Services first.** `assertRequiredServices` resolves every dotted service path for every adapter before anything registers. A missing method throws `ORION_PI_ADAPTER_SERVICE_MISSING` and the load registers nothing.
2. **Tracked registration.** Each adapter gets a wrapped `pi` whose `registerTool`, `on` and `registerCommand` record a capability. A repeated tool name, command name, or the same event from the same adapter throws `ORION_PI_DUPLICATE_REGISTRATION`.
3. **No empty adapters.** An adapter that records no capability throws `ORION_PI_EMPTY_REGISTRATION`. This is why the MCP adapters return a `*:mcp-view` capability when their server has no tools.
4. **Receipt.** Each adapter appends `{ adapter, sourcePackage: '@orion/pi-runtime', capabilities, ...receiptExtras }` to `registrationReceipt`.
5. **Tools are staged, then guarded.** `registerTool` calls are buffered. After all eight adapters run, each staged tool is wrapped by the permissions adapter's `toolGuard` and registered on the real Pi API. If no `toolGuard` was returned, the registry throws `ORION_PI_ADAPTER_SERVICE_MISSING` and registers no tool. Each guarded definition is also pushed to `registeredToolDefs`, which the host uses for the tool-surface assertion and for child sessions.

The hook extension is installed on the real `pi` after `registerOrionAdapters` returns, so its handlers are not in the receipt.

### MCP proxy tools

`createMcpProxyTool(server, def, services)` builds every MCP tool the first three adapters register:

- Name `mcp__<server>__<def.name>`. Label is the def name in title case. `promptSnippet` is the name plus the first 120 characters of the description.
- `parameters` is `def.inputSchema` without `$schema`. A `oneOf`/`anyOf` root is hoisted into `{ type: 'object', oneOf }`; a missing schema becomes an empty object schema.
- A def that carries a raw `schema` (Zod) and no `inputSchema` throws `ORION_PI_UNNORMALIZED_TOOL_DEF`. The host service normalizes internal defs with `normalizeInternalToolDefs` (`engine/pi-mcp-services.mjs`) before they reach the adapter.
- `execute` returns `services.mcp.callTool(server, name, params)` unchanged. A thrown error with a `code` becomes `{ content: [text: message], details: { error, code, retryable, source } }`; any other error becomes text `Error: <message>` with `details: { error: true }`.

`normalizeToolDefList` drops any def without a non-empty string `name`.

## Host services

`buildPiHostServices` (`engine/pi-host-services.mjs`) builds the `services` object. It throws a `TypeError` when `boundCanUseTool` or `entrypoint` is missing.

| Service | Behaviour today |
| --- | --- |
| `mcp.listServers()` | Server names in `packageSurface.internalGroups` then `externalGroups`. |
| `mcp.listTools(server)` | Internal groups: normalized defs, minus `spawn_session` on `orion`, minus any def whose bare name matches a host-registered residue tool. External groups: defs as given. `orion` or `canvas` with no group: `[]`. Any other unknown server throws `unknown-mcp-server`. |
| `mcp.callTool(server, name, args)` | Internal: `enforceWriteSandbox`, then the def's `handler`, then `normalizeToolResult`; errors become the envelopes above. External: the session's `ExternalMcpManager`; without a manager it throws `external-requires-manager`. `orion`/`spawn_session` throws `spawn-session-claude-only`. |
| `mcp.surfaceDigest()` | The `mcpSurfaceDigest` the host passed in, or `null`. |
| `permissions.authorize(toolName, input)` | `spawn_subagent` and `ask_user_question` resolve through `resolveAndRecordToolAccess` with `trustedControlPlane: true` (hard floors and block rules still deny). Every other tool goes to `boundCanUseTool(toolName, input)`. |
| `usage.report(event)` | Logs a diagnostic and returns `undefined`. The billing report for a turn comes from `reportPiUsage` in `engine/pi-query-lifecycle.mjs`, not from this adapter. See [billing-pipeline-invariants.md](billing-pipeline-invariants.md). |
| `models.requestSwitch(route)` | Returns `false` for `source` `"set"` or `"initial"`; otherwise logs and returns `true`. It does not change the model. |
| `questions.request(params, signal)` | Calls the real `ask_user_question` definition from `adapterDelegates`; without one, returns an auto-denied "unavailable" result. `describeTool()` returns that definition without `execute`. |
| `agents.list()` | `loadAgentCatalog(agentsDir, { additionalAgentsDirs })` from `engine/pi-agent-loader.mjs`; `[]` on error or with no `agentsDir`. |
| `subagents.spawn(params, { signal, toolCallId })` | For any entrypoint other than `chat`, returns a result with code `background-subagent-unavailable`. In chat, calls the real `spawn_subagent` definition. |
| `ipc.emit(type, payload)` | Logs and does nothing. The `taskRunStatusChanged` window event comes from the event-bus bridge in `sdk-runner.mjs`. |
| `lifecycle.onTerminal(handler)` | Adds the handler to a set keyed by conversation id (or `entry:<entrypoint>` when there is none) behind one process-wide `subscribe('taskRunStatusChanged')`, filtered to `completed`, `failed`, `cancelled`. The filter is on status only: every registered handler receives every terminal run, whatever its conversation; the key only scopes replacement and release. A new construction for the same key replaces the set; `releasePiHostLifecycleHandlers` drops it on eviction and when an uncached session settles. |

The two adapter tools follow the host definition when one exists: `ask-user-question` and `agents-subagents` register the object returned by `services.*.describeTool()` and use their inline fallback only when it returns nothing; either way the adapter's own `name` and `execute` win. `ask-user-question` rejects a call with fewer than two `options` before reaching the service.

## Staged payload and release checks

`scripts/stage-orion-pi-runtime.mjs` (`npm run stage:pi-runtime`, also run by the root `predev` and `prebuild` scripts) deletes and rebuilds `orion-pi-runtime/generated/`:

| Source | Staged to |
| --- | --- |
| `prompts/skills/<dir>/` (directories with `SKILL.md` only; one without it fails staging) | `generated/skills/<dir>/` |
| `prompts/system/*.md` | `generated/system/` |
| `prompts/system-reminders/*.md` | `generated/system-reminders/` |
| `prompts/agents/` | `generated/agents/` |
| `prompts/prompt-templates/` (when present and non-empty) | `generated/prompt-templates/`, and the script adds `pi.prompts` to `package.json`. No such directory exists in the tree, and the contract canary fails on a staged `prompt-templates/`, a `pi.prompts` key, or a non-empty `prompts/prompt-templates/`. |

It also writes `build-provenance.json` (`sourceCommit` from `ORION_BUILD_SOURCE_COMMIT`, else `development-unattested`), `manifest.json` (sorted `{path, bytes, mode, sha256}` for every staged file) and `manifest.sha256` (the SHA-256 of the exact `manifest.json` bytes). Staging fails on duplicate or case-colliding paths, non-regular entries, and symlinks that leave their source subtree.

Pi consumes `generated/skills` through `pi.skills`. No sidecar module reads `generated/system`, `generated/system-reminders` or `generated/agents`; the prompt loader reads `prompts/` under `ctx.orionDir`. Check with `rg -n "generated/(system|agents)" src-tauri/sidecar -g "*.mjs" -g "!node_modules"`: the only hit is a JSDoc comment in `engine/orion-runtime-package.mjs`.

`tauri.conf.json` maps `sidecar/orion-pi-runtime/generated/` into the bundle, so the Rust build fails when staging has not run; see [tauri-resource-bundling.md](tauri-resource-bundling.md).

`npm run check:pi-runtime-contract` runs `src-tauri/sidecar/scripts/pi-runtime-contract-canary.mjs --sidecar-root src-tauri/sidecar --json`. The canary checks the manifest keys in the table above, that `orionRuntime` pins match the exact versions in `src-tauri/sidecar/package.json`, that every manifest entry matches on disk (bytes, SHA-256, and mode except on Windows), that no unlisted file exists, and that a real load through `buildOrionRuntimeLoader` and `loadOrionRuntimePackage` produces eight receipt entries from `@orion/pi-runtime` and loads skills. `--require-attested` rejects `development-unattested` provenance.

## System prompt assembly on Pi

### Sources

`prompts/system/*.md` files are read by `src-tauri/sidecar/prompts/loader.mjs`, sorted by filename and joined with a blank line. Each file starts with an HTML-comment frontmatter block parsed by `parseFrontmatter`. Three keys select files:

| Key | Values | Read by | Effect |
| --- | --- | --- | --- |
| `engines` | comma list, e.g. `claude,pi` | `engineAllows`, in every loader below | With `engine: 'pi'`, a file whose list does not contain `pi` is skipped. No `engines` key, or no `engine` argument, includes the file. |
| `layer` | `identity` or `tools` | `loadOrionIdentity` (identity), `loadToolsDoc` (tools) | Decides whether a file survives when an agent is bound. |
| `scope` | `floor` | `loadGuardrails` | Selects the guardrails that travel into a subagent prompt. |

Print the current keys with `rg -n "^(layer|engines|scope):" prompts/system`. Today `08-tools.md` is the only file with `engines: claude`, so no Pi prompt contains it, and `00-guardrails.md` is the only `scope: floor` file.

| Loader | Selects | Missing directory |
| --- | --- | --- |
| `loadFullSystemPrompt` (via `loadSystemPromptParts`) | every file the engine allows | `FALLBACK_PROMPT` |
| `loadToolsDoc` | `layer: tools` | `""` |
| `loadOrionIdentity` | `layer: identity` | `FALLBACK_PROMPT` |
| `loadGuardrails` | `scope: floor` | `""` |

Each of these four loaders caches its result for five minutes per directory and engine, and replaces vault path placeholders with `replaceVaultPaths` (`lib/paths.mjs`). Unreadable files are skipped silently.

### Layers, in order

`buildOrionSystemPrompt` (`engine/pi-system-prompt.mjs`) joins these sections with blank lines. A section with no input is left out.

| # | Section | Source |
| --- | --- | --- |
| 1 | Identity: the bound agent's body, or a fixed one-line Orion identity | `agentBody` from `resolveTopLevelAgentBody` (`agents/loader.mjs`) |
| 2 | `Available tools:` list | `CODING_TOOLS` in `pi-system-prompt.mjs` plus `customToolDocs` (residue tools and package tool names) |
| 3 | `Guidelines:` | fixed text in `pi-system-prompt.mjs` |
| 4 | Personality, only when no agent is bound | `loadFullSystemPrompt(promptsDir, { engine: "pi" })`, plus `prompts/system-reminders/pi-mcp-proxy-translation.md` when the route is an OpenAI Responses route |
| 4b | Harness layer, only when an agent is bound | `loadToolsDoc(promptsDir, { engine: "pi" })` |
| 5 | Agent catalog | every caller passes `null` |
| 6 | MCP section (`mcp` proxy envelope or named `mcp__<server>__<tool>` calls) | `buildMcpProxySection`; emitted when `webServers` is non-empty or the internal proxy is on |
| 7 | `## PARA Workspace Root` | emitted when `vaultRoot` is not `~/Orion` |
| 8 | Cross-engine context | project-switch seed, durable legacy turns, a continuity record, or a turn list (chat creation turn only) |
| 9 | `# Memory` | `buildAutoMemorySection`: `<projectPath or vault>/.orion/memory/MEMORY.md` |
| 9b | Agent memory | `buildAgentMemorySection` (`agents/agent-memory.mjs`) |
| 9c | Active design system | `resolveDesignSystemSectionForQuery` |
| 9d | Active design template | `resolveDesignTemplateSectionForQuery` |
| 10 | Installed CLI tools | `buildCliToolsSection` |
| 11 | Plugin connectors | `connectorPrompt` from `wirePluginContributionsForPi` |
| 12 | `## User` | `buildUserIdentitySection(readDisplayNameLive())` |

The personality (4) already contains the `layer: tools` files, so 4b is added only when 4 is dropped. Binding an agent therefore replaces the identity files and keeps the guardrails and capability docs.

After the session starts, two more inputs reach the model:

- **Context files.** `agentsFilesOverride` returns the first of `CLAUDE.md`/`AGENTS.md` in the effective cwd and, when the vault root differs from that cwd, the first of `AGENTS.md`/`CLAUDE.md` in the vault root (`loadContextFilesForDigest` in package mode, `loadOrionContextFiles` in `pi-session.mjs` otherwise). They are handed to Pi as its context files, not concatenated into the string above.
- **Per-turn hook context.** The hook extension's `before_agent_start` handler runs the `UserPromptSubmit` hooks and appends their `additionalContext` to the system prompt for that turn. Hook scripts under `src-tauri/sidecar/hooks/` (for example `para-context-hook.mjs`) load `prompts/system-reminders/*.md` templates with `loadAllReminderTemplates` or `loadReminderTemplate`. The one reminder the prompt builders (chat, cron, autopilot) read directly is `pi-mcp-proxy-translation.md` (layer 4). The hook set is in [hooks.md](hooks.md).

### What each run type loads

| Run type | Builder | What differs |
| --- | --- | --- |
| Top-level chat | `runPiEngineFresh` (`engine/pi-session-host.mjs`) | Every layer above. Package tool docs come from `hostServices.mcp.listTools` plus the two adapter delegates. |
| Cron | `buildCronSystemPrompt` (`cron/context.mjs`), passed as a string `systemPromptOverride` | `CRON_TOOLS_CHEATSHEET` + `buildOrionSystemPrompt` + `buildCronAppend(job)`. No agent body, `webServers: []`, no `customToolDocs` (the tool list is `CODING_TOOLS` only), no cross-engine context, no agent memory, design or connector sections. A non-default `buildSystemPrompt` dep replaces it. `cron/executor.mjs` appends a resolved project `CLAUDE.md` in a `<project-claude-md>` block. |
| Autopilot | `buildAutopilotPrompt` (`autopilot/dispatcher.mjs`), a function `systemPromptOverride` the host calls with `{ customToolDocs, mcpToolDefs }` | Personality is `loadFullSystemPrompt` plus the autopilot's resolved system prompt. Same omissions as cron, except it keeps the live tool docs. |
| Subagent | `pi-subagent-runner.mjs` | `loadGuardrails(dirname(agentsDir), { engine: "pi" })` followed by `options.systemPrompt` or the agent's `AGENTS.md` body (after `stripClaudePatterns`). The floor is prepended only when that body is non-empty. No other layer. |
| CCW step | `ccw/services/ccw-subquery.mjs` | One fixed sentence. No `prompts/system/` file. |
| Utility completion | `runPiCompletion` | `deps.systemPrompt` when given, otherwise none. |

When `systemPromptOverride` is set, `runPiEngineFresh` skips the chat assembly entirely; the override is the whole prompt.

The execution fingerprint of a cached chat session includes a hash of the assembled prompt (`computePiSystemPromptDigest` in `pi-session-host.mjs`), computed with `customToolDocs: []` and no cross-engine context, plus the context files. `runPiEngineCached` does not reuse a cached session whose stored fingerprint differs, so a change to the agent body, a design section, `MEMORY.md` or a context file starts a fresh session on the next turn. A `prompts/system/` edit reaches the digest only after the loader's five-minute cache entry expires (or a sidecar restart). For cron and autopilot the digest is the hash of the override output itself.

The same execution fingerprint carries `packageManifestDigest` from `getPackageManifestDigest`, read once per process from `join(dirname(engine/pi-session-host.mjs), '..', 'generated', 'manifest.sha256')`. That resolves to `src-tauri/sidecar/generated/`, not the `orion-pi-runtime/generated/` folder the stage script writes, so the value is `null` and a restage does not change the fingerprint.

## Changing it safely

- **Add an adapter.** Add the file under `adapters/`, add it to the `adapters` array in `adapter-registry.mjs`, add every service it calls to `requiredServices`, and add the service to `buildPiHostServices`. The adapter must register at least one capability. Update the receipt count the canary expects (`registrationReceipt.length === 8` in `pi-runtime-contract-canary.mjs`).
- **Add an MCP tool.** Do not touch the package. Add the def to the server's builder; it reaches the adapters through the neutral catalog and `packageSurface` ([builtin-mcp-servers.md](builtin-mcp-servers.md)).
- **Do not register package tools host-side.** `ORION_PI_DUPLICATE_REGISTRATION` covers only registrations inside the package. On the host side, `mcp.listTools` drops an internal def whose bare name matches a host residue tool.
- **Do not call `loader.reload()` directly** or bind the context slot elsewhere. Use `loadOrionRuntimePackage`, or concurrent constructions can read each other's services.
- **Do not put the `RunPolicyContext` in the context.** Pass closures that capture it.
- **Prompt files.** A new `prompts/system/*.md` needs `layer` (or it is dropped whenever an agent is bound, and never added back by 4b) and, if Pi must not see it, `engines: claude`. A `scope: floor` file reaches every subagent prompt.
- **Bumping Pi.** Change `orionRuntime.piAiVersion` and `piCodingAgentVersion` together with `src-tauri/sidecar/package.json`; the canary fails on a mismatch.
- **Tests.** `tests/unit/sidecar/engine/orion-runtime-package.spec.ts`, `pi-host-services.spec.ts`, `pi-package-cutover-parity.spec.ts`, `tests/unit/scripts/stage-orion-pi-runtime.spec.ts` and `tests/unit/sidecar/scripts/pi-runtime-contract-canary.spec.ts` cover this area.

## Key files

| Path | Owns |
| --- | --- |
| `src-tauri/sidecar/orion-pi-runtime/package.json` | Pi package manifest and version pins |
| `src-tauri/sidecar/orion-pi-runtime/extensions/orion-runtime.mjs` | Extension entry: adapters, then hooks |
| `src-tauri/sidecar/orion-pi-runtime/runtime-context.mjs` | Frozen cross-graph context slot |
| `src-tauri/sidecar/orion-pi-runtime/adapters/adapter-registry.mjs` | Adapter order, registry guards, MCP proxy tool factory |
| `src-tauri/sidecar/engine/orion-runtime-package.mjs` | Hermetic loader, settings manager, serialized package load |
| `src-tauri/sidecar/engine/pi-host-services.mjs` | Services the adapters call |
| `src-tauri/sidecar/engine/pi-session-host.mjs` | Profiles, package load per run type, prompt assembly for chat, prompt digest |
| `src-tauri/sidecar/engine/pi-session.mjs` | Consumes `runtimePackage` in `piAgentQuery` |
| `src-tauri/sidecar/engine/pi-system-prompt.mjs` | `buildOrionSystemPrompt` and its sections |
| `src-tauri/sidecar/prompts/loader.mjs` | Frontmatter parsing, `engines`/`layer`/`scope` selection, reminder templates |
| `src-tauri/sidecar/engine/pi-hook-adapter.mjs` | `loadHooksConfig`, `createOrionHookExtension` |
| `scripts/stage-orion-pi-runtime.mjs` | Builds `generated/` and its manifest |
| `src-tauri/sidecar/scripts/pi-runtime-contract-canary.mjs` | Package contract check |

## Related docs

- [orion-isolation-architecture.md](orion-isolation-architecture.md): what the hermetic loader blocks
- [prompt-source-parity.md](prompt-source-parity.md): keeping prompt text true to code
- [builtin-mcp-servers.md](builtin-mcp-servers.md): the MCP groups the adapters register
- [sdk-sandbox-and-permissions.md](sdk-sandbox-and-permissions.md): what `boundCanUseTool` decides
- [billing-pipeline-invariants.md](billing-pipeline-invariants.md): the per-turn usage report
- [agents-as-first-class-entities.md](agents-as-first-class-entities.md): agent bodies and the catalog
- [engine-module-map.md](engine-module-map.md): the engine modules that load the package
- [hooks.md](hooks.md): the hook commands the extension installs
