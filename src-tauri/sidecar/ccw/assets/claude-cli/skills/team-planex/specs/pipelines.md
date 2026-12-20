# PlanEx Pipeline Definitions

## Pipeline Diagram

Issue-based beat pipeline — planner creates EXEC-* tasks at runtime as solutions are completed.

```
PLAN-001 ──> [planner] task-1 solution -> EXEC-001
                        task-2 solution -> EXEC-002
                        ...
                        task-N solution -> EXEC-00N
                        all_planned signal

EXEC-001 ──> [executor] implement task-1
EXEC-002 ──> [executor] implement task-2
...
EXEC-00N ──> [executor] implement task-N
```

## Beat Cycle

Event-driven Spawn-and-Stop. Each beat = coordinator wake -> process callback -> spawn next -> STOP.

```
Event                   Coordinator              Workers
----------------------------------------------------------------------
User invokes -------> Phase 1-3:
                        Parse input
                        TeamCreate
                        Create PLAN-001
                      Phase 4:
                        spawn planner ---------> [planner] Phase 1-5
                        STOP (idle)                      |
                                                         |
callback <-- planner task_ready -(per task)-----------+
         handleCallback:
           detect new EXEC-* tasks
           spawn executor ---------------------> [executor] Phase 1-5
           STOP (idle)                                   |
                                                         |
callback <-- executor impl_complete ---------------------+
         handleCallback:
           mark task done
           check next ready EXEC-*
           spawn next executor / STOP
```

## Task Metadata Registry

| Task ID | Role | Dependencies | Description |
|---------|------|-------------|-------------|
| PLAN-001 | planner | (none) | Requirement decomposition: parse input, create tasks, generate solutions, create EXEC-* tasks |
| EXEC-001 | executor | PLAN-001 (created at runtime by planner) | Implement solution for task #1 |
| EXEC-002 | executor | PLAN-001 (created at runtime by planner) | Implement solution for task #2 |
| EXEC-00N | executor | PLAN-001 (created at runtime by planner) | Implement solution for task #N |

> EXEC-* tasks are created by planner at runtime (per-task beat), not predefined in the task chain.

## Execution Method Selection

| Condition | Execution Method |
|-----------|-----------------|
| `--exec=codex` specified | codex |
| `--exec=gemini` specified | gemini |
| `-y` or `--yes` flag present | Auto (default gemini) |
| No flags (interactive) | AskUserQuestion -> user choice |
| Auto + task_count <= 3 | gemini |
| Auto + task_count > 3 | codex |

## Input Type Detection

| Input Pattern | Type | Action |
|--------------|------|--------|
| `task_\w{12}` pattern | Task IDs | Use directly |
| `--text '...'` flag | Text requirement | Create tasks via `orion para create-task` |
| `--plan <path>` flag | Plan file | Read file, parse phases, batch create tasks |

## Checkpoints

| Trigger | Condition | Action |
|---------|-----------|--------|
| Planner complete | all_planned signal received | Wait for remaining EXEC-* executors to finish |
| Pipeline stall | No ready tasks + no running tasks + has pending | Coordinator checks blockedBy chains, escalates to user |
| Executor blocked | blocked > 2 tasks | Coordinator escalates to user |

## Scope Assessment

| Factor | Complexity |
|--------|------------|
| Issue count 1-3 | Low |
| Issue count 4-10 | Medium |
| Issue count > 10 | High |
| Cross-cutting concern | +1 level |
