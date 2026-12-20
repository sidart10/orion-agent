---
name: capture-youtube-transcript
description: "Save a YouTube (or other video/talk) transcript as a typed, tagged, deduped resource. Use whenever the user wants to keep the words from a video — 'save this video's transcript', 'capture this talk', 'transcribe this YouTube link for my notes', 'save the captions'. Files it as type=transcript via the orion CLI capture sink, with the video URL recorded as provenance."
trigger: "save transcript|video transcript|youtube transcript|capture this talk|save the captions|transcribe this video|save this video"
allowed-tools: [AskUserQuestion, Bash, Read, Glob, Grep, reindex]
version: "1.0.0"
commandName: capture-youtube-transcript
argument-hint: "[youtube url | transcript text]"
user-invocable: true
---

# Capture YouTube Transcript

Save the words from a video as a `transcript`-typed resource. Like the other
capture skills this is a thin wrapper over the `orion para capture-resource`
sink — it fetches, normalizes, **dedups**, and files with provenance — specialized
to type the result as a **transcript** and to handle the two ways a transcript
arrives.

## Why the sink, not WebFetch

Fetching goes through `orion para capture-resource` (Node `fetch` via Bash). Do
**not** use `WebFetch`, `exa`, or `firecrawl`; they are not part of Orion's Pi
tool surface. The CLI verb is the supported capture path.

> **Honest limitation:** the sink fetches whatever the URL *serves* over HTTP. A
> bare YouTube watch URL serves the page (largely JS-rendered), not the spoken
> transcript. So prefer, in order: (1) the user pastes the transcript text, or
> (2) a direct transcript/captions URL, or (3) the watch URL as a typed
> placeholder. Don't claim you captured the spoken words when you only fetched the
> page — say what was actually saved.

## The controlled type vocabulary

This skill files `transcript`. The full controlled set (never invent others) is
`bookmark | paper | transcript | note | collection`; if the link is clearly not a
video (e.g. an article), hand off to `capture-url` instead of forcing `transcript`.

## Execution flow

### Step 1 — Determine what you actually have

- **Pasted transcript text** → you have the real words. You'll save them directly.
- **A transcript / captions URL** → the sink can fetch it.
- **Only a watch URL** → the sink fetches the page; tell the user this is a
  placeholder unless they can supply the transcript text/URL.

Get the video **title** (for a good name) and propose 2–5 normalized lowercase
tags from the topic. If there's no input at all, ask the user (AskUserQuestion).
When no user is present (cron/autopilot/bot — the question auto-denies), stop
and report the missing input instead of asking.

### Step 2 — Propose, then save on confirm (AI-WITH-YOU)

Show the user what you'll save — `title · transcript · source (the video URL) ·
tags` — and whether it's the real transcript or a page placeholder. Let them
confirm or adjust. One primary action: **Save**.

### Step 3 — Save via the sink (on confirm)

When you have a fetchable URL (a captions/transcript URL, or the watch URL as a
placeholder):

```bash
orion para capture-resource --url "<video-or-transcript-url>" --type transcript --tags "<tag1,tag2>" --title "<video title>" --json
```

When the user **pasted the transcript text** (no fetchable transcript URL), save
the text directly so the actual words are preserved, still recording the video URL
as provenance — e.g. write it under `Resources/transcript/` with the same frontmatter
shape (`type: resource`, `resource_type: transcript`, `source_url`, `captured_at`,
`tags`) via the file tools, or pass a data path the sink can read. Read the JSON
result: `deduped: true` means it's already saved — link it, don't duplicate.

When a **new** transcript was filed (sink `deduped: false`, or you wrote the file
directly), call the `reindex` tool on its path so the words are searchable now:

```
reindex({ path: "<the filed transcript path>" })
```

Skip on `deduped: true`. Fail-soft — if it errors the file is still saved.

### Step 4 — Confirm

Report the title, that it's typed `transcript`, its tags, the path, and the source
video URL (provenance) — and be explicit about whether the body is the real
transcript or a page placeholder.

## Core rules

1. **Fetch via the sink, never WebFetch/exa/firecrawl** — preserve the Pi-runtime
   capture and provenance contract.
2. **Type is `transcript`** for videos; the full vocab is
   `bookmark | paper | transcript | note | collection`; hand off non-videos to `capture-url`.
3. **Propose, the user accepts** (AI-WITH-YOU) — and be honest about transcript vs placeholder.
4. **Trust the sink's dedup** — on `deduped: true`, link the existing one.
5. **Provenance** — always record the video `source_url` (the sink stamps it; for
   pasted text, record it yourself).
6. **Bare tool names; via the `orion para capture-resource` CLI in Bash.** Never the
   `mcp__orion__`-prefixed form. Bare names work across Pi providers.

## Error handling

| Error | Action |
| --- | --- |
| Only a watch URL, no transcript available | Save as a typed placeholder; tell the user it's the page, not the spoken words; offer to save pasted text instead |
| `deduped: true` | Don't duplicate; link the existing transcript |
| `Fetch failed` | Tell the user the URL didn't load; ask for the transcript text instead |
| No active vault | Tell the user to sign in first |
