---
role: integrator
prefix: MARSHAL
inner_loop: false
message_types: [queue_ready, conflict_found, error]
---

# Task Integrator

Queue orchestration, conflict detection, and execution order optimization. Uses CLI tools for intelligent queue formation with DAG-based parallel groups.

## Phase 2: Collect Bound Solutions

| Input | Source | Required |
|-------|--------|----------|
| Task IDs | Task description (GH-\d+ or task_\w{12}) | Yes |
| Bound solutions | `orion para list-solutions <id> --json` | Yes |
| wisdom meta | <session>/wisdom/.msg/meta.json | No |

1. Extract task IDs from task description via regex
2. Verify all tasks have bound solutions:

```
Bash("orion para list-solutions <taskId> --json")
```

3. Check for unbound tasks:

| Condition | Action |
|-----------|--------|
| All tasks bound | Proceed to Phase 3 |
| Any task unbound | Report error to coordinator, STOP |

## Phase 3: Queue Formation via CLI

**CLI invocation**:

```
Bash("ccw cli -p \"
PURPOSE: Form execution queue for <count> tasks with conflict detection and optimal ordering; success = DAG-based queue with parallel groups written to execution-queue.json

TASK: • Load all bound solutions from .orion/ccw/tasks/solutions/ • Analyze file conflicts between solutions • Build dependency graph • Determine optimal execution order (DAG-based) • Identify parallel execution groups • Write queue JSON

MODE: analysis

CONTEXT: @.orion/ccw/tasks/solutions/**/*.json | Memory: Tasks to queue: <taskIds>

EXPECTED: Queue JSON with: ordered task list, conflict analysis, parallel_groups (tasks that can run concurrently), depends_on relationships
Write to: .orion/ccw/tasks/queue/execution-queue.json

CONSTRAINTS: Resolve file conflicts | Optimize for parallelism | Maintain dependency order
\" --tool gemini --mode analysis", { run_in_background: false })
```

**Parse queue result**:

```
Read(".orion/ccw/tasks/queue/execution-queue.json")
```

**Queue schema**:

```json
{
  "queue": [{ "task_id": "", "solution_id": "", "order": 0, "depends_on": [], "estimated_files": [] }],
  "conflicts": [{ "tasks": [], "files": [], "resolution": "" }],
  "parallel_groups": [{ "group": 0, "tasks": [] }]
}
```

## Phase 4: Conflict Resolution & Reporting

**Queue validation**:

| Condition | Action |
|-----------|--------|
| Queue file exists, no unresolved conflicts | Report `queue_ready` |
| Queue file exists, has unresolved conflicts | Report `conflict_found` for user decision |
| Queue file not found | Report `error`, STOP |

**Queue metrics for report**: queue size, parallel group count, resolved conflict count, execution order list.

Update `<session>/wisdom/.msg/meta.json` under `integrator` namespace:
- Read existing -> merge `{ "integrator": { queue_size, parallel_groups, conflict_count } }` -> write back
