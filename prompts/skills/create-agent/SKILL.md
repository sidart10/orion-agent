---
name: create-agent
description: "Create, edit, or duplicate a custom Orion agent — a real provisioning flow that builds a persona PROPERLY (its 4 files, a PARA home, staged connectors, and a registered DB index) or a lean utility agent (AGENTS.md + config.yaml only). Use whenever the user wants a new agent, to change one, or to copy one — even if they do not say 'agent'. The canonical way Orion agents are authored."
trigger: "create agent|new agent|custom agent|build agent|edit agent|duplicate agent|copy agent"
allowed-tools: [AskUserQuestion, Bash, Read, Write, Edit, Glob, Grep]
version: "3.0.0"
commandName: create-agent
argument-hint: "[slug | duplicate <slug>]"
user-invocable: true
---

# Create Agent

The canonical way to author an Orion agent. An Orion agent is a **folder in the
vault**, not a single markdown file — the runtime reads the folder, derives a DB
index row from it, and shows the agent in the chat picker and to the subagent
dispatcher. Your job is to figure out **which mode** the user is in and produce a
valid, loader-visible agent folder, then finalize it.

## What an agent folder is (read this before writing anything)

Every agent lives at `$ORION_VAULT_ROOT/agents/<slug>/` and is a folder, never a
flat `.md`:

```
$ORION_VAULT_ROOT/agents/<slug>/
├── config.yaml     # required — typed config: name, description, visibility, tools, model, …
├── AGENTS.md       # required — the system-prompt body (plain markdown, no <role> wrapper)
├── SOUL.md         # optional — persona / voice (top-level chat only)
└── MEMORY.md       # optional — static seed memory (top-level chat only)
```

> **Why a folder, not `.orion/agents/<name>.md`?** The old flat layout predates
> the folder-per-agent loader — a flat file is invisible to the runtime (no
> `config.yaml` means no name, no `visibility`, no DB index row, so it never
> appears in the picker or to subagent dispatch). Always write the folder at
> `$ORION_VAULT_ROOT/agents/<slug>/` — NOT under `.orion/`, NOT a single file.

`config.yaml` and `AGENTS.md` are **required**. If either is missing or invalid,
the loader (and the `orion agent sync` finalize step) will reject the agent.

For a **persona** (see the next section), `config.yaml` ALSO carries the typed
identity/provisioning fields — `type`, `role`, `vibe`, `born`, `version`,
`connectors`, `home` — alongside the usual `name`/`description`/`visibility`/`tools`.
The loader parses all of them (see [references/agent-config-contract.md](references/agent-config-contract.md)
for the full field table).

## The two agent types

Every agent you author is one of two types. Pick the type FIRST — it decides which
files you write and which provisioning steps run.

| | **Persona** | **Utility** |
| --- | --- | --- |
| What it is | A NAMED specialist the user talks to AND Orion dispatches as a subagent | An unnamed invoked helper |
| Files | All 4 — `AGENTS.md` + `config.yaml` + `SOUL.md` + `MEMORY.md` | `AGENTS.md` + `config.yaml` ONLY |
| `config.yaml` `type:` | `persona` | `utility` |
| `visibility:` | **`both`** (REQUIRED — see below) | usually `subagent` |
| Identity fields | `role`, `vibe`, `born`, `version`, `avatar_emoji` | none |
| PARA home | yes — a created bundle stamped into `home:` | no |
| Connectors | yes — staged + detected (never OAuth) | no |

- **PERSONA** — A named being (Zoe the Creative Director, Viv the Filmmaker). The
  user talks to it like a person, and Orion can hand it work as a specialist
  subagent. Because D9 strips `SOUL.md` + `MEMORY.md` when a persona is dispatched
  as a subagent, **`AGENTS.md` MUST be a COMPLETE standalone capability** — the
  competence cannot live in `SOUL.md`. `SOUL.md` is the talked-to VOICE layer on
  top; `MEMORY.md` is a static seed. A persona gets a PARA home and (if it needs
  external services) staged connectors.
  - **`visibility: both` is non-negotiable for a persona.** A chat-only agent is
    NOT dispatchable — `runSubagent` HARD-REJECTS it (`AgentNotDispatchableError`).
    Force `both`, do not merely default to it.
- **UTILITY** — A lean, unnamed helper invoked by name from another flow (a
  formatter, a one-shot extractor). It gets `AGENTS.md` + `config.yaml` ONLY. Write
  `type: utility`. **NEVER author `SOUL.md` or `MEMORY.md` for a utility** — the
  loader STRIPS a utility's `SOUL.md` at load time and emits a `console.warn`, so
  authoring one is a wasted, warned no-op. No PARA home, no connectors.

## The three modes

The slash command routes all three Studio buttons (New / Edit / Duplicate) here:

| Invocation | Mode | What you do |
| --- | --- | --- |
| `/create-agent` | **new** | Interview → write a fresh folder → `orion agent sync <slug>` |
| `/create-agent <slug>` | **edit** | Read the existing `<vault>/agents/<slug>/`, apply the changes, re-run `orion agent sync <slug>` |
| `/create-agent duplicate <slug>` | **duplicate** | Copy the source agent to a NEW vault slug, change name/description, then `orion agent sync <new-slug>` |

Detect the mode from the arguments:

- No argument → **new**.
- A single token that isn't `duplicate` → **edit** that slug.
- `duplicate <slug>` → **duplicate** that source slug into a new slug.

### Editing or duplicating a built-in agent (E1 — never touch `prompts/agents/`)

The built-in agents are `general`, `generative-expression`, and `zoe`, under
`prompts/agents/<slug>/`. Those are **read-only** — never write to them. To edit
or duplicate a built-in, copy it into the vault FIRST and work on the vault copy
(the vault layer overrides the bundle):

```bash
# Edit a built-in: clone it into the vault under the SAME slug, then edit the vault copy.
cp -r "prompts/agents/<slug>" "$ORION_VAULT_ROOT/agents/<slug>"

# Duplicate a built-in: clone it into the vault under a NEW slug, then change name/description.
cp -r "prompts/agents/<slug>" "$ORION_VAULT_ROOT/agents/<new-slug>"
```

(Same pattern the `skill-creator` skill uses for improving a built-in skill.) If
the source slug already exists in the vault, edit/copy the vault folder directly
— no clone needed.

## Execution flow

### Step 1: Determine mode and resume state

Read the slash-command arguments to pick new / edit / duplicate. Then load the
current world so you don't clobber anything:

```bash
# What agents already exist (DB index — detect slug collisions for new/duplicate).
orion agent list --json

# For edit/duplicate, read the source folder for its current content.
ls "$ORION_VAULT_ROOT/agents/<slug>/" 2>/dev/null
```

There is **no scratch state file.** Hold interview answers in the conversation.
If a previous attempt left a partial folder in the vault, re-read it to see what's
already there and continue from the gaps — don't restart from zero and don't write
to any `.orion/agent-states/` path (that scratch surface is retired).

### Step 2: Interview (new / edit / duplicate refinements)

Run the structured interview, asking ONE question at a time via AskUserQuestion.
The FIRST question is the **type** (persona vs utility) — it branches the rest of
the interview. For a persona, also gather `role`, `vibe`, `connectors`, and the
PARA home type. For **edit** and **duplicate**, you already have answers from the
source folder — only ask about the fields the user wants to change.

Ref: [phases/01-interview.md](phases/01-interview.md)

### Step 3: Provision the agent

After the user confirms the summary, run the provisioning pipeline **in order** —
this is a flow, not 4 dropped files:

- **3a — Write the files.** Persona: `config.yaml` + `AGENTS.md` + `SOUL.md` +
  `MEMORY.md`. Utility: `config.yaml` + `AGENTS.md` only (no `SOUL.md`/`MEMORY.md`).
  → [phases/02-generate.md](phases/02-generate.md)
- **3b — PARA home (persona only).** Create the home bundle with
  `orion para create-entity --type project|resource --name "<persona>" --json`,
  capture `.path` from the returned JSON, and stamp `home: <path>` into
  `config.yaml`. → [phases/03-provision.md](phases/03-provision.md)
- **3c — Connectors (persona only).** For each declared connector, STAGE an entry
  into `$ORION_VAULT_ROOT/.mcp.json` (it is engine-loaded, merged last) and DETECT
  status by reading `$ORION_VAULT_ROOT/.orion/mcp-oauth/<server>/tokens.json`.
  **Never trigger OAuth** — surface any `needs_auth` connector as a user-owned
  Settings → Connections sign-in (the AI-WITH-YOU seam).
  → [phases/03-provision.md](phases/03-provision.md)
- **3d — Register.** `orion agent sync <slug> --json` warms the derived `agents`
  DB index row so the agent appears in Studio and the chat picker.
  → [phases/03-provision.md](phases/03-provision.md)
- **3e — Validate.** `config.yaml` has `name`/`description`/`visibility`;
  `type ∈ {persona, utility}`; a `type: utility` agent has NO `SOUL.md`.
  → [phases/03-provision.md](phases/03-provision.md)

**Phase reference documents** (read on-demand when the phase executes):

| Phase | Document | Purpose |
|-------|----------|---------|
| 1 | [phases/01-interview.md](phases/01-interview.md) | Structured interview — type first, then purpose, name, visibility, tools, persona identity, output |
| 2 | [phases/02-generate.md](phases/02-generate.md) | Folder-per-agent generation (config.yaml + AGENTS.md + SOUL.md/MEMORY.md) and validation |
| 3 | [phases/03-provision.md](phases/03-provision.md) | PARA home scaffolding, connector STAGE+DETECT (never OAuth), `orion agent sync` register, validation |

## Core rules

1. **Write a FOLDER, never a flat file.** `$ORION_VAULT_ROOT/agents/<slug>/` with
   `config.yaml` + `AGENTS.md` (both required). Not `.orion/agents/<name>.md`.
2. **Pick the type FIRST.** `type: persona` (4 files + home + connectors) or
   `type: utility` (2 files). A utility NEVER gets `SOUL.md`/`MEMORY.md`/home/
   connectors — the loader strips a utility's `SOUL.md` and warns.
3. **Personas are `visibility: both`, and `AGENTS.md` is a complete standalone
   capability.** A chat-only persona cannot be dispatched (`runSubagent` rejects
   it). Because D9 strips `SOUL.md`/`MEMORY.md` on dispatch, the competence MUST
   live in `AGENTS.md`, not in `SOUL.md`.
4. **Personas get a PARA home; utilities never do.** Create it with
   `orion para create-entity` and stamp the returned path into `config.home`.
5. **Set `visibility`.** Ask the user (chat / subagent / both, default `both`) and
   write it into `config.yaml` — without it the agent's surface is left to the
   resolver's default and the user's intent is lost.
6. **STAGE + DETECT connectors only — NEVER trigger OAuth.** The skill writes the
   vault `.mcp.json` (engine-loaded, merged last) and reads
   `.orion/mcp-oauth/<server>/tokens.json` to detect connected/needs_auth. It
   CANNOT and MUST NOT complete sign-in: `start_oauth_flow` and
   `add_mcp_server_entry` are Rust IPCs not callable from the sidecar, and there is
   no `orion mcp add` CLI verb. Surface any missing sign-in as a user-owned
   Settings → Connections action — never headless, never claimed as done.
7. **Bare tool names only.** In `config.yaml`'s `tools:` and anywhere AGENTS.md
   refers to a tool, use the bare name (`knowledge_search`), NEVER the
   `mcp__orion__`-prefixed form (e.g. an `mcp__orion__`-prefixed `knowledge_search`)
   — the prefixed form silently vanishes on the Pi engine. (See
   [phases/02-generate.md](phases/02-generate.md).)
8. **Never write to `prompts/agents/`.** Built-ins are read-only; copy to the
   vault first (E1 above).
9. **One question per AskUserQuestion call**, and never generate the folder before
   the user confirms the summary.
10. **Finalize with `orion agent sync <slug>`.** The skill runs inside the sidecar
    agent, which cannot call Rust IPC — so writing files + running the CLI verb is
    how the agent becomes loader-visible (it cache-warms the derived `agents` DB
    index row). Mirrors how the create-automation flow calls `orion cron create`.

## Error handling

| Error | Action |
|-------|--------|
| Slug collides with an existing agent (new/duplicate) | Explain the conflict, suggest alternatives via AskUserQuestion |
| Source slug not found (edit/duplicate) | Tell the user; offer to create a new agent instead |
| Editing/duplicating a built-in | Copy to the vault first (E1), then edit the vault copy |
| `orion agent sync` fails | Show the error — it means `config.yaml`/`AGENTS.md` is invalid or missing; fix the folder and re-run |
| Folder write fails | Show the generated content so the user can save it manually |
