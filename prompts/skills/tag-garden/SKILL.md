---
name: tag-garden
description: "Tend the vault's tags: audit every tag across PARA entities AND captured resources, find orphan/near-duplicate/over-used/dead tags, propose merges + cleanup, and surface EMERGENT TOPICS — tag clusters strong enough to promote into a collection. Use for tag cleanup, tag audits, or to find topics worth promoting."
trigger: "tag garden|clean tags|tag audit|tag cleanup|suggest topics|emerging topics|what topics"
allowed-tools: Bash, Read, Edit, Glob, Grep, AskUserQuestion
---

# Tag Garden -- Tag Analysis & Cleanup

A focused maintenance skill that audits all tags across PARA entities, identifies issues, and applies batch fixes with user confirmation.

## Workflow

### Step 1: Collect All Tags

Scan BOTH places tagged material lives — folder-entities AND the light capture
files the capture skills write — so the inventory is complete.

```bash
# Folder-entity tags (each entity's index.md frontmatter)
Bash("orion para list-entities --type project --json")
Bash("orion para list-entities --type area --json")
Bash("orion para list-entities --type resource --json")

# Light capture-file tags (Resources/<type>/<slug>.md frontmatter — these have
# NO para_resources row, so list-entities never sees them)
Bash("grep -rln 'tags:' \"$ORION_VAULT_ROOT/Resources\"")
```

For each entity, read its `index.md` frontmatter `tags:`; for each light capture
file, read its frontmatter `tags:`. Build a frequency map keyed by tag, tracking
the member's path/slug:

```
tag -> { count: N, members: [path-or-slug, ...] }
```

### Step 2: Identify Issues

Categorize all tag issues into these buckets:

| Category | Detection Rule | Example |
|----------|---------------|---------|
| **Orphan tags** | Used by only 1 entity | `#quarterly-review` on 1 project |
| **Near-duplicates** | Case variants, hyphen vs space, abbreviations | `#dev` vs `#development`, `#proj-mgmt` vs `#project-management` |
| **Over-used tags** | On >50% of all entities | `#active` on 80% of entities (too broad) |
| **Dead tags** | 0 entities (defined nowhere) | Remnants of deleted entities |

**Near-duplicate detection rules:**
- Case mismatch: `#Marketing` vs `#marketing`
- Hyphen vs no-hyphen: `#project-management` vs `#projectmanagement`
- Abbreviation: `#dev` vs `#development`, `#mgmt` vs `#management`
- Plural vs singular: `#notes` vs `#note`

### Step 3: Present Report

Display findings in this format:

```
Tag Garden Report

Total unique tags: {N}
Total entities scanned: {N}

Top Tags:
1. #{tag} -- {N} entities
2. #{tag} -- {N} entities
3. #{tag} -- {N} entities
...

Issues Found:

Near-Duplicates ({N} groups):
  - #dev + #development -> suggest keep #development ({N} entities affected)
  - #proj-mgmt + #project-management -> suggest keep #project-management ({N} entities)

Orphan Tags ({N}):
  - #{tag} -- only on {entity-slug}
  - #{tag} -- only on {entity-slug}

Over-Used Tags ({N}):
  - #{tag} -- used on {N}% of entities, consider splitting

Dead Tags ({N}):
  - #{tag} -- 0 entities
```

### Step 4: Confirm Fixes

Use AskUserQuestion to present actionable fixes:

```
Found {N} auto-fixable tag issues:

1. [Merge] #dev -> #development (3 entities)
2. [Merge] #proj-mgmt -> #project-management (2 entities)
3. [Normalize] #Marketing -> #marketing (1 entity)
4. [Remove] #old-tag (dead, 0 entities)

Apply all {N} fixes? [Yes / Let me review each / Skip]
```

If user selects "Let me review each", present each fix individually via AskUserQuestion.

### Step 5: Execute Fixes

For each approved fix, edit the affected entity's `index.md` frontmatter:

```bash
# Read the entity's index.md
Read("<vault>/Projects/<slug>/index.md")

# Edit the tags array in the frontmatter -- replace old tag with new tag
Edit("<vault>/Projects/<slug>/index.md", old_tag_line, new_tag_line)
```

**Merge fix**: In every entity that has the old tag, replace it with the canonical tag. If the entity already has the canonical tag, just remove the old one.

**Normalize fix**: Replace the malformed tag with the correctly formatted version.

**Remove fix**: Delete the tag line from the entity's `index.md` frontmatter.

After all fixes, report:

```
Tag Garden complete.
- {N} merges applied
- {N} normalizations applied
- {N} dead tags removed
- {N} entities updated
```

### Step 6: Surface Emergent Topics (the topic spine)

A tag that gathers several resources is a candidate **topic** — a theme worth
promoting into a durable `collection`. From the (cleaned) frequency map, surface
the tags strong enough to stand as a topic:

- **Promotable topic:** a tag carried by **≥ 3 resources** (entity + light files
  combined) that is NOT already a `collection`.

Present them as suggestions — never auto-promote:

```
Emerging topics you could promote into a collection:
  - #prediction-markets — 6 resources
  - #ai-agents — 4 resources

Promote one into a collection? (runs /promote-collection)
```

If the user picks one, hand off to the **`promote-collection`** skill (e.g.
`/promote-collection prediction-markets`) — it gathers the members, proposes a
name + member list + rollup, and on the user's accept mints the collection
(members referenced by path). Promotion is always the user's call.

## Tag Format Standards

When evaluating and normalizing tags, enforce:
- **Lowercase**: all tags must be lowercase
- **Hyphenated**: multi-word tags use hyphens (`project-management`, not `projectManagement` or `project_management`)
- **No spaces**: tags must not contain spaces
- **Consistent naming**: prefer full words over abbreviations unless universally understood

## Operating Principles

1. **Conservative by default** -- never delete or merge tags without asking. Always present as suggestions first.
2. **Transparent** -- show what was found and what would change before any action.
3. **Batch confirmations** -- group similar changes for user approval instead of one-by-one.
4. **Respect conventions** -- adapt to the vault's existing tag style, suggest improvements without forcing.
5. **Idempotent** -- running the audit twice with no changes should produce an empty fix list.

## Error Handling

| Error | Action |
|-------|--------|
| No entities found | Report empty vault, suggest creating entities first |
| Entity has no tags | Skip silently (not an issue) |
| `index.md` missing | Skip entity, warn in report |
| Edit fails | Report which entity failed, continue with remaining fixes |
