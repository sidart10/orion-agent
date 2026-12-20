# ADR-009: Orion-owned permissions and sandbox

## Status

Accepted. Retroactive: this record was written on 2026-11-11, after the
decision was made and partly implemented. The decision is tracked in issue
#587; Phases A, B, C1 and C2 are merged (PRs #615, #616, #617, #618). Later
phases are open (see "Not yet implemented" below).

Follows [ADR-008](ADR-008-pi-only-runtime.md) (Pi as the only agent runtime).
The mechanism this ADR chose is described in
[sdk-sandbox-and-permissions.md](../architecture/sdk-sandbox-and-permissions.md);
this file records only the decision, its reasons and its consequences.

## Date

Decision accepted 2026-08-08 (the specification attached to #587). PRs #615 to
#618 merged on 2026-09-08 and 2026-09-09 (UTC). Record written 2026-11-11.

## Context

The former Claude Agent SDK runtime (removed by ADR-008, Spec 9) received its
containment as SDK options. `query/build-sandbox-and-env.mjs` still shows the
shape: an SDK `sandbox` block with `filesystem.allowWrite` for the personal
folders, `additionalDirectories` as a read allow-list, and
`settings.sandbox.excludedCommands`. No production module imports it (only
its unit spec and a few other test files do); with the SDK gone, none of those
options govern anything.

After the move to Pi, the permission product was reached through several
partly divergent routes. The #587 problem statement and PR #615 to #617 list
what that produced:

- An **Allow** click on the Pi middleware prompt path was read as a deny: the
  middleware checked `response.decision`, while the wire only carries
  `allowed`.
- "Always allow in this project" failed to deserialize (`PermissionScope`
  field casing).
- Cancelling a run left its permission prompt pending.
- In Sandboxed, writes to Desktop, Documents and Downloads failed with a
  "switch to Unrestricted" error; those write roots were lost in the Pi
  migration.
- Unrestricted could be entered with no authoritative, current consent.
- File Editing and Code Execution settings never reached the Pi engine on the
  interactive chat path.
- MCP containment differed by route: only `canUseTool` computed it.

The issue records that the policy decisions were made against the published
permission models of Claude Code, Codex and the Pi ecosystem ("sandbox by
default, prompt to escalate, user approval is final, the full-trust profile
means full trust").

## Decision

Containment and permission decisions are Orion code in the sidecar and in
Rust, not a property of the agent SDK. The parts:

| Part | Decision | Where it lives |
|---|---|---|
| Two access profiles | **Sandboxed** (default) and **Unrestricted**. An authority minted for a background entrypoint (`cron`, `autopilot`, `ccw`, `utility`, `evaluator`, `bot`) is always Sandboxed with `userAvailable: false`. | `permissions/background-policy.mjs` (`mintBackgroundRunPolicyContext`, via `buildPiInternalAccessProfile` in `engine/pi-access-profile.mjs`); the bot composes an equivalent Sandboxed, `userAvailable: false` authority itself in `bot/bot-service.mjs` (`composeBotRunPolicyAuthority`), with tool rules and no path grants |
| Consent receipt | A requested `unrestricted` is honoured only when a receipt exists for the current consent version, the signed-in identity and the active profile database. No identity, no receipt, a stale version or any read error reduces the query to Sandboxed. The renderer's request is advisory. | `src-tauri/src/unrestricted_consent.rs` (`gate_access_mode`), called in `send_message` (`src-tauri/src/commands/chat.rs`); table from migration 0064 |
| Kill switch | In the sidecar environment, `ORION_ACCESS_POLICY_FORCE_SANDBOXED` set to `1` or `true`, or `ORION_ACCESS_POLICY_ENABLED` set to any other value than `1` or `true`, forces Sandboxed. The fallback is one-way: it can only reduce Unrestricted, never raise Sandboxed. Neither name is in the host env manifest (`SECRET_HOST_FIELDS` / `NONSECRET_HOST_FIELDS` in `src-tauri/src/sidecar/config.rs`), so a sidecar the app spawns never sees them. Rust reads the same names in `access_policy::rollout_state`; the `get_access_policy_rollout` command returns them and the renderer (`ModeControl`, Settings `AdvancedSection`) only displays them. `send_message` calls `rollout_state` too but takes only its `revision` (from `src-tauri/sidecar/config/access-policy-contract.json`), and the consent gate ignores the switch. In the shipped app the switch therefore enforces nothing. | `permissions/access-policy-rollout.mjs` (`resolveEffectiveAccessMode`) |
| Frozen per-query authority | Rust mints a `RunPolicyAuthority` per query: access mode, roots, project, active tool rules, active path grants, `userAvailable`, and a rule generation `sha256(JSON(rules) + "\n" + JSON(grants))`. The sidecar recomputes the digest, rejects any mismatch or unexpected field, and freezes and brands the context. Child contexts may only narrow the working directory. | `src-tauri/src/access_policy.rs` (`compute_rule_generation`); `permissions/run-policy-context.mjs` (`createRunPolicyContext`, `deriveChildRunPolicyContext`, schema version 2) |
| One tool decision function | Each gated tool route resolves an invocation in one deny-first order: invalid identity or profile, hard floor, explicit block (project, then global), Sandboxed containment boundary, explicit allow, Unrestricted default, trusted control plane, safe tier, no user available, prompt. An allow rule suppresses approval only; it cannot cross containment or a hard floor. | `permissions/decide-tool-access.mjs` (`decideToolAccess`), wrapped by `resolveAndRecordToolAccess` |
| Canonical path policy | One containment seam for local paths. Relative paths resolve against the containment root, symlinks are walked, and containment is sibling-prefix safe. Order: hard floor and deny-write, containment root, built-in roots, matching path grant, prompt. | `engine/pi-sandbox/canonical-path-policy.mjs` (`assessPathAccess`, `enumerateResourceObligations`, `containmentForObligations`) |
| Built-in roots | Sandboxed may write the vault, the OS temp roots, and the Desktop, Documents and Downloads folders that exist. Missing folders are never created; the home directory is never a root. | `engine/pi-sandbox/known-folders.mjs` (`resolveBuiltInRoots`) |
| Outside-root access | In Sandboxed, a native file tool prompts instead of failing for a path outside every root (or inside the containment root but missing from its allow list). Unrestricted skips the prompt; the hard floor still applies. With no user available it denies without creating a prompt. | `engine/pi-sandbox/fs-wrappers.mjs` |
| Durable path grants | "Always allow" on a path prompt stores a path grant, never a tool rule: one canonical file or folder, one capability (`read`, `write` or `delete`; none implies another), one scope (project or global). Rust derives the target from the pending record, not from renderer text. | `src-tauri/src/path_grants.rs`; `respond_to_permission` in `src-tauri/src/commands/permission.rs`; table from migration 0065 |
| Hard floors | Credential and secret path floors and explicit blocks deny in every profile, Unrestricted included, and are never offered as a prompt. | `permissions/hard-floor.mjs` (`getToolHardDenyReason`), `config/secret-path-floor.mjs` |
| Wire contract | Permission request, response and scope payloads are pinned by one set of JSON fixtures asserted by both the Vitest suite and Rust serde tests. | `tests/fixtures/permission-wire/`, `src-tauri/tests/permission_wire_contract.rs` |

Native file tools pass through `decideToolAccess` with no containment input
(`engine/pi-permission-middleware.mjs`); their path decision is made by
`assessPathAccess` inside `engine/pi-sandbox/fs-wrappers.mjs`. The `mcp` proxy
tool (`createMcpProxyTool` in `engine/pi-tools.mjs`) always applies the hard
floor, but builds its permission gate only when the session passes an access
mode or a permission mode; without either, a proxied call runs after the hard
floor alone.

To see every route that reaches the tool decision function (the output also
lists `permissions/resolve-and-record-tool-access.mjs`, which defines the
wrapper):

```bash
rg -l "resolveAndRecordToolAccess\(" src-tauri/sidecar -g "*.mjs"
```

## Alternatives considered

Only alternatives that #587 or its PRs record are listed.

- **Consent as a stored chat-settings flag.** The original #587 body proposed
  persisting the Unrestricted acknowledgement in chat settings. The revised specification
  (D3) rejected it: "A global local-storage boolean is insufficient." Consent
  is a Rust/SQLite receipt bound to identity and profile database, so another
  account or profile cannot inherit it.
- **Run approved shell commands unsandboxed where no OS sandbox exists.** The
  original body proposed running an approved command with a hardened
  environment on non-macOS hosts. The revised specification (D5) chose fail
  closed instead: approval cannot turn "adapter unavailable" into raw
  execution.
- **Tool-wide "Always allow" for path prompts.** Rejected (D2, PR #617): a
  saved `builtin::pi-sandbox-write` tool rule would have allowed every
  out-of-policy write. Rust now refuses `always` for a path prompt that offers
  no durable scope, and path persistence is the operation-bound grant above.
- **Regex command classification as a security floor.** The revised
  specification (D1) states that the regex classifier is not a security
  floor; OS containment and the canonical path policy are the enforcement.
- **Ask-rules** (a third rule type that forces a prompt even in Unrestricted)
  and **per-connector trust levels or a background safety classifier**: listed
  as out of scope in the original #587 body.

## Consequences

### Positive

- One decision order for every tool route and one path-containment seam: the
  native file tools, the MCP middleware, `canUseTool` and the `mcp` proxy gate
  all call the helpers in `canonical-path-policy.mjs`, so a fix there applies
  to every route.
- Unrestricted is gated at the runtime, not only in `ModeControl`. A failure
  to read consent state yields Sandboxed, never Unrestricted.
- A committed rule or grant changes the rule generation, so the next query
  carries a different policy identity.
- Background authorities carry `userAvailable: false`, so they cannot prompt
  or wait for approval: an action that needs approval denies.

### Negative and trade-offs

- **Every permission rule is Orion's to maintain.** No SDK supplies defaults
  or fixes; a defect in `decideToolAccess` or `assessPathAccess` is a defect in
  every route.
- **Path decisions are advisory before execution.** `assessPathAccess`
  canonicalizes before the prompt; the file operation then runs by pathname.
  The header of `canonical-path-policy.mjs` labels these decisions advisory.
- **OS-level containment depends on platform.** Bash runs through
  `@carderne/sandbox-runtime` (macOS `sandbox-exec`, Linux `bwrap`). The
  credential-floor wrapper `wrapWithCredentialFloor` in
  `engine/pi-sandbox/sandbox-runtime.mjs` throws on any platform other than
  macOS. Bash paths that use it (Unrestricted, and an approved command where no
  OS sandbox is available) report "Sandbox wrap failed" and do not run there.
- **Dangerous commands are still a hard floor.** `HARD_DANGEROUS_BASH_PATTERNS`
  in `permissions/danger.mjs` (for example `rm -rf`, `git push --force`,
  `sudo`) feeds `getToolHardDenyReason` through
  `getHardDangerousOperationReason`, which also denies any input carrying
  `dangerouslyDisableSandbox`. These commands deny in every
  profile, Unrestricted included. #587 decided to replace this with a prompted
  "elevated" tier; that phase is not implemented.

## Not yet implemented

These parts of the #587 decision are open in the issue as of 2026-11-11:

| Item | State in code |
|---|---|
| Review fixes for path grants (PR #619) | PR open, not merged |
| Bound-ticket, no-follow execution; broker-or-deny for local-filesystem MCP; stdio MCP process containment (Phase C3) | No implementation; `canonical-path-policy.mjs` marks its decisions advisory |
| Elevated tier replacing the dangerous-command hard floor; per-platform execution adapters (Phase D) | `HARD_DANGEROUS_BASH_PATTERNS` still enforced through `getToolHardDenyReason` |
| Retire `query/build-sandbox-and-env.mjs` (Phase E) | File present, no production importer |
| One-line "why" on permission prompts | Not present |

## Changing this safely

- Change the decision order only in `decideToolAccess` and `assessPathAccess`.
  A second resolver reintroduces the route divergence this ADR removed.
- `RUN_POLICY_CONTEXT_SCHEMA_VERSION` (`run-policy-context.mjs`) and
  `RUN_POLICY_SCHEMA_VERSION` (`src-tauri/src/sidecar/types.rs`) move
  together. The sidecar rejects a context whose schema version differs.
- The rule-generation digest must stay byte-identical on both sides. The shared
  fixture `tests/fixtures/permission-wire/run-policy-generation.json` pins it;
  on a mismatch `createRunPolicyContext` throws, and the query fails in
  `bindRunPolicyContextOptions` (`query/handler.mjs`) before any query setup.
- Bump `UNRESTRICTED_CONSENT_VERSION` in `src-tauri/src/unrestricted_consent.rs`
  and `src/lib/unrestricted-consent.ts` together when the consent copy changes
  materially. Every user then runs Sandboxed until they acknowledge again.
- `src-tauri/src/sidecar/types.rs` is SHA-256 pinned by the
  `npm run check:active-db-authority-dormancy` CI gate
  (`src-tauri/sidecar/scripts/verify-active-db-authority-dormancy.mjs`);
  editing it needs the pin updated in the same change, or CI fails.

## Key files

| Path | What it owns |
|---|---|
| `src-tauri/sidecar/permissions/decide-tool-access.mjs` | The tool decision order (`decideToolAccess`) |
| `src-tauri/sidecar/permissions/run-policy-context.mjs` | Validation, freezing and child narrowing of the per-query authority |
| `src-tauri/sidecar/permissions/hard-floor.mjs` | Hard-floor reasons for paths and dangerous commands |
| `src-tauri/sidecar/permissions/danger.mjs` | Dangerous-command patterns and danger levels |
| `src-tauri/sidecar/permissions/access-policy-rollout.mjs` | Kill switch and effective access mode |
| `src-tauri/sidecar/permissions/background-policy.mjs` | Sandboxed, no-user authority for background runs |
| `src-tauri/sidecar/engine/pi-sandbox/canonical-path-policy.mjs` | Path canonicalization, containment and grant matching |
| `src-tauri/sidecar/engine/pi-sandbox/known-folders.mjs` | Built-in roots |
| `src-tauri/sidecar/engine/pi-sandbox/fs-wrappers.mjs` | Native file tool prechecks and outside-root prompts |
| `src-tauri/sidecar/engine/pi-sandbox/sandbox-runtime.mjs` | OS sandbox wrapper and macOS credential floor |
| `src-tauri/src/unrestricted_consent.rs` | Consent receipts and the runtime gate |
| `src-tauri/src/access_policy.rs` | Tool-rule persistence and the rule-generation digest |
| `src-tauri/src/path_grants.rs` | Path-grant persistence and target derivation |
| `src-tauri/src/commands/chat.rs` | `send_message`: consent gate and authority minting |
| `src-tauri/src/commands/permission.rs` | `respond_to_permission`: tool rules and path grants from prompts |

## Related docs

- [sdk-sandbox-and-permissions.md](../architecture/sdk-sandbox-and-permissions.md): how the flow works
- [ADR-008-pi-only-runtime.md](ADR-008-pi-only-runtime.md): why the former SDK runtime went away
- [orion-isolation-architecture.md](../architecture/orion-isolation-architecture.md): hermetic runtime configuration
- [legal-text-and-consent.md](../development/legal-text-and-consent.md): the Unrestricted consent dialog, receipt and version bump procedure
- [child-process-environment.md](../architecture/child-process-environment.md): the env a Bash command receives
