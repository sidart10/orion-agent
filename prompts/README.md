# Orion Prompts

`prompts/` is Orion's runtime configuration: the persona, reminders, agents, skills, hooks and design resources the shipped app loads. It is product content, not developer configuration (that lives in `.claude/`). Editing a file here changes what users get.

The Rust host passes the app root to the sidecar as `CLAUDE_PROJECT_DIR` (`configure_sidecar_env` in `src-tauri/src/sidecar/config.rs`): the repo root in development, the Tauri resource directory in a packaged build. Sidecar code reads `prompts/` under that root (`bundledPromptsDir()` in `src-tauri/sidecar/lib/paths.mjs`, or `join(orionDir, "prompts")` in the engine). Rust commands resolve it with `resolve_prompts_dir` in `src-tauri/src/commands/capability.rs`.

## Directories

| Path | What it holds | Loaded by | Shipped |
| --- | --- | --- | --- |
| `system/` | Orion's system prompt, one Markdown file per section, read in filename order | `src-tauri/sidecar/prompts/loader.mjs` (`loadFullSystemPrompt`, `loadToolsDoc`, `loadGuardrails`), called from `engine/pi-session-host.mjs`, `cron/context.mjs`, `autopilot/dispatcher.mjs` and `engine/pi-subagent-runner.mjs` | yes |
| `system-reminders/` | Per-turn reminder templates with `${VAR}` placeholders | `loadAllReminderTemplates` / `loadReminderTemplate` in `src-tauri/sidecar/prompts/loader.mjs`, called from the hooks under `src-tauri/sidecar/hooks/`; `engine/pi-session-host.mjs`, `cron/context.mjs` and `autopilot/dispatcher.mjs` also read `pi-mcp-proxy-translation.md` directly | yes |
| `agents/` | Built-in agents, one folder per slug (`AGENTS.md`, `config.yaml`, optional `SOUL.md` / `MEMORY.md`) | `resolveAgentLayered()` in `src-tauri/sidecar/agents/loader.mjs` (lowest layer; plugin and vault agents replace it per slug) | yes |
| `skills/` | Built-in skills, one folder per skill with a `SKILL.md` | First root of `skillDiscoveryRootsFor()` in `src-tauri/sidecar/lib/paths.mjs`; the vault's `.orion/skills/` is the second | yes |
| `settings.json` | Hook registrations (`command` hooks only) | `loadHooksConfig()` in `src-tauri/sidecar/engine/pi-hook-adapter.mjs`; `query/session-config.mjs` also writes a per-session copy merged with the vault's `.orion/settings.json` | yes |
| `design-systems/` | Vendored brand design systems plus `index.json` | `bundledDesignSystemsDir()` in `lib/paths.mjs`, used by `src-tauri/sidecar/design-systems/`; Rust `commands/design_systems.rs` | yes |
| `craft/` | Craft guidance injected alongside a design system | `buildCraftSection` in `src-tauri/sidecar/design-systems/inject.mjs` | yes |
| `design-templates/` | Query-scoped renderable resources (Studio, Resources) plus `index.json` | `src-tauri/sidecar/design-templates/loader.mjs`; `design-systems/inject.mjs` also scans their `SKILL.md` files | yes |
| `tasks/` | `memory-archive-voice.md` and `memory-surrounding-prose.md` mirror prompts that live in frontend code (`src/lib/memory/askArchive.ts`, `src/lib/memory/neighborhoodProse.ts`); `memory-edge-classifier.md` restates the six edge types from `src-tauri/src/memory/schema.rs` | Nothing at runtime. `tests/unit/memory/archive-voice-prompt.spec.ts` checks `memory-archive-voice.md` against its source | no |
| `rules/` | Three rule documents | Nothing in `src/`, `src-tauri/` or `tests/` reads them | no |

"Shipped" means the path is listed in `bundle.resources` in `src-tauri/tauri.conf.json`. Each `prompts/` directory is mapped individually, so a new directory is not in the installed app until you add a mapping. `design-systems/` and `craft/` must stay mapped: without them the design-system feature disappears from the installed app with no build error. See `docs/architecture/tauri-resource-bundling.md`.

## How the system prompt is assembled

The Pi session host, cron (`cron/context.mjs`) and autopilot (`autopilot/dispatcher.mjs`) pass `loadFullSystemPrompt(promptsDir, { engine: "pi" })` as `personality` and `loadToolsDoc(promptsDir, { engine: "pi" })` as `systemToolsProse` to `buildOrionSystemPrompt` in `src-tauri/sidecar/engine/pi-system-prompt.mjs`. The builder adds its own sections (identity line, tool list, guidelines and others) around these. With no agent bound, it includes `personality` (every `system/` file the engine filter allows) and skips `systemToolsProse`, which `personality` already contains. With an agent bound, the agent body replaces both the generic identity line and `personality`, and `systemToolsProse` (the `layer: tools` files) is added instead. A session with a `systemPromptOverride` (`engine/pi-session-host.mjs`) skips the builder and the `system/` files. Subagent dispatch (`engine/pi-subagent-runner.mjs`) does not call this builder; it prepends the `loadGuardrails()` output (`scope: floor` files) to the subagent's own body, which is its `AGENTS.md`.

## File format: `system/` and `system-reminders/`

Both use an HTML-comment header, parsed by `parseFrontmatter` in `src-tauri/sidecar/prompts/loader.mjs`:

```markdown
<!--
name: 'System Reminder: Date/Time Awareness'
description: Current date and time injected on every message
variables: [DAY_OF_WEEK, DATE, TIME, TIMEZONE]
trigger: always
-->
Current: ${DAY_OF_WEEK}, ${DATE}, ${TIME} ${TIMEZONE}
```

Header keys the loader acts on:

| Key | Applies to | Effect |
| --- | --- | --- |
| `layer: identity` / `layer: tools` | `system/` | `identity` files are Orion's persona and are dropped when a specialist agent is bound; `tools` files are the harness layer and are kept on every agent |
| `scope: floor` | `system/` | Selected by `loadGuardrails()` and carried into delegated subagent prompts (today only `00-guardrails.md`) |
| `engines: claude,pi` | `system/` | Engine filter. The Pi session host, cron (`buildCronSystemPrompt`) and autopilot pass `{ engine: "pi" }`, so a file whose list omits `pi` (today `08-tools.md`) is not loaded on those paths |
| `trigger: always` / `trigger: condition` | `system-reminders/` | Whether a reminder is injected on every turn or only when its hook's condition holds; without the key the loader infers it from `description` |
| `variables` | both | Names substituted by `interpolate()` (`${NAME}` to value) |

The loader also rewrites `~/Orion/` to the active vault path (`replaceVaultPaths` in `lib/paths.mjs`) and caches each result for five minutes (`CACHE_TTL_MS`), so an edit takes effect within five minutes without a restart. If `system/` is missing, `loadSystemPromptParts` returns the built-in `FALLBACK_PROMPT`.

## Adding or changing a prompt

1. Put the file in the directory whose loader matches its purpose (see the table above).
2. In `system/`, set `layer:` (and `scope: floor` only for anti-leak guardrails). The filename prefix sets the order.
3. In `system-reminders/`, set `trigger:` and list every `${VAR}` under `variables`. The hook that renders the reminder must supply those values.
4. Author skills with the bundled `skills/skill-creator` skill, not by hand.
5. A prompt that teaches a code API must quote the real signature from its source file (see `docs/architecture/prompt-source-parity.md`).
6. A new top-level directory needs its own `bundle.resources` entry in `src-tauri/tauri.conf.json`.

Keep files to one purpose and keep reminders short, since they are injected on every matching turn. No emoji in prompt content.
