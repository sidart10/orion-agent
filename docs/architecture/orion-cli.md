> Last verified against code: **2026-11-11**.

# The orion CLI

This doc covers the `orion` command-line tool in `src-tauri/sidecar/cli/`: how a Bash call reaches it, how it dispatches, which command groups talk to SQLite, the vault, the Cloudflare Worker, an outside service or the `ccw` CLI, what credentials each group needs, and how it reports failure. Read it before adding a command group, before teaching a skill a new `orion` invocation, or when an agent's `orion` call fails. The environment a Bash child receives is in [child-process-environment.md](child-process-environment.md) and [env-var-forwarding.md](env-var-forwarding.md); the media client contract is in [tool-suite-standard.md](tool-suite-standard.md); the sandbox and permission flow around every Bash call is in [sdk-sandbox-and-permissions.md](sdk-sandbox-and-permissions.md).

## Entry point and PATH

| Piece | What it does |
| --- | --- |
| `src-tauri/sidecar/bin/orion` | POSIX shell wrapper: `exec node "$(dirname "$0")/../cli/orion-cli.mjs" "$@"`. Uses the `node` found on `PATH`. |
| `src-tauri/sidecar/bin/orion.cmd` | Windows wrapper: `node "%~dp0\..\cli\orion-cli.mjs" %*`. |
| `src-tauri/sidecar/package.json` `bin.orion` | Points at `./cli/orion-cli.mjs`. |
| `populate_sidecar_env_candidate` in `src-tauri/src/sidecar/config.rs` | When `resolve_node_binary()` succeeds, rebuilds the sidecar process `PATH` with the bundled Node bin dir first, then `sidecar/bin`, then the uv bin dir, the agent-browser dir, `{app_data}/tools` and `{app_data}/cli-npm/node_modules/.bin`, followed by the inherited `PATH` and then the login-shell `PATH` entries (`merge_login_shell_path`). It also sets `ORION_NODE_BINARY`. |

The agent runs `orion` through the Pi Bash tool. That tool does not start from the sidecar's `process.env`: `createSandboxedBashTool` in `engine/pi-sandbox/bash-wrapper.mjs` builds the child env from `buildSafeChildEnv('pi-bash')` (`permissions/run-policy-context.mjs`, a fixed `PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin` on macOS and Linux) layered with whatever env the Pi SDK passes as `options.env`, then hardened by `validateHostEnv`. Whether `sidecar/bin` reaches the Bash child's `PATH` therefore depends on that caller env. See [child-process-environment.md](child-process-environment.md#bash-tool-call) for the full Bash env chain.

The same wrapper refuses a command whose first token is a CLI slug the user disabled in Settings (`deniedCommandPrefixes`, derived from `disabledTools` in `{appDataDir}/tools/registry.json`) with exit code 126. `orion` is not a slug in the built-in tool catalog (`src/lib/generated/cli-registry.json`, read by `build_tool_catalog` in `src-tauri/src/commands/cli_tools.rs`), so the user cannot disable it there. The wrapper also reads the first token after the env-isolation middleware (below) has prepended its `unset ...` line, so in chat queries that token is `unset`.

Skills under `prompts/skills/` call the tool by bare name (`orion media ...`, `orion para ...`). List the invocations with:

```bash
rg -n -o "\borion (media|para|session|cron|agent|knowledge|mcp|design|feed|delegate|cli|docs)\b" prompts/skills
```

`orion-cli.mjs` opens SQLite through `node:sqlite` `DatabaseSync` (`cli/db.mjs`), so it needs a Node with that module. `src-tauri/sidecar/package.json` declares `engines.node` `>=22.23.1`.

## Runtime configuration and credentials

The Bash command prefix unsets the database path, vault root and Worker credential variables, so the CLI reads two per-query JSON files instead. Two exceptions still read `process.env`: `orion mcp` (see Group-specific rules) and `orion media workflow` / `agent` (`MUAPI_API_KEY`).

1. `buildQueryContext` in `query/build-query-context.mjs` writes `{appDataDir}/runtime/orion-cli-{id}.json` (mode `0o600`) with `dbPath`, `vaultRoot`, `firebaseUid`, `appDataDir`, `toolsDir`, `sidecarDir` and `activeProjectDir`. It also sets `process.env.ORION_CLI_CONFIG` on the sidecar.
2. The same function writes `{appDataDir}/runtime/orion-media-creds-{id}.json` (mode `0o600`) with `proxyUrl` (from `ORION_PROXY_URL`), `deviceId` (from `DEVICE_ID`), `firebaseUid`, `geminiByok`, and `geminiApiKey` only when `isGeminiByok()` is true.
3. `createEnvIsolationMiddleware` in `engine/pi-hooks.mjs`, composed by `composePiToolMiddleware` (`query/compose-pi-tool-middleware.mjs`), rewrites every Bash command to `unset <ENV_STRIP_LIST> ...`, then `export ORION_CLI_CONFIG=<path>` and `export ORION_MEDIA_CREDS=<path>` for the current turn, then the original command.
4. Inside the CLI, `getConfig()` (`cli/config.mjs`) reads the file named by `ORION_CLI_CONFIG` and caches it. It throws `ORION_CLI_CONFIG not set — the orion CLI must run inside an Orion session` when the variable is unset, and `CLI config file not found: <path>` when the file is gone.
5. `openDb(readOnly = true)` (`cli/db.mjs`) opens `config.dbPath`. A writable connection sets `PRAGMA journal_mode = WAL` and `PRAGMA busy_timeout = 30000`. Each command opens and closes its own connection.
6. `query/handler.mjs` unlinks both files in its outer `finally` when the query ends, and its module-load sweep deletes `orion-cli-*.json` and `orion-media-creds-*.json` older than one hour from `tmpdir()` and from `{ORION_APP_DATA_DIR}/runtime`.

Consequences:

- Outside an Orion query (a developer shell, or a Bash call after the turn's files are unlinked) every command that calls `getConfig()` fails with exit code 1.
- `buildQueryContext` only logs a failed write of either file and continues; `dbPath` and `vaultRoot` are written as empty strings when `ORION_DB_PATH` / `ORION_VAULT_ROOT` are unset on the sidecar. The CLI then fails with `CLI config file not found`, `dbPath not set in CLI config` or a missing-credentials error.
- The credentials file is separate from the config file so `cat $ORION_CLI_CONFIG` shows no Worker credentials.
- The static strip list in `config/env-strip.mjs` (`ENV_STRIP_LIST`) includes `ORION_DB_PATH`, `ORION_VAULT_ROOT`, `ORION_PROXY_URL`, `DEVICE_ID`, `FIREBASE_UID` and `GEMINI_API_KEY`. A command that reads one of these from `process.env` gets nothing inside an agent Bash call.

The full environment model, including the subagent path where the export is absent, is in [child-process-environment.md](child-process-environment.md).

## Dispatch

`main()` in `cli/orion-cli.mjs`:

1. `parseArgs(process.argv)` splits the arguments. The first positional is the group, the second the command, the rest are positionals. `--json` and `--help`/`-h` are global booleans. Any other `--name` or single-letter `-x` flag takes every following argument that does not start with `-`: none makes it `true`, one makes it a string, more make it an array. An argument with a single leading `-` and more than one following character (for example `-abc`) is kept as a positional.
2. With no group, it prints `HELP_TEXT` and exits 0. With no group and `--json`, it prints `{"error":"No command group specified. Groups: ..."}` and exits 1.
3. It looks the group up in `COMMAND_GROUPS`. An unknown group exits 1 with `Unknown command group: <group>. Groups: ...`.
4. It imports the group module lazily and calls `run(command, positional, flags, jsonMode)` with the parsed `command` and `positional`. A thrown error, including a module that throws on import, is caught and reported through `exitWithError`.

For `feed`, `main()` computes `effectiveCommand` / `effectivePositional` (moving a non-flag second word back into the positionals) but passes the original `command` to `run`. `feed.mjs` accepts only no second word or the alias `feed`; `orion feed <anything else>` exits 1 through `exitWithUsage`.

Flag parsing has two practical rules. Put positionals before flags: `orion knowledge search foo --limit 5` works, but `orion knowledge search --limit 5 foo` turns `limit` into the array `["5","foo"]`. A value that starts with `-` cannot be passed as a flag value, because the parser stops at it.

`ORION_CLI_PROXY=1` (read once at load) removes the direct `cli` and `docs` handlers and routes those two groups through the CCW proxy instead.

To list the groups from code, run the dispatcher's own error path (it does not need a session):

```bash
node src-tauri/sidecar/cli/orion-cli.mjs --json
```

To list the subcommands each group module dispatches on:

```bash
rg -n "case ['\"][a-z0-9-]+['\"]:" src-tauri/sidecar/cli/commands
```

The output needs reading, not just counting: `mcp.mjs` and `delegate.mjs` dispatch with `if` and do not appear, and `para-discover.mjs` / `para-index.mjs` hits are inner switches, not group subcommands. `media` is also an exception: its valid `<type> <command>` pairs come from `MEDIA_MANIFEST` in `cli/commands/media-manifest.mjs`, not from `case` labels. `HELP_TEXT` in `orion-cli.mjs` is hand-written and lists fewer `para` subcommands than `para.mjs` handles; `orion para --help` prints the module's own `USAGE` through `exitWithUsage` (stderr, exit 1).

## Command groups

Transport names what the command talks to. "SQLite" means the Orion database at `config.dbPath`, opened by the CLI process itself. None of the groups sends a command to the sidecar host.

| Group | Module | Subcommands | Transport | Needs |
| --- | --- | --- | --- | --- |
| `session` | `cli/commands/session.mjs` | `list`, `history`, `context`, `peek`, `active`, `spawn` | SQLite through `sessions/queries.mjs`. `spawn` inserts into `conversations` and `session_index` in one transaction and upserts the CLI process's own session registry. | `ORION_CLI_CONFIG` |
| `para` | `cli/commands/para.mjs` | Reads, entity, task, inbox, capture, `index` and workflow commands (`orion para --help`) | SQLite through `cli/lib/para-db.mjs` and `cli/lib/para-write.mjs` (`para-write.mjs` replicates the Rust `task_invoke.rs` logic); vault files through `para-entity.mjs`, `para-inbox.mjs`, `para-capture.mjs`. `capture-resource` fetches the URL from the CLI process. `index` runs the vault-index pipeline. `discover`, `plan-task` and `plan-tasks` run `ccw/cli/ccw-cli.mjs` subcommands through `runCcwTool` (`cli/lib/ccw-tools.mjs`, which returns `null` on any failure or 30 s timeout); `discover`, `plan-*` and `execute` launch external coding CLIs through `execute` in `ccw/cli/executor.mjs`; `auto` chains `discover`, `plan-tasks`, `queue` and `execute`. | `ORION_CLI_CONFIG` |
| `cron` | `cli/commands/cron.mjs` | `list`, `create`, `update`, `delete` | SQLite `cron_jobs` | `ORION_CLI_CONFIG` |
| `agent` | `cli/commands/agent.mjs` | `sync <slug>`, `list` | Reads `<vault>/agents/<slug>/` and upserts the `agents` row with the reconcile SQL copied from `agents/initLoader.mjs` | `ORION_CLI_CONFIG` |
| `knowledge` | `cli/commands/knowledge.mjs` | `search`, `store`, `list`, `get`, `delete`, `status`, `doctor`, `graph link`, `graph query` | SQLite `memory_chunks`, `memory_fts`, `memory_edges`; `store` and `delete` go through `lib/memory-store-shared.mjs`. `search` is an FTS5 match with every token quoted. | `ORION_CLI_CONFIG` |
| `feed` | `cli/commands/feed.mjs` | none (flags only) | SQLite through `crossProjectFeed` in `sessions/queries.mjs`. `--scope current` requires `--project`. | `ORION_CLI_CONFIG` |
| `mcp` | `cli/commands/mcp.mjs` | `audit`, `probe` | Local MCP config files and `auditMcp` / `probeConfiguredMcpServers` in `config/`. `probe` connects to the named servers. | Reads `ORION_VAULT_ROOT`, `ORION_DB_PATH` and `ORION_PROJECT_DIR` from `process.env`; `--db` overrides the database path |
| `design` | `cli/commands/design.mjs` | `import`, `crystallize`, `author`, `list` | `import --from` fetches a URL or GitHub source from the CLI process, or reads local files; stages the result with `stageDesignSystemPending` under the vault. No model call. | `ORION_CLI_CONFIG` (`vaultRoot`) |
| `media` | `cli/commands/media.mjs` | `<type> <command>` from `MEDIA_MANIFEST` | Cloudflare Worker, Google directly (BYOK), or muapi.ai directly. See [orion media](#orion-media). | `ORION_MEDIA_CREDS`; `MUAPI_API_KEY` for `workflow` and `agent` |
| `cli` | `cli/commands/cli-direct.mjs` | none; `-p/--prompt` and `--tool` required | Runs `execute` from `ccw/cli/executor.mjs` in the CLI process, which launches the external coding CLI. Progress lines go to stderr, the result JSON to stdout. | The external CLI on `PATH` |
| `docs` | `cli/commands/docs-direct.mjs` | `generate`, `ddd` | Runs `ccw/tools/generate-module-docs.mjs` or `generate-ddd-docs.mjs` in the CLI process (default `--tool gemini`) | The external CLI on `PATH` |
| `delegate` | `cli/commands/delegate.mjs` | `cancel`; any other second word, or none, starts a delegation | Calls `startDelegation` / `cancelDelegation` from `ccw/services/delegation-manager.mjs` inside the CLI process. Its `emit` events are written to the CLI process's own stdout. The `activeDelegations` map lives in that process, so a later `orion delegate cancel <id>` (a new process) finds no entry and prints `cancelled: false`. | The external CLI on `PATH` |
| `spec`, `context`, `index`, `modules`, `classify`, `changes`, `edit`, `write`, `read-many`, `outline`, `deepwiki`, `graph` | `cli/commands/ccw-proxy.mjs` | Whatever `ccw-cli.mjs` accepts for that group | Spawns `src-tauri/sidecar/bin/ccw <group> <argv>` with `execFileSync`, `env: process.env`, the current directory, and a 10 MB output buffer | Same as the `ccw` CLI |

What these groups do internally is covered elsewhere: sessions in [sessions-runtime.md](sessions-runtime.md), `orion para index` in [vault-index.md](vault-index.md), PARA writes in [para-runtime.md](para-runtime.md), `knowledge` storage in [memory-runtime.md](memory-runtime.md), `mcp audit` and `probe` in [mcp-config-pipeline.md](mcp-config-pipeline.md), `orion design` in [design-systems-architecture.md](design-systems-architecture.md), `cli`, `docs`, `delegate` and the proxied groups in [ccw.md](ccw.md), and cron routing in [cron-engine-routing.md](cron-engine-routing.md).

### Group-specific rules

- `orion session spawn` requires `--agent` and `--prompt`, always uses mode `background`, and builds ids `orion-spawn-<uuid>` and `conv_spawn-<uuid>`. `--dry-run` prints the would-be ids and writes nothing. Without it, the command writes the two rows and the registry entry only: the prompt is not written to the database (it is passed only to the `withDelegationSpan` tracing wrapper) and the CLI starts no query. The CLI path skips the session-type, depth-0, breadth and rate checks that the `spawn_session` MCP tool applies (`memory/tools.mjs`), and an agent's Bash call reaches the same path.
- `orion cron create` requires `--name` and `--kind`. It rejects `--kind trigger`, a `--model` without a `/` that does not start with `claude-`, and `--effort` / `--session-mode` values outside `VALID_EFFORTS` / `VALID_SESSION_MODES` (`cron/schedule-helpers.mjs`). It refuses once 20 rows with `created_by = 'agent'` exist (`MAX_AGENT_JOBS`); the count includes the three built-in jobs the cron service seeds with `created_by = 'agent'` (stale detection, memory distillation, dream cycle), so while those three rows exist, 17 slots remain for agent-created jobs. Every row it inserts has `created_by = 'agent'` and `execution_mode = 'agent'`.
- `orion agent sync <slug>` reuses `readAgentWorkspace` and `workspaceToDbRow`, so the row matches what the full reconcile writes.
- `orion mcp` reads `ORION_VAULT_ROOT` and `ORION_DB_PATH` from `process.env`, not from `getConfig()`. Inside an agent Bash call both are unset by the command prefix, so `audit` sees no vault source and `probe` persists nothing unless `--db` is given.

## orion media

`orion media <type> <command> [flags]` validates the pair against `MEDIA_VALID_COMMANDS` (derived from `MEDIA_MANIFEST`), then calls `runMediaCommand` in `cli/lib/media-runner.mjs` in process. The client contract, output paths and retry rules are in [tool-suite-standard.md](tool-suite-standard.md); billing is in [billing-pipeline-invariants.md](billing-pipeline-invariants.md).

`runMediaCommand` reads `ORION_MEDIA_CREDS` first, for every type. It throws when the variable is unset, when the file cannot be read, or when `proxyUrl` or `deviceId` is empty.

| Type | Client | Transport | Credential |
| --- | --- | --- | --- |
| `image` (default, or `--provider gemini`, `nano-banana`, `nano-banana-pro`) | `ImageClient` (`@google/genai`) | Worker `{proxyUrl}/gemini`; Google directly when the creds file carries a BYOK key | `deviceId` as the API key; or `geminiApiKey` |
| `image` with any other `--provider` | `MuapiImageClient`: `edit` calls its `edit`; every other image command (including `blend` and `describe`) calls its `generate` | Worker `{proxyUrl}/muapi` | `deviceId` in the `x-api-key` header |
| `video` (default, or `--provider veo`) | `VideoClient` (`@google/genai`) | Worker `{proxyUrl}/gemini`; Google directly with BYOK | Same as `ImageClient` |
| `video generate`, `animate`, `translate` with another `--provider` | `MuapiVideoClient` | Worker `{proxyUrl}/muapi` | `deviceId`. Other `video` commands with a non-Veo provider fall through to `VideoClient`. |
| `music`, `enhance`, `effects`, `avatar` | `MusicClient`, `EnhanceClient`, `EffectsClient`, `AvatarClient` (all `MuapiBase` subclasses) | Worker `{proxyUrl}/muapi` | `deviceId` |
| `workflow` | `WorkflowClient` | `https://muapi.ai/api/workflow` directly | `MUAPI_API_KEY` from `process.env`; throws when unset |
| `agent` | `AgentClient` | `https://muapi.ai/api/agents` and `https://api.muapi.ai/api/v1/predictions` directly | `MUAPI_API_KEY` from `process.env`; throws when unset |

Rust forwards `MUAPI_API_KEY` to the sidecar only when it is set in the Rust process environment (`config.rs`, the "Media Tools: Direct API keys" block). The `workflow` and `agent` types still require the creds file, because the creds check runs before dispatch.

After a result with `success` truthy, for every type except `workflow` (which yields no usage report), `runMediaCommand` posts a usage report to `{proxyUrl without /gemini, /veo or /muapi}/usage/report` with `Authorization: Bearer <deviceId>` and a 5 second timeout (`reportMediaUsageDirect`). The post is not awaited and its errors are swallowed. It skips the report when a BYOK key was used for a Gemini-routed image or video.

Output: every type except `workflow` prints one compact JSON line, the `orion_action: "media"` envelope with `success`, `type`, `paths`, `metadata` and optional `error` / `description`, whether or not `--json` is set. The frontend finds that line in Bash output. `workflow` prints the raw result as one JSON line. Both set exit code 1 when the result reports failure. When `runMediaCommand` throws (no creds file, missing `proxyUrl` / `deviceId`, unset `MUAPI_API_KEY`), no envelope is printed: the error goes through `exitWithError`.

## Output and exit codes

| Situation | Output | Exit code |
| --- | --- | --- |
| Success, default | `output()` (`cli/output.mjs`): strings as text, objects as indented JSON; `outputTable()` prints an aligned table or `(no results)` | 0 |
| Success with `--json` | One line of JSON. `outputTable()` keeps only the listed columns. | 0 |
| `orion` with no arguments | `HELP_TEXT` | 0 |
| `--help` on a group | Per group: `media`, `feed` and `session spawn` print their help on stdout (exit 0); `para` prints `USAGE` through `exitWithUsage` (exit 1) | 0 or 1 |
| `exitWithError` (`cli/errors.mjs`) | Text mode: `Error: <message>` on stderr. JSON mode: `{"error":"<message>"}` on stdout. | 1 |
| `exitWithUsage` | Text mode: `Usage: <usage>` on stderr. JSON mode: `{"error":"Invalid usage for '<command>'","usage":...}` on stdout. | 1 |
| `media` or `workflow` result with failure | The envelope or result JSON on stdout | 1 (`process.exitCode`) |
| `cli`, `docs`, `delegate` missing a required flag | JSON error (stderr for `cli` and `docs`, stdout for `delegate`) | 1 (`process.exitCode`) |
| `cli` execution throws | `{"success":false,"error":...}` on stdout | 1 |
| CCW proxy group | The child's stdout and stderr forwarded | The child's exit status, or 1. Output over 10 MB exits 1 with an `exceeded 10MB limit` message. |

Several commands print JSON in text mode too: `session spawn`, `cli`, `docs`, `delegate`, and the `media` envelopes.

## Changing the CLI safely

1. **New group.** Add a lazy loader to `COMMAND_GROUPS` in `cli/orion-cli.mjs`, export `run(command, positional, flags, jsonMode)` from the module, and add the group to `HELP_TEXT`. Use `getConfig()` and `openDb()` for the database and vault; reading `ORION_DB_PATH` or `ORION_VAULT_ROOT` from `process.env` fails inside agent Bash.
2. **Credentials.** Read Worker credentials from the creds file, as `media-runner.mjs` does. Never add them to `orion-cli-{id}.json`, never print `proxyUrl`, `deviceId` or a key, and never put a secret in an envelope or error message.
3. **New media command.** Add the row to `MEDIA_MANIFEST` and the branch in `dispatch()` in `media-runner.mjs`. `media.mjs` validation reads the manifest, so a command missing from it is rejected with `Unknown media command`; `scripts/generate-tools-catalog.mjs` also harvests it into `src/lib/generated/tools-catalog.json`.
4. **Skills and prompts.** A skill that teaches an `orion` command must use the exact flags the module parses; see [prompt-source-parity.md](prompt-source-parity.md).
5. **Errors.** Use `exitWithError` / `exitWithUsage` so `--json` callers get a parseable error and exit code 1.
6. **Writes.** A CLI write goes straight to SQLite from a separate process. Keep writes in one transaction where the MCP tool twin does, and keep the SQL identical to that twin (the `session spawn` and `agent sync` modules copy theirs).

## Key files

| Path | Owns |
| --- | --- |
| `src-tauri/sidecar/bin/orion`, `bin/orion.cmd` | Shell wrappers that run `cli/orion-cli.mjs` |
| `src-tauri/sidecar/cli/orion-cli.mjs` | `COMMAND_GROUPS`, `CCW_PROXY_GROUPS`, `parseArgs`, `HELP_TEXT`, `main` |
| `src-tauri/sidecar/cli/config.mjs` | `getConfig()` over `ORION_CLI_CONFIG` |
| `src-tauri/sidecar/cli/db.mjs` | `openDb()` |
| `src-tauri/sidecar/cli/output.mjs`, `cli/errors.mjs` | Output formats and exit-1 error helpers |
| `src-tauri/sidecar/cli/commands/` | One module per group; `ccw-proxy.mjs` for the proxied groups; `media-manifest.mjs` for the media command set |
| `src-tauri/sidecar/cli/lib/media-runner.mjs` | Media credential read, provider dispatch, usage report |
| `src-tauri/sidecar/cli/lib/` | Media and PARA helpers used by the command modules |
| `src-tauri/sidecar/query/build-query-context.mjs` | Writes `orion-cli-{id}.json` and `orion-media-creds-{id}.json` |
| `src-tauri/sidecar/engine/pi-hooks.mjs` | `createEnvIsolationMiddleware`: the `unset` prefix and the two exports |
| `src-tauri/sidecar/config/env-strip.mjs` | `ENV_STRIP_LIST` |
| `src-tauri/src/sidecar/config.rs` | Puts `sidecar/bin` on the sidecar `PATH`; forwards `MUAPI_API_KEY` when set |

## Related docs

- [child-process-environment.md](child-process-environment.md): the env a Bash child and the CLI receive
- [env-var-forwarding.md](env-var-forwarding.md): what crosses each process boundary
- [tool-suite-standard.md](tool-suite-standard.md): the `orion media` client contract
- [sdk-sandbox-and-permissions.md](sdk-sandbox-and-permissions.md): sandbox and permission checks on every Bash call
- [temp-file-conventions.md](temp-file-conventions.md): the runtime temp files
- [ccw.md](ccw.md): the `cli`, `docs`, `delegate` and proxied groups
- [cron-engine-routing.md](cron-engine-routing.md): how `orion cron` jobs are dispatched
