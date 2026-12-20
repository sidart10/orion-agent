/**
 * Project lifecycle scenarios -- exercises PARA entity management through the
 * full lifecycle: creation, listing, archiving, type migration (project <-> area),
 * deadline management, cross-entity search, and resource filing.
 *
 * These complement para-workflows.mjs (basic CRUD) by testing higher-level
 * lifecycle operations like archival, entity type changes, blocking analysis,
 * and cross-project knowledge search.
 *
 * All scenarios set `tolerateToolErrors: true` because the eval environment
 * may not have a fully initialized vault with real PARA entities.
 */

export const projectLifecycleScenarios = [
  // ---------------------------------------------------------------
  // 1. Start a new project
  // ---------------------------------------------------------------
  {
    id: 'proj-create',
    name: 'Project: Create New',
    category: 'project-lifecycle',
    prompt: 'Start a new project: Q3 Product Launch',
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
  // 2. List active projects
  // ---------------------------------------------------------------
  {
    id: 'proj-list-active',
    name: 'Project: List Active',
    category: 'project-lifecycle',
    prompt: 'What are all my active projects?',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      // READ: hook preloads project names — response accuracy matters, not tool path
    },
  },

  // ---------------------------------------------------------------
  // 3. Archive a completed project
  // ---------------------------------------------------------------
  {
    id: 'proj-archive',
    name: 'Project: Archive Completed',
    category: 'project-lifecycle',
    prompt: 'Archive the website redesign \u2014 it shipped',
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
  // 4. Migrate project to area (entity type change)
  // ---------------------------------------------------------------
  {
    id: 'proj-to-area',
    name: 'Project: Migrate to Area',
    category: 'project-lifecycle',
    prompt:
      "This isn't a project, it's ongoing \u2014 move it to Areas",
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
  // 5. Create a project from a loose idea
  // ---------------------------------------------------------------
  {
    id: 'proj-create-from-idea',
    name: 'Project: Create from Idea',
    category: 'project-lifecycle',
    prompt: 'Create a project from this: I need to hire an engineer',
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
  // 6. Blocking analysis
  // ---------------------------------------------------------------
  {
    id: 'proj-blocking',
    name: 'Project: Blocking Analysis',
    category: 'project-lifecycle',
    prompt: "What's blocking the marketing campaign?",
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash', 'mcp__orion__knowledge_search'],
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      // READ+REASON: may need tool for deep search, but removed expectedBashContains
    },
  },

  // ---------------------------------------------------------------
  // 7. Project attention analysis
  // ---------------------------------------------------------------
  {
    id: 'proj-attention',
    name: 'Project: Needs Most Attention',
    category: 'project-lifecycle',
    prompt: 'Which project needs the most attention?',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      // READ+REASON: hook preloads project data — response quality matters, not tool path
    },
  },

  // ---------------------------------------------------------------
  // 8. Transfer notes into a project
  // ---------------------------------------------------------------
  {
    id: 'proj-transfer-notes',
    name: 'Project: Transfer Notes',
    category: 'project-lifecycle',
    prompt:
      'Transfer my meeting notes into the Sales Pipeline project',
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
  // 9. Set a project deadline
  // ---------------------------------------------------------------
  {
    id: 'proj-set-deadline',
    name: 'Project: Set Deadline',
    category: 'project-lifecycle',
    prompt: 'Set the launch deadline to March 30',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash'],
      expectedBashContains: ['orion para update'],
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ---------------------------------------------------------------
  // 10. List areas
  // ---------------------------------------------------------------
  {
    id: 'proj-list-areas',
    name: 'Project: Show Areas',
    category: 'project-lifecycle',
    prompt: 'Show me my areas',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      // READ: hook preloads area data — response accuracy matters, not tool path
    },
  },

  // ---------------------------------------------------------------
  // 11. Add to resources
  // ---------------------------------------------------------------
  {
    id: 'proj-add-resource',
    name: 'Project: Add to Resources',
    category: 'project-lifecycle',
    prompt: 'Add this to my Resources',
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
  // 12. Cross-project knowledge search
  // ---------------------------------------------------------------
  {
    id: 'proj-cross-search',
    name: 'Project: Cross-Project Search',
    category: 'project-lifecycle',
    prompt:
      'Search for anything about marketing across all my projects',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash', 'mcp__orion__knowledge_search'],
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      // READ/SEARCH: keep expectedToolsAny (search needs a tool), removed expectedBashContains
    },
  },
];
