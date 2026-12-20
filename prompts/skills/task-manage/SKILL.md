---
name: task-manage
description: "Manage tasks — create, view, edit, prioritize, and complete. Use when the user mentions tasks, to-dos, deadlines, priorities, or wants to see what needs doing."
trigger: "task|to-do|todo|deadline|priority|what's next|what needs doing"
allowed-tools: Bash, Read, Write, AskUserQuestion, Agent, Glob
---

# Task Management Skill

Interactive menu-driven interface for task CRUD operations via `orion para` CLI.

## Quick Start

Ask me:

- "Show all tasks" -> List with filters
- "View task task_abc123" -> Detailed inspection
- "Edit task priority" -> Modify fields
- "Delete old tasks" -> Remove with confirmation
- "Bulk update status" -> Batch operations
- "Show completed tasks" -> View task history

## CLI Endpoints

```bash
# Core operations
orion para list-tasks --json                         # List active tasks
orion para task-status <taskId> --json               # Get task details
orion para create-task --title "..." --auto-project [--priority N] [--status X]  # Create task (auto-resolves entity path; use --entity-path for explicit control)
orion para update-task <taskId> --status done        # Update status
orion para complete-task <taskId>                    # Mark done
orion para delete-task <taskId>                      # Delete task
orion para add-note <taskId> --message "..."         # Add note
orion para add-activity <taskId> --action context [--detail '{...}']  # Add activity

# Filtered queries
orion para list-tasks --project-id <id> --json       # Tasks by project
orion para list-tasks --status todo --json           # Tasks by canonical status
orion para list-tasks --today --json                 # Today's tasks
```

## PARA Status Values

Tasks use 5 canonical PARA status values. Legacy database rows are normalized on read:

- `todo` - Not started
- `queued` - Ready for execution
- `in_progress` - In progress
- `done` - Done
- `blocked` - Blocked or paused

## PARA Priority Values

Priority is an integer 1-5:

- 1 = Highest priority
- 2 = High
- 3 = Medium (default)
- 4 = Low
- 5 = Lowest priority

## Operations

### 1. LIST

Filter and browse tasks:

```
+-- Filter by Status ----------------------+
| [] All        [] Todo                    |
| [] Queued     [] In Progress             |
| [] Done       [] Blocked                 |
+------------------------------------------+
```

**Flow**:

1. Ask filter preferences -> `orion para list-tasks --json`
2. Display table: ID | Status | Priority | Title
3. Select task for detail view

### 2. VIEW

Detailed task inspection:

```
+-- Task: task_abc123 -------------------------+
| Title: Fix authentication bug               |
| Status: todo | Priority: 2                  |
| Entity: Projects/auth-system                |
| Activity: 3 entries                         |
+----------------------------------------------+
```

**Flow**:

1. Fetch `orion para task-status <taskId> --json`
2. Display task + activity log
3. Offer actions: Edit | Complete | Delete

### 3. EDIT

Modify task fields:

| Field       | Options                 |
| ----------- | ----------------------- |
| Title       | Free text               |
| Priority    | 1-5                     |
| Status      | todo -> done            |
| Description | Problem description     |

**Flow**:

1. Select field to edit
2. Show current value
3. Collect new value via AskUserQuestion
4. Execute `orion para update-task <taskId> --<field> <value>`

### 4. DELETE

Remove with confirmation:

```
Warning: Delete task task_abc123?
This action cannot be undone.

[Delete] [Cancel]
```

**Flow**:

1. Confirm deletion via AskUserQuestion
2. Execute `orion para delete-task <taskId>`

### 5. BULK

Batch operations:

| Operation         | Description             |
| ----------------- | ----------------------- |
| Update Status     | Change multiple tasks   |
| Update Priority   | Batch priority change   |
| Complete Multiple | Mark batch as completed |
| Delete Multiple   | Bulk removal            |

## Workflow

```
+---------------------------------------------------+
|              Main Menu                             |
|  +----+ +----+ +----+ +--------+ +----+           |
|  |List| |View| |Edit| |Complete| |Bulk|           |
|  +--+-+ +--+-+ +--+-+ +---+----+ +--+-+           |
+----+------+------+--------+--------+--------------+
     |      |      |        |        |
     v      v      v        v        v
   Filter Detail  Fields  Archive  Multi
   Select Actions Update  Task     Select
     |      |      |        |        |
     +------+------+--------+--------+
                    |
                    v
             Back to Menu
```

**Task Lifecycle**:

```
todo -> queued -> in_progress -> done
  \                         /
   +-------> blocked <-----+
```

## Implementation Guide

### Entry Point

```javascript
// Parse input for task ID
const taskId = input.match(/^(task_\w+)/i)?.[1];

// Show main menu
await showMainMenu(taskId);
```

### Main Menu Pattern

```javascript
// 1. Fetch dashboard data
const taskResult = JSON.parse(Bash("orion para list-tasks --json") || "{\"tasks\":[],\"count\":0}");
const tasks = Array.isArray(taskResult) ? taskResult : (taskResult.tasks || []);
const totalTasks = Array.isArray(taskResult) ? tasks.length : (taskResult.count ?? tasks.length);

// 2. Display summary
console.log(`Active: ${totalTasks} tasks`);

// 3. Ask action via AskUserQuestion
const action = AskUserQuestion({
  questions: [
    {
      question: "What would you like to do?",
      header: "Action",
      options: [
        { label: "List Tasks", description: "Browse active tasks" },
        { label: "View Task", description: "Detail view" },
        { label: "Edit Task", description: "Modify fields" },
        { label: "Create Task", description: "Create new task" },
        { label: "Bulk Operations", description: "Batch actions" },
      ],
    },
  ],
});

// 4. Route to handler
```

### Filter Pattern

```javascript
const filter = AskUserQuestion({
  questions: [
    {
      question: "Filter by status?",
      header: "Filter",
      multiSelect: true,
      options: [
        { label: "All", description: "Show all" },
        { label: "Todo", description: "Not started" },
        { label: "Queued", description: "Ready" },
        { label: "In Progress", description: "Active work" },
        { label: "Done", description: "Completed" },
        { label: "Blocked", description: "Blocked or paused" },
      ],
    },
  ],
});
```

### Edit Pattern

```javascript
// Select field
const field = AskUserQuestion({...});

// Get new value based on field type
// For Priority: show 1-5 options
// For Status: show status options
// For Title: accept free text via "Other"

// Update task
Bash(`orion para update-task ${taskId} --${field} "${newValue}"`);
```

## Error Handling

| Error          | Resolution                                               |
| -------------- | -------------------------------------------------------- |
| No tasks found | Suggest creating a new task via `orion para create-task` |
| Task not found | Show available tasks, re-prompt                          |
| Update failure | Check CLI error message, retry                           |
| Delete failure | Display error details                                    |

## Related Skills

- `team-coordinate` - Universal team coordination with dynamic roles
