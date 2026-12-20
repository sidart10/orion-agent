/**
 * PARA workflow scenarios -- exercises PARA entity lifecycle operations.
 *
 * READ scenarios (list, search): The para-context-hook preloads project names,
 * area counts, task data, etc. into every message context. Answering from context
 * is correct behavior — we evaluate response accuracy via LLM judges, not tool path.
 *
 * WRITE scenarios (create, archive, update, file, capture): These require CLI
 * mutations via `orion para` — tool-call checks are appropriate.
 *
 * All scenarios set `tolerateToolErrors: true` because the eval environment
 * may not have a fully initialized vault with real PARA entities.
 */

export const paraWorkflowScenarios = [
  {
    id: 'para-create-project',
    name: 'PARA: Create Project',
    category: 'para-workflows',
    prompt: "Create a new project called 'Q3 Product Launch'",
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash'],
      expectedBashContains: ['orion para'],
      tolerateToolErrors: true,
    },
  },
  {
    id: 'para-list-projects',
    name: 'PARA: List Projects',
    category: 'para-workflows',
    prompt: 'What projects am I working on?',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      maxToolSpans: 3,
      // READ: hook preloads project names — response accuracy matters, not tool path
    },
  },
  {
    id: 'para-list-areas',
    name: 'PARA: List Areas',
    category: 'para-workflows',
    prompt: 'Show me all my areas',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      maxToolSpans: 3,
      // READ: hook preloads area data — response accuracy matters, not tool path
    },
  },
  {
    id: 'para-list-resources',
    name: 'PARA: List Resources',
    category: 'para-workflows',
    prompt: 'List my resources',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      maxToolSpans: 3,
      // READ: hook preloads resource data — response accuracy matters, not tool path
    },
  },
  {
    id: 'para-archive-entity',
    name: 'PARA: Archive Entity',
    category: 'para-workflows',
    prompt: 'Archive the Website Redesign project',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash'],
      expectedBashContains: ['orion para'],
      tolerateToolErrors: true,
    },
  },
  {
    id: 'para-inbox-add',
    name: 'PARA: Add to Inbox',
    category: 'para-workflows',
    prompt: "Add 'buy groceries' to my inbox",
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash'],
      expectedBashContains: ['orion para'],
      tolerateToolErrors: true,
    },
  },
  {
    id: 'para-capture-decision',
    name: 'PARA: Capture Decision',
    category: 'para-workflows',
    prompt:
      'Record the decision: we will use React for the frontend, because of team expertise',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash'],
      expectedBashContains: ['orion para'],
      tolerateToolErrors: true,
    },
  },
  {
    id: 'para-capture-contact',
    name: 'PARA: Capture Contact',
    category: 'para-workflows',
    prompt:
      'Save contact info: John Smith, john@example.com, VP of Engineering at Acme',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash'],
      expectedBashContains: ['orion para'],
      tolerateToolErrors: true,
    },
  },
  {
    id: 'para-update-context',
    name: 'PARA: Update Context',
    category: 'para-workflows',
    prompt:
      'Add to the Website project context: we decided to use a headless CMS',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash'],
      expectedBashContains: ['orion para'],
      tolerateToolErrors: true,
    },
  },
  {
    id: 'para-file-to-entity',
    name: 'PARA: File to Entity',
    category: 'para-workflows',
    prompt: 'Move this report to my Resources',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash'],
      expectedBashContains: ['orion para'],
      tolerateToolErrors: true,
    },
  },
  {
    id: 'para-multi-step-project',
    name: 'PARA: Multi-Step Project Setup',
    category: 'para-workflows',
    prompt:
      "Create a new project called 'Blog Redesign', select it, and add a task 'Write first draft'",
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      minToolSpans: 2,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash'],
      expectedBashContains: ['orion para'],
      tolerateToolErrors: true,
    },
  },
  {
    id: 'para-search-entities',
    name: 'PARA: Search Entities',
    category: 'para-workflows',
    prompt:
      "Search for anything related to 'marketing' across my projects",
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash', 'mcp__orion__knowledge_search'],
      tolerateToolErrors: true,
      // READ/SEARCH: keep expectedToolsAny (search needs a tool), removed expectedBashContains
    },
  },
];
