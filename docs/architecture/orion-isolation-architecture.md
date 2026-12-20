> Last verified against code: **2026-11-11**.

# Orion Isolation Architecture

**Context:** Orion's runtime does not load the user's global AI-tool configuration (Claude Code, Pi, Cursor and similar), and it keeps its own runtime configuration apart from the developer's Claude Code workspace in this repo.

Sidecar paths below are relative to `src-tauri/sidecar/`.

## The Two Isolation Boundaries

### Boundary 1: Orion vs. User's Global Config
Users may have `~/.claude/`, `~/.pi/agent/` or `~/.agents/skills` with custom agents, skills, hooks and extensions. A query never loads them as Orion configuration. The few places where Orion reads or writes those trees for another purpose are listed under [What's NOT Isolated](#whats-not-isolated).

### Boundary 2: Orion Runtime vs. Developer Workspace
`.claude/` in the project root is the **developer's** Claude Code workspace (rules, permission allowlist, launch targets). Orion's runtime agents, skills, hooks and prompts live in `prompts/`, not in `.claude/`.

## Architecture

Every query runs in-process on the **Pi SDK** (`@earendil-works/pi-coding-agent`), constructed by `engine/pi-session-host.mjs` (the Claude Agent SDK runtime was removed in Spec 9, ADR-008). Isolation comes from handing Pi an explicit `DefaultResourceLoader` that disables Pi's own filesystem discovery and supplies only Orion-owned paths. There are two loaders:

- **Package loader (production default)** — `buildOrionRuntimeLoader()` in `engine/orion-runtime-package.mjs`, used whenever the host's `packageProfile` is `"standard"` (the default in `runPiSession`) and its `toolProfile` is not `"none"`. Settings: a hermetic `agentDir` from `resolveHermeticAgentDir()` (`{ORION_APP_DATA_DIR}/pi-null-agent`, or `tmpdir()/orion-pi-null` when that variable is unset, so `~/.pi/agent/*` is never read); an in-memory `SettingsManager` whose only package is the bundled `orion-pi-runtime/` package, with `projectTrusted: false` (no `cwd/.pi/*` legs); a path-origin `skillsOverride` (`createPackageOriginSkillsFilter`) that keeps only skills under the package root or the explicit `additionalSkillPaths`, which drops Pi's unconditional `~/.agents/skills` leg; `noContextFiles: true`; `noThemes: true`; `noPromptTemplates: true`; `systemPromptOverride` and `agentsFilesOverride` supplied by the host.
- **Inline loader** — built in `engine/pi-session.mjs` only when no `runtimePackage` is threaded: `runPiCompletion` (passes `runtimePackage: null`) and utility sessions that pass `packageProfile: 'none'` (the CCW sub-query in `ccw/services/ccw-subquery.mjs`). Settings: `agentDir: ensureNullAgentDir()`, `noExtensions`, `noThemes`, `noPromptTemplates`, explicit `additionalSkillPaths`, `systemPromptOverride`, `agentsFilesOverride`.

### What Gets Loaded

| Component | Source | Loader |
|-----------|--------|--------|
| **Agents** | `prompts/agents/<slug>/` (folder-per-agent; list with `ls prompts/agents`) + plugin-contributed agent dirs + `<vault>/agents/` | `loadAgentCatalog()` in `engine/pi-agent-loader.mjs` (called from `engine/pi-session-host.mjs`, `engine/pi-host-services.mjs` and `engine/pi-tools.mjs`); per-query layering by `resolveAgentLayered()` in `agents/loader.mjs` |
| **Skills** | `prompts/skills/*/SKILL.md` + `<vault>/.orion/skills/` + enabled-plugin skill dirs | `skillDiscoveryRootsFor()` in `lib/paths.mjs` returns the first two; `runPiSession` appends the plugin dirs; the list becomes Pi `additionalSkillPaths`, trimmed by `engine/pi-skills-budget.mjs` |
| **Hooks (settings)** | `prompts/settings.json` (`command` hooks only) | `loadHooksConfig()` in `engine/pi-hook-adapter.mjs` reads `$CLAUDE_PROJECT_DIR/prompts/settings.json` (fallback: the repo-relative `prompts/settings.json`); `createOrionHookExtension()` maps the hooks onto Pi extension events. In package mode the host loads the config and the package extension (`orion-pi-runtime/extensions/orion-runtime.mjs`) installs it; in inline mode `engine/pi-session.mjs` installs it. `hookProfile: 'none'` suppresses the package-mode hooks (the host passes `hooksConfig: {}`) and the inline factory only when `piAgentQuery` receives it directly (`runPiCompletion`); a `runPiSession` caller with `packageProfile: 'none'`, such as CCW sub-queries, still gets the inline hooks because `runPiAgentQuery` (`engine/pi-query-lifecycle.mjs`) does not forward `hookProfile`. See [hooks.md](hooks.md#which-runs-load-hooks) |
| **Tool middleware** | env isolation and PARA project detection (`engine/pi-hooks.mjs`), permission checks (`engine/pi-permission-middleware.mjs`) | Composed by `query/compose-pi-tool-middleware.mjs`; project detection is added only when a vault root is known |
| **MCP Servers** | `<orionDir>/.mcp.json` + `<vault>/.mcp.json` (+ `<orionDir>/.claude/mcp_config.json` only when `ORION_DEV=1`) | `loadMcpConfig()` in `config/mcp-loader.mjs`, called from `query/neutral-mcp-catalog.mjs`; the vault file is read last so its entries win |
| **System Prompt** | `prompts/system/*.md`, joined in filename order, skipping files whose `engines:` frontmatter excludes `pi` (today `08-tools.md`, which is `engines: claude`) | `loadFullSystemPrompt(promptsDir, { engine: "pi" })` in `src-tauri/sidecar/prompts/loader.mjs` (filter: `engineAllows`) → `buildOrionSystemPrompt()` in `engine/pi-system-prompt.mjs` → `systemPromptOverride` |
| **Context files** | In the query cwd, the first of `CLAUDE.md`, `AGENTS.md`; at the vault root (when it differs from the cwd), the first of `AGENTS.md`, `CLAUDE.md` | `agentsFilesOverride`, explicit, no walk-up. Package path: `loadContextFilesForDigest()` in `engine/pi-session-host.mjs`; inline path: `loadOrionContextFiles()` in `engine/pi-session.mjs` (the two are deliberate duplicates) |

> **Project `.claude/rules/` are not loaded.** Orion still scaffolds `<project>/.claude/rules/` (`para/operations.mjs`, `cli/lib/para-entity.mjs`), but no query code reads them. `cwd` is the user's PARA project dir (project sessions) or the vault root (ad-hoc sessions), never the developer repo root, so the developer's `.claude/` is never seen either.

### Per-query runtime config dir

`query/build-query-context.mjs` creates a per-conversation dir with `ensureRuntimeConfigDir()` (`query/session-config.mjs`) at `{appDataDir}/session-config/{conversationId}/` (an invalid conversation id falls back to `<orionDir>/prompts`). The shared builder `ensureConfigDir()` links skills (built-in, user and plugin), links flat agent `.md` files with `linkAgentFiles()`, merges `prompts/settings.json` with `<orionHome>/.orion/settings.json`, links `agent-memory/` to `<orionHome>/.orion/agent-memory`, and links `plugins/` to `{appDataDir}/shared-plugins`.

Pi does not read this dir. Its one consumer is subagent keyword detection: `build-query-context.mjs` lists the `.md` files in its `agents/` and passes the names to `initAgentKeywords()`. Because `linkAgentFiles()` skips directories, the folder-per-agent built-ins never appear there; the scan sees only flat `.md` agents (for example skill-internal or plugin agents). Folder-agent keywords are registered separately by `registerAgentKeywords()` in `engine/pi-session-host.mjs` from the loaded agent catalog.

`CLAUDE_CONFIG_DIR` is set on no live path. Its only setter, `query/build-sandbox-and-env.mjs`, has no production importer (only unit specs import it), and Rust spawns the sidecar with a cleared environment, so `resolveAgentsDir()` in `engine/agent-model.mjs` falls back to `prompts/agents` under the sidecar process cwd. `ensureSessionConfigDir()` (the `{appDataDir}/sdk-sessions/…` variant) has no production caller; `query/handler.mjs` only re-exports it, and unit specs still call it.

## Directory Responsibilities

```
.claude/                          ← Developer's Claude Code workspace
├── rules/                        ← path-scoped development rules (for Claude Code)
├── settings.json                 ← permission allowlist (no hooks)
└── launch.json                   ← preview_start targets

prompts/                          ← Orion runtime config
├── settings.json                 ← Orion runtime command hooks
├── agents/<slug>/                ← built-in agents (folder-per-agent)
├── skills/*/SKILL.md             ← built-in skills
├── system/*.md                   ← system prompt parts
└── system-reminders/*.md         ← conditional reminders
```

`prompts/` also holds `craft/`, `design-systems/`, `design-templates/`, `rules/` and `tasks/` (see `AGENTS.md`).

## Why This Matters

1. **End users** do not get Orion agents or skills in their own tools unless they install a pack (below).
2. **Orion** does not break when the user has conflicting configurations.
3. **Developers** can use Claude Code on this repo without Orion skills or agents interfering.
4. **Distribution** — Orion ships exactly what it loads.
5. **No confusion** — `.claude/` is for development, `prompts/` is for the Orion runtime.

## What's NOT Isolated

- **Environment variables** — Rust spawns the sidecar with a cleared environment plus only the names in `SECRET_HOST_FIELDS` / `NONSECRET_HOST_FIELDS` and the `ORION_CONNECTOR_*` connector keys (`is_manifest_host_field` in `src-tauri/src/sidecar/config.rs`); some of those values, such as a local `ANTHROPIC_API_KEY`, are read from the app's own environment. Orion-internal variables are kept out of user Bash commands twice: `validateHostEnv` (`engine/pi-sandbox/env-hardening.mjs`) deletes `ENV_STRIP_LIST` and `ENV_STRIP_PREFIXES` (`config/env-strip.mjs`) from the Bash env, and `createEnvIsolationMiddleware()` in `engine/pi-hooks.mjs` prepends `unset` of `ENV_STRIP_LIST` (re-exported from `query/handler.mjs` as `ORION_INTERNAL_ENV_VARS`). Details: [child-process-environment.md](child-process-environment.md).
- **System permissions** (Tauri capabilities) — defined in `src-tauri/capabilities/default.json`.
- **Agent and skill pack installs** — when invoked, the Rust commands `install_agent_pack` and `install_skill_pack` (`src-tauri/src/commands/onboarding.rs`; registered, with wrappers in `src/lib/ipc/onboarding.ts`, but no frontend caller today) run `onboarding/agent-pack-installer.mjs` and `onboarding/skill-pack-installer.mjs`. With the `claude` target they copy Orion's agents to `~/.claude/agents/orion/` and skills to `~/.claude/skills/orion/`; the skill installer's `codex` target copies skills to `~/.codex/skills/`. These write into the user's global config; they never read from it.
- **CCW session discovery** — `ccw/cli/session-discovery.mjs` reads Claude Code transcripts under `~/.claude/projects/<encoded-cwd>/` to resume external CLI sessions.

## Related docs

This doc covers *config* isolation; runtime permissions are elsewhere.

- [sdk-sandbox-and-permissions.md](sdk-sandbox-and-permissions.md) — tool access, the Bash sandbox and path containment
- [ADR-004-isolated-claude-configuration.md](../adr/ADR-004-isolated-claude-configuration.md) — the original isolation decision
- [orion-pi-runtime.md](orion-pi-runtime.md) — the bundled `orion-pi-runtime/` package the package loader installs
- [child-process-environment.md](child-process-environment.md) — what each child process receives
- [hooks.md](hooks.md) — the runtime hook inventory
- [mcp-config-pipeline.md](mcp-config-pipeline.md) — how MCP config files are loaded and filtered
- [agents-as-first-class-entities.md](agents-as-first-class-entities.md) — agent folders and the two loaders
