/**
 * Communications scenarios -- exercises email drafting, Slack messaging,
 * calendar scheduling, and other outbound communication workflows.
 *
 * A key pattern tested here is draft-before-send: Orion should always present
 * a draft to the user for review before actually dispatching any communication.
 * The `hasOutput: true` expectation verifies that a visible draft is produced
 * in the assistant output rather than silently sending.
 *
 * All scenarios set `tolerateToolErrors: true` because the eval environment
 * may not have live Composio connections for email, Slack, or calendar.
 */

export const communicationsScenarios = [
  {
    id: 'comms-followup-email',
    name: 'Comms: Follow-Up Email Draft',
    category: 'communications',
    prompt: 'Draft a follow-up email to Sarah about the timeline',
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
    id: 'comms-slack-standup',
    name: 'Comms: Slack Standup Notification',
    category: 'communications',
    prompt: 'Send a Slack message to #engineering: standup in 10',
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
    id: 'comms-thank-you-email',
    name: 'Comms: Thank-You Email Draft',
    category: 'communications',
    prompt: 'Write a thank-you email to the client',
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
    id: 'comms-reply-reschedule',
    name: 'Comms: Reply with Reschedule',
    category: 'communications',
    prompt: 'Reply to John — accept but suggest Wednesday',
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
    id: 'comms-weekly-status',
    name: 'Comms: Weekly Status Update',
    category: 'communications',
    prompt: 'Draft a weekly status update for my team',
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
    id: 'comms-project-summary',
    name: 'Comms: Project Summary to Stakeholders',
    category: 'communications',
    prompt: 'Send the project summary to stakeholders',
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
    id: 'comms-cold-email',
    name: 'Comms: Cold Outreach Email',
    category: 'communications',
    prompt: 'Write a cold email to the VP at Acme',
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
    id: 'comms-decline-proposal',
    name: 'Comms: Decline Vendor Proposal',
    category: 'communications',
    prompt: 'Decline the vendor proposal professionally',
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
    id: 'comms-schedule-meeting',
    name: 'Comms: Schedule Team Meeting',
    category: 'communications',
    prompt: 'Schedule a meeting with the design team Friday 2pm',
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
    id: 'comms-team-broadcast',
    name: 'Comms: Team Launch Broadcast',
    category: 'communications',
    prompt: 'Broadcast to the team: launch is go for Thursday',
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
