---
name: capture-bookmark-batch
description: "Import a batch of bookmarks/links at once — a pasted list of URLs or a browser bookmarks export file — and capture each as a typed, tagged, deduped resource. Use whenever the user wants to bulk-import, migrate, or mass-save many links — 'import my bookmarks', 'save all these links', 'capture this reading list', 'ingest this export', 'bulk save these URLs'. Loops the orion CLI capture sink over every URL; each item is classified inline and filed for review."
trigger: "import bookmarks|import my bookmarks|bulk save|save all these links|capture these links|reading list|bookmarks export|ingest these urls|mass save|bulk import"
allowed-tools: [AskUserQuestion, Bash, Read, Glob, Grep, reindex]
version: "1.0.0"
commandName: capture-bookmark-batch
argument-hint: "[list of urls | path to bookmarks export]"
user-invocable: true
---

# Capture Bookmark Batch

Bulk-import many links at once. Each URL is captured through the **same**
`orion para capture-resource` sink the single-URL `capture-url` skill uses — so
every item is fetched, normalized, **deduped** (source_url + content-hash), and
filed as a typed resource with provenance. The difference is volume: you process
a whole list and the user reviews the batch rather than confirming each one.

## Why the sink, not WebFetch

Every fetch goes through `orion para capture-resource` (Node `fetch` via Bash).
Do **not** use `WebFetch`, `exa`, or `firecrawl` — they are not part of Orion's
Pi tool surface. The CLI verb is the supported Pi-runtime sink.

## The controlled type vocabulary

Per item, classify exactly one sub-type (never invent others):
`bookmark | paper | transcript | note | collection`. Most batch items are
`bookmark`; an arxiv/PDF link is a `paper`, a video page is a `transcript`. When
you omit `--type` the sink infers it from the URL — but classify each yourself
where the content is clearly a paper/transcript.

## Execution flow

### Step 1 — Gather the URLs

The input is either a pasted list (one URL per line, or comma/space separated) or
a path to a browser **bookmarks export** (an HTML file with `<a href>` entries).
If it's a file, `Read` it and extract the `href` URLs. De-duplicate the input list
itself before doing anything. If you can't find any URLs, ask the user
(AskUserQuestion) for the list or the export path. When no user is present
(cron/autopilot/bot — the question auto-denies), stop and report that the
input had no URLs instead of asking.

### Step 2 — Propose the batch, then import on confirm (AI-WITH-YOU)

Bulk capture is the one place you do **not** confirm every single item — that's
what the review surface is for. Instead, **propose the batch**: show the count and
a short sample of how you'll classify them (`N links · e.g. 3 papers, 1 video, the
rest bookmarks`), and get **one** confirmation to proceed. One primary action:
**Import**. The user owns the go-ahead; each filed item is then reviewable.

### Step 3 — Loop the sink (on confirm)

For each URL, classify the sub-type + propose 2–5 normalized lowercase tags
**inline**, then call the sink via Bash:

```bash
orion para capture-resource --url "<url>" --type "<sub-type>" --tags "<tag1,tag2>" --json
```

Read each JSON result and tally it: `deduped: false` → newly filed; `deduped:
true` → already saved (skip, it's not a failure); a thrown error (e.g.
`Fetch failed`) → record the URL as failed and keep going. **Never abort the whole
batch on one bad URL.**

For each item that was **newly filed** (`deduped: false`), call the `reindex`
tool on its returned `path` so the batch is searchable when it lands:

```
reindex({ path: "<path from that item's result>" })
```

Skip `reindex` on `deduped: true`. It is fail-soft — a reindex error never fails
the item; the file is saved and will be picked up at the next reindex.

### Step 4 — Report the batch summary

Report a tally: `filed N · already-saved M · failed K`, list the failed URLs (with
why), and tell the user the new items are captured and **reviewable in the Library**
(the needs-review surface). Don't claim more than happened.

## Core rules

1. **Fetch via the sink, never WebFetch/exa/firecrawl** — this preserves the
   Pi-runtime capture and provenance contract.
2. **Controlled type vocabulary** — `bookmark | paper | transcript | note | collection`.
3. **Batch seam (AI-WITH-YOU):** one confirmation for the batch, then each item is
   reviewable. Propose the plan; the user accepts the import.
4. **Trust the sink's dedup** — on `deduped: true`, skip; don't duplicate.
5. **Resilient loop** — one failed/blocked URL never aborts the batch; tally and report.
6. **Provenance is automatic** — the sink stamps `source_url` + `captured_at`.
7. **Bare tool names; capture via the `orion para capture-resource` CLI in Bash.**
   Never the `mcp__orion__`-prefixed form. Bare names work across Pi providers.

## Error handling

| Error | Action |
| --- | --- |
| No URLs found in the input | Ask the user for the list or the export file path |
| A single URL `Fetch failed` | Record it as failed, continue the batch, report it at the end |
| `deduped: true` for an item | Count it as already-saved; don't duplicate |
| `orion para capture-resource` errors (vault) | Stop and surface — usually no active vault; fix and re-run |
