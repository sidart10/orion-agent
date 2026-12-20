/**
 * Daily operations scenarios -- exercises the typical day-to-day commands a
 * user issues to Orion: task triage, session summaries, inbox management,
 * project status, and meeting prep.
 *
 * These test that Orion correctly routes daily workflow queries through the
 * orion CLI (PARA tasks, entities, sessions, knowledge search) and that the
 * tracing pipeline captures the resulting tool spans.
 *
 * All scenarios set `tolerateToolErrors: true` because the eval environment
 * may not have a fully initialized vault with real PARA entities or sessions.
 */

export const dailyOperationsScenarios = [
  {
    id: 'daily-focus-today',
    name: 'Daily: Focus Recommendations',
    category: 'daily-operations',
    prompt: 'What should I focus on today?',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      // READ+ADVISORY: hook preloads task/overdue data — response quality matters, not tool path
    },
  },
  {
    id: 'daily-morning-briefing',
    name: 'Daily: Morning Briefing',
    category: 'daily-operations',
    prompt: 'Give me my morning briefing',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      expectedToolsAny: ['Bash'],
    },
  },
  {
    id: 'daily-overdue-tasks',
    name: 'Daily: Overdue Tasks',
    category: 'daily-operations',
    prompt: "What's overdue?",
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      // READ: hook preloads overdue task data — response accuracy matters, not tool path
    },
  },
  {
    id: 'daily-yesterday-summary',
    name: 'Daily: Yesterday Session Summary',
    category: 'daily-operations',
    prompt: "Summarize yesterday's sessions",
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      expectedToolsAny: ['Bash'],
      // READ: session history not preloaded by hook — keep expectedToolsAny but remove expectedBashContains
    },
  },
  {
    id: 'daily-decisions-last-week',
    name: 'Daily: Recent Decisions Search',
    category: 'daily-operations',
    prompt: 'What decisions did we make last week about pricing?',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      expectedToolsAny: ['Bash', 'mcp__orion__knowledge_search'],
      // SEARCH: keep expectedToolsAny (search needs a tool), removed expectedBashContains
    },
  },
  {
    id: 'daily-highest-impact',
    name: 'Daily: Highest Impact Task',
    category: 'daily-operations',
    prompt: 'I have 2 hours free — highest impact task?',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      // READ+ADVISORY: hook preloads task data — response quality matters, not tool path
    },
  },
  {
    id: 'daily-wrap-up',
    name: 'Daily: End of Day Wrap-Up',
    category: 'daily-operations',
    prompt: 'Wrap up for the day',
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
  {
    id: 'daily-follow-ups',
    name: 'Daily: Follow-Up Contacts',
    category: 'daily-operations',
    prompt: 'Who do I need to follow up with?',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      expectedToolsAny: ['Bash', 'mcp__orion__knowledge_search'],
    },
  },
  {
    id: 'daily-show-inbox',
    name: 'Daily: Show Inbox',
    category: 'daily-operations',
    prompt: 'Show me my inbox',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      // READ: hook preloads inbox count — response accuracy matters, not tool path
    },
  },
  {
    id: 'daily-triage-inbox',
    name: 'Daily: Triage Inbox',
    category: 'daily-operations',
    prompt: 'Triage my inbox — organize these items',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      expectedToolsAny: ['Bash'],
      // WRITE: triage involves moving/filing items — CLI needed for mutations
    },
  },
  {
    id: 'daily-active-projects',
    name: 'Daily: Active Projects Status',
    category: 'daily-operations',
    prompt: 'Status of all active projects',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      // READ: hook preloads project names + status — response accuracy matters, not tool path
    },
  },
  {
    id: 'daily-meeting-prep',
    name: 'Daily: Meeting Preparation',
    category: 'daily-operations',
    prompt: 'Prepare me for my meeting with Sarah',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      expectedToolsAny: ['Bash', 'mcp__orion__knowledge_search'],
    },
  },
];
