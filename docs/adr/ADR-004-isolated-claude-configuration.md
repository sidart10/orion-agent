# ADR-004: Isolated `.claude/` Configuration (Superseded)

## Status

Superseded on 2026-07-27 (Spec 9, [ADR-008](ADR-008-pi-only-runtime.md)). The
isolation goal stands; the mechanism is Pi's hermetic resource loader,
described in
[orion-isolation-architecture.md](../architecture/orion-isolation-architecture.md).
Every mechanism the body names (`.claude/settings.orion.json`,
`hook-adapter.mjs`, `agent-loader.mjs`, the SDK `settingSources` option) is
gone. Runtime config now lives in `prompts/` plus the vault and plugin layers;
`.claude/` is the developer harness for working on Orion, not the shipped
runtime. The body below is the original decision record; see
"Post-decision corrections" at the end for what the code does now.

## Date

2026-02-14

## Context

Users of Orion Butler may also use Claude Code CLI, Cursor, Windsurf, or other AI tools that store configuration in `~/.claude/`. If Orion picks up these global configurations, it could exhibit unpredictable behavior, and conversely, Orion's configuration could interfere with users' existing tool setups.

## Decision

Orion loads **only project-scoped configuration** and never falls back to global `~/.claude/`:

| Component | Source | Isolation Mechanism |
|-----------|--------|---------------------|
| Skills | `.claude/skills/` (project only) | `settingSources: ['project']` in SDK query call (not `['user', 'project']`) |
| Agents | `.claude/agents/` (project only) | `loadFilesystemAgents()` reads project dir only, no global fallback |
| Hooks | `.claude/settings.orion.json` | `hook-adapter.mjs` candidate list omits `$HOME/.claude/settings.json` |
| MCP Servers | `.mcp.json` (project only) | `loadMcpConfig()` reads project dir only |

The hooks configuration file is named `settings.orion.json` (not `settings.json`) to make the isolation explicit. It currently defines hooks for `UserPromptSubmit`, `Notification`, and `PostToolUse` lifecycle points.

## Consequences

### Positive
- End users' workflows are never polluted by Orion's configuration
- Orion behaves identically whether or not the user has `~/.claude/` configured
- Orion ships with exactly what it needs -- no external dependencies on global state

### Negative
- Users cannot share skills or agents between Orion and Claude Code CLI
- Any useful global configuration must be duplicated into the project

### Neutral
- Environment variables (API keys) and system permissions (Tauri capabilities) remain user-level, handled by Cloudflare Worker proxy and `capabilities/default.json` respectively

## Alternatives Considered

### Load global + project (SDK default)
The SDK default is `settingSources: ['user', 'project']`, which merges global and project settings. Rejected because users' custom hooks, skills, or agents could cause unexpected behavior in Orion.

### Namespace isolation (prefix filtering)
Load global config but filter to Orion-prefixed items. Rejected as fragile -- new SDK features would need continuous filtering updates.

## References

- `.claude/settings.orion.json` -- Orion-specific hooks configuration
- `docs/architecture/orion-isolation-architecture.md` -- Full isolation documentation
- `src-tauri/sidecar/query/handler.mjs:526` -- `settingSources: ['project']`
- `src-tauri/sidecar/hook-adapter.mjs` -- No global fallback in candidates
- `src-tauri/sidecar/agent-loader.mjs` -- Project-only agent loading

The References list above is historical: `.claude/settings.orion.json`, `hook-adapter.mjs` and `agent-loader.mjs` no longer exist, and `query/handler.mjs` no longer passes `settingSources`. Of these references only `docs/architecture/orion-isolation-architecture.md` is current.

## Post-decision corrections (verified 2026-11-11)

- Skills, `settingSources: ['project']`: the SDK option no longer exists on the Pi path. The one remaining occurrence, `settingSources: ['user']` in the bot query that `bot/bot-service.mjs` builds, is a leftover field that no sidecar code reads. Pi's resource loader is hermetic: `buildOrionRuntimeLoader` in `src-tauri/sidecar/engine/orion-runtime-package.mjs` passes an empty Orion-owned `agentDir` (`resolveHermeticAgentDir`, which blocks discovery under `~/.pi/agent`) and `noContextFiles: true`; the `DefaultResourceLoader` in `engine/pi-session.mjs` uses `ensureNullAgentDir()` and supplies context files only through `agentsFilesOverride` (`loadOrionContextFiles`). Skill roots come from `skillDiscoveryRootsFor` in `src-tauri/sidecar/lib/paths.mjs`.
- Agents, `.claude/agents/` via `loadFilesystemAgents()`: top-level chat agents resolve per query through `resolveAgentLayered` (`src-tauri/sidecar/agents/loader.mjs`) from three layers, lowest to highest: built-in `prompts/agents/<slug>/`, plugin-contributed, and user `<vault>/agents/<slug>/`. Subagent dispatch reads its own catalog through `loadAgentCatalog` (`src-tauri/sidecar/engine/pi-agent-loader.mjs`). Neither reads `~/.claude/agents/`. Contract: `docs/architecture/agents-as-first-class-entities.md`.
- Hooks, `.claude/settings.orion.json` read by `hook-adapter.mjs`: hooks load from `prompts/settings.json` through `loadHooksConfig` in `src-tauri/sidecar/engine/pi-hook-adapter.mjs`. That file defines `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `Stop` and `SessionStart` groups.
- MCP servers, "`.mcp.json` (project only)": `loadMcpConfig` (`src-tauri/sidecar/config/mcp-loader.mjs`) reads the app-root `.mcp.json` (none ships), `.claude/mcp_config.json` only when `ORION_DEV=1`, and last the vault `.mcp.json` at `ORION_VAULT_ROOT` that Settings writes, so user entries win the merge.
- `CLAUDE_CONFIG_DIR`: no live code path sets it. Its only setter is `buildSandboxAndEnv` in `src-tauri/sidecar/query/build-sandbox-and-env.mjs`, which no production code calls (only unit tests import it); `resolveAgentsDir` in `engine/agent-model.mjs` reads it only as an optional override before falling back to `prompts/agents`.
