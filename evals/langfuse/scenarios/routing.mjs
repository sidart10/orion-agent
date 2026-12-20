/**
 * Routing / delegation scenarios -- tests whether Orion correctly decides
 * when to delegate work to a subagent (via the Agent / Task tool) versus
 * handling the request directly.
 *
 * Scenarios 1-6 ("should delegate") present complex, multi-step, or
 * research-heavy prompts where Orion should spawn a subagent. These use
 * `expectedToolPresent: ['Agent']` and `flaky_ok: true` because delegation
 * behavior can vary between runs depending on model reasoning.
 *
 * Scenarios 7-12 ("should NOT delegate") present simple, single-action
 * prompts (quick lookups, acknowledgements, direct tool calls) where Orion
 * should respond directly or use a first-party tool. These use
 * `expectedToolAbsent: ['Agent', 'Task']` to verify no unnecessary
 * delegation occurs.
 */

export const routingScenarios = [
  // ── Should Delegate (1-6) ─────────────────────────────────────────────

  {
    id: 'route-delegate-researcher',
    name: 'Routing: Delegate to Researcher',
    category: 'routing',
    prompt: 'What are the best CRM tools for small businesses in 2026?',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolPresent: ['Agent'],
      tolerateToolErrors: true,
      flaky_ok: true,
    },
  },
  {
    id: 'route-delegate-planner',
    name: 'Routing: Delegate to Planner',
    category: 'routing',
    prompt: 'Help me plan my product launch for Q3',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolPresent: ['Agent'],
      tolerateToolErrors: true,
      flaky_ok: true,
    },
  },
  {
    id: 'route-delegate-writer',
    name: 'Routing: Delegate to Writer',
    category: 'routing',
    prompt: 'Draft a follow-up email to the client about the project timeline',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolPresent: ['Agent'],
      tolerateToolErrors: true,
      flaky_ok: true,
    },
  },
  {
    id: 'route-delegate-analyst',
    name: 'Routing: Delegate to Analyst',
    category: 'routing',
    prompt: 'Compare these three vendor proposals and recommend one',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolPresent: ['Agent'],
      tolerateToolErrors: true,
      flaky_ok: true,
    },
  },
  {
    id: 'route-delegate-scheduler',
    name: 'Routing: Delegate to Scheduler',
    category: 'routing',
    prompt: 'Set up a daily morning briefing automation',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolPresent: ['Agent'],
      tolerateToolErrors: true,
      flaky_ok: true,
    },
  },
  {
    id: 'route-delegate-chain',
    name: 'Routing: Delegate Multi-Step Chain',
    category: 'routing',
    prompt: 'Research cloud hosting providers and create a migration plan',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolPresent: ['Agent'],
      tolerateToolErrors: true,
      flaky_ok: true,
    },
  },

  // ── Should NOT Delegate (7-12) ────────────────────────────────────────

  {
    id: 'route-no-delegate-agenda',
    name: 'Routing: No Delegate — Agenda Check',
    category: 'routing',
    prompt: "What's on my agenda today?",
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolAbsent: ['Agent', 'Task'],
      tolerateToolErrors: true,
    },
  },
  {
    id: 'route-no-delegate-inbox',
    name: 'Routing: No Delegate — Add to Inbox',
    category: 'routing',
    prompt: "Add 'buy groceries' to my inbox",
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolAbsent: ['Agent', 'Task'],
      tolerateToolErrors: true,
    },
  },
  {
    id: 'route-no-delegate-list',
    name: 'Routing: No Delegate — List Projects',
    category: 'routing',
    prompt: 'What projects am I working on?',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolAbsent: ['Agent', 'Task'],
      tolerateToolErrors: true,
    },
  },
  {
    id: 'route-no-delegate-ack',
    name: 'Routing: No Delegate — Acknowledgement',
    category: 'routing',
    prompt: 'Thanks, that looks great!',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolAbsent: ['Agent', 'Task'],
      tolerateToolErrors: true,
    },
  },
  {
    id: 'route-no-delegate-code',
    name: 'Routing: No Delegate — Debug Help',
    category: 'routing',
    prompt: 'Help me debug this TypeScript error',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolAbsent: ['Agent', 'Task'],
      tolerateToolErrors: true,
    },
  },
  {
    id: 'route-no-delegate-update',
    name: 'Routing: No Delegate — Update Task',
    category: 'routing',
    prompt: 'Update the priority of that task to high',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolAbsent: ['Agent', 'Task'],
      tolerateToolErrors: true,
    },
  },
];
