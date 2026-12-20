> Last verified against code: **2026-11-11**.

# Sidecar hooks

This doc covers every hook the sidecar runs around a Pi agent turn: the command hooks registered in `prompts/settings.json`, the adapter that turns them into Pi extension events, the trusted evaluator service that runs three of them in-process, and the built-in hook points that are not configured in any file. Read it before adding, changing or debugging a hook. The environment a hook child receives is in [child-process-environment.md](child-process-environment.md); how a query is assembled around these hooks is in [sidecar-overview.md](sidecar-overview.md) and [orion-pi-runtime.md](orion-pi-runtime.md); the vault-index write guard that shares the adapter is in [vault-index.md](vault-index.md); permission and sandbox decisions are in [sdk-sandbox-and-permissions.md](sdk-sandbox-and-permissions.md). Sidecar paths below are relative to `src-tauri/sidecar/` unless they start with `src/`, `src-tauri/src/`, `prompts/` or `scripts/`.

## Two kinds of hook

| Kind | Where it is defined | How it runs |
| --- | --- | --- |
| Command hooks | `prompts/settings.json`, key `hooks` | `engine/pi-hook-adapter.mjs` registers Pi extension handlers that spawn each script as a Node child, or dispatch it in-process to the trusted evaluator service |
| Built-in hook points | Code only | The same adapter (vault-index guard and enqueue, context pruning) and the tool middleware in `engine/pi-hooks.mjs` (env isolation, project detection) |

Only `type: "command"` entries run. `runHookGroup` skips every other entry type.

## Where the hook config comes from

`loadHooksConfig` (`engine/pi-hook-adapter.mjs`) reads one file and returns its `hooks` object:

1. A caller-supplied path, if given (tests).
2. Otherwise `<CLAUDE_PROJECT_DIR>/prompts/settings.json`. Rust sets `CLAUDE_PROJECT_DIR` to `resolve_project_root()` when it spawns the sidecar (`src-tauri/src/sidecar/config.rs`). `src-tauri/tauri.conf.json` bundles `../prompts/settings.json` as `prompts/settings.json`.
3. If `CLAUDE_PROJECT_DIR` is unset, three directories up from `engine/`, which is the repository root in a checkout.

If the file is missing, has no `hooks` key, or fails to parse, `loadHooksConfig` logs a `[pi-hook-adapter] WARNING` line and returns `{}`. Every handler then returns early, so no command hook fires and the query still runs.

Command text is rewritten by `resolveCommand`: `$ORION_SIDECAR_DIR` becomes `process.env.ORION_SIDECAR_DIR` (set by Rust to the directory of the resolved sidecar entry), falling back to the parent of `engine/`. `runHookScript` then requires the command to match `node <path>` or `node "<path>"`. Any other form is logged as `Cannot parse command` and skipped.

`loadHooksConfig` reads only the `hooks` key. The `sandbox.excludedCommands` block in the same file is not read by the sidecar.

### Which runs load hooks

| Run | Hooks | Source |
| --- | --- | --- |
| Main query, cron, autopilot (`runPiSession` → `runPiEngineFresh`) in package mode | Loaded by the host when the session is built, installed by the package extension. A cached turn (`runPiEngineCached`) reuses the session and its registered handlers | `engine/pi-session-host.mjs` calls `loadHooksConfig` and passes `hooksConfig` to `loadOrionRuntimePackage`; `orion-pi-runtime/extensions/orion-runtime.mjs` calls `createOrionHookExtension(hooksConfig, hookOptions)(pi)` after registering the adapters |
| Inline mode (no runtime package threaded into `piAgentQuery`) | Installed inline | `engine/pi-session.mjs` builds `createOrionHookExtension` into `extensionFactories` of its `DefaultResourceLoader` |
| Subagent sessions (`runPiSubagentFresh`) in package mode | No command hooks | Passes `hooksConfig: {}`; the extension is still installed, so context pruning still runs |
| Utility completions (`runPiCompletion`) | None | Calls `piAgentQuery` directly with `hookProfile: 'none'` and `runtimePackage: null` |
| CCW sub-queries (`executeCcwSubquery` in `ccw/services/ccw-subquery.mjs`) | Installed inline | Passes `hookProfile: 'none'` with `packageProfile: 'none'`. With no runtime package, `runPiEngineFresh` reaches `piAgentQuery` through `runPiAgentQuery` (`engine/pi-query-lifecycle.mjs`), which does not forward `hookProfile`, so `piAgentQuery` takes its default `'standard'` and installs the inline factory |

`hookProfile` is `'standard'` or `'none'` (`ctx.hostProfiles` in `engine/pi-session-host.mjs`). It is honoured in two places only: in package mode the host passes `hooksConfig: {}` for `'none'`, and `piAgentQuery` skips the inline factory when it receives `hookProfile: 'none'` itself, which only `runPiCompletion` does. The trusted evaluator service runs through `runPiCompletion`, so an evaluator call cannot re-enter the hook system. A host run with `packageProfile: 'none'` gets the inline hooks whatever its `hookProfile`. Find the callers with `rg -n "hookProfile" src-tauri/sidecar -g '!node_modules'`.

## Event mapping

`createOrionHookExtension` registers these Pi extension handlers. `session_id` in every payload is the conversation id passed in `hookOptions`.

| Settings event | Pi event | Payload on stdin | What the output can do |
| --- | --- | --- | --- |
| `SessionStart` | First `before_agent_start` of the extension instance | `hook_event_name`, `session_id`, `prompt` | Nothing. The results are not read |
| `UserPromptSubmit` | `before_agent_start` | `hook_event_name`, `prompt`, `session_id` | Every `hookSpecificOutput.additionalContext` is joined with newlines and appended to the system prompt after a blank line (it becomes the whole system prompt when the event carries none); the handler returns `{ systemPrompt }` |
| `PreToolUse` | `tool_call` | `hook_event_name`, `tool_name`, `tool_input`, `session_id` | Block the call. The first result carrying `permissionDecision: 'deny'` (top level or in `hookSpecificOutput`) returns `{ block: true, reason }`. Any other output is ignored |
| `PostToolUseFailure` | `tool_result` with `isError` | `hook_event_name`, `tool_name`, `tool_input`, `tool_error`, `session_id` | Nothing. The results are not read. Runs before the `PostToolUse` groups |
| `PostToolUse` | `tool_result`, success and error | `hook_event_name`, `tool_name`, `tool_input`, `tool_output` (the content as a string, JSON-encoded when it is not one), `session_id`, `is_error` | Append to the tool result: each `hookSpecificOutput.additionalContext` is added as `\n\n[Hook feedback: ...]` to string content. When the content is not a string (Orion's MCP bridge returns `content: [{ type: 'text', ... }]`, see `engine/mcp-bridge.mjs`), the text is string-concatenated onto `details` instead, and an object `details` is coerced to a string. `systemMessage` is ignored |
| `Stop` | `agent_end` | `hook_event_name`, `session_id` | Nothing. Errors are caught and logged |
| `SessionEnd` | `session_shutdown` | `hook_event_name`, `session_id` | Nothing. No `SessionEnd` hook is configured today |

The deny reason is taken from, in order, `message`, `reason`, `hookSpecificOutput.permissionDecisionReason`, `hookSpecificOutput.reason`, else `Denied by hook` (`hookDenyReason`).

### Matchers

A group's `matcher` is split on `|` and lowercased. A group fires when the event's tool name, lowercased, equals one of the parts. There is no regex or wildcard. A group with no `matcher` fires for every tool. The match is on the tool name the Pi event carries: Orion's coding tools are named in lowercase (`bash`, `write`, `edit`, as filtered in `engine/pi-session.mjs`), the todo tool is `TodoWrite` (`engine/pi-tools.mjs`), and MCP tools are `mcp__<server>__<tool>` (`engine/mcp-bridge.mjs`). The Pi coding tool set (`PI_CODING_TOOLS` in `engine/pi-permission-middleware.mjs`) has `read`, `write`, `edit`, `bash`, `grep`, `find` and `ls`, and no `glob`, so a `Glob` matcher part matches no coding tool. On OpenAI Responses routes (`isOpenAiResponsesModel`, `engine/model-router.mjs`) the host sets `proxyInternalMcp` (`engine/pi-session-host.mjs`) and internal MCP tools such as canvas are reached through the single `mcp` proxy tool, so a matcher naming `mcp__canvas__canvas` does not see those calls.

### Execution and failure

1. Groups run in file order; hooks in a group run one after another, each awaited. A slow hook delays the turn by its full run time.
2. A script is spawned with `process.execPath`, `stdio` pipes, `timeout: <timeout> * 1000` ms (`timeout` defaults to 10 s when the entry has none), and `env: buildSafeChildEnv('pi-hook')`. The payload is written to stdin as JSON.
3. stderr is logged as `[pi-hook-adapter] <script>: ...`.
4. A non-zero exit, a timeout kill, or a spawn error is logged and treated as no output. Empty stdout is no output. Non-JSON stdout is logged as `Invalid JSON output` and treated as no output.
5. A missing script file is logged as `Script not found` and skipped.

Every failure path fails open: the tool call or turn proceeds as if the hook returned nothing. A guard written as a hook therefore stops nothing when it crashes or times out.

A hook child sees only the fixed floor from `buildSafeChildEnv`: no `ORION_*`, no `CLAUDE_PROJECT_DIR`, no `HOME`. The full rule is in [child-process-environment.md](child-process-environment.md#command-hooks). A script that reads `ORION_VAULT_ROOT`, `ORION_DB_PATH` or `ORION_SESSION_TYPE` gets `undefined` and takes its own fallback; `getOrionHome()` (`lib/paths.mjs`) falls back to `join(homedir(), 'Orion')` and `requireVaultRoot()` returns `null`.

## Registered command hooks

List the registrations with `rg -o "hooks/[a-z-]+\.mjs" prompts/settings.json` and count them with `rg -c '"type": "command"' prompts/settings.json`. The table adds what each script does and what reaches the model on the Pi path.

| Event | Matcher | Script (`hooks/`) | Timeout (s) | What the script does | Effect on the Pi path |
| --- | --- | --- | --- | --- | --- |
| `UserPromptSubmit` | none | `para-context-hook.mjs` | 10 | Builds date/time, PARA snapshot, entity, reminder and memory context (modules in `hooks/context/`) and returns it as `additionalContext` | Appended to the system prompt. The child has no `ORION_VAULT_ROOT` or `ORION_DB_PATH`, so vault paths come from the `getOrionHome()` fallback and the database-backed parts are skipped. It also reads `ORION_ONBOARDING_NAME` and `ORION_ONBOARDING_STEPS` (onboarding walkthrough reminder) and `ORION_ACTIVE_PROJECT_DIR` or a payload `cwd` (project for memory recall); none reaches the child, so those parts are skipped. Its templates (`hooks/context/rendering.mjs`) resolve `prompts/` from `CLAUDE_PROJECT_DIR`, else by climbing four directories from `hooks/context/` |
| `UserPromptSubmit` | none | `morning-trigger-hook.mjs` | 5 | On the first prompt of the local day (marker file `<getOrionHome()>/.orion/last-session-date`) returns a briefing-guidance `additionalContext` | Appended to the system prompt |
| `UserPromptSubmit` | none | `automation-intent-hook.mjs` | 5 | Regex detection of recurring/scheduled requests; returns guidance to use the create-automation skill | Appended to the system prompt |
| `UserPromptSubmit` | none | `initiative-intent-hook.mjs` | 5 | Regex detection of new projects or areas; returns the two-step `orion para create-entity` then planner guidance | Appended to the system prompt. Its `ORION_SESSION_TYPE === 'project'` suppression never applies in the child |
| `UserPromptSubmit` | none | `signal-detector-hook.mjs` | 5 | Extracts ideas and entities from the prompt and appends a journal entry | Intercepted: runs in-process as `detectSignals` (see below), awaited inside the `UserPromptSubmit` sequence, with a model call of up to 2.5 s for a prompt that passes the prefilter. Writes a journal entry; returns nothing that reaches the prompt |
| `PreToolUse` | `Write\|Edit` | `para-system-guard-hook.mjs` | 3 | Denies writes under `prompts/agents/`, `prompts/skills/`, `prompts/system/`, `prompts/system-reminders/`, `prompts/settings.json` and the `.claude/` rules and settings, relative to three directories above `hooks/`; allows any path containing `/.orion/agents/` | The script returns `{}` unless `tool_name` is exactly `Write` or `Edit` and `tool_input.file_path` is set; Orion's Pi `write`/`edit` tools are lowercase and pass `path`, not `file_path`, so the hook returns `{}` for them and denies nothing |
| `PreToolUse` | `Bash\|Glob\|Grep` | `para-cli-redirect-hook.mjs` | 3 | Denies `find`/`ls`/`cat`/`grep` style searches of `/Orion/` PARA data and names the `orion para` command to use instead | The script returns `{}` unless `tool_name` is exactly `Bash`, `Glob` or `Grep`; Orion's Pi `bash` and `grep` tools are lowercase, so the hook returns `{}` for them and denies nothing |
| `PostToolUse` | `TodoWrite` | `todo-reminder-hook.mjs` | 5 | Renders the todo list from a reminder template | Returns `systemMessage`, which the adapter ignores |
| `PostToolUse` | `Edit\|Write` | `inbox-confirmer-hook.mjs` | 5 | When the written path (`file_path` or `path`) is under `<getOrionHome()>/Inbox/`, renders the `para-item-captured` reminder | Added to the tool result (string content or `details`, see `PostToolUse` above) when the template loads and the path matches |
| `PostToolUse` | `Write\|Edit` | `para-metadata-validator-hook.mjs` | 3 | Warns when an `index.md` or `_meta.yaml` manifest lacks `title`/`name` or `type` | The script returns `{}` unless `tool_name` is exactly `Write` or `Edit` and `tool_input.file_path` is set; Orion's Pi `write`/`edit` tools are lowercase and pass `path`, not `file_path`, so the hook returns `{}` for them |
| `PostToolUse` | `mcp__canvas__canvas` | `lint-html-artifact-hook.mjs` | 5 | Runs `lintArtifact` (`design-systems/lint-artifact.mjs`) on `tool_input.html` when `action` is `html`; reports only when a P0 or P1 finding exists | Added to the tool result (string content or `details`, see `PostToolUse` above); the artifact itself is never changed |
| `PostToolUse` | `Read` | `document-guard-hook.mjs` | 5 | `evaluateDocumentGuard` (`hooks/document-guard.mjs`) scans the first 2048 characters of a document-like file (`.md`, `.txt`, `.html`, `.htm`, `.csv`, `.json`, `.yaml`, `.yml`) for injection patterns | Added to the tool result (string content or `details`, see `PostToolUse` above) as an untrusted-content warning; the read is never blocked. The script reads `tool_input.path` as well as `file_path` and reads the file again from disk (not the tool output); the child inherits the sidecar's working directory, so a relative path resolves against it |
| `PostToolUseFailure` | none | `failure-evaluator-hook.mjs` | 10 | Asks the evaluator model whether the failure is worth remembering | Intercepted: runs in-process as `evaluateFailure`. The payload carries no `is_interrupt`, so every failed tool call makes an evaluator model call when the service has a binding. The verdict is discarded |
| `Stop` | none | `capture-evaluator-hook.mjs` | 15 | Asks the evaluator model whether the last assistant message holds a decision, contact, preference or task | Intercepted: runs in-process as `evaluateCapture`. The `Stop` payload has no `last_assistant_message`, so the service returns `{ ok: true }` before any model call |
| `Stop` | none | `next-step-hook.mjs` | 10 | Pattern-matches the last assistant message for a next-step suggestion | The payload has no `last_assistant_message`, so it returns `{ ok: true }`; `Stop` output is not read |
| `SessionStart` | none | `session-briefing-hook.mjs` | 5 | Builds a task/inbox/session briefing from the database at `ORION_DB_PATH` | Returns `{}` when `ORION_DB_PATH` is unset; `SessionStart` output is not read |
| `SessionStart` | none | `output-style-hook.mjs` | 3 | Reads `user_preferences.output_style` from the database at `ORION_DB_PATH` and returns style instructions | Returns `{}` when `ORION_DB_PATH` is unset; `SessionStart` output is not read |

## Trusted evaluator service

Three command entries never spawn a child. `matchEvaluatorMethod` in `engine/pi-hook-adapter.mjs` maps the script basename to a method on `getTrustedEvaluatorService()` (`hooks/trusted-evaluator-service.mjs`):

| Script | Method | Model budget |
| --- | --- | --- |
| `capture-evaluator-hook.mjs` | `evaluateCapture` | 12 s (`CAPTURE_EVALUATOR_TIMEOUT_MS`) |
| `failure-evaluator-hook.mjs` | `evaluateFailure` | 8 s (`FAILURE_EVALUATOR_TIMEOUT_MS`) |
| `signal-detector-hook.mjs` | `detectSignals` | 2.5 s (`SIGNAL_EXTRACTION_TIMEOUT_MS`) |

The match is anchored: the resolved script path must equal `<ORION_SIDECAR_DIR>/hooks/<basename>`. A script anywhere else with the same file name runs through the ordinary subprocess path. The `timeout` from `settings.json` does not apply to these three; the service uses its own `AbortController` budgets.

How the service runs:

1. `getTrustedEvaluatorService()` returns a process-wide singleton.
2. Each method runs its deterministic guards first, with no network: `evaluateCapture` returns `{ ok: true }` for a missing payload, `stop_hook_active`, or a `last_assistant_message` shorter than 200 characters; `evaluateFailure` returns `{ ok: true }` for `is_interrupt`; `detectSignals` skips prompts shorter than 35 characters and operational one-liners (`shouldSkipPrompt` in `hooks/signal-detector-hook.mjs`).
3. `getBinding()` mints a policy with `mintBackgroundRunPolicyContext({ containmentRoot, sessionType: 'utility', entrypoint: 'evaluator' })` (`permissions/background-policy.mjs`). The containment root is `ORION_VAULT_ROOT` from the sidecar process, else `process.cwd()`. The binding is cached per containment root, so a vault switch re-mints it. A mint or route failure is not cached; that call degrades and the next one retries.
4. The model is `claude-haiku-4-5-20251001`, routed by `resolvePiModelRoute` (`engine/pi-model-resolver.mjs`), which sends a bare `claude-*` id to the `orion-anthropic` provider.
5. `complete()` calls `runPiCompletion` (`engine/pi-session-host.mjs`) with that policy. `runPiCompletion` runs `piAgentQuery` with no tools, no middleware, `hookProfile: 'none'` and `runtimePackage: null`, so the evaluator call cannot trigger another hook.
6. Any failure returns the safe default: `{ ok: true }` for the two evaluators, the deterministic extractor (`extractSignalsDeterministic`) for signal detection, and `null` from the adapter if the service import itself throws.

`detectSignals` calls `handleSignalDetectorHook`, which runs the prefilter, then the model extraction, and only then checks the vault. It returns early when no ideas or entities were extracted or `requireVaultRoot()` returns no vault (so a prompt that passes the prefilter costs a model call even with no vault), skips an entry whose hash (`signalHash` over the prompt and the extracted signals) is already in the journal file for the current date (`resolveJournalFile`), appends a journal entry with `appendJournalEntry` (`agents/agent-memory.mjs`, kind `episode`, source `signal-detector`), and on a successful append stores a searchable chunk through `storeChunk`. Because it runs in the sidecar process, it sees the sidecar's `ORION_VAULT_ROOT`. The memory-side flow (journal, dream cycle) is in [memory-runtime.md](memory-runtime.md).

The policy object and any provider credential stay in the sidecar process. Nothing about them is written to a hook child or its stdin. The subprocess entry scripts still exist. Run directly, `capture-evaluator-hook.mjs` and `failure-evaluator-hook.mjs` apply only the deterministic guards with no model callback and return `{ ok: true }`; `signal-detector-hook.mjs` reads stdin and prints `{}` without extracting or writing anything.

## Built-in hook points

These run on every main query without any entry in `prompts/settings.json`.

| Hook point | Code | Fires on | What it can change |
| --- | --- | --- | --- |
| Vault-index write guard | `createVaultIndexPreToolUseGuard` (`vault-index/write-guard.mjs`), called from the adapter's `tool_call` handler | `write`/`edit` calls, only when `ORION_VAULT_INDEX_QUEUE_HOOKS` is `1` (no code in `src-tauri/` sets it); runs before the `PreToolUse` groups | Blocks the call. If the guard throws, the call continues. Details: [vault-index.md](vault-index.md) |
| Vault-index enqueue | `createVaultIndexPostToolUseHook` (`vault-index/hook-enqueue.mjs`), called from the `tool_result` handler | `write`/`edit` results, same env gate | Queues index maintenance; never changes the result. Its `filePathFromHookInput` reads `tool_input.file_path` (or `filePath`) and never `path`, while Pi's `write`/`edit` tools pass `path`, so on the Pi path it queues nothing. The write guard reads `path` as well. Details: [vault-index.md](vault-index.md) |
| Context pruning | `pruneOldToolResults` (`engine/pi-hook-adapter.mjs`), Pi `context` event | Before every model call | Replaces the text of messages with `role: 'tool'` that is longer than 200 characters and older than the last 5 user turns with `[result truncated - N chars]`. It matches that role string only; the provider context in `src-tauri/sidecar/scripts/pi-runtime-contract-canary.mjs` carries tool results as `role: 'toolResult'`, which the function leaves unchanged. Registered whenever the extension is installed, even with `hooksConfig` `{}` |
| Env isolation | `createEnvIsolationMiddleware` (`engine/pi-hooks.mjs`) | Every `bash` execute | Prefixes the command with `unset <ORION_INTERNAL_ENV_VARS>` and the `ORION_CLI_CONFIG` / `ORION_MEDIA_CREDS` exports. Details: [child-process-environment.md](child-process-environment.md) |
| Project detection | `createProjectDetectMiddleware` (`engine/pi-hooks.mjs`) | After `write`/`edit` touching `<vault>/Projects/<slug>/`, or a `bash` run of `orion para create-entity --type project` | Emits a `projectContextChange` event (deduped on slug, skipped for the query's own project); never changes the tool result |
| Permission checks | `applyPermissionMiddleware` (`engine/pi-permission-middleware.mjs`) | Every tool execute | See [sdk-sandbox-and-permissions.md](sdk-sandbox-and-permissions.md) |

The last three are tool middleware, not Pi events. `composePiToolMiddleware` (`query/compose-pi-tool-middleware.mjs`) builds them in the order env isolation, project detection (only when a vault root is known), permissions, and `applyMiddleware` (`engine/pi-hooks.mjs`) wraps each tool's `execute` with them. If building the chain throws, the query fails instead of running tools unwrapped. `runPiEngineFresh` composes this chain; subagent sessions pass `toolMiddleware: []`.

## User and plugin hooks

No user or plugin hook reaches the Pi path. The trust boundary is that only the bundled `prompts/settings.json` is read.

- **User settings.** `ensureConfigDir` (`query/session-config.mjs`, called through `ensureRuntimeConfigDir` from `query/build-query-context.mjs`) merges `<getOrionHome()>/.orion/settings.json` into `<appDataDir>/session-config/<conversationId>/settings.json` with `mergeSettings`, which drops any user entry containing a `type: "command"` hook. The adapter never reads that merged file, and it runs only command hooks, so a user hook has no effect.
- **Plugins.** The plugin manifest schema (`plugins/schemas.mjs`) accepts an optional `hooks` path, and `validatePlugin` (`plugins/plugin-validator.mjs`) pushes `WARNING: Plugin contains command hooks that can execute shell commands` into `errors` when `hooks/hooks.json` holds a command hook. Because `valid` is `errors.length === 0`, such a plugin fails validation: install in `plugins/plugin-registry.mjs` throws `Invalid plugin: ...`, and `plugins/plugin-loader.mjs` logs `Skipping ...` and does not load it. A `hooks.json` that is not valid JSON skips this check. Nothing in `plugins/` loads plugin hooks. `companion-skill-installer.mjs` strips the `hooks:` block from installed companion `SKILL.md` frontmatter (`stripFrontmatterHooks`). Plugin trust in general is in [plugin-trust-model.md](plugin-trust-model.md).

## Studio and Tauri surfaces

- The Studio Hooks tab (`src/components/studio/HooksTab.tsx`) is read-only. It renders `src/lib/generated/hooks-catalog.json`, produced by `npm run generate:hooks` (`scripts/generate-hooks-catalog.mjs`) from `prompts/settings.json`, the hook scripts and the curated `HOOK_COPY` text in the generator. `npm run build` regenerates the catalog in its `prebuild` script. `npm run generate:hooks:check` reports a stale committed catalog. It runs in CI: the _Unit Tests_ job in `.github/workflows/test.yml` runs `npm run lint:prompts`, which runs `npm run check:generated`, which runs `generate:hooks:check`. The catalog embeds each registered script's source, so editing a registered script, not only `settings.json`, needs a regenerated catalog or that job fails.
- The Tauri commands `list_hooks`, `toggle_hook` and `get_hook_manifest` (`src-tauri/src/commands/skill.rs`) list hooks from `prompts/settings.json` and store disable flags in `<app data>/hook-manifest.json`. `src/stores/resourceConfigStore.ts` calls them through the wrappers in `src/lib/ipc/skills.ts`. The sidecar never reads `hook-manifest.json`, so a disable flag does not stop a hook.

## Unregistered modules in `hooks/`

These files are not referenced by `prompts/settings.json` and have no production importer; tests import some of them. Re-check with `rg -l "createKeywordContextHook|createProjectDetectHook|createProjectAutoDetectHook|createProtectionHook|createSubagentStartHook|createSessionStartHook|createStopHook" src-tauri/sidecar src -g '!node_modules'`, which lists only the defining files, their `.d.mts` stubs, and `engine/pi-hooks.mjs`, which names `createStopHook` in a comment.

| File | Exports | Status |
| --- | --- | --- |
| `hooks/lifecycle-hooks.mjs` | `createSessionStartHook`, `createPreCompactHook`, `createStopHook`, `createSessionEndHook` | Not called. See [ADR-008](../adr/ADR-008-pi-only-runtime.md) for what this left unwired |
| `hooks/protection-hook.mjs` | `createProtectionHook` | Not called |
| `hooks/keyword-context-hook.mjs` | `createKeywordContextHook` | Not called |
| `hooks/project-detect-hook.mjs`, `hooks/project-auto-detect-hook.mjs` | `createProjectDetectHook`, `createProjectAutoDetectHook` | Not called; `createProjectDetectMiddleware` covers project detection |
| `hooks/subagent-lifecycle-hook.mjs` | `createSubagentStartHook`, `createSubagentStopHook` | Not called |

`createLifecycleMiddleware` in `engine/pi-hooks.mjs` is also defined with no caller. Support modules that are in use: `hooks/context/*.mjs` (imported by `para-context-hook.mjs`), `hooks/document-guard.mjs`, and the three `*-core.mjs` evaluator cores.

## Changing hooks safely

1. **Add a command hook.** Put the script in `hooks/`, register it in `prompts/settings.json` as `node "$ORION_SIDECAR_DIR/hooks/<name>.mjs"` with a `timeout`, then run `npm run generate:hooks` and commit `src/lib/generated/hooks-catalog.json`, or CI's `lint:prompts` step fails. Any other command shape is skipped.
2. **Compare tool names case-insensitively** inside the script and read the path from `tool_input.path` as well as `tool_input.file_path`. Pi's file tools pass `params.path` (`engine/pi-sandbox/fs-wrappers.mjs`). A script that compares against `Write` or reads only `file_path` returns `{}` on every Pi call.
3. **Return the shape the event honours.** `UserPromptSubmit` and `PostToolUse` read only `hookSpecificOutput.additionalContext`; `PreToolUse` reads only a deny. Anything else, and any output from `SessionStart`, `PostToolUseFailure`, `Stop` or `SessionEnd`, is dropped without a log line.
4. **Take context from stdin, not the environment.** The child has no vault root, database path or session type. Do not locate `prompts/` by climbing from `hooks/`: that matches the repository layout, while the bundle maps `sidecar/` and `prompts/` as separate resource entries (`src-tauri/tauri.conf.json`).
5. **Do not rely on a hook for enforcement.** Every failure fails open. Blocking rules belong in the permission layer.
6. **Keep timeouts small.** Hooks in an event run in sequence and block the turn.
7. **Model calls go through the trusted evaluator service**, never from a hook child, which has no credentials. Add a method on the service and a basename entry in `EVALUATOR_SCRIPT_METHODS`.
8. **Never add hook loading from the vault or a plugin** without a trust decision; today only the bundled file is read.
9. **To run a session without hooks, check both profiles.** `hookProfile: 'none'` suppresses hooks only in package mode or when passed straight to `piAgentQuery`; a `runPiSession` caller that also sets `packageProfile: 'none'` still gets the inline hook extension.

## Key files

| Path | Owns |
| --- | --- |
| `prompts/settings.json` | Command hook registrations |
| `src-tauri/sidecar/engine/pi-hook-adapter.mjs` | `loadHooksConfig`, `createOrionHookExtension`, matcher, spawn, evaluator interception, vault-index calls, context pruning |
| `src-tauri/sidecar/hooks/trusted-evaluator-service.mjs` | In-process evaluator binding and methods |
| `src-tauri/sidecar/hooks/*-core.mjs` | Evaluator prompts, guards and verdict parsing |
| `src-tauri/sidecar/hooks/*-hook.mjs` | Hook scripts (registered and unregistered) |
| `src-tauri/sidecar/hooks/context/` | Context builders for `para-context-hook.mjs` |
| `src-tauri/sidecar/orion-pi-runtime/extensions/orion-runtime.mjs` | Installs the hook extension in package mode |
| `src-tauri/sidecar/engine/pi-session.mjs` | Installs the hook extension in inline mode; `hookProfile` check |
| `src-tauri/sidecar/engine/pi-session-host.mjs` | Loads hooks for package mode; `runPiCompletion`; subagent `hooksConfig: {}` |
| `src-tauri/sidecar/engine/pi-query-lifecycle.mjs` | `runPiAgentQuery`, the fresh-path call into `piAgentQuery` (does not forward `hookProfile`) |
| `src-tauri/sidecar/engine/pi-hooks.mjs` | Tool middleware: env isolation, project detection, `applyMiddleware` |
| `src-tauri/sidecar/query/compose-pi-tool-middleware.mjs` | Middleware order and fail-closed composition |
| `src-tauri/sidecar/query/session-config.mjs` | `mergeSettings` (user settings merge into the runtime config dir) |
| `src-tauri/sidecar/permissions/run-policy-context.mjs` | `buildSafeChildEnv` for hook children |
| `src-tauri/src/sidecar/config.rs` | Sets `CLAUDE_PROJECT_DIR` and `ORION_SIDECAR_DIR` |
| `src-tauri/src/commands/skill.rs` | `list_hooks`, `toggle_hook`, `get_hook_manifest` |
| `scripts/generate-hooks-catalog.mjs` | Studio hooks catalog |

## Related docs

- [child-process-environment.md](child-process-environment.md): the environment floor for hook children
- [orion-pi-runtime.md](orion-pi-runtime.md): the runtime package that installs the hook extension
- [sidecar-overview.md](sidecar-overview.md): the query lifecycle around the hooks
- [vault-index.md](vault-index.md): the vault-index write guard and enqueue hook
- [orion-isolation-architecture.md](orion-isolation-architecture.md): why only `prompts/` config is loaded
- [plugin-trust-model.md](plugin-trust-model.md): plugin trust
- [sdk-sandbox-and-permissions.md](sdk-sandbox-and-permissions.md): the permission layer
- [ADR-008](../adr/ADR-008-pi-only-runtime.md): the Pi-only runtime decision and the hooks it left dormant
