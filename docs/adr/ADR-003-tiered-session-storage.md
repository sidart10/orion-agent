# ADR-003: Tiered Session Storage (Hot/Warm/Cold)

## Status

Accepted; partly reverted. The LRU hot/warm tiering in `src/lib/sdk/session-manager.ts` still runs, but a cold-tier promotion starts an empty session; the memory watchdog was removed on 2026-03-26 (commit `e1a57331b`). Durable conversation storage is described in [conversation-storage.md](../architecture/conversation-storage.md).

## Date

2026-02-14

## Context

Orion supports 5-200 concurrent sessions dynamically calculated based on system RAM. Each session holds messages, XState machine state, and activity stream data (~50MB per session estimate). Keeping all sessions in memory is unsustainable. We need a strategy that balances restore speed with memory efficiency.

## Decision

Implement a **three-tier storage hierarchy** with automatic demotion:

| Tier | Storage | Restore Time | Eviction |
|------|---------|--------------|----------|
| HOT | In-memory (JavaScript heap) | <1ms | On memory pressure |
| WARM | localStorage (~5KB/session) | ~50ms | LRU eviction |
| COLD | SQLite (via Tauri SQL plugin) | ~200ms | Never |

**Session limits** (`src/lib/sdk/session-limits.ts`) are calculated dynamically: reserve 2GB for OS + 512MB for app, use 60% of remaining RAM, ~50MB per session, min 5, max 200. Warm tier capacity is 5x hot tier.

**Memory watchdog** (`src/lib/sdk/memory-watchdog.ts`) runs every 10 seconds, checks system memory pressure, and responds progressively:
- **low** (<60% used): no action
- **medium** (60-75%): demote idle sessions if hot count > 5
- **high** (75-90%): demote all except active session
- **critical** (>90%): demote all except active + clear warm tier

**Warm storage** (`src/lib/sdk/session-storage.ts`) serializes `SerializedSessionState` (messages, machine snapshot, activity stream, SDK session ID) to localStorage under key `orion_warm_sessions`.

## Consequences

### Positive
- Adapts to available hardware (5 sessions on 8GB machine, ~50+ on 32GB)
- Active session is always instant (<1ms restore from hot tier)
- No data loss: cold tier in SQLite persists indefinitely

### Negative
- localStorage has ~5-10MB limit per origin, constraining warm tier capacity for large sessions
- Three storage formats means serialization/deserialization code in each tier

### Neutral
- Uses `tauri-plugin-system-info` for RAM detection with a fallback assumption of 8GB

## Alternatives Considered

### All-in-memory
Simple but would cap at ~10 sessions on 8GB machines before causing system-wide memory pressure.

### SQLite-only (no tiers)
200ms restore per session switch would feel sluggish for tab-like switching behavior. Users expect instant session switching.

## References

- `src/lib/sdk/session-limits.ts` -- Dynamic limit calculation
- `src/lib/sdk/session-storage.ts` -- Warm tier (localStorage)
- `src/lib/sdk/memory-watchdog.ts` -- Background pressure monitor
- `src/lib/sdk/session-manager.ts` -- Session orchestration

## Post-decision corrections (verified 2026-11-11)

- "Memory watchdog (`src/lib/sdk/memory-watchdog.ts`) runs every 10 seconds" and the References entry for it: the file was deleted on 2026-03-26 (commit `e1a57331b`). `SessionManager.demoteIdleSessions`, `demoteAllExceptActive` and `clearWarmTier` remain in `src/lib/sdk/session-manager.ts` but nothing outside that file calls them.
- HOT eviction "On memory pressure": hot sessions are demoted by LRU only. `createHotSession` and `promoteWarmToHot` call `demoteLRUSession` while the hot tier is at its limit, skipping sessions with an active request. `refreshLimits` still reads `SessionLimits.getMemoryPressure` (`src/lib/sdk/session-limits.ts`) into `cachedMemoryPressure`, but no code acts on that value.
- COLD tier "restores from SQLite in ~200ms" and "No data loss": `SessionManager.promoteColdToHot` creates an empty hot session; it does not load messages from the database. The model's transcript is the Pi JSONL under `pi-sessions/{conversationId}/`, and the chat history the UI shows is in SQLite; see `docs/architecture/conversation-storage.md`.
- "5 sessions on 8GB machine, ~50+ on 32GB": `calculateMaxHotSessions` gives floor((8192 - 2048 - 512) x 0.6 / 50) = 67 hot sessions for 8 GB and reaches the 200 cap at 32 GB. `SessionManager` starts with `MAX_SESSIONS_PHASE1 = 2` hot and 10 warm and keeps those values whenever `refreshLimits` fails to read `SessionLimits.getLimits`.
- `SerializedSessionState` "SDK session ID": the field is still named `sdkSessionId` (`src/lib/sdk/session-storage.ts`); it holds the Pi runtime session id. The storage key `orion_warm_sessions` is unchanged.
