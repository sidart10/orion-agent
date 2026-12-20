---
name: inbox-triage
description: "Triage the inbox — read each captured item, PROPOSE where it goes (bucket + type + tags), and after you accept, FILE it as a typed, provenanced resource (or route it to a project/area/task). Use when the user wants to sort, file, clear, or process their inbox, or 'file my notes'. The agent reads and proposes; you accept, redirect, or edit — nothing is filed silently."
trigger: "triage inbox|sort inbox|process inbox|clear inbox|clean inbox|inbox triage|file my notes|sort my notes"
allowed-tools: [Bash, Read, Write, Edit, AskUserQuestion, reindex]
version: "2.0.0"
commandName: inbox-triage
argument-hint: "[itemId | optional focus]"
user-invocable: true
---

# Inbox Triage — AI reads, you accept, it files

The inbox is a pile of things you captured but haven't decided about. Your job
is to **read each item, understand it, and PROPOSE where it belongs** — then let
the user **accept, redirect, or edit** before anything is filed. This is the
capture/triage loop done right: the intelligence is *your* inline reading of each
item; the user owns every filing decision (AI-WITH-YOU).

> **The seam is non-negotiable.** You may read, classify, and propose. You may
> NOT file, move, or rewrite an item until the user accepts that specific move.
> One item's decision at a time when it's ambiguous; batch only the obvious ones
> and still show the batch for a single accept.

## The model

```
list-inbox ──► read each item ──► PROPOSE: bucket + (if resource) type + tags
                                        │
                                        ▼
                              user accepts / redirects / edits
                                        │
                                        ▼
              file via the TYPED verb ──► mark processed (leaves the queue)
```

## CLI verbs (run via Bash on Orion's Pi runtime)

```bash
# Read the queue (DB rows + filesystem items awaiting triage)
orion para list-inbox --json

# FILE — pick the verb that matches the item:
#   a link/article/paper/video the user wants kept → the typed capture sink
orion para capture-resource --url "<url>" --type "<bookmark|paper|transcript|note|collection>" --tags "<tag1,tag2>" --json
#   a standalone reference the user wants as a durable resource entity
orion para create-entity --type resource --name "<name>" --json
#   an actionable item → a tracked task
orion para create-task --project "<slug>" --title "<title>" --json

# MARK DONE — removes the item from the needs-review queue (filing already
# happened above; this does NOT move/file the file itself)
orion para process-inbox <itemId> --json

# Context for good filing decisions
orion para list-entities --type project --json
orion para list-entities --type area --json
knowledge_search "<query>"
```

`capture-resource` is the **R2 sink**: it fetches the URL body, normalizes it,
dedups on source_url + content-hash, and writes a typed file under
`Resources/<type>/` with provenance frontmatter. For a bare link, prefer it over
a manual write — you get the body, dedup, and provenance for free.

## Flow

### 1 · Scan
Run `orion para list-inbox --json`. If empty, report "Inbox is clear" and stop.
For each item, read its content (the row carries a `path`; `Read` it when you
need the body).

### 2 · Classify inline (propose)
For each item, decide from the **content** (not just metadata):
- **Bucket** — is this a Resource to keep, a note that belongs to a Project/Area,
  an actionable Task, or noise to leave in the inbox?
- **Type** (resources only) — `bookmark | paper | transcript | note | collection`
  (a link → bookmark; an arXiv/PDF paper → paper; a video/talk → transcript; a
  written idea/reference → note; a themed set → collection).
- **Tags** — a few normalized, lowercase tags from the content.

Present your proposal compactly: for each item, what it is, where it goes, the
proposed type + tags, and your one-line reason. Group obvious same-destination
items together.

### 3 · Accept (the user-owned seam)
Use `AskUserQuestion` to let the user **accept**, **redirect** (different
bucket/type/tags), or **edit** (fix the title/tags), or **skip** (leave in
inbox). When 2–3 destinations are plausible, ASK rather than guess. Never file
an item the user hasn't accepted.

### 4 · File (only what was accepted)
For each accepted item, run the matching verb:
- **Link/article/paper/video** → `capture-resource --url … --type … --tags …`,
  then on a **new** capture (`deduped: false`) call `reindex({ path })` on the
  returned path so the body is searchable right away (skip on `deduped: true`;
  fail-soft — a reindex error never blocks filing).
- **Reference to keep as an entity** → `create-entity --type resource …`
- **Actionable** → `create-task …` (confirm the target project)
- Then `process-inbox <itemId>` to mark it done so it leaves the queue.

Preserve the original content — do not rewrite an item's body while filing
(silent-edit is a violation). If a needed Project/Area does not exist, do NOT
dump the item somewhere wrong: propose creating it (`create-entity`), and only
on the user's OK create it, then file.

### 5 · Digest
Summarize: filed (with where + type), deferred (and why), and anything that
needs a follow-up (duplicates, missing structure → suggest `vault-audit`).

## Rules
1. **Never file without an accept.** The proposal is not the filing.
2. **Never delete; never silently rewrite.** Leave ambiguous items in the inbox.
3. **Typed + provenanced, not a raw move.** Filing means a typed verb (sink /
   entity / task), never a mechanical relocation.
4. **One decision at a time when ambiguous; batch only the obvious — and still
   show the batch.**
5. **Preserve provenance** — keep the source URL / captured-at on resources.

## Errors
| Situation | What to do |
|-----------|------------|
| Empty inbox | "Inbox is clear" + the count |
| Item has no readable content | Flag as a stub, ask the user for context, leave it |
| A `capture-resource`/`create-entity` call fails | Show the error, leave the item in the inbox, continue with the next |
| Destination Project/Area missing | Propose creating it; file only after the user accepts |
| Duplicate detected | Show both, ask the user which to keep / whether to merge |
