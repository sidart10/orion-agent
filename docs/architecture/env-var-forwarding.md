> Last verified against code: **2026-11-11**.

# Environment Variable Forwarding

How environment variables reach the Node sidecar and the processes it starts, and why a variable set in a parent often never reaches the child. Sidecar paths are relative to `src-tauri/sidecar/`.

## The problem

A child process can miss a variable that looks correctly set in the parent because:
1. The env object is fully specified: `spawn(cmd, args, { env })` replaces the environment instead of inheriting it.
2. An intermediate layer (the Rust manifest, the Bash wrapper, `uv`) drops or strips it.
3. The value was derived from another variable that was empty (`join(undefined, 'tools')` → `'undefined/tools'`).

## Rust → sidecar: a frozen allowlist

`configure_sidecar_env()` → `configure_sidecar_env_with_publication()` in `src-tauri/src/sidecar/config.rs` builds the sidecar env for every Rust-spawned host (registry, legacy manager, cron, bot). Every key must pass `is_manifest_host_field`, which accepts:

- `SECRET_HOST_FIELDS` (provider keys, `ANTHROPIC_AUTH_TOKEN`, `DEVICE_ID`, `LANGFUSE_SECRET_KEY`, ...),
- `NONSECRET_HOST_FIELDS` (paths, flags, `PATH`, `HOME`, locale, `ORION_PARENT_PID`, ...),
- `ORION_CONNECTOR_<SLUG>` names whose segments are uppercase letters and digits (BYOK connector secrets).

An unlisted key fails the spawn with "trusted host environment field is not in frozen manifest". The function then calls `cmd.env_clear()` and sets only the accepted fields. Keys in `SECRET_HOST_FIELDS` and connector keys are recorded as `secret_keys` on the host's credential view.

**A new sidecar env var must be added to one of the two lists** (pick secret vs non-secret deliberately), or the spawn fails. Read the lists in `config.rs`; do not copy them into docs.

The reverse also holds: a variable the sidecar reads but the manifest does not list never reaches a Rust-spawned sidecar, even when it is set in `.env` (`load_dotenv` loads `.env` into the Rust process only). For example `ORION_SDK_DEBUG` (`protocol/emit.mjs`) has no effect in a Rust-launched app. `ORION_ACCESS_POLICY_FORCE_SANDBOXED` is read on both sides but enforced on neither: Rust's `rollout_state` (`src-tauri/src/access_policy.rs`) feeds the `get_access_policy_rollout` command, which only changes how the mode is labelled in the UI (`src/components/chat/ModeControl.tsx`, `src/components/settings/AdvancedSection.tsx`); `send_message` (`src-tauri/src/commands/chat.rs`) takes only `rollout.revision` from it and runs the mode the consent gate allows. The sidecar's copy (`permissions/access-policy-rollout.mjs`) never sees the variable. Inventory of variables: [../development/environment-variables.md](../development/environment-variables.md).

Some values are set only when present in the Rust process environment (for example `MUAPI_API_KEY`, a dev fallback). `ORION_PARENT_PID` is always set; the sidecar uses it to start the parent watchdog (`lib/parent-watch.mjs`, started from `sdk-runner.mjs`).

## Sidecar → child processes

The host manifest stops at the sidecar process. Each kind of child the sidecar starts builds its own env, and the builders do not share a list: Bash and command hooks start from the fixed floor `buildSafeChildEnv` (`permissions/run-policy-context.mjs`), which never reads `process.env`; stdio MCP servers get the allow-list `buildSafeStdioEnv` plus their own `env` block; plugin script tools get an explicit object; external CLI delegation copies `process.env` minus its own `STRIP_ENV_KEYS`. The per-child inventory, the Bash `unset`/`export` prefix (and the subagent path that skips it), the PTY terminal that Rust starts from its own process environment, and which children each host secret can reach are in [child-process-environment.md](child-process-environment.md).

### The strip list

`config/env-strip.mjs` defines `ENV_STRIP_LIST = [...ORION_INTERNAL_STRIP, ...LINKER_HIJACK_STRIP, ...PROXY_STRIP]` and `ENV_STRIP_PREFIXES = ["ORION_CONNECTOR_"]`. `query/handler.mjs` re-exports the list as `ORION_INTERNAL_ENV_VARS`, which `engine/pi-hooks.mjs` turns into the `unset` prefix. The `unset` prefix covers the static names only; the `ORION_CONNECTOR_` prefix is applied by `validateHostEnv` (and by `resolveStripNames`).

- `ORION_INTERNAL_STRIP`: Orion proxy and auth values, Langfuse keys, identity (`DEVICE_ID`, `FIREBASE_*`), runtime paths and flags (`ORION_DB_PATH`, `ORION_VAULT_ROOT`, `ORION_APP_DATA_DIR`, `ORION_PROXY_URL`, `ORION_ACTIVE_PROJECT_DIR`, ...), and most provider keys.
- `LINKER_HIJACK_STRIP`: `LD_*`, `DYLD_*`, `NODE_OPTIONS`, `PYTHONPATH` and other interpreter-injection variables, shell-parsing variables (`IFS`, `BASH_ENV`, `PS4`, ...), git exec and config overrides, TLS CA overrides.
- `PROXY_STRIP`: `HTTP(S)_PROXY`, `ALL_PROXY`, `NO_PROXY`, both cases.

Deliberately not stripped: `CLAUDE_PROJECT_DIR` (skills and CLI runners use it to find the project root) and `ORION_ASSETS_DIR`. Both are `NONSECRET_HOST_FIELDS`.

**Rule: a secret added to `SECRET_HOST_FIELDS` must also go on the strip list.** Current exceptions, present in `SECRET_HOST_FIELDS` but absent from `ENV_STRIP_LIST`: `ZAI_API_KEY`, `AI_GATEWAY_API_KEY`, `AZURE_OPENAI_API_KEY`, `MUAPI_API_KEY`. `MUAPI_API_KEY` cannot simply be added: `orion media workflow` and `orion media agent` run inside Bash and read it from `process.env` (`cli/lib/media-runner.mjs`).

## Rules

1. **Trace the full chain**: parent → any wrapper (manifest, Bash wrapper, `uv`) → child → child's child.
2. **Test at the child level**: `echo $MY_VAR` or `print(os.environ.get("MY_VAR"))` in the child, not `console.log(env)` in the parent.
3. **`spawn(cmd, args, { env })` replaces the whole env**: include `PATH`, `HOME` and every variable the child needs (plugin tools set `PYTHONPATH` explicitly for this reason).
4. **Guard derived paths**: `if (!process.env.ORION_DIR) throw ...` before `join(process.env.ORION_DIR, 'tools')`.
5. **Fail loud, never silently**: a missing required variable throws instead of falling back to a default (`ORION_APP_DATA_DIR` in `engine/pi-session-manager.mjs` and `engine/pi-chain-executor.mjs`; `query/build-query-context.mjs` also accepts the parent of `UV_CACHE_DIR` and throws when neither is set), and anything that resolves environment by running another process is time-bounded (`resolve_login_shell_path` in `config.rs` kills the login shell after about 3 s).

### Inverse problem: `cmd.env()` vs. in-process state

`cmd.env("KEY", value)` sets the variable on the child process only; the Rust binary's own `std::env::var("KEY")` returns `Err(NotPresent)`. If a value lives both in a Mutex and in the child env, Rust callers must check the Mutex first. Example: `get_orion_home_from_env()` (`src-tauri/src/vault/paths.rs`) reads `crate::commands::auth::get_firebase_uid()` before falling back to `FIREBASE_UID`.

### Stale state after runtime changes

When a runtime event (login, vault switch, credential change) changes the active path, DB or identity, check every component that cached the old value at boot. Credential changes (`restart_for_credential_*`) and login/logout (`set_firebase_auth`, `clear_firebase_auth`) in `src-tauri/src/commands/auth.rs` all end in `transition_auth_hosts_under_lock_with_ready_precommit`, which stops the old hosts and births new generations. Each spawn rebuilds its env in `config.rs` from live state; for example `ORION_VAULT_ROOT` comes from `get_active_orion_home(Some(&uid))`.

## Related docs

- [child-process-environment.md](child-process-environment.md): what each child of the sidecar receives
- [../development/environment-variables.md](../development/environment-variables.md): every variable, who sets it and who reads it
- [host-protocol.md](host-protocol.md): the four birth variables `configure_sidecar_env` stages
- [credentials-and-auth.md](credentials-and-auth.md): where the forwarded credentials come from
- [sidecar-service-wiring-checklist.md](sidecar-service-wiring-checklist.md): adding a Rust-managed host
