# ADR-002: XState v5 for Streaming State

## Status

Accepted

## Date

2026-02-14

## Context

Chat streaming in Orion involves complex state transitions: idle, sending, streaming, complete, cancelled, and error. Each state handles different events (text chunks, tool starts/completions, permission requests, subagent events, message queuing). Race conditions are common -- the SDK can emit tool or thinking events before the stream officially "starts." We need a state management approach that makes these transitions explicit and prevents impossible states.

## Decision

Use **XState v5** for the streaming state machine (`src/machines/streaming/machine.ts`, 464 LOC). The machine defines 6 states (`idle`, `sending`, `streaming`, `complete`, `cancelled`, `error`) with 50+ registered actions covering messages, tools, permissions, activity stream, subagents, questions, and message queuing.

Key design choices:
- **Guards** for conditional transitions (e.g., `hasQueuedMessages` decides whether `COMPLETE` goes to `sending` or `complete`)
- **Root-level event handlers** for events valid in any state (e.g., `QUESTION_REQUEST`, `RESTORE_ACTIVITY_STREAM`, queue management)
- **Context factory function** receives `StreamingMachineInput` to initialize `conversationId` and `sdkSessionId` per-session
- **No timeout in streaming state** -- Orion is designed for long-running agentic tasks that can run for hours

Zustand is used separately for simple UI state (stores in `src/stores/`).

## Consequences

### Positive
- Impossible states are prevented by the type system (e.g., cannot CANCEL from idle)
- Race conditions handled explicitly (TOOL_START in `sending` state has defined behavior)
- Machine is serializable via `machineSnapshot` for session persistence
- Visual debugging with XState Inspector during development

### Negative
- Steeper learning curve than pure Zustand for contributors
- React 19 Strict Mode causes double initialization of actors (requires careful cleanup)
- Action ordering matters (e.g., `finalizeThinkingInStream` must run before `appendChunk`)

### Neutral
- Actions extracted to separate files under `src/machines/streaming/actions/` for maintainability

## Alternatives Considered

### Zustand-only
Zustand lacks formal state transitions. With 6 states and 20+ event types, imperative if/else chains would be error-prone and hard to reason about. No protection against impossible state combinations.

### useReducer
Better than Zustand for state machines, but lacks guards, hierarchical states, and built-in serialization. Would require manual reimplementation of XState features.

## References

- `src/machines/streaming/machine.ts` -- Machine definition (464 LOC)
- `src/machines/streaming/context.ts` -- Context type and initial values
- `src/machines/streaming/events.ts` -- Event type definitions
- `src/machines/streaming/actions/` -- Action implementations
- `src/stores/` -- Zustand stores (simple UI state)
- [frontend-streaming-pipeline.md](../architecture/frontend-streaming-pipeline.md) -- current states, transitions, event wiring and Strict Mode rules

## Post-decision corrections (verified 2026-11-11)

- "`machine.ts`, 464 LOC" (Decision and References): the file has grown. Size: `wc -l src/machines/streaming/machine.ts`.
- "50+ registered actions", one guard, "20+ event types": the six states still hold. The `setup()` call in `src/machines/streaming/machine.ts` registers three guards (`hasQueuedMessages`, `hasPendingClear`, `hasPendingClearAndQueue`) and the action map is larger than 50; the event set is the `StreamingEvent` union in `src/machines/streaming/events.ts`. Read those two places for the current sets instead of a count.
- "`hasQueuedMessages` decides whether `COMPLETE` goes to `sending` or `complete`": `COMPLETE` in the `streaming` state has three branches, checked in order: `hasPendingClear` goes to `idle`, `hasQueuedMessages` goes to `sending`, and the unguarded default goes to `complete`.
- "Context factory ... initialize `conversationId` and `sdkSessionId`": the factory also seeds `runtimeSessionId` (the Pi runtime identity) and `maxQueueSize` (default 5) from `StreamingMachineInput`.
- "Visual debugging with XState Inspector": no inspector package is a dependency (`package.json` lists `xstate` and `@xstate/test` only) and nothing in `src/` wires one up.
