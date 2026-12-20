> Last verified against code: **2026-11-11**.

# Skill Authoring

How Orion skills are created, edited, validated and discovered. The bundled `skill-creator` skill (`prompts/skills/skill-creator/`) is the canonical way to author a new skill; Studio provides an inline editor for existing ones.

## The canonical path

New skills are authored in chat through **`/skill-creator`**. It covers create, improve, and optional eval/benchmark runs.

| Surface | What it does |
| --- | --- |
| Studio "New skill" button | Opens a chat and starts `/skill-creator` (`STUDIO_SKILLS.newSkill` in `src/lib/studio/studioActions.ts`, called from `src/components/studio/SkillsTab.tsx`) |
| Studio skill workspace (edit) | Inline editor, no chat: a display-only meta strip (trigger, tools, enable toggle) parsed from the frontmatter, plus a raw `SKILL.md` and nested-file editor where the frontmatter is edited (`src/components/studio/SkillWorkspace.tsx`; see [studio.md](studio.md)). Every save goes through `saveSkillFile` -> Rust `write_user_skill_file` (`src/lib/studio/skillEdit.ts`). Vault skills are editable; built-ins are read-only. |
| Studio "Edit" on a built-in | `customizeBuiltinSkillInVault` -> Rust `customize_builtin_skill`: a faithful copy into the vault that then overrides the built-in |
| Direct chat invocation | `/skill-creator`, listed in the build-time slash registry `src/lib/slash-commands/generated-registry.ts` |

Do not hand-roll new skill files outside `/skill-creator`; it carries the conventions and the validator. Do not add an inline Studio form for creating a skill: creation stays chat-driven. `STUDIO_SKILLS.editSkill` exists in `studioActions.ts` but has no production caller.

## Folder-per-skill layout

A skill is a folder, never a single file:

```
<slug>/
  SKILL.md          # required: frontmatter + body (the procedure the model follows)
  references/       # optional: supporting docs loaded on demand (progressive disclosure)
  scripts/          # optional: bundled helper scripts (Python, etc.)
```

| Layer | Path | Mutability |
| --- | --- | --- |
| Built-in | `prompts/skills/<slug>/` | Read-only at runtime; ships with the app |
| Plugin | Skills contributed by installed plugins | Managed by the plugin install flow |
| User | `<vault>/.orion/skills/<slug>/` | User-editable; travels with the vault |

Studio's Skills list (`SkillsTab` via `useResourceConfigStore.loadAll`) shows built-in skills from the generated `COMMAND_REGISTRY` plus vault skills from Rust `list_user_skills`, with the vault entry winning on a name clash; plugin skills are not listed. File reads and trees (`read_capability_content`, `list_capability_tree` in `src-tauri/src/commands/capability.rs`) resolve vault first, then built-in, then plugin. The user skills dir is `userSkillsDirFor(vaultRoot)` (= `<vault>/.orion/skills/`) in `src-tauri/sidecar/lib/paths.mjs`, not a top-level `<vault>/skills/` (see `vault-directory-conventions.md`, agents vs skills path asymmetry).

## Discovery and refresh

- **Runtime (Pi):** `engine/pi-session-host.mjs` builds the hermetic resource loader with skill roots from `skillDiscoveryRootsFor(orionDir, vaultRoot)` (`prompts/skills` plus `<vault>/.orion/skills`), plus plugin skill roots. Pi sessions built after a skill is written discover it.
- **Studio and slash autocomplete:** refresh on the `skill-changed` window event. Only the Rust skill commands emit it (`create_user_skill`, `update_user_skill`, `delete_user_skill`, `write_user_skill_file`, `customize_builtin_skill`, `install_companion_skill` in `src-tauri/src/commands/skill.rs`). Listeners: `SkillsTab.tsx`, and `src/lib/ipc/skills.ts` via `DatabaseProvider.tsx` for autocomplete. There is no file watcher, so a skill that the sidecar agent writes directly to disk appears in Studio and autocomplete only after a remount or the next `skill-changed` event.
- **Built-in slash registry:** `npm run generate:registry` (`scripts/generate-skill-registry.mjs`) regenerates `src/lib/slash-commands/generated-registry.ts`; it runs in `predev` and `prebuild`.

## Frontmatter contract

`prompts/skills/skill-creator/scripts/quick_validate.py` validates frontmatter against its `ALLOWED_PROPERTIES` set:

| Field | Required | Notes |
| --- | --- | --- |
| `name` | **required** | kebab-case slug; effectively the folder name |
| `description` | **required** | what + WHEN; the primary trigger. Write it assertively to avoid under-triggering |
| `trigger` | optional | Orion-specific pipe-delimited keyword regex, e.g. `"create skill\|new skill"` |
| `allowed-tools` | optional | array or comma-list; **bare tool names only** (see below) |
| `version` | optional | semver, e.g. `"1.0.0"` |
| `user-invocable` | optional | `false` = model-only / auto-invoked (no slash command) |
| `commandName` | optional | explicit slash-command name (defaults to the frontmatter `name`, then the folder name; `scanSkills` in `scripts/generate-skill-registry.mjs`) |
| `argument-hint` | optional | autocomplete placeholder, e.g. `"[skill-name]"` |

`quick_validate.py` also accepts `license`, `metadata`, `compatibility`, `disable-model-invocation`, `model` and `hidden`. Any other key fails validation. The slash registry generator reads a few keys the validator rejects (`command-name`, `category`, `priority`, `when_to_use`, `execution`); a bundled skill that uses one, such as `category` and `priority` in `prompts/skills/orion-help/SKILL.md`, fails `quick_validate.py` but still reaches the registry. What the generator reads is in [slash-commands.md](slash-commands.md#generating-the-registry).

## THE BARE-TOOL-NAME RULE (load-bearing)

**Author rule:** skills, agent `config.yaml` `tools:` lists and bundled prompts name tools by their **bare** name (e.g. `knowledge_search`), never the `mcp__orion__`-prefixed form.

Why: an internal MCP tool whose bare name matches a tool the host registers directly (for example `knowledge_search`) is dropped from the session. In package mode, the default for chat, cron and autopilot, `buildPiHostServices` (`src-tauri/sidecar/engine/pi-host-services.mjs`, `packageVisibleInternalTools`) hides it from every internal group, `plugin-*` groups included. When the host bridges the groups itself (`packageProfile: "none"`), `createOrionTools` in `src-tauri/sidecar/engine/pi-tools.mjs` (`existingNames`) skips it, except on `plugin-*` servers. `mcp__orion__knowledge_search` therefore never exists in a session; only `knowledge_search` does. Non-colliding internal tools keep their `mcp__<server>__<tool>` name at runtime (for example the hook matcher `mcp__canvas__canvas` in `prompts/settings.json`). The authoring rule is bare names regardless.

- **Enforced by CI lint:** `scripts/lint-no-prefixed-orion-tools.mjs` (part of `npm run lint:prompts`) scans `.md`, `.yaml`, `.yml` and `.json` files under `prompts/agents`, `prompts/skills`, `prompts/system` and `prompts/system-reminders`. It fails on the patterns in `BANNED_PATTERNS` (`scripts/lib/tool-name-validation.mjs`): prefixed `mcp__orion__*`, `mcp__canvas__*` and `mcp__orion-tools__*` references, removed canvas tool names, the legacy `recall` alias and the removed `remember_memory`. It also fails when a name declared in a `tools` or `allowed-tools` field is absent from `src/lib/generated/cross-engine-tools.json`. Per-file exemptions live in the script's `ALLOWLIST` (including the skill-creator's own `references/orion-tool-surface.md`, which cites anti-examples).
- **Caveat:** the lint scans `prompts/` only, not `<vault>/.orion/skills/`. For user-authored skills the skill-creator applies the rule at authoring time via `references/orion-tool-surface.md`.
- Cross-ref: `cron-engine-routing.md` (Known Constraints #2, the `knowledge_search` dedup).

## The write mechanism

The skill-creator runs inside the **sidecar agent**, which cannot call Tauri IPC commands such as `write_user_skill_file`. So:

- It writes `SKILL.md` and any `references/` / `scripts/` **directly** into `$ORION_VAULT_ROOT/.orion/skills/<slug>/` with the standard file tools (`Write`, `Edit`, `Bash`).
- It authors the **full** frontmatter itself (there is no `SKILL.md` template script; `init_json.py` only scaffolds eval/grading JSON) and **self-validates** with the bundled `scripts/quick_validate.py`.
- To improve a built-in skill, it copies the bundle into the vault first (`cp -r prompts/skills/<slug> "$ORION_VAULT_ROOT/.orion/skills/<slug>"`) and edits the vault copy, which overrides the bundle.
- **No `.skill` packaging.** Orion skills are vault folders; there is no `init_skill.py`, `package_skill.py` or `.skill` distribution step. See "Discovery and refresh" for when the new skill becomes visible.

There is no `orion skill` CLI verb (`COMMAND_GROUPS` in `src-tauri/sidecar/cli/orion-cli.mjs` has no `skill` group); the direct file write above is the path.

## Orion reference modules

The skill-creator bundles three Orion-specific reference modules, on top of the create/eval engine (`agents/{executor,grader,comparator,analyzer}.md`, `references/{schemas,eval-mode,benchmark-mode,mode-diagrams}.md`):

- `references/orion-tool-surface.md`: the bare-name tool catalog per internal MCP server, the `orion` CLI surface (`orion para` / `knowledge` / `media` / `cron`), and why names are bare.
- `references/orion-skill-conventions.md`: folder-per-skill layout, the frontmatter contract, and the `<vault>/.orion/skills/<slug>/` path.
- `references/what-orion-is.md`: what Orion is (second-brain workspace over a PARA vault), so authoring decisions use Orion primitives and keep the user-owned step.

## Related docs

- [slash-commands.md](slash-commands.md): how a skill becomes a `/command` in the composer
- [studio.md](studio.md): the Skills tab and the inline skill editor
- [prompt-source-parity.md](prompt-source-parity.md): keeping prompt text in step with code
- [agent-config-reference.md](agent-config-reference.md): agent `tools:` lists and how they resolve
- [plugins-runtime.md](plugins-runtime.md): plugin-contributed skills
- [orion-isolation-architecture.md](orion-isolation-architecture.md): hermetic skill loading on Pi
- [vault-directory-conventions.md](vault-directory-conventions.md): the `<vault>/.orion/skills/` path
- [markdown-rendering.md](../design/reference/markdown-rendering.md): how skill files render
