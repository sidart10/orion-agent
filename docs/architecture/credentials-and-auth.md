> Last verified against code: **2026-11-11**.

# Credentials and authentication

This doc maps where every credential Orion handles is stored, how desktop sign-in works, how a credential change reaches the Node hosts, and what each provider OAuth flow writes. Read it before you add a provider, a credential, a sign-in step or anything that reads the signed-in identity. It names storage locations only, never values. Neighbouring subjects live elsewhere: which variables each child process receives is in [child-process-environment.md](child-process-environment.md) and [env-var-forwarding.md](env-var-forwarding.md); the keys the Worker hands out over `/config` are in [cloudflare-secrets-pattern.md](cloudflare-secrets-pattern.md); MCP OAuth ownership is in [mcp-oauth-singleton-ownership.md](mcp-oauth-singleton-ownership.md); BYOK billing skips are in [billing-pipeline-invariants.md](billing-pipeline-invariants.md); plans and entitlements are in [credits-and-tiers.md](credits-and-tiers.md).

## Two identities

Orion authenticates as two things at once.

| Identity | What it is | Where it lives | Who sends it |
| --- | --- | --- | --- |
| Firebase user | Google sign-in through Firebase Auth (project `your-firebase-project`). Yields a UID, an email and a short-lived Firebase ID token. | Webview: the Firebase SDK session (`browserLocalPersistence` in `getFirebaseAuth`, `src/lib/firebase/config.ts`) and `idToken` in `useAuthStore` (`src/stores/authStore.ts`, memory only). Rust: process statics `FIREBASE_TOKEN`, `FIREBASE_UID`, `FIREBASE_EMAIL` in `src-tauri/src/commands/auth.rs` (memory only, never written to disk). | The webview sends the ID token as `Authorization: Bearer` to `/auth/link-device`. Rust forwards the UID and email to hosts as `FIREBASE_UID` / `FIREBASE_EMAIL`. |
| Device | A random UUID v4 per install. | `device_id.txt` in the app data directory (`get_device_id_path` in `src-tauri/src/commands/device.rs`, `get_or_create_device_id` in `src-tauri/src/sidecar/config.rs`; the directory is `<OS data dir>/com.orionagent.app`). | Rust Worker calls (`src-tauri/src/commands/billing.rs`) send `Authorization: Bearer <device id>`. Hosts receive it as `DEVICE_ID` and, in proxy mode, as `ANTHROPIC_AUTH_TOKEN`. |

`get_or_create_device_id` caches the id for the process lifetime (`clear_device_id_cache` runs after `reset_device_id`). On first read it copies `device_id.txt` from the old app identifier directory (`OLD_APP_ID`) when one exists, because the subscription is attached to that id. If no OS data directory resolves, it uses an ephemeral UUID that is not persisted. The webview reads the same file through the `get_device_id` command, which resolves the Tauri app data directory instead, does not run the `OLD_APP_ID` migration, never falls back to an ephemeral id (it returns `Err`), and replaces a file whose content is not a valid UUID with a new id.

The Worker joins the two: `/auth/link-device` records which Firebase UID owns a device id (see [Device linking](#device-linking)).

The Rust `FIREBASE_TOKEN` static has no reader outside `src-tauri/src/commands/auth.rs` (`rg -n "get_firebase_token" src-tauri/src`). Rust consumers use the UID (`get_firebase_uid`) and email (`get_firebase_email`) only.

## Credential storage map

| Credential | Storage | Written by | Read by |
| --- | --- | --- | --- |
| BYOK LLM provider key | OS keychain. Service `com.orionagent.app.byok.<provider>`, account = Firebase UID (`service_for`, `current_account` in `src-tauri/src/credentials/vault.rs`) | `credentials_set`, `credentials_openrouter_oauth` | `resolve_credential_snapshot` at host spawn; `credentials_get_provider_status` for a masked preview |
| Routing choice per provider | `user_preferences` row `credential_source.<provider>`, value `orion_credits` or `byok`; no row means `orion_credits` (`src-tauri/src/credentials/source.rs`) | `credentials_set` (to `byok`), `credentials_delete` (to `orion_credits`), `credentials_openrouter_oauth` | `resolve_credential_snapshot`, status commands |
| Session fallback to credits | In-memory set `SESSION_FALLBACK_PROVIDERS` (`src-tauri/src/sidecar/config.rs`); cleared on app restart | `credentials_session_fallback` | `resolve_credential_snapshot` |
| MCP connector BYO key | OS keychain. Service `com.orionagent.app.byok.connector:<slug>`, account = Firebase UID. Studio's add-MCP dialog (`src/components/studio/AddMcpDialog.tsx`) uses slugs `mcp-<name>` and `mcp-oauth-client-<name>` (`mcp_connector_credential_slug`, `mcp_oauth_client_credential_slug` in `src-tauri/src/commands/mcp.rs`) | `connector_credentials_set`; deleted by `connector_credentials_delete` and by `remove_mcp_server` | `resolve_credential_snapshot`, forwarded as `ORION_CONNECTOR_<SLUG>` |
| Connector "key exists" marker | `user_preferences` row `credential_source.connector:<slug>`, value `byok` | `connector_credentials_set` / `_delete`, `remove_mcp_server` | `list_configured_connectors` (the keychain cannot be enumerated, so this row says which entries to read) |
| Credential audit trail | `credential_audit_log` table (no key material) | `record_audit` in `src-tauri/src/commands/credentials.rs`; `record_mcp_credential_audit` in `src-tauri/src/commands/mcp.rs` | `credentials_get_audit_log` |
| Claude subscription OAuth (Pi `anthropic`) | `<vault>/.orion/codex-oauth/auth.json`, key `anthropic` (`getPiOAuthAuthPath` in `src-tauri/sidecar/engine/pi-model-registry.mjs`) | Pi `AuthStorage.login('anthropic')` in `src-tauri/sidecar/engine/anthropic-oauth.mjs` | Pi model registry; `anthropic_oauth_status` reads `type` and `expires` only |
| ChatGPT subscription OAuth (Pi `openai-codex`) | Same file, key `openai-codex` | Pi `AuthStorage.login('openai-codex')` in `src-tauri/sidecar/engine/codex-oauth.mjs`; also `getOrCreateModelRegistry` in `pi-model-registry.mjs`, which copies the official Codex CLI token into this key when that token is present and its access token differs | Pi model registry; `codex_oauth_status` |
| Official Codex CLI login | `$CODEX_HOME/auth.json`, default `~/.codex/auth.json`. Orion reads it and never writes it (`src-tauri/sidecar/engine/codex-cli-import.mjs`) | The user's own `codex login` | `codex-cli-import.mjs`; `codex_oauth_status` reports `source: "codex-cli"` when the file exists |
| MCP server OAuth | `<vault>/.orion/mcp-oauth/<server>/tokens.json`, `client.json`, `code-verifier.json`; files mode `0600`, directory mode `0700`, atomic writes (`TokenStorage` in `src-tauri/sidecar/engine/mcp-oauth/token-storage.mjs`) | The sidecar MCP OAuth singleton | Same; ownership rules in [mcp-oauth-singleton-ownership.md](mcp-oauth-singleton-ownership.md) |
| Telegram and Discord bot tokens | `<vault>/.orion/bot-tokens.json`, JSON `{ <platform>: { token, enabled } }`, atomic write via a temp file (`write_bot_platform_config` in `src-tauri/src/commands/bot.rs`) | `bot_configure_platform`, inside the credential restart transaction | `src-tauri/sidecar/bot/token-store.mjs` in the bot host; `bot_get_config` returns `hasToken` and `enabled` only |
| Device id | `device_id.txt` in app data | `get_device_id`, `reset_device_id`, `get_or_create_device_id` | Rust Worker calls, host env |
| Worker-issued pool keys and service keys | Not stored on disk. Fetched from the Worker `/config` at host spawn and passed as env (`ProxyConfigResponse` in `src-tauri/src/sidecar/types.rs`) | The Worker | Host env; see [cloudflare-secrets-pattern.md](cloudflare-secrets-pattern.md) |
| Desktop sign-in hand-off | Worker D1 table `desktop_auth_credentials` (Google ID token, 300 s TTL, one read) | Worker `/auth/store-credential` | Worker `/auth/poll` |
| Device to user link | Worker D1 table `device_users` and KV key `device_user:<device id>` (30-day TTL) | Worker `/auth/link-device` | Worker request attribution |
| Sign-out fence marker | Webview `localStorage` key `orion.auth.committed-clear-fence.v1` (no secret; a progress flag) | `beginCommittedAuthClearFence` in `src/stores/authStore.ts` | Sign-in and sign-out paths |

`<vault>` is the active vault root. Rust resolves it with `get_active_orion_home(uid)` or `get_orion_home_from_env()` (`src-tauri/src/vault/paths.rs`; `bot.rs` uses the latter). The sidecar resolves it with `getOrionHome()` (`src-tauri/sidecar/lib/paths.mjs`), which reads `ORION_VAULT_ROOT` and falls back to `~/Orion` when it is unset. The vault layout itself is in [vault-directory-conventions.md](vault-directory-conventions.md).

`collect_credential_class_metadata` in `src-tauri/src/sidecar/config.rs` keeps the same inventory in code: it lists every credential class a host can reach (environment set, device id, bot token store, Codex CLI store, Pi OAuth store, one entry per MCP OAuth server directory) and prints it in the `Debug` output of `HostCredentialExecutionViewV1`. Add a new class there when you add a credential store a host can read.

## The Rust credentials module

`src-tauri/src/credentials/` is storage logic with no Tauri `State` dependency.

| File | Owns |
| --- | --- |
| `mod.rs` | `CredentialError`; `KNOWN_PROVIDERS` (the BYOK provider slugs; Ollama is excluded because it needs no key); `CONNECTOR_KIND_PREFIX` (`connector:`) and the slug validators; `mask_key` |
| `vault.rs` | Keychain reads and writes through the `keyring` crate. Each operation has a `*_with_account` core that takes the account explicitly and a wrapper that uses the live Firebase UID |
| `source.rs` | `CredentialSource` (`OrionCredits`, `Byok`) persisted in `user_preferences`; connector markers and `list_configured_connectors` |
| `audit.rs` | `credential_audit_log`: `ensure_table`, `log_credential_audit`, `prune_old_entries`, `recent_entries` |

List the BYOK providers with `rg -n -A 12 "pub const KNOWN_PROVIDERS" src-tauri/src/credentials/mod.rs`.

Contracts:

- **No sign-in, no keychain.** Every wrapper calls `current_account()`, which returns `CredentialError::NotSignedIn` when there is no Firebase UID. Keychain-backed credential commands fail while signed out.
- **Per-user isolation.** The keychain account is the UID, so after a user switch the previous user's entries are not found (`Ok(None)`), not deleted.
- **Unknown slugs fail.** `validate_credential_key` admits a known provider slug or `connector:<valid slug>` only. A connector slug must be lowercase `[a-z0-9-]` with no leading or trailing hyphen.
- **Unknown stored values do not wedge.** A `credential_source` value other than `byok` reads as `OrionCredits`.
- **Masking.** `mask_key` returns `…` plus at most the last 4 characters. No command returns more.
- **Keychain backends.** `src-tauri/Cargo.toml` builds `keyring` with the `apple-native` and `windows-native` features. Unsigned macOS dev builds change signature on every rebuild, which breaks the keychain ACL; see [../development/local-setup.md](../development/local-setup.md).

### Audit log

`credentials_set`, `credentials_delete`, `credentials_verify`, `connector_credentials_set` and `connector_credentials_delete` write one `credential_audit_log` row each, and `remove_mcp_server` writes one `delete` row per connector slug it cleans up (`cleanup_mcp_connector_credential` in `src-tauri/src/commands/mcp.rs`). A row holds `timestamp`, `firebase_uid` (NULL before sign-in), `provider` (a provider slug, or `connector:<slug>`), `action` (`set`, `delete` or `verify`, CHECK-constrained) and `success` (the outcome; for `verify`, whether the key validated). For the set and delete commands, a row records success only after the replacement host generation is ready. `remove_mcp_server` records the outcome of its keychain and marker deletes immediately, before its fire-and-forget restart runs.

- `ensure_table` runs before every write and read, so the table exists even before TS migration 0049 has run ([migrations-log.md](migrations-log.md)).
- Audit writes are best effort: a failure is logged to stderr and never changes the command result.
- `credentials_get_audit_log(limit)` (default 50) first deletes rows older than `RETENTION_DAYS` (90), then returns the current UID's rows newest first, without the UID. While signed out it returns only the rows written with a NULL UID.
- `credentials_openrouter_oauth` and `credentials_session_fallback` write no audit row.
- This table is unrelated to `src-tauri/src/commands/audit.rs`, which is a JSONL tool-call log.

## BYOK commands

All live in `src-tauri/src/commands/credentials.rs` and are wrapped in `src/lib/ipc/credentials.ts`. List them with `rg -n -A 1 "#\[tauri::command\]" src-tauri/src/commands/credentials.rs src-tauri/src/commands/openrouter_oauth.rs`.

| Command | Effect |
| --- | --- |
| `credentials_set(provider, secret)` | Writes the key to the keychain and sets `credential_source` to `byok`, inside the restart transaction |
| `credentials_delete(provider)` | Deletes the keychain entry (idempotent) and sets `credential_source` to `orion_credits`, inside the restart transaction |
| `credentials_get_provider_status` / `credentials_list_status` | `{ provider, configured, maskedPreview, credentialSource }`. `credentialSource == byok` with `configured == false` is the misconfigured state; the consumer must show it as an error, never fall back to credits silently |
| `credentials_verify(provider, secret)` | Authenticated GET against the provider's models endpoint (`probe_for`), 10 s timeout. Any 2xx is valid, 401/403 is invalid; a network error or any other status (429, 5xx) is `Err`, meaning "could not verify", not "wrong key". The key rides in a header only (`AuthStyle`), and every `reqwest::Error` is stripped with `without_url()`. An Anthropic secret starting `sk-ant-oat01-` is rejected before any call |
| `credentials_session_fallback(provider)` | Adds the provider to `SESSION_FALLBACK_PROVIDERS` and restarts hosts. The stored key and the DB row are untouched; the choice returns after app restart |
| `connector_credentials_set` / `_delete` / `_get_status` / `_list_status` | Same pattern for MCP connector keys; no credits axis |
| `credentials_openrouter_oauth` | See [OpenRouter](#openrouter-pkce-to-a-byok-key) |

## How credentials reach the Node hosts

Credentials enter a host only at birth, as environment. No command sends key material to a running host.

1. Each host spawn calls `configure_sidecar_env` (`src-tauri/src/sidecar/config.rs`), which calls `populate_sidecar_env_candidate`.
2. `resolve_snapshot_from_db_path` opens the publication-gated profile DB read-only and runs `resolve_credential_snapshot`. For each provider whose source is `byok` and that is not in the session-fallback set, it reads the keychain. It also reads every connector key that has a marker row. A keychain read error is logged loudly and that provider is skipped; a missing DB path or a DB open failure yields an empty snapshot, so BYOK stays off.
3. `get_sdk_auth_config` picks the Anthropic transport: an Anthropic BYOK key gives `DirectApi` (`ANTHROPIC_API_KEY` set, `ANTHROPIC_BASE_URL` and `ANTHROPIC_AUTH_TOKEN` removed); otherwise proxy mode (`ANTHROPIC_BASE_URL` = `ORION_PROXY_URL` or `DEFAULT_PROXY_URL`, `ANTHROPIC_AUTH_TOKEN` = device id); a local `ANTHROPIC_API_KEY` with no proxy URL gives legacy `DirectApi`.
4. Pi provider keys are chosen per provider in this order: BYOK keychain key, then the Worker `/config` `piProviderKeys` pool key, then a local env var. `ORION_PI_BYOK` lists the BYOK Pi provider slugs; `ORION_CONNECTOR_<SLUG>` carries each connector key (`connector_env_var`). When the Worker `/config` returns `piProxyProviders`, Rust stages them as `ORION_PI_PROXY_PROVIDERS`; for those pooled providers the sidecar Pi registry (`isPiProviderProxied` in `src-tauri/sidecar/engine/pi-proxy-config.mjs`, used by `pi-model-registry.mjs`) routes through the Worker `/pi/:provider` proxy with the device id in place of the pool key. BYOK providers never take that route.
5. `DEVICE_ID`, `FIREBASE_UID`, `FIREBASE_EMAIL` and `ORION_VAULT_ROOT` (from `get_active_orion_home(uid)`) are set from live Rust state.

The secret and non-secret variable names a host may receive are the closed lists `SECRET_HOST_FIELDS` and `NONSECRET_HOST_FIELDS` in the same file. The full variable model is in [child-process-environment.md](child-process-environment.md).

Every credential mutation restarts the hosts, whatever the provider. `should_cold_restart(provider)` in `src-tauri/src/commands/auth.rs` (true for `anthropic` and for every slug with a Pi env var) is called only from tests (`rg -n "should_cold_restart" src-tauri/src`). The Node hosts still contain `credentials_apply` handlers (`applyCredentialHotswap` in `src-tauri/sidecar/engine/pi-model-registry.mjs`), but no Rust code sends that command (`rg -n "credentials_apply|CredentialsApply" src-tauri/src` prints nothing).

## The credential lifecycle transaction

Every change to identity or credentials runs through one serialized transaction in `src-tauri/src/commands/auth.rs`. Callers: `set_firebase_auth`, `clear_firebase_auth`, the BYOK and connector commands, `credentials_session_fallback`, `credentials_openrouter_oauth`, `reset_device_id` and `bot_configure_platform` in `src-tauri/src/commands/bot.rs`. `remove_mcp_server` (`src-tauri/src/commands/mcp.rs`) deletes connector keychain entries and markers outside the transaction, then triggers a restart through `restart_for_credential_change`; that call is fire-and-forget, with no mutation inside the transaction and no compensation. Find every caller with `rg -n "restart_for_credential_|execute_credential_mutation_with_compensation" src-tauri/src`. App shutdown takes the same lock: `run_shutdown` in `src-tauri/src/lib.rs` calls `lock_restart_transaction`, defined in `src-tauri/src/commands/auth.rs` (see [app-lifecycle.md](app-lifecycle.md)).

`run_owned_restart_transaction` takes `RESTART_LOCK` and runs the work in a spawned task that owns the lock, so cancelling the IPC call cannot abandon a half-done transaction, and app shutdown waits for it. `transition_auth_hosts_under_lock_with_ready_precommit` then runs:

1. Check that `AppState` and the manager, cron and bot hosts are registered; fail without side effects if not.
2. Allocate a host generation (`next_host_generation`) and emit `orion://credentials/sidecar-restarting` with `{ generation }`.
3. Fence and drain the per-conversation registry (`drain_for_restart`) and the local extractor hosts (`fence_advance_and_drain_node_extractors`). No query can start while fenced.
4. Stop the legacy manager, cron and bot hosts while the old credentials are still in force.
5. Apply the mutation (the keychain write, the auth statics, the device file, and so on).
6. Unless the transaction is a sign-out (`clear_firebase_auth`), start the manager host. Every other caller passes `signed_in = true`, including credential commands. Prepare cron and bot only when `resolve_vault_db_path` says this UID's profile DB is the active publication; otherwise `set_active_vault` (`src-tauri/src/commands/vault.rs`) starts them later.
7. Logical commit: `publish_committed_auth_intent_under_lock` records a new epoch. Nothing after this point rolls back.
8. Activate the prepared cron and bot hosts, reopen the registry and extractors, and emit `orion://credentials/sidecar-restarted` with `{ generation }`. The registry respawns conversation hosts lazily on the next query, with the new env.

Failure behaviour:

- **Before the commit:** the compensation closure restores the snapshot taken in step 5 (for BYOK, the prior keychain value and `credential_source`) inside a second fenced transition. The command returns `Err` naming the original failure and whether restore succeeded. If compensation itself fails, the registry stays fenced.
- **Every pre-commit failure** after step 3 leaves the registry fenced until a later transition that succeeds (the compensation transition, or the next lifecycle transaction) reopens it. A failure in step 6 first stops any replacement host it started.
- **After the commit:** the change stands. Rust stops the replacement manager, cron and bot hosts and leaves the registry fenced, so no query runs until recovery. The outcome is `CommittedDegraded`, one forward-recovery transition is scheduled (`schedule_auth_forward_recovery`), and if it fails Rust emits `orion://credentials/sidecar-recovery-required`. `restart_for_credential_mutation_with_compensation_and_wait`, which the BYOK, connector, session-fallback, OpenRouter, device and bot commands use, turns a degraded outcome into `Err` (`into_ready_generation`), so those commands never report success or write a success audit row for a generation that is not ready. `set_firebase_auth` and `clear_firebase_auth` instead return the degraded receipt to the webview.

The frontend listens for these events in `subscribeToCredentialRestartEvents` and `subscribeToAuthLifecycleRecoveryEvents` (`src/lib/ipc/credentials.ts`).

Adding a new long-lived host? It must be stopped and re-born in this transaction, or it keeps the old identity after a sign-in or a key change. The checklist is [sidecar-service-wiring-checklist.md](sidecar-service-wiring-checklist.md).

## Desktop sign-in

### Entry point

`signInWithGoogle` (`src/lib/firebase/auth.ts`) first tries Firebase `signInWithPopup` inside the webview. A dismissed popup (`auth/popup-closed-by-user`, `auth/cancelled-popup-request`) is rethrown. Any other error falls back to `signInViaSystemBrowser`. If a committed sign-out is still being reconciled, sign-in first finishes that cleanup and refuses to continue until it is done.

### System-browser hand-off

1. The webview builds a binding: `state` (a random UUID) plus a lifecycle binding (`attemptId`, a UUID, and `generation`, a monotonic decimal from `createAuthLifecycleBinding`).
2. It opens `<Worker>/auth/page?state=…&attempt=…&generation=…` in the system browser with `@tauri-apps/plugin-opener`. `WORKER_URL` is hardcoded in `src/lib/firebase/auth.ts`.
3. The Worker page (`app.get('/auth/page')` in `orion-worker/src/index.ts`) runs Firebase `signInWithPopup` in the real browser and POSTs the Google ID token with the binding to `/auth/store-credential`.
4. `/auth/store-credential` validates the binding (UUID v4 `state` and `attempt`, decimal `generation`), caps the token at 64 KiB and inserts it into D1 `desktop_auth_credentials` with a 300 s expiry. An existing row for the same binding returns 409, so an attempt can be written once.
5. The webview polls `/auth/poll` every 2 s, up to 150 times, 10 s per request (`pollForCredential`). The first poll after the write atomically sets `consumed_at`, returns the token once, then nulls the stored token. Later polls get 410. HTTP 400, 409, 410 and 503 and the code `AUTH_STORAGE_UNAVAILABLE` stop polling at once.
6. The webview calls `signInWithCredential` with `GoogleAuthProvider.credential(idToken)`, gets the Firebase user and ID token, and invokes `set_firebase_auth` with the binding (see the next section). The resulting receipt is queued as a "desktop adoption" for the `onIdTokenChanged` handler to claim, so the lifecycle runs once.
7. On any failure, or if polling ends without a token, the webview sends `DELETE /auth/credential`, which writes a consumed, token-free tombstone for the binding. It signs Firebase out only if `set_firebase_auth` was never dispatched.

Expired tokens are nulled in batches of 100 on each store, poll and cancel request (`cleanupExpiredDesktopAuthCredentials`); rows are kept as tombstones so a binding cannot be reused. `/auth/store-credential`, `/auth/poll` and `/auth/link-device` are rate-limited per IP by `checkAuthRateLimit` (`orion-worker/src/rateLimit.ts`, KV key `auth:<ip>:<bucket>`), which allows the request if KV fails. The `desktop_auth_credentials` table is created at request time by `ensureDesktopAuthCredentialTable`, not by a migration file.

### Handing auth to Rust

`useAuth` (`src/hooks/useAuth.ts`) subscribes to Firebase `onIdTokenChanged`. Every callback first sets `useAuthStore.loading` to true. For each callback with a user it:

1. Gets the ID token (one forced retry after 5 s on failure).
2. Claims a matching desktop adoption, or else invokes `set_firebase_auth(token, uid, email, attemptId, generation)` inside `runSerializedAuthLifecycle`.
3. Validates the receipt exactly (`validateAuthLifecycleReceipt` in `src/stores/authStore.ts`): `status` is `ready` (with `readyGeneration`) or `committedDegraded` (with `committedGeneration` and a `degradation` object). A receipt with the wrong keys or a binding mismatch is rejected.
4. On `ready`, publishes the user to `useAuthStore`, sets the Sentry user, and links the device. On `committedDegraded`, keeps the UI in the loading state until the recovery event for that binding arrives.

`set_firebase_auth` runs the full lifecycle transaction on every call; there is no shortcut when the UID is unchanged. The webview calls it for every `onIdTokenChanged` callback with a user, which includes Firebase ID-token refreshes and the session Firebase restores at app launch. When the UID changed and the outcome is `Ready`, Rust also broadcasts `mcp_oauth_reset` and `agents_reload` to the conversation hosts and prewarms the `__system__` host.

### Device linking

After a `ready` receipt, `publishAuthenticatedState` calls `POST <Worker>/auth/link-device` with the Firebase ID token as bearer and the device id in `X-Orion-Device-ID`, up to three attempts (retry delays 1 s and 3 s). If no attempt succeeds, or 15 s pass, `deviceLinkFailed` is set. `linkDevice` / `linkDeviceAndMarkLinked` in `src/lib/auth/relink-device.ts` repeat the call later (callers: `billingStore`, `ChatColumn`, `tauri-event-handlers`).

On the Worker (`app.post('/auth/link-device')`), `extractAuth` (`orion-worker/src/auth.ts`) verifies the token with `verifyFirebaseToken` (`orion-worker/src/firebaseAuth.ts`, Google JWKS, issuer `https://securetoken.google.com/<project>`). The route then:

1. Upserts `device_users (device_id, firebase_uid, email)`.
2. Copies the UID onto `subscriptions` rows for that device only where `firebase_uid` is NULL or already this UID, so a second user on the same device cannot take over a subscription.
3. Calls `autoProvisionFreeTier` (one retry).
4. Writes KV `device_user:<device id>` = `{ uid, email }` with a 30-day TTL.

### Sign-out

`useAuthStore.signOut` (`src/stores/authStore.ts`):

1. Writes the durable fence marker `orion.auth.committed-clear-fence.v1` to `localStorage`. If storage is unavailable, sign-out stops with an error.
2. Invokes `clear_firebase_auth` with a fresh binding. Rust stops every host, clears the three statics, starts no replacement, and on `Ready` broadcasts `mcp_oauth_reset` and `agents_reload` with no vault root.
3. Calls Firebase `signOut`. If that fails after a `ready` clear, it re-invokes `set_firebase_auth` with the previous token to restore Rust, and rethrows. If it fails after a `committedDegraded` clear, Rust is not restored; sign-out continues and the store shows the Firebase error.
4. Clears the active vault (`clear_active_vault`), the frontend vault root, and the stores registered in `resetAllStores` (`src/lib/store-reset.ts`; several stores are not registered, see [frontend-stores.md](frontend-stores.md)).

A sign-out that starts on the Firebase side (an `onIdTokenChanged` callback with no user) runs the same Rust clear: the handler writes the fence marker and calls `reconcileCommittedAuthClearFence`, which invokes `clear_firebase_auth`. If that fails, the UI stays in the loading state with an error. On success this branch clears only the `useAuthStore` fields `user`, `idToken` and `deviceLinked` and the Sentry user; it does not clear the active vault or the frontend vault root and does not call `resetAllStores`. Only the explicit `useAuthStore.signOut` path does those.

The fence marker records two facts, Firebase signed out and Rust cleared, and is removed only when both are true. While it is present, `hasCommittedAuthClearFence` blocks sign-in, and the `onIdTokenChanged` handler signs Firebase out again instead of publishing a user, so a replayed Firebase session cannot revive a cleared Rust identity. An unreadable or unknown marker value counts as present.

## Provider OAuth flows

| Flow | Commands | Who runs it | Callback | Result stored in |
| --- | --- | --- | --- | --- |
| Claude subscription (Pi `anthropic`) | `anthropic_oauth_login`, `_cancel`, `_disconnect`, `_status` (`src-tauri/src/commands/anthropic_oauth.rs`) | Sidecar, Pi `AuthStorage.login('anthropic')`, 5-minute timeout (`LOGIN_TIMEOUT_MS`) | Handled inside Pi's `AuthStorage` | Pi OAuth file, key `anthropic` |
| ChatGPT subscription (Pi `openai-codex`) | `codex_oauth_login`, `_cancel`, `_disconnect`, `_status` (`src-tauri/src/commands/codex_oauth.rs`) | Sidecar, Pi `AuthStorage.login('openai-codex')` in `src-tauri/sidecar/engine/codex-oauth.mjs`, 5-minute timeout (`LOGIN_TIMEOUT_MS`) | Handled inside Pi's `AuthStorage` | Pi OAuth file, key `openai-codex` |
| OpenRouter | `credentials_openrouter_oauth` (`src-tauri/src/commands/openrouter_oauth.rs`) | Rust | Loopback listener on `127.0.0.1:<free port>`, 300 s timeout | Keychain, as a normal `openrouter` BYOK key |
| MCP servers | `src-tauri/src/commands/mcp_oauth.rs` | Sidecar MCP OAuth singleton | See [mcp-oauth-singleton-ownership.md](mcp-oauth-singleton-ownership.md) | `<vault>/.orion/mcp-oauth/<server>/` |

### Claude and ChatGPT subscriptions

The login, cancel and disconnect commands are fire-and-forget. Rust picks an idle chat host (`get_idle_chat_sidecar_id`) or the window-less `__system__` host, spawns it if needed, waits up to 30 s for readiness, and sends `AnthropicOauthLogin` / `CodexOauthLogin` (or the cancel and disconnect variants). The sidecar emits `anthropicOAuthLaunchBrowser { url }` / `codexOAuthLaunchBrowser { url }`; `src-tauri/src/sidecar/registry/routing.rs` opens the URL with `tauri-plugin-opener`, so the sidecar never starts a browser itself. Progress, completion and errors return as `anthropicOAuth*` / `codexOAuth*` events.

The status commands read the Pi OAuth file directly in Rust and return `{ connected, expires }`; `codex_oauth_status` adds `planType` (decoded from the access-token JWT claim `chatgpt_plan_type`) and `source` (`codex-cli` when `$CODEX_HOME/auth.json` exists, else `in-app`). They never return tokens. A missing or malformed file reads as disconnected.

These are subscription transports, separate from BYOK keys: they do not touch the keychain or `credential_source`, and they do not run the lifecycle transaction. Billing treatment of the `anthropic` and `openai-codex` providers is in [billing-pipeline-invariants.md](billing-pipeline-invariants.md).

### OpenRouter: PKCE to a BYOK key

`credentials_openrouter_oauth` runs the whole flow and awaits it:

1. Generate a 32-byte base64url verifier and its S256 challenge. The verifier stays on the stack; it is never written or logged.
2. Bind a listener on `127.0.0.1:0` before opening the browser, so the port is known.
3. Open `https://openrouter.ai/auth?callback_url=…&code_challenge=…&code_challenge_method=S256` with the opener plugin.
4. Accept connections until one carries `?code=` (others get 204), answer with a "you can close this tab" page, and drop the listener. After 300 s the command fails.
5. POST `{ code, code_verifier, code_challenge_method }` to `https://openrouter.ai/api/v1/auth/keys` (20 s timeout) and take `key` from the response.
6. Store it exactly as `credentials_set` does, through `execute_credential_mutation_with_compensation`, and return `{ success, maskedPreview }`.

## Changing this safely

- **New BYOK provider:** add the slug to `KNOWN_PROVIDERS`, add a `probe_for` row (a test fails if any known provider lacks one), and if Pi reads it from env, add it to `PI_PROVIDER_ENV`, to the key loop in `populate_sidecar_env_candidate` and to `SECRET_HOST_FIELDS`. A slug missing from `KNOWN_PROVIDERS` is rejected by every credential command; a slug missing from the env plumbing is stored but never reaches the engine.
- **New credential store a host reads:** add a class to `collect_credential_class_metadata`, and keep the value out of logs and IPC returns (return a masked preview or a boolean).
- **New mutation:** run it through `restart_for_credential_mutation_with_compensation_and_wait` with a snapshot and a compensation closure. A mutation outside the transaction leaves running hosts on the old value, because host env is fixed at birth.
- **Verify probes:** keep keys in headers and call `without_url()` on every `reqwest::Error` you format; a key in a URL leaks through the error text.
- **Worker URL:** the sign-in and link-device paths use URLs hardcoded in `src/lib/firebase/auth.ts`, `src/hooks/useAuth.ts` and `src/lib/auth/relink-device.ts`, not `ORION_PROXY_URL`; see [../development/local-setup.md](../development/local-setup.md).
- **Firebase web config:** the web API key and project ids appear in both `src/lib/firebase/config.ts` and the `/auth/page` HTML in `orion-worker/src/index.ts`. Change both together.

## Key files

| Path | Owns |
| --- | --- |
| `src-tauri/src/credentials/mod.rs` | Provider list, connector-kind validation, `mask_key`, `CredentialError` |
| `src-tauri/src/credentials/vault.rs` | Keychain service and account naming, reads and writes |
| `src-tauri/src/credentials/source.rs` | `credential_source` rows and connector markers |
| `src-tauri/src/credentials/audit.rs` | `credential_audit_log` |
| `src-tauri/src/commands/credentials.rs` | BYOK and connector commands, verify probes, mutation snapshots |
| `src-tauri/src/commands/auth.rs` | Firebase auth statics, `set_firebase_auth`, `clear_firebase_auth`, the lifecycle transaction and its events |
| `src-tauri/src/commands/anthropic_oauth.rs`, `codex_oauth.rs`, `openrouter_oauth.rs` | Provider OAuth commands |
| `src-tauri/src/commands/device.rs` | `get_device_id`, `reset_device_id` |
| `src-tauri/src/commands/bot.rs` | Bot token file writes |
| `src-tauri/src/sidecar/config.rs` | Credential snapshot, session fallback, device id cache, host env staging, credential class inventory |
| `src-tauri/sidecar/engine/anthropic-oauth.mjs`, `codex-oauth.mjs`, `codex-cli-import.mjs`, `pi-model-registry.mjs` | Pi OAuth logins and the shared Pi OAuth file path |
| `src-tauri/sidecar/engine/mcp-oauth/token-storage.mjs` | MCP OAuth token files |
| `src/lib/firebase/config.ts`, `src/lib/firebase/auth.ts` | Firebase init, popup and system-browser sign-in |
| `src/hooks/useAuth.ts` | `onIdTokenChanged` handler, Rust hand-off, device linking |
| `src/stores/authStore.ts` | Auth state, lifecycle bindings and receipts, sign-out and the clear fence |
| `src/lib/auth/relink-device.ts` | Retry of `/auth/link-device` |
| `src/lib/ipc/credentials.ts` | IPC wrappers and credential lifecycle event subscriptions |
| `orion-worker/src/index.ts` | `/auth/page`, `/auth/store-credential`, `/auth/poll`, `DELETE /auth/credential`, `/auth/link-device` |
| `orion-worker/src/auth.ts`, `orion-worker/src/firebaseAuth.ts` | Worker request identity and Firebase token verification |

## Related docs

- [child-process-environment.md](child-process-environment.md) — what each child process receives
- [cloudflare-secrets-pattern.md](cloudflare-secrets-pattern.md) — Worker secrets and the `/config` hand-out
- [mcp-oauth-singleton-ownership.md](mcp-oauth-singleton-ownership.md) — MCP OAuth ownership
- [outbound-data-flows.md](outbound-data-flows.md) — where data leaves the device
- [vault-path-model.md](vault-path-model.md) — how sign-in and sign-out move the active vault
- [sidecar-service-wiring-checklist.md](sidecar-service-wiring-checklist.md) — adding a host to the lifecycle
- [billing-pipeline-invariants.md](billing-pipeline-invariants.md) — BYOK and subscription billing skips
- [../development/local-setup.md](../development/local-setup.md) — dev signing for the keychain
