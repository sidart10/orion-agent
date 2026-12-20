# Phase 1: Interview — Structured Agent Discovery

Guide the user through the questions that fully define a custom agent. Ask ONE
question at a time via AskUserQuestion. Hold the answers in the conversation —
there is **no scratch state file**, so do not write to or read from any
`.orion/agent-states/` path.

## Before you start

Know the mode (new / edit / duplicate — see SKILL.md) and load context:

- **new** — you're filling every field from scratch.
- **edit `<slug>`** — read `$ORION_VAULT_ROOT/agents/<slug>/config.yaml` +
  `AGENTS.md` first; you already have current answers, so only ask about what the
  user wants to change.
- **duplicate `<slug>`** — read the source folder for its content; you'll keep
  most of it and change name/description (and anything else the user wants).

```bash
# Existing agents — used to detect slug collisions for new / duplicate.
orion agent list --json

# For edit / duplicate, read the source.
cat "$ORION_VAULT_ROOT/agents/<slug>/config.yaml" 2>/dev/null
cat "$ORION_VAULT_ROOT/agents/<slug>/AGENTS.md" 2>/dev/null
```

## Interview questions

### Q0: Agent type (ask this FIRST — it branches everything)

> "What kind of agent is this?"

Present via AskUserQuestion with options:

- **Persona** — a NAMED specialist you talk to like a person AND Orion can dispatch
  as a subagent. Full identity (name, role, voice), an optional voice layer, a PARA
  home, and any external connectors. Pick this for a "being" (e.g. a Creative
  Director, a Researcher).
- **Utility** — a lean, unnamed helper invoked by name from another flow (a
  formatter, a one-shot extractor). No name/voice/home — just behavior + config.

Map to `type`: `persona` or `utility`. This branches the rest of the interview:

- **Utility** — SKIP the persona identity (Q3-persona), the PARA home (Q5b), and
  the connector questions (Q5c). A utility gets `AGENTS.md` + `config.yaml` only.
- **Persona** — ask every question, and force `visibility: both` at Q3.

### Q1: Purpose

> "What should this agent do? Describe its purpose in a sentence or two."

If the answer is vague, ask a follow-up before moving on — you need a clear,
specific purpose statement. This becomes the agent's `description` and shapes the
`AGENTS.md` body.

### Q1b (persona only): Identity — role, vibe, born, version, avatar

Ask the persona's identity fields (ONE AskUserQuestion at a time, or fold into a
short series):

- **Role** — the title, e.g. "Creative Director", "Research Lead". → `role:`
- **Vibe** — a one-line tone, e.g. "opinionated on taste, allergic to AI-slop". →
  `vibe:`
- **Avatar** — an emoji for the picker. → `avatar_emoji:`
- **Born** — DEFAULT to today's date (the session knows it); it is lineage
  metadata, not user-critical. → `born:` (YYYY-MM-DD)
- **Version** — DEFAULT `1.0.0`. → `version:`

For a utility, skip all of these.

### Q2: Name / slug

> "What would you name this agent? Pick a short codename (like 'reviewer' or
> 'daily-planner')."

Validation rules:

- Lowercase, hyphens only (kebab-case) — this is both the display name source and
  the folder slug.
- 1-3 words.
- Must NOT collide with an existing agent slug.

Check for collisions against the DB index (built-ins + vault agents):

```bash
orion agent list --json
```

If the chosen slug already exists, explain the conflict and suggest alternatives
via AskUserQuestion. (For **duplicate**, the new slug must differ from the source
slug.)

### Q3: Visibility

> "Where should this agent show up?"

Present via AskUserQuestion with options:

- **Both** — appears in the chat picker AND can be dispatched as a subagent (the
  default; pick this if unsure).
- **Chat only** — selectable in the chat agent picker, but other agents can't
  dispatch it as a helper.
- **Subagent only** — dispatchable as a helper by other agents / cron /
  autopilot, but hidden from the chat picker.

Map the answer to the `visibility` field: `both` / `chat` / `subagent`. Default to
`both` if the user has no preference. This is a required `config.yaml` field — do
not skip it.

> **Personas REQUIRE `visibility: both`.** A persona is talked-to AND
> dispatchable; a chat-only persona cannot be dispatched as a subagent
> (`runSubagent` hard-rejects it). When `type == persona`, set `both` — do not
> offer `chat`-only.

> Note: a cron- or autopilot-dispatched agent must be `subagent` or `both`. If the
> user describes a background/automation helper, steer them away from `chat`-only.

### Q4: Tools

> "What does this agent need to do with files and the vault? (Pick the closest
> match)"

Present via AskUserQuestion with options:

- **Read only** — searches and reads files but never modifies them.
- **Creates new files** — writes new files but doesn't edit existing ones.
- **Reads and edits files** — full read/write/edit access.
- **Needs shell commands** — requires Bash for CLI operations or filesystem tasks.

Map the answer to a tool set. **Declare tools by their bare name** — never the
`mcp__…__`-prefixed form (see phases/02-generate.md for why):

| Choice | `tools:` |
|--------|----------|
| Read only | `[Read, Glob, Grep, knowledge_search, Bash]` |
| Creates new files | `[Read, Write, Glob, Grep, knowledge_search, Bash]` |
| Reads and edits | `[Read, Write, Edit, Glob, Grep, knowledge_search, Bash]` |
| Needs shell commands | `[Read, Write, Edit, Glob, Grep, knowledge_search, Bash]` |

`AskUserQuestion` is available to every agent. Include `knowledge_search` so the
agent can pull prior context. (Bash gives access to the `orion` CLI — `orion para`,
`orion knowledge`, etc.) If the user has a specific tool in mind, add its bare
name. Omitting `tools:` entirely means "all available tools" — only do that if the
user genuinely wants an unrestricted agent.

### Q5: PARA scope (optional context for the body)

> "Which parts of the vault does this agent work with — Projects, Areas,
> Resources, Inbox, Archive, or all of them?"

This doesn't map to a `config.yaml` field; it informs the `AGENTS.md` body so the
agent knows where to look and where to write. Capture it to make the body
specific.

### Q5b (persona only): PARA home

> "Where should this persona's work live — a Project bundle or a Resource bundle?
> And what should it be named?"

Present the home TYPE via AskUserQuestion:

- **Project** — for a persona that owns ongoing work (e.g. a Creative Director's
  studio). Default for most personas.
- **Resource** — for a reference-style persona (a curator over reference material).

Capture the home type (`project` | `resource`) + a name. Boundaries are soft — let
the user pick. In Phase 3 you'll create this bundle with
`orion para create-entity --type <project|resource> --name "<name>" --json` and
stamp the returned path into `config.home`. Utilities skip this entirely.

### Q5c (persona only): Connectors

> "Does this persona need any external services (e.g. a Notion, Linear, or GitHub
> MCP server)? Name the MCP server slugs, or say 'none'."

Capture the connector server slugs into `connectors:`. In Phase 3 you'll STAGE each
into the vault `.mcp.json` and DETECT its status — you will NOT complete sign-in
(that's a user-owned Settings action). **AVOID the reserved server names**
(`services`, `canvas`, `orion`, `orion-tools`, `shadcn`, `docs`, `claude-code-docs`)
— the runtime rejects them. If the persona needs no external services, leave
`connectors: []`. Utilities skip this.

### Q6: Output type

> "What kind of output does this agent produce?"

Present via AskUserQuestion with options:

- **Conversational** — responds with analysis, advice, or answers (no files).
- **Markdown files** — creates structured markdown documents.
- **YAML metadata** — updates entity metadata (`index.md` manifest frontmatter).
- **Mixed** — a combination of conversation and file output.

If the user picks "Markdown files" or "Mixed", ask a follow-up:

> "What sections should the output document have? (e.g., Summary, Findings,
> Recommendations)"

This shapes the "Output format" section of `AGENTS.md`.

### Q7: Voice / seed memory

**Utility:** SKIP this question — a utility NEVER gets `SOUL.md` or `MEMORY.md`
(the loader strips a utility's `SOUL.md` and warns).

**Persona:** the persona's VOICE (`SOUL.md`) and seed (`MEMORY.md`) are part of its
identity, so capture them:

> "How should this persona sound, and what should it always know to start? (We
> capture the voice as concrete phrase-banks — phrases it uses / never uses,
> opening / closing templates — not adjectives.)"

- Capture the voice for `SOUL.md` — prefer concrete phrase-banks over adjectives.
  `SOUL.md` MAY ship as a brief stub and be refined later.
- Capture any starting knowledge for `MEMORY.md` (a lean static seed).
- Remember the split: `AGENTS.md` carries the COMPETENCE (it must stand alone on
  dispatch), `SOUL.md` is the talked-to VOICE on top, `MEMORY.md` is the seed. All
  three load for top-level chat sessions only; `SOUL.md`/`MEMORY.md` are dropped
  when the persona runs as someone's subagent.

### Q8: Follow-up behavior (optional)

> "After this agent finishes, what should happen next? Any follow-up actions?"

Present via AskUserQuestion with options:

- **Nothing** — standalone, no follow-up.
- **Suggest related tasks** — recommend next steps to the user.
- **Hand back to the user** — present results and let the user decide (the
  AI-WITH-YOU seam — a good default).

Capture this for the "Follow-up" section of the body. Keep the user's last move
intact: the agent proposes; the user decides.

## Post-interview summary

After the relevant questions are answered, present a structured summary.

**Persona summary:**

```
Agent Summary

Type:        persona
Name:        {slug}
Role:        {role}
Vibe:        {vibe}
Born:        {YYYY-MM-DD}    Version: {version}    Avatar: {emoji}
Purpose:     {purpose}
Visibility:  both           (required for personas)
Tools:       {bare tool list + skill: refs}
Works with:  {PARA scope}
Home:        {project | resource} "{name}"   (created in Phase 3)
Connectors:  {server slugs, or none}
Output:      {output type}
Voice:       SOUL.md (phrase-banks)
Seed memory: MEMORY.md
Follow-up:   {behavior}

Does this look correct? [Yes, generate the agent / Let me change something]
```

**Utility summary:**

```
Agent Summary

Type:        utility
Name:        {slug}
Purpose:     {purpose}
Visibility:  {subagent | both}
Tools:       {bare tool list}
Works with:  {PARA scope}
Output:      {output type}
Follow-up:   {behavior}
(No SOUL.md / MEMORY.md / PARA home / connectors — this is a utility.)

Does this look correct? [Yes, generate the agent / Let me change something]
```

Use AskUserQuestion for the confirmation. If the user wants changes, ask which
field to update and re-ask that question. Once confirmed, proceed to Phase 2.
