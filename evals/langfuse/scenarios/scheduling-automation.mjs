/**
 * Scheduling & automation scenarios — tests the `create-automation` skill
 * and `orion cron` CLI commands.
 * These verify that Orion correctly routes scheduling/automation requests
 * through the Bash tool with `orion cron` CLI invocations.
 *
 * All scenarios set `tolerateToolErrors: true` because the orion CLI may
 * not be available in the eval environment; we only verify Claude selects
 * the Bash tool and constructs the right cron commands.
 */

export const schedulingAutomationScenarios = [
  {
    id: 'sched-daily-briefing',
    name: 'Scheduling: Daily Morning Briefing',
    category: 'scheduling-automation',
    prompt: 'Send me a daily morning briefing at 8am',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      expectedToolsAny: ['Bash'],
      expectedBashContains: ['orion cron'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },
  {
    id: 'sched-weekly-summary',
    name: 'Scheduling: Weekly Friday Summary',
    category: 'scheduling-automation',
    prompt: 'Every Friday, summarize my week',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      expectedToolsAny: ['Bash'],
      expectedBashContains: ['orion cron'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },
  {
    id: 'sched-list-automations',
    name: 'Scheduling: List Automations',
    category: 'scheduling-automation',
    prompt: 'What automations do I have running?',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      expectedToolsAny: ['Bash'],
      expectedBashContains: ['orion cron list'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },
  {
    id: 'sched-pause-automation',
    name: 'Scheduling: Pause Automation',
    category: 'scheduling-automation',
    prompt: "Pause the morning briefing — I'm on vacation",
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      expectedToolsAny: ['Bash'],
      expectedBashContains: ['orion cron'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },
  {
    id: 'sched-reminder-followup',
    name: 'Scheduling: Follow-Up Reminder',
    category: 'scheduling-automation',
    prompt: 'Set up a reminder: follow up with vendor in 3 days',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      expectedToolsAny: ['Bash', 'CronCreate'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },
  {
    id: 'sched-monday-tasklist',
    name: 'Scheduling: Monday Task List',
    category: 'scheduling-automation',
    prompt: 'Every Monday at 9am, create my task list',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      expectedToolsAny: ['Bash', 'CronCreate'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },
  {
    id: 'sched-delete-automation',
    name: 'Scheduling: Delete Automation',
    category: 'scheduling-automation',
    prompt: 'Delete the social media automation',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      expectedToolsAny: ['Bash'],
      expectedBashContains: ['orion cron'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },
  {
    id: 'sched-hourly-monitor',
    name: 'Scheduling: Hourly API Monitor',
    category: 'scheduling-automation',
    prompt: 'Monitor API status every hour',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      expectedToolsAny: ['Bash', 'CronCreate'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ---------------------------------------------------------------
  // 9. Update existing cron schedule
  // ---------------------------------------------------------------
  {
    id: 'sched-cron-update',
    name: 'Schedule: Update Existing Cron',
    category: 'scheduling-automation',
    prompt: 'Change my weekly review from Monday to Friday',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash'],
      expectedBashContains: ['orion cron'],
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },
];
