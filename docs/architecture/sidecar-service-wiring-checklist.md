> Last verified against code: **2026-11-11**.

# Sidecar Service Wiring Checklist

Use this when adding a Rust-managed Node service. A missed wiring point usually fails silently (a status that never leaves "Connecting...", state lost on restart, a turn with no history). The reference implementations are `CronServiceManager` (`src-tauri/src/sidecar/cron_service.rs`) and `BotServiceManager` (`src-tauri/src/sidecar/bot_service.rs`). How the bot host works end to end is in [bot-service.md](bot-service.md).

## Rust layer
- [ ] **Service manager** struct in `src-tauri/src/sidecar/`, declared in `sidecar/mod.rs`.
- [ ] **Commands** in `src-tauri/src/commands/{name}.rs`, declared in `commands/mod.rs`, registered in the `lib.rs` invoke handler.
- [ ] **Registration** in `lib.rs` setup: `app.manage()` outside the DB init block (cron and bot are created there and do not need the DB at init).
- [ ] **Shutdown**: add the service to `run_shutdown()` in `lib.rs`, which `RunEvent::ExitRequested`, `WindowEvent::Destroyed` and `RunEvent::Exit` all call. Order: take `commands::auth::lock_restart_transaction()`, fence and drain NodeExtractor births (`memory::indexer::fence_advance_and_drain_node_extractors`), then cron → bot → PTY → legacy `SidecarManager` → `SidecarRegistry`. A service that spawns children stops before the registry. Full sequence and failure behaviour: [app-lifecycle.md](app-lifecycle.md).
- [ ] **Auth and credential restarts**: every auth transition in `commands/auth.rs` (the `restart_for_credential_*` entry points, `set_firebase_auth`, `clear_firebase_auth`) ends in `transition_auth_hosts_under_lock_with_ready_precommit`, which drains the registry and NodeExtractor births, stops the legacy manager, cron and bot hosts (looked up by managed-state type), applies the mutation, re-births them (cron and bot only once this uid's profile DB is the active publication; otherwise `set_active_vault` starts them later), and calls `cleanup_replacement_hosts` when a replacement fails. Add the new service there, or it keeps the old identity after login, logout or a credential change.
- [ ] **Env**: spawn with `configure_sidecar_env()` (`sidecar/config.rs`) and add any new variable to `SECRET_HOST_FIELDS` or `NONSECRET_HOST_FIELDS`. The child env is `env_clear()`ed and an unlisted key fails the spawn (see [env-var-forwarding.md](env-var-forwarding.md)).
- [ ] **Handshake and typed stdout**: validate the birth handshake (cron uses `await_validated_host_activation` with a `HostProtocolValidator`), then parse every later stdout line with `HostRuntimeLifetimeValidator::accept_json::<YourRuntimeEvent>` (`sidecar/host_protocol.rs`). Define a typed runtime-event enum with a `#[serde(other)] Unknown` arm, as `CronRuntimeEvent` and `BotRuntimeEvent` do. An undecodable line is a `runtime_lifetime_violation` and tears down that generation; an unknown tag is logged as `unknown_event_ignored` and skipped (see [sdk-ipc-naming-convention.md](sdk-ipc-naming-convention.md)).
- [ ] **stdout logging**: log byte counts and diagnostic kinds, never payloads. Cron and bot log `event=runtime bytes=N`; the registry logs `event=stdout bytes=N` only in verbose mode. (The legacy `SidecarManager` reader is the exception: it logs each full line at `trace` level.)

## Node.js service layer
- [ ] **Entry point** speaks the JSON-line protocol. The first two stdout lines must be the attested `hello` / `ready` pair. `sdk-runner.mjs` is the only host that arms the boot buffer in `src-tauri/sidecar/protocol/emit.mjs` for events emitted before `ready`. The cron and bot hosts (Rust calls `await_validated_host_activation` for both) create no runtime before activation, answer the `activate` command with a single `ack` line, and hold runtime events until that ack is written (`bufferedEvents` in `createCronHostController` / `createBotHostController`). Full contract, including the cron/bot activate/ack gate and a headless spawn recipe: [host-protocol.md](host-protocol.md).
- [ ] **State persistence**: in-memory Maps or Sets holding user state (for example bot pairings) must be persisted to disk, or a watchdog restart loses them.
- [ ] **Session persistence**: a multi-turn service stores the returned runtime session id and passes it back on the next query (see [session-id-management.md](session-id-management.md)).
- [ ] **Timeouts**: a child timeout must cover Node cold start, Pi session init, first-time connector setup and the model call. The bot uses 120 s (`src-tauri/sidecar/bot/bot-service.mjs`).

## Frontend layer
- [ ] **IPC wrappers**: every Rust command has a TypeScript wrapper in `src/lib/ipc/`.
- [ ] **Read command**: if the service persists config to disk, add a read command, its IPC wrapper, and a call in store init (for example `botGetConfig` in `src/lib/ipc/bot.ts`, used by `src/stores/botStore.ts`).
- [ ] **Zustand store**: register event listeners before triggering commands that emit events.
- [ ] **Event handling**: keep fields an event does not carry: `data.field ?? currentState.field`, not `?? defaultValue`.
- [ ] **Return types**: the Rust return type matches the TS declaration exactly (`Result<(), String>` → `Promise<void>`).

## System prompt (if the service runs an agent)
- [ ] **Capabilities**: list what the agent can do, not only what it cannot.
- [ ] **File paths in output**: if the service detects file paths in responses (for example to deliver media), the prompt tells the model to emit full paths.

The deletion-side counterpart is the "Before deleting code" rule in `AGENTS.md` (Repo workflow).

## Related docs

- [host-protocol.md](host-protocol.md): birth variables, handshake, activation gate and headless spawn
- [rust-sidecar-layer.md](rust-sidecar-layer.md): how the existing Rust roots spawn, read and stop their hosts
- [app-lifecycle.md](app-lifecycle.md): startup registration and the `run_shutdown` order
- [env-var-forwarding.md](env-var-forwarding.md): the frozen host env manifest
- [sidecar-command-reference.md](sidecar-command-reference.md): stdin commands per host
- [bot-service.md](bot-service.md): the bot host as a worked example
