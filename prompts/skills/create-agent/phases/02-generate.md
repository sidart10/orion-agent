# Phase 2: Generate — Folder-per-Agent Bundle + Finalize

Write the agent folder from the confirmed interview answers, then finalize it with
the `orion agent sync` CLI verb so the runtime can see it.

## Pre-generation

1. Confirm you have the answers and the user approved the summary (Phase 1).
2. Resolve the target folder path. The session sets `$ORION_VAULT_ROOT`:

```bash
AGENT_DIR="$ORION_VAULT_ROOT/agents/<slug>"
```

3. **If editing or duplicating a BUILT-IN** (`general` or `generative-expression`)
   and there is no vault copy yet, clone it into the vault FIRST — never edit
   `prompts/agents/` (it's read-only):

```bash
# edit a built-in: same slug
cp -r "prompts/agents/<slug>" "$ORION_VAULT_ROOT/agents/<slug>"
# duplicate a built-in: new slug
cp -r "prompts/agents/<source-slug>" "$ORION_VAULT_ROOT/agents/<new-slug>"
```

4. Read the format reference — the two LIVE built-in agents (do NOT look for
   `context-search-agent` or `architect`; those are archived and gone):

```bash
cat "prompts/agents/general/AGENTS.md"
cat "prompts/agents/generative-expression/AGENTS.md"
```

Study how they read: plain prose, an identity statement, clear responsibilities,
tool references by bare name. `general/AGENTS.md` is the cleanest format reference.

## Write `config.yaml` (required)

`config.yaml` is the typed config the loader parses. **Required:** `name` and
`description`. **Set:** `visibility` and `type`. Everything else is optional —
except a persona, which ALSO carries the identity/provisioning fields.

**Utility template** (2 files total; NO soul/home/connectors):

```yaml
name: <slug>
type: utility
description: >-
  {one- or two-line summary of what the helper does and when to invoke it}
visibility: subagent      # subagent | both  (a utility is usually subagent-only)
tools:                    # bare names ONLY — see "The bare-name rule" below
  - Read
  - Glob
  - Grep
  - knowledge_search
  - Bash
# Optional: model, thinking, color (rarely needed for a utility).
```

**Persona template** (4 files; identity + home + connectors):

```yaml
name: <slug>
type: persona
description: >-
  {one- or two-line summary of what the persona does and when to use it}
visibility: both          # REQUIRED for a persona — talked-to AND dispatchable
role: <title>             # e.g. "Creative Director"
vibe: <one-line tone>     # e.g. "opinionated on taste, allergic to AI-slop"
born: "<YYYY-MM-DD>"      # default = today (lineage metadata)
version: <semver>         # default 1.0.0
avatar_emoji: "<emoji>"
color: <color>            # optional
connectors: []            # [server-slug, ...] — staged + detected in Phase 3
home: <PARA path>         # stamped in Phase 3 AFTER orion para create-entity returns its path
tools:                    # bare names + skill: refs — see "The bare-name rule"
  - knowledge_search
  - query_para
  - Read
  - Write
  - Edit
  - Glob
  - Grep
  - Bash
# model: omit to inherit the session model (default).
```

> `home:` is left as a placeholder here — it is filled in **Phase 3** with the
> absolute path `orion para create-entity` returns. `connectors:` is staged in
> Phase 3. Do NOT claim these change runtime behavior today: they are declarative
> provisioning intent + forward-compat metadata (no consumer currently maps
> `home` to session scope or auto-wires `connectors`).

Recognized fields (per `src-tauri/sidecar/agents/loader.mjs::parseConfigYaml`):
`name`, `description`, `visibility`, `type` (`persona` | `utility`), `tools`,
`model`, `provider`, `thinking`, `avatar_emoji`, `color`, `fallback_models`,
`output`, `default_reads`, `default_progress`, `max_subagent_depth`, plus the
persona identity/provisioning fields `role`, `vibe`, `born`, `version`,
`connectors`, `home`. Any field absent ⇒ null (fully back-compat). Any unrecognized
key is ignored — keep the file to the fields you actually need. See
[../references/agent-config-contract.md](../references/agent-config-contract.md)
for the full table (which fields are universal vs persona-only).

Notes:

- `tools:` may be a YAML list or a comma-separated string; a list is clearest.
- Omitting `tools:` entirely means "all available tools" — only do that for a
  deliberately unrestricted agent.
- `provider` is legacy index metadata and should normally be omitted. To pin a
  subagent or automation, set `model` to a Pi `provider/model`; otherwise omit
  `model` to inherit the active session model.

### The bare-name rule (load-bearing)

Declare every internal tool by its **bare** name — the segment after the last
`__`. **Never** write the `mcp__…__`-prefixed form anywhere in `config.yaml` or
`AGENTS.md`:

```yaml
# CORRECT
tools: [knowledge_search, query_para, Read, Bash]

# WRONG — an mcp__orion__ -prefixed tool name silently disappears on the Pi engine
tools: [<mcp__orion__ -prefixed knowledge_search>]
```

Orion runs queries through Pi. Pi keeps a set of already-registered bare tool
names and **drops any bridged MCP tool whose bare name is already taken** —
today `knowledge_search` collides, so the
`mcp__orion__`-prefixed variant is the one that gets dropped, and the agent loses
that tool on every Pi session with no error. Bare names resolve across Pi
providers.
Common bare names: `knowledge_search`, `query_para`, `manage_task`,
`manage_entity`, `manage_inbox`, plus the built-ins `Read`, `Write`, `Edit`,
`Glob`, `Grep`, `Bash`, `Agent`, `AskUserQuestion`.

## Write `AGENTS.md` (required) — the system-prompt body

`AGENTS.md` is plain markdown. Author it to Orion's identity/tools split:

- **NO `<role>` wrapper.** Do not wrap the body in `<role>…</role>` (that's the old
  style). The body IS the agent's system prompt — write it directly.
- **NO frontmatter** in `AGENTS.md` (no `name:`/`color:`/`---`). All typed config
  lives in `config.yaml`. `AGENTS.md` is prose only.
- **Orion voice.** Direct, concrete, second person ("You are …", "You do …").
  Reference tools by their bare name.
- **Personas: `AGENTS.md` MUST be a COMPLETE standalone capability.** When Orion
  dispatches a persona as a subagent, D9 strips `SOUL.md` + `MEMORY.md` and sends
  ONLY `AGENTS.md` — so the persona's competence (its specific skill, its tools,
  its workflow) has to live here, never in `SOUL.md`. A dispatched persona whose
  competence is only in `SOUL.md` is incompetent. Write the full capability in
  `AGENTS.md`; `SOUL.md` is voice on top, not substance.

Template (adapt to the agent — don't copy boilerplate the agent won't use):

```markdown
You are {slug}, {one-sentence identity tied to the purpose}.

## What you do

{2-4 sentences expanding on the agent's role, scope, and approach. Be specific
about the PARA areas it works with (from interview Q5) and the kind of work it
owns.}

## How you work

1. **{Primary responsibility}** — {concrete, actionable guidance}.
2. **{Secondary responsibility}** — {concrete guidance}.
3. **{Tertiary responsibility}** — {concrete guidance}.

{Where useful, give a short example of an input and the expected output so the
behavior is unambiguous.}

Run `knowledge_search` to pull prior context before you start, so you build on
what's already in the vault instead of starting cold.

## Output

{Based on interview Q6:}
- Conversational → structure responses with clear headers; end with the user's
  next decision.
- Files → name them `{pattern}`; include sections {from the Q6 follow-up}.

## Follow-up

{From interview Q8. Keep the user's last move: propose next steps, hand results
back, and let the user accept/finalize — never silently file, send, or ship.}
```

Make the body specific to the agent's purpose — a generic body produces a generic
agent. Aim for real, actionable instructions, not filler.

## Write `SOUL.md` / `MEMORY.md` (type-gated)

These are decided by the agent **type**, not by a soft default:

- **PERSONA** — write `SOUL.md` (the talked-to voice; prefer concrete
  **phrase-banks** — phrases it uses / never uses, opening / closing templates —
  over adjectives). `SOUL.md` MAY ship as a brief stub and be refined later. Add an
  optional `MEMORY.md` static seed (a lean starting frame). Both load for top-level
  chat sessions only and are dropped when the persona runs as a subagent (D9).
- **UTILITY** — **NEVER** write `SOUL.md` or `MEMORY.md`. The loader STRIPS a
  `type: utility` agent's `SOUL.md` at load time and emits a `console.warn`
  (`src-tauri/sidecar/agents/loader.mjs` `readAgentWorkspace`), so authoring one is
  a warned no-op. A utility is `AGENTS.md` + `config.yaml` only.

After the files are written, continue to the Phase 3 provisioning steps for a
persona — the PARA home, connector STAGE+DETECT, and `orion agent sync` register.
See [03-provision.md](03-provision.md).

## Finalize — `orion agent sync`

The skill runs inside the sidecar agent, which **cannot call Rust IPC**. Writing
the folder is not enough on its own — finalize by running the CLI verb, which
reads the folder, validates it, and upserts the derived `agents` DB index row so
the agent appears in Studio and the chat picker immediately:

```bash
orion agent sync <slug> --json
```

Expected JSON on success:

```json
{ "success": true, "id": "agent_<slug>", "slug": "<slug>", "name": "<name>", "visibility": "<visibility>" }
```

If it FAILS, the error tells you the folder is invalid — typically a missing
`config.yaml`/`AGENTS.md`, or an empty `name`/`description`, or a `visibility`
outside `{chat, subagent, both}`. Fix the folder and re-run. `orion agent sync` is
idempotent, so re-running after a fix is safe.

## Quality checklist (verify BEFORE running `orion agent sync`)

- [ ] Folder is at `$ORION_VAULT_ROOT/agents/<slug>/` — NOT `.orion/agents/`, NOT
      a single flat `.md`.
- [ ] `config.yaml` has `name`, `description`, `visibility` (one of
      `chat` / `subagent` / `both`), and `type` (`persona` | `utility`).
- [ ] `config.yaml` `tools:` uses **bare names only** — zero `mcp__…__` prefixes.
- [ ] `AGENTS.md` exists, is plain markdown with **no `<role>` wrapper** and **no
      frontmatter / no `color:`**.
- [ ] The body is specific to the agent's purpose (not boilerplate) and references
      tools by their bare name.
- [ ] **Persona:** `visibility: both`; all 4 files present (`SOUL.md` may be a
      stub) + `role`/`vibe`/`born`/`version`/`avatar_emoji`; `AGENTS.md` is a
      complete standalone capability; `home:` stamped with the absolute PARA path
      from `orion para create-entity` (Phase 3); declared connectors STAGED in the
      vault `.mcp.json` + DETECTED via `tokens.json` (Phase 3).
- [ ] **Utility:** ONLY `AGENTS.md` + `config.yaml` — no `SOUL.md`/`MEMORY.md`/
      `home`/`connectors`.
- [ ] You did NOT write anything under `prompts/agents/` (built-ins are read-only).
- [ ] You did NOT create any `.orion/agent-states/` scratch file.

## Report to the user

After a successful `orion agent sync`:

```
Your agent "<slug>" is ready.

Location:   $ORION_VAULT_ROOT/agents/<slug>/
Visibility: <both | chat | subagent>
Tools:      <bare tool list>

It now appears in Studio and the chat picker. To change it later, run
`/create-agent <slug>`.
```
