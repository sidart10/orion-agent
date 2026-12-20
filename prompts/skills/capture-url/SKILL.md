---
name: capture-url
description: "Fetch a web page, article, paper, or video page and save its full CONTENT as a typed, tagged, deduped resource in the vault. Use whenever the user wants to capture, clip, archive, or pull in the actual content behind a link — 'capture this article', 'save this page's content', 'clip this', 'archive this link', 'pull this in', 'read this in for me' — i.e. they want the body stored and searchable, not just a bookmark of the title. Fetches the body via the orion CLI so it works on any model (Claude or Gemini)."
trigger: "capture url|capture this article|capture this page|clip this|save this page|save the content|archive this link|pull this in|capture link|read this in"
allowed-tools: [AskUserQuestion, Bash, Read, Glob, Grep, reindex]
version: "1.0.0"
commandName: capture-url
argument-hint: "[url]"
user-invocable: true
---

# Capture URL

Fetch the **full content** behind a link and save it as a properly-typed, tagged,
deduped resource the user can find and read later. This is the *body-capture* path:
it pulls the article/paper/transcript text into the vault (not just a title).

This skill is a thin, opinionated wrapper around one Orion primitive — the
`orion para capture-resource` CLI sink. The **sink** does the mechanical work
(fetch the URL, normalize HTML→markdown / PDF→text, dedup on source_url +
content-hash, write a typed file under `Resources/<type>/` with provenance
frontmatter). **Your** job is the judgment: decide what *kind* of thing this is
and what tags it belongs under — and let the user confirm before it's filed.

> **capture-url vs create-resource:** use **capture-url** when the user wants the
> page's *content* stored (clip / archive / "pull it in"). Use **create-resource**
> when they just want to *remember the link* (a bookmark of the title, no body
> fetch). When unsure which they want, prefer capture-url for an article/paper/
> video page and create-resource for a bare "save this link".

## Why the sink, not WebFetch

Fetching MUST go through `orion para capture-resource` (Node `fetch`, run via
Bash). Do **not** use `WebFetch`, `exa`, or `firecrawl` — they are not part of
Orion's Pi tool surface. The CLI verb is the supported capture path across Pi
providers.

## The controlled type vocabulary

The sub-type is exactly one of (never invent others):

- **bookmark** — a saved web article / page
- **paper** — a research paper or PDF
- **transcript** — a video / talk / meeting transcript page
- **note** — free-form text (rare for a URL; usually one of the above)
- **collection** — a curated grouping / topic-page (rarely captured from a URL)

If `--type` is omitted the sink infers it from the URL (arxiv → paper, youtube →
transcript, else bookmark) — but you should classify it yourself and pass `--type`
so the typing reflects your understanding of the content.

## Execution flow

### Step 1 — Understand what's being captured

From the arguments / conversation, get the **URL** and figure out:

- **The sub-type** — classify it by what the link IS (an arxiv/PDF link → `paper`;
  a YouTube/video page → `transcript`; a news/blog article → `bookmark`).
- **2–5 tags** — normalized, lowercase topics (`ai-agents`, not `AI Agents`) — the
  cross-resource browse handles. Propose them from the URL, the page title, and
  anything the user told you. (If you want them grounded in the actual body, you
  may capture first, then `Read` the filed file and refine — see Step 4.)
- **A title** (optional `--title`) — the sink derives one from the page `<title>`
  if you don't pass one; pass it when you have a clearly better title.

If there's no URL in the request, ask the user for it (AskUserQuestion).

### Step 2 — Propose, then capture on confirm (AI-WITH-YOU)

Show the user what you're about to capture — `url · type · tags` — and let them
confirm or adjust the typing/tags. The user asked to capture, but the
**classification is your proposal they accept** (the click is the thinking). One
primary action: **Capture**.

### Step 3 — Capture via the sink (on confirm)

This skill runs inside the sidecar agent, which cannot call Rust IPC — capture
happens through the `orion` CLI in Bash (the same way other skills shell out):

```bash
orion para capture-resource \
  --url "<url>" \
  --type "<bookmark|paper|transcript|note|collection>" \
  --tags "<tag1,tag2>" \
  --json
```

`--tags` is a comma-separated string. Add `--title "<title>"` only when you have a
better title than the page's own. The sink fetches the body, **dedups** (on
source_url + content-hash), and writes the typed file. Read its JSON result:

- `deduped: false` → it filed a new resource at `path`.
- `deduped: true` → the same URL/content was **already captured** (`reason` is
  `source_url` or `content_hash`); nothing was written. Tell the user it's already
  saved and link the existing `path` — do **not** try to force a duplicate.

### Step 3b — Make it searchable (on a new capture)

When the sink filed a **new** resource (`deduped: false`), call the `reindex`
tool with the returned `path` so its body is searchable in the knowledge base
right away:

```
reindex({ path: "<path from the capture result>" })
```

Skip this on `deduped: true` (already indexed). It is fail-soft — if it errors,
the file is still saved and will be picked up at the next reindex, so just tell
the user it's saved. (The CLI sink can't reach the reindex queue itself; this
tool can — that's why the skill makes the call.)

### Step 4 — Confirm (and optionally refine tags from the body)

Report what was captured: the title, its type + tags, the path, the source URL
(provenance), and that it's now in the vault. If you proposed tags from the URL
alone and want them grounded in the actual content, you may now `Read` the filed
markdown and propose better tags — but only as a follow-up the user accepts; never
silently rewrite what was filed.

## Core rules

1. **Fetch via the sink, never WebFetch/exa/firecrawl.** Orion's Pi-runtime
   capture and provenance contract depends on it. Run `orion para
   capture-resource` in Bash.
2. **Controlled type vocabulary.** `--type` is always one of
   `bookmark | paper | transcript | note | collection`. Never invent a sub-type.
3. **Propose, the user accepts.** Show the proposed type + tags and let the user
   confirm/adjust before capturing (AI-WITH-YOU; the classification is a proposal).
4. **Trust the sink's dedup.** It is authoritative (source_url + content-hash). On
   `deduped: true`, link the existing resource — don't duplicate.
5. **Provenance is automatic.** The sink stamps `source_url` + `captured_at` into
   the file's frontmatter. Always surface the source URL to the user.
6. **Tags:** 2–5 normalized lowercase tags, comma-separated — real topics, not
   filler. They are the browse handles.
7. **Bare tool names; capture via the `orion para capture-resource` CLI in Bash.**
   Bare names work across Pi providers. Never the `mcp__orion__`-prefixed form.

## Error handling

| Error | Action |
| --- | --- |
| No URL given | Ask the user for the link (AskUserQuestion) |
| `deduped: true` in the result | Don't duplicate; link the existing `path`, offer to open it |
| `Fetch failed for <url>` | The page didn't load (404/timeout/blocked) — tell the user; offer to retry or to save it as a metadata-only bookmark via `create-resource` instead |
| `orion para capture-resource` errors | Show the error — usually no active vault or a bad URL; fix and re-run |
| No active vault | Tell the user to sign in first |
