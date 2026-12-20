> Last verified against code: **2026-11-11**.

# Langfuse Tracing Architecture

Orion traces queries to Langfuse v5 (`@langfuse/client`, `@langfuse/otel`, `@langfuse/tracing` 5.0.1 in `src-tauri/sidecar/package.json`) over OpenTelemetry. All tracing is **manual**: the sidecar opens its own observations with `startActiveObservation` / `startObservation`. There is no auto-instrumentation (the OpenInference instrumentation for the former Claude Agent SDK runtime was removed in Spec 9). Every query runs in-process on Pi, so one OTEL provider in the sidecar exports every span.

## Enabling

Tracing is on when the sidecar starts with both `LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY` set (`observability/langfuse-init.mjs`). If initialization throws, tracing is disabled for the process and queries run untraced. A crash inside tracing during a query also falls back to an untraced run (`query/handler.mjs`).

Rust sets the env in `configure_sidecar_env()` (`src-tauri/src/sidecar/config.rs`), in this order:

1. **Worker `/config` `langfuse` block** (`ProxyConfigResponse.langfuse`): sets the public key, secret key and base URL, and defaults `LANGFUSE_MASK_LEVEL` to `full` and `LANGFUSE_MASK_CONTENT` to `true` unless those are set in the app's own environment.
2. **Otherwise, the app's local environment** (`.env` in development): forwards the two keys and the base URL, and defaults `LANGFUSE_MASK_LEVEL` to `none`.

`LANGFUSE_BASE_URL` defaults to `https://us.cloud.langfuse.com`.

The sidecar child is spawned with a cleared environment plus only the fields in the frozen host manifest (`SECRET_HOST_FIELDS` / `NONSECRET_HOST_FIELDS` in `config.rs`). `LANGFUSE_SAMPLE_RATE`, `LANGFUSE_FLUSH_BATCH_SIZE` and `LANGFUSE_FLUSH_INTERVAL_MS` are not in the manifest, so an app-spawned sidecar always uses the defaults: base sample rate 1.0 and flush every 10 traces / 30 s. Those variables only take effect when the sidecar runs outside the app, e.g. under the eval harness (`evals/langfuse/`). How Rust builds the host environment is in [env-var-forwarding.md](env-var-forwarding.md); what each child of the sidecar receives is in [child-process-environment.md](child-process-environment.md).

The chat sample rate is opt-in. Rust forwards `telemetry_opt_out` in the query preferences and sends `"true"` when the row is missing (`read_capability_preferences` in `src-tauri/src/commands/chat.rs`). Before each chat query, `query/query-profile-authority-ingress.mjs` sets the sample rate to the base rate only when the preferences carry `telemetry_opt_out === 'false'`; otherwise it sets the rate to 0. The rate gates only the `chat-query` root: while Langfuse is enabled, an unsampled turn still emits its generation and summary observations, and cron runs do not read the preference (see "What is traced").

## Pipeline

```
observability/langfuse-init.mjs (OTEL NodeTracerProvider + LangfuseSpanProcessor + mask + LangfuseClient)
  → observability/index.mjs (re-exports) → sdk-runner.mjs (deps assembly)
    → query/handler.mjs (sampling decision; root `chat-query` agent observation)
      → engine/pi-query-lifecycle.mjs (end-of-run summary span)
        → engine/pi-session.mjs (per-API-turn generation observations)
          → LangfuseSpanProcessor → Langfuse
```

## What is traced

| Entry point | Traced | Root |
|------|------|------|
| Chat queries (`query/handler.mjs`) | Yes, subject to the sample rate, which is 0 unless the user opted in (`shouldSampleTrace`; `options.forceTrace` always traces). An unsampled turn still passes `langfuseEnabled` and `startObservation` to the engine, so its `api-turn-{N}` generations and `pi-agent-*` summary span are still emitted, without a `chat-query` root | `chat-query` (sampled turns only) |
| Cron runs (`cron/executor.mjs`) | Yes, when `isLangfuseEnabled()` is true; not gated by `telemetry_opt_out` or the sample rate | None — generation and summary observations are emitted without a `chat-query` root |
| Subagent runs (`engine/pi-subagent-runner.mjs`) | No (`langfuseEnabled: false`) | — |
| Autopilot dispatch (`autopilot/dispatcher.mjs`) | No (`langfuseEnabled: false`) | — |
| CCW subqueries (`ccw/services/ccw-subquery.mjs`) | No (`langfuseEnabled: false`) | — |

## Observation Types

| Type | Name | Created in | Captures |
|------|------|------------|----------|
| `agent` | `chat-query` | `query/handler.mjs` | Root observation. Input query; output response (≤5000 chars) plus result metadata; userId, sessionId (conversation id), trace name `turn-{N}: {prompt prefix}`, tags (session type, intent, model, first turn, access mode, cron/bot markers); metadata with files touched, token usage, `costUsd`, `durationMs`, model switches |
| `generation` | `api-turn-{N}` | `engine/pi-session.mjs` | One per API turn: model, input/output token deltas, duration. `cacheCreationTokens` / `cacheReadTokens` are always 0 (Pi does not expose them) |
| `span` | `pi-agent-{provider}/{modelId}` | `engine/pi-query-lifecycle.mjs` | End-of-run summary (query ≤2000 chars, response ≤5000 chars) |
| `span` | `spawn-session` | `observability/langfuse-helpers.mjs` | Session spawns (`metadata.delegation: true`) |

No per-tool (`tool:{Name}`), `thinking`, or media-tool observations are emitted. `observability/spans.mjs` exports an `activeToolSpans` map that nothing populates, and `createMediaTracingHook` in `query/handler.mjs` has no caller.

## Masking (what is redacted)

Every observation passes through `maskProductionData` (`langfuse-init.mjs`) before export.

1. **Always, at every level (including `none`):** values under the keys `authorization`, `access_token`, `refresh_token`, `id_token`, `code`, `code_verifier`, `client_secret` (case-insensitive, at any depth) become `[REDACTED]`.
2. **Then, by level:**

| Level | Visible | Redacted |
|-------|---------|---------|
| `none` | Everything else | — |
| `light` | `SAFE_METADATA_KEYS` plus `LIGHT_SAFE_KEYS` (tool names, file paths, error messages, task ids, descriptions); numbers and booleans; short id-like strings | Conversation text (`query`, `response`, `prompt`, `text`, `content`) and any other string |
| `full` | `SAFE_METADATA_KEYS` only (model, ids, intent, turn number, token counts, cost, duration, file counts, tool names, error codes); numbers and booleans; short id-like strings | Everything else |

The level comes from `LANGFUSE_MASK_LEVEL`. If that is unset, `LANGFUSE_MASK_CONTENT=true` means `full`; anything else means `none`. Under the app, Rust always sets `LANGFUSE_MASK_LEVEL` (see "Enabling"), so Worker-supplied keys mean `full` and local keys mean `none` unless overridden.

## Feedback and datasets

Two sidecar commands use the `LangfuseClient` (routed in `sdk-runner.mjs`):

- `feedback` → `handleFeedback` (`observability/feedback.mjs`): creates a numeric `user-rating` score on a trace; emits `feedbackCreated` or `feedbackError`.
- `addToDataset` → `handleAddToDataset` (`observability/dataset.mjs`): creates a dataset item linked to a source trace/observation; emits `datasetItemCreated` or `datasetError`.

Both emit an error event when Langfuse is disabled. The eval harness that reads traces and datasets is documented in `evals/langfuse/README.md`.

## Key Files

| File | Role |
|------|------|
| `src-tauri/sidecar/observability/langfuse-init.mjs` | OTEL provider, span processor, masking, Langfuse client, sample rate and flush config |
| `src-tauri/sidecar/observability/langfuse-helpers.mjs` | Intent, turns, files, errors, usage, cost, sampling and flush helpers, API-turn tracker, spawn-session span |
| `src-tauri/sidecar/observability/feedback.mjs`, `dataset.mjs` | `feedback` and `addToDataset` command handlers |
| `src-tauri/sidecar/query/query-profile-authority-ingress.mjs` | Per-query sample rate from the `telemetry_opt_out` preference |
| `src-tauri/sidecar/query/handler.mjs` | Sampling decision, root trace, deps wiring |
| `src-tauri/sidecar/engine/pi-session.mjs` | Generation observations |
| `src-tauri/sidecar/engine/pi-query-lifecycle.mjs` | Summary span |
| `src-tauri/sidecar/cron/executor.mjs` | Cron tracing switch (`isLangfuseEnabled()`) |
| `src-tauri/src/sidecar/config.rs` | Env forwarding and mask-level defaults |

## Related docs

- [worker-overview.md](worker-overview.md) — the Worker `/config` route that hands out the Langfuse keys
- [cloudflare-secrets-pattern.md](cloudflare-secrets-pattern.md) — handed-out keys versus proxied keys
- [env-var-forwarding.md](env-var-forwarding.md) — how the keys reach the sidecar environment
- [outbound-data-flows.md](outbound-data-flows.md) — trace data among the other outbound flows
- [sidecar-overview.md](sidecar-overview.md) — the query lifecycle the observations wrap
