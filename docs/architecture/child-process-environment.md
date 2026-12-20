> Last verified against code: **2026-11-11**.

# Child-process environment model

This doc states exactly which environment variables each kind of child process receives: a Bash tool call, the `orion` CLI, a command hook, a plugin script tool, a plugin post-install step, a stdio MCP server, an external CLI delegation, a nested bot query host and the PTY terminal. It is for anyone adding a secret, adding a spawn site, or reviewing what a model-driven command can read. How Rust builds the sidecar host environment is in [env-var-forwarding.md](env-var-forwarding.md); the variable catalogue is [../development/environment-variables.md](../development/environment-variables.md); OS sandbox and permission decisions are in [sdk-sandbox-and-permissions.md](sdk-sandbox-and-permissions.md); where credentials are stored is in [credentials-and-auth.md](credentials-and-auth.md). Sidecar paths below are relative to `src-tauri/sidecar/` unless they start with `src-tauri/src/` or `src/`.

## Where the secrets live

Every Rust-spawned sidecar host starts from an empty environment. `configure_sidecar_env_with_publication` in `src-tauri/src/sidecar/config.rs` (reached through `configure_sidecar_env`, which `manager.rs`, `cron_service.rs`, `bot_service.rs` and `registry/lifecycle.rs` call) stages the variables on a candidate command and returns an error, so the host is not launched, when any staged name fails `is_manifest_host_field`. It then calls `cmd.env_clear()` and applies only the accepted fields. The secret members of that manifest are:

- every name in `SECRET_HOST_FIELDS` (provider keys, `ANTHROPIC_AUTH_TOKEN`, `DEVICE_ID`, `LANGFUSE_SECRET_KEY`, `MUAPI_API_KEY`, ...);
- every `ORION_CONNECTOR_<SLUG>` name (`forward_connector_keys`, one per BYOK connector).

Print the current list with `rg -n -A22 "^const SECRET_HOST_FIELDS" src-tauri/src/sidecar/config.rs`.

In proxy mode `ANTHROPIC_AUTH_TOKEN` carries the device id (`SdkAuthConfig::Proxy` branch of `populate_sidecar_env_candidate`), so `DEVICE_ID` and `ANTHROPIC_AUTH_TOKEN` hold the same Worker bearer value.

Two secret-bearing values also leave the host as files, not variables. `buildQueryContext` (`query/build-query-context.mjs`) writes, per query, into `{AppData}/runtime/` with mode `0o600`:

| File | Contents | Reached through |
| --- | --- | --- |
| `orion-cli-{id}.json` | `dbPath`, `vaultRoot`, `firebaseUid`, `appDataDir`, `toolsDir`, `sidecarDir`, `activeProjectDir` | `ORION_CLI_CONFIG` |
| `orion-media-creds-{id}.json` | `proxyUrl`, `deviceId`, `firebaseUid`, `geminiByok`, and `geminiApiKey` when `isGeminiByok()` is true | `ORION_MEDIA_CREDS` |

`buildQueryContext` also sets `process.env.ORION_CLI_CONFIG` on the sidecar itself, so that name is present in the host's own `process.env` after the first query.

The Rust app process keeps its own environment. Keychain- and Worker-sourced values are set with `cmd.env` on the host command only; the Rust process environment holds what the app was launched with, whatever `load_dotenv` loaded from a `.env` file (`dotenvy::from_path`), and the values Rust sets with `std::env::set_var` (`ORION_DB_PATH` in `src-tauri/src/db/mod.rs`, `SENTRY_DSN` in `src-tauri/src/lib.rs`). The PTY terminal inherits that environment, not the host manifest.

## The environment builders

Each child kind uses one of these builders. They do not share a list.

| Builder | File | Model | Used by |
| --- | --- | --- | --- |
| `buildSafeChildEnv(purpose, grant)` | `permissions/run-policy-context.mjs` | Fixed floor from `safeBaseEnv()`; never reads `process.env`; returns a frozen object | Bash (`'pi-bash'`), command hooks (`'pi-hook'`) |
| `validateHostEnv(env)` | `engine/pi-sandbox/env-hardening.mjs` | Deny-list: deletes every `ENV_STRIP_LIST` name and every key starting with an `ENV_STRIP_PREFIXES` entry, then filters `PATH` through `hardenPath` | Bash |
| `buildSafeStdioEnv(userEnv)` | `engine/stdio-safe-env.mjs` | Allow-list over `process.env` (`SAFE_ENV_KEYS`, prefixes `LC_`, `XDG_`, `PROCESSOR_`, case-insensitive) plus the server's own `env` block | stdio MCP servers |
| Inline object | `plugins/tool-loader.mjs` | Explicit: `PATH`, `HOME`, `PYTHONPATH`, and `UV_CACHE_DIR` / `UV_PYTHON_INSTALL_DIR` when set | Plugin script tools |
| `buildPostInstallEnv()` | `plugins/post-install.mjs` | Allow-list `ALLOWED_ENV_VARS` over `process.env`, with `HOME` and `TMPDIR` defaulted | Plugin post-install |
| `buildSpawnEnv()` | `ccw/cli/executor.mjs` | Deny-list: `{ ...process.env }` minus `STRIP_ENV_KEYS` | External CLI delegation |
| `pty_spawn` (`CommandBuilder::new` plus a `SENSITIVE_VARS` copy loop) | `src-tauri/src/commands/pty.rs` | Full Rust process environment; the copy loop removes nothing (see PTY terminal) | PTY terminal |

`safeBaseEnv()` returns `PATH=/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`, `LANG=C.UTF-8`, `LC_ALL=C.UTF-8`, `TMPDIR=/tmp` on macOS and Linux, and `PATH`, `SystemRoot`, `ComSpec`, `PATHEXT`, `TEMP`, `TMP` pointing at `C:\Windows` locations on Windows.

`buildSafeChildEnv` accepts a credential grant only when it was minted by `issueTrustedCredentialGrant` (branded in a private `WeakSet`, bound to the same purpose); a caller-shaped object or a grant for another purpose throws. No production code calls `issueTrustedCredentialGrant`, so every hook and Bash child today gets the floor with no grant.

`ENV_STRIP_LIST` in `config/env-strip.mjs` is `ORION_INTERNAL_STRIP` + `LINKER_HIJACK_STRIP` + `PROXY_STRIP`, and `ENV_STRIP_PREFIXES` is `["ORION_CONNECTOR_"]`. Print every entry of the three lists with `rg -n '^  "' src-tauri/sidecar/config/env-strip.mjs`.

## Bash tool call

Every Pi Bash tool comes from `createSandboxedBashTool` (`engine/pi-sandbox/bash-wrapper.mjs`), built by `createSandboxedPiTools` (`engine/pi-sandbox/index.mjs`). Two production callers build it: `piAgentQuery` in `engine/pi-session.mjs` for every `runPiSession` turn (chat, and cron and autopilot through `runPiSession`), and `engine/pi-subagent-runner.mjs` for subagent child tools. Utility completions (`toolProfile: 'none'`) get no Bash tool. A call runs these steps:

1. `createEnvIsolationMiddleware` (`engine/pi-hooks.mjs`), applied by `composePiToolMiddleware` (`query/compose-pi-tool-middleware.mjs`), rewrites the command text. It prepends `unset <ENV_STRIP_LIST> 2>/dev/null || true`, then `export ORION_CLI_CONFIG=<path>` and `export ORION_MEDIA_CREDS=<path>` when the current turn has those files. The `unset` covers the static names only, not the `ORION_CONNECTOR_` prefix. Only `runPiEngineFresh` (`engine/pi-session-host.mjs`) composes this middleware. Subagent sessions take `runPiSubagentFresh`, which passes `toolMiddleware: []`, so a subagent's Bash call skips this step: no `unset` prefix and no `ORION_CLI_CONFIG` or `ORION_MEDIA_CREDS` export.
2. `operations.exec` builds `{ ...buildSafeChildEnv('pi-bash'), ...caller_env }`, where `caller_env` is the `options.env` the Pi SDK passes to the operation.
3. `validateHostEnv` deletes the strip list and every `ORION_CONNECTOR_*` key from that object and rewrites `PATH` with `hardenPath`: it drops entries containing `/Downloads/`, `/tmp/`, `/private/tmp/` or `/Desktop/`, keeps entries under `/usr/`, `/usr/local/`, `/opt/`, `/bin`, `/sbin`, `/Library/`, `/Applications/`, `/System/` (and two Windows prefixes), keeps home-directory entries only under `.cargo/bin`, `.rustup/toolchains`, `.pyenv/shims`, `.nvm/versions/node`, `.asdf/shims`, `.volta/bin`, and drops everything else.
4. A first token that matches a Settings-disabled CLI slug is refused with exit code 126 and never runs.
5. The command is wrapped: by `wrapCommand` (the OS sandbox) in Sandboxed mode when the sandbox is available, or by `wrapWithCredentialFloor` in Unrestricted mode and in the user-approved fallback when the sandbox is unavailable.
6. `runSandboxed` spawns `/bin/sh -c <wrapped>` with the hardened env from step 3.

The env object is the same on every path in step 5; access mode changes the wrapper, not the variables.

What the Pi SDK puts in `caller_env` is not visible in this repo (the SDK is a dependency and is not vendored). The floor guarantees that a variable reaches Bash only when the SDK passes it; the strip list then removes listed names from whatever the SDK passed.

The floor `PATH` does not contain `sidecar/bin`. The host `PATH` does: `populate_sidecar_env_candidate` prepends Orion-managed directories, including the bundled Node directory, `sidecar/bin`, `{AppData}/tools` and the managed npm bin directory, followed by the Rust process `PATH` and the user's login-shell `PATH` entries. Whether `orion` resolves by bare name inside a Bash child therefore depends on the `PATH` in `caller_env` and on `hardenPath` keeping that entry.

## The `orion` CLI and its children

The `orion` CLI (`bin/orion` runs `node ../cli/orion-cli.mjs`) is a child of the Bash shell, so its `process.env` is the Bash environment above. It finds the rest of its runtime through the two exported paths:

- `cli/config.mjs` `getConfig()` reads `ORION_CLI_CONFIG` and throws when it is unset or the file is missing.
- `cli/lib/media-runner.mjs` reads `ORION_MEDIA_CREDS`.
- `orion media workflow` and `orion media agent` read `MUAPI_API_KEY` from `process.env` and throw when it is unset.

In a subagent's Bash call the middleware export is absent (see step 1 above), so `getConfig()` succeeds there only if `caller_env` carries `ORION_CLI_CONFIG`.

Because the CLI reads both files from inside the Bash child, the media-creds contents (`deviceId`, and the Gemini key under BYOK) are readable from that child. The [temp-file-conventions.md](temp-file-conventions.md) doc covers the files' lifetime.

Processes the CLI starts inherit its environment: `cli/commands/ccw-proxy.mjs` passes `env: process.env` to `ccw`, `cli/lib/ccw-tools.mjs` passes no `env` (inherits), and `orion cli` (`cli/commands/cli-direct.mjs`) goes through `buildSpawnEnv()` (see External CLI delegation). The CLI's command groups and the credentials each needs are in [orion-cli.md](orion-cli.md).

## Command hooks

`loadHooksConfig` (`engine/pi-hook-adapter.mjs`) reads the `hooks` section of `prompts/settings.json`. Subagent sessions load no hooks (`runPiSubagentFresh` passes `hooksConfig: {}`). For each entry with `type: 'command'`, `runHookGroup` replaces `$ORION_SIDECAR_DIR` in the command text (`resolveCommand`), then `runHookScript`:

1. Accepts only the shape `node <script>`; any other command is logged and skipped.
2. Dispatches the three evaluator scripts (`capture-evaluator-hook.mjs`, `failure-evaluator-hook.mjs`, `signal-detector-hook.mjs`) in-process to the trusted evaluator service when the script path resolves to the sidecar's own `hooks/` directory (`matchEvaluatorMethod`). No child is spawned for them. A script elsewhere with the same file name takes the subprocess path.
3. Skips a script that does not exist.
4. Spawns any other script with `process.execPath` and `env: buildSafeChildEnv('pi-hook')`, writing the hook input as JSON on stdin.

A hook child therefore gets the floor only. It has no `ORION_*`, `HOME` or `FIREBASE_*` variables; a hook that needs context must take it from the stdin payload. The hook pipeline itself is in [hooks.md](hooks.md).

## Plugin processes

| Child | Spawn site | Environment |
| --- | --- | --- |
| Script tool from `tools/_registry.yaml` | `loadPluginTools` in `plugins/tool-loader.mjs` runs `uv run <script> --json <input>` with `execFileAsync` | `PATH` (the host `PATH`, not hardened), `HOME`, `PYTHONPATH` set to the plugin's `tools/` dir, `UV_CACHE_DIR` and `UV_PYTHON_INSTALL_DIR` when set. Nothing else |
| Post-install step | `runPostInstall` in `plugins/post-install.mjs`, called from `plugins/plugin-registry.mjs` | `PATH`, `HOME`, `TMPDIR`, `UV_CACHE_DIR`, `UV_PYTHON_INSTALL_DIR`, `LANG`, `LC_ALL` when set; `HOME` and `TMPDIR` defaulted |
| `git ls-remote` / `git clone` for plugin install | `plugins/plugin-registry.mjs` | `gitNoPromptEnv()`: the full host `process.env` plus `GIT_TERMINAL_PROMPT=0`. The follow-up `git fetch`, `git checkout` and `git rev-parse` calls pass no `env` and inherit the host environment |
| Marketplace `git clone` / `git pull` / `git rev-parse` | `plugins/marketplace-sync.mjs` | No `env` option: inherits the full host `process.env` |
| Plugin `.mcp.json` server | See stdio MCP servers | `buildSafeStdioEnv` |

The trust rules for what a plugin may contribute are in [plugin-trust-model.md](plugin-trust-model.md); install, sync and loading are in [plugins-runtime.md](plugins-runtime.md).

## stdio MCP servers

`ExternalMcpManager` (`engine/external-mcp-manager.mjs`) runs an OSV malware check on the package (`checkPackageForMalware`, fail-open: only a confirmed advisory blocks the spawn) and then creates a `StdioClientTransport` (from the MCP SDK) with `command`, `args` and `env: buildSafeStdioEnv(def.env)`. HTTP and SSE servers are not child processes.

A stdio child receives the allow-listed OS variables from the host `process.env` plus its definition's `env` block, which wins on a name clash. What that block can contain depends on where the definition came from:

| Source | Merged by | Placeholder expansion |
| --- | --- | --- |
| Web search servers `exa` and `firecrawl` | `buildNeutralMcpCatalog` (`query/neutral-mcp-catalog.mjs`) | None; the block is built as `{ EXA_API_KEY }` or `{ FIRECRAWL_API_KEY }` from the host env, and the server is added only when that key is set and web search is not disabled |
| Plugin `.mcp.json` | `collectPluginMcpServers` (`plugins/pi-contributions.mjs`) | Only `${CLAUDE_PLUGIN_ROOT}` (`expandClaudePluginRoot`); any other `${NAME}` stays literal text |
| App-root and vault `.mcp.json` (and `.claude/mcp_config.json` when `ORION_DEV=1`) | `loadMcpConfig` (`config/mcp-loader.mjs`) | `expandEnvVars` replaces `${NAME}`, and `$NAME` when followed by `/`, `:`, a quote, `@`, whitespace or the end, with `process.env[NAME]` (empty when unset) for any name, in every string of the definition (`command`, `args`, `env`, `url`, headers). `serverHasRequiredEnvVars` skips a server whose referenced names are absent |

`mergePiMcpServers` (`engine/pi-session-host.mjs`) combines the three (web, then plugin, then config; config wins a name clash). It returns no servers for a cron session unless the host entrypoint is `autopilot`. The built-in catalog is in [builtin-mcp-servers.md](builtin-mcp-servers.md); config loading, expansion and merging are in [mcp-config-pipeline.md](mcp-config-pipeline.md).

So a stdio server receives a host secret exactly when its own definition names it: the web servers get their key, and an app-root or vault entry gets whatever `${NAME}` it references, including any `SECRET_HOST_FIELDS` member or `ORION_CONNECTOR_*` name.

## External CLI delegation

`execute` in `ccw/cli/executor.mjs` launches `gemini`, `codex`, `claude`, `qwen` or `opencode` with `env: buildSpawnEnv()`, both on the sandboxed path (`/bin/sh -c <wrapped>`) and on the unsandboxed fallback. `buildSpawnEnv` copies `process.env` and deletes the names in `STRIP_ENV_KEYS`: `CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT`, `CLAUDE_CODE_SSE_PORT`, `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY`, `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY`, `LANGFUSE_BASE_URL`, `ORION_VAULT_ROOT`, `ORION_DB_PATH`, `ORION_APP_DATA_DIR`, `ORION_SIDECAR_DIR`, `ORION_PROXY_URL`, `ORION_MEDIA_CREDS`, `ORION_TOOLS_DIR`, `FIREBASE_UID`, `DEVICE_ID`, `GEMINI_API_KEY`, `UV_CACHE_DIR`, `UV_PYTHON_INSTALL_DIR`, `ENABLE_TOOL_SEARCH`, `CLAUDE_CODE_DISABLE_AUTO_MEMORY`, `CLAUDE_CONFIG_DIR`, `CLAUDE_PROJECT_DIR`. It does not use `ENV_STRIP_LIST` or the `ORION_CONNECTOR_` prefix.

The `process.env` it copies depends on the caller:

| Caller | Process | Base |
| --- | --- | --- |
| `delegate_to_cli` (`startDelegation`, `ccw/services/delegation-manager.mjs`) and `execute_cli_inprocess` (`startCliRun`, `ccw/services/cli-runner.mjs`) tools of the built-in `orion-tools` server (`ccw/orion-tools-mcp-server.mjs`) | The sidecar host | The host manifest environment |
| `orion cli` (`cli/commands/cli-direct.mjs`), `orion delegate` (`cli/commands/delegate.mjs`, through `startDelegation`) and the `ccw` CLI (`ccw/cli/ccw-cli.mjs`) | A child of Bash | The Bash environment |

On the in-process path the external CLI receives every host variable not in `STRIP_ENV_KEYS`, including the other provider keys, `EXA_API_KEY`, `FIRECRAWL_API_KEY`, `MUAPI_API_KEY` and `ORION_CONNECTOR_*` when the host has them. The delegation flow and the sandbox policy around it are in [ccw.md](ccw.md).

## Nested bot query host

`executeQuery` in `bot/bot-service.mjs`, called by the Telegram and Discord bots, spawns `node <sidecar entry>` with `{ ...process.env, CLAUDE_PROJECT_DIR, ORION_BOT_SESSION: '1', ORION_BOT_PLATFORM, ORION_BOT_CHAT_ID }`. This child is another sidecar host and carries the full bot host environment, secrets included. The bot host is described in [bot-service.md](bot-service.md).

## PTY terminal

`pty_spawn` (`src-tauri/src/commands/pty.rs`) builds the child with `portable_pty::CommandBuilder::new(&shell)`. In the `portable-pty` version pinned in `src-tauri/Cargo.lock`, `CommandBuilder::new` seeds the command's environment with the full Rust process environment (`get_base_env` copies `std::env::vars_os()`, and on Unix adds `SHELL` when it is unset). `pty_spawn` then loops over `std::env::vars()` and calls `cmd.env` for every name not in `SENSITIVE_VARS` (`ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY`, `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY`, `LANGFUSE_BASE_URL`, `DEVICE_ID`, `ORION_PROXY_URL`). That loop only re-sets names that are already present; it never removes a name, so a `SENSITIVE_VARS` name that is in the Rust process environment is still in the PTY child's environment. The shell, arguments and cwd come from the caller (`src/lib/terminal/pty-bridge.ts`). `spawn_install_pty` (`src-tauri/src/commands/onboarding.rs`) delegates to `pty_spawn` with `/bin/bash -lc <install command>`, so onboarding install steps get the same environment. The PTY commands are listed in [tauri-command-surface.md](tauri-command-surface.md).

The PTY never sees the host manifest. It sees whatever is in the Rust process environment: the launch environment, anything `load_dotenv` loaded from a `.env` file, and the values Rust sets with `std::env::set_var`. To exclude a name from the PTY, the builder must remove it (`env_remove` or `env_clear`); skipping it in the copy loop has no effect.

## Other spawn sites

These pass no `env` option, or spread `process.env`, so the child gets the full environment of the process that runs them:

| Site | Child | Runs in |
| --- | --- | --- |
| `lib/cli-tools-section.mjs` (`spawnSync`) and `ccw/cli/command-builder.mjs` (`spawn`) | `which` / `where` availability probes | The process that calls them: the host for prompt building (`engine/pi-system-prompt.mjs` imports `cli-tools-section.mjs`) and for in-process external CLI runs |
| `ccw/tools/context-packer.mjs` (`findFilesByKeywords`, `execFileSync('grep', ...)`) | `grep` | A Bash child: it is reached through `handleSmart`, which only `ccw/cli/ccw-cli.mjs` calls (the `orion-tools` server imports `handlePack`, which does not spawn) |
| `ccw/tools/codexlens-cli.mjs` (`execFile('uvx', ...)` with `{ ...process.env, ...filteredEnv }`) | `codexlens-search` | A Bash child (imported only by `ccw/cli/ccw-cli.mjs`) |
| `ccw/tools/detect-changed-modules.mjs` (`execFileSync('git', ...)`: `rev-parse`, `diff`) | `git` in a model-chosen directory | The host, through the `detect_changed_modules` tool of the built-in `orion-tools` server (`ccw/orion-tools-mcp-server.mjs`); also a Bash child through `ccw/cli/ccw-cli.mjs` |
| `ccw/tools/generate-module-docs.mjs` and `ccw/tools/generate-ddd-docs.mjs` (`execSync(command, ...)` through `/bin/bash`) | An external CLI built by `buildCliCommand`; `buildSpawnEnv` is not applied | A Bash child (imported by `ccw/cli/ccw-cli.mjs` and `cli/commands/docs-direct.mjs`) |

## Secret reachability

What each child kind can receive from the secret members of the host manifest. "Strip-listed" means the name is in `ENV_STRIP_LIST`.

| Secret | Bash and `orion` CLI | Command hook | Plugin script tool / post-install | stdio MCP server | External CLI, in-process caller | Nested bot host | PTY |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `DEVICE_ID`, `LANGFUSE_SECRET_KEY` (strip-listed) | No as a variable. The `DEVICE_ID` value is in the media-creds file | No | No | Only if its definition names it | No (`STRIP_ENV_KEYS`) | Yes | Yes when the name is in the Rust process env (launch env or `.env`); `SENSITIVE_VARS` does not remove it |
| `GEMINI_API_KEY` (strip-listed) | No as a variable. In the media-creds file when Gemini is BYOK | No | No | Only if its definition names it | No (`STRIP_ENV_KEYS`) | Yes | Yes when in the Rust process env |
| `OPENAI_API_KEY`, `GROQ_API_KEY`, `XAI_API_KEY`, `OPENROUTER_API_KEY`, `MISTRAL_API_KEY`, `CEREBRAS_API_KEY`, `DEEPSEEK_API_KEY`, `MINIMAX_API_KEY` (strip-listed) | No | No | No | Only if its definition names it | Yes | Yes | Yes when in the Rust process env |
| `EXA_API_KEY`, `FIRECRAWL_API_KEY` (strip-listed) | No | No | No | Its own web server; others only if their definition names it | Yes | Yes | Yes when in the Rust process env |
| `ZAI_API_KEY`, `AI_GATEWAY_API_KEY`, `AZURE_OPENAI_API_KEY`, `MUAPI_API_KEY` (not strip-listed) | Only if the Pi SDK's `caller_env` carries it | No | No | Only if its definition names it | Yes | Yes | Yes when in the Rust process env |
| `ORION_CONNECTOR_<SLUG>` (prefix-stripped) | No | No | No | Only if its definition names it | Yes | Yes | Only when in the Rust process env; Rust stages the forwarded values on the host command, not on its own process |

The table leaves out the host-run `git` processes (plugin install, marketplace sync, `detect_changed_modules`) and the `which` / `where` probes. They inherit the full host environment, so every secret in the host manifest reaches them.

## Changing this safely

1. **New host secret.** Add it to `SECRET_HOST_FIELDS` and to `ORION_INTERNAL_STRIP` in `config/env-strip.mjs`. If the in-process external CLI path must not see it, add it to `STRIP_ENV_KEYS` in `ccw/cli/executor.mjs` too; that list is separate. A secret missing from `ENV_STRIP_LIST` is removed from Bash only by the floor, which depends on what the Pi SDK passes.
2. **New spawn site.** Pick a builder from the table above; never pass `process.env` or a spread of it. Hook-like and Bash-like children use `buildSafeChildEnv`; third-party servers use an allow-list. Find existing spawn sites with `rg -l "child_process" src-tauri/sidecar -g '!node_modules' -g '!*.spec.*' -g '!scripts/**'` (the MCP SDK and Pi SDK spawn internally and do not appear in that list). On the Rust side, a `portable_pty::CommandBuilder` or `std::process::Command` starts from the full Rust process environment; exclude a name with `env_remove` or start from `env_clear`.
3. **A child needs a credential.** Pass it explicitly: through the child's own definition (stdio MCP `env`), through a `0o600` per-query file named by a path variable (the `orion` CLI pattern), or through a grant from `issueTrustedCredentialGrant` bound to the child's purpose. Do not widen a builder.
4. **A child needs a non-secret variable.** The floor carries only `PATH`, locale and `TMPDIR`. Add the variable in the code that builds that child's env, or export it in the Bash middleware; adding it to the host manifest alone does not reach a floor child.
5. **Test at the child.** Assert on the env object the spawn receives (the pattern in `tests/unit/sidecar/pi-sandbox/environment-floor-runtime.spec.ts`), or run `env` inside the child; logging the parent's env proves nothing about the child.

## Key files

| Path | Owns |
| --- | --- |
| `src-tauri/src/sidecar/config.rs` | Host manifest: `SECRET_HOST_FIELDS`, `NONSECRET_HOST_FIELDS`, `is_manifest_host_field`, `forward_connector_keys`, `populate_sidecar_env_candidate`, `configure_sidecar_env_with_publication`, `load_dotenv` |
| `src-tauri/sidecar/permissions/run-policy-context.mjs` | `buildSafeChildEnv`, `safeBaseEnv`, `issueTrustedCredentialGrant` |
| `src-tauri/sidecar/config/env-strip.mjs` | `ENV_STRIP_LIST`, `ENV_STRIP_PREFIXES`, `resolveStripNames` |
| `src-tauri/sidecar/engine/pi-sandbox/env-hardening.mjs` | `validateHostEnv`, `hardenPath` |
| `src-tauri/sidecar/engine/pi-sandbox/bash-wrapper.mjs` | Bash env assembly and spawn |
| `src-tauri/sidecar/engine/pi-hooks.mjs` | `createEnvIsolationMiddleware` (`unset` and `export` prefix) |
| `src-tauri/sidecar/query/build-query-context.mjs` | Per-query CLI config and media-creds files |
| `src-tauri/sidecar/engine/pi-hook-adapter.mjs` | Command hook spawn |
| `src-tauri/sidecar/plugins/tool-loader.mjs`, `plugins/post-install.mjs`, `plugins/plugin-registry.mjs`, `plugins/marketplace-sync.mjs` | Plugin tool, post-install and git spawns |
| `src-tauri/sidecar/engine/stdio-safe-env.mjs`, `engine/external-mcp-manager.mjs`, `config/mcp-loader.mjs` | stdio MCP env and `${NAME}` expansion |
| `src-tauri/sidecar/ccw/cli/executor.mjs` | `buildSpawnEnv`, `STRIP_ENV_KEYS` |
| `src-tauri/sidecar/bot/bot-service.mjs` | Nested bot query host spawn |
| `src-tauri/src/commands/pty.rs` | `pty_spawn`, `SENSITIVE_VARS` |

## Related docs

- [env-var-forwarding.md](env-var-forwarding.md): Rust-to-host forwarding and the frozen manifest.
- [../development/environment-variables.md](../development/environment-variables.md): every variable, who sets it and who reads it.
- [sdk-sandbox-and-permissions.md](sdk-sandbox-and-permissions.md): access modes, the OS sandbox and the credential path floor.
- [credentials-and-auth.md](credentials-and-auth.md): where each credential is stored.
- [temp-file-conventions.md](temp-file-conventions.md): lifetime of the per-query runtime files.
- [mcp-config-pipeline.md](mcp-config-pipeline.md): MCP config loading and `${NAME}` expansion.
- [hooks.md](hooks.md): the command hook pipeline.
- [ccw.md](ccw.md): external CLI delegation.
