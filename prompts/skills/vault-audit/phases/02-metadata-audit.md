# Phase 2: Metadata Audit

Audit `index.md` frontmatter completeness, tag coverage, and content staleness across all PARA entities.

## Objective

- Check every entity's `index.md` frontmatter for required fields
- Audit tag usage and consistency
- Detect stale content by modification date (30/60/90 day tiers)

## Execution

### 2.1 Metadata Completeness Check

For each entity in Projects, Areas, and Resources, read its `index.md` frontmatter and verify required fields:

**Required fields (all entity types):**

| Field | Required | Notes |
|-------|----------|-------|
| `name` | Yes | Human-readable name |
| `type` | Yes | project, area, or resource |
| `status` | Yes | Entity lifecycle status |
| `created` | Yes | ISO date |
| `tags` | Recommended | Array of tags |
| `description` | Recommended | One-line summary |

**Additional fields for Projects:**

| Field | Required | Notes |
|-------|----------|-------|
| `priority` | Recommended | Integer 1-5 |
| `goal` | Recommended | What success looks like |

Read each entity's `index.md`:

```bash
# For each entity directory
cat "$ORION_VAULT_ROOT/Projects/<slug>/index.md"
```

Score each entity:
- **Complete**: All required + all recommended fields present
- **Adequate**: All required fields present, some recommended missing
- **Incomplete**: Missing required fields
- **Missing**: No `index.md` at all (flagged in Phase 1 as orphan)

### 2.2 Tag Audit

Collect all tags from all entities:

1. Read every entity's `index.md` frontmatter and extract the `tags` array
2. Build a frequency table: tag -> count of entities using it
3. Flag issues:

| Issue | Threshold | Action |
|-------|-----------|--------|
| Unused tag | 1 entity only | Suggest removal or broadening |
| Synonym tags | Similar names (e.g., "ml", "machine-learning") | Suggest merge |
| Missing tags | Entity frontmatter has empty `tags: []` | Flag for tagging |
| Over-broad tag | Used by >50% of entities | Flag as non-discriminating |

Present tag health summary:

```
Tag Audit

Total unique tags: {{N}}
Well-used (2-10 entities): {{N}} tags
Under-used (1 entity): {{N}} tags
Over-broad (>50% coverage): {{N}} tags
Entities with no tags: {{N}}

Suggested merges:
- "ml" + "machine-learning" -> "machine-learning" (3 entities)
```

### 2.3 Stale Content Detection

Scan active entities (not Archive) for staleness based on file modification dates:

```bash
# Get modification times for entity directories
for cat in Projects Areas Resources; do
  for dir in "$ORION_VAULT_ROOT/$cat"/*/; do
    if [ -d "$dir" ]; then
      latest=$(find "$dir" -type f -name "*.md" | xargs stat -f "%m %N" 2>/dev/null | sort -rn | head -1)
      echo "$dir: $latest"
    fi
  done
done
```

Categorize by staleness tier:

| Tier | Age | Severity | Action |
|------|-----|----------|--------|
| Fresh | < 30 days | None | Entity is active |
| Possibly stale | 30-60 days | Low | Flag for review |
| Likely stale | 60-90 days | Medium | Suggest archiving |
| Dormant | 90+ days | High | Strong archive recommendation |

**Exceptions** -- do NOT flag as stale:
- Resources (reference material is meant to be long-lived)
- Entities with `status: paused` (intentionally on hold)

Present stale content summary:

```
Stale Content Report

Fresh (< 30 days): {{N}} entities
Possibly stale (30-60 days): {{N}} entities
  - Projects/old-campaign/ -- last modified 2026-02-15
  - Areas/side-project/ -- last modified 2026-02-20
Likely stale (60-90 days): {{N}} entities
  - Projects/beta-launch/ -- last modified 2026-01-10
Dormant (90+ days): {{N}} entities
  - Projects/prototype-v1/ -- last modified 2025-12-01

Recommendation: Archive {{N}} entities, review {{N}} entities
```

## Output

Pass the following metrics to Phase 3:

- Metadata completeness score (% of entities with all required fields)
- Tag coverage score (% of entities with at least 1 tag)
- Stale entity count and list
- Per-entity metadata issues list
- Tag merge suggestions
