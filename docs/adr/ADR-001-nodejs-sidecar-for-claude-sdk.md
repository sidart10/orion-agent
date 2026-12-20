# ADR-001: Node.js Sidecar for Claude SDK

## Status

Accepted; amended by [ADR-008](ADR-008-pi-only-runtime.md) (2026-07-27). The
sidecar process and its stdin/stdout JSON-line protocol are unchanged; the
runtime inside the sidecar is Pi, and installed builds ship their own Node.js.

The sidecar no longer spawns the Claude Code CLI: the Claude Agent SDK was removed in Spec 9 (ADR-008),
and every query runs in-process on the Pi runtime. Claude models remain
available through Pi's `anthropic` (subscription OAuth) and `orion-anthropic`
(Credits/BYOK proxy) transports. The body below is the original decision
record; see "Post-decision corrections" at the end for what the code does now.

## Date

2026-02-14

## Context

Orion Butler is a Tauri 2.0 (Rust) desktop application, but the Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`; the former runtime, removed in Spec 9) is JavaScript-only. Rust cannot call the SDK directly. We need a way to bridge the Rust application shell with the JS SDK.

## Decision

Run the Claude Agent SDK (former runtime, removed in Spec 9) in a **Node.js sidecar process** (`src-tauri/sidecar/sdk-runner.mjs`, 273 LOC entry point) that communicates with Rust via a **stdin/stdout JSON-line protocol**.

The Rust side (`src-tauri/src/sidecar/manager.rs`, 844 LOC) spawns the Node process with `Command::new("node")`, pipes stdin/stdout, and routes events to the frontend via Tauri's event system. Commands flow in as JSON lines (`query`, `interrupt`, `cancel`, `rewind`, `ping`, etc.) and events flow out (`text`, `thinking`, `toolStart`, `toolComplete`, `complete`, `error`, `pong`, etc.).

The sidecar is modular: the entry point (`sdk-runner.mjs`) delegates to `query/handler.mjs` (707 LOC), `permissions/`, `observability/`, `composio/`, and `protocol/` modules.

## Consequences

### Positive
- Uses the official SDK as-is with no FFI bindings or WASM compilation
- Clean process isolation: SDK crashes do not take down the Rust app
- Sidecar can be restarted independently (`start()`/`stop()` on SidecarManager)

### Negative
- Requires Node.js 20+ on the user's machine (verified at startup via `verify_node_version()`)
- Additional ~100MB RAM overhead for the Node.js process
- JSON serialization overhead on every event (mitigated by streaming line-by-line)

### Neutral
- Two package.json files: root (Next.js frontend) and `src-tauri/sidecar/` (SDK runtime)

## Alternatives Considered

### Rust-native SDK
No official Rust SDK exists for the Claude Agent SDK (former runtime, removed in Spec 9). Building one would require reimplementing tool use, streaming, session management, and agent orchestration.

### WebAssembly compilation
The SDK relies on Node.js APIs (filesystem, child_process for tool execution) that are unavailable in WASM runtimes.

### Embedded V8 (Deno/QuickJS)
Would avoid the Node.js dependency but add complexity for npm package resolution and native module support that the SDK requires.

## References

- `src-tauri/sidecar/sdk-runner.mjs` -- Sidecar entry point
- `src-tauri/sidecar/query/handler.mjs` -- Query execution with SDK
- `src-tauri/src/sidecar/manager.rs` -- Rust process manager
- `src-tauri/src/sidecar/types.rs` -- SidecarCommand enum
- `src-tauri/src/sidecar/events.rs` -- SidecarEvent enum

## Post-decision corrections (verified 2026-11-11)

- "273 LOC entry point": `sdk-runner.mjs` is the protocol host plus boot initialisation, not a thin entry point. Size: `wc -l src-tauri/sidecar/sdk-runner.mjs`.
- "`manager.rs`, 844 LOC, spawns with `Command::new("node")`": `SidecarManager::start` takes the binary path from `SidecarManager::verify_node_version`, which calls `resolve_node_binary` in `src-tauri/src/sidecar/config.rs`. An installed build uses the bundled `node/bin/node` inside its resources root; only a development root falls back to a version-checked `node` on `PATH`. Size: `wc -l src-tauri/src/sidecar/manager.rs`.
- `manager.rs` as the process that serves chat: chat queries run in one sidecar host per conversation, spawned by `spawn_sidecar` in `src-tauri/src/sidecar/registry/lifecycle.rs` (called from `registry/mod.rs`); its stdout is read by `registry/routing.rs`. Cron and the bot spawn their own hosts (`cron_service.rs`, `bot_service.rs`). All of these resolve Node through `resolve_node_binary`.
- "Requires Node.js 20+ on the user's machine": installed builds ship Node (`"node/"` in `bundle.resources`, see `docs/architecture/tauri-resource-bundling.md`). The `major < 20` check in `resolve_node_binary` applies to the development fallback only. The repository pins Node 22 in `.nvmrc`.
- "`query/handler.mjs` (707 LOC) ... `composio/`": `query/handler.mjs` hosts `handleQueryInternal` and hands each query to `runPiEngine` (`query/run-pi-engine.mjs`). Size: `wc -l src-tauri/sidecar/query/handler.mjs`. There is no `composio/` module; list the current modules with `ls -d src-tauri/sidecar/*/`.
- References, "`query/handler.mjs` -- Query execution with SDK": queries run in-process on Pi. `routeModel` (`src-tauri/sidecar/engine/model-router.mjs`) delegates every model string to `resolvePiModelRoute` and always returns an `engine: 'pi'` descriptor.
- The command and event names in the Decision section still exist: `SidecarCommand` (`src-tauri/src/sidecar/types.rs`) and `SidecarEvent` (`src-tauri/src/sidecar/events.rs`) are the source of truth for the full sets.
