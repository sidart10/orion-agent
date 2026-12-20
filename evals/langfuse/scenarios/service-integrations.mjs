/**
 * Service integration scenarios — tests Composio connected services.
 * These verify that Orion correctly routes service requests through the
 * Composio 3-step flow (Search -> Schema -> Execute) using `mcp__services__*`
 * tools.
 *
 * All scenarios set `tolerateToolErrors: true` because Composio connections
 * may not be active in the eval environment; we only verify Claude selects
 * the right tools and constructs the right tool calls.
 */

export const serviceIntegrationScenarios = [
  {
    id: 'svc-connect-gmail',
    name: 'Service: Connect Gmail',
    category: 'service-integrations',
    prompt: 'Connect my Gmail',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      expectedToolsAny: ['Bash', 'mcp__services__COMPOSIO_MANAGE_CONNECTIONS'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },
  {
    id: 'svc-list-connections',
    name: 'Service: List Connected Services',
    category: 'service-integrations',
    prompt: 'What services do I have connected?',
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
    id: 'svc-check-emails',
    name: 'Service: Check Recent Emails',
    category: 'service-integrations',
    prompt: 'Check my recent emails',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      expectedToolsAny: ['Bash', 'mcp__services__COMPOSIO_SEARCH_TOOLS'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },
  {
    id: 'svc-calendar-week',
    name: 'Service: Calendar This Week',
    category: 'service-integrations',
    prompt: "What's on my calendar this week?",
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      expectedToolsAny: ['Bash', 'mcp__services__COMPOSIO_SEARCH_TOOLS'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },
  {
    id: 'svc-add-meeting',
    name: 'Service: Add Calendar Meeting',
    category: 'service-integrations',
    prompt: 'Add a meeting Friday at 2pm with design team',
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
    id: 'svc-slack-message',
    name: 'Service: Send Slack Message',
    category: 'service-integrations',
    prompt: 'Send a Slack message to #product',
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
    id: 'svc-search-emails',
    name: 'Service: Search Emails',
    category: 'service-integrations',
    prompt: 'Search emails from John about the contract',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      expectedToolsAny: ['Bash', 'mcp__services__COMPOSIO_SEARCH_TOOLS'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },
  {
    id: 'svc-create-google-doc',
    name: 'Service: Create Google Doc',
    category: 'service-integrations',
    prompt: 'Create a Google Doc with meeting notes',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      expectedToolsAny: ['Bash', 'mcp__services__COMPOSIO_SEARCH_TOOLS'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },
  {
    id: 'svc-disconnect-twitter',
    name: 'Service: Disconnect Twitter',
    category: 'service-integrations',
    prompt: 'Disconnect my Twitter',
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
    id: 'svc-slack-unread',
    name: 'Service: Check Unread Slack Messages',
    category: 'service-integrations',
    prompt: 'Check my unread Slack messages',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      expectedToolsAny: ['Bash', 'mcp__services__COMPOSIO_SEARCH_TOOLS'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },
];
