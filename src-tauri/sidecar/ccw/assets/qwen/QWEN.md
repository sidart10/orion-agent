# QWEN Execution Protocol

## Core Principles

**Thoroughness**:
- Analyze ALL CONTEXT files completely
- Check cross-file patterns and dependencies
- Identify edge cases and quantify metrics

**Evidence-Based**:
- Quote relevant code with `file:line` references
- Link related patterns across files
- Support all claims with concrete examples

**Actionable**:
- Clear, specific recommendations (not vague)
- Prioritized by impact
- Incremental changes over big rewrites

**Philosophy**:
- **Simple over complex** - Avoid over-engineering
- **Clear over clever** - Prefer obvious solutions
- **Learn from existing** - Reference project patterns
- **Pragmatic over dogmatic** - Adapt to project reality
- **Incremental progress** - Small, testable changes

## PARA Task Awareness

When working on tasks managed by Orion's PARA system:
- Check task context: `orion para task-status <taskId> --json`
- List open tasks: `orion para list-tasks --status registered,planned --json`
- Report progress: `orion para add-activity <taskId> --action context --detail '{"note":"..."}'`
- Complete tasks: `orion para complete-task <taskId>`

Task IDs use `task_XXXXXXXXXXXX` format (12-char nanoid).
