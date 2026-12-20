> Last verified against code: **2026-11-11**.

# CCW workflows and the orion-tools MCP server

This doc covers `src-tauri/sidecar/ccw/`: the built-in `orion-tools` tool server it provides to every query, the external coding-CLI runner (Gemini, Qwen, Codex, Claude, OpenCode), the `ccw` command-line tool, the files CCW keeps under `.orion/ccw/`, and the assets the app copies into every vault. Read it before adding or renaming an `orion-tools` tool, before touching delegation or CLI execution, or when a vault contains `AGENTS.md`, `GEMINI.md`, `QWEN.md` or `.codex/` and you need to know where they came from. The table of all built-in servers is in [builtin-mcp-servers.md](builtin-mcp-servers.md). The `orion` CLI groups that call into CCW are in [orion-cli.md](orion-cli.md). The environment a launched CLI receives is in [child-process-environment.md](child-process-environment.md). The permission and sandbox flow is in [sdk-sandbox-and-permissions.md](sdk-sandbox-and-permissions.md). The vault layout is in [vault-directory-conventions.md](vault-directory-conventions.md).

Sidecar paths below are relative to `src-tauri/sidecar/` unless they start with `src-tauri/` or `src/`.

## What CCW is in this codebase

The code expands CCW as "Claude Code Workflows" (`ccw/index.mjs`). Many modules carry a `Ported from CCW` header naming the CCW source file they were ported from (`rg -l "Ported from" src-tauri/sidecar/ccw --glob '!**/assets/**'` lists them). CCW is not a separate runtime and has no session type of its own. It reaches the product in four ways:

| Surface | Runs in | Entry point |
| --- | --- | --- |
| The `orion-tools` MCP server | The sidecar host, inside every chat, cron and autopilot query | `buildOrionToolsToolDefs` in `ccw/orion-tools-mcp-server.mjs` |
| External coding-CLI execution | The sidecar host (MCP tools) or a Bash child (`orion` / `ccw` CLI) | `execute` in `ccw/cli/executor.mjs` |
| The `ccw` CLI | A Bash child: `bin/ccw` runs `ccw/cli/ccw-cli.mjs` | `main` in `ccw/cli/ccw-cli.mjs` |
| Vault asset scaffolding | Rust, on vault initialisation | `ensure_ccw_assets` in `src-tauri/src/commands/vault.rs` |

To list every sidecar module outside `ccw/` that imports CCW code, run:

```bash
rg -n "ccw/(services|tools|cli|hooks|orion-tools)" src-tauri/sidecar --glob '!**/ccw/**' --glob '!**/node_modules/**' --glob '*.mjs'
```

## What `ccw/` contains

`ls src-tauri/sidecar/ccw/` lists it:

| Path | Holds |
| --- | --- |
| `orion-tools-mcp-server.mjs` | The `orion-tools` server factory and `buildOrionToolsToolDefs` |
| `index.mjs` | A barrel that re-exports paths, constants, hooks and services. No sidecar module imports it. |
| `types.mjs` | Shared constants (`LoopStatus`, `CliTool`, `KEYWORD_PRIORITY` and others) |
| `config/paths.mjs` | Vault-aware path resolution for `.orion/ccw/` (`getCcwRoot`, `getCcwProjectPaths`, `pathToFolderName`, `ensureCcwDir`) |
| `cli/` | The external-CLI runner (`executor.mjs`, `command-builder.mjs`, `output-converter.mjs`, `state.mjs`, `tool-registry.mjs`, `resume-strategy.mjs`, `session-policy.mjs`, `shell-utils.mjs`) and the `ccw` CLI (`ccw-cli.mjs`) |
| `services/` | Delegation (`delegation-manager.mjs`), in-process runs (`cli-runner.mjs`), the workflow session store (`session-manager.mjs`), the team message bus (`team-msg.mjs`), and orchestration services (flows, queue scheduler, modes, checkpoints, session state, `ccw-subquery.mjs`) |
| `tools/` | File tools, outline parser, context cache and packer, module-analysis tools, spec tools, documentation generators, loop managers, code graph and index helpers |
| `hooks/` | Keyword, context-limit and user-abort detectors |
| `assets/` | Non-code files copied into vaults (see Vault asset scaffolding). `find src-tauri/sidecar/ccw/assets -type f \| wc -l` counts them. |

`assets/` ships in the app because `src-tauri/tauri.conf.json` bundles the whole `sidecar/` folder (see [tauri-resource-bundling.md](tauri-resource-bundling.md)).

## The `orion-tools` MCP server

### How it is built

1. `buildNeutralMcpCatalog` (`query/neutral-mcp-catalog.mjs`) imports `ccw/orion-tools-mcp-server.mjs` and calls `buildOrionToolsToolDefs({ log, cwd: effectiveCwd, getRequestId: () => id })`.
2. `buildOrionToolsToolDefs` runs the factory `createOrionToolsMcpServer` with a capturing `tool()` and a pass-through `createSdkMcpServer`, so it returns raw definitions (`name`, `description`, Zod `schema`, `handler`, `annotations`). No SDK object is created.
3. The catalog stores the definitions as the `orion-tools` group in `internalToolGroups` and adds `orion-tools` to `internalServerNames`. If the import or the factory throws, the catalog logs `Failed to initialize Orion tools MCP` and the query runs without the server.
4. The Pi bridge exposes each tool as `mcp__orion-tools__<name>`, or behind the `mcp` proxy tool on OpenAI Responses routes (AGENTS.md Gotcha 9). `extractMcpToolDefs` in `engine/mcp-bridge.mjs`, which `buildPiCustomTools` calls, also builds the group with `buildOrionToolsToolDefs`. How the two sources are combined is in [builtin-mcp-servers.md](builtin-mcp-servers.md).

Every tool handler runs in the sidecar process. `delegate_to_cli` and `execute_cli_inprocess` launch an external coding CLI, and `detect_changed_modules` runs `git`; the other tools spawn nothing. The cron executor (`cron/executor.mjs`), the autopilot dispatcher (`autopilot/dispatcher.mjs`) and `ccw/services/ccw-subquery.mjs` list `orion-tools` among their internal servers too.

### Tool inventory

`rg -n -A1 '= tool\($' src-tauri/sidecar/ccw/orion-tools-mcp-server.mjs` lists the registered names. `cwd` below is the `cwd` passed to the factory (the query's effective working directory).

| Tool | Handler | What it reads or writes | Annotations |
| --- | --- | --- | --- |
| `edit_file` | `editFile`, `ccw/tools/edit-file.mjs` | Text replacement (`update` mode) or line operations (`line` mode) on an existing file; `dryRun` previews | readOnly false, destructive false |
| `write_file` | `writeFile`, `ccw/tools/write-file.mjs` | Creates or overwrites a file; optional parent-directory creation and timestamped backup | readOnly false, destructive false |
| `read_file` | inline, over `readFileContent` (`ccw/tools/file-reader.mjs`) | One file with `offset`/`limit` line paging; binary files return a one-line marker | readOnly true |
| `read_many_files` | `readManyFiles`, `ccw/tools/read-many-files.mjs` | Files and directories with glob, content regex, depth and count limits | readOnly true |
| `read_outline` | inline, over `parseOutline` (`ccw/tools/outline-parser.mjs`) and `detectLanguage` (`ccw/tools/outline-queries.mjs`) | Symbol outline of one source file; unsupported extensions return an error | readOnly true |
| `context_cache` | inline, over `getContextCacheStore` (`ccw/tools/context-cache-store.mjs`) and `handlePack` (`ccw/tools/context-packer.mjs`) | Ops `pack`, `read`, `status`, `release`, `cleanup` on an in-memory cache keyed by `session_id`. The store is a module-level singleton shared by every query in the host process. An entry lives until its TTL (default 30 minutes) expires, it is released, the oldest entry is evicted because the store is full, or the sidecar exits. `pack` resolves patterns against `cwd`. | readOnly false |
| `get_modules_by_depth` | `getModulesByDepth`, `ccw/tools/get-modules-by-depth.mjs` | Directory scan grouped by depth | readOnly true |
| `classify_folders` | `classifyFolders`, `ccw/tools/classify-folders.mjs` | Labels folders `code`, `navigation` or `skip`, from a path or from piped `get_modules_by_depth` output | readOnly true |
| `detect_changed_modules` | `detectChangedModules`, `ccw/tools/detect-changed-modules.mjs` | Runs `git` in the given directory, with a modification-time fallback | readOnly true |
| `session_manager` | `sessionManager`, `ccw/services/session-manager.mjs` | Ops `init`, `list`, `read`, `write`, `update`, `archive`, `mkdir`, `delete`, `stats` on workflow session files under `.orion/ccw/projects/<project-id>/sessions/` for `cwd` | destructive true |
| `team_msg` | `teamMsg`, `ccw/services/team-msg.mjs` | Ops `log`, `read`, `list`, `status`, `delete`, `clear`, `broadcast`, `get_state` on `.orion/ccw/projects/<project-id>/messages/<session-id>/messages.jsonl` and `meta.json` | readOnly false, destructive false |
| `delegate_to_cli` | `startDelegation`, `ccw/services/delegation-manager.mjs` | Starts an external CLI in the background and returns a `delegationId` at once | openWorld true |
| `execute_cli_inprocess` | `startCliRun`, `ccw/services/cli-runner.mjs` | Runs an external CLI and returns its result envelope when it exits | openWorld true |
| `cancel_delegation` | `cancelDelegation`, `ccw/services/delegation-manager.mjs` | Cancels a background delegation | destructive true |
| `check_delegations` | `listActiveDelegations`, `ccw/services/delegation-manager.mjs` | Lists active delegations with elapsed time | readOnly true |

The factory builds the last four, in table order, inside one `try`. If building one of them throws, it logs `Failed to initialize delegation tools`; the tools built before it still ship, and that tool and the ones after it are left out.

`session_manager` keeps a flat optional schema with `.passthrough()`. A discriminated union would emit JSON-Schema `oneOf`, which the OpenAI Responses strict validator rejects, and the tool would then move behind the `mcp` proxy (comment in `createOrionToolsMcpServer`).

### Result and error contract

Handlers that return `{ success, result, error }` are wrapped by `wrapHandler`: `success: false` becomes an MCP text result with `isError: true` and the error text; a thrown error becomes `Unexpected error: <message>` with `isError: true`. The inline handlers follow the same shape. A tool never throws into the bridge.

### Path confinement

`edit_file`, `write_file`, `read_file`, `read_many_files`, `read_outline`, `get_modules_by_depth`, `classify_folders` (with `path`) and `detect_changed_modules` pass their path through `validatePath` (`ccw/cli/shell-utils.mjs`). When `ORION_VAULT_ROOT` is set, `validatePath` gets it as `baseDir` and rejects a path that resolves outside it, before and after following symlinks (`Path traversal outside base directory`, `Symlink resolves outside base directory`). When `ORION_VAULT_ROOT` is unset there is no base directory and any path is accepted. A relative path resolves against the sidecar process's working directory, not the query's `cwd` (`resolvePath` in the same file). The post-symlink check runs only when the path already exists, so a new file is checked lexically only. `context_cache` `pack` confines matches to `cwd` through `isPathAllowed` in `ccw/tools/context-packer.mjs`, a string-prefix comparison that does not resolve symlinks.

`session_manager` and `team_msg` build their paths from the model-supplied `session_id`. `session_manager` rejects any id outside `^[a-zA-Z0-9_-]+$` (`validateSessionId`) and any `file_path` containing `..`. `team_msg` does not validate `session_id`: it is joined into `.orion/ccw/projects/<project-id>/messages/<session_id>/` as given, and its `clear` op removes that directory recursively (`opClear` in `ccw/services/team-msg.mjs`).

On top of this, the bridge runs `enforceWriteSandbox` (`engine/mcp-bridge.mjs`) on `orion-tools` tools named `write_file`, `edit_file`, `delete_file` or `move_file`, on both the bridged route and the `mcp` proxy route (`engine/internal-mcp-manager.mjs`). It reads the path from the `path`, `filePath` or `targetPath` argument and applies the per-query sandbox policy's write floor. With no policy passed it logs a `WARN` and allows the call. `session_manager` and `team_msg` also write files but are outside that name pattern. Per-tool permission decisions for internal servers are covered in [sdk-sandbox-and-permissions.md](sdk-sandbox-and-permissions.md).

## External CLI execution

`execute(params, deps)` in `ccw/cli/executor.mjs` is the one place that launches an external coding CLI.

1. **Validate.** `tool` must be one of `gemini`, `qwen`, `codex`, `claude`, `opencode` (`SUPPORTED_TOOLS`), enabled in the tool registry (`isToolEnabled`, `ccw/cli/tool-registry.mjs`), and found on `PATH` (`checkToolAvailability`, `ccw/cli/command-builder.mjs`). Each failure throws with a message that names the tool.
2. **Working directory.** A `dir` is validated with `validatePath`, confined to the vault root when one is active, and must exist. With no `dir` the process working directory is used.
3. **Instruction files.** `ensureToolConfig` writes `GEMINI.md`, `AGENTS.md` (Codex) or `QWEN.md` at the vault root from templates in `executor.mjs` if the file is absent. For `codex` it also copies `assets/codex/agents/`, `skills/` and `config.toml` into `<vault>/.codex/` when each is absent, and writes `<vault>/.codex/.version`. Nothing is written for `claude` or `opencode`.
4. **Resume.** A `sessionId` that matches a stored execution selects a resume strategy (`selectResumeStrategy`, `ccw/cli/resume-strategy.mjs`): native resume flags, or the prior turns concatenated into the prompt.
5. **Command.** `buildCommand` builds the per-tool argv and output format.
6. **Spawn.** The child gets `buildSpawnEnv()` (see [child-process-environment.md](child-process-environment.md)). Where the OS sandbox is available (not Windows, `isSandboxAvailable()` true), the argv is quoted with `quoteArg`, wrapped by `wrapCommand` and run as `/bin/sh -c <wrapped>` under a policy from `buildPolicy`. The base policy (`BUILTIN_DEFAULTS` in `engine/pi-sandbox/policy-loader.mjs`) already allows writes to the built-in roots (`resolveBuiltInRoots` in `engine/pi-sandbox/known-folders.mjs`: the vault, the OS temp folders, and whichever of Desktop, Documents and Downloads exist) and keeps the secret-path deny floor. The same policy carries the network `allowedDomains` list. Mode `write` adds the working directory to `allowWrite`; every other mode, including `analysis`, `review` and `auto`, adds nothing. So `analysis` mode does not make the CLI read-only: it can still write anywhere under the built-in roots.
7. **No sandbox.** If the sandbox is unavailable and the caller passed no `canUseTool`, `execute` throws `refusing to spawn unsandboxed CLI`. If it passed one, the user is asked through the synthetic tool name `ccw-cli-spawn`; a denial throws, a grant spawns unsandboxed.
8. **Concurrency.** After the spawn, the run registers with the process-wide session tracker (`getSessionTracker`, `ccw/cli/session-policy.mjs`). It allows 3 concurrent executions per process (`CCW_MAX_SESSIONS`) and the tools in `CCW_ALLOWED_TOOLS` (default: all five). Over the limit, `register` throws and `execute` fails with `Failed to spawn '<tool>': Session limit reached`; the child that was already spawned is not killed or tracked.
9. **Stream.** stdout and stderr are parsed into units (`createOutputParser`, `ccw/cli/output-converter.mjs`), normalised by `normalizeCliUnit` (`engine/event-normalizer.mjs`) and emitted at most once per 50 ms per request id (`throttledEmit`). A unit that arrives inside the window replaces the pending one, so intermediate units are dropped; `flushEmit` emits the last unit on exit. The window and the pending unit are keyed by request id only, so concurrent runs started by one query share them.
10. **Finish.** A timeout (`params.timeoutMs`, default 10 minutes) kills the child, and the run is then judged by the same exit rule as any other. On close the execution record is saved under `.orion/ccw/executions/` and the turn appended under `.orion/ccw/conversations/` (`ccw/cli/state.mjs`). A non-zero exit still counts as success when stdout is non-empty or an agent-message or thought unit was parsed, and stderr has no fatal marker (`FATAL`, `Authentication failed`, `API key`, `rate limit exceeded`).

No caller of `execute`, `startDelegation` or `startCliRun` passes `canUseTool` (`rg -n "canUseTool" src-tauri/sidecar/ccw src-tauri/sidecar/cli src-tauri/sidecar/vault-index` shows it only in the executor, the two service modules that forward it, and `FlowExecutor`, which nothing in production constructs). On a host without the OS sandbox (Windows, or macOS/Linux when sandbox-runtime reports unavailable) every path below fails at step 7.

### The ways a CLI gets run

`rg -n "ccw/cli/executor.mjs|startDelegation\(|startCliRun\(" src-tauri/sidecar --glob '!**/node_modules/**'` lists the callers.

| Entry point | Process | Where emitted events go | Returns | Cancelled by |
| --- | --- | --- | --- | --- |
| `delegate_to_cli` tool | Sidecar host | `protocol/emit.mjs` writes to the host stdout, which Rust reads | `{ delegationId, tool, status: "started", message }` at once; a `delegationComplete` event later | `cancel_delegation`, host shutdown, crash sweep, and as a side effect any cancel that kills the same query's children (below) |
| `execute_cli_inprocess` tool | Sidecar host | Same | The result envelope (`success`, `executionId`, `tool`, `exitCode`, `durationMs`, `output`) when the CLI exits | Closing the query's active handle (`cancelActiveCliRunsForRequest` in `query/handler.mjs`), crash sweep |
| `orion delegate` (`cli/commands/delegate.mjs`) | Bash child | The `orion` process's own stdout, not the host's | `{ delegationId, tool, status }` | Only from inside that same process. A later `orion delegate cancel` runs in a new process whose delegation map is empty, so it returns `cancelled: false`. |
| `orion cli` (`cli/commands/cli-direct.mjs`), `ccw cli` | Bash child | `orion cli` passes a local `emit` that writes progress to stderr; `ccw cli` passes a no-op `emit` | The executor result as JSON on stdout | No cancel entry point; the executor timeout ends a hung run |
| `orion para discover`, `plan-task`, `plan-tasks`, `execute` (`cli/commands/para-*.mjs`) | Bash child | No-op or JSON-mode stdout | Used by the command's own workflow | No cancel entry point. `para-execute.mjs` runs steps through `QueueScheduler` with mode `auto` and a 10-minute timeout per task. |
| Vault Index proposals: `orion para index propose` or `repair` with `--tool` (`runCcwProposal` in `vault-index/proposal-runner.mjs`) | Bash child | No-op `emit` | The CLI's text output, parsed as the proposal | No cancel entry point; mode `analysis`, default timeout 120 seconds |

Defaults differ: `delegate_to_cli` uses the query's `cwd` when `dir` is omitted; `execute_cli_inprocess` passes no default, so `startCliRun` uses the sidecar process's working directory, which step 2 rejects when a vault is active and that directory is outside it. `delegate_to_cli` gives the run a 30-minute timeout; the other paths use the executor default of 10 minutes unless the caller sets one.

Background delegations outlive the query that started them. `cancel_delegation` and `killAllDelegations` (host shutdown in `sdk-runner.mjs`, and `performCrashSweep` in `crash-sweep.mjs`) end them early. Both `delegate_to_cli` and `execute_cli_inprocess` track their child under the query's id (`getRequestId`), and `cancelDelegation` and `cancelCliRun` kill every tracked child process for that id (`killQueryProcesses`), not only the run's own child. So cancelling one delegation also kills the query's other delegations and in-process runs, and closing a query that still has an in-process run (`cancelActiveCliRunsForRequest`) also kills that query's delegations. A delegation killed this way was not itself cancelled, so when its process exits it emits a normal `delegationComplete` with status `completed` or `failed` (step 10 decides which).

The delegation map is module-level. `check_delegations` lists the running delegations of every query in the host, each with its `requestId`, and `cancel_delegation` accepts any listed `delegationId`, not only the calling query's.

### Events

| Event `type` | Emitted by | Rust variant (`src-tauri/src/sidecar/events.rs`) | Webview channel (`src-tauri/src/sidecar/registry/routing.rs`) |
| --- | --- | --- | --- |
| `orionAgentMessage`, `orionThought`, `orionToolCall`, `orionToolResult`, `orionProgress`, `orionMetadata`, `orionStdout`, `orionCliOutput` | `normalizeCliUnit` through `throttledEmit` / `flushEmit` | The matching `Orion*` variants | `orion://cli/*` |
| `orionCliOutput` with `status` and `summary` | `startDelegation`, `startCliRun` (running), `killAllRuns` (stopped) | `OrionCliOutput` | `orion://cli/output` |
| `delegationComplete` | `delegation-manager.mjs` on finish, failure, cancel and sweep | `DelegationComplete` | `orion://delegation/complete` |
| `orionFlowUpdate`, `orionQueueUpdate`, `orionLoopUpdate` | `FlowExecutor`, `QueueScheduler`, `LoopManager` through their injected `emit` | `OrionFlowUpdate`, `OrionQueueUpdate`, `OrionLoopUpdate` | `orion://ccw/flow-update`, `queue-update`, `loop-update` |

The `OrionCliOutput` variant declares `id`, `tool`, `unit`, `source`, `transactionId` and `subagentSessionId`. The `status`, `summary` and `executionId` fields on the running and stopped emits are not among them. Adding or changing a field means the six-site checklist under **Add IPC Event Type** in [AGENTS.md](../../AGENTS.md).

## CCW files in the vault

Write paths come from `requireVaultRoot()` and return nothing when no vault is active; the caller then skips the write. `team_msg` is the exception: with no vault it writes under the read path instead (`ensureLogFile`, `writeTeamMeta`). Read paths come from `getOrionHome()`, which falls back to `~/Orion` (`lib/paths.mjs`). `<project-id>` is `pathToFolderName(projectPath)`: the absolute path with separators turned into dashes, cut to 100 characters with a SHA-256 suffix when longer.

| Path under `<vault>/.orion/` | Written by | When |
| --- | --- | --- |
| `ccw/claude-cli/`, `ccw/workflows/`, `ccw/personal/`, `ccw/.version`, `specs/` | `ensure_ccw_assets` (Rust) | Vault initialisation, when absent |
| `ccw/projects/<project-id>/sessions/` | `session_manager` | Tool call |
| `ccw/projects/<project-id>/messages/<session-id>/` | `team_msg` | Tool call |
| `ccw/projects/<project-id>/{flows,loops,checkpoints,session-state,modes}/` | Flow, loop, checkpoint, session-state and mode-registry services | Only when those services run (see Orchestration modules) |
| `ccw/executions/<id>.json`, `ccw/conversations/<id>.json` | `saveExecution`, `appendTurn` (`ccw/cli/state.mjs`) | Every CLI execution while a vault is active |
| `ccw/cli-tools.json` | `ccw/cli/tool-registry.mjs` | When the tool registry saves |

The spec and documentation tools do not use these helpers. They resolve `.orion/...` against a project path instead: `ccw spec` uses `--dir`, else `ORION_VAULT_ROOT`, else the process working directory, and writes `.orion/ccw/.spec-index/` there (`ccw/tools/spec-index-builder.mjs`). `ccw docs generate` and `ccw docs ddd` use `--dir`, else the working directory, and write under `.orion/ccw/docs/<project>/` and read `.orion/ccw/.doc-index/doc-index.json` there (`ccw/tools/generate-module-docs.mjs`, `ccw/tools/generate-ddd-docs.mjs`). These land in the vault only when that path is the vault root.

Outside `.orion/`, the executor writes `<vault>/AGENTS.md`, `GEMINI.md`, `QWEN.md` and `<vault>/.codex/` as described in External CLI execution step 3.

## Vault asset scaffolding

`ensure_vault_dirs` (`src-tauri/src/commands/vault.rs`) calls `ensure_ccw_assets(vault_root)` after it registers the vault. The webview calls `ensure_vault_dirs` through `ensureVaultDirs` (`src/lib/ipc/vault.ts`) from `initVault` in `src/components/providers/VaultProvider.tsx`, so scaffolding runs each time the vault provider initialises.

1. `resolve_ccw_assets_dir` looks for `sidecar/ccw/assets` and then `src-tauri/sidecar/ccw/assets` under the selected runtime root, and accepts a directory only if it resolves inside that root. If neither exists it logs `CCW assets dir not found — skipping scaffolding` and returns success.
2. `validate_asset_tree_has_no_symlinks` rejects a bundled tree that contains a symlink. That error fails `ensure_vault_dirs`.
3. When `assets/.version` exists, it compares it with `<vault>/.orion/ccw/.version`. On a mismatch it deletes `.orion/ccw/{claude-cli,codex,ccw-config,gemini,qwen}` where present.
4. It copies each group only when the destination does not exist (step 5 runs just before the `specs` copy):

| Source under `ccw/assets/` | Destination in the vault |
| --- | --- |
| `codex/AGENTS.md` | `AGENTS.md` |
| `gemini/GEMINI.md` | `GEMINI.md` |
| `qwen/QWEN.md` | `QWEN.md` |
| `codex/` except `AGENTS.md` | `.codex/` |
| `claude-cli/` | `.orion/ccw/claude-cli/` |
| `ccw-config/specs/` | `.orion/specs/` |
| `ccw-config/workflows/` | `.orion/ccw/workflows/` |
| `ccw-config/personal/` | `.orion/ccw/personal/` |

5. Legacy specs: if `.orion/ccw/specs/` exists it is copied to `.orion/specs/` (when that is absent), then removed (a removal failure only logs a warning), and `.orion/ccw/.spec-index/specs.index.json` is deleted.
6. It writes the bundled `.version` into `.orion/ccw/.version` when the version changed or the vault had none.

Copy failures return an error and fail `ensure_vault_dirs`. Claude CLI assets go to `.orion/ccw/claude-cli/` and never to `<vault>/.claude/` (no step in `ensure_ccw_assets` writes there; the `vault.rs` test that asserts it runs against the test-only copy described under Changing it safely).

Because every copy is skipped when the destination exists, a version change re-copies only `.orion/ccw/claude-cli/`. The root files, `.codex/`, `.orion/specs/`, `.orion/ccw/workflows/` and `.orion/ccw/personal/` keep whatever the vault already has.

Separately, `populate_sidecar_env_candidate` (`src-tauri/src/sidecar/config.rs`) requires `<sidecar>/ccw/assets/ccw-config` to exist inside the runtime root and sets `ORION_ASSETS_DIR` to it. If the folder is missing, the sidecar launch fails with `CCW assets directory is missing or escapes the selected runtime root`. No sidecar module reads `ORION_ASSETS_DIR`; `query/handler.mjs` only names it in a comment.

### What reads the scaffolded files

- `.orion/specs/` (falling back to a legacy `.orion/ccw/specs/`) and `.orion/ccw/personal/` are read by `ccw/tools/spec-index-builder.mjs` (the `ccw spec` subcommands), under the project path described in CCW files in the vault. The `personal` dimension also scans `~/.orion/ccw/personal/` in the user's home directory.
- `.orion/ccw/claude-cli/` and `.orion/ccw/workflows/` are named only inside the asset files themselves. `rg -l "ccw/claude-cli|ccw/workflows" src-tauri/sidecar --glob '!**/assets/**' --glob '!**/node_modules/**'` finds no runtime reader.
- `AGENTS.md`, `GEMINI.md`, `QWEN.md` and `.codex/` are discovered by the external CLIs when they run with a working directory inside the vault.
- The vault-root `AGENTS.md` is also picked up by Orion's own Pi sessions: `loadOrionContextFiles` (`engine/pi-session.mjs`) probes the vault root for `AGENTS.md` before `CLAUDE.md` whenever the working directory is not the vault root, and loads only the first it finds. `ensure_vault_dirs` writes a vault-root `CLAUDE.md` before it scaffolds `AGENTS.md`, so a scaffolded vault has both and the vault-root `CLAUDE.md` is not loaded on that path. Load order is covered in [vault-path-model.md](vault-path-model.md).

## The `ccw` CLI

`bin/ccw` is a shell wrapper that runs `node ccw/cli/ccw-cli.mjs "$@"` with the `node` found on `PATH`; `bin/ccw.cmd` is the Windows counterpart. When the Node binary resolves, Rust puts `<sidecar>/bin` on the host `PATH` next to the Node directory (`src-tauri/src/sidecar/config.rs`), so a Bash tool call can run `ccw` by name. The `orion` CLI reaches it two ways: `cli/commands/ccw-proxy.mjs` spawns `bin/ccw <group>` for the proxied groups, and `runCcwTool` in `cli/lib/ccw-tools.mjs` runs `ccw-cli.mjs` for the `para` workflow commands. [orion-cli.md](orion-cli.md) lists which groups go where.

- **Subcommands.** `main` in `ccw-cli.mjs` routes `cli`, `status`, `executions`, `transcript`, `session`, `team`, `stats`, `modules`, `classify`, `changes`, `edit`, `write`, `read-many`, `spec`, `docs`, `outline`, `context`, `index`, `deepwiki`, `graph`. `rg -n "case '" src-tauri/sidecar/ccw/cli/ccw-cli.mjs` lists them with their sub-operations.
- **Vault root.** Bash strips `ORION_VAULT_ROOT`. `loadCliConfig` reads the JSON file named by `ORION_CLI_CONFIG` and restores `vaultRoot` into `process.env.ORION_VAULT_ROOT`, so the CCW path helpers resolve the vault. Without `ORION_CLI_CONFIG`, writes that need a vault are skipped and reads fall back to `~/Orion`.
- **Output.** Results go to stdout as indented JSON. Errors go to stderr as `{ "error": ..., "details"?: ... }` with exit code 1. An unknown command prints the command list.

## How CCW relates to a normal query

A CCW tool call is an ordinary tool call inside an ordinary query: chat, cron or autopilot. There is no CCW session, no CCW conversation row and no separate billing. "Session" inside CCW means a workflow session folder written by `session_manager` or a team-bus session in `team_msg`, both keyed by a model-chosen `session_id`.

The Pi session host knows an `entrypoint: 'ccw'`. Its only caller is `executeCcwSubquery` in `ccw/services/ccw-subquery.mjs`, which runs a `sessionType: 'utility'` session with `packageProfile: 'none'`, `hookProfile: 'none'` (not honoured on this path: with no runtime package `pi-session.mjs` builds its inline loader, and `runPiAgentQuery` does not forward `hookProfile`, so the default `standard` hook extension is installed), `userAvailable: false`, a background run policy from `mintBackgroundRunPolicyContext`, no events to the webview, and `usageReportPrefix: false` so it reports no usage. Analysis-mode steps get `capabilities: { file_edit_mode: 'read_only' }`. The default timeout is 5 minutes (exit code 124 on timeout). `rg -n executeCcwSubquery src-tauri/sidecar --glob '!**/node_modules/**'` shows no caller outside its own module.

`buildNeutralMcpCatalog` also builds a mode registry (`createModeRegistry`, `ccw/services/mode-registry.mjs`) and returns it as `ccwModeRegistry`. Construction only binds paths; no sidecar module reads `ccwModeRegistry` from the catalog.

### Orchestration modules

| Module | Reached from |
| --- | --- |
| `services/queue-scheduler.mjs` (`QueueScheduler`) | `orion para execute` (`cli/commands/para-execute.mjs`), with `execute` as its step runner, in the CLI process. Its emits go to that process's stdout (printed only with `--json`). |
| `services/flow-executor.mjs`, `tools/loop-manager.mjs` and the loop state and task managers | Only `ccw/index.mjs` and tests |
| `tools/queue-control.mjs`, `tools/flow-crud-tool.mjs`, `tools/command-registry.mjs` | No importer outside tests |
| `services/checkpoint.mjs`, `session-end.mjs`, `session-state.mjs`, `hook-context.mjs`, `launch-registry.mjs`, `instruction-assembler.mjs`, `mode-workflow-map.mjs` | Only `ccw/index.mjs`, other CCW modules and tests |
| `hooks/keyword-detector.mjs` | `hooks/keyword-context-hook.mjs`, whose `createKeywordContextHook` has no caller |

Re-run the importer command in What CCW is in this codebase before relying on this table.

## Changing it safely

- **Add or rename an `orion-tools` tool.** Add it in `createOrionToolsMcpServer` and to the `tools` array the factory returns. Then:
  - run `npm run generate:tools`; `scripts/generate-tools-catalog.mjs` imports the server and writes `src/lib/generated/tools-catalog.json` and `src/lib/generated/cross-engine-tools.json`, and `npm run lint:prompts` (through `check:generated` and `generate:tools:check`) fails while they are stale;
  - update the hand-written `orion-tools` line in `engine/pi-system-prompt.mjs`;
  - check every prompt or skill that names the old tool.
- **A new file-writing tool.** It is not covered by `enforceWriteSandbox` unless its name matches `write_file|edit_file|delete_file|move_file` and its path argument is `path`, `filePath` or `targetPath`. Any model-supplied id that becomes a path segment needs the check `validateSessionId` in `ccw/services/session-manager.mjs` applies; without it `..` segments leave the intended folder.
- **Schemas.** Keep schemas free of `oneOf` (no `z.discriminatedUnion`) for tools that must stay directly callable on OpenAI Responses routes. `context_cache` uses a discriminated union today.
- **Background work.** Code that starts a child process must register it with `trackProcess` so `killQueryProcesses`, `killAllRuns`, `killAllDelegations` and the crash sweep can reach it.
- **Assets.** A change under `ccw/assets/` reaches existing vaults only for `claude-cli/`, and only after `assets/.version` changes. Other groups reach only vaults where the destination does not exist yet. The executor's own Codex provisioning (`provisionCodexAssets`) follows the same copy-if-absent rule.
- **Tests.** `tests/unit/sidecar/ccw/` covers most modules, including `cli-runner.spec.ts`, `ccw-subquery.spec.ts`, `context-cache-mcp.spec.ts`, `session-manager-mcp.spec.ts` and `ipc-events-parity.spec.ts`. `tests/integration/sidecar/ccw-cli-sandbox.spec.ts` covers the sandbox branch, and the CCW scaffolding tests sit in the `tests` module of `src-tauri/src/commands/vault.rs`. Those scaffolding tests call `scaffold_ccw_from`, a test-only copy of the copy steps, not `ensure_ccw_assets` itself; the copy omits the version refresh and the legacy specs migration. A change to `ensure_ccw_assets` is not tested until the helper is changed to match.

## Key files

| Path | Owns |
| --- | --- |
| `src-tauri/sidecar/ccw/orion-tools-mcp-server.mjs` | `createOrionToolsMcpServer`, `buildOrionToolsToolDefs`, all `orion-tools` schemas |
| `src-tauri/sidecar/query/neutral-mcp-catalog.mjs` | `buildNeutralMcpCatalog`: registers `orion-tools`, builds `ccwModeRegistry` |
| `src-tauri/sidecar/engine/mcp-bridge.mjs` | `enforceWriteSandbox`, bridging internal groups as `mcp__orion-tools__*` |
| `src-tauri/sidecar/ccw/cli/executor.mjs` | `execute`, `buildSpawnEnv`, `ensureToolConfig`, `provisionCodexAssets`, process tracking, throttled emit |
| `src-tauri/sidecar/ccw/cli/command-builder.mjs` | Per-tool argv, `checkToolAvailability` |
| `src-tauri/sidecar/ccw/cli/shell-utils.mjs` | `validatePath` |
| `src-tauri/sidecar/ccw/services/delegation-manager.mjs` | `startDelegation`, `cancelDelegation`, `killAllDelegations`, `listActiveDelegations` |
| `src-tauri/sidecar/ccw/services/cli-runner.mjs` | `startCliRun`, `cancelCliRun`, `killAllRuns`, `listActiveRuns` |
| `src-tauri/sidecar/ccw/services/ccw-subquery.mjs` | `executeCcwSubquery` (the `ccw` entrypoint) |
| `src-tauri/sidecar/ccw/config/paths.mjs` | `.orion/ccw/` path resolution |
| `src-tauri/sidecar/ccw/cli/ccw-cli.mjs`, `src-tauri/sidecar/bin/ccw` | The `ccw` CLI |
| `src-tauri/sidecar/crash-sweep.mjs` | `performCrashSweep`: kills CLI runs and delegations |
| `src-tauri/src/commands/vault.rs` | `ensure_vault_dirs`, `ensure_ccw_assets`, `resolve_ccw_assets_dir_from_root` |
| `src-tauri/src/sidecar/config.rs` | `ORION_ASSETS_DIR` check, `<sidecar>/bin` on `PATH` |
| `src-tauri/sidecar/ccw/assets/` | Files scaffolded into vaults; `.version` sentinel |

## Related docs

- [builtin-mcp-servers.md](builtin-mcp-servers.md): all built-in servers and how the catalog is assembled
- [orion-cli.md](orion-cli.md): the `orion` groups that call CCW, including the proxied groups
- [child-process-environment.md](child-process-environment.md): `buildSpawnEnv` and what each launched process inherits
- [sdk-sandbox-and-permissions.md](sdk-sandbox-and-permissions.md): access modes, the write floor, per-tool decisions
- [vault-directory-conventions.md](vault-directory-conventions.md): the full vault layout
- [vault-path-model.md](vault-path-model.md): vault paths and context-file load order
- [ipc-event-reference.md](ipc-event-reference.md): the webview channels named above
- [sidecar-overview.md](sidecar-overview.md): the query lifecycle these tools run inside
