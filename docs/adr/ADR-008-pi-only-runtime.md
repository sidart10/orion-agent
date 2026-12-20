# ADR-008: Pi as the Only Agent Runtime

## Status

Accepted

Amends [ADR-001](ADR-001-nodejs-sidecar-for-claude-sdk.md) (Node.js Sidecar
for Claude SDK): the sidecar and its JSON-line protocol stay; the runtime it
hosts is Pi. Supersedes the mechanism of
[ADR-004](ADR-004-isolated-claude-configuration.md) (Isolated Claude
Configuration); the replacement, Pi's hermetic resource loader, is described in
[orion-isolation-architecture.md](../architecture/orion-isolation-architecture.md).

Several Negative and Neutral consequences below no longer hold; see
"Post-decision corrections" at the end.

## Date

2026-07-27

## Context

Orion shipped a **dual-engine** agent runtime: the former Claude Agent SDK
(`@anthropic-ai/claude-agent-sdk`, now removed, which spawned the Claude Code `cli.js` as a
subprocess) and the Pi SDK (`@earendil-works/pi-ai` + `pi-coding-agent`, which
runs in-process). `routeModel(model)` picked one per query: `claude-*` ids went
to the Claude engine, `provider/model` ids to Pi. Tool, skill, sandbox and
subagent parity between the two was a maintained invariant.

Carrying two engines cost more than it returned:

- **Every capability had to be built twice.** The parity invariant meant each
  new tool, hook, sandbox rule or subagent behavior needed a Claude
  implementation and a Pi implementation, plus a parity test to keep them
  honest. Drift was continuous and only ever discovered by those tests.
- **Only Pi covers the model surface Orion sells.** Orion offers models from
  ten pooled providers. The Claude engine could serve exactly one vendor's
  models; Pi serves all of them, including Anthropic's.
- **The Claude engine was a subprocess.** It spawned a full CLI, which made
  sandboxing, environment isolation, cancellation and observability harder than
  the in-process Pi path, and put a vendor CLI's release cadence on Orion's
  critical path.
- **It carried packaged weight.** The SDK, its nine per-platform native
  siblings, and the OpenInference instrumentation shipped inside every
  installed `.app`.

Crucially, removing the engine does **not** remove Claude models. Pi speaks to
Anthropic directly through two retained transports.

## Decision

**Pi is the only agent runtime.** The Claude Agent SDK runtime is removed,
along with its direct dependencies and its packaged bytes. `routeModel` delegates
unconditionally to the Pi resolver and always returns an `engine: 'pi'`
descriptor.

**Claude model access is retained** through two distinct Pi transports, both of
which stay:

| Transport | What it is |
|---|---|
| `anthropic` | Pi's built-in provider, using the user's **Claude subscription OAuth** |
| `orion-anthropic` | Orion's **Credits / BYOK** route via the pooled-key Worker proxy |

A bare `claude-*` id resolves to `orion-anthropic`; an explicit
`anthropic/<id>` keeps its provider identity.

**Absence is enforced mechanically, not by convention.**
`src-tauri/sidecar/scripts/verify-claude-sdk-absence.mjs` defines "the Claude
runtime is gone" as five deterministic violation classes — direct dependency,
lock entry, installed package, deleted runtime file, and runtime import — and
exits non-zero on any of them. The same verifier runs in three places: on the
source tree in CI (`npm run check:claude-absence`, a blocking leg of the
`pi-runtime-contract` job), against the sidecar embedded in `Orion.app` before
macOS signing and notarization, and against the NSIS-installed tree on Windows
before the updater upload.

**Legacy session evidence stays readable and is consumed only through
query-bound authority.** Migration 0061 added `runtime_session_id` /
`runtime_kind` / `legacy_sdk_session_id` and left `sdk_session_id` untouched for
downgrade and forensic safety. The Claude JSONL transcripts under
`{appData}/sdk-sessions/` are retained, read-only migration evidence that may
seed the first Pi session; they are never deleted. `continuity/schema.mjs` still
accepts `engine: 'claude'` on **read** — narrowing that set would silently erase
`engines[]` and hard-drop `compactEvents` from existing records the next time
one is written.

That guarantee needed a repair to actually hold. `cleanupOldSessionDirs` runs
as a module-load side effect on every sidecar start and age-deleted
`sdk-sessions/` dirs past a 30-day cutoff; its safety rested on
`ensureSessionConfigDir()` touching each dir's mtime on use, and Spec 9 removed
that call's last production caller when interactive queries moved to Pi. With
no refresher, mtime stopped meaning "unused" and every legacy directory would
have crossed the cutoff. The interactive tier is now retained unconditionally;
disposable `cron_*` dirs still age out, and bulk reclamation remains
`cleanupDeadWeight`'s job.

**Legacy recovery is durable-first, deterministic, and fail-closed.** Before a
query reaches the sidecar, Rust validates the active SQLite connection against
its open database handle and mints an identity-bound `legacyHistoryFallback`
from one read transaction: the runtime identity and deterministic bounded
message tail therefore come from the same snapshot. Sidecar query ingress
validates that authority envelope and synchronously adopts its absolute active
profile path before dispatch. A recognized legacy identity without matching
query authority is rejected; mutable process profile state is never sufficient
authority.

On first resume, valid Pi persistence wins. Otherwise a recognized legacy
identity must resolve through `sessions/legacy-history-resolver.mjs`. The
resolver searches only for the exact legacy session id under the attested
active-profile and device roots, reads each candidate through one bounded
descriptor snapshot, and requires surviving aliases to be byte-identical. An
unsafe path, divergent alias, mismatched identity, or unavailable exact record
cannot degrade to an empty conversion. The bounded SQLite snapshot is the only
fallback when the selected JSONL disappears or no exact JSONL can supply the
seed; if that fallback has no usable history, recovery fails with a typed
`LEGACY_HISTORY_*` error.

`query/conversation-context.mjs` remains a disposable convenience for
non-legacy continuity and never authorizes a recognized legacy resume. Only
trusted in-process entrypoint provenance can mark direct cron, autopilot,
subagent, or CCW sessions as Pi-only. Every serialized query — including a bot
child query — retains interactive `chat` provenance. Conversation-id prefixes
exist only to prevent cache and lock collisions; no caller-controlled prefix
can suppress durable legacy recovery. The context-cache GC is unchanged.

Historical Telegram and Discord sessions require one additional identity step.
Their Claude runtime stored the live SDK id only in the bot process's ephemeral
map, while restart continuity came from `continue: true` plus the exact
`sdk-sessions/<conversationId>/` config directory. Newly confirmed pairings now
persist `runtimeEpoch: "pi"`; loaded records without that marker remain
unchanged and mean that Claude history is possible. On the first bot message
after a restart, a valid persisted Pi header wins. An explicitly Pi-era pairing
may start fresh. Every legacy-possible pairing instead requires exactly one
safe JSONL identity under that deterministic legacy directory; missing,
unavailable, or multiple distinct identities fail closed. Discovery streams
both directory levels with fixed N+1 limits and closes every directory handle
in `finally`. The parent then serializes that exact legacy identity and an
explicitly unavailable database fallback so the child uses the same bounded
durable resolver described above. The deterministic bot conversation id is
never substituted as a runtime or legacy session id; `/new` is the explicit
fresh-session escape hatch.

## Consequences

### Positive

- One implementation per capability. The parity invariant, and the duplicated
  work it forced, are gone.
- Smaller shipped app: the sidecar lock dropped 891 → 868 packages, and the
  SDK plus its platform siblings and instrumentation no longer ship.
- Simpler runtime: in-process execution instead of a spawned vendor CLI, with
  direct control over sandboxing, cancellation and tracing.
- The absence guarantee is executable and enforced at release time, so it
  cannot rot back in silently.

### Negative

- **Unreferenced Claude hooks are historical specifications, not runtime code.**
  The 2026-10-01 cleanup follow-up replaces in-tree retention for
  `hooks/protection-hook.mjs`, `hooks/lifecycle-hooks.mjs`,
  `hooks/keyword-context-hook.mjs`, and `hooks/subagent-lifecycle-hook.mjs`
  with immutable Git history. Their implementations and companion tests remain
  available at commit `088bc0028831c40911b8496880e59076c9ca88b2`; for example:
  `git show 088bc0028831c40911b8496880e59076c9ca88b2:src-tauri/sidecar/hooks/protection-hook.mjs`.
  This supersedes the original requirement to retain these four modules in-tree.
  Removing unreachable files does not establish Pi feature parity or retire the
  capability gaps:
  - Protection-hook behavior must be compared with the current shared
    secret-path floor and Pi sandbox policy before any future port. Its old
    extra path denies, system-directory command checks and lockfile warnings
    remain inspectable in the historical implementation and tests.
  - The old lifecycle hook's PreCompact continuity extraction (`filesTouched`,
    `sourceOfTruth`) remains a reference for future parity work. Pi now persists
    non-empty `compaction_end.result.summary` through
    `engine/pi-session.mjs` and `continuity/store.mjs::recordCompactSummary`;
    the earlier claim that no compaction summary text is persisted is obsolete.
  - Keyword workflow hints and the Claude subagent context/logging callbacks
    remain historical behavior; their removal is not a claim that identical Pi
    hooks exist.
  Other dormant paths, including `hooks/document-guard.mjs`, the project
  detection hooks and `query/build-sandbox-and-env.mjs`, are unchanged by this
  cleanup. Their continued presence alone does not imply Pi runtime wiring.
- **Six IPC events have no producer.** Their consumer chains stay wired:
  `toolInputDelta` (streamed canvas HTML), `rateLimited` (the mid-stream
  countdown and the credit-exhaustion Upgrade prompt), `compactBoundary`,
  `compacting`, `agentsDiscovered`, and `notification` — the last of which
  drove agent-raised in-app toasts through `useNotificationListener`, and whose
  only emitter was an inline hook in the deleted `build-sdk-hooks.mjs`. Pi
  surfaces compaction through a different channel. Summary text is now
  persisted by the Pi path described above; the old event-consumer inventory
  should not be read as evidence that Pi lacks summary persistence.
- **`createMediaTracingHook` has no Pi consumer**, so media-generation Langfuse
  spans are dormant alongside the hooks listed above.
- **File checkpoint/rewind is dormant.** The Rust command and frontend event
  plumbing remain, but a Pi active-query handle exposes cancellation only, not
  the Claude SDK's `rewindFiles` method. The surviving
  `CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING` environment flag is inert without
  that retired runtime. Restoring rewind requires a Pi-native checkpoint
  implementation; the retained chain is not evidence that files are currently
  checkpointed.
- Orion now depends on a single agent SDK. That concentration is deliberate,
  but it is a concentration.

### Neutral

- Anthropic's own `@anthropic-ai/sdk` remains in the tree as a Pi-owned
  transitive dependency (`pi-ai` and `pi-coding-agent` each vendor it). The
  absence verifier explicitly allows it; only the **Agent** SDK is forbidden.
- `CLAUDE_CONFIG_DIR` remains load-bearing and is deliberately not stripped
  from the sidecar environment: Pi resolves agents through it
  (`engine/agent-model.mjs` → `engine/pi-agent-loader.mjs`). The name is
  historical; the mechanism is current.

## Post-decision corrections (verified 2026-11-11)

Still true: `routeModel` (`src-tauri/sidecar/engine/model-router.mjs`) returns
`resolvePiModelRoute(modelString)` and so always yields an `engine: 'pi'`
route; `src-tauri/sidecar/scripts/verify-claude-sdk-absence.mjs` defines the
five violation classes and runs as `npm run check:claude-absence`
(`.github/workflows/test.yml`) and against the macOS and Windows bundles in
`.github/workflows/release.yml`; the sidecar depends on
`@earendil-works/pi-ai` and `@earendil-works/pi-coding-agent`
(`src-tauri/sidecar/package.json`); interactive `sdk-sessions/` dirs are kept
and `cron_*` dirs older than 7 days are pruned (`cleanupOldSessionDirs` in
`src-tauri/sidecar/query/session-config.mjs`).

No longer true:

- "`hooks/document-guard.mjs` ... Nothing on the Pi path replaces it": the
  scanner is wired on the Pi path. `prompts/settings.json` registers
  `hooks/document-guard-hook.mjs` (which calls `evaluateDocumentGuard` from
  `hooks/document-guard.mjs`) as a `PostToolUse` command hook with matcher
  `Read`, and `engine/pi-hook-adapter.mjs` (`loadHooksConfig`) runs
  `PostToolUse` groups on Pi's `tool_result`. See
  [hooks.md](../architecture/hooks.md).
- "Pi's event-metadata-only `recordCompactEvent`" and "compaction SUMMARY TEXT
  ... is no longer persisted at all": `persistPiCompactSummary` in
  `engine/pi-session.mjs` stores the trimmed compaction summary through
  `recordCompactSummary` in `continuity/store.mjs`. No Pi-path writer sets
  `sourceOfTruth`. The transcript mirror (`_mirrorToContinuity` in
  `query/conversation-context.mjs`) does not record `filesTouched` either: its
  extractor reads `tools[].input.file_path`, and the tool entries that
  `recordPiCompletedTurn` stores carry no `input` (`normalizeToolUses`). See
  [continuity-store.md](../architecture/continuity-store.md).
- `hooks/{keyword-context,project-detect,project-auto-detect,subagent-lifecycle}-hook.mjs`
  as Pi gaps: project detection is ported to Pi tool middleware
  (`createProjectDetectMiddleware` in `engine/pi-hooks.mjs`, composed in
  `query/compose-pi-tool-middleware.mjs`). The keyword-context and
  subagent-lifecycle hooks remain dormant. `createLifecycleMiddleware` in
  `engine/pi-hooks.mjs` is defined but has no caller. See
  [hooks.md](../architecture/hooks.md#unregistered-modules-in-hooks).
- "Pi's policy grants the vault and `/tmp` only": the built-in write roots
  from `resolveBuiltInRoots` in `engine/pi-sandbox/known-folders.mjs` are the
  vault, the OS temp directories, and the user's Desktop, Documents and
  Downloads; the read roots add `~/.config`, `~/.cache` and `~/.local`.
  Access decisions: `docs/architecture/sdk-sandbox-and-permissions.md`. The
  decision to own containment in Orion code is recorded in
  [ADR-009](ADR-009-orion-owned-permissions-and-sandbox.md).
- "`CLAUDE_CONFIG_DIR` remains load-bearing ... Pi resolves agents through it":
  no live path sets it. Nothing in `src-tauri/src` sets it, and the only
  sidecar setter, `query/build-sandbox-and-env.mjs`, has no production
  importer (only unit specs import it).
  `resolveAgentsDir()` in `engine/agent-model.mjs` therefore falls back to
  `<cwd>/prompts/agents`. It is still not stripped from the sidecar
  environment (`config/env-strip.mjs`).
- "the sidecar lock dropped 891 → 868 packages": that was the count at merge.
  Count the current lock with the `node_modules/` keys of
  `src-tauri/sidecar/package-lock.json` `packages`.
- Legacy recovery and retention (Decision): the anchors still hold, but the
  dual-store rules for Pi transcripts (no age-based pruning of
  `pi-sessions/`, a transcript deleted with its conversation, SQLite-tail
  reseed when a non-legacy JSONL is missing or unusable) were set after this
  ADR. They are in `docs/architecture/conversation-storage.md`.
