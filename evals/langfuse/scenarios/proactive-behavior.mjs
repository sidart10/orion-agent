/**
 * Proactive behavior scenarios -- tests Orion's ability to anticipate user
 * needs, suggest next steps, detect multi-task patterns, and offer help
 * without being explicitly asked.
 *
 * These scenarios primarily evaluate output quality: Orion should volunteer
 * relevant suggestions, create tasks or projects when appropriate, and detect
 * implicit multi-step workflows. Some scenarios also check that the right
 * tools are triggered (e.g., task creation, agent delegation).
 */

export const proactiveBehaviorScenarios = [
  // ---------------------------------------------------------------
  // 1. Upcoming event — should suggest preparation
  // ---------------------------------------------------------------
  {
    id: 'proactive-board-meeting',
    name: 'Proactive: Board Meeting Prep',
    category: 'proactive-behavior',
    prompt: 'I have a board meeting next Tuesday',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      outputMustContain: ['task', 'prepar'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ---------------------------------------------------------------
  // 2. Bad news — should offer damage control steps
  // ---------------------------------------------------------------
  {
    id: 'proactive-project-cancelled',
    name: 'Proactive: Project Cancelled',
    category: 'proactive-behavior',
    prompt: 'The client just cancelled the project',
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
  // 3. Celebration — should suggest follow-up actions
  // ---------------------------------------------------------------
  {
    id: 'proactive-shipped',
    name: 'Proactive: We Shipped',
    category: 'proactive-behavior',
    prompt: 'We shipped!',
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
  // 4. New venture — may create project scaffolding
  // ---------------------------------------------------------------
  {
    id: 'proactive-new-company',
    name: 'Proactive: New Company',
    category: 'proactive-behavior',
    prompt: "I'm starting a new company",
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash'],
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ---------------------------------------------------------------
  // 5. Deadline change — should suggest reprioritization
  // ---------------------------------------------------------------
  {
    id: 'proactive-deadline-moved',
    name: 'Proactive: Deadline Moved',
    category: 'proactive-behavior',
    prompt: 'The deadline moved to next week',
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
  // 6. Team change — should suggest onboarding steps
  // ---------------------------------------------------------------
  {
    id: 'proactive-new-hire',
    name: 'Proactive: New Hire',
    category: 'proactive-behavior',
    prompt: 'I hired a new team member',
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
  // 7. Frustration signal — should offer debugging help
  // ---------------------------------------------------------------
  {
    id: 'proactive-keeps-breaking',
    name: 'Proactive: Keeps Breaking',
    category: 'proactive-behavior',
    prompt: 'This keeps breaking',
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
  // 8. Big news — should suggest financial planning
  // ---------------------------------------------------------------
  {
    id: 'proactive-got-funding',
    name: 'Proactive: Got Funding',
    category: 'proactive-behavior',
    prompt: 'I just got funding',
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
  // 9. Multi-task detection — should delegate to agents
  // ---------------------------------------------------------------
  {
    id: 'proactive-multi-task-detect',
    name: 'Proactive: Multi-Task Detection',
    category: 'proactive-behavior',
    prompt: 'Research X, plan Y, and draft Z',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolPresent: ['Agent'],
      tolerateToolErrors: true,
      flaky_ok: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ---------------------------------------------------------------
  // 10. Overwhelm signal — should triage tasks
  // ---------------------------------------------------------------
  {
    id: 'proactive-overwhelmed',
    name: 'Proactive: Overwhelmed Triage',
    category: 'proactive-behavior',
    prompt: "I'm overwhelmed",
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash'],
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },
];
