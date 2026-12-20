> Last verified against code: **2026-11-11**.

# Prompt-Source Parity

**Rule:** a prompt that teaches the model a code API (a tool name, a CLI verb, a function signature, a return shape, an error phrase) must match the source it describes. When the code changes, the prompt changes in the same PR. A mismatched example makes the model call the wrong name, search for the right one and retry, which costs several failed tool calls per session on every model the Pi runtime routes to.

This doc lists where prompt text lives, how it reaches the model on Pi, and the checks that already catch drift.

## Where prompt sources live

| Path | What it holds | How it reaches the model |
| --- | --- | --- |
| `prompts/system/*.md` | Orion identity and harness docs, one file per section (`00-guardrails` to `09-memory-graph`) | Loaded by `src-tauri/sidecar/prompts/loader.mjs` and assembled by `buildOrionSystemPrompt` (below) |
| `prompts/system-reminders/*.md` | Templated reminders with `${VARIABLE}` placeholders | Read by name by sidecar code, mainly the command hooks in `src-tauri/sidecar/hooks/` (for example `para-context-hook.mjs`); `pi-mcp-proxy-translation.md` is appended to the persona on OpenAI Responses routes by `engine/pi-session-host.mjs`, `cron/context.mjs` and `autopilot/dispatcher.mjs` |
| `prompts/agents/<slug>/` | Agent bodies and `config.yaml` | See `agents-as-first-class-entities.md` |
| `prompts/skills/<slug>/` | Bundled skills | Discovered by the Pi resource loader from `skillDiscoveryRootsFor()` (`src-tauri/sidecar/lib/paths.mjs`); see `skill-authoring.md` |
| `prompts/design-systems/`, `prompts/craft/`, `prompts/design-templates/` | Brand systems, craft rules, renderable templates | Injected per query; see `design-systems-architecture.md` |
| `prompts/settings.json` | Command-hook registrations | Read by `engine/pi-hook-adapter.mjs` |
| `prompts/tasks/*.md` | Reference copies of task prompts: `memory-archive-voice.md` and `memory-surrounding-prose.md` mirror prompts held inline in `src/lib/memory/askArchive.ts` and `src/lib/memory/neighborhoodProse.ts`; `memory-edge-classifier.md` names `src-tauri/src/memory/schema.rs` as its source | Not loaded at runtime; `tests/unit/memory/archive-voice-prompt.spec.ts` checks the archive-voice pair for required sections |
| `prompts/rules/*.md` | Rule prose | No runtime code reads these files and they are not in `bundle.resources` (`src-tauri/tauri.conf.json`) |

## How the system prompt is assembled on Pi

`src-tauri/sidecar/prompts/loader.mjs` reads `prompts/system/*.md` in filename order and strips the leading `<!-- ... -->` header. Three header keys select files:

| Key | Values | Effect |
| --- | --- | --- |
| `engines` | `claude`, `pi` (comma list) | `engineAllows` drops a file whose list excludes the requested engine. Every system-prompt builder (chat, cron, autopilot, subagent floor) passes `engine: 'pi'`, so `08-tools.md` (`engines: claude`) never reaches a model. A call with no `engine` (the Langfuse trace helpers in `observability/langfuse-helpers.mjs`) loads every file. A file with no `engines` key loads everywhere. |
| `layer` | `identity`, `tools` | `loadOrionIdentity` returns `identity` files; `loadToolsDoc` returns `tools` files. |
| `scope` | `floor` | `loadGuardrails` returns these (today only `00-guardrails.md`). |

To see the current partition: `grep -H -E "^(engines|layer|scope):" prompts/system/*.md`.

Callers (`engine/pi-session-host.mjs` for chat, `cron/context.mjs`, `autopilot/dispatcher.mjs`) pass two strings to `buildOrionSystemPrompt` in `engine/pi-system-prompt.mjs`:

- `personality` = `loadFullSystemPrompt(promptsDir, {engine:'pi'})`, every Pi-eligible file.
- `systemToolsProse` = `loadToolsDoc(promptsDir, {engine:'pi'})`, the `tools` layer only.

With no agent bound, the full `personality` is used. With an agent bound, the agent body replaces `personality` and `systemToolsProse` is added so the harness and guardrails survive. `buildOrionSystemPrompt` also adds its own tool list, guidelines, installed-CLI-tools and vault-path sections, plus the pre-rendered strings callers pass in (agent memory, active design system and template, connector prompt, user identity). A delegated subagent receives the guardrails floor plus its `AGENTS.md` only (`engine/pi-subagent-runner.mjs`). The full section order and what each run type loads are in [orion-pi-runtime.md](orion-pi-runtime.md#system-prompt-assembly-on-pi).

## Checklist when you change code a prompt describes

1. Search every prompt source for the old name: `grep -rn "old_name" prompts/`. Include `prompts/system-reminders/` and skill `references/` files.
2. Copy names, parameters and return shapes from the source file; do not paraphrase them.
3. Tool names in prompts, agent `config.yaml` `tools:` lists and skill `allowed-tools` are **bare** (`knowledge_search`, not `mcp__orion__knowledge_search`). `npm run lint:prompts` fails on the prefixed forms; see `skill-authoring.md`, the bare-tool-name rule.
4. Use imperative wording for rules the model must follow.
5. Re-run the search; it must return zero hits for the old name.
6. Do not add a list of agent names to any prompt. Agent discovery is the live `agents_list` and `spawn_subagent` tools (`engine/pi-tools.mjs`).

## Checks that catch drift

| Check | What it guards |
| --- | --- |
| `npm run lint:prompts` (runs in `.github/workflows/test.yml`) | `scripts/lint-no-prefixed-orion-tools.mjs` (prefixed or removed tool names; declared tool names absent from `src/lib/generated/cross-engine-tools.json`), `scripts/lint-manifest-readers.mjs`, `scripts/lint-shipped-prompts.mjs` (banned codenames and removed canvas actions in shipped prompts), and `check:generated` (the generated skill, agent, tool and hook registries match their sources) |
| `tests/unit/sidecar/lib/cli-tools-section.spec.ts` | The `<installed_cli_tools>` prompt section built by `lib/cli-tools-section.mjs` |
| `src-tauri/sidecar/cli/commands/media-manifest.mjs` | Single source for the `orion media` command set; `media.mjs` and the Studio tools catalog both derive from it |
| `tests/unit/lib/billing/error-codes.spec.ts` | Billing error codes and phrases mirrored from the sidecar into `src/lib/billing/error-codes.ts` |
| `tests/unit/shared/model-pricing-parity.spec.ts` | `MODEL_PRICING` (`src/lib/model-pricing.ts`) against the Worker `MODEL_REGISTRY` |
| `tests/unit/shared/background-model-parity.spec.ts` | Background model defaults in `src-tauri/sidecar/config/constants.mjs` against `src/lib/ipc/preferences.ts` |
| `tests/unit/memory/archive-voice-prompt.spec.ts` | Required voice rules and sections in the inline `ARCHIVE_VOICE_PROMPT` (`src/lib/memory/askArchive.ts`) and in `prompts/tasks/memory-archive-voice.md`; each is checked on its own, the two texts are not compared |

When a library can generate prompt text from its own types or schema, use that output instead of hand-written docs and add a check like the ones above.

## Related docs

- [orion-pi-runtime.md](orion-pi-runtime.md#system-prompt-assembly-on-pi): the full system prompt section order per run type
- [skill-authoring.md](skill-authoring.md): skill frontmatter and the bare-tool-name rule
- [agents-as-first-class-entities.md](agents-as-first-class-entities.md): agent bodies and what each surface receives
- [hooks.md](hooks.md): the command hooks that read `prompts/system-reminders/`
- [design-systems-architecture.md](design-systems-architecture.md): design systems, craft docs and design templates injected per query
- [tauri-resource-bundling.md](tauri-resource-bundling.md): which `prompts/` folders ship in the app
