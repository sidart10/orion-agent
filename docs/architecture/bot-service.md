> Last verified against code: **2026-11-11**.

# Bot service (Telegram and Discord)

This doc covers the messaging bot host end to end: the Rust `BotServiceManager` that spawns and supervises it, the Node host in `src-tauri/sidecar/bot/`, how a Telegram or Discord message becomes an agent query and a reply, pairing and access control, the Settings surface, and failure handling. Read it before changing anything under `src-tauri/sidecar/bot/`, `src-tauri/src/sidecar/bot_service.rs` or `src-tauri/src/commands/bot.rs`. The birth and activation handshake the host shares with the cron host is in [host-protocol.md](host-protocol.md); the credential restart transaction that rewrites the token file is in [credentials-and-auth.md](credentials-and-auth.md); the generic checklist for a Rust-managed Node service is [sidecar-service-wiring-checklist.md](sidecar-service-wiring-checklist.md); the wider Rust host layer is in [rust-sidecar-layer.md](rust-sidecar-layer.md).

## Process model

Three kinds of process take part.

| Process | Entry | Lifetime | Owns |
| --- | --- | --- | --- |
| Rust `BotServiceManager` | `src-tauri/src/sidecar/bot_service.rs` | App lifetime, one instance managed as `Arc<Mutex<BotServiceManager>>` (created in `lib.rs` setup) | Spawn, activation, restart watchdog, stdin channel, forwarding stdout to the webview |
| Node bot host | `src-tauri/sidecar/bot/bot-service.mjs` (host role `bot`) | One singleton per signed-in vault; restarted on auth, credential and vault changes | Platform clients (grammY, discord.js), pairing allowlist, per-chat sessions, rate limits |
| Child query sidecar | `sdk-runner.mjs`, spawned by `executeQuery` in `bot-service.mjs` | One process per inbound message | Runs one Pi query and streams `text` / `complete` events back to the bot host |

The bot host never runs the agent in-process. Every message spawns a fresh `node <sdk-runner.mjs>` child, writes one `query` command line to its stdin and reads its stdout.

## Starting the host

`lib.rs` setup creates the manager, gives it the `main` webview window and the app handle, and does not start it. Three paths start it:

| Trigger | Code | Behaviour |
| --- | --- | --- |
| Sign-in, sign-out and every credential mutation | `transition_auth_hosts_under_lock_with_ready_precommit` in `src-tauri/src/commands/auth.rs` | Stops the bot host with the other hosts, applies the mutation, then calls `BotServiceManager::prepare_for_activation` and `activate_prepared` only when signed in and the cron DB path resolved (this UID's profile DB is the active publication). Bot activation failure after the logical commit fails the transaction with `AUTH_LIFECYCLE_BOT_ACTIVATION_FAILED`, and `cleanup_replacement_hosts` then stops all the replacement hosts: the chat sidecar manager, cron and bot. A preparation failure before the commit runs the same cleanup. |
| Vault activation | `set_active_vault` in `src-tauri/src/commands/vault.rs` | Only while a Firebase UID is set. Spawns a task that leaves a running host alone if its `active_db_path()` already equals the new DB path; otherwise shuts it down and calls `start_with_watchdog`. Failure is logged as non-fatal. |
| Crash recovery | `watchdog_loop` in `bot_service.rs` | See [Failure handling](#failure-handling). |

None of these paths checks for a configured token. A signed-in app runs the bot host even when `bot-tokens.json` is missing or has no enabled platform; the host then takes the lock and starts no bots.

`run_shutdown` in `src-tauri/src/lib.rs` calls `BotServiceManager::shutdown_managed` on app exit.

### Launch sequence

`prepare_managed_start` and `finish_managed_start` in `bot_service.rs`:

1. `reserve_start` clears a terminal slot and refuses to start if a host is already in the slot. `start_with_watchdog` and the watchdog then get `Ok(None)`; `prepare_for_activation` (the auth path) returns an error instead.
2. `resolve_vault_db_path` returns `launch_db_path_hint()` while a Firebase UID is set, and `None` (clearing the cached path) when signed out.
3. `prepare_launch` loads `.env`, resolves `bot/bot-service.mjs` inside the runtime root (`resolve_sidecar_file`), reads the SDK auth config, fetches the Worker proxy config in proxy mode, resolves the Node binary, and calls `configure_sidecar_env` with `HostLaunchRole::Bot { project_dir, vault_root }`. That role adds `ORION_BOT_SERVICE=1`, `CLAUDE_PROJECT_DIR` and `ORION_VAULT_ROOT` (from `get_orion_home_from_env()`), on top of the birth fields `ORION_HOST_ROLE=bot`, `ORION_PROCESS_GENERATION`, `ORION_ACTIVE_DATABASE_PUBLICATION_V1` and `ORION_DB_PATH` (`stage_host_birth_env` in `src-tauri/src/sidecar/config.rs`). The full env model is in [child-process-environment.md](child-process-environment.md).
4. `spawn_supervised` starts the child. Rust stores its `HostProcessControl` in the slot and starts a stdin writer (channel capacity 100), a stdout reader and a stderr reader.
5. The host must print its attested `hello`/`ready` pair within 10 seconds, or Rust terminates it and returns an error.
6. Rust sends the `activate` command and waits up to 10 seconds for the activation ack.
7. On a successful ack Rust publishes the stdin sender, arms the watchdog and hands the stdout reader over to runtime routing.

On the Node side, `createBotHostController` checks that the birth role is `bot`, then wraps the runtime in `createHostActivationGate`. Before activation nothing is constructed: `TokenStore`, `PairingManager` (which reads `bot-pairings.json` in its constructor), `SessionManager` and `MessageQueue` are built inside `onActivate`, then `startup()` runs. Events emitted during activation are buffered and flushed after the ack is sent. Any command other than `activate` or `shutdown` before activation fails the gate and the host exits with code 1.

`startup()`:

1. Takes the advisory lock `<vault>/.orion/bot-service.lock` (`acquireLock`). The lock holds `{ hostname, pid, timestamp }`. A lock from another hostname younger than 5 minutes, or from a live PID on the same host, makes `startup()` throw, which fails activation. A dead PID or a corrupt file is overwritten. A failed lock write also fails activation. With `ORION_VAULT_ROOT` unset, no lock is taken. The timestamp is written once, at acquisition, and never refreshed, so any lock older than 5 minutes is overwritten whoever holds it. The lock is removed only by a clean `shutdown()`.
2. Reads `<vault>/.orion/bot-tokens.json` and starts one bot per platform whose entry has `enabled` true and a non-empty `token`. A platform that fails to start is stopped and reported as `botStatus` `error`; other platforms still start. If stopping it also fails, activation fails.
3. Emits `botServiceStatus` `{ running: true }`.

Activation therefore depends on network calls: Telegram's `start()` awaits `deleteWebhook` and a short `getUpdates` pre-flight, and Discord's `start()` awaits `client.login`. All of it must finish inside Rust's 10-second activation window.

The two platforms fail differently at startup. Discord's `start()` throws when `client.login` rejects, so a rejected Discord token takes the per-platform error path above. Telegram's `start()` catches and logs errors from both pre-flight calls and does not await the long-polling promise, so it returns normally even with a bad token; any later rejection of that promise exits the whole host (see the Errors row below).

## Platforms

| | Telegram (`telegram-bot.mjs`) | Discord (`discord-bot.mjs`) |
| --- | --- | --- |
| Library | `grammy` long polling, `allowed_updates: ['message']`, `drop_pending_updates: true` | `discord.js` gateway with `Guilds`, `GuildMessages`, `DirectMessages`, `MessageContent` intents |
| Commands | `/start` and `/pair` (pairing), `/new`, `/sessions`, `/help`, handled with `bot.command` | `/pair`, `/new`, `/sessions`, `/help`, registered globally via REST on `ClientReady`; replies are ephemeral |
| Where free-form messages are accepted | Any chat the bot receives a text, photo or document message in; the handler does not check chat type | Direct messages only (`message.guild !== null` is ignored); messages from bots are ignored |
| Stale filter | Middleware drops messages whose `date` is more than 60 s old; the text handler also checks `MessageQueue.isStale` | `MessageQueue.isStale(createdTimestamp)` (60 s), checked before the allowlist |
| Inbound media | `message:photo` and `message:document`: downloaded from `https://api.telegram.org/file/bot<token>/<path>` into `<vault>/Resources/media/{images,documents}/tg-<ms><ext>` | Every attachment: downloaded from `attachment.url` into `<vault>/Resources/media/{images,documents}/dc-<ms><ext>` |
| Reply size limit | 4096 characters per message (`splitMessage(text, 4096)`) | 2000 characters (`splitMessage(text, 2000)`) |
| Streaming edits | First reply after the first chunk, then `editMessageText` at most every 1500 ms, preview capped at 4090 characters plus `" ..."` | First reply, then `sentMessage.edit` at most every 2000 ms, preview capped at 1997 characters plus `"..."` |
| Typing indicator | `typing` chat action every 4 s | `sendTyping()` immediately and every 9 s |
| Final formatting | Tries `parse_mode: 'Markdown'`, falls back to plain text on error | Sent unchanged, with no parse-mode option |
| Outbound media | `replyWithPhoto` / `replyWithVideo` / `replyWithDocument` per file | One `channel.send({ files })` with `AttachmentBuilder`s |
| Errors | A handler error caught by `bot.catch` emits `botStatus` `error` and the bot keeps running. A rejected long-polling promise from `this._bot.start(...)` emits `botStatus` `error` and calls `process.exit(1)`, ending the whole bot host, including a running Discord bot | `Events.Error` emits `botStatus` `error`; the process keeps running |

## Pairing and access control

Access is an allowlist keyed by `platform:platformUserId` (`PairingManager` in `bot/pairing.mjs`). Chat ID plays no part in the check.

1. An unpaired user sends `/start` or `/pair`. The bot calls `generateCode`: 6 characters from `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`, drawn with `crypto.randomBytes`, held in memory only and expiring after 5 minutes.
2. The bot replies with the code and emits `pairingRequest` `{ platform, code, platformUserId, chatId, username }`.
3. The user types the code into Settings > Messaging (`PairingCodeEntry`). `bot_confirm_pairing` sends `{ type: "confirmPairing", platform, pairingCode }` to the host.
4. `confirmCode` upper-cases and trims the code, looks it up, and on a hit writes an active pairing `{ id: "bpair_<ms>_<n>", platform, platformUserId, platformUsername, platformChatId, confirmedAt, runtimeEpoch: "pi" }` to `<vault>/.orion/bot-pairings.json` and emits `pairingConfirmed`. A miss emits `{ type: "error", message: "Invalid or expired pairing code" }`. The `platform` field of the command is not used for the lookup.
5. `revokePairing` removes the pairing with that `id`, rewrites the file and emits the full `pairings` list.

Pending codes do not survive a host restart; active pairings do. A corrupt `bot-pairings.json` is ignored and the host starts with no pairings.

The text, media, `/new` and `/sessions` handlers check `isAllowed` before any rate-limit or query work (Discord drops stale messages before the check). An unpaired sender gets a "please pair" reply and nothing else runs. `/help` needs no pairing.

### Rate limits and concurrency

`MessageQueue` (`bot/message-queue.mjs`) applies three limits, all in memory:

| Limit | Value | Effect when hit |
| --- | --- | --- |
| Messages per user per sliding 60 s window | 10 | "You're sending messages too fast" reply, message dropped |
| Queued or in-flight messages per user | 3 | Same reply |
| Concurrent queries across all users and platforms | 2 | The message waits in a FIFO queue for a slot |

## From inbound message to reply

`_processPrompt` (shared by text and media handlers on both platforms):

1. Emit `messageReceived` `{ platform, chatId, userId }` and start the typing loop.
2. `acquireSlot()` on the global queue.
3. `SessionManager.getOrCreate(platform, chatId, userId)` returns the session for key `platform:chatId:userId` (see [Sessions](#sessions)).
4. `executeQuery` builds the query with `buildBotQueryCommand` and spawns the child sidecar (see below). Each `text` event is appended and passed to the platform's streaming callback.
5. On return, store `result.sessionId` (the child's `runtimeSessionId`) with `updateRuntimeSessionId`.
6. Split the final text with `splitMessage`, edit the streaming message with the first chunk and send the rest as new messages.
7. Scan the final text for media paths and upload each match (see [Outbound media](#outbound-media)).
8. Emit `queryComplete` `{ platform, chatId, durationMs }`, release the slot, decrement the user's depth.

Any thrown error replies "Sorry, something went wrong. Please try again." and still releases the slot and depth.

### The query command

`buildBotQueryCommand` returns `{ type: "query", id: "bot_<platform>_<ms>", prompt, options }`. The fixed options:

| Option | Value |
| --- | --- |
| `model` | `DEFAULT_MODEL` from `src-tauri/sidecar/config/constants.mjs` |
| `maxTurns` | 25 |
| `maxBudgetUsd` | 0.50 |
| `systemPrompt` | `BOT_SYSTEM_PROMPT`: concise chat style, no canvas, and an instruction to print the full absolute path of generated media so the bot can attach it |
| `accessMode` | `'sandboxed'` |
| `userAvailable` | `false` |
| `toolAccessRules` | `loadBackgroundRuleSnapshot({ projectPath: null })` from `permissions/rule-snapshot-store.mjs` |
| `runPolicyContext` | Raw fields from `composeBotRunPolicyAuthority`: sandboxed, workspace, containment and project root all `realpath` of the vault root, no path grants, `userAvailable: false`. It is passed through `createRunPolicyContext` before any child spawns, so un-brandable state throws in the bot host. |
| `sandbox` | `{ enabled: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false }` |
| `settingSources` | `['user']` |
| `conversationId`, `sessionId`, `runtimeKind`, `runtimeSessionId` | From the session; see [Sessions](#sessions) |

There is no `sessionType`, so `buildNeutralMcpCatalog` does not apply the cron filter: bot queries get the same internal and external MCP servers as an unfiltered query. How that affects web search is described in [outbound-data-flows.md](outbound-data-flows.md). How the run policy is enforced is in [sdk-sandbox-and-permissions.md](sdk-sandbox-and-permissions.md).

### The child sidecar

`executeQuery`:

- Finds `sdk-runner.mjs` at `<CLAUDE_PROJECT_DIR>/sidecar/sdk-runner.mjs` or `<CLAUDE_PROJECT_DIR>/src-tauri/sidecar/sdk-runner.mjs` and spawns it with the bare command `node`. That name resolves through the inherited `PATH`, which `populate_sidecar_env_candidate` in `src-tauri/src/sidecar/config.rs` builds with the directory of the Rust-resolved Node binary first. The `ORION_NODE_BINARY` variable Rust also sets is not read here.
- Passes the bot host's whole `process.env` plus `CLAUDE_PROJECT_DIR`, `ORION_BOT_SESSION=1`, `ORION_BOT_PLATFORM` and `ORION_BOT_CHAT_ID` (the conversation id). The child therefore inherits the bot host's birth variables (`ORION_HOST_ROLE=bot`, `ORION_PROCESS_GENERATION`, `ORION_DB_PATH`).
- Writes the query command to the child's stdin without waiting for anything first. `sdk-runner.mjs` has no activation gate; it prints its own `hello` and `ready` lines, which the bot host ignores.
- Reads stdout line by line: `text` events build the reply, `complete` records `runtimeSessionId` and `costUsd` and closes the child's stdin, `error` events are logged to stderr only. Every other line is ignored.

In the child, `ORION_BOT_SESSION=1` marks the run as non-interactive: `compose-pi-tool-middleware.mjs` sets `userAvailable` false, `handler.mjs` treats `AskUserQuestion` as non-interactive and adds `bot:true` and `bot_platform:<platform>` Langfuse tags plus `botPlatform` and `botChatId` (the conversation id) trace metadata, and `engine/pi-session-host.mjs` reads it too.

| Outcome | Reply text |
| --- | --- |
| `complete` received | Accumulated text |
| 120 s without exit | Child killed with `gracefulKill`; accumulated text, or "Request timed out. Please try again." |
| Non-zero exit, no `complete` | Accumulated text, or "Query failed (exit code N). Please try again." |
| Zero exit, no `complete` | Accumulated text, or "Something went wrong. Please try again." |
| Spawn error | The promise rejects; the platform replies with its generic error message |

### Outbound media

Both platforms run `extractMediaPaths` over the final text with the regex `/\/[^\s"'<>]+?\.(png|jpg|jpeg|gif|webp|mp4|mov|webm|pdf)\b/gi`. Matches are deduplicated and filtered to paths that exist on disk, and every remaining match is uploaded to the chat. There is no check that a path lies inside the vault: any existing file whose absolute path appears in the reply is sent. The pattern only matches paths that start with `/`, so Windows drive paths never match.

## Sessions

`SessionManager` (`bot/session-manager.mjs`) keeps an in-memory map from `platform:chatId:userId` to a session. The base conversation id is `bot_<platform>_<chatId>_<userId>`. The model's history lives in the Pi session JSONL for that conversation (see [conversation-storage.md](conversation-storage.md)). The bot host keeps the chat-to-conversation map in memory only and writes no SQLite row for it.

On first access after a host start, `getOrCreate` decides the runtime identity:

1. `probePiSession({ conversationId })` (`engine/pi-session-manager.mjs`, used when `ORION_APP_DATA_DIR` is set). A valid Pi session supplies `runtimeSessionId` and the session runs as `runtimeKind: 'pi'`.
2. Otherwise, a pairing with `runtimeEpoch: 'pi'` starts a fresh Pi session.
3. Otherwise, `discoverHistoricalLegacySessionId` looks for exactly one transcript id under `<ORION_APP_DATA_DIR>/sdk-sessions/<conversationId>/projects/*/*.jsonl`, the layout of the former Claude Agent SDK runtime (removed, ADR-008). One id makes the session `runtimeKind: 'legacy'`; the query then carries `legacySdkSessionId` and a `legacyHistoryFallback` block, and `buildBotQueryCommand` requires an absolute `ORION_DB_PATH`. Symlinks, more than 64 project directories, 512 entries or 64 ids, or more than one id throw a `BOT_LEGACY_HISTORY_*` error.
4. If none of these apply, `getOrCreate` throws `BOT_LEGACY_HISTORY_UNAVAILABLE`, and the user gets the generic error reply on every message until they send `/new`.

`/new` calls `reset`, which installs a Pi session with conversation id `bot_<platform>_<chatId>_<userId>_<ms>`. The map is not persisted, so after a host restart the next message maps back to the base conversation id, not the one `/new` created. `/sessions` lists at most 5 of the user's entries from the current map, newest first. The map holds one entry per chat, and `/new` replaces it, so earlier conversations in the same chat are not listed.

On Discord the chat id is the channel id. Free-form messages are keyed by the DM channel (`message.channelId`), while `/new` resets the session keyed by the channel where the slash command ran (`interaction.channelId`). `/new` run in a server channel therefore does not reset the DM conversation; it only does so when run inside the DM.

`src/db/schema/bot.ts` defines Drizzle tables `bot_pairings` and `bot_sessions`. No migration in `src/db/migrations/` creates them and no code reads or writes them: `rg -n "bot_pairings|bot_sessions" src src-tauri/src src-tauri/sidecar` finds only the schema file and comments in `session-manager.mjs`.

## Commands and events

### Rust to host (stdin)

The host's command arms: `rg -n "^    case '" src-tauri/sidecar/bot/bot-service.mjs` (the `telegram` and `discord` lines are the platform factory, not commands).

| Command | Sent by | Host behaviour |
| --- | --- | --- |
| `activate` | `finish_managed_start` | Handled by the activation gate |
| `confirmPairing` | `bot_confirm_pairing` | Emits `pairingConfirmed` or `error` |
| `revokePairing` | `bot_revoke_pairing` | Emits `pairings` |
| `getPairings` | `bot_get_pairings` | Emits `pairings` |
| `status` | Only Rust unit tests | Emits `botServiceStatus` with platforms, queue stats and pairing count, then `botStatus` per running platform and `disconnected` for enabled platforms that are not running |
| `credentialsApply` | Nothing: `src-tauri/tests/credential_hotswap_disabled.rs` asserts the producer is absent from `auth.rs`, `credentials.rs` and `openrouter_oauth.rs` | Calls `applyCredentialHotswap` from `engine/pi-model-registry.mjs` |
| `shutdown` | `begin_shutdown` (best effort, `try_send`) | Stops every bot, releases the lock, emits `botServiceStatus` `{ running: false }`, exits |

There is no `configure` command; an unknown type, `configure` included, gets an `error` event. The test `test_send_command_configure_includes_platform` in `bot_service.rs` still sends one, but only checks the queued JSON. Token changes go through `bot_configure_platform`, which restarts the host.

`send_command` uses `try_send` on the bounded channel, so a full or closed channel returns an error instead of waiting. It returns "Bot service not running" when no stdin sender is published. The Tauri commands return as soon as the line is queued; results arrive as events.

### Host to Rust to webview (stdout)

After the handoff, the stdout reader decodes every line as `BotRuntimeEvent` with `HostRuntimeLifetimeValidator`. Known events are re-emitted unchanged on `orion://bot/update`; an `ack` whose `requestId` matches a waiter from `send_command_and_wait` resolves that waiter instead. `send_command_and_wait` has no production caller.

| Event | Emitted when | Consumed by `src/stores/botStore.ts` |
| --- | --- | --- |
| `botStatus` `{ platform, status, error? }` | Platform connected, stopped, errored; `status` command | Yes: sets the platform's status and error |
| `pairingRequest` | A pairing code is issued | No |
| `messageReceived` | A query starts | No |
| `queryComplete` | A reply finished | No |
| `pairingConfirmed` | A code was accepted | Yes: triggers `refreshPairings` |
| `pairings` | `revokePairing`, `getPairings` | Yes: replaces the list |
| `botServiceStatus` | Startup, shutdown, `status` | No |
| `error` `{ message }` | Invalid pairing code, unknown command | No |
| `botServiceRestarted` `{ restartCount }` (Rust) | Watchdog restart succeeded | No |
| `botServiceFailed` `{ reason }` (Rust) | Restart budget exhausted | No |

An unknown `type` is logged as `unknown_event_ignored` and skipped. A line that is not valid JSON, or a known type whose fields do not match, is a `runtime_lifetime_violation`: Rust revokes the stdin sender, clears pending waiters and terminates that generation, and the watchdog then handles it as a crash. Adding a new event therefore needs a `BotRuntimeEvent` arm in `bot_service.rs`, and the store only reacts to the three types listed above. Rust logs byte counts for stdout and stderr lines, not payloads.

## Settings surface

Settings > Messaging (`messaging` in `src/components/settings/settings-sections.ts`, rendered by `src/components/settings/MessagingSection.tsx` with `PlatformCard`, `PairingManager` and `PairingCodeEntry` from `src/components/settings/messaging/`) drives the store, which wraps the commands in `src/lib/ipc/bot.ts`.

| Tauri command | Effect |
| --- | --- |
| `bot_get_config` | Reads `<vault>/.orion/bot-tokens.json` and returns `{ telegram, discord }`, each `{ hasToken, enabled }`. Never returns a token. Missing file gives all false. |
| `bot_get_status` | `{ running }` from `is_running()`: a published sender that is open and a `Running` status for the slot's owner |
| `bot_configure_platform(platform, token?, enabled)` | Validates platform (`telegram` or `discord`) and token length (1 to 8192 bytes), then runs the write inside `restart_for_credential_mutation_with_compensation_and_wait` |
| `bot_confirm_pairing`, `bot_revoke_pairing`, `bot_get_pairings` | Queue the matching stdin command |

`bot_configure_platform` is a credential mutation. The transaction drains the chat sidecar registry, stops the manager, cron and bot hosts, snapshots the token file, rewrites it atomically through a temp file (`write_bot_platform_config`; a `token` of `null` only flips `enabled` on an existing entry and keeps other keys), and starts replacement hosts. If the transaction fails before its commit, the compensation restores the exact prior file, or removes it if there was none. A corrupt existing file fails the write and leaves the file unchanged. The steps and failure outcomes are in [credentials-and-auth.md](credentials-and-auth.md). Changing a bot token therefore restarts every host (chat sidecars respawn on their next use), and the new bot host picks the token up at activation.

Rust writes the token file at `get_orion_home_from_env()/.orion/bot-tokens.json`, and passes the same root to the host as `ORION_VAULT_ROOT`, which `TokenStore` reads. Rust is the only writer; the host only reads. The file layout of the vault `.orion/` folder is in [vault-directory-conventions.md](vault-directory-conventions.md).

On init the store sets each platform with a token and `enabled` to `connecting`, reads `bot_get_status`, and requests pairings. It moves a platform to `connected` only when a `botStatus` event arrives while it is listening.

## Failure handling

### Rust watchdog

`watchdog_loop` watches the exact published generation. When that generation reaches `Terminal`:

1. `observe_watchdog_status_from` clears the slot and, unless the shutdown was intentional, increments `restart_count`.
2. `restart_backoff` maps counts 1, 2, 3 to `RESTART_BACKOFF_SECS` `[5, 15, 30]` seconds. Count above `MAX_RESTARTS` (3) emits `botServiceFailed`, and the watchdog stays alive waiting for a new generation from an explicit start.
3. `run_restart_episode` sleeps the backoff (cut short by an intentional shutdown) and relaunches through `prepare_managed_start` and `finish_managed_start`. A failed launch increments the count and retries with the next backoff; exhaustion emits `botServiceFailed`.
4. A successful restart emits `botServiceRestarted` and schedules a 60-second stability reset that zeroes the count if the same generation is still running.

The auth transaction calls `reset_restart_count` before it prepares a new host, so intentional restarts do not consume the crash budget.

### Shutdown

`begin_shutdown` marks the shutdown intentional, advances the lifecycle epoch (invalidating in-flight starts), wakes and aborts the watchdog and stability tasks, takes the published stdin sender and, if there is one, tries once (`try_send`) to queue `{"type":"shutdown"}`, clears the cached DB path and pending waiters, and requests termination of the current process through its cleanup authority. `shutdown_managed` waits for an exact `Terminal` receipt for that owner and returns an error if termination is unconfirmed.

On the Node side, `main()` shuts down on a `shutdown` line, on stdin close, on a process signal (`onShutdown`), or on a terminal gate failure. A stdin line that is not JSON also shuts the host down, with exit code 1. A shutdown that does not finish within 1 second exits anyway. A bot whose `stop()` fails stays registered so the shutdown can be retried.

### Summary of user-visible failures

| Failure | What the user sees |
| --- | --- |
| Lock held by another live instance, or startup longer than 10 s | Bot activation fails. On sign-in or credential change the auth transaction reports `AUTH_LIFECYCLE_BOT_ACTIVATION_FAILED` and stops the replacement chat, cron and bot hosts. On the vault-activation path the failure is only logged |
| Discord login rejected at startup | Discord reports `botStatus` `error`; Telegram still runs |
| Telegram long polling rejects (after `start()` returned) | Host exits with code 1, taking Discord down too; the watchdog restarts it within its restart budget (see [Rust watchdog](#rust-watchdog)) |
| Unpaired sender | "Please pair" reply |
| Rate limit | "Sending messages too fast" reply |
| No vault root for inbound media | Telegram replies "Cannot save media" and drops the message. Discord replies "Cannot save attachments" and still runs the query on the message text, if there is any |
| Child timeout or crash | Partial text or a retry message |

## Changing it safely

- Keep construction behind activation. Anything that reads disk or opens a connection belongs in `initializeServiceInstances` or `startup()`, not at module load, or it runs in the Prepared phase.
- Add every new host-to-Rust event as a `BotRuntimeEvent` arm with matching field names, and handle it in `src/stores/botStore.ts` if the UI needs it. A mismatched known event tears down the generation.
- Do not add a host-side writer for `bot-tokens.json`. Rust owns it so the compensation in `bot_configure_platform` can restore it.
- Startup network work counts against the 10-second activation timeout in `finish_managed_start`. Inside the auth transaction a bot activation failure stops the replacement chat and cron hosts too, so anything that can make `startup()` throw or stall affects the whole app, not only messaging.
- The child query inherits the bot host's full environment. Anything added to the bot host env reaches the agent run.
- A new platform needs a case in `_createBot`, an entry accepted by `bot_configure_platform` and `bot_get_config`, and the pairing, rate-limit and stale-message checks the existing two apply before `_processPrompt`.

## Key files

| Path | Owns |
| --- | --- |
| `src-tauri/sidecar/bot/bot-service.mjs` | Host entry, activation gate wiring, advisory lock, command router, `buildBotQueryCommand`, `executeQuery` |
| `src-tauri/sidecar/bot/telegram-bot.mjs` | Telegram client, commands, media download, streaming replies, outbound media |
| `src-tauri/sidecar/bot/discord-bot.mjs` | Discord client, slash commands, DM handling, attachments, streaming replies |
| `src-tauri/sidecar/bot/pairing.mjs` | Pairing codes and the persisted allowlist |
| `src-tauri/sidecar/bot/session-manager.mjs` | Chat-to-conversation mapping and runtime identity recovery |
| `src-tauri/sidecar/bot/token-store.mjs` | Read-only access to `bot-tokens.json` |
| `src-tauri/sidecar/bot/message-queue.mjs` | Per-user rate limits and global concurrency |
| `src-tauri/sidecar/bot/message-splitter.mjs` | Splitting replies at paragraph, line or sentence boundaries |
| `src-tauri/src/sidecar/bot_service.rs` | `BotServiceManager`: spawn, activation, watchdog, stdout routing, shutdown |
| `src-tauri/src/commands/bot.rs` | Tauri commands and atomic token-file writes |
| `src-tauri/src/commands/auth.rs` | Credential transaction that stops and re-activates the bot host |
| `src-tauri/src/commands/vault.rs` | Bot start after vault activation |
| `src-tauri/src/sidecar/config.rs` | `HostLaunchRole::Bot` env fields |
| `src/lib/ipc/bot.ts`, `src/stores/botStore.ts` | Frontend IPC wrappers and state |
| `src/components/settings/MessagingSection.tsx`, `src/components/settings/messaging/` | Settings > Messaging UI |

## Related docs

- [host-protocol.md](host-protocol.md): birth attestation and the activation gate
- [rust-sidecar-layer.md](rust-sidecar-layer.md): the Rust host layer around this manager
- [credentials-and-auth.md](credentials-and-auth.md): the restart transaction behind `bot_configure_platform`
- [child-process-environment.md](child-process-environment.md): what the host and its children inherit
- [sdk-sandbox-and-permissions.md](sdk-sandbox-and-permissions.md): how the bot's run policy is enforced
- [conversation-storage.md](conversation-storage.md): where bot conversation history lives
- [outbound-data-flows.md](outbound-data-flows.md): what the bots send to Telegram and Discord
- [vault-directory-conventions.md](vault-directory-conventions.md): the vault `.orion/` files the host uses
