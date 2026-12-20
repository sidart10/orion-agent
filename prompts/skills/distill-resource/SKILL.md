---
name: distill-resource
description: "Distill a saved resource — propose its essence, a few key points, and refined tags, beside the source, for you to accept or edit. Use whenever the user wants to summarize, distill, extract the key points of, or 'pull out what matters' from a resource they've saved — 'distill this', 'summarize this article', 'what are the key takeaways', 'give me the gist of this paper', 'TL;DR this'. Writes the accepted distillation into the resource itself."
trigger: "distill this|distill resource|summarize this|summarize this article|key takeaways|key points of|gist of|tl;dr|tldr|what matters in"
allowed-tools: [AskUserQuestion, Bash, Read, Glob, Grep]
version: "1.0.0"
commandName: distill-resource
argument-hint: "[resource path or name]"
user-invocable: true
---

# Distill Resource

Turn a saved resource into its **essence** — a short summary, a few key points, and
sharper tags — and store that distillation **with** the resource so it surfaces
beside the source and stays searchable.

This is the **most restrained** AI step in Orion. Distilling is where the thinking
happens, so you **propose** candidates and the user **accepts, edits, or ignores**
them — you never decide the distillation for them and never write it silently. The
deterministic write is one Orion primitive: `orion para distill-resource`.

## Execution flow

### Step 1 — Find the resource

Resolve which saved resource to distill:

- A path was given / one was just captured → use it.
- Named ("the SWE-bench paper") → find it under `Resources/` (e.g. `Glob`
  `Resources/**/*.md` and match the title/slug). It must be a file under
  `Resources/`.
- Ambiguous or not found → ask the user which resource (AskUserQuestion).
  When no user is present (cron/autopilot/bot — the question auto-denies),
  pick the most recently captured match and note the assumption.

`Read` the resource so you distill the actual content, not the title.

### Step 2 — Propose the distillation (candidates only)

From the content, draft:

- **Essence** — 1–3 sentences capturing what this is and why it matters.
- **Key points** — 3–7 crisp bullets (the highlights worth keeping).
- **Tags** — refined/added normalized lowercase tags (merged with the resource's
  existing tags).

Show these to the user **beside the source** and let them **accept, edit, or
ignore** — this is their call, not yours. One primary action: **Save distillation**.
If they ignore it, stop and write nothing.

### Step 3 — Save the accepted distillation

Only after the user accepts (with any edits), write it via the CLI:

```bash
orion para distill-resource \
  --path "<Resources/...file>" \
  --summary "<accepted essence>" \
  --key-points "<point 1|point 2|point 3>" \
  --tags "<new,tags>" \
  --json
```

`--key-points` is a `|`-delimited string; `--tags` is comma-separated (merged with
the resource's existing tags, deduped). The verb merges the distillation into the
resource's frontmatter (`summary`, `tags`, `distilled_at`) and a `## Distilled`
body section — **idempotently**, so re-distilling later cleanly replaces the prior
distillation instead of stacking duplicates.

### Step 4 — Confirm

Report the essence you saved, how many key points, the merged tags, and that the
distillation now lives with the resource (searchable + shown beside the source).

## Core rules

1. **Minimum AI; the user owns the distillation.** Propose essence/points/tags as
   **candidates**; the user accepts, edits, or ignores. Never decide it for them.
2. **No silent writes.** Write the distillation ONLY after explicit acceptance. If
   the user ignores it, write nothing.
3. **Distill the content, not the title.** `Read` the resource body first.
4. **Idempotent.** Re-distilling replaces the prior `## Distilled` block (the verb
   handles this) — don't hand-edit the file or create a second summary.
5. **Merge tags, don't clobber.** New tags are merged with the resource's existing
   tags by the verb.
6. **Bare tool names; write via the `orion para distill-resource` CLI in Bash.**
   Never the `mcp__orion__`-prefixed form. Bare names work across Pi providers.

## Error handling

| Error | Action |
| --- | --- |
| Resource not found / ambiguous | Ask the user which resource (AskUserQuestion) |
| User ignores the proposed distillation | Write nothing; that's a valid outcome |
| `path must be a file under Resources/` | The target isn't a resource — confirm the right file |
| `file not found` | The path is wrong — re-resolve the resource |
| No active vault | Tell the user to sign in first |
