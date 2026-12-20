---
name: create-resource
description: "Create a new resource — a bookmark, paper, transcript, note, or collection — saved to the vault properly typed, tagged, deduped, and organized. Use whenever the user wants to save, capture, file, bookmark, or remember a link, article, paper, transcript, reference, or note for later, even if they don't say the word 'resource'. The canonical way Orion resources are created."
trigger: "create resource|new resource|save resource|save this|save link|save article|save paper|capture this|bookmark this|remember this|file this|add to resources"
allowed-tools: [AskUserQuestion, Bash, Read, Write, Edit, Glob, Grep, reindex]
version: "1.0.0"
commandName: create-resource
argument-hint: "[url | note text]"
user-invocable: true
---

# Create Resource

The canonical way to save something into the user's **Resources** — their
topic-organized reference library (Tiago Forte's "R" in PARA: a topic or theme
of ongoing interest). A resource is not a dumped file: it is **typed, tagged,
deduped, and organized** so it's findable and browsable later. Your job is to
turn whatever the user is saving into one good, correctly-classified resource —
without creating a duplicate of something they already have.

You do the classification (type + tags) by **understanding the content**, not by
mechanical rules. The user owns the decision to save and the final shape.

## What a resource is (read before writing anything)

A resource is a PARA entity of `type: resource`. It carries five handles:

| Handle | What it is |
| --- | --- |
| `name` | A clear, human title for the thing being saved |
| `resourceType` | The controlled **sub-type** — exactly one of: `bookmark \| paper \| transcript \| note \| collection` |
| `tags` | 2–5 normalized, lowercase topic tags (comma-separated) — the cross-resource browse handles |
| `sourceUrl` | Provenance: the URL it came from (when there is one) — also the dedup key |
| `category` | Optional broad category/topic |

The controlled `resourceType` vocabulary (never invent others):

- **bookmark** — a saved link / web article (has a `sourceUrl`)
- **paper** — a saved research paper or PDF (usually a `sourceUrl`, often a file)
- **transcript** — a YouTube / video / meeting transcript (has a `sourceUrl`)
- **note** — a free-form reference note the user wrote or dictated (often no URL)
- **collection** — a curated grouping / topic-page (usually created by *promoting*
  a theme, but can be made directly)

## Execution flow

### Step 1 — Understand what's being saved

From the arguments / the conversation, figure out:

- **Is it a URL, a pasted note, or a reference to a file?** That mostly decides the
  `resourceType` (a link → `bookmark`; a PDF/paper → `paper`; a video/transcript →
  `transcript`; free text → `note`).
- **A clear `name`** — derive a real title from the content or the URL, not "Untitled".
- **2–5 tags** — the topics this belongs under (lowercase, normalized — `ai-agents`,
  not `AI Agents`). These are how the user will later browse across resources.
- **`category`** (optional) and a one-line **description**.
- **`sourceUrl`** — the URL, when there is one. Always record it.

If you genuinely cannot tell the `resourceType`, ask the user **one** question via
AskUserQuestion. Otherwise infer it and let the user correct it at Step 3.

> **Fetching:** this skill does NOT require fetching a URL. Record the link + a good
> title from what you already know. The fetch-and-extract path (pull the article
> body, dedup on content-hash) is the separate `capture-url` skill, which calls the
> `orion para capture-resource` sink. Do not depend on `WebFetch` here — it does not
> exist on the Pi engine.

### Step 2 — Dedup check (BEFORE creating)

Never create a duplicate of something the user already saved. Check first:

```bash
# List existing resources to scan for a same-URL / same-title match.
orion para list-entities --type resource --json

# Semantic check — is something on this topic already saved?
orion knowledge search "<title or topic>" --json
```

- If a resource with the **same `sourceUrl`** (or an obviously-same title/topic)
  already exists → **stop**. Tell the user it's already saved, link it, and offer
  to (a) open it, (b) add the new tags to the existing one, or (c) skip. Do NOT
  create a second copy.
- This is best-effort (you, reading the results). The hard `sourceUrl` /
  content-hash guard lives in the `capture-resource` sink (a later task); here you
  are the dedup.

### Step 3 — Propose, then create on confirm (AI-WITH-YOU)

Show the user the resource you're about to create — `name · resourceType · tags ·
sourceUrl` — and let them confirm or adjust the typing/tags. The user invoked the
save, but the **classification is your proposal they accept** (the click is the
thinking). One primary action: **Save**.

On confirm, create it via the CLI (this skill runs inside the sidecar agent, which
cannot call Rust IPC — writing happens through the `orion` CLI in Bash, the same
way `create-agent` runs `orion agent sync` and `create-automation` runs
`orion cron create`):

```bash
orion para create-entity \
  --type resource \
  --name "<name>" \
  --metadata '{"resourceType":"<bookmark|paper|transcript|note|collection>","tags":"<tag1,tag2>","sourceUrl":"<url-or-omit>","category":"<category-or-omit>","description":"<one line>"}' \
  --json
```

`--metadata` is JSON. `tags` is a **comma-separated string** (the DB stores it as
text). Omit keys that don't apply (e.g. no `sourceUrl` for a `note`). The
frontmatter `type` stays `resource`; the sub-type goes to `resourceType` →
the `para_resources.type` column. `--json` makes the CLI print
`{"id","slug","name","path"}` — keep the **`path`** (the entity's bundle
directory); you need it for Step 3b.

### Step 3b — Make it searchable

`create-entity` writes the resource bundle to disk but does NOT index it (the CLI
runs detached and can't reach the in-process reindex queue). So a brand-new
resource isn't findable via `knowledge_search` until you index it. Close that
seam by calling the `reindex` tool with **`scope: "entity"`** and the bundle
**`path`** the CLI returned:

```
reindex({ path: "<path from the create-entity result>", scope: "entity" })
```

`scope: "entity"` indexes the whole bundle (the manifest + any body) — not just
the `index.md` manifest frontmatter. It is fail-soft: if it errors, the resource is still saved and
will be picked up at the next reindex, so just tell the user it's saved. (This is
the same enqueue-only signal the capture skills fire after `capture-resource`.)

### Step 4 — Confirm

Report what was created: the title, its type + tags, the path, and that it's now
typed, searchable (knowledge_search), and browsable in the Library. If a source
URL was recorded, mention it as the provenance.

## Core rules

1. **Controlled type vocabulary.** `resourceType` is always exactly one of
   `bookmark | paper | transcript | note | collection`. Never invent a sub-type.
2. **Dedup before create.** Always check for an existing same-URL / same-topic
   resource first; if found, do not create a duplicate — offer to open/update/skip.
3. **Propose, the user accepts.** Show the proposed typed resource and let the user
   confirm/adjust before it's saved. Never silently file or silently rewrite the
   user's content (AI-WITH-YOU; the classification is a proposal).
4. **Provenance.** Always record `sourceUrl` when there is one.
5. **Bare tool names; create via the `orion para create-entity` CLI in Bash.**
   Bare names work across Pi providers. Never the `mcp__orion__`-prefixed form.
6. **Tags:** 2–5 normalized lowercase tags, comma-separated. They are the browse
   handles — make them real topics, not filler.
7. **Don't fetch here.** Record the URL + a good title; the body-fetch + content-hash
   dedup is the `capture-url`/sink path, not this skill.
8. **Make it searchable.** After `create-entity` succeeds, call
   `reindex({ path, scope: "entity" })` with the returned bundle `path` so the new
   resource is findable via `knowledge_search` immediately. Fail-soft — never claim
   the save failed if only the reindex did.

## Error handling

| Error | Action |
| --- | --- |
| A same-URL / same-topic resource already exists | Don't create a duplicate; link the existing one, offer to open / add-tags / skip |
| Can't determine `resourceType` | Ask the user one AskUserQuestion (the 5-value vocab) |
| `orion para create-entity` fails | Show the error — usually invalid `--metadata` JSON or no active vault; fix and re-run |
| No active vault | Tell the user to sign in first |
| User gave only a vague "save this" with no content | Ask what they want to save (the link / note / file) |
