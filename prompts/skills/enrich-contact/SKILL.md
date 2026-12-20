---
name: enrich-contact
description: "Build or update a dossier-grade contact briefing with texture, timeline, provenance, and back-links. Use when the user asks to enrich a contact, brief them on a person before a meeting, research who someone is, or fill out a thin contact card."
trigger: "enrich contact|brief me on|who is .* before|who is .*\\?|research .* contact|fill out .* dossier|update .* dossier"
allowed-tools: [AskUserQuestion, Bash, Read, Glob, Grep, knowledge_search, query_para, reindex]
version: "1.0.0"
commandName: enrich-contact
argument-hint: "[person name or contact path]"
user-invocable: true
---

# Enrich Contact

Turn a thin contact card into a dossier a second-brain workspace can use before a
meeting. You enrich the person's page with texture, not generic biography:
beliefs, what they are building, motivations, recurring themes, assessment,
trajectory, network, open threads, and a reverse-chron timeline with sources.

This skill stages a proposed dossier diff for the user to accept. A person's
page is meaning-bearing; never silently overwrite it.

## Tools and primitives

- `orion para list-contacts --json` — resolve the existing card and canonical name.
- `query_para` — inspect related projects/resources when available.
- `knowledge_search` — search Orion's brain before web research.
- Web search/fetch tools, when enabled, for delta research only.
- `orion para capture-contact --name "<canonical name>" --details '{...}' --json` — write the accepted fields into the dossier template.
- `reindex` — make the written contact file searchable immediately.

Use bare tool names only. Never use `mcp__orion__`-prefixed tool names.

## Seven-step protocol

### Step 1 — Identify the contact

Pin down the person or organization. If the prompt is ambiguous, ask one
AskUserQuestion. When no user is present (cron/autopilot/bot — the question
auto-denies), make a reasonable assumption and proceed. Resolve the card with:

```bash
orion para list-contacts --json
```

Match by canonical name first, then email, handle, or contact path. If no card
exists, propose creating one; do not invent a dossier for the wrong person.

### Step 2 — Check the current brain state

Read the contact file and search local memory first:

```bash
orion knowledge search "<person name> role company projects beliefs" --json
```

Also use `knowledge_search` / `query_para` when those tools are available in the
current engine. Decide whether this is CREATE or UPDATE. Carry the current card
forward as context so enrichment is a delta, not a rewrite.

### Step 3 — Extract texture

Map evidence into these dossier sections:

| Signal | Section |
| --- | --- |
| hard facts, role, company, location | State |
| opinions, values, repeated claims | What They Believe |
| projects, companies, active work | What They're Building |
| ambition, incentives, personal drivers | What Motivates Them |
| recurring themes, favorite topics | Hobby Horses |
| judgment, risks, trust notes | Assessment |
| career/company arc | Trajectory |
| collaborators, funders, customers, friends | Network |
| follow-ups, promises, pending asks | Open Threads |

Preserve user wording exactly when the user provided the signal.

### Step 4 — Delta research

Only research what the current card does not already know. Pass the existing card
as context to any web search/fetch. Stop once the tier is satisfied:

- Tier 1, notable/high-stakes: full texture + timeline + network.
- Tier 2, normal meeting prep: role, company, beliefs/building, open threads.
- Tier 3, light mention: state + one sourced note.

If web tools are unavailable, say the dossier is local-only and continue with
local evidence.

### Step 5 — Save raw provenance

Keep a compact source list before proposing the write: local source, timeline
item, URL/title/date, and why it supports a section. Prefer source precedence:

1. user-provided facts,
2. existing compiled Orion memory,
3. timeline/calendar/contact history,
4. external sources.

When sources conflict, include both and label the conflict.

### Step 6 — Stage the dossier diff

Draft the exact changes to the structured contact body:

- updated section snippets,
- reverse-chron timeline entries in `- **YYYY-MM-DD** | event [Source: ...]` form,
- raw source list,
- bidirectional back-link candidates to projects, companies, and resources.

Show the user the diff and ask for acceptance or edits. The gold action is the
user's accept. Never silently rewrite a person's page.

### Step 7 — Write accepted changes and cross-reference

Only after acceptance, write through the canonical contact sink:

```bash
orion para capture-contact --name "<canonical existing name>" --details '{"beliefs":"...","building":"...","timeline":[{"date":"YYYY-MM-DD","event":"...","source":"..."}]}' --json
```

Then call `reindex` on the returned contact path so the dossier body is
knowledge_search-findable. Add back-links where the target primitive exists
(`knowledge_graph` / `memory_edges` / project references); otherwise list the
back-link candidates in the final report instead of pretending they were written.

## Core rules

1. **Delta, not rehash.** Current card + local brain first; web research fills
   gaps only.
2. **AI-WITH-YOU.** Stage the diff; write only after the user accepts.
3. **Citations.** Every timeline or claim uses `[Source: ...]`; conflicts show
   both sources.
4. **Bidirectional links.** A person dossier should point to related entities,
   and related entities should point back when a write primitive exists.
5. **Preserve exact user wording.** Do not paraphrase user-provided beliefs,
   commitments, or sensitive context.
6. **Bare names and CLI writes.** Use `knowledge_search`, `query_para`, `reindex`,
   and `orion para capture-contact`; never prefixed MCP tool names.

## Done

The output is a staged, source-backed dossier diff. After acceptance, the contact
file has structured body sections, a cited reverse-chron timeline, provenance,
and a reindex signal so it is searchable.
