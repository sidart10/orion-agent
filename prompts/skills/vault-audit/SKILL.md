---
name: vault-audit
description: "Audit vault health — structural scan, metadata completeness, stale content, and health scoring. Use when the user wants to check vault integrity or run maintenance."
trigger: "vault audit|vault health|check vault|health check|audit my vault"
allowed-tools: Bash, Read, Write, Edit, AskUserQuestion, Agent
---

# Vault Audit — PARA Vault Health Check

Comprehensive vault audit with 3 depth modes. Scans structural integrity, metadata completeness, tag coverage, stale content, and memory index health. Produces a scored health report with actionable recommendations.

## Quick Start

Ask me:
- "Audit my vault" -> Quick audit (default)
- "Vault health check" -> Quick audit
- "Deep vault audit" -> Full deep-clean pass
- "Defrag the vault" -> Structural defragmentation

## Depth Modes

| Mode | Trigger Keywords | What It Does |
|------|-----------------|--------------|
| **quick** (default) | "audit", "health check", "check vault" | 3-phase: structural scan, metadata audit, health report |
| **defrag** | "defrag", "reorganize", "structural maintenance" | Quick + structural defragmentation (move misplaced entities, archive completed projects, evolve structure) |
| **deep** | "deep clean", "thorough", "the vault is a mess" | Quick + stale content scan, content quality review, redundant tags, outdated references |

## CLI Endpoints

```bash
# Entity inventory
orion para list-entities --type project --json
orion para list-entities --type area --json
orion para list-entities --type resource --json
orion para list-inbox --json

# Entity operations
orion para update-entity <slug> --status archived --json
orion para archive-entity <slug> --json

# Knowledge / memory index
orion knowledge search "<query>" --json
orion knowledge status --json
orion knowledge store "<text>" --type CONTEXT --json
```

## PARA Directory Structure (Reference)

```
~/Orion/vaults/{uid}/
  Projects/       # Active projects with goals and deadlines
  Areas/          # Ongoing responsibilities (no end date)
  Resources/      # Reference material, templates, media
  Archive/        # Completed or inactive items
  Inbox/          # Unprocessed items awaiting triage
```

All PARA categories are **uppercase**. Each entity is a folder holding one `index.md` — its metadata lives in that file's YAML frontmatter.

## Execution Flow

### Step 1: Detect Mode

Parse user input for depth mode:

| Signal | Mode |
|--------|------|
| "defrag", "reorganize", "structural" | defrag |
| "deep", "thorough", "mess", "deep clean" | deep |
| Everything else | quick |

### Step 2: Read Post-it

Check for prior audit state:

```bash
# Read post-it if it exists
orion knowledge search "vault-audit post-it last-run" --json
```

If a prior audit exists, note trends and recurring issues.

### Step 3: Execute Phases

**Quick mode** (default): Run all 3 phases in order.

| Phase | Document | Purpose |
|-------|----------|---------|
| 1 | [phases/01-structural-scan.md](phases/01-structural-scan.md) | Entity inventory, empty categories, orphaned dirs, duplicate detection |
| 2 | [phases/02-metadata-audit.md](phases/02-metadata-audit.md) | index.md frontmatter completeness, tag audit, stale content (30/60/90 days) |
| 3 | [phases/03-health-report.md](phases/03-health-report.md) | 5-metric health score, recommendations, auto-fixable issues |

**Defrag mode**: Run phases 1-3, then structural defragmentation:
- Move misplaced entities to correct categories
- Archive completed projects (ask user first)
- Detect entity clusters that warrant new Areas
- Evolve structure based on growth patterns

**Deep mode**: Run phases 1-3, then extended deep-clean:
- Stale content scan (30/60/90 day tiers)
- Content quality review (empty entities, stub descriptions)
- Redundant tag detection and merge suggestions
- Outdated references (completed project mentions in active entities)

### Step 4: Save Post-it

At the END of every execution, store audit state for next run:

```bash
orion knowledge store "vault-audit post-it: last-run={{ISO timestamp}}. Health score: {{score}}%. Issues found: {{count}}. Key findings: {{summary}}." --type CONTEXT --json
```

**What to save**: health score, issues found, recurring problems, areas degrading, recommendations made. Keep it concise -- this is a post-it, not a journal.

## Operating Principles

1. **Conservative by default** -- never delete, only archive. Never auto-merge, always ask.
2. **Transparent** -- always show what was found and what was changed.
3. **Batch confirmations** -- group similar changes together for user approval instead of asking one by one.
4. **Respect existing structure** -- adapt to the vault as it is, suggest improvements, don't force changes.
5. **Log everything** -- every change made should be traceable in the health report.

## Inter-Agent Coordination

When you detect work that another agent should handle, include a `### Suggested next agent` section at the end of your output.

### When to suggest another agent

- **architect** -- when structural issues require new Areas, reorganization of categories, or vault layout evolution
- **inbox-triage** -- when Inbox has unprocessed items older than 48 hours
- **task-manage** -- when you find stale tasks that need status updates

### Output format

```markdown
### Suggested next agent
- **Agent**: architect
- **Reason**: Found 2 entity clusters that warrant new Areas
- **Context**: 5 resources about "Machine Learning" could form a new Area. 3 completed projects need archival.
```

## Error Handling

| Error | Resolution |
|-------|------------|
| No vault found | Check `orion knowledge status --json` for vault path |
| Empty entity list | Report as finding (empty category) |
| index.md frontmatter parse error | Flag as metadata issue, suggest fix |
| Knowledge index offline | Skip memory index metric, note in report |
