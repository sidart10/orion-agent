> Last verified against code: **2026-11-11**.

# Sidecar host protocol

Rust talks to every Node sidecar host over stdin/stdout, one JSON object per line. This doc covers the part of that protocol that is not ordinary traffic: the protocol version, the four birth variables Rust stages (three of which the host attests), the attested `hello` and `ready` lines, the four host roles, the Prepared to Activated gate used by the cron and bot hosts, the boot buffer, and what each Rust reader does when a line is wrong. It is for anyone who touches a host entry point, a Rust reader, or a test or eval harness that spawns a sidecar on its own. The query lifecycle once a host is running is in [sidecar-overview.md](sidecar-overview.md). Event tag naming and the per-reader table for unknown tags live in [sdk-ipc-naming-convention.md](sdk-ipc-naming-convention.md). The checklist for adding a new host is [sidecar-service-wiring-checklist.md](sidecar-service-wiring-checklist.md). The active-database publication that the birth attests is covered in [active-database-authority.md](active-database-authority.md) and [spec9-ticket-3b-active-database-cutover.md](spec9-ticket-3b-active-database-cutover.md). The rest of the child environment is in [child-process-environment.md](child-process-environment.md) and [env-var-forwarding.md](env-var-forwarding.md).

## Protocol version

The protocol is version 3 on both sides:

| Side | Constant |
| --- | --- |
| Node | `HOST_PROTOCOL_VERSION` in `src-tauri/sidecar/protocol/host-birth.mjs` |
| Node, chat host | `PROTOCOL_VERSION` in `src-tauri/sidecar/sdk-runner.mjs`. A module-level guard throws at import if it differs from `HOST_PROTOCOL_VERSION` |
| Rust | `SUPPORTED_PROTOCOL_VERSION` in `src-tauri/src/sidecar/events.rs` |

Rust rejects a `hello` or `ready` whose `protocolVersion` differs from `SUPPORTED_PROTOCOL_VERSION` (`HostProtocolError::ProtocolMismatch`). A version change therefore has to land on both sides in one change.

## Host roles

Rust spawns four kinds of host. Each gets a role string, `HostProtocolRole::as_str` in `src-tauri/src/sidecar/config.rs`; Node accepts only these four (`HOST_ROLES` in `host-birth.mjs`). The Rust owners, registry and query leases are covered in [rust-sidecar-layer.md](rust-sidecar-layer.md).

| Role | Entry script | Rust owner | Stdout reader | Activation gate |
| --- | --- | --- | --- | --- |
| `registry` | `sdk-runner.mjs` | `spawn_sidecar` (`src-tauri/src/sidecar/registry/lifecycle.rs`), one host per conversation | `stdout_reader_for_conversation` (`registry/routing.rs`) | No |
| `manager` | `sdk-runner.mjs` | `SidecarManager::start` (`src-tauri/src/sidecar/manager.rs`); started by the `chat_ready` command (`src-tauri/src/commands/chat.rs`) and by the auth host transition (`src-tauri/src/commands/auth.rs`) | `SidecarManager::stdout_reader` | No |
| `cron` | `cron/cron-service.mjs` | `CronServiceManager` (`src-tauri/src/sidecar/cron_service.rs`) | `CronServiceManager::stdout_reader` | Yes |
| `bot` | `bot/bot-service.mjs` | `BotServiceManager` (`src-tauri/src/sidecar/bot_service.rs`) | `BotServiceManager::stdout_reader` | Yes |

To list the gate users and the Rust readers yourself:

```bash
rg -n "createHostActivationGate\(" src-tauri/sidecar -g "*.mjs"
rg -n "await_validated_host_(birth|activation)\(|HostRuntimeLifetimeValidator::new\(\)" src-tauri/src/sidecar -g "!host_protocol.rs"
```

## Birth variables

Before spawn, `configure_sidecar_env` (`src-tauri/src/sidecar/config.rs`) reads the active-database publication, allocates a process generation with `next_host_generation`, builds a `HostBirthSnapshotV1` and calls `stage_host_birth_env`. That function sets four variables:

| Variable | Value | Read by |
| --- | --- | --- |
| `ORION_ACTIVE_DATABASE_PUBLICATION_V1` | The publication, serialized once with `serde_json::to_string` (camelCase keys: `schemaVersion`, `profileGeneration`, `authority` with `schemaVersion`, `databasePath`, `fileIdentity` `{kind, dev, ino}`, `databaseInstanceId`) | `readHostBirthAttestation` (`host-birth.mjs`) |
| `ORION_HOST_ROLE` | One of the four role strings | `readHostBirthAttestation` |
| `ORION_PROCESS_GENERATION` | A positive decimal integer, at most 9007199254740991 (`MAX_SAFE_HOST_GENERATION`), unique per spawn within one app run | `readHostBirthAttestation`; `createHostActivationGate` |
| `ORION_DB_PATH` | `authority.databasePath` from the same publication | The hosts' database code; the cron host passes it to its runtime on activation |

A host launch role cannot override any of these four. `configure_sidecar_env_with_publication` returns an error ("host role attempted to override reserved birth field") if a role field names one of them.

`readHostBirthAttestation` validates all three birth variables and fails closed with a `HostBirthAttestationError`. Its codes are fixed and never carry the input:

| Code | Cause |
| --- | --- |
| `HOST_BIRTH_PUBLICATION_INVALID` | Variable missing or empty, not JSON, extra or missing keys, `schemaVersion` not `1`, `profileGeneration` not a canonical positive decimal string within u64, `databasePath` not absolute or containing NUL, `databaseInstanceId` not 64 lowercase hex characters, `fileIdentity.kind` not `node-stat-v1`, `dev` or `ino` not canonical unsigned decimal strings |
| `HOST_BIRTH_PROCESS_GENERATION_INVALID` | Missing, not a canonical positive decimal, or above `Number.MAX_SAFE_INTEGER` |
| `HOST_BIRTH_ROLE_INVALID` | Missing or not one of the four roles |
| `HOST_BIRTH_ATTESTATION_INVALID` | `createHostHello` or `createHostReady` got an object that `readHostBirthAttestation` did not create |
| `HOST_BIRTH_VERSION_INVALID` | The `{sdkVersion, sidecarVersion}` object passed to `createHostHello` is not exactly two non-empty strings |
| `HOST_BIRTH_EMITTER_INVALID` | `emitHostHello` or `emitHostReady` got a non-function emitter |

The attestation keeps the process generation, the profile generation, the role and `activeDatabasePublicationDigest`: the lowercase hex SHA-256 of the publication string exactly as received. The publication itself is never written to stdout. Rust computes the same digest over the same string in `HostBirthSnapshotV1::new`.

## The handshake

The first two stdout lines of every host must be `hello` then `ready`, both built by `host-birth.mjs`:

```json
{"type":"hello","protocolVersion":3,"processGeneration":42,"profileGeneration":"17","hostRole":"registry","activeDatabasePublicationDigest":"<64 hex>","sdkVersion":"...","sidecarVersion":"..."}
{"type":"ready","protocolVersion":3,"processGeneration":42,"profileGeneration":"17","hostRole":"registry","activeDatabasePublicationDigest":"<64 hex>"}
```

`processGeneration` is a JSON number; `profileGeneration` is a string. `sdkVersion` is the `@earendil-works/pi-coding-agent` dependency range from `src-tauri/sidecar/package.json` with a leading `^` removed (`unknown` if absent) for `sdk-runner.mjs` (`SDK_VERSION`), and the literal `cron-service` or `bot-service` for the other two hosts (`HOST_VERSIONS` in each file).

### What `ready` means per host

- **`sdk-runner.mjs`** (`main`): writes `hello` right after reading the attestation, then initialises the active-database publication runtime and runs boot init, attaches the stdin line reader, writes `ready` and flushes the boot buffer. `ready` means boot init is done and stdin is being read. The full boot order is in [sidecar-overview.md](sidecar-overview.md#entry-point).
- **`cron-service.mjs` and `bot-service.mjs`** (`main`): build the host controller (which reads the attestation), write `hello`, attach the stdin reader, write `ready`. `ready` means stdin dispatch is live; the cron or bot runtime is not constructed yet.

### How Rust validates it

`HostProtocolValidator` (`src-tauri/src/sidecar/host_protocol.rs`) is built from the same `HostBirthSnapshotV1` that staged the env. It parses each handshake line into a strict enum (`deny_unknown_fields`, so a missing or extra field is `MalformedEvent`) and checks, in order: protocol version, process generation, profile generation (canonical, non-zero, equal), host role, digest format (64 lowercase hex), digest value. The first failure moves the validator to a sticky `Failed` state; every later call returns `ValidatorFailed`.

| Error | Trigger |
| --- | --- |
| `MalformedEvent` | Line is not exactly a `hello` or `ready` object. `accept_json` parses into `StrictHostProtocolEvent`, which has only those two variants, so any other event type on stdout during the handshake (for example `agentMigrationComplete`) lands here |
| `ReadyBeforeHello` | `ready` arrives first |
| `UnexpectedEvent` | A non-handshake `SidecarEvent` passed to the typed `accept` method. Only the unit tests call `accept` directly; the readers call `accept_json`, so a stdout line never produces this error |
| `DuplicateConflict` | A second `hello`, or a second `ready` |
| `ProtocolMismatch`, `ProcessGenerationMismatch`, `ProfileGenerationInvalid`, `ProfileGenerationMismatch`, `HostRoleMismatch`, `PublicationDigestInvalid`, `PublicationDigestMismatch` | Field does not match the birth snapshot |

Each reader reads the two handshake lines before anything else. The registry, cron and bot readers use `await_validated_host_birth` or `await_validated_host_activation`, which report the result on a oneshot channel and then stop reading until the owner sends the publication handoff. `SidecarManager::stdout_reader` runs the validator inline on the first two lines.

Every owner waits at most 10 seconds for an exact `ready` (`await_pending_spawn_ready` in `registry/mod.rs`, the readiness loop in `SidecarManager::start`, and the `startup_rx` timeouts in `cron_service.rs` and `bot_service.rs`). On a rejection, an early EOF or the timeout, the owner returns an error and terminates that exact generation. An unpublished host is held as `UnpublishedHostProcess` (`src-tauri/src/sidecar/host_process.rs`); dropping it without `publish()` terminates the child.

## Boot buffer (`sdk-runner.mjs` only)

Boot init in `sdk-runner.mjs` can emit events (for example `agentMigrationComplete`) between `hello` and `ready`. Any such line would fail the handshake with `MalformedEvent`. `protocol/emit.mjs` therefore holds them:

1. `beginHostProtocolBootBuffer()` turns buffering on. `main()` calls it before `hello`.
2. While buffering, `emit()` writes `hello` and `ready` straight through and queues every other event.
3. `flushHostProtocolBootBuffer()` turns buffering off and emits the queue in order. `main()` calls it right after `ready`.

Buffering is opt-in: code that imports `emit()` without calling `beginHostProtocolBootBuffer()` writes directly. Anything in `sdk-runner.mjs` boot that writes to stdout without `emit()` bypasses the buffer and breaks the handshake. `emit()` also becomes a no-op once stdout has failed with `EPIPE` (`isPipeDead`).

The cron and bot hosts do not use this buffer. Their controllers (`createCronHostController`, `createBotHostController`) create no runtime before activation, and they hold runtime events in their own `bufferedEvents` list until a positive activation ack has been written.

## Prepared to Activated gate (cron and bot)

After `ready`, a cron or bot host is **prepared**: it reads stdin but has no runtime. Rust activates it with one generation-bound command:

```json
{"type":"activate","requestId":"<uuid v4>","processGeneration":42}
```

`HostActivationRequest::new` (`host_protocol.rs`) builds it; the owner sends it only after the handshake succeeded. The host answers on the very next stdout line:

```json
{"type":"ack","command":"activate","requestId":"<same>","ok":true,"processGeneration":42}
```

Sequence:

1. Rust validates `hello` and `ready` and waits up to 10 seconds for them.
2. Rust writes `activate` to stdin.
3. The host's gate (`createHostActivationGate`, `protocol/host-activation-gate.mjs`) checks the command, moves `prepared` to `activating` and runs `onActivate`, which creates and starts the runtime.
4. The gate resolves with an `ack`. `ok` is `true` if `onActivate` succeeded and the gate was still `activating`; otherwise `false`.
5. The controller writes the ack. On `ok: true` it then writes the buffered runtime events; the cron controller also starts its catch-up run.
6. Rust reads exactly one line and checks it in `validate_ack_json`, waiting up to 10 seconds. Any other line, including a runtime event, fails activation.
7. On success the owner publishes the host and sends the handoff. The reader then starts the runtime loop.

Rust-side ack errors: `MalformedActivationAck` (not exactly the five keys), `ActivationTypeMismatch`, `ActivationCommandMismatch`, `ActivationRequestMismatch` (not a UUID, or not the one sent), `ProcessGenerationMismatch`, `ActivationRejected` (`ok: false`), `ActivationAckUnavailable` (EOF). Any of them, or the timeout, makes the owner terminate the generation.

### Gate phases

`phase()` returns one of `prepared`, `activating`, `activated`, `failed`, `shutdown`.

| Input | In `prepared` | In `activated` | In `failed` or `shutdown` |
| --- | --- | --- | --- |
| `activate`, valid, first | Runs `onActivate` | n/a | Throws `HOST_ACTIVATION_GATE_CLOSED` |
| `activate`, same `requestId` and generation again | n/a | Returns the same ack promise | Returns the same promise only after a callback failure; otherwise throws |
| `activate`, different identity | n/a | Throws `ACTIVATION_IDENTITY_CONFLICT`, phase becomes `failed` | Throws `ACTIVATION_IDENTITY_CONFLICT`, phase becomes `failed` (also from `shutdown`) |
| `shutdown` (`{"type":"shutdown"}` exactly) | Runs `onShutdown` | Runs `onShutdown` | Runs `onShutdown` once; repeats share the first result |
| Any other command | Throws `COMMAND_BEFORE_ACTIVATION`, phase becomes `failed` (the same holds in `activating`) | Passed through to the runtime | Throws `HOST_ACTIVATION_GATE_FAILED` or `HOST_ACTIVATION_GATE_CLOSED` |

`activate` validation errors also move the gate to `failed`: `ACTIVATION_COMMAND_MALFORMED` (keys not exactly `type`, `requestId`, `processGeneration`), `ACTIVATION_REQUEST_ID_INVALID` (empty or over 256 UTF-8 bytes), `ACTIVATION_GENERATION_INVALID`, `ACTIVATION_GENERATION_MISMATCH`. A `shutdown` with extra keys throws `SHUTDOWN_COMMAND_MALFORMED` and also moves the gate to `failed`. A failing `onShutdown` rejects with `SHUTDOWN_CALLBACK_FAILED`. Construction errors are `PROCESS_GENERATION_INVALID`, `ACTIVATION_GATE_OPTIONS_INVALID`, `ACTIVATION_CALLBACK_INVALID` and `SHUTDOWN_CALLBACK_INVALID`.

The Node gate accepts any non-empty `requestId` up to 256 bytes. Rust requires a UUID and the exact id it sent.

### What a gate failure does to the host

In both hosts, a gate error marks the error as a terminal host failure (`markTerminalHostFailure`), cleans up any half-started runtime, and the stdin loop calls `requestShutdown(..., 1)`. An `ok: false` ack does the same after the ack is written. A stdin line that is not JSON also shuts the host down with exit code 1. `requestShutdown` forces `process.exit` after 1 second if cleanup hangs.

The chat host (`sdk-runner.mjs`) has no gate. It dispatches commands as soon as its stdin reader is attached.

## After the handoff: the four read loops

| Reader | Parses each line with | Unknown tag | Undecodable line or bad payload | Late `hello` / `ready` |
| --- | --- | --- | --- | --- |
| Registry (`stdout_reader_for_conversation`) | `serde_json::from_str::<SidecarEvent>` | Becomes `SidecarEvent::Unknown`; `route_event_to_window` returns without emitting | Logs `event=parse_error`, sends a Sentry warning, skips the line; the host keeps running | Logs `post_handoff_handshake_dropped` and skips it |
| Manager (`SidecarManager::stdout_reader`) | `HostRuntimeLifetimeValidator::accept_json::<SidecarEvent>` | Logged at debug as `unknown_event_ignored`, skipped | `runtime_lifetime_violation`; the read loop ends and the generation is cleaned up | Violation (`hello_after_handoff` / `ready_after_handoff`) |
| Cron | `accept_json::<CronRuntimeEvent>` | `unknown_event_ignored`, skipped | `runtime_lifetime_violation`; `handle_runtime_lifetime_violation` fences and terminates the current generation | Violation |
| Bot | `accept_json::<BotRuntimeEvent>` | `unknown_event_ignored`, skipped | Same as cron | Violation |

`HostRuntimeLifetimeValidator` is sticky: after the first violation, every later line returns the same error. The `#[serde(other)] Unknown` arm on each event enum is what makes an unknown tag tolerated rather than a violation.

When the manager loop ends (EOF or violation), the reader emits `orion://session/error` with `code: "SIDECAR_CRASHED"` for every request still registered to that generation, then terminates the generation through its `HostProcessControl`. Nothing calls `SidecarManager::register_request` today (`rg -n "\.register_request\(" src-tauri` finds no call site), so that set is empty and the manager path emits no synthetic error in practice. When the registry loop reaches EOF, it marks the handle exited, fences or terminates that generation, and emits the same synthetic error for an outstanding request unless it is stale.

Child stderr is never forwarded verbatim. The four stderr readers log `sanitized_host_stderr_metadata`: role, generation and byte count only.

## Spawning a host headlessly

A test or eval harness that spawns a host without Rust has to play Rust's part. `tests/unit/sidecar/sdk-runner-direct-entry.spec.ts` is a working reference for `sdk-runner.mjs` up to `hello` (it kills the child once `hello` arrives).

1. Spawn `node src-tauri/sidecar/sdk-runner.mjs` (or `cron/cron-service.mjs`, `bot/bot-service.mjs`) with piped stdio. Each entry runs `main()` only when it is the process entry script (`isDirectExecution` compares realpaths), so importing the module does not start a host.
2. Set the three birth variables in the child env:
   - `ORION_ACTIVE_DATABASE_PUBLICATION_V1`: a JSON string with exactly the keys listed under Birth variables, for example `{"schemaVersion":1,"profileGeneration":"1","authority":{"schemaVersion":1,"databasePath":"/abs/path/orion.db","fileIdentity":{"kind":"node-stat-v1","dev":"0","ino":"0"},"databaseInstanceId":"<64 lowercase hex>"}}`.
   - `ORION_PROCESS_GENERATION`: for example `1`.
   - `ORION_HOST_ROLE`: for `sdk-runner.mjs`, any of the four roles passes; Rust uses `manager` or `registry`. The cron host requires `cron` and the bot host requires `bot`; their controllers throw on any other role.
   - For the cron host, also set `ORION_DB_PATH`; its runtime opens that path on activation. Without it `createDefaultCronRuntime` throws, the host answers `activate` with `ok: false` and exits with code 1.
   - For `sdk-runner.mjs`, set `ORION_APP_DATA_DIR` to a scratch directory, as the direct-entry spec does. Without it, boot writes conversation context under `<CLAUDE_PROJECT_DIR or cwd>/prompts/context`.
3. Read stdout line by line. Expect `hello`, then `ready`. For `sdk-runner.mjs`, any events the boot buffer held (for example `agentMigrationComplete`) follow `ready`. Treat stderr as logs.
4. For the cron or bot host only, write `{"type":"activate","requestId":"<id>","processGeneration":<same number>}` and expect the matching `ack` with `ok: true` as the next line. Any other command first, except `{"type":"shutdown"}`, shuts the host down with exit code 1.
5. Send commands. Commands for `sdk-runner.mjs` are the `SidecarCommand` enum in `src-tauri/src/sidecar/types.rs`, dispatched in `processCommand`; the full list is in [sidecar-command-reference.md](sidecar-command-reference.md). A `query` goes through `dispatchQueryCommand` in `src-tauri/sidecar/query/query-profile-authority-ingress.mjs`: when `options` carries the key `activeDatabaseAuthority` it is bound with `withActiveDatabaseAuthority`, otherwise with `withUnboundActiveDatabaseAuthority`. An `ActiveDatabaseAuthorityError` raised before the query body starts is answered with an `error` event for that query id.
6. To stop: close stdin. `sdk-runner.mjs` flushes and exits 0 on stdin close. The cron and bot hosts run their shutdown path on stdin close.

Failure modes a harness will see:

- **Missing or invalid birth variable, `sdk-runner.mjs`.** `readHostBirthAttestation` throws inside the async `main()` before `hello`. The rejection reaches the module-level `unhandledRejection` handler, which logs `[CRASH-GUARD] Unhandled rejection` on stderr and does not call `process.exit`. No `hello` is ever written and no stdin reader is attached. A harness must treat both a process exit without `hello` and its own timeout as this failure. Rust reports it either as stdout closed before `ready` or as its 10-second readiness timeout.
- **Missing or invalid birth variable, cron or bot host.** Controller construction throws; the host writes `FATAL: ...` to stderr and exits with code 1 before `hello`.
- **A line on stdout before `hello`.** In `sdk-runner.mjs` only possible if something bypasses `emit()`. Rust rejects it with `MalformedEvent`.

`evals/langfuse/lib/sidecar-spawner.mjs` passes none of the three birth variables, so by the trace above it cannot get a `hello`; `evals/langfuse/README.md` records this.

## Changing the protocol safely

- **Pinned files.** `src-tauri/sidecar/sdk-runner.mjs`, `src-tauri/src/sidecar/events.rs` and `src-tauri/src/sidecar/types.rs`, among others, are pinned by SHA-256 in `src-tauri/dormant-sidecar/active-database-dormancy-manifest.json`. `npm run check:active-db-authority-dormancy` reports any file whose hash no longer matches its manifest entry, so an edit to any pinned file needs a manifest update in the same change. See [spec9-ticket-3b-active-database-cutover.md](spec9-ticket-3b-active-database-cutover.md).
- **Version bump.** Change `HOST_PROTOCOL_VERSION`, `PROTOCOL_VERSION` and `SUPPORTED_PROTOCOL_VERSION` together. A mismatch on either side stops every host at the handshake.
- **New handshake field.** Add it to `createHostHello` / `createHostReady`, to `StrictHostProtocolEvent` in `host_protocol.rs` and to the `Hello` / `Ready` variants in `events.rs` in one change. `deny_unknown_fields` makes Rust reject a field it does not know.
- **New boot-time event in `sdk-runner.mjs`.** Emit it through `emit()` so the boot buffer holds it. A direct `process.stdout.write` before `ready` fails the handshake.
- **New cron or bot runtime event.** Add a variant to `CronRuntimeEvent` or `BotRuntimeEvent`. Until then it is skipped as `unknown_event_ignored`; a known tag with a wrong payload terminates the generation.
- **New host.** Follow [sidecar-service-wiring-checklist.md](sidecar-service-wiring-checklist.md): stage the birth with `configure_sidecar_env`, validate with `HostProtocolValidator`, and read later lines through `HostRuntimeLifetimeValidator` with a typed enum that has an `Unknown` arm.

Tests that cover this contract:

| Test | Covers |
| --- | --- |
| `tests/unit/sidecar/protocol/host-birth.spec.ts` | Attestation parsing and `hello` / `ready` shape |
| `tests/unit/sidecar/protocol/host-activation-gate.spec.ts` | Gate phases and error codes |
| `tests/unit/sidecar/protocol-versioning.spec.ts` | Protocol version wiring |
| `tests/unit/sidecar/event-emitter.spec.ts` | `emit()` and the boot buffer |
| `tests/unit/sidecar/sdk-runner-direct-entry.spec.ts` | Direct spawn of `sdk-runner.mjs` with birth variables |
| `#[cfg(test)] mod tests` in `src-tauri/src/sidecar/host_protocol.rs` | Handshake validator, activation ack, lifetime validator |

## Key files

| Path | Owns |
| --- | --- |
| `src-tauri/sidecar/protocol/host-birth.mjs` | `HOST_PROTOCOL_VERSION`, birth attestation, `hello` / `ready` construction |
| `src-tauri/sidecar/protocol/host-activation-gate.mjs` | Prepared to Activated gate for long-lived hosts |
| `src-tauri/sidecar/protocol/emit.mjs` | `emit()`, boot buffer, EPIPE handling |
| `src-tauri/sidecar/sdk-runner.mjs` | Chat host boot order (`main`) and `PROTOCOL_VERSION` guard |
| `src-tauri/sidecar/cron/cron-service.mjs` | `createCronHostController`, cron host `main` |
| `src-tauri/sidecar/bot/bot-service.mjs` | `createBotHostController`, bot host `main` |
| `src-tauri/src/sidecar/config.rs` | `HostProtocolRole`, `HostBirthSnapshotV1`, `stage_host_birth_env`, `next_host_generation`, `configure_sidecar_env` |
| `src-tauri/src/sidecar/host_protocol.rs` | `HostProtocolValidator`, `HostActivationRequest`, `HostRuntimeLifetimeValidator`, stderr sanitizer |
| `src-tauri/src/sidecar/host_process.rs` | `spawn_supervised`, `UnpublishedHostProcess`, generation-bound process control |
| `src-tauri/src/sidecar/events.rs` | `SUPPORTED_PROTOCOL_VERSION`, `SidecarEvent` |
| `src-tauri/src/sidecar/registry/lifecycle.rs`, `registry/routing.rs`, `registry/mod.rs` | Registry spawn, reader, readiness wait |
| `src-tauri/src/sidecar/manager.rs` | Manager host spawn and reader |
| `src-tauri/src/sidecar/cron_service.rs`, `bot_service.rs` | Cron and bot spawn, activation, readers |

## Related docs

- [sidecar-overview.md](sidecar-overview.md): the sidecar and the query lifecycle
- [sidecar-command-reference.md](sidecar-command-reference.md): the stdin commands Rust sends after the handshake
- [rust-sidecar-layer.md](rust-sidecar-layer.md): the Rust owners, registry and readers
- [sdk-ipc-naming-convention.md](sdk-ipc-naming-convention.md): event tags, casing and the per-reader bad-line table
- [sidecar-service-wiring-checklist.md](sidecar-service-wiring-checklist.md): adding a new host or service
- [active-database-authority.md](active-database-authority.md): the database authority the birth attests
- [spec9-ticket-3b-active-database-cutover.md](spec9-ticket-3b-active-database-cutover.md): the protocol-3 cutover contract and the pinned-file manifest
- [env-var-forwarding.md](env-var-forwarding.md): the rest of the host env Rust stages
