> Last verified against code: **2026-11-11**.

# Outbound data flows

This is the inventory of network destinations the desktop app (webview and Rust), the Node sidecar and the Cloudflare Worker send data to: what is sent, when, under which setting, through which code path, and whether it goes direct or through the Worker. Read it before adding a provider, a telemetry client or a new Worker route, and before reviewing privacy text. Credential storage is in [credentials-and-auth.md](credentials-and-auth.md), credit metering in [credits-and-tiers.md](credits-and-tiers.md) and [billing-pipeline-invariants.md](billing-pipeline-invariants.md), the webview CSP in [tauri-security-configuration.md](tauri-security-configuration.md), the published legal text in [../development/legal-text-and-consent.md](../development/legal-text-and-consent.md), and tool-call permissions in [sdk-sandbox-and-permissions.md](sdk-sandbox-and-permissions.md).

## The Worker and the device identity

Most traffic is addressed to the Worker. Its base URL is `ORION_PROXY_URL`, defaulting to `https://your-proxy.example.com` (`DEFAULT_PROXY_URL` in `src-tauri/src/sidecar/config.rs`, `DEFAULT_WORKER_URL` in `src-tauri/src/commands/billing.rs`). Several webview modules hard-code the same URL instead of reading the variable. List every site:

```bash
rg -n "your-proxy.example.com" src src-tauri/src src-tauri/sidecar -g '!*test*' -g '!*spec*'
```

Worker calls made on the device's behalf carry the device identity (the update check, the `/auth/page` browser flow and the legal pages are plain requests without it): a UUID kept in `device_id.txt` in the app data directory (`get_or_create_device_id` in `config.rs`). It travels as `Authorization: Bearer <device_id>`, as `X-Orion-Device-ID`, or as the provider API-key header (`x-goog-api-key`, `x-api-key`) that the Worker swaps for a pooled key. Sign-in binds the device ID to the Firebase account on the Worker (see Identity and billing).

`get_sdk_auth_config` (`config.rs`) decides the mode at each spawn and launch check:

| Mode | Condition | Effect on outbound traffic |
|------|-----------|----------------------------|
| Anthropic BYOK | Anthropic's `credential_source` is `byok`, the keychain holds its key, and Anthropic is not in the session-fallback set (`resolve_credential_snapshot`) | `DirectApi`. No `/config` fetch, so no pooled keys, Worker-supplied Langfuse keys or Worker Sentry DSN. Feedback and `check_app_config` return early |
| Proxy | `ORION_PROXY_URL` set, or no `ANTHROPIC_API_KEY` in the environment (then `DEFAULT_PROXY_URL`) | The default; sign-in is not part of the check. `/config` is fetched at every host spawn |
| Direct (development) | `ANTHROPIC_API_KEY` set in the app's environment and `ORION_PROXY_URL` unset | Same as BYOK for the Worker paths |

## Startup: what the app receives from `/config`

`fetch_proxy_config` (`config.rs`) sends `GET {proxy}/config` with only the device ID. It runs at every host spawn in Proxy mode (`manager.rs`, `registry/lifecycle.rs`, `cron_service.rs`, `bot_service.rs`). `check_app_config` (`src-tauri/src/commands/config.rs`) and `fetch_sentry_dsn_sync` (`src-tauri/src/lib.rs`) send the same request at launch. The Worker handler (`app.get('/config')` in `orion-worker/src/index.ts`) returns, when the matching Worker secrets are set:

- the Langfuse public key, secret key and base URL;
- the Sentry DSN;
- Exa and Firecrawl API keys;
- `piProviderKeys`: pooled keys for openai, groq, xai, openrouter, mistral, cerebras, deepseek, minimax, zai, gemini, and the Vercel AI Gateway and Azure fields, minus those KV `pi_key_handout_v1` withholds;
- `piProxyProviders` from KV `pi_proxy_v1` (optionally limited to the uids in KV `pi_proxy_canary`);
- the kill switch, minimum version and model catalog.

`populate_sidecar_env_candidate` (`config.rs`) stages these values in the sidecar's environment. The sidecar process is started with a cleared environment plus only the names in `SECRET_HOST_FIELDS`, `NONSECRET_HOST_FIELDS` and the `ORION_CONNECTOR_*` connector keys (`is_manifest_host_field`), so any other variable never reaches it. The pooled keys live in the sidecar's memory; this is why model and web-search traffic below can go straight to a provider with a key the user never supplied.

## Model traffic

Every query runs on Pi in the sidecar. A model request carries what Pi builds for the turn: the system prompt, the conversation messages and the tool definitions and results. The destination depends on the provider and the credential source.

| Route | Selected when | Destination | Credential sent | Via Worker |
|-------|---------------|-------------|-----------------|------------|
| `orion-anthropic`, Credits | Proxy mode; bare `claude-*` id | Worker `POST /v1/messages`, then `https://api.anthropic.com/v1/messages` (`orion-worker/src/proxy.ts`) | Device ID as `ANTHROPIC_AUTH_TOKEN`; the Worker adds its Anthropic key | Yes |
| `orion-anthropic`, BYOK | Anthropic key in the keychain | `https://api.anthropic.com` (`registerOrionAnthropicProvider` in `engine/pi-model-registry.mjs`) | The user's key. `ANTHROPIC_BASE_URL` and `ANTHROPIC_AUTH_TOKEN` are removed from the child env | No |
| `anthropic` | Claude subscription OAuth (`engine/anthropic-oauth.mjs`) | Pi's built-in Anthropic endpoint | The user's OAuth token, stored on the device | No |
| `openai-codex` | ChatGPT subscription OAuth (`engine/codex-oauth.mjs`) | Pi's built-in endpoint for that provider | The user's OAuth token | No |
| Pooled Pi provider, direct | Provider key came from `piProviderKeys` and the provider is not in `ORION_PI_PROXY_PROVIDERS` | The provider's default endpoint in the pi-ai catalog | The pooled key | No |
| Pooled Pi provider, proxied | Provider is in `ORION_PI_PROXY_PROVIDERS` and not BYOK (`isPiProviderProxied` in `engine/pi-proxy-config.mjs`) | Worker `POST /pi/<provider>/...`, then the upstream origin in `PI_PROXY_PROVIDERS` (`orion-worker/src/piProxy.ts`) | Device ID; the Worker adds the pooled key | Yes |
| BYOK Pi provider | Provider is in `ORION_PI_BYOK` | The provider's endpoint | The user's key from the keychain | No, never proxied |
| `ollama` | `OLLAMA_ENABLED` | `OLLAMA_BASE_URL` (default `http://localhost:11434/v1`, `DEFAULT_OLLAMA_URL` in `pi-model-registry.mjs`) | None | No, local |

`ORION_PI_PROXY_PROVIDERS` is staged from `/config` when a sidecar host is spawned, so a `pi_proxy_v1` change reaches a host only at its next spawn. The registered provider set is `PI_PROVIDERS` in `src-tauri/sidecar/config/constants.mjs`; the pooled set is `PROVIDER_PROXY_BASE_PATHS` in `pi-proxy-config.mjs`, which must match `PI_PROXY_PROVIDERS` in `piProxy.ts`.

### Usage reports

After a turn on a pooled, client-metered provider, `reportPiUsage` (`src-tauri/sidecar/usage-reporter.mjs`) posts to Worker `/usage/report`: device ID, Firebase uid, model, provider, input and output token counts, cost and a request ID. No message content is in the payload. It is skipped for `anthropic`, `openai-codex`, `orion-anthropic`, BYOK providers and Worker-proxied providers (those are metered server-side). The reporter is disabled when `ANTHROPIC_BASE_URL` is unset or equals `https://api.anthropic.com` (`initUsageReporter`).

`checkBalanceWarning` (`query/handler.mjs`) and `assertPiBillingGate` (`query/pi-billing-gate.mjs`) call Worker `/billing/balance-warning` and `/pi/gate` with the device ID, but both read `ORION_DEVICE_ID`. That name is not in the host field lists, so in an app-spawned sidecar both return before sending anything.

## Media generation

Media tools run as CLI commands (`src-tauri/sidecar/cli/lib/media-runner.mjs`) that get the proxy URL and device ID from a mode-0600 credentials file.

| Feature | Destination | What is sent | Via Worker |
|---------|-------------|--------------|------------|
| Gemini image and Veo video (`image-client.mjs`, `video-client.mjs`) | Worker `/gemini/*`, then `https://generativelanguage.googleapis.com` (`orion-worker/src/geminiProxy.ts`) | Prompt, source images inline as base64, operation polling, file download | Yes |
| Same, Gemini BYOK | Google directly through `@google/genai` with the user's key | Same | No |
| MuAPI image, video, music, effects, avatar and enhance models (clients built on `muapi-base.mjs`) | Worker `/muapi/*`, then `https://api.muapi.ai` (`orion-worker/src/muapiProxy.ts`) | Prompt and parameters; a local input file is uploaded to MuAPI hosted storage (`_resolveInput`, `upload_file`) | Yes |
| MuAPI workflow and agent commands (`workflow-client.mjs`, `agent-client.mjs`) | `https://muapi.ai/api/workflow`, `https://muapi.ai/api/agents` and `https://api.muapi.ai/api/v1/predictions`, directly | Prompt and parameters | No. Runs only when `MUAPI_API_KEY` is in the app's environment (`runMediaCommand` throws otherwise) |
| Media usage | Worker `/usage/report` (`reportMediaUsageDirect`) | Device ID, uid, model, media type and count, duration | Yes. Skipped for BYOK Gemini |

The Worker accepts only the method and path shapes in `isAllowedGeminiPath` and `isAllowedMuapiPath` (`orion-worker/src/proxyAllowlist.ts`).

## Memory UI calls from the webview

Two Explore features call the Worker Gemini proxy directly from the webview with `x-goog-api-key: <device_id>`. No setting gates them.

| Feature | Trigger | What is sent | Code |
|---------|---------|--------------|------|
| Neighborhood prose | Pointer rests 300 ms on any `span[data-entity-id]` (`GlobalSurroundingPopoverHost`, mounted in `AppShell`), on a cache miss | Focus entity name and kind, 1- and 2-hop edges, and the text of the neighborhood's memory chunks, to `gemini-2.5-flash` | `src/lib/memory/neighborhoodProse.ts` |
| Ask the Archive | User submits a question on the `/ask` page | The question and up to 20 retrieved chunk snippets | `src/lib/memory/askArchive.ts` |

Both go to `{worker}/gemini/v1beta/models/<model>:generateContent`, then to Google.

## Web search

`buildNeutralMcpCatalog` (`query/neutral-mcp-catalog.mjs`) spawns the `exa-mcp-server` and `firecrawl-mcp` packages as stdio MCP servers when `web_search_enabled` is not `disabled` and `EXA_API_KEY` / `FIRECRAWL_API_KEY` is set. The preference defaults to `enabled` (`read_capability_preferences` in `src-tauri/src/commands/chat.rs`). The keys come from `/config` or the app's environment, and the packages call their vendors directly with the queries and URLs the agent passes. Cron (`cron/executor.mjs`) and autopilot (`autopilot/dispatcher.mjs`) build the catalog with `sessionType: "cron"` and no preferences, which `buildNeutralMcpCatalog` treats as web search disabled. Bot queries (`buildBotQueryCommand` in `bot/bot-service.mjs`) carry no `sessionType` and no preferences, so `web_search_enabled` is undefined, the not-cron branch applies, and they connect both servers whenever the keys are present, whatever the Settings value. Chat queries follow the Settings value (see [builtin-mcp-servers.md](builtin-mcp-servers.md)).

## Messaging bots

| Flow | Destination | What is sent | Gate |
|------|-------------|--------------|------|
| Telegram bot (`bot/telegram-bot.mjs`, grammY) | Telegram Bot API; incoming attachments are downloaded from `https://api.telegram.org/file/bot<token>/...` into the vault | Agent replies, and local media files uploaded with `replyWithPhoto`, `replyWithVideo` or `replyWithDocument` | Starts only for a platform whose token-store entry is enabled and has a token (`bot/bot-service.mjs`); Rust writes the store (`bot_configure_platform`) |
| Discord bot (`bot/discord-bot.mjs`, discord.js) | Discord gateway and REST API | Agent replies, and local media files as `AttachmentBuilder` attachments | Same |

Both bots upload every existing file whose absolute path, ending in an image, video or PDF extension, appears in the agent's final reply (`extractMediaPaths` in each bot module); there is no check that the path lies inside the vault. Full bot flow, pairing and outbound media rules: [bot-service.md](bot-service.md).

## Identity and billing

| Flow | Destination | What is sent | Code |
|------|-------------|--------------|------|
| Google sign-in | Firebase Auth (project in `src/lib/firebase/config.ts`) | Google credential; Firebase returns the ID token | `signInWithGoogle` in `src/lib/firebase/auth.ts` |
| System-browser fallback | Worker `/auth/page` (opened in the browser), then `/auth/poll` | A random state value; the Worker holds the Google ID token in D1 `desktop_auth_credentials` until polled, then nulls it | `signInViaSystemBrowser` |
| Device linking | Worker `POST /auth/link-device` | Firebase ID token and device ID. The Worker upserts `device_users` (device ID, uid, email) and provisions the free tier | `useAuth.ts`; handler in `orion-worker/src/index.ts` |
| Token verification | Google JWKS (`www.googleapis.com`) | Worker-side fetch of signing keys | `orion-worker/src/firebaseAuth.ts` |
| Billing reads and checkout | Worker `/subscription/status`, `/usage/*`, `/billing/*`, `/stripe/checkout`, `/stripe/portal` | Device ID | `src-tauri/src/commands/billing.rs` |
| Stripe | Stripe API, from the Worker only | Customer email and `firebase_uid` metadata, checkout and portal sessions, auto-reload payment intents with a receipt email | `orion-worker/src/billing.ts`, `autoReload.ts` |

The Worker persists usage and account rows in D1. List the tables the migrations create with `rg -n "CREATE TABLE" orion-worker/migrations`; `desktop_auth_credentials` is created at runtime by `ensureDesktopAuthCredentialTable`. The only scheduled job is `reconcileBalances` (`scheduled` in `orion-worker/src/index.ts`).

## Telemetry and bug reports

The `telemetry_opt_out` preference is opt-in: a missing row means opted out (`get_telemetry_opt_out` in `src-tauri/src/commands/sentry.rs`; default `"true"` in `read_capability_preferences`). The toggle is Settings → Privacy & Data (`src/components/settings/PrivacyDataSection.tsx`), which writes `'false'` to opt in. Each client has its own gate:

| Client | Destination | Gate | What is sent |
|--------|-------------|------|--------------|
| Webview Sentry (`src/lib/sentry.ts`) | DSN from `/config` or `SENTRY_DSN` | `initSentry` returns early unless `get_telemetry_opt_out` is false. Opting in starts it at once; opting out applies after restart | Exceptions from error boundaries and streaming errors, breadcrumbs, release tag, and the Firebase uid via `setSentryUser`. `beforeSend` replaces the home-directory prefix of stack-frame file names with `~` |
| Native Sentry (`run` in `src-tauri/src/lib.rs`) | Same DSN | Only `ORION_TELEMETRY_OPT_OUT` (`1` or `true`). The preference is not read | Native crash minidumps (`tauri_plugin_sentry::minidump`) and `capture_message` warnings: embedding unavailable, DB init deferred, sidecar parse error |
| Sidecar Sentry (`sdk-runner.mjs`) | `SENTRY_DSN` | Needs `SENTRY_DSN` in the sidecar env, which is not in the host field lists, so it does not start in an app-spawned sidecar | Same `beforeSend` path rewrite |
| Worker Sentry (Toucan middleware in `orion-worker/src/index.ts`) | Worker `SENTRY_DSN` secret | Set on the Worker | Exceptions that propagate out of `await next()` in the middleware, with request data limited to the `user-agent` and `content-type` headers and all query parameters (`allowedSearchParams: /(.*)/`); other headers, including `Authorization`, are not captured. `app.onError` also handles route errors, so which exceptions reach the middleware depends on Hono's dispatch |
| Langfuse (`src-tauri/sidecar/observability/`) | `LANGFUSE_BASE_URL`, default `https://us.cloud.langfuse.com` | Chat: sample rate is 0 unless the query's `telemetry_opt_out` is `'false'` (`query/query-profile-authority-ingress.mjs`). Cron: `isLangfuseEnabled()` only, which is true whenever both keys are present (`cron/executor.mjs`) | Observations described in [langfuse-tracing-architecture.md](langfuse-tracing-architecture.md); mask level defaults to `full` for Worker-supplied keys and `none` for local keys; `LANGFUSE_MASK_LEVEL` in the app's environment overrides both (`populate_sidecar_env_candidate` in `config.rs`) |

When a chat turn is not sampled, `handleQuery` (`query/handler.mjs`) still passes `langfuseEnabled` and `startObservation` to `handleQueryInternal`, and `engine/pi-query-lifecycle.mjs` emits its `pi-agent-{provider}/{modelId}` summary span whenever both are set.

Bug reports go `submit_bug_report` (`src-tauri/src/commands/feedback.rs`) → Worker `POST /feedback` → the `DISCORD_BUG_WEBHOOK` Discord webhook. The app (`src/components/modals/BugReportModal.tsx`) sends the category, the description and optional metadata: app version, `navigator.userAgent` as OS, `navigator.platform`, uid, active session ID, and the last five error breadcrumbs from the webview Sentry scope. The Worker forwards to Discord the category, the description cut to 2000 characters with `@everyone`, `@here` and user mentions defused, the app version, OS and platform strings, the first 16 characters of the uid, the first 32 of the session ID, and up to five recent errors of 100 characters each. `submit_bug_report` returns an error outside Proxy mode.

## Updates, downloads and supply-chain checks

| Flow | Destination | What is sent | Code |
|------|-------------|--------------|------|
| Update check | `https://your-proxy.example.com/update/latest.json` (`plugins.updater.endpoints` in `src-tauri/tauri.conf.json`); the Worker fetches the release from the GitHub API with its `GITHUB_TOKEN` | A plain GET. One automatic check 5000 ms after `UpdateProvider` mounts, plus manual checks | `src/components/providers/UpdateProvider.tsx`; Worker `app.get('/update/latest.json')` |
| Update download | Worker `/update/download/:asset`, streamed from GitHub | A plain GET; `validatePlatformEntry` rejects a manifest whose download URL has any other prefix | Same |
| OSV malware check | `https://api.osv.dev/v1/query`. `OSV_ENDPOINT` overrides it and `ORION_OSV_DISABLED=1` skips it; both names are read by the Rust and sidecar checks, but neither is in the sidecar host field lists, so in an app-spawned sidecar only the default applies | Package name, ecosystem and version only | `checkPackageForMalware` before an `npx`/`uvx` MCP launch (`engine/external-mcp-manager.mjs`); `osv_preflight` before a catalog CLI install (`commands/cli_tools.rs`) |
| Plugin marketplace | `https://github.com/<repo>.git` for each entry in the shipped `known_marketplaces.json` | `git clone --depth 1` or `git pull` | `src-tauri/sidecar/plugins/marketplace-sync.mjs`; plugin installs clone in `plugin-registry.mjs` |
| CLI tool installs | GitHub release API, `astral.sh` (uv installer), the npm registry | Release and package lookups and downloads | `src-tauri/src/commands/cli_tools.rs` |
| Embedding model | fastembed's model source, on first use | A model download (Multilingual-E5-Small); Orion passes it no user content | `LocalProvider::new` in `src-tauri/src/memory/embeddings.rs` |
| BYOK key check | The provider's model-list endpoint in `probe_for` | The key in a header | `credentials_verify` in `src-tauri/src/commands/credentials.rs` |
| OpenRouter OAuth | `https://openrouter.ai/auth`, then `/api/v1/auth/keys` | PKCE code exchange | `src-tauri/src/commands/openrouter_oauth.rs` |
| Shopify companion skills | `https://raw.githubusercontent.com/Shopify/Shopify-AI-Toolkit` at the pinned `VENDORED_SKILL_REF` | Plain GETs for the skill files of a slug in the `VENDORED_SKILLS` allowlist | `src-tauri/sidecar/plugins/companion-skill-installer.mjs` (run by the Rust `install_companion_skill` command) |
| Design-system import | The URL given to `orion design import`, or the GitHub API and `raw.githubusercontent.com` for a `github:owner/repo` spec | Plain GETs for HTML and CSS | `resolveGithubCss` and the URL resolver in `src-tauri/sidecar/cli/commands/design.mjs` |
| Canvas embed lookup | `https://cdn.syndication.twimg.com/tweet-result` for a tweet ID, or the page URL for an OpenGraph lookup | The tweet ID or the URL the agent passes | The embed tool in `src-tauri/sidecar/canvas/canvas-tools.mjs` |

## Webview resources, tool traffic and sync

- **Webview loads.** The CSP allows `connect-src https://*`, `img-src https://*` and `media-src https://*`, and frames from `www.youtube.com` and `www.youtube-nocookie.com` (`src-tauri/tauri.conf.json`), so any remote image or media in rendered content is fetched from its host. HTML canvas artifacts load scripts from `unpkg.com` and `cdn.tailwindcss.com` and fonts from Google Fonts (`src/lib/canvas/html-artifact-template.ts`). Details: [tauri-security-configuration.md](tauri-security-configuration.md).
- **Agent tool traffic.** Bash, the browser tool and user-configured MCP servers reach whatever hosts a task needs, under the access mode and rules in [sdk-sandbox-and-permissions.md](sdk-sandbox-and-permissions.md). The CCW delegation path (`ccw/cli/executor.mjs`) spawns the external CLI the user has installed (Gemini, Codex, Claude, Qwen, OpenCode); that CLI sends the delegated prompt to its own vendor with the user's own login. MCP OAuth tokens are kept on the device in `{vault}/.orion/mcp-oauth/<server>/` (`engine/mcp-oauth/token-storage.mjs`); see [mcp-oauth-singleton-ownership.md](mcp-oauth-singleton-ownership.md).
- **Desktop-mobile sync.** `SyncManager` is built with `ORION_SERVER_URL`, default `http://localhost:3005` (`AppState::new` in `src-tauri/src/state.rs`). Nothing in the repository sets another value. Only the pairing HTTP calls are reachable: `POST /v1/auth/request` (sent twice, to start and to complete pairing) and `GET /v1/auth/request/status` (`PairingSession` in `src-tauri/src/sync/auth.rs`). `register_machine` (`POST /v1/machines`) has no caller and the Socket.IO client is never connected. Details: [desktop-mobile-sync.md](desktop-mobile-sync.md).

## The Worker's own upstreams

| Upstream | Route or caller |
|----------|-----------------|
| `api.anthropic.com` | `POST /v1/messages` (`proxy.ts`) |
| The origins in `PI_PROXY_PROVIDERS` | `POST /pi/:provider/*` (`piProxy.ts`) |
| `generativelanguage.googleapis.com` | `/gemini/*` (`geminiProxy.ts`) |
| `api.muapi.ai` | `/muapi/*` (`muapiProxy.ts`) |
| Stripe | `/stripe/*`, `/billing/*`, auto-reload (`billing.ts`, `autoReload.ts`) |
| Discord webhook | `/feedback` |
| `api.github.com` | `/update/*` |
| Google JWKS | Firebase token verification (`firebaseAuth.ts`) |
| Sentry | Toucan middleware, when `SENTRY_DSN` is set |

## What code keeps off the network

- **Remote embeddings.** `src-tauri/src/memory/embeddings_cloud.rs` is a typed-unavailable shim: `CloudProvider` and `GeminiMultimodalProvider` fail before reading their payload, and `remote_embedding_audit_snapshot` reports zero remote calls. Embeddings are computed locally.
- **BYOK keys.** An Anthropic BYOK key goes to Anthropic only; the Worker pair is removed from the child env. A BYOK Pi provider is never routed to `/pi/<provider>`, and its usage is not reported. A BYOK Gemini key sends media straight to Google.
- **OAuth secrets in traces.** The Langfuse mask callback redacts any value whose key is `authorization`, `access_token`, `refresh_token`, `id_token`, `code`, `code_verifier` or `client_secret` (`ALWAYS_SCRUB_KEYS` in `observability/langfuse-init.mjs`), at every mask level. It matches key names only; a secret under another key is masked only by the level-based redaction.
- **Device ID in Worker errors.** The Worker Sentry middleware does not capture the `Authorization` header.

## Changing an outbound flow safely

1. Pooled keys stay on the Worker. Add a Worker route that injects the key ([cloudflare-secrets-pattern.md](cloudflare-secrets-pattern.md)) and bill it ([billing-pipeline-invariants.md](billing-pipeline-invariants.md)). A key returned by `/config` ships to every client and has to be rotated to withdraw it.
2. A new sidecar env value must be added to `SECRET_HOST_FIELDS` or `NONSECRET_HOST_FIELDS` in `config.rs`. Staging a name outside the lists fails the spawn ("not in frozen manifest"); a name the sidecar reads but Rust never stages is simply absent, and the feature that reads it stays silent, as with `ORION_DEVICE_ID` and `SENTRY_DSN` today.
3. Gate every new telemetry path on `telemetry_opt_out === 'false'`, including background entry points (cron, bots), not only the chat path.
4. A new webview fetch to a third party is allowed by `connect-src https://*`, so the CSP will not catch it. Route it through the Worker or the sidecar.
5. Add a row to this doc and tell the owner, so the privacy text can be reviewed.

## Key files

| Path | Owns |
|------|------|
| `src-tauri/src/sidecar/config.rs` | Auth mode, `/config` fetch, sidecar env staging, host field lists, device ID |
| `src-tauri/sidecar/engine/pi-proxy-config.mjs` | Direct versus Worker-proxied routing for pooled Pi providers |
| `src-tauri/sidecar/engine/pi-model-registry.mjs` | `orion-anthropic` Credits and BYOK transports |
| `src-tauri/sidecar/usage-reporter.mjs` | Usage reports to the Worker |
| `src-tauri/sidecar/cli/lib/` | Media clients |
| `src-tauri/sidecar/query/neutral-mcp-catalog.mjs` | Exa and Firecrawl servers |
| `src-tauri/sidecar/observability/`, `query/query-profile-authority-ingress.mjs` | Langfuse client and its chat-path gate |
| `src/lib/sentry.ts`, `src-tauri/src/commands/sentry.rs`, `src-tauri/src/lib.rs` | Sentry clients and the opt-out reader |
| `src/lib/memory/neighborhoodProse.ts`, `askArchive.ts` | Webview calls to the Worker Gemini proxy |
| `src/lib/firebase/auth.ts`, `src/hooks/useAuth.ts` | Sign-in and device linking |
| `src-tauri/src/commands/feedback.rs` | Bug reports |
| `src-tauri/src/commands/osv.rs`, `src-tauri/sidecar/engine/osv-malware-check.mjs` | OSV checks |
| `src-tauri/sidecar/plugins/marketplace-sync.mjs` | Marketplace clones |
| `orion-worker/src/index.ts` | Worker routes, `/config`, `/feedback`, Sentry middleware |
| `orion-worker/src/proxy.ts`, `piProxy.ts`, `geminiProxy.ts`, `muapiProxy.ts`, `proxyAllowlist.ts` | Worker upstream proxies |
| `src-tauri/tauri.conf.json` | CSP and updater endpoint |

## Related docs

- [credentials-and-auth.md](credentials-and-auth.md) — where the credentials used by these flows are stored
- [cloudflare-secrets-pattern.md](cloudflare-secrets-pattern.md) — Worker secrets and the `/config` hand-out
- [billing-pipeline-invariants.md](billing-pipeline-invariants.md) — how pooled-key traffic is metered
- [langfuse-tracing-architecture.md](langfuse-tracing-architecture.md) — what a trace contains
- [worker-overview.md](worker-overview.md) — the Worker routes these flows call
- [tauri-security-configuration.md](tauri-security-configuration.md) — the webview CSP
- [child-process-environment.md](child-process-environment.md) — which variables reach each process
- [../development/legal-text-and-consent.md](../development/legal-text-and-consent.md) — the telemetry toggle and the published privacy text
