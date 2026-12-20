> Last verified against code: **2026-11-11**.

# Environment variables

This is the reference for the environment variables a developer or operator can set in Orion, plus the ones the app sets for itself, grouped by the process that reads them: the Rust app, the sidecar hosts it spawns, the Next.js frontend, the Cloudflare Worker, CI and release, and the eval and research tooling. It is for anyone setting up a machine, debugging a value that "is set but has no effect", or adding a new variable. How variables are forwarded to and stripped from child processes is covered in [env-var-forwarding.md](../architecture/env-var-forwarding.md); which variables each kind of child process (Bash, hooks, MCP servers, the `orion` CLI) receives in [child-process-environment.md](../architecture/child-process-environment.md); Worker secret handling in [cloudflare-secrets-pattern.md](../architecture/cloudflare-secrets-pattern.md); Langfuse masking and sampling in [langfuse-tracing-architecture.md](../architecture/langfuse-tracing-architecture.md); first-time machine setup in [local-setup.md](local-setup.md).

Every table below was built from a code search. Each section gives the command, so the list can be regenerated when it drifts. The commands match comments and string literals as well as real reads, so read the hit before trusting it.

## The one rule that explains most surprises

The Rust app is the only process that reads your shell environment and the repo `.env` file. Every sidecar host it spawns gets a rebuilt environment:

1. `configure_sidecar_env_with_publication` (`src-tauri/src/sidecar/config.rs`) fills a scratch command with candidate values.
2. It rejects any key that is not in `SECRET_HOST_FIELDS`, `NONSECRET_HOST_FIELDS`, or a well-formed `ORION_CONNECTOR_<SLUG>` name (`is_manifest_host_field`). The spawn fails with `trusted host environment field is not in frozen manifest: <KEY>`.
3. It calls `cmd.env_clear()` and sets only the accepted fields.

So a variable read by sidecar code (`process.env.X`) reaches a Rust-spawned host only if Rust stages it and it is in the manifest. Setting `ORION_SDK_DEBUG=true` in `.env` or in the shell that runs `npm run tauri:dev` does nothing to the sidecar. Those sidecar knobs take effect only when the sidecar runs outside Rust (tests, scripts, the `orion` CLI run from a terminal) or when sidecar code sets them itself.

List the manifest:

```bash
rg -n -A85 '^const SECRET_HOST_FIELDS' src-tauri/src/sidecar/config.rs
```

## Where values come from

| Source | Read by | Loaded by |
|--------|---------|-----------|
| Shell environment of the launching process | Rust app | Process start |
| `.env` (development builds) | Rust app | `load_dotenv` in `src-tauri/src/sidecar/config.rs` |
| `.env.bundle` then `.env` inside the app's resource directory (packaged builds) | Rust app | `load_dotenv` |
| Worker `GET /config` response | Rust app, then forwarded to sidecar hosts | `fetch_proxy_config` in `src-tauri/src/sidecar/config.rs` |
| OS keychain BYOK keys | Rust app, then forwarded | `resolve_snapshot_from_db_path` in `src-tauri/src/sidecar/config.rs`; storage and change flow in [credentials-and-auth.md](../architecture/credentials-and-auth.md) |
| `wrangler.toml` `[vars]` and `wrangler secret put` | Worker | Cloudflare runtime |
| `secrets.*` in `.github/workflows/*.yml` | CI and release jobs | GitHub Actions |
| `evals/langfuse/.env` | `evals/langfuse/run.mjs`, `evals/langfuse/setup-langfuse.mjs`, `evals/langfuse/scripts/*.mjs` | `dotenv` with an explicit path |
| `~/.claude/.env` | `tools/ouros_harness.py` (`_load_env`); `tools/nia_docs.py` (`load_api_key`) and `tools/exa_search.py`, which also try `./.env` | Hand-rolled line parser |

### How `load_dotenv` picks a file

`load_dotenv` runs early in `run()` (`src-tauri/src/lib.rs`), before Sentry starts, and again before each host spawn (`sidecar/manager.rs`, `sidecar/registry/lifecycle.rs`, `sidecar/cron_service.rs`, `sidecar/bot_service.rs`). It walks the candidates from `dotenv_candidate_paths` and stops at the first file that loads:

1. Packaged build (not a debug Cargo executable), or any build whose resource directory looks like a bundled runtime root (`is_bundled_runtime_root`): `<resources>/.env.bundle`, then `<resources>/.env`. A path that resolves outside the resource directory is refused with a warning. Checkout files are never read.
2. Otherwise (development build): `<repo root>/.env` (the parent of `CARGO_MANIFEST_DIR`), then `.env` in the current directory, then in its parent, then next to the executable.

When none loads, it logs `No .env file found - relying on system environment`. No other file name is tried: `.env.local` is never loaded by the Rust app.

`load_dotenv` uses `dotenvy::from_path`, which does not overwrite a variable that is already set. A value exported in the shell that launches the app wins over the same name in `.env`. Because the per-spawn calls also never overwrite, changing a value that is already loaded has no effect until the app restarts; a name added to `.env` while the app runs is picked up at the next host spawn.

The release workflow writes `src-tauri/.env.bundle` in the step "Generate runtime env for Langfuse observability" (`.github/workflows/release.yml`), and `src-tauri/tauri.conf.json` bundles it as a resource. It holds `LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY` only when the release secrets are set; otherwise it is empty. `.env`, `.env.local`, `.dev.vars` and `src-tauri/.env.bundle` are all in `.gitignore`.

The repo-root `.env.example` is a commented template for `.env` and lists only a few of the variables on this page. Use the tables below for the full set.

## Rust app (`src-tauri/src`)

Regenerate:

```bash
rg -n 'env::var(_os)?\(' src-tauri/src
```

Hits inside `#[cfg(test)]` modules and `env!("CARGO_…")` compile-time reads are not listed here. Secret means the value grants access to an account or a paid API.

### User-settable

| Name | Reader (file, symbol) | Purpose | Default when unset | Secret |
|------|----------------------|---------|--------------------|--------|
| `ANTHROPIC_API_KEY` | `sidecar/config.rs` `get_sdk_auth_config` | When no Anthropic BYOK key is in the keychain and `ORION_PROXY_URL` is unset, a non-empty value selects `SdkAuthConfig::DirectApi` | Empty or unset selects the default Worker proxy | Yes |
| `ORION_PROXY_URL` | `sidecar/config.rs` `get_sdk_auth_config`, `populate_sidecar_env_candidate`; `commands/billing.rs` `get_worker_url` | Worker base URL for the Anthropic proxy, `/config` and billing calls. Set means proxy mode unless an Anthropic BYOK key is stored. Always forwarded to sidecars (the default when unset) | `https://your-proxy.example.com` | No |
| `SENTRY_DSN` | `lib.rs` `resolve_sentry_dsn` | Native Sentry DSN fallback when the Worker `/config` fetch (`fetch_sentry_dsn_sync`, made only in proxy auth mode, 2 s timeout) returns none. The app then writes the chosen DSN back into its own environment for the crashpad handler | None (Sentry client initialises without a DSN) | No |
| `ORION_TELEMETRY_OPT_OUT` | `lib.rs` `run`; `commands/sentry.rs` `get_telemetry_opt_out` | `1` or `true` starts the native Sentry client without a DSN and makes `get_telemetry_opt_out` return true. The native client set up in `run` reads only this variable, not the `telemetry_opt_out` preference | Not opted out | No |
| `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY` | `sidecar/config.rs` `populate_sidecar_env_candidate` | Local fallback when `/config` returns no `langfuse` block | Not forwarded | Secret key: yes |
| `LANGFUSE_BASE_URL` | same | Langfuse host forwarded to sidecars (the `/config` value wins) | `https://us.cloud.langfuse.com` | No |
| `LANGFUSE_MASK_LEVEL` | same | Masking level forwarded to sidecars | `full` when `/config` returns a `langfuse` block, `none` otherwise | No |
| `LANGFUSE_MASK_CONTENT` | same | Forwarded only when `/config` returns a `langfuse` block | `true` | No |
| `OPENAI_API_KEY`, `GROQ_API_KEY`, `XAI_API_KEY`, `OPENROUTER_API_KEY`, `MISTRAL_API_KEY`, `CEREBRAS_API_KEY`, `DEEPSEEK_API_KEY`, `MINIMAX_API_KEY`, `ZAI_API_KEY` | same | Pi provider key, lowest priority: keychain BYOK (not consulted for MiniMax and Z.ai), then `/config` `piProviderKeys`, then this local value | Not forwarded | Yes |
| `GEMINI_API_KEY` | same | Google key shared by Pi and media tools. Priority: BYOK, then `/config` `gemini`, then this value; each must pass `validate_opaque_provider_key` | Not forwarded | Yes |
| `AI_GATEWAY_API_KEY` | `sidecar/config.rs` `configure_sidecar_env_with_publication` | Vercel AI Gateway key, used only when `/config` sends none | Removed | Yes |
| `AZURE_OPENAI_API_KEY`, `AZURE_OPENAI_BASE_URL` | same | Both must be set and valid. Any `/config` Azure value, or any of `AZURE_OPENAI_RESOURCE_NAME`, `AZURE_OPENAI_API_VERSION`, `AZURE_OPENAI_DEPLOYMENT_NAME_MAP`, removes both | Removed | Key: yes |
| `MUAPI_API_KEY` | `sidecar/config.rs` `populate_sidecar_env_candidate` | Direct muapi key for media tools | Not forwarded | Yes |
| `EXA_API_KEY`, `FIRECRAWL_API_KEY` | same | Web-search keys, used only when `/config` sends none | Not forwarded | Yes |
| `OLLAMA_ENABLED`, `OLLAMA_BASE_URL` | same; `OLLAMA_BASE_URL` also `commands/ollama.rs` `get_endpoint` | Forwarded verbatim when set; `engine/pi-model-registry.mjs` registers the Ollama provider when `OLLAMA_ENABLED` is `true`. Nothing in `src-tauri/src` sets `OLLAMA_ENABLED`, so it comes only from `.env` or the shell | `OLLAMA_BASE_URL` falls back to `http://localhost:11434` in `get_endpoint` | No |
| `ORION_ACCESS_POLICY_ENABLED` | `access_policy.rs` `rollout_state` | Reported by the `get_access_policy_rollout` command | `true` | No |
| `ORION_ACCESS_POLICY_FORCE_SANDBOXED` | same | Reported by the same command | `false` | No |
| `ORION_OSV_DISABLED` | `commands/osv.rs` | `1` skips the OSV malware pre-flight | Pre-flight runs | No |
| `OSV_ENDPOINT` | `commands/osv.rs` `endpoint` | OSV query endpoint override | `https://api.osv.dev/v1/query` | No |
| `ORION_ENABLE_EDGES_AUDIT` | `commands/memory.rs` | Must be `1` or the memory edges audit command returns `audit disabled` | Disabled | No |
| `ORION_SERVER_URL` | `state.rs` `AppState::new` | Sync server URL given to `SyncManager` | `http://localhost:3005` | No |
| `ORION_CONTINUITY_ROOT` | `commands/conversation/crud.rs` | Continuity directory cleaned on conversation delete. The sidecar reads the same name (`cleanup-conversation.mjs` `resolveContinuityRootFromEnv`), but it is not a manifest field, so a Rust-launched sidecar always derives its root from `ORION_APP_DATA_DIR`; setting it makes the two processes use different directories | `<app data>/continuity` | No |
| `ORION_SDK_VERBOSE` | `sidecar/registry/routing.rs` `is_verbose` | Any value turns on verbose routing logs; read once | Off | No |
| `CODEX_HOME` | `commands/codex_oauth.rs` `codex_cli_auth_present`; also copied to sidecars | Location of the Codex CLI `auth.json` | `~/.codex` | No |
| `SHELL` | `sidecar/config.rs` login-shell PATH probe | Shell used to read the login `PATH` | `/bin/zsh` on macOS | No |

### Set by the app itself

| Name | Writer | Meaning |
|------|--------|---------|
| `ORION_DB_PATH` | `db/mod.rs` (`std::env::set_var` after each verified database publication) | Compatibility copy of the active database path. `get_active_db_path` prefers the in-memory publication and falls back to this |
| `SENTRY_DSN` | `lib.rs` `run` | Resolved DSN, so the crashpad subprocess inherits it |

`FIREBASE_UID` is staged on sidecar hosts, not on the Rust process. `get_orion_home_from_env` (`src-tauri/src/vault/paths.rs`) reads the in-process auth state first and falls back to the variable.

## Sidecar hosts (`src-tauri/sidecar`)

Regenerate the reader list (includes comments; skip `tests/` hits):

```bash
rg -n -o 'process\.env(\.[A-Z][A-Z0-9_]+|\[[^]]+\])' src-tauri/sidecar -g '!node_modules'
```

Some modules read through an injected `env` object or a helper that takes the name as a string (`permissions/access-policy-rollout.mjs`, `engine/pi-provider-containment.mjs`, `observability/langfuse-helpers.mjs`). Catch those with:

```bash
rg -n -o "\benv\.[A-Z][A-Z0-9_]+|'(ORION|LANGFUSE)_[A-Z0-9_]+'" src-tauri/sidecar -g '!node_modules'
```

### Staged by Rust at spawn

These are the manifest fields. Rust sets them; do not set them by hand. Secret fields are `SECRET_HOST_FIELDS` plus every `ORION_CONNECTOR_*`.

| Group | Names | Set by (in `src-tauri/src/sidecar/config.rs`) |
|-------|-------|-----------------------------------------------|
| Host birth | `ORION_ACTIVE_DATABASE_PUBLICATION_V1`, `ORION_HOST_ROLE`, `ORION_PROCESS_GENERATION`, `ORION_DB_PATH` | `stage_host_birth_env`. A role that tries to set one fails the spawn |
| Role fields | `ORION_BOUND_CONVERSATION_ID` (registry), `ORION_NODE_BINARY` and `CLAUDE_PROJECT_DIR` (cron), `ORION_BOT_SERVICE=1`, `CLAUDE_PROJECT_DIR`, `ORION_VAULT_ROOT` (bot) | `HostLaunchRole::fields` |
| Anthropic transport | Proxy mode: `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` (the device id). Direct or BYOK mode: `ANTHROPIC_API_KEY`, with the proxy pair removed | `populate_sidecar_env_candidate` |
| Identity | `DEVICE_ID`, `FIREBASE_UID`, `FIREBASE_EMAIL`; `ORION_VAULT_ROOT` when signed in | same |
| Paths | `CLAUDE_PROJECT_DIR`, `ORION_SIDECAR_DIR`, `ORION_ASSETS_DIR`, `ORION_USER_SKILLS_DIR`, `ORION_APP_DATA_DIR`, `ORION_SKILL_VENVS_DIR`, `ORION_SKILL_NODE_DIR`, `FASTEMBED_CACHE_DIR`, `ORION_NODE_BINARY`, `ORION_UV_PATH`, `AGENT_BROWSER_PATH`, `PATH` | same |
| uv isolation | `UV_PYTHON_INSTALL_DIR`, `UV_CACHE_DIR`, `UV_PYTHON_PREFERENCE=only-managed`, `UV_PYTHON_DOWNLOADS=automatic`, `UV_NO_CONFIG=1`, `UV_LINK_MODE=copy` | same |
| Provider keys and routing | The provider keys from the Rust table, `ORION_PI_BYOK` (comma list of BYOK Pi provider slugs), `ORION_PI_PROXY_PROVIDERS` (from `/config`), `ORION_CONNECTOR_<SLUG>` (`forward_connector_keys`) | same |
| Telemetry | `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY`, `LANGFUSE_BASE_URL`, `LANGFUSE_MASK_LEVEL`, `LANGFUSE_MASK_CONTENT` | same |
| Process | `ORION_PARENT_PID`, `ORION_DEV` (`1` in debug builds, `0` in release), `CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING=1` | same |
| Copied from the Rust environment | `HOME`, `USERPROFILE`, `TMPDIR`, `TEMP`, `TMP`, `LANG`, `LC_ALL`, `LC_CTYPE`, `SYSTEMROOT`, `WINDIR`, `COMSPEC`, `PATHEXT`, `CODEX_HOME` | `configure_sidecar_env_with_publication` |

`ORION_CONNECTOR_<SLUG>` is `connector_env_var(slug)`: the slug upper-cased with `-` turned into `_` (`notion` becomes `ORION_CONNECTOR_NOTION`). The sidecar MCP loader expands `${ORION_CONNECTOR_<SLUG>}` in a server's headers or env. A new connector key takes effect on the next host spawn.

### Set by the sidecar at runtime

These are written by sidecar code, not by Rust.

| Name | Writer | Read by |
|------|--------|---------|
| `ORION_SESSION_TYPE`, `ORION_ACTIVE_PROJECT_NAME`, `ORION_ONBOARDING_NAME`, `ORION_ONBOARDING_STEPS` | `query/build-query-context.mjs` (per query; `ORION_SESSION_TYPE` defaults to `ad-hoc`) | `query/handler.mjs` (`ORION_SESSION_TYPE === "eval"`) and the in-process evaluator core `hooks/capture-evaluator-core.mjs` (session type, project name). `hooks/para-context-hook.mjs` (the two onboarding variables) and `hooks/initiative-intent-hook.mjs` (`ORION_SESSION_TYPE`) also read them, but they run as hook children with `buildSafeChildEnv('pi-hook')`, which does not carry them |
| `ORION_CLI_CONFIG` | `query/build-query-context.mjs`; also exported into each Bash command by `engine/pi-hooks.mjs` | `cli/config.mjs`, `ccw/cli/ccw-cli.mjs` |
| `ORION_MEDIA_CREDS` | exported into each Bash command by `engine/pi-hooks.mjs` | `cli/lib/media-runner.mjs` |
| `ORION_DB_PATH` | `sdk-runner.mjs` rewrites it when a forwarded active database path differs | every DB reader |
| `ORION_BOT_SESSION=1`, `ORION_BOT_PLATFORM`, `ORION_BOT_CHAT_ID` | `bot/bot-service.mjs` `spawn` env for each bot query child | `query/handler.mjs`, `engine/pi-session-host.mjs` |
| `ORION_VAULT_ROOT` | `ccw/cli/ccw-cli.mjs`, from the CLI config file | CCW CLI code in that process |

`ORION_BOT_SESSION` is also read by `query/compose-pi-tool-middleware.mjs`. `query/handler.mjs` and `query/neutral-mcp-catalog.mjs` also read `ORION_CRON_JOB`; `query/handler.mjs` reads `ORION_CRON_JOB_ID`, `ORION_CRON_JOB_NAME` and `ORION_CRON_EXECUTION_MODE`. `engine/pi-proxy-config.mjs` and `engine/pi-session-host.mjs` read `ORION_DEVICE_ID` before falling back to `DEVICE_ID`; `query/handler.mjs` (balance warning) and `query/pi-billing-gate.mjs` read `ORION_DEVICE_ID` alone and skip their check when it is unset. Outside the test suites, nothing in the tree sets these names, so in a Rust-launched app they are always unset.

A running host never changes its provider keys or `ORION_PI_BYOK`. `applyCredentialHotswap` in `engine/pi-model-registry.mjs` would set them from a credential command (`credentials_apply` in `sdk-runner.mjs` and `cron/cron-service.mjs`, `credentialsApply` in `bot/bot-service.mjs`), but no Rust code sends either (`rg -n -i 'credentials_?apply' src-tauri/src` prints nothing; `src-tauri/tests/credential_hotswap_disabled.rs` asserts the producer is absent). A credential change reaches the hosts only through a restart (`restart_for_credential_mutation_with_compensation_and_wait` in `src-tauri/src/commands/auth.rs`), which stages the new values at spawn.

### Developer knobs (effective only outside a Rust launch)

None of these is in the manifest. Under `npm run tauri:dev` they are cleared before the sidecar starts. They apply in tests, in scripts that run the sidecar directly, and (for the CLI ones) when written on the command line of a Bash command inside a session; such a command starts from a fixed base environment (see [What user Bash commands see](#what-user-bash-commands-see)), so it inherits none of them.

| Name | Reader | Effect | Default |
|------|--------|--------|---------|
| `ORION_ACCESS_POLICY_ENABLED`, `ORION_ACCESS_POLICY_FORCE_SANDBOXED` | `permissions/access-policy-rollout.mjs` | `resolveEffectiveAccessMode` returns `sandboxed` when the first is false or the second is true | `true`, `false` |
| `ORION_AGENT_MIGRATION_DISABLED`, `ORION_AGENT_MIGRATION_DRY_RUN` | `agents/runtime-migration.mjs` | `1` skips, or dry-runs, the agent runtime migration | Runs |
| `ORION_PARA_MANIFEST_MIGRATION_DISABLED`, `ORION_PARA_MANIFEST_MIGRATION_DRY_RUN` | `para/manifest-runtime-migration.mjs` | Same, for the PARA manifest migration | Runs |
| `ORION_PARA_DRIFT_DETECT_DISABLED` | `para/status-drift-detector.mjs` | `1` skips status drift detection | Runs |
| `ORION_VAULT_INDEX_QUEUE_HOOKS` | `vault-index/write-guard.mjs`, `vault-index/hook-enqueue.mjs`, `engine/pi-hook-adapter.mjs` | `1` enables vault-index hook queueing | Off |
| `ORION_ACTIVE_SESSIONS_REGISTRY`, `ORION_CROSS_PROJECT_FEED` | `sessions/registry.mjs`, `sessions/queries.mjs` | `1` enables each feature | Off |
| `ORION_MCP_CONNECT_TIMEOUT_MS` | `engine/external-mcp-manager.mjs` | External MCP connect deadline | `8000` |
| `ORION_MCP_OAUTH_CONNECT_TIMEOUT_MS` | `engine/mcp-oauth/oauth-singleton.mjs` | OAuth MCP connect timeout | `10000` |
| `ORION_MCP_PROBE_TIMEOUT_MS` | `config/mcp-probe.mjs` | MCP probe timeout | `5000` |
| `ORION_MCP_FLATTEN_MAX` | `engine/mcp-bridge.mjs`, `config/mcp-audit.mjs` | Cap on flattened external MCP tools | `60` in `mcp-bridge.mjs` |
| `ORION_OSV_DISABLED`, `OSV_ENDPOINT` | `engine/osv-malware-check.mjs` | Same meaning as the Rust pair | Check runs |
| `ORION_CONTAIN_CODEX`, `ORION_CODEX_LIVE_SMOKE` | `engine/pi-provider-containment.mjs` | `ORION_CONTAIN_CODEX=1` blocks the `openai-codex` provider unless `ORION_CODEX_LIVE_SMOKE=1` | Not contained |
| `ORION_TXN_ID_INJECT` | `engine/transaction-id.mjs` | `true` enables transaction-id injection | Off |
| `ORION_SDK_DEBUG` | `protocol/emit.mjs` | `true` enables debug logging | Off |
| `ORION_TELEMETRY_OPT_OUT`, `SENTRY_DSN`, `NODE_ENV` | `sdk-runner.mjs` | Sidecar Sentry starts only when `SENTRY_DSN` is set and `ORION_TELEMETRY_OPT_OUT` is unset or empty. Any non-empty value, including `0`, opts out here; the Rust reader accepts only `1` or `true` | Not started |
| `LANGFUSE_SAMPLE_RATE`, `LANGFUSE_FLUSH_BATCH_SIZE`, `LANGFUSE_FLUSH_INTERVAL_MS`, `ORION_VERSION`, `ORION_COMMIT` | `observability/langfuse-helpers.mjs`, `observability/langfuse-init.mjs` | Trace sampling, flush tuning, release metadata | See the code |
| `ORION_DIR` | `lib/paths.mjs` `bundledPromptsDir`, `sdk-runner.mjs` | App root for `prompts/`; falls back to `CLAUDE_PROJECT_DIR`, then `process.cwd()`. Rust does not set it | Fallback |
| `ORION_CONTINUITY_ROOT` | `cleanup-conversation.mjs` `resolveContinuityRootFromEnv` | Continuity root override; see the Rust row for the split it causes | `ORION_APP_DATA_DIR`-derived root |
| `ORION_CLI_PROXY` | `cli/orion-cli.mjs` | `1` sends `orion cli` and `orion docs` through the CCW proxy groups instead of the direct handlers | Direct |
| `CCW_MAX_SESSIONS`, `CCW_IDLE_TIMEOUT_MS`, `CCW_ALLOWED_TOOLS`, `CCW_DEBUG`, `CODEXLENS_DATA_DIR`, `CODEXLENS_INDEX_DIR` | `ccw/cli/session-policy.mjs`, `ccw/cli/command-builder.mjs`, `ccw/tools/` | CCW session policy and CodexLens paths | See the code |
| `ORION_PI_LIVE_SMOKE` | `scripts/pi-live-tool-smoke.mjs`, `scripts/run-pi-installed-smoke.mjs`, `src-tauri/sidecar/scripts/pi-installed-live-smoke.mjs` | Must be `1`, with `--confirm-network`, before a live network smoke runs | Refused |

To make one of these work in the desktop app, add it to `NONSECRET_HOST_FIELDS` (or `SECRET_HOST_FIELDS`) and stage it in `populate_sidecar_env_candidate`. See [Adding a variable](#adding-a-variable).

### What user Bash commands see

A user Bash command does not inherit the sidecar's `process.env`. Three steps shape its environment:

1. `engine/pi-sandbox/bash-wrapper.mjs` (`createSandboxedBashTool`) builds the child env from `buildSafeChildEnv('pi-bash')` (`permissions/run-policy-context.mjs`): a fixed base of `PATH`, `LANG`, `LC_ALL` and `TMPDIR` on macOS and Linux, or `PATH`, `SystemRoot`, `ComSpec`, `PATHEXT`, `TEMP` and `TMP` on Windows. Any `env` the tool caller passes is layered on top.
2. It passes that env through `validateHostEnv` (`engine/pi-sandbox/env-hardening.mjs`), which deletes every name in `ENV_STRIP_LIST` (`config/env-strip.mjs`) and every key starting with an `ENV_STRIP_PREFIXES` entry (`ORION_CONNECTOR_`).
3. The Pi Bash middleware (`engine/pi-hooks.mjs` `createEnvIsolationMiddleware`) prepends `unset` of `ENV_STRIP_LIST` (imported as `ORION_INTERNAL_ENV_VARS` from `query/handler.mjs`) to the command text, then exports `ORION_CLI_CONFIG` and `ORION_MEDIA_CREDS` when the turn has those files.

So a sidecar variable reaches a Bash command only when the middleware exports it or the command line sets it. `HOME` and `SHELL` are not in the base env.

`CLAUDE_PROJECT_DIR`, `ORION_ASSETS_DIR` and `ORION_USER_SKILLS_DIR` are not in `ENV_STRIP_LIST`. They still do not reach a Bash command unless the tool caller passes them, because the step 1 base does not include them. A secret missing from `ENV_STRIP_LIST` is likewise exposed only through the caller-supplied `env`. Details: [child-process-environment.md](../architecture/child-process-environment.md#bash-tool-call).

## Next.js frontend (`src`)

Regenerate:

```bash
rg -n 'process\.env|NEXT_PUBLIC_|__ENV__' src -g '!**/generated/**'
```

The exclusion matters: `src/lib/generated/hooks-catalog.json` embeds sidecar hook sources, whose `process.env` reads are not frontend reads.

| Name | Reader | Effect | Default |
|------|--------|--------|---------|
| `NEXT_PUBLIC_ENABLE_DYNAMIC_LIMITS`, `NEXT_PUBLIC_ENABLE_TIERED_STORAGE`, `NEXT_PUBLIC_ENABLE_MEMORY_WATCHDOG`, `NEXT_PUBLIC_ENABLE_FLOATING_PERMISSIONS`, `NEXT_PUBLIC_ENABLE_MESSAGE_QUEUE` | `src/lib/feature-flags.ts` `getEnvFlag` | `'true'` turns the `FEATURES` flag on, any other value turns it off | `true` |
| `NEXT_PUBLIC_DEV_SHOW_COMPLETION_STATS` | same | Completion stats badge | `false` |
| `NEXT_PUBLIC_PARA_INIT` | `src/components/providers/ParaProvider.tsx` | `false` skips PARA initialisation | Runs |
| `NEXT_PUBLIC_ORION_ENABLE_EDGES_AUDIT` | `src/app/memory/filter-demo/page.tsx` | `1` enables the audit control on that page | Off |
| `NODE_ENV`, `VITEST` | many; `isTestRuntime` in `src/lib/feature-flags.ts` | Dev-only UI and test helpers | Build-dependent |
| `HOME`, `SHELL` | `src/hooks/useTerminal.ts`, `src/lib/terminal/inline-executor.ts`, `src/lib/terminal/shell.ts` | Terminal defaults, guarded by `typeof process` | `/tmp` cwd fallback in `inline-executor.ts` |

`getEnvFlag` builds the key at runtime (`NEXT_PUBLIC_${name}`) and checks `window.__ENV__` first. Nothing in `src/` assigns `window.__ENV__`. The overrides take effect where `process.env` holds the name at runtime (Vitest and other Node runs); whether a value set at `next build` time reaches the exported app through this computed key is not established by the code, so do not rely on these flags to change a shipped build.

Test and build tooling at the repo root reads `CI` (`playwright.config.ts`, `vitest.config.ts`), `BASE_URL`, `PLAYWRIGHT_VISUAL_ONLY`, `PLAYWRIGHT_STATIC_EXPORT` and `PLAYWRIGHT_E2E_ONLY` (`playwright.config.ts`), and `API_URL` (`tests/support/fixtures/custom-fixtures.ts`, `tests/support/fixtures/factories/task-factory.ts`, `tests/support/fixtures/factories/session-factory.ts`; default `http://localhost:3000/api`).

## Cloudflare Worker (`orion-worker`)

Regenerate:

```bash
rg -n -A36 '^export type Bindings' orion-worker/src/index.ts
```

`[vars]` in `orion-worker/wrangler.toml` holds the plain values. Every other string binding is a secret set with `wrangler secret put <NAME>`; see [cloudflare-secrets-pattern.md](../architecture/cloudflare-secrets-pattern.md). Routes and bindings are mapped in [worker-overview.md](../architecture/worker-overview.md); deploying and setting secrets in [worker-operations.md](worker-operations.md).

| Name | Kind | Used for |
|------|------|----------|
| `BILLING_ENABLED` | `[vars]` | Billing gate |
| `FIREBASE_PROJECT_ID` | `[vars]` | Firebase token verification (each `extractAuth` call falls back to `your-firebase-project`) |
| `RATE_LIMIT_KV` | KV binding | Rate limits, per-user caches, and operator flags such as `app:kill_switch`, `app:model_catalog`, `pi_proxy_v1` and `update:stable_tag`; full list in [worker-operations.md](worker-operations.md#operator-flags) |
| `USAGE_DB` | D1 binding | Usage and billing data |
| `ANTHROPIC_API_KEY` | secret | Pooled Anthropic key for the `/v1/messages` proxy |
| `GEMINI_API_KEY`, `MUAPI_API_KEY` | secret | Pooled keys for the `/gemini` and `/muapi` proxies. `GEMINI_API_KEY` is also handed out in `/config` `piProviderKeys.gemini` |
| `OPENAI_API_KEY`, `GROQ_API_KEY`, `XAI_API_KEY`, `OPENROUTER_API_KEY`, `MISTRAL_API_KEY`, `CEREBRAS_API_KEY`, `DEEPSEEK_API_KEY`, `MINIMAX_API_KEY`, `ZAI_API_KEY` | secret | Pooled Pi keys, handed out in `/config` `piProviderKeys` unless KV `pi_key_handout_v1` stops them |
| `AI_GATEWAY_API_KEY`, `AZURE_OPENAI_API_KEY` | secret, read through `extendedEnv` (not in `Bindings`) | Handed out as `piProviderKeys['vercel-ai-gateway']` and `['azure-openai']` |
| `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY`, `LANGFUSE_BASE_URL` | secret (base URL optional) | `/config` `langfuse` block; base URL defaults to `https://us.cloud.langfuse.com` |
| `EXA_API_KEY`, `FIRECRAWL_API_KEY` | secret | `/config` `exa` and `firecrawl` blocks |
| `SENTRY_DSN` | secret | `/config` `sentry_dsn` |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_FLAT_PRICE_ID` | secret | Stripe checkout and webhooks |
| `GITHUB_TOKEN` | secret | GitHub API calls behind `/download`, `/changelog`, `/update/latest.json` and `/update/download/:asset` |
| `DISCORD_BUG_WEBHOOK` | secret | Webhook that `POST /feedback` posts to |

Find every Worker read, including the `extendedEnv` ones outside `Bindings`:

```bash
rg -n -o '[eE]nv\.[A-Z][A-Z0-9_]+' orion-worker/src
```

## CI and release (`.github/workflows`)

Regenerate:

```bash
rg -n -o 'secrets\.[A-Z_]+' .github/workflows
```

| Name | Workflow | Used for |
|------|----------|----------|
| `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `KEYCHAIN_PASSWORD`, `APPLE_SIGNING_IDENTITY` | `release.yml` | macOS code signing |
| `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID` | `release.yml` | Notarization |
| `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | `release.yml` | Tauri updater signing key, passed to the macOS and Windows build steps and to the macOS re-package step that signs the notarized `Orion.app.tar.gz` |
| `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY` | `release.yml` | Written into `src-tauri/.env.bundle` |
| `GITHUB_TOKEN` | `release.yml` | Passed as `GITHUB_TOKEN` or `GH_TOKEN` to the steps that call GitHub |
| `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | `promote-release.yml` | Wrangler calls during promotion |

Plain workflow env: `release.yml` sets `UPDATE_ENDPOINT`, `OTA_PLATFORMS`, `WINDOWS_OTA_ENABLED`, `NODE_OPTIONS` and `ORION_BUILD_SOURCE_COMMIT`; `promote-release.yml` sets `UPDATE_ENDPOINT` and `OTA_PLATFORMS`; `test.yml` sets `CI`, `NODE_OPTIONS`, `NPM_CONFIG_ENGINE_STRICT`, `PI_RUNTIME_CONTRACT_SPECS`, and `BASE_URL` with `PLAYWRIGHT_STATIC_EXPORT` for the e2e job; `canvas-restore-guard.yml` also sets `CI`. Job structure: [ci-pipeline.md](ci-pipeline.md) and [release-pipeline.md](release-pipeline.md).

## Evals and research tooling

Regenerate:

```bash
rg -n 'process\.env\.[A-Z_]+|os\.environ|getenv' evals tools
```

| Name | Reader | Purpose |
|------|--------|---------|
| `ANTHROPIC_API_KEY`, `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY` | `evals/langfuse/run.mjs` `validateEnv` | Required; the run stops when one is missing |
| `LANGFUSE_BASE_URL` | `evals/langfuse/run.mjs` and `evals/langfuse/scripts/` | Langfuse host |
| `CLAUDE_PROJECT_DIR`, `ORION_SIDECAR_DIR` | `evals/langfuse/run.mjs`, `evals/langfuse/lib/langfuse-client.mjs` | Repo root and sidecar directory; default to walking up from the script and `<root>/src-tauri/sidecar` |
| `ORION_PROXY_URL` | `evals/langfuse/lib/eval-environment.mjs` | Worker URL for the eval sidecar environment |
| `ORION_APP_DATA_DIR`, `ORION_DB_PATH`, `ORION_VAULT_ROOT` | `evals/release-gates/lib/fixture-environment.mjs` | Written into the fixture env object it builds and checked by `assertFixtureEnvMatches`; not read from `process.env` |
| `EXA_API_KEY` | `tools/exa_search.py` | Exa search |
| `NIA_API_URL`, `NIA_API_KEY` | `tools/nia_docs.py` | Nia docs search |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY` | `tools/ouros_harness.py` | Model access for the research REPL |

`evals/langfuse/run.mjs` loads `evals/langfuse/.env` (template: `evals/langfuse/.env.example`); when run as a CLI it also imports `dotenv/config`, which reads `.env` in the current directory. `tools/ouros_harness.py` fills unset variables from `~/.claude/.env`; `tools/nia_docs.py` looks for `NIA_API_KEY` in `~/.claude/.env`, then `./.env`.

## Adding a variable

1. Decide the process that needs it. If sidecar code reads it in the desktop app, Rust must stage it.
2. For a sidecar variable, add the name to `SECRET_HOST_FIELDS` (secrets) or `NONSECRET_HOST_FIELDS` in `src-tauri/src/sidecar/config.rs`, and set it in `populate_sidecar_env_candidate` or `HostLaunchRole::fields`. A name staged but not listed fails every host spawn. A name listed but not staged is silently absent.
3. If it is a secret, add it to `ORION_INTERNAL_STRIP` in `src-tauri/sidecar/config/env-strip.mjs`. Otherwise neither `validateHostEnv` nor the `unset` prefix removes it (unless its name starts with `ORION_CONNECTOR_`), and it reaches a Bash command whenever a caller-supplied `env` carries it.
4. For a Worker value, add it to `Bindings` in `orion-worker/src/index.ts` and to `[vars]` (plain) or the secrets comment block (secret) in `orion-worker/wrangler.toml`. Never commit a secret value.
5. Never pass a secret through a `NEXT_PUBLIC_*` name.
6. Add the row to this page and rerun the section's search command.

## Key files

| Path | Owns |
|------|------|
| `src-tauri/src/sidecar/config.rs` | `.env` loading, auth mode, the host env manifest and every value staged for sidecar hosts |
| `src-tauri/src/lib.rs` | Startup `load_dotenv` call, native Sentry DSN and opt-out |
| `src-tauri/src/access_policy.rs` | Rust copy of the access-policy rollout flags |
| `src-tauri/sidecar/config/env-strip.mjs` | Variables removed before user Bash commands |
| `src-tauri/sidecar/permissions/run-policy-context.mjs` | `buildSafeChildEnv`, the fixed base env for Bash and hook children |
| `src-tauri/sidecar/lib/paths.mjs` | `ORION_VAULT_ROOT` and `ORION_DIR` path resolution |
| `src-tauri/sidecar/query/build-query-context.mjs` | Per-query variables the sidecar sets |
| `src/lib/feature-flags.ts` | `NEXT_PUBLIC_*` feature flags |
| `orion-worker/src/index.ts` | Worker `Bindings` and `/config` handout |
| `orion-worker/wrangler.toml` | Worker `[vars]`, KV and D1 bindings, secret names |
| `.github/workflows/release.yml` | Release secrets and `.env.bundle` generation |
| `evals/langfuse/run.mjs` | Eval variable validation |

## Related docs

- [env-var-forwarding.md](../architecture/env-var-forwarding.md): forwarding and strip rules between processes
- [child-process-environment.md](../architecture/child-process-environment.md): the environment each kind of child process receives
- [credentials-and-auth.md](../architecture/credentials-and-auth.md): where credentials are stored and how a change reaches the hosts
- [cloudflare-secrets-pattern.md](../architecture/cloudflare-secrets-pattern.md): where Worker secrets live and how `/config` hands keys out
- [worker-operations.md](worker-operations.md): Worker deploys, secrets and KV flags
- [local-setup.md](local-setup.md): machine setup and the env files
- [ci-pipeline.md](ci-pipeline.md): the CI workflows
- [release-pipeline.md](release-pipeline.md): the release workflows and their secrets
