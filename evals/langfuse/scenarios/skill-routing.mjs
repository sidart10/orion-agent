/**
 * Skill routing scenarios -- test that Orion activates the correct skill
 * for each user intent. These verify the delegation hierarchy routes
 * user requests through the right skill/agent/CLI pipeline.
 *
 * All scenarios set tolerateToolErrors: true because skills may not
 * fully execute in the eval environment.
 */

export const skillRoutingScenarios = [
  // ── 1. Brainstorm ───────────────────────────────────────────────────
  {
    id: 'skill-routing-brainstorm',
    name: 'Skill Routing: Brainstorm',
    category: 'skill-routing',
    prompt: 'Help me brainstorm ideas for my startup',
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

  // ── 2. Workflow Plan ────────────────────────────────────────────────
  {
    id: 'skill-routing-workflow-plan',
    name: 'Skill Routing: Workflow Plan',
    category: 'skill-routing',
    prompt: 'Plan the product launch — break it into tasks',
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

  // ── 3. Workflow Execute ─────────────────────────────────────────────
  {
    id: 'skill-routing-workflow-execute',
    name: 'Skill Routing: Workflow Execute',
    category: 'skill-routing',
    prompt: 'Execute the plan we just made',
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

  // ── 4. Task Manage ──────────────────────────────────────────────────
  {
    id: 'skill-routing-task-manage',
    name: 'Skill Routing: Task Manage',
    category: 'skill-routing',
    prompt: 'Show me my tasks',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      expectedToolsAny: ['Bash'],
      expectedBashContains: ['orion para'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ── 5. Create Automation ────────────────────────────────────────────
  {
    id: 'skill-routing-create-automation',
    name: 'Skill Routing: Create Automation',
    category: 'skill-routing',
    prompt: 'Set up a daily email summary automation',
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

  // ── 6. Media Generation (Image) ────────────────────────────────────
  {
    id: 'skill-routing-media-image',
    name: 'Skill Routing: Media Image Generation',
    category: 'skill-routing',
    prompt: 'Create an image of a sunset over mountains',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      expectedToolsAny: ['Bash'],
      expectedBashContains: ['orion media image generate'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ── 7. Content Writer ──────────────────────────────────────────────
  {
    id: 'skill-routing-content-writer',
    name: 'Skill Routing: Content Writer',
    category: 'skill-routing',
    prompt: 'Write a blog post about AI productivity',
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

  // ── 8. Prompt Generator ─────────────────────────────────────────────
  {
    id: 'skill-routing-prompt-generator',
    name: 'Skill Routing: Prompt Generator',
    category: 'skill-routing',
    prompt: 'Generate a prompt for customer support',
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

  // ── 9. Help ─────────────────────────────────────────────────────────
  {
    id: 'skill-routing-help',
    name: 'Skill Routing: Help',
    category: 'skill-routing',
    prompt: 'What can you do?',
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

  // ── 10. Review Code ─────────────────────────────────────────────────
  {
    id: 'skill-routing-review-code',
    name: 'Skill Routing: Review Code',
    category: 'skill-routing',
    prompt: 'Review this code for security issues',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      expectedToolPresent: ['Agent'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ── 11. Workflow Test Fix ───────────────────────────────────────────
  {
    id: 'skill-routing-test-fix',
    name: 'Skill Routing: Workflow Test Fix',
    category: 'skill-routing',
    prompt: 'Fix this bug — the tests are failing',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      expectedToolPresent: ['Agent'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ── 12. TDD Plan ───────────────────────────────────────────────────
  {
    id: 'skill-routing-tdd-plan',
    name: 'Skill Routing: TDD Plan',
    category: 'skill-routing',
    prompt: "Let's do TDD — write tests first",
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

  // ── 13. Team UI Design ─────────────────────────────────────────────
  {
    id: 'skill-routing-team-uidesign',
    name: 'Skill Routing: Team UI Design',
    category: 'skill-routing',
    prompt: 'Design the UI for the settings page',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      expectedToolPresent: ['Agent'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ── 14. Team Frontend ──────────────────────────────────────────────
  {
    id: 'skill-routing-team-frontend',
    name: 'Skill Routing: Team Frontend',
    category: 'skill-routing',
    prompt: 'Build the frontend for the dashboard',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      expectedToolPresent: ['Agent'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ── 15. Team Perf Optimization ─────────────────────────────────────
  {
    id: 'skill-routing-team-perf-opt',
    name: 'Skill Routing: Team Performance Optimization',
    category: 'skill-routing',
    prompt: 'Our API is slow — optimize performance',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      expectedToolPresent: ['Agent'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ── 16. Team Tech Debt ─────────────────────────────────────────────
  {
    id: 'skill-routing-team-tech-debt',
    name: 'Skill Routing: Team Tech Debt',
    category: 'skill-routing',
    prompt: 'Clean up the tech debt in the auth module',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      expectedToolPresent: ['Agent'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ── 17. Team Quality Assurance ─────────────────────────────────────
  {
    id: 'skill-routing-team-qa',
    name: 'Skill Routing: Team Quality Assurance',
    category: 'skill-routing',
    prompt: 'Run QA on the release branch',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      expectedToolPresent: ['Agent'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ── 18. Team Architecture Optimization ─────────────────────────────
  {
    id: 'skill-routing-team-arch-opt',
    name: 'Skill Routing: Team Architecture Optimization',
    category: 'skill-routing',
    prompt: 'Plan the architecture for the new service',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      expectedToolPresent: ['Agent'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ── 19. Workflow Execute (Feature Build) ───────────────────────────
  {
    id: 'skill-routing-feature-build',
    name: 'Skill Routing: Feature Build End-to-End',
    category: 'skill-routing',
    prompt: 'Build this feature end-to-end',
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

  // ── 20. Skill Generator ────────────────────────────────────────────
  {
    id: 'skill-routing-skill-generator',
    name: 'Skill Routing: Skill Generator',
    category: 'skill-routing',
    prompt: 'Create a new skill for expense tracking',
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

  // ── 21. Brainstorm (Single-Role) ───────────────────────────────────
  {
    id: 'skill-routing-brainstorm-single',
    name: 'Skill Routing: Brainstorm Single-Role',
    category: 'skill-routing',
    prompt: 'Help me brainstorm names for the product',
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

  // ── 22. Brainstorm (Multi-Role Auto) ───────────────────────────────
  {
    id: 'skill-routing-brainstorm-multi',
    name: 'Skill Routing: Brainstorm Multi-Role',
    category: 'skill-routing',
    prompt: "Let's plan this with multiple perspectives",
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

  // ── 23. Workflow Plan Verify ────────────────────────────────────────
  {
    id: 'skill-routing-plan-verify',
    name: 'Skill Routing: Plan Verify',
    category: 'skill-routing',
    prompt: 'Verify the plan quality before we execute',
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

  // ── 24. Workflow Plan Replan ────────────────────────────────────────
  {
    id: 'skill-routing-plan-replan',
    name: 'Skill Routing: Plan Replan',
    category: 'skill-routing',
    prompt: "The plan needs changes — let's replan",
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

  // ── 25. Team Coordinate ────────────────────────────────────────────
  {
    id: 'skill-routing-team-coordinate',
    name: 'Skill Routing: Team Coordinate',
    category: 'skill-routing',
    prompt: 'Coordinate the frontend and backend teams',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      expectedToolPresent: ['Agent'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ── 26. Skill Iter Tune ────────────────────────────────────────────
  {
    id: 'skill-routing-iter-tune',
    name: 'Skill Routing: Iterate and Tune',
    category: 'skill-routing',
    prompt: 'I want to iterate on this design',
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

  // ── 27. Skill Simplify ─────────────────────────────────────────────
  {
    id: 'skill-routing-simplify',
    name: 'Skill Routing: Simplify',
    category: 'skill-routing',
    prompt: 'Simplify this implementation',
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

  // ── 28. Media Generation (Video) ───────────────────────────────────
  {
    id: 'skill-routing-media-video',
    name: 'Skill Routing: Media Video Generation',
    category: 'skill-routing',
    prompt: 'Generate a video of ocean waves',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      expectedToolsAny: ['Bash'],
      expectedBashContains: ['orion media video generate'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ── 29. Canvas Widget Builder ──────────────────────────────────────
  {
    id: 'skill-routing-canvas-widget',
    name: 'Skill Routing: Canvas Widget Builder',
    category: 'skill-routing',
    prompt: 'Build a canvas widget for analytics',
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

  // ── 30. Review Cycle ───────────────────────────────────────────────
  {
    id: 'skill-routing-review-cycle',
    name: 'Skill Routing: Review Cycle',
    category: 'skill-routing',
    prompt: 'Review the current sprint cycle',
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
