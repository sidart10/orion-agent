# Agent config.yaml — field contract, file sets, provisioning checklist

Data reference for the `create-agent` provisioning flow. Field list is the set
parsed by `src-tauri/sidecar/agents/loader.mjs::parseConfigYaml` — the single
source of truth. Any field absent ⇒ null (fully back-compat). Any unrecognized key
is ignored.

## 1. The `config.yaml` field contract

| Field | Type | Required | Scope | Notes |
| --- | --- | --- | --- | --- |
| `name` | string | **yes** | universal | display name source + slug stem |
| `description` | string | **yes** | universal | what + WHEN (the trigger surface) |
| `visibility` | `chat` \| `subagent` \| `both` | set it | universal | persona ⇒ MUST be `both` |
| `type` | `persona` \| `utility` | set it | universal | decides the file set + provisioning |
| `tools` | list \| csv string | optional | universal | **bare names** + `skill:` refs only (see §5) |
| `model` | string | optional | universal | omit ⇒ inherit the session model |
| `provider` | string | optional | universal | legacy index metadata; normally omit and use `model: provider/model` to pin a Pi route |
| `thinking` | `off`\|`minimal`\|`low`\|`medium`\|`high`\|`xhigh` | optional | universal | reasoning effort |
| `avatar_emoji` | string (emoji) | optional | universal (persona uses it) | picker avatar |
| `color` | string | optional | universal | picker accent |
| `fallback_models` | list | optional | universal | ordered fallbacks |
| `output` | string | optional | universal | output-format hint |
| `default_reads` | list | optional | universal | files to pre-read |
| `default_progress` | string | optional | universal | progress copy |
| `max_subagent_depth` | number | optional | universal | dispatch-depth cap |
| `role` | string | optional | **persona-only** | title, e.g. "Creative Director" |
| `vibe` | string | optional | **persona-only** | one-line tone |
| `born` | string (YYYY-MM-DD) | optional | **persona-only** | lineage metadata; default = today |
| `version` | string (semver) | optional | **persona-only** | default `1.0.0` |
| `connectors` | string[] | optional | **persona-only** | MCP server slugs (staged in Phase 3) |
| `home` | path | optional | **persona-only** | PARA bundle path — absolute (from `orion para create-entity`) for vault-authored agents, or vault-relative (e.g. `Projects/zoe-studio`) for a bundled first-party persona whose absolute vault path isn't known at author time. No runtime consumer reads it yet (declarative). |

> `type`, `home`, and `connectors` are **config-only** — they are NOT projected
> into the `agents` DB row (`workspaceToDbRow` emits only
> name/slug/description/avatar/sourcePath/provider/model/visibility). They reach
> the engine at query time via `parseConfigYaml`. No migration is needed.

> `home` and `connectors` are **declarative metadata with no runtime consumer
> today**. Stamp them (provisioning intent + forward-compat) but do NOT claim
> `home` scopes the session or that `connectors` auto-wire — neither behavior
> exists yet.

## 2. Persona vs Utility file set

| File | Persona | Utility |
| --- | --- | --- |
| `config.yaml` | required (`type: persona`, `visibility: both`, identity + home + connectors) | required (`type: utility`) |
| `AGENTS.md` | required — a COMPLETE standalone capability (D9 strips soul on dispatch) | required |
| `SOUL.md` | the talked-to voice (phrase-banks); may be a stub | **NEVER** — loader strips it + warns |
| `MEMORY.md` | optional lean static seed | **NEVER** |

`SOUL.md` + `MEMORY.md` load for top-level chat sessions only; both are dropped
when the agent runs as a subagent (D9). A `type: utility` agent that ships a
`SOUL.md` has it stripped at load time with a `console.warn` — so never author one.

## 3. Provisioning checklist (the ordered pipeline)

1. **Pick type** — persona | utility (interview Q0).
2. **Write files** — persona: 4 files; utility: `config.yaml` + `AGENTS.md`.
3. **PARA home (persona only)** — `orion para create-entity --type project|resource
   --name "<persona>" --json` → capture `.path` → stamp `home:` into `config.yaml`.
4. **Connectors (persona only)** — STAGE each into the vault `.mcp.json` (merged
   last) + DETECT via `.orion/mcp-oauth/<server>/tokens.json`. NEVER OAuth — surface
   `needs_auth` as a Settings → Connections action.
5. **Register** — `orion agent sync <slug> --json` → `{ success, id, slug, name,
   visibility }`.
6. **Validate** — name/description/visibility present; `type ∈ {persona, utility}`;
   utility has no `SOUL.md`; bare tool names only.

## 4. Reserved MCP server names (do NOT stage a connector under any of these)

```
services   canvas   orion   orion-tools   shadcn   docs   claude-code-docs
```

The runtime rejects a vault `.mcp.json` entry using any reserved name.

## 5. The bare-tool-name rule

Declare every internal tool by its **bare** name (the segment after the last
`__`) — never the `mcp__…__`-prefixed form. Orion runs queries through Pi, which
drops any bridged MCP tool whose bare name is already taken by a hardcoded tool
(today `knowledge_search` collides), so the prefixed variant silently disappears
on every Pi session with no error. Bare names resolve across Pi providers.
`skill:<name>` refs (e.g. `skill:media-generation`) are also allowed in
`tools:`. See [../phases/02-generate.md](../phases/02-generate.md) for the full
explanation.
