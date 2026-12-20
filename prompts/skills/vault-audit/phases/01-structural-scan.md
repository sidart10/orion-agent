# Phase 1: Structural Scan

Scan the entire vault directory structure. Build a complete entity inventory, detect structural issues, and identify misplaced or orphaned content.

## Objective

- Inventory all entities across all 5 PARA categories
- Detect empty categories and orphaned directories
- Find duplicate entity names across categories
- Identify entities without `index.md`

## Execution

### 1.1 Entity Inventory

List entities per PARA category:

```bash
orion para list-entities --type project --json
orion para list-entities --type area --json
orion para list-entities --type resource --json
```

Also check Inbox and Archive:

```bash
orion para list-inbox --json
```

For Archive, read the Archive directory directly:

```bash
ls "$ORION_VAULT_ROOT/Archive/" 2>/dev/null || echo "[]"
```

Build an inventory table:

```
Entity Inventory

| Category  | Count | Status |
|-----------|-------|--------|
| Projects  | {{N}} | {{OK/Issues}} |
| Areas     | {{N}} | {{OK/Issues}} |
| Resources | {{N}} | {{OK/Issues}} |
| Archive   | {{N}} | -- |
| Inbox     | {{N}} | {{OK if 0, else "N items pending"}} |
| Total     | {{N}} | |
```

### 1.2 Empty Category Detection

Flag any PARA category with zero entities:

```bash
# Check each category directory
for cat in Projects Areas Resources Archive Inbox; do
  count=$(ls "$ORION_VAULT_ROOT/$cat/" 2>/dev/null | wc -l)
  echo "$cat: $count entries"
done
```

An empty Projects/ or Areas/ is a structural concern. Empty Inbox/ is healthy.

### 1.3 Orphaned Directory Detection

Scan for directories that exist but have no `index.md`:

```bash
# Find directories in PARA categories without index.md
for cat in Projects Areas Resources; do
  for dir in "$ORION_VAULT_ROOT/$cat"/*/; do
    if [ -d "$dir" ] && [ ! -f "$dir/index.md" ]; then
      echo "ORPHAN: $dir (no index.md)"
    fi
  done
done
```

Exclude structural directories in Resources (contacts/, decisions/, media/, notes/, session-logs/, templates/) from orphan detection -- these are scaffolded at vault creation.

### 1.4 Duplicate Detection

Search for entities with identical or near-identical names across categories:

1. Collect all entity slugs from Projects, Areas, and Resources
2. Check for exact name matches across categories (e.g., "marketing" in both Projects/ and Areas/)
3. Check for "(copy)", "(updated)", or numbered variants within the same category

For each duplicate found:
- Read both `index.md` files (frontmatter + body)
- Compare creation dates and content
- Present comparison to user

```
Duplicate detected:

A: Projects/marketing/ -- created 2026-03-01, status: executing
B: Areas/marketing/ -- created 2026-01-15, status: active

Analysis: B is an ongoing Area, A is a time-bound Project.
Recommendation: Both are valid -- different PARA types. Consider renaming Project to "marketing-campaign-q2" for clarity.
```

### 1.5 Inbox Age Check

For each inbox item, check how long it has been waiting:

- < 24 hours: normal
- 24-48 hours: aging
- > 48 hours: overdue -- flag for immediate triage

## Output

Compile all findings into a structured report section. Pass the following to Phase 2:

- Entity inventory (counts per category)
- List of empty categories
- List of orphaned directories
- List of duplicates found
- Inbox age breakdown
- Total structural issues count
