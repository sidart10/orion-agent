---
name: task-manage
description: Interactive task management with menu-driven CRUD operations. Use when managing tasks, viewing task status, editing task fields, performing bulk operations, or viewing task history. Triggers on "manage task", "list tasks", "edit task", "delete task", "bulk update", "task dashboard", "task history", "completed tasks".
allowed-tools: Bash, Read, Write, AskUserQuestion, Agent, Glob
---

# Task Management Skill

Interactive menu-driven interface for task CRUD operations via `orion para` CLI.

## Quick Start

Ask me:
- "Show all tasks" → List with filters
- "View task GH-123" → Detailed inspection
- "Edit task priority" → Modify fields
- "Delete old tasks" → Remove with confirmation
- "Bulk update status" → Batch operations
- "Show completed tasks" → View task history
- "Archive old tasks" → Move to history

## CLI Endpoints

```bash
# Core operations
orion para list-tasks                      # List active tasks
orion para list-tasks <id> --json          # Get task details
orion para list-tasks --status completed                   # List completed tasks (from history)
orion para list-tasks --status completed --json            # Completed tasks as JSON
orion para task-status <id>               # Detailed status
orion para create-task <id> --title "..."   # Create task
orion para create-task <id> --title "..."   # Add task
orion para bind-solution <id> <solution-id>   # Bind solution
orion para update-task <id> --status completed  # Complete & auto-archive

# Solution queries
orion para list-solutions <id>             # List solutions for a single task
orion para list-solutions <id> --brief     # Brief: solution_id, files_touched, task_count
orion para list-solutions                 # Batch list all bound solutions
orion para list-solutions --status planned --brief  # Filter by task status

# Queue management
orion para queue                     # List current queue
orion para queue add <id>            # Add to queue
orion para queue list                # Queue history
orion para queue switch <queue-id>   # Switch queue
orion para queue archive             # Archive queue
orion para queue delete <queue-id>   # Delete queue
orion para execute                      # Get next task
orion para complete-task <queue-id>           # Mark completed
orion para update-task --from-queue       # Sync statuses from queue
```

## Operations

### 1. LIST 📋

Filter and browse tasks:

```
┌─ Filter by Status ─────────────────┐
│ □ All        □ Registered          │
│ □ Planned    □ Queued              │
│ □ Executing  □ Completed           │
└────────────────────────────────────┘
```

**Flow**:
1. Ask filter preferences → `orion para list-tasks --json`
2. Display table: ID | Status | Priority | Title
3. Select task for detail view

### 2. VIEW 🔍

Detailed task inspection:

```
┌─ Task: GH-123 ─────────────────────┐
│ Title: Fix authentication bug       │
│ Status: planned | Priority: P2      │
│ Solutions: 2 (1 bound)              │
│ Tasks: 5 pending                    │
└─────────────────────────────────────┘
```

**Flow**:
1. Fetch `orion para task-status <id> --json`
2. Display task + solutions + tasks
3. Offer actions: Edit | Plan | Queue | Delete

### 3. EDIT ✏️

Modify task fields:

| Field | Options |
|-------|---------|
| Title | Free text |
| Priority | P1-P5 |
| Status | registered → completed |
| Context | Problem description |
| Labels | Comma-separated |

**Flow**:
1. Select field to edit
2. Show current value
3. Collect new value via AskUserQuestion
4. Update `.orion/ccw/issues/tasks.jsonl`

### 4. DELETE 🗑️

Remove with confirmation:

```
⚠️ Delete task GH-123?
This will also remove:
- Associated solutions
- Queued tasks

[Delete] [Cancel]
```

**Flow**:
1. Confirm deletion via AskUserQuestion
2. Remove from `tasks.jsonl`
3. Clean up `solutions/<id>.jsonl`
4. Remove from `queue.json`

### 5. HISTORY 📚

View and manage completed tasks:

```
┌─ Task History ─────────────────────┐
│ ID                 Completed   Title │
│ task_000000000001  2025-12-28 12:00   Fix bug │
│ task_000000000002  2025-12-27 15:30   Feature │
└──────────────────────────────────────┘
```

**Flow**:
1. Fetch `orion para list-tasks --status completed --json`
2. Display table: ID | Completed At | Title
3. Optional: Filter by date range

**Auto-Archive**: When task status → `completed`:
- Issue moves from `tasks.jsonl` → `task-history.jsonl`
- Solutions remain in `solutions/<id>.jsonl`
- Queue items marked completed

### 6. BULK 📦

Batch operations:

| Operation | Description |
|-----------|-------------|
| Update Status | Change multiple tasks |
| Update Priority | Batch priority change |
| Add Labels | Tag multiple tasks |
| Delete Multiple | Bulk removal |
| Queue All Planned | Add all planned to queue |
| Retry All Failed | Reset failed tasks |
| Sync from Queue | Update statuses from active queue |

## Workflow

```
┌────────────────────────────────────────────────┐
│              Main Menu                          │
│  ┌────┐ ┌────┐ ┌────┐ ┌─────┐ ┌────┐          │
│  │List│ │View│ │Edit│ │Hist.│ │Bulk│          │
│  └──┬─┘ └──┬─┘ └──┬─┘ └──┬──┘ └──┬─┘          │
└─────┼──────┼──────┼──────┼───────┼─────────────┘
      │      │      │      │       │
      ▼      ▼      ▼      ▼       ▼
   Filter  Detail  Fields  History Multi
   Select  Actions Update  Browse  Select
      │      │      │      │       │
      └──────┴──────┴──────┴───────┘
                    │
                    ▼
             Back to Menu
```

**Task Lifecycle**:
```
registered → planned → queued → executing → completed
                                               │
                                               ▼
                                    task-history.jsonl
```

## Implementation Guide

### Entry Point

```javascript
// Parse input for task ID
const taskId = input.match(/^([A-Z]+-\d+|task_\w{12})/i)?.[1];

// Show main menu
await showMainMenu(taskId);
```

### Main Menu Pattern

```javascript
// 1. Fetch dashboard data
const tasks = JSON.parse(Bash('orion para list-tasks --json') || '[]');
const history = JSON.parse(Bash('orion para list-tasks --status completed --json 2>/dev/null') || '[]');
const queue = JSON.parse(Bash('orion para queue --json 2>/dev/null') || '{}');

// 2. Display summary
console.log(`Active: ${tasks.length} | Completed: ${history.length} | Queue: ${queue.pending_count || 0} pending`);

// 3. Ask action via AskUserQuestion
const action = AskUserQuestion({
  questions: [{
    question: 'What would you like to do?',
    header: 'Action',
    options: [
      { label: 'List Tasks', description: 'Browse active tasks' },
      { label: 'View Issue', description: 'Detail view (includes history)' },
      { label: 'Edit Issue', description: 'Modify fields' },
      { label: 'Bulk Operations', description: 'Batch actions' }
    ]
  }]
});

// 4. Route to handler
```

### Filter Pattern

```javascript
const filter = AskUserQuestion({
  questions: [{
    question: 'Filter by status?',
    header: 'Filter',
    multiSelect: true,
    options: [
      { label: 'All', description: 'Show all' },
      { label: 'Registered', description: 'Unplanned' },
      { label: 'Planned', description: 'Has solution' },
      { label: 'Executing', description: 'In progress' }
    ]
  }]
});
```

### Edit Pattern

```javascript
// Select field
const field = AskUserQuestion({...});

// Get new value based on field type
// For Priority: show P1-P5 options
// For Status: show status options
// For Title: accept free text via "Other"

// Update file
const tasksPath = '.orion/ccw/issues/tasks.jsonl';
// Read → Parse → Update → Write
```

## Data Files

| File | Purpose |
|------|---------|
| `.orion/ccw/issues/tasks.jsonl` | Active task records |
| `.orion/ccw/issues/task-history.jsonl` | Completed tasks (archived) |
| `.orion/ccw/issues/solutions/<id>.jsonl` | Solutions per task |
| `.orion/ccw/issues/queues/index.json` | Queue index (multi-queue) |
| `.orion/ccw/issues/queues/<queue-id>.json` | Individual queue files |

## Error Handling

| Error | Resolution |
|-------|------------|
| No tasks found | Suggest `/task:new` to create |
| Task not found | Show available tasks, re-prompt |
| Write failure | Check file permissions |
| Queue error | Display ccw error message |

## Related Commands

- `/task:new` - Create structured task
- `/task:plan` - Generate solution
- `/task:queue` - Form execution queue
- `/task:execute` - Execute tasks
