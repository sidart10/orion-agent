> Last verified against code: **2026-11-11** (permission-audit fixes: interactive `canUseTool` options forwarding, non-macOS Bash fail-fast, trusted project binding as a Sandboxed root, once-only sandbox prompts, provider-key env strip, bot path grants).

# Sandbox & Permissions (Pi runtime)

Every tool call runs in-process under the Pi SDK. The Claude Agent SDK sandbox was removed in Spec 9 (ADR-008). That covers `sdkOptions.sandbox`, `additionalDirectories`, `excludedCommands`, `autoAllowBashIfSandboxed` and the SDK `PreToolUse` hooks. None of those govern anything today. Containment is now Orion's own code. It has five layers: an access profile chosen per query, capability toggles, a per-call policy resolver, sandbox wrappers around the native tools, and a prompt/persistence loop. Most of the current design comes from the #587 overhaul (Phase A #615, B #616, C1 #617, C2 #618).

**Related:** `orion-isolation-architecture.md` (config isolation), `mcp-oauth-singleton-ownership.md`, `env-var-forwarding.md`.

## 1. Access profile + Unrestricted consent (Rust-gated)

There are exactly two profiles. **Sandboxed** keeps file activity inside approved roots and prompts for approval-sensitive operations. **Unrestricted** drops the ordinary containment and prompt defaults, but explicit blocks and the hard floors (§4) still deny.

Unrestricted is decided in Rust, not in the renderer. `commands/chat.rs::send_message` calls `unrestricted_consent::gate_access_mode`. A requested `unrestricted` is honoured only when a current receipt exists in `unrestricted_consent_receipts` (migration 0064). The receipt is keyed by `UNRESTRICTED_CONSENT_VERSION`, the Firebase uid, and the 0063 `orion_database_identity.instance_id`. If any of these is missing, or the read fails, the run is reduced to `sandboxed`, and Rust emits `orion://access-mode/reduced`.

The renderer side is `ModeControl` + `UnrestrictedConsentDialog`, with the cache in `stores/unrestrictedConsentStore.ts`. It records the user's acknowledgement via `acknowledge_unrestricted_consent` and never decides on its own that consent exists. `chatSettingsStore` keeps the legacy `accessMode` frozen at `'sandboxed'` and stores the user's request in `requestedAccessMode`. That way an older binary rolled back onto the store stays Sandboxed.

Kill switch: `ORION_ACCESS_POLICY_ENABLED=0` or `ORION_ACCESS_POLICY_FORCE_SANDBOXED=1` forces Sandboxed on both sides (`access_policy::rollout_state`, `permissions/access-policy-rollout.mjs`).

If the consent copy changes materially, bump the version constant on both sides: `src/lib/unrestricted-consent.ts` and `src-tauri/src/unrestricted_consent.rs`.

## 2. RunPolicyContext — the query's authority

`send_message` builds a `RunPolicyAuthority` (`sidecar/types.rs`) containing:

- the gated `accessMode`
- the active `tool_access_rules` for the project plus global
- the active `path_access_grants` (`PathGrantSnapshot`, project rows first)
- `rule_generation = sha256(JSON(rules) + "\n" + JSON(grants))`

The sidecar computes the same generation with `computeRuleGeneration`. Both sides are pinned by `tests/fixtures/permission-wire/run-policy-generation.json`.

`createRunPolicyContext` (`permissions/run-policy-context.mjs`, schema **v2**) validates and freezes this authority. `RUN_POLICY_SCHEMA_VERSION` and `RUN_POLICY_CONTEXT_SCHEMA_VERSION` move together, and a v1 context is rejected. `bindRunPolicyContextOptions` publishes `accessMode` and `pathGrants` into `options` from the branded context only.

Changing a rule or committing a grant changes the policy identity, which evicts the cached Pi session on the next turn.

Children (`deriveChildRunPolicyContext`, used by subagents and the chain/parallel executors) keep the parent's grants by reference. They can never add or widen one.

Interactive queries create the permission closure in `query/build-permission-context.mjs`, which calls `createCanUseTool` with:

- `containmentRoot = executionCwd`
- `projectPath`, `accessMode`, `activeRules`, `pathGrants`, `userAvailable`
- `internalServers` and `externallyDefinedServers`

## 3. Capability toggles (tool surface)

`query/capability-normalizer.mjs::normalizeCapabilities` runs in `handler.mjs` right after `bindRunPolicyContextOptions`. It maps the `user_preferences` rows that Rust ships into `options.capabilities`. Capabilities that are already set win; for example, the CCW analysis sub-query pins `file_edit_mode: 'read_only'`. `engine/pi-session.mjs` filters the tool surface from the result.

| Preference | Value | Effect |
| --- | --- | --- |
| `file_edit_mode` | `auto_accept` (Editable), legacy `prompt` (read as Editable) | `write`/`edit` present |
| `file_edit_mode` | `read_only` | `write` + `edit` removed |
| `code_execution_mode` | `sandboxed` (Enabled) | `bash` present |
| `code_execution_mode` | `disabled` | `bash` removed |
| `web_search_enabled` | `disabled` | exa/firecrawl servers omitted (owned by `query/neutral-mcp-catalog.mjs`) |

- Absent keys default to Editable / Enabled. Unrecognized values fail safe to Read-only / Disabled.
- `capabilityProfile` is part of the execution fingerprint (`pi-session-host.mjs`). Toggling a setting evicts the cached session.
- Settings-disabled CLI slugs become `deniedCommandPrefixes` (`deriveCliCommandLists`). They are matched against the first token of the command and hard-refused by the bash wrapper with exit 126.

## 4. Per-call decision — `decideToolAccess`

`permissions/decide-tool-access.mjs` is the single pure resolver. `resolve-and-record-tool-access.mjs` wraps it with best-effort diagnostics. The order is fixed:

1. Malformed canonical tool key, or missing/invalid profile → deny (`hard_floor`)
2. `hardDenyReason` → deny (`hard_floor`)
3. project block, then global block → deny (applies in Unrestricted and to trusted servers too)
4. Sandboxed and `containment === 'outside'` → deny (`sandbox_boundary`)
5. project allow, then global allow → allow
6. Unrestricted → allow
7. trusted control plane → allow
8. `!requiresApproval` → allow (`sandbox_safe`)
9. `!userAvailable` → deny (`user_unavailable`); otherwise → prompt

Canonical tool keys are `builtin::<name>` or `mcp__<server>__<tool>`. Saved allows suppress the prompt only. They never cross containment or a floor.

**Hard floors** (`permissions/hard-floor.mjs::getToolHardDenyReason`) deny in both profiles:

- `CREDENTIAL_PATH_FLOOR` paths, for any access.
- `SECRET_PATH_FLOOR` paths, for destination or write-like tools (`config/secret-path-floor.mjs`).
- `danger.mjs` destructive bash patterns (`rm -rf`, `sudo`, `git push --force`, `git reset --hard`, `dd`, `mkfs`, `DROP TABLE`, …) and `dangerouslyDisableSandbox`.

**Entry points.** Every one of them feeds the same resolver:

- **`engine/pi-permission-middleware.mjs::wrapWithPermission`**
  - Applied by `query/compose-pi-tool-middleware.mjs` to every coding and custom tool, alongside the env-isolation and project-detect middleware.
  - Pi coding tools (`read/write/edit/bash/grep/find/ls`) and the safe custom tools (`knowledge_search`, `spawn_subagent`, `ask_user_question`, `todowrite`, `mcp`) are non-destructive here. They only hit the floor and block rules; their containment lives in §5.
  - Unknown non-MCP tools prompt.
  - Named `mcp__*` tools go through `decideMcpToolPermission`.
- **`permissions/canUseTool.mjs::createCanUseTool`** — the closure used by the sandbox prompt bridge, the `mcp` proxy gate (`engine/pi-tools.mjs`), the canvas bridge (`registerBridgeCanUseTool`), and the package adapter (`orion-pi-runtime/adapters/permissions.mjs`). It also routes `AskUserQuestion`. Unexpected errors deny.
- **`permissions/mcp-tool-decision.mjs::decideMcpToolPermission`** — the shared MCP adapter.
  - Trusted control plane = `BAKED_IN_TRUSTED_SERVERS` ∪ `internalServers`, minus any name also defined in external `.mcp.json` (`externallyDefinedServers`, the de-trust set).
  - External MCP calls always count as approval-sensitive.

**MCP path containment** (`engine/pi-sandbox/canonical-path-policy.mjs`):

- `enumerateResourceObligations(tool, input, {containmentRoot})` turns every declared path argument into `{capability, role, presentedPath, resolvedPath}`. Path arguments come from `collectPathArguments`. A copy produces source read + destination write; a move/rename produces source delete + source read + destination write.
- `containmentForObligations(obligations, root, {pathGrants})` returns `inside | outside | not_applicable`. An obligation covered by a grant counts as inside.
- In Sandboxed, an MCP path outside the root is denied at `sandbox_boundary` before any prompt is shown.

## 5. Native tool sandbox (`engine/pi-sandbox/`)

`createSandboxedPiTools` (`index.mjs`) builds the base tool set. It is called from `pi-session.mjs`, `pi-subagent-runner.mjs` (child wrappers in the child cwd) and `cron/context.mjs`. `ccw/cli/executor.mjs` builds its own policy variant.

It returns the six fs tools plus `bash` and initializes the OS sandbox. That OS sandbox is a process-global `SandboxManager` from `@carderne/sandbox-runtime`; it is re-initialized whenever the config hash changes.

**Policy** — `policy-loader.mjs::buildPolicy`; `fileRoot` is the session cwd:

- Roots come from `known-folders.mjs::resolveBuiltInRoots`:
  - **write:** the vault, OS temp (`os.tmpdir()` + realpath + `/tmp`, `/private/tmp`), and the user's existing Desktop/Documents/Downloads (XDG `user-dirs.dirs` on Linux). Folders are never created, and the home dir itself is never a root.
  - **read:** the write roots plus `~/.config`, `~/.cache`, `~/.local`.
- **Project root.** `createSandboxedPiTools` receives an explicit `projectRoot` from the trusted run-policy project binding (or the cron toolset’s explicit `projectPath`) and passes it to `buildPolicy`. A raw cwd alone never grants access; default background hosts may run from the installed app Resources directory. `known-folders.mjs::resolveProjectRoot` canonicalizes it (realpath) and adds it to **both** `allowRead` and `allowWrite`, so the file tools and the OS (Bash) profile treat the project as a Sandboxed root. It refuses a root that is too broad: relative/empty, the filesystem root, the home dir, or any ancestor of home. A refused project root is logged and stays prompt-first. `ccw/cli/executor.mjs` builds its own policy without `projectRoot`, so the CCW analysis policy is unchanged.
- `hardDenyRead = CREDENTIAL_PATH_FLOOR`; `denyWrite = hardDenyWrite = SECRET_PATH_FLOOR`.
- Network `allowedDomains`: the Orion worker, provider APIs, npm/pypi, GitHub.
- A user override (`options.capabilities.pi_sandbox`) can only **add** allow entries. The floors are never read from user configuration. No production code currently sets `pi_sandbox` (no Rust or UI writer was found), so in practice only the built-in roots apply.

**File tools** (`fs-wrappers.mjs` → `canonical-path-policy.mjs::assessPathAccess`):

- Relative paths resolve against the containment root, never `process.cwd()`. Every symlink hop is resolved, and a nonexistent leaf resolves through its longest existing ancestor. Containment is sibling-prefix safe.
- Decision order (non-negotiable):
  1. hard floor / denyWrite → throw, never promptable
  2. inside the containment root **and** listed in `allowRead`/`allowWrite` → allow (the trusted project binding is listed via `projectRoot`; raw cwd alone grants nothing)
  3. under a built-in/user root (symlink-walked from that root) → allow
  4. matching path grant: exact capability; a file grant matches the identical path; a directory grant matches the dir plus direct children, or all descendants when recursive; lexically matched without following symlinks from the grant → allow
  5. anything else → prompt through the bridge (`prompt-bridge.mjs`) as the synthetic tool `pi-sandbox-read` / `pi-sandbox-write`, carrying a `resourceObligations` entry
- Unrestricted skips steps 2–5 but still enforces step 1.
- `edit` checks write only, so it raises one prompt, not two.
- The in-process check is the only boundary for these tools: they run inside the sidecar process, not under the OS sandbox.
- Pre-prompt canonicalization is **advisory**. A `realpath` check followed by a later path mutation is still the execution model. Bound tickets / no-follow re-open, the MCP broker-or-deny contract, and stdio MCP process containment are #587 Phase C3.

**Bash** (`bash-wrapper.mjs`, a custom `BashOperations.exec`):

1. First token is in `deniedCommandPrefixes` → refuse with exit 126.
2. Unrestricted → `wrapWithCredentialFloor` (a standalone macOS `sandbox-exec` profile denying the floors). Where `isCredentialFloorAvailable()` is false (everything but macOS) → refuse with exit 126 ("Shell commands are not available on this platform yet").
3. Sandboxed and `isSandboxAvailable()` (macOS sandbox-exec / Linux bwrap + ripgrep) → `wrapCommand` with `toSandboxRuntimeConfig(policy)`. That config adds absolute `~/.ssh`, `~/.aws`, … paths to `denyRead`, because ASRT treats `denyRead` entries as literal paths, not globs.
4. Otherwise → if the credential floor is unavailable (Windows, Linux without bwrap) refuse with exit 126 **without prompting**; on macOS, a `pi-sandbox-bash` prompt per command and, if approved, `wrapWithCredentialFloor`.

Each path applies exactly one `sandbox-exec` layer; nesting fails with EPERM.

There is **no CLI bypass**. Enabled native CLIs (`orion`, `ccw`, …) run inside the sandbox like any other command. `commandPrefixBypass` is accepted by `createSandboxedPiTools` but ignored by the bash wrapper and never supplied in production.

Bash env: Pi passes `getShellEnv()` (the sidecar's whole `process.env`) as `caller_env`, so the `buildSafeChildEnv('pi-bash')` base is effectively replaced by the sidecar env. Inheriting it is deliberate (2026-11-11 decision: user tooling needs `HOME`, the user's `PATH`, etc.); the strip list is the boundary. The wrapper then runs `env-hardening.mjs::validateHostEnv`, which:

- strips `config/env-strip.mjs` `ENV_STRIP_LIST` + `ENV_STRIP_PREFIXES` (Orion auth tokens, every `engine/pi-providers.mjs` `PROVIDER_ENV_MAP` key including `AI_GATEWAY_API_KEY`/`AZURE_OPENAI_API_KEY`/`ZAI_API_KEY` plus `AZURE_OPENAI_BASE_URL`, `ANTHROPIC_BASE_URL`, `LD_PRELOAD`/`DYLD_*`, `NODE_OPTIONS`, …). A drift guard in `tests/unit/sidecar/pi-sandbox/env-hardening.spec.ts` fails if a new provider key is not stripped. `MUAPI_API_KEY` (a dev-only fallback Rust forwards from its own env) is deliberately left in: `orion media workflow|agent` reads it from Bash;
- hardens `PATH`, dropping Downloads/Desktop/tmp entries and unknown `$HOME` dirs.

Separately, `engine/pi-hooks.mjs::createEnvIsolationMiddleware` prefixes every command with `unset <ENV_STRIP_LIST>`. It then exports the current turn's `ORION_CLI_CONFIG` / `ORION_MEDIA_CREDS` so the `orion` CLI works. Without this stripping, `pip`, `npm` and `curl` would route through Orion's proxy and fail with 403.

## 6. Prompt wire contract (#587 Phase A)

Shapes are pinned by `tests/fixtures/permission-wire/*.json` and asserted from both sides: `tests/unit/sidecar/permissions/permission-wire-contract.spec.ts` and `src-tauri/tests/permission_wire_contract.rs`.

| Direction | Producer → consumer | Shape |
| --- | --- | --- |
| Node → Rust | `permissions/permission-request-event.mjs` → `SidecarEvent::PermissionRequest` | `{type:'permissionRequest', id, requestId, toolId, toolName, toolKey, serverName, projectPath, accessMode, input, dangerLevel, dangerPatterns, conversationId, resourceObligations}` — optional fields are an explicit `null`; each obligation is `{capability, presentedPath, resolvedPath, scopes}` |
| Rust → Node (once) | `SidecarCommand::PermissionResponse` → `permissions/pending.mjs` | `{type:'permissionResponse', requestId, allowed, message}` — the `allowed` boolean is the contract (`decision:'allow'` is a legacy alias that is accepted but never emitted) |
| Rust → Node (durable) | `permissionPrepare` → `permissionCommit` / `permissionAbort` (each answered by `permissionPrepared`) | prepare returns a `prepareToken`; commit/abort echo it |
| UI → Rust | `src/lib/ipc/permission.ts` → `commands::permission::PermissionScope` | `{kind:'project', projectPath, target?}` or `{kind:'global', target?}`; `target` is `'file' \| 'directory'` (path grants only) |

Invariants:

- Every prompt registers its owning query with `waitForPermissionResponse(id, {ownerRequestId, conversationId})`. `query/interrupts.mjs::handleInterrupt` sweeps them through `cancelPermissionResponsesForOwner`. `Interrupt` is the cancel command Rust actually sends. It then aborts the turn: `interrupt()` when the handle has one, otherwise `close()` (a Pi chat turn registers only `close: () => controller.abort()`; #665). The lifecycle, not the handler, emits `cancelled`.
- `conversationId` on the event is advisory. `registry/routing.rs::resolve_permission_conversation_id` adopts the routed id when the payload is null, accepts an equal one, and rejects a mismatch.
- The only re-emit site is the registry route. The legacy `SidecarManager` arm for `permissionRequest` is a no-op. `respond_to_permission` answers only through `AppState.pending_permissions` (`PendingPermissionRequest`, which owns `tool_key`, `project_path` and `resource_obligations`) plus the registry.
- `toolId` is the Pi tool-call id when it is known; otherwise `null`, and the UI claims no tool card. `accessMode` renders as a badge in `PermissionHeader`.
- `events.rs` is hash-pinned by `src-tauri/dormant-sidecar/active-database-dormancy-manifest.json`. Re-pin it in the same change: `npm run check:active-db-authority-dormancy`.

## 7. Persistence: tool rules vs path grants (`respond_to_permission`)

`commands/permission.rs::respond_to_permission(conversation_id, request_id, decision, persistence, scope, message)` behaves as follows:

- `deny` + `always` is refused. Durable blocks come only from Settings (`save_tool_access_block`).
- A project scope must equal the pending record's `project_path`.
- **Grantable path prompt** (every pending obligation offers a durable scope and target) + `always` → **path grant**, never a tool rule.
  - Every obligation must offer the chosen scope and target. `OFFERED_PATH_SCOPES` is `once/project/global`.
  - `path_grants.rs::derive_grant_target` takes the path from the **pending record**, never from the renderer. `file` means the exact offered resource; `directory` means an offered parent folder. The observed kind and offered targets come from the pending record, never a new stat at click time. Home, its ancestors and filesystem roots cannot be grant roots.
  - Each row of `path_access_grants` (migration 0065) is one canonical resource × one capability (`read | write | delete`, none implying another) × one scope (`project`, or `global` = `__global__`).
  - Rows are staged as `pending`, the sidecar waiter is prepared, then rows are activated and committed. Request-bound rows are rolled back on every failure path.
  - Grants are revocable in Settings → Advanced → "File and folder access" (`query_path_grants` / `revoke_path_grant`).
- **Non-path prompt** + `always` → a `tool_access_rules` allow row, using the same stage → prepare → activate → commit protocol (`access_policy::stage_pending_allow` / `activate_pending_allow` / `rollback_request_bound_allow`). It is refused if an active block exists.
- `once` → a plain `PermissionResponse`.

UI (`src/components/chat/permission/`):

- `PermissionExpanded::buildPathGrantItems` offers "Always allow this file" and "Always allow this folder" in the project scope by default. "Always allow this folder everywhere" is the explicit second gesture.
- A multi-resource prompt offers only the scopes every obligation offers (`commonDurableScopes`).
- Non-path prompts keep the tool-wide "Always allow in this project / everywhere" (`PermissionActions`).
- `ResourcePreview` renders the resource and capability.

`canUseTool` passes `activeRules: []` for `pi-sandbox-*` prompts: a tool rule is never a path grant. A non-path sandbox prompt (`pi-sandbox-bash`, `pi-sandbox-network`) is therefore **Allow once only**: `PermissionExpanded` offers no "Always allow" for it (`types.ts::isSandboxSyntheticTool`), and `respond_to_permission` refuses `always` for those tool keys (`permission.rs::is_sandbox_prompt_tool_key`), so an inert rule can never be saved.

## 8. Background runs (cron, autopilot, dream/distillation, bot)

Cron and autopilot mint their authority with `permissions/background-policy.mjs::mintBackgroundRunPolicyContext`, using `userAvailable: false`. They load `loadBackgroundRuleSnapshot` / `loadBackgroundPathGrantSnapshot` (`rule-snapshot-store.mjs`), so saved rules and grants still apply. Dream-cycle and memory-distillation also use `mintBackgroundRunPolicyContext`.

The bot works the same way. `bot/bot-service.mjs::buildBotQueryCommand` loads the global rule snapshot and the global path-grant snapshot (`projectPath: null`), and `composeBotRunPolicyAuthority` builds a Sandboxed, `userAvailable: false` authority from both, so "Always allow this folder everywhere" applies to bot runs as it does to cron. The bot can never mint a grant.

Every would-be prompt denies (`user_unavailable`). The sandbox uses `createNoUserBridge`, and `pi-session.mjs` treats `sessionType === 'cron'` or a missing `canUseTool` as no-user. Hard floors still apply. Nothing ever hangs waiting on a prompt.

## Gotchas

- **New runtime path → `known-folders.mjs`, not `additionalDirectories`.** To make a path usable without prompts in Sandboxed, add it to `resolveBuiltInRoots`. That one list feeds both the in-process fs check and the OS profile. Without it:
  - file tools prompt;
  - Bash gets an OS-level "operation not permitted" (annotated by `annotateStderr`). `additionalDirectories` no longer exists in the runtime.
- **A too-broad cwd is not a project root.** If the session cwd is `/`, the home dir or an ancestor of home, `resolveProjectRoot` refuses it: file-tool access there prompts until the user grants the file or folder, and Bash writes there fail at the OS level (grants do not reach the OS profile).
- **Path grants do not reach the OS profile.** A path grant allows the in-process file tools only; Bash under ASRT still sees just the policy roots (built-in roots + project root). A granted folder outside those roots is readable/writable by the file tools but not by Bash.
- **No Bash off macOS (yet).** The standalone credential floor is a macOS `sandbox-exec` profile. Wherever Bash would need it (Unrestricted, or Sandboxed without an OS sandbox), Windows and bwrap-less Linux refuse up front with exit 126, without prompting. Sandboxed Linux works only through ASRT (bwrap + ripgrep). Note `runSandboxed` also spawns `/bin/sh`, so real Windows support needs a platform shell as well as a floor.
- **The registry wrapper must forward all three `canUseTool` args.** `build-permission-context.mjs::canUseToolWithRegistry(toolName, input, options)` passes `{toolCallId, resourceObligations}` through; dropping it makes interactive prompts lose their tool card (`toolId: null`). Pinned by `tests/unit/sidecar/query/build-permission-context.spec.ts`.
- **Dead Claude-SDK leftovers still in the tree:** `query/build-sandbox-and-env.mjs` (`buildSandboxAndEnv`, `BUILT_IN_CLI_EXCLUSIONS` — no production callers) and `handler.mjs::createEnvIsolationHook` (no callers). Do not treat their comments as current behaviour.
- **Dirs pre-created at launch.** `src-tauri/src/sidecar/config.rs` creates `bin`, `uv-cache`, `python`, `fastembed`, `sdk-sessions`, `context`, `runtime`, `skill-venvs`, `skill-node` and `tools` under app data on every launch, because `uv` fails if they are missing.

## External MCP exposure (assembled in `query/neutral-mcp-catalog.mjs`)

- **Connect deadline.** `ExternalMcpManager#connectWithDeadline` (`engine/external-mcp-manager.mjs`) bounds `connect` plus initial `listTools`.
  - Default `CONNECT_DEADLINE_MS = 8000`. The constructor option `connectTimeoutMs` takes priority, then the env var `ORION_MCP_CONNECT_TIMEOUT_MS`.
  - On timeout it tears down the transport, engages the 60s failure backoff, calls `clearPendingTransport`, records a status, and resolves `null`.
- **Pipeline (fixed order):**
  1. `filterChatDisabledServers` (`lib/mcp-chat-filter.mjs`) drops `chatEnabled: false` entries. Interactive only; set via `set_mcp_server_chat_enabled`.
  2. Cron uses `filterCronUnsafeServers` instead, which strips HTTP/OAuth servers.
  3. `detectBrokenOAuth` (`engine/mcp-oauth/claude-header-injection.mjs`) finds servers whose token exists but is unreadable or unrefreshable, and `filterUnhealthyServers` drops them. Never-authed servers stay.
  4. `filterProbeUnhealthyServers` drops servers the probe snapshot marks unhealthy.

  The loaded config is never mutated. `externallyDefinedServers` is computed from the raw config.
- **Lazy exposure.** When the flattened external tool count exceeds `ORION_MCP_FLATTEN_MAX` (default 60), `engine/mcp-bridge.mjs` registers the lazy `mcp` proxy (search → describe → call; `forceExternalProxy`) instead of flattening.
- **Logging.** The `[mcp-measure]` log line still says "→ Claude SDK" (byte-identical for log consumers); it describes the Pi session.

## Key files & tests

- **Sidecar:** `permissions/` (`decide-tool-access`, `canUseTool`, `mcp-tool-decision`, `hard-floor`, `danger`, `run-policy-context`, `background-policy`, `rule-snapshot-store`, `pending`, `permission-request-event`), `engine/pi-permission-middleware.mjs`, `engine/pi-sandbox/` (`index`, `canonical-path-policy`, `fs-wrappers`, `bash-wrapper`, `policy-loader`, `known-folders`, `path-policy`, `sandbox-runtime`, `prompt-bridge`, `env-hardening`), `config/secret-path-floor.mjs`, `config/env-strip.mjs`.
- **Rust:** `src-tauri/src/commands/permission.rs`, `path_grants.rs`, `access_policy.rs`, `unrestricted_consent.rs`, `commands/chat.rs` (`send_message`).
- **UI:** `src/components/chat/permission/`, `src/components/chat/ModeControl.tsx`, `src/components/settings/AdvancedSection.tsx`.
- **Tests:** `tests/unit/sidecar/pi-sandbox/*.spec.ts`, `tests/unit/sidecar/permissions/*.spec.ts`, `tests/unit/sidecar/bot/bot-run-policy-grants.spec.ts`, `tests/unit/sidecar/engine/pi-permission-*.spec.ts`, `tests/integration/sidecar/pi-native-fs-tools.spec.ts`, `src-tauri/tests/permission_wire_contract.rs`.

## C2 review integration

C2 review fixes (2026-09-08, the post-merge `/code-review` pass): (1) an in-root path that no allow list names (a project registered outside the vault) now falls through to the grants before it prompts, so "Always allow this folder" works inside such a project; (2) MCP obligations classify their verb through an explicit vocabulary (`READ_LIKE` / `WRITE_LIKE` / `DELETE_LIKE`, exported `capabilityFor`) and an unknown verb is a **mutation**, so a read grant never contains `truncate`/`rm_*`/anything unrecognised; destructive and move stems also match lowercase compounds such as `deletefile` and `movefile`, so a write grant cannot authorize a delete; (3) `findMatchingPathGrant` compares lexically on canonical paths (no-follow) — a grant root later replaced by a symlink stops matching instead of being followed; (4) obligations carry the observed `kind` and the grant `targets` the runtime OFFERS (`offeredGrantTargets`: a folder only as itself, a file as itself or via its parent unless that parent is the home dir, an ancestor of home, or a root); Rust `derive_grant_target` validates the chosen target against the pending record and never stats the path at click time, and `is_forbidden_grant_root` refuses the home dir, its ancestors, and filesystem roots as grant roots; (5) only the native sandbox prompts pass `scopes: OFFERED_PATH_SCOPES` — MCP / custom-tool prompts stay `once` on the wire and persist through tool rules (the UI offers the tool-wide items for them), while `builtin::pi-sandbox-*` prompts with no grantable target are Allow-once only in Rust and the UI; (6) `stage_pending_grants` refuses a `pending` row owned by another in-flight request and records a widening (file → recursive folder) that `activate_pending_grants` applies only once the exact prompt is prepared; (7) `send_message` loads rules and grants by one canonical policy scope key (the authority's project, i.e. the workspace root for an ad-hoc chat), so a project-scoped grant minted from that prompt is actually loaded next turn; (8) grants reach the `mcp` proxy gate (`buildPiCustomTools` forwards `pathGrants`), the background `canUseTool` (`buildBackgroundCanUseTool`), and the bot entrypoint (`loadBackgroundPathGrantSnapshot`).

### Background scope versus sandbox write authority

`RunPolicyContext.projectPath` remains the canonical rule/grant scope and may fall back to a background run's containment directory. It is not by itself a sandbox write grant. The internal `sandboxProjectRoot` is null for background runs without an explicit project binding; the session and subagent sandbox constructors use this field. Children preserve it without widening, and it participates in the policy identity so cached sessions cannot reuse broader authority. The field is derived during trusted minting, not accepted from the wire.
