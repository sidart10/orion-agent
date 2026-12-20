# Phase 3: Health Report

Compute a 5-metric weighted health score, generate the final report, and present actionable recommendations.

## Objective

- Compute vault health score from 5 weighted metrics
- Identify auto-fixable issues
- Generate prioritized recommendations
- Present report to user with fix options

## Health Score Computation

### 5-Metric Weighted Score

| Metric | Weight | How to Compute | Ideal |
|--------|--------|---------------|-------|
| **Inbox Overflow** | 25% | `max(0, 100 - (inbox_count * 10))` -- 0 items = 100, 10+ items = 0 | 0 items in Inbox |
| **Metadata Completeness** | 25% | `(entities_with_all_required_fields / total_entities) * 100` | 100% of entities have required frontmatter fields |
| **Tag Coverage** | 20% | `(entities_with_tags / total_entities) * 100` | 100% of entities have at least 1 tag |
| **Stale Rate** | 15% | `max(0, 100 - (stale_entities / active_entities * 100))` -- lower stale = higher score | 0 stale entities |
| **Memory Index** | 15% | Check `orion knowledge status --json` -- indexed files vs total files | All content indexed |

```
Health Score = (inbox_score * 0.25) + (metadata_score * 0.25) + (tag_score * 0.20) + (stale_score * 0.15) + (memory_score * 0.15)
```

### Score Interpretation

| Range | Grade | Meaning |
|-------|-------|---------|
| 90-100 | Excellent | Vault is well-maintained |
| 75-89 | Good | Minor issues, healthy overall |
| 60-74 | Fair | Several areas need attention |
| 40-59 | Poor | Significant maintenance needed |
| 0-39 | Critical | Vault needs immediate attention |

## Report Generation

Present the full report to the user:

```
Vault Health Report -- {{date}}

Health Score: {{score}}% ({{grade}})

Metric Breakdown:
  Inbox Overflow:        {{score}}% (weight 25%) -- {{inbox_count}} items
  Metadata Completeness: {{score}}% (weight 25%) -- {{complete}}/{{total}} entities
  Tag Coverage:          {{score}}% (weight 20%) -- {{tagged}}/{{total}} entities
  Stale Rate:            {{score}}% (weight 15%) -- {{stale_count}} stale entities
  Memory Index:          {{score}}% (weight 15%) -- {{indexed}}/{{total}} files

Structure:
  Projects:  {{count}} ({{active}} active, {{completed}} completed)
  Areas:     {{count}}
  Resources: {{count}}
  Archive:   {{count}}
  Inbox:     {{count}} items pending

Issues Found: {{total_issues}}
  Structural: {{count}} (orphaned dirs, duplicates, empty categories)
  Metadata:   {{count}} (missing fields, parse errors)
  Staleness:  {{count}} (entities not updated in 60+ days)
  Tags:       {{count}} (unused, synonyms, missing)

Auto-Fixable: {{count}}
```

## Auto-Fixable Issues

Identify issues that can be fixed without user input:

| Issue Type | Auto-Fix Action |
|------------|----------------|
| Missing `status` field | Add `status: active` based on category |
| Empty `tags` array | Cannot auto-fix -- needs user input |
| Missing `created` date | Set from directory creation time |
| Completed project in Projects/ | Offer to `orion para archive-entity <slug>` |

Present auto-fixable issues as a batch:

```
Found {{N}} auto-fixable issues:

1. [Fix] Add missing 'created' date to 3 entities (use directory timestamps)
2. [Fix] Add missing 'status: active' to 2 Areas without status
3. [Fix] Archive 1 completed project (Projects/old-campaign/)

Apply all {{N}} fixes? [Yes / Let me review each / Skip]
```

Use AskUserQuestion for the batch confirmation:

```
AskUserQuestion({
  questions: [{
    question: "Found {{N}} auto-fixable issues. How should I proceed?",
    header: "Auto-Fix",
    options: [
      { label: "Apply all fixes", description: "Fix all {{N}} issues automatically" },
      { label: "Review each", description: "Show me each fix before applying" },
      { label: "Skip", description: "Don't fix anything, just report" }
    ]
  }]
})
```

## Recommendations

Generate prioritized recommendations based on findings:

**Priority order:**
1. **Critical** -- Inbox overflow (>5 items), missing `index.md` files
2. **High** -- Stale projects (90+ days), metadata gaps in active entities
3. **Medium** -- Tag inconsistencies, stale areas (60-90 days)
4. **Low** -- Tag merge suggestions, structure evolution opportunities

Format each recommendation with a clear action:

```
Recommendations (ordered by impact):

1. [CRITICAL] Triage 8 inbox items -- run /inbox-triage
2. [HIGH] Archive Projects/prototype-v1/ -- dormant for 120 days
3. [HIGH] Add index.md to 2 orphaned directories in Resources/
4. [MEDIUM] Merge tags "ml" and "machine-learning" across 5 entities
5. [LOW] Consider creating an Area for "Machine Learning" (5 related resources)
```

## Trend Tracking

If a prior audit post-it exists (from `orion knowledge search`), compare:

- Health score trend (improving / stable / declining)
- Inbox trend (growing / shrinking)
- Stale entity trend

```
Trend (vs last audit):
  Health score: 78% -> 82% (improving)
  Inbox items: 5 -> 3 (improving)
  Stale entities: 4 -> 6 (declining -- attention needed)
```

## Output

The health report IS the final output of the vault-audit skill. After presenting:

1. Execute any auto-fixes the user approved
2. Store the post-it via `orion knowledge store`
3. Include `### Suggested next agent` if applicable (see SKILL.md)
