> Last verified against code: **2026-11-11**.

# Tool Suite Standard

The client contract for the `orion media` CLI. Paths below are relative to `src-tauri/sidecar/`.

## Architecture

The agent runs `orion media <type> <command>` through its Bash tool. `cli/commands/media.mjs` parses the flags and calls `runMediaCommand` in `cli/lib/media-runner.mjs`, which runs the client in process (no Python, no subprocess).

`runMediaCommand` reads credentials from the file named by `ORION_MEDIA_CREDS` (the per-query `orion-media-creds-{id}.json` that `query/build-query-context.mjs` writes with mode `0o600`; the Gemini key travels this way because `GEMINI_API_KEY` is stripped from Bash children): `proxyUrl`, `deviceId`, `firebaseUid`, and the user's Gemini key when `geminiByok` is set. It throws when the file or `proxyUrl` / `deviceId` is missing, for every media type. After a result with `success: true`, it reports usage to the Worker with `reportMediaUsageDirect` (skipped for BYOK Gemini generations, which never pass through the Orion proxy).

## Clients

| Media type | File | Class | Constructor | Transport |
| --- | --- | --- | --- | --- |
| `image` (default, or `--provider gemini` / `nano-banana` / `nano-banana-pro`) | `cli/lib/image-client.mjs` | `ImageClient` | `(proxyUrl, deviceId, { geminiApiKey })` | `@google/genai` with `baseUrl` `${proxyUrl}/gemini`; direct to Google when `geminiApiKey` is set (BYOK) |
| `video` (default, or `--provider veo`) | `cli/lib/video-client.mjs` | `VideoClient` | `(proxyUrl, deviceId, { geminiApiKey })` | Same as `ImageClient` |
| `image` with any other `--provider` | `cli/lib/muapi-image-client.mjs` | `MuapiImageClient extends MuapiBase` | `(proxyUrl, deviceId)` | Worker `${proxyUrl}/muapi`, submit then poll |
| `video` with any other `--provider` (`generate`, `animate`, `translate`) | `cli/lib/muapi-video-client.mjs` | `MuapiVideoClient extends MuapiBase` | `(proxyUrl, deviceId)` | Worker `/muapi` |
| `music` | `cli/lib/music-client.mjs` | `MusicClient extends MuapiBase` | `(proxyUrl, deviceId)` | Worker `/muapi` |
| `enhance` | `cli/lib/enhance-client.mjs` | `EnhanceClient extends MuapiBase` | `(proxyUrl, deviceId)` | Worker `/muapi` |
| `effects` | `cli/lib/effects-client.mjs` | `EffectsClient extends MuapiBase` | `(proxyUrl, deviceId)` | Worker `/muapi` |
| `avatar` | `cli/lib/avatar-client.mjs` | `AvatarClient extends MuapiBase` | `(proxyUrl, deviceId)` | Worker `/muapi` |
| `workflow` | `cli/lib/workflow-client.mjs` | `WorkflowClient` (standalone) | `(apiKey)` from `process.env.MUAPI_API_KEY` | Direct to `https://muapi.ai/api/workflow` |
| `agent` | `cli/lib/agent-client.mjs` | `AgentClient` (standalone) | `(apiKey)` from `process.env.MUAPI_API_KEY` | Direct to `https://muapi.ai/api/agents`, polling `https://api.muapi.ai/api/v1/predictions` |

`MuapiBase` (`cli/lib/muapi-base.mjs`) sends `deviceId` as `x-api-key`; the Worker swaps in the real muapi key. `WorkflowClient` and `AgentClient` bypass the Worker. Rust forwards `MUAPI_API_KEY` to the sidecar only when it is set in the Rust process environment (`src-tauri/src/sidecar/config.rs`, a dev fallback), so these two types need that variable to be present.

## Client requirements

These apply to `ImageClient`, `VideoClient` and the `MuapiBase` clients. `WorkflowClient` and `AgentClient` are outside the contract: they do not use `withRetry`, do not resolve output paths, and do not return a `success` field (so their calls are never usage-reported).

1. Never log or expose credentials. Keys and device ids stay in closures or private fields and never appear in return values, logs, metadata or errors.
2. Wrap API calls with `withRetry()` from `cli/lib/retry.mjs`.
3. Return objects shaped `{ success: boolean, ... }`. `runMediaCommand` only reports usage when `success` is true.
4. Save outputs under `resolveMediaOutputDir(subfolder)` from `cli/lib/output-resolver.mjs` (`{vaultRoot}/Resources/media/{subfolder}`) unless the caller passes `outputDir`.

## Batch methods

Only the two Gemini clients have batch methods:

- `ImageClient.generateImages(prompt, { count, delayBetween = 1.5, ... })`: `count` is clamped to 1-10. `media-runner.mjs` calls it for `orion media image generate --count N` with N > 1.
- `VideoClient.generateVideos(prompts, { delayBetween = 5.0, maxItems = 5, ... })`: `maxItems` is a default, not a hard cap. No `orion media` command calls it.

Both run sequentially with the delay between calls, continue on a failed item, and return `success` (at least one item succeeded), `results`, `errors`, `count_requested` and `count_generated`.

## Related docs

- [orion-cli.md](orion-cli.md#orion-media): the `orion media` command, its flags and its output envelope
- [child-process-environment.md](child-process-environment.md): what a Bash child receives, including `ORION_MEDIA_CREDS` and `MUAPI_API_KEY`
- [billing-pipeline-invariants.md](billing-pipeline-invariants.md): media usage reporting
- [worker-overview.md](worker-overview.md): the Worker `/gemini` and `/muapi` proxies
- [outbound-data-flows.md](outbound-data-flows.md): which media calls leave the device and where they go
