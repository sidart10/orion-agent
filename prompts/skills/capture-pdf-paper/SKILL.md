---
name: capture-pdf-paper
description: "Save a research paper or PDF as a typed, tagged, deduped resource with its full text extracted. Use whenever the user wants to keep a paper or PDF — 'save this paper', 'capture this arxiv link', 'add this PDF to my research', 'file this whitepaper'. Files it as type=paper via the orion CLI capture sink, which extracts the PDF body so it's searchable later."
trigger: "save this paper|capture this paper|save this pdf|capture pdf|arxiv|add this paper|file this whitepaper|save this research"
allowed-tools: [AskUserQuestion, Bash, Read, Glob, Grep, reindex]
version: "1.0.0"
commandName: capture-pdf-paper
argument-hint: "[pdf or paper url]"
user-invocable: true
---

# Capture PDF / Paper

Save a research paper or PDF as a `paper`-typed resource with its **full text
extracted**. A thin wrapper over the `orion para capture-resource` sink — which
fetches the PDF, extracts its text (via `unpdf`), **dedups** (source_url +
content-hash), and files it with provenance — specialized to type the result as a
**paper** and to prefer the URL that yields the full body.

## Why the sink, not WebFetch

Fetching + PDF extraction happen in `orion para capture-resource` (Node `fetch` +
`unpdf`, via Bash). Do **not** use `WebFetch`, `exa`, or `firecrawl`; they are not
part of Orion's Pi tool surface. The CLI verb already does PDF text extraction.

## Prefer the PDF URL (full text) over the abstract page

The sink extracts a PDF only when the URL serves a PDF (a `.pdf` URL or a
`application/pdf` response). An **abstract page** (e.g. `arxiv.org/abs/<id>`) is
HTML — you'll only get the abstract. So when the user gives an abstract link,
**use the direct PDF URL** for the full body:

- `https://arxiv.org/abs/2310.06770` → capture `https://arxiv.org/pdf/2310.06770`

If you only have an abstract URL and no PDF URL, capture it anyway but tell the
user it's the abstract, not the full paper.

> **Local PDFs:** the sink fetches over HTTP and cannot read a local file path.
> A PDF already in the vault is already extracted + searchable by the knowledge
> substrate; to *type* it as a paper resource, use `create-resource` instead.

## The controlled type vocabulary

This skill files `paper`. The full controlled set (never invent others) is
`bookmark | paper | transcript | note | collection`; if it's not actually a
paper/PDF (e.g. a blog post), hand off to `capture-url`.

## Execution flow

### Step 1 — Resolve the best URL + classify

Get the paper URL. If it's an abstract page with a known PDF form, switch to the
**PDF URL** for full text. Derive a good **title** (the paper title, not the
filename) and propose 2–5 normalized lowercase tags from the topic.

### Step 2 — Propose, then save on confirm (AI-WITH-YOU)

Show the user what you'll save — `title · paper · the PDF source URL · tags` — and
whether you're capturing the full PDF or only an abstract. Let them confirm or
adjust. One primary action: **Save**.

### Step 3 — Save via the sink (on confirm)

```bash
orion para capture-resource --url "<pdf-url>" --type paper --tags "<tag1,tag2>" --title "<paper title>" --json
```

Read the JSON result: `deduped: false` → newly filed (the body is the extracted
PDF text); `deduped: true` → already saved (link it, don't duplicate).

On a **new** file (`deduped: false`), call the `reindex` tool on the returned
`path` so the extracted PDF text is searchable right away:

```
reindex({ path: "<path from the capture result>" })
```

Skip on `deduped: true`. Fail-soft — if it errors the paper is still saved.

### Step 4 — Confirm

Report the title, that it's typed `paper`, its tags, the path, and the source URL
(provenance) — and whether the body is the full PDF text or just the abstract.

## Core rules

1. **Fetch + extract via the sink, never WebFetch/exa/firecrawl** — this is the
   supported Pi-runtime capture path.
2. **Prefer the PDF URL** over the abstract page so the body is the full paper.
3. **Type is `paper`** for papers/PDFs; full vocab is
   `bookmark | paper | transcript | note | collection`; hand off non-papers to `capture-url`.
4. **Propose, the user accepts** (AI-WITH-YOU) — be honest about full-PDF vs abstract.
5. **Trust the sink's dedup** — on `deduped: true`, link the existing paper.
6. **Provenance** — the sink stamps `source_url` + `captured_at`; surface the source.
7. **Bare tool names; via the `orion para capture-resource` CLI in Bash.** Never the
   `mcp__orion__`-prefixed form. Bare names work across Pi providers.

## Error handling

| Error | Action |
| --- | --- |
| Only an abstract URL, no PDF URL | Capture it but tell the user it's the abstract, not the full paper |
| Local PDF path given | The sink can't fetch local files; point to `create-resource` (the vault file is already indexed) |
| `deduped: true` | Don't duplicate; link the existing paper |
| `Fetch failed` | Tell the user the PDF didn't load; offer to retry with a different URL |
| No active vault | Tell the user to sign in first |
