# Architecture Decision Records

This directory holds the Architecture Decision Records (ADRs) for Orion Butler. The full documentation map is [docs/index.md](../index.md).

## Index

Status and decision are read from each record. The Status line in the record is authoritative; this table summarises it.

| ADR | Title | Status | Date | Decision |
|-----|-------|--------|------|----------|
| [ADR-001](./ADR-001-nodejs-sidecar-for-claude-sdk.md) | Node.js Sidecar for Claude SDK | Accepted; amended by ADR-008 (sidecar and protocol unchanged, runtime is Pi) | 2026-02-14 | Run the agent runtime (originally the former Claude Agent SDK, removed in Spec 9) in a Node.js sidecar that talks to Rust over a stdin/stdout JSON-line protocol. |
| [ADR-002](./ADR-002-xstate-v5-for-streaming-state.md) | XState v5 for Streaming State | Accepted | 2026-02-14 | Use XState v5 for the chat streaming state machine (`src/machines/streaming/machine.ts`). |
| [ADR-003](./ADR-003-tiered-session-storage.md) | Tiered Session Storage (Hot/Warm/Cold) | Accepted; partly reverted (memory watchdog removed 2026-03-26) | 2026-02-14 | Keep sessions in three tiers (in-memory, localStorage, SQLite) with automatic demotion. |
| [ADR-004](./ADR-004-isolated-claude-configuration.md) | Isolated `.claude/` Configuration | Superseded 2026-07-27 (Spec 9, ADR-008); the isolation goal stands, the mechanism is Pi's hermetic loader ([orion-isolation-architecture.md](../architecture/orion-isolation-architecture.md)) | 2026-02-14 | Load only project-scoped configuration and never fall back to the user's global `~/.claude/`. |
| [ADR-005](./ADR-005-sqlite-for-local-database.md) | SQLite for Local Database | Accepted; amended (per-profile database, the sidecar as a third access path through `node:sqlite`, a sync layer) | 2026-02-14 | Use SQLite as the local database, through `@tauri-apps/plugin-sql` in the frontend and `rusqlite` in Rust. |
| [ADR-006](./ADR-006-tauri-2-over-electron.md) | Tauri 2.0 over Electron | Accepted | 2026-02-14 | Use Tauri 2 with a Rust backend as the desktop shell, with capability-scoped filesystem access. |
| [ADR-007](./ADR-007-custom-canvas-renderer.md) | Custom Canvas Renderer over tldraw | Superseded 2026-07-17 by ADR-010 (PR #487) | 2026-02-14 | Build a custom widget renderer instead of a third-party canvas library. |
| [ADR-008](./ADR-008-pi-only-runtime.md) | Pi as the Only Agent Runtime | Accepted; amends ADR-001, supersedes the mechanism of ADR-004 | 2026-07-27 | Pi is the only agent runtime; Claude models stay available through the `anthropic` and `orion-anthropic` Pi transports. |
| [ADR-009](./ADR-009-orion-owned-permissions-and-sandbox.md) | Orion-owned permissions and sandbox | Accepted (retroactive, written 2026-11-11); later phases of #587 not yet implemented | Decided 2026-08-08 | Containment and permission decisions are Orion code in the sidecar and Rust, not a property of the agent SDK. |
| [ADR-010](./ADR-010-sandboxed-html-artifact-canvas.md) | Sandboxed HTML artifacts in the canvas | Accepted (retroactive, written 2026-11-11); supersedes ADR-007 | 2026-07-17 | The agent writes HTML through the `canvas` tool and the canvas renders it in a sandboxed iframe. |

## Conventions

These are the conventions the existing records follow.

- **File name:** `ADR-NNN-short-slug.md`, with a three-digit number. Numbers are not reused and files are not renamed, because code comments and other docs cite them by path.
- **Title line:** `# ADR-NNN: Title`. A superseded record adds `(Superseded)` to its title (ADR-004, ADR-007).
- **Sections:** `## Status`, `## Date`, `## Context`, `## Decision` and `## Consequences`, in that order, with Consequences usually split into Positive, Negative and Neutral. ADR-001 to ADR-007 also carry `## Alternatives Considered` and `## References`; ADR-008 has neither.
- **Status line:** says whether the decision is Accepted, amended, partly reverted or superseded, and names the record or change that did it.
- **Changes after the decision:** the body of ADR-001 to ADR-008 is kept as written. A dated `## Post-decision corrections (verified YYYY-MM-DD)` section at the end lists each statement that no longer holds and what the code does now.
- **Retroactive records:** ADR-009 and ADR-010 were written on 2026-11-11, after the decision was made, and say so in their Status. They carry an Alternatives considered section but no References or Post-decision corrections section, and add `## Changing this safely`, `## Key files` and `## Related docs`. ADR-009 also has `## Not yet implemented`.
- Work items, plans and research live in GitHub Issues, not here (see [../agents/issue-tracker.md](../agents/issue-tracker.md)).
