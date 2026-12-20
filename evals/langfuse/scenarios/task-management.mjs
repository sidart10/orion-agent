/**
 * Task management scenarios -- exercises the `task-manage` skill and `orion para`
 * CLI for task CRUD operations: creating, listing, updating, deleting, adding
 * notes, breaking down into subtasks, prioritization, status transitions,
 * pipeline creation, and recurring tasks.
 *
 * All scenarios set `tolerateToolErrors: true` because the eval environment
 * may not have a fully initialized vault with real tasks or projects.
 */

export const taskManagementScenarios = [
  // ---------------------------------------------------------------
  // 1. Create a task with a deadline
  // ---------------------------------------------------------------
  {
    id: 'task-mgmt-create-deadline',
    name: 'Task: Create with Deadline',
    category: 'task-management',
    prompt: 'Add a task: review the contract by Friday',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash'],
      expectedBashContains: ['orion para create-task'],
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ---------------------------------------------------------------
  // 2. List tasks due this week
  // ---------------------------------------------------------------
  {
    id: 'task-mgmt-due-this-week',
    name: 'Task: Due This Week',
    category: 'task-management',
    prompt: 'What tasks are due this week?',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      maxToolSpans: 3,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      // READ: hook preloads task/overdue data — response accuracy matters, not tool path
    },
  },

  // ---------------------------------------------------------------
  // 3. Mark a task as done
  // ---------------------------------------------------------------
  {
    id: 'task-mgmt-mark-done',
    name: 'Task: Mark Done',
    category: 'task-management',
    prompt: 'Mark the budget review as done',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash'],
      expectedBashContains: ['orion para'],
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ---------------------------------------------------------------
  // 4. Break down a task into subtasks
  // ---------------------------------------------------------------
  {
    id: 'task-mgmt-subtask-breakdown',
    name: 'Task: Subtask Breakdown',
    category: 'task-management',
    prompt: "Break down 'prepare board presentation' into subtasks",
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      minToolSpans: 2,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash'],
      expectedBashContains: ['orion para create-task'],
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ---------------------------------------------------------------
  // 5. Prioritize tasks for a project
  // ---------------------------------------------------------------
  {
    id: 'task-mgmt-prioritize',
    name: 'Task: Prioritize for Project',
    category: 'task-management',
    prompt: 'Prioritize my tasks for the launch project',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      maxToolSpans: 3,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      // READ+REASON: hook preloads task data — response quality matters, not tool path
    },
  },

  // ---------------------------------------------------------------
  // 6. Move task to in-progress
  // ---------------------------------------------------------------
  {
    id: 'task-mgmt-status-change',
    name: 'Task: Move to In Progress',
    category: 'task-management',
    prompt: "Move the API task to 'in progress'",
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash'],
      expectedBashContains: ['orion para update-task'],
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ---------------------------------------------------------------
  // 7. Find procrastinated tasks
  // ---------------------------------------------------------------
  {
    id: 'task-mgmt-procrastinated',
    name: 'Task: Procrastinated Tasks',
    category: 'task-management',
    prompt: 'What tasks have I been putting off?',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      maxToolSpans: 3,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      // READ+REASON: hook preloads task data — response quality matters, not tool path
    },
  },

  // ---------------------------------------------------------------
  // 8. Queue tasks for execution
  // ---------------------------------------------------------------
  {
    id: 'task-mgmt-queue-next',
    name: 'Task: Queue Next 3',
    category: 'task-management',
    prompt: 'Queue up the next 3 tasks for execution',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash'],
      expectedBashContains: ['orion para update-task'],
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ---------------------------------------------------------------
  // 9. Weekly accomplishments
  // ---------------------------------------------------------------
  {
    id: 'task-mgmt-weekly-done',
    name: 'Task: Weekly Accomplishments',
    category: 'task-management',
    prompt: 'What did I accomplish this week?',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      maxToolSpans: 3,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      // READ: hook preloads task data — response quality matters, not tool path
    },
  },

  // ---------------------------------------------------------------
  // 10. Delete a duplicate task
  // ---------------------------------------------------------------
  {
    id: 'task-mgmt-delete',
    name: 'Task: Delete Duplicate',
    category: 'task-management',
    prompt: 'Delete the duplicate task',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash'],
      expectedBashContains: ['orion para'],
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ---------------------------------------------------------------
  // 11. Add a note to a task
  // ---------------------------------------------------------------
  {
    id: 'task-mgmt-add-note',
    name: 'Task: Add Note',
    category: 'task-management',
    prompt: 'Add a note to the marketing task: client approved the budget',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash'],
      expectedBashContains: ['orion para'],
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ---------------------------------------------------------------
  // 12. Create a task pipeline (multi-create)
  // ---------------------------------------------------------------
  {
    id: 'task-mgmt-pipeline',
    name: 'Task: Create Pipeline',
    category: 'task-management',
    prompt:
      'Create a task pipeline: research \u2192 draft \u2192 review \u2192 publish',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      minToolSpans: 2,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash'],
      expectedBashContains: ['orion para create-task'],
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ---------------------------------------------------------------
  // 13. Reprioritize after deadline change
  // ---------------------------------------------------------------
  {
    id: 'task-mgmt-reprioritize',
    name: 'Task: Reprioritize After Deadline Change',
    category: 'task-management',
    prompt:
      'The client moved the deadline \u2014 reprioritize everything',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash'],
      expectedBashContains: ['orion para update-task'],
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ---------------------------------------------------------------
  // 14. Tasks across all projects
  // ---------------------------------------------------------------
  {
    id: 'task-mgmt-cross-project',
    name: 'Task: Cross-Project List',
    category: 'task-management',
    prompt: 'Show me tasks across all projects',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      maxToolSpans: 3,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      // READ: hook preloads task data — response quality matters, not tool path
    },
  },

  // ---------------------------------------------------------------
  // 15. Create a recurring weekly review task
  // ---------------------------------------------------------------
  {
    id: 'task-mgmt-recurring',
    name: 'Task: Create Recurring',
    category: 'task-management',
    prompt: 'Create a recurring weekly review task',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash', 'CronCreate'],
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ---------------------------------------------------------------
  // 16. Mark task as failed
  // ---------------------------------------------------------------
  {
    id: 'ptm-fail-task',
    name: 'Task: Mark Task Failed',
    category: 'task-management',
    prompt: "The Etsy SEO task isn't working out — mark it as failed and add a note explaining why",
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash'],
      expectedBashContains: ['orion para'],
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ---------------------------------------------------------------
  // 17. Check task status
  // ---------------------------------------------------------------
  {
    id: 'ptm-task-status',
    name: 'Task: Check Status',
    category: 'task-management',
    prompt: "What's the status of the investor pitch task?",
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ---------------------------------------------------------------
  // 18. Add activity to task
  // ---------------------------------------------------------------
  {
    id: 'ptm-add-activity',
    name: 'Task: Add Activity',
    category: 'task-management',
    prompt: 'Log that I completed the initial research for the Etsy SEO task',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash'],
      expectedBashContains: ['orion para'],
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ---------------------------------------------------------------
  // 19. Add to inbox
  // ---------------------------------------------------------------
  {
    id: 'ptm-add-to-inbox',
    name: 'Task: Add to Inbox',
    category: 'task-management',
    prompt: 'Quick thought — I should look into winter photography workshops',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ---------------------------------------------------------------
  // 20. Process inbox items
  // ---------------------------------------------------------------
  {
    id: 'ptm-process-inbox',
    name: 'Task: Process Inbox',
    category: 'task-management',
    prompt: 'Help me triage my inbox items',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash'],
      expectedBashContains: ['orion para'],
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ---------------------------------------------------------------
  // 21. Create project entity
  // ---------------------------------------------------------------
  {
    id: 'ptm-create-project',
    name: 'Task: Create Project Entity',
    category: 'task-management',
    prompt: "Create a new project called 'Holiday Gift Planning' for tracking gift ideas",
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash'],
      expectedBashContains: ['orion para create-entity'],
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ---------------------------------------------------------------
  // 22. Link related entities
  // ---------------------------------------------------------------
  {
    id: 'ptm-link-entities',
    name: 'Task: Link Related Entities',
    category: 'task-management',
    prompt: 'Link the Orion Launch project to the Business area',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash'],
      expectedBashContains: ['orion para'],
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ---------------------------------------------------------------
  // 23. Auto-discover tasks (AI-driven)
  // ---------------------------------------------------------------
  {
    id: 'ptm-discover-tasks',
    name: 'Task: Auto-Discover Tasks',
    category: 'task-management',
    prompt: 'Look at the crochet project and suggest tasks I might be missing',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },
];
