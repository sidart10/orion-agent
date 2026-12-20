---
name: promote-collection
description: "Promote a tag/topic into a durable collection — a topic-page that gathers the resources sharing a theme. Use when a tag cluster has proven itself and the user wants it to become a real, browsable collection: 'make a collection from #ai', 'turn my prediction-markets notes into a topic', 'group these into a collection', 'promote this topic'. Gathers the members, proposes a name + member list + a short rollup, and ONLY on the user's accept mints a collection resource that links its members by path."
trigger: "promote collection|make a collection|create a collection|turn .* into a (topic|collection)|group these into a collection|promote this topic|collection from"
allowed-tools: [Bash, Read, Write, Edit, Glob, Grep, AskUserQuestion]
version: "1.0.0"
commandName: promote-collection
argument-hint: "[tag | topic]"
user-invocable: true
---

# Promote a topic into a collection

A **collection** is the durable end of the topic spine: when a tag cluster proves
it matters, the user promotes it into a real `collection` resource — a topic-page
with its own body, a short rollup, and **links to its members**. Most tag clusters
never become collections; you mint one only on the user's say-so (AI-WITH-YOU).

> **Members are referenced BY PATH, not by a DB link.** Captured resources come in
> two shapes — light capture files under `Resources/<type>/<slug>.md` (which have
> NO `para_resources` row / id) and folder-entity resources (which do). The link
> primitive (`orion para link-entities` / memory_edges) only supports
> resource↔project and resource↔area and needs entity ids — so it CANNOT link a
> collection to its member resources. A collection therefore records its members
> as **vault-relative paths** in its own body, which works uniformly for both
> shapes. Do not try to link members via `link-entities`.

## CLI verbs (run via Bash on Orion's Pi runtime)

```bash
# Gather candidate members for a tag/topic:
orion para list-entities --type resource --json          # folder-entity resources (has tags)
grep -rln "tags:" "$ORION_VAULT_ROOT/Resources" | xargs grep -lI "<tag>" 2>/dev/null   # light capture files w/ the tag in frontmatter

# Mint the collection (a resource sub-typed `collection`):
orion para create-entity --type resource --name "<Collection Name>" \
  --metadata '{"resourceType":"collection","tags":"<tag1,tag2>","description":"<one line>"}' --json
# -> creates Resources/<slug>/index.md (frontmatter fence + body)
```

`resourceType` is always `collection` here (one of the controlled vocab
`bookmark|paper|transcript|note|collection`). `tags` is a comma-separated string.

## Flow

### 1 · Identify the topic
From the user's request (or the `[tag]` arg), pick the tag/topic to promote.

### 2 · Gather members
Collect every resource carrying that tag, from BOTH shapes:
- **Entity resources:** `orion para list-entities --type resource --json`, keep those whose `tags` include the topic.
- **Light capture files:** find `Resources/<type>/<slug>.md` files whose frontmatter `tags` include the topic (grep, then Read to confirm). Record each member's vault-relative path (`Resources/...`) and, when present, its `source_url` + title.

### 3 · Propose (the user-owned seam)
Show the user, before creating anything:
- the **collection name** (a clean topic title),
- the **member list** (title · path · source),
- a **1–2 line rollup** (what this topic is about).
Use `AskUserQuestion` to let them accept, rename, drop members, or cancel. Never
mint a collection that wasn't accepted; never silently retag the members.

### 4 · Mint on accept
1. `orion para create-entity --type resource --name "<name>" --metadata '{"resourceType":"collection","tags":"<topic>","description":"<rollup>"}'`.
2. `Read` the new `Resources/<slug>/index.md`, then `Edit` it to append a
   `## Members` section + provenance — preserve the frontmatter byte-for-byte:

   ```markdown
   ## Members

   - [<title>](<vault-relative-path>) — <source_url or "captured note">
   - …

   <!-- orion:collection promoted-from="<topic>" promoted-at="<ISO>" members="<N>" -->
   ```
3. Leave a slot for a distilled rollup (the `distill-resource` skill can fill the
   body later). Confirm what you created (name + member count + path).

## Rules
1. **Promotion is user-initiated.** Propose → accept; no auto-promote, no silent retag.
2. **One collection per accept**, with provenance (`promoted-from` + `promoted-at`).
3. **Members by PATH** — never via `link-entities` (unsupported for resource↔resource + light files have no id).
4. **Preserve members** — do not move, rewrite, or re-file the member resources; the collection only references them.
5. **Bare tool names**; create via `orion para create-entity` in Bash. Bare names
   work across Pi providers.

## Errors
| Situation | What to do |
|-----------|------------|
| No resources carry the topic | Tell the user there's nothing to collect yet; don't mint an empty collection |
| `create-entity` fails | Show the error (usually bad `--metadata` JSON or no active vault); fix and re-run |
| A member path can't be resolved | Skip it, note it in the confirmation, keep the rest |
| A collection of that name already exists | Ask whether to add to it or pick a new name |
