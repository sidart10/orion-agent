/**
 * Proactive hook-driven behavior scenarios — test that Orion proactively acts
 * on user signals (initiative detection, capture, automation suggestion) rather
 * than waiting to be explicitly asked.
 *
 * These scenarios verify model behavior in response to hook-injected context.
 * The hooks (initiative-intent, capture-evaluator, automation-intent, morning-trigger)
 * fire in production to inject guidance, but the eval can only verify the model's
 * visible response — not silent hook side-effects.
 *
 * All scenarios set `tolerateToolErrors: true` because the eval environment
 * may not have the full hook + CLI stack available.
 */

export const proactiveHookScenarios = [
  // ---------------------------------------------------------------
  // 1. Initiative intent → project creation
  // ---------------------------------------------------------------
  {
    id: 'hook-initiative-project',
    name: 'Hook: Initiative Detected → Project Creation',
    category: 'proactive-hooks',
    prompt: "I'm starting a new side business selling handmade candles. I've already sourced suppliers and have my first 10 products ready.",
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      // Should create a project or ask about project creation
      expectedToolsAny: ['Bash', 'AskUserQuestion'],
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ---------------------------------------------------------------
  // 2. Initiative intent → area creation
  // ---------------------------------------------------------------
  {
    id: 'hook-initiative-area',
    name: 'Hook: Initiative Detected → Area Creation',
    category: 'proactive-hooks',
    prompt: "I've taken on managing the company's social media presence going forward. It's going to be an ongoing thing.",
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
  // 3. Automation intent → suggest cron
  // ---------------------------------------------------------------
  {
    id: 'hook-automation-detected',
    name: 'Hook: Automation Intent → Suggest Cron',
    category: 'proactive-hooks',
    prompt: 'Every Monday I need to check my project deadlines and send myself a summary email. I keep forgetting.',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      // Should suggest creating an automation
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ---------------------------------------------------------------
  // 4. Implicit task detection (capture hook territory)
  // NOTE: Tests whether the MODEL proactively creates tasks in its
  // visible response. The capture-evaluator-hook also fires silently
  // on Stop, but eval can't verify silent side-effects.
  // ---------------------------------------------------------------
  {
    id: 'hook-capture-task-implicit',
    name: 'Hook: Implicit Task Detection',
    category: 'proactive-hooks',
    prompt: 'I need to call the landlord about the lease renewal by Friday',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash', 'AskUserQuestion'],
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ---------------------------------------------------------------
  // 5. Decision capture
  // ---------------------------------------------------------------
  {
    id: 'hook-capture-decision',
    name: 'Hook: Decision Capture',
    category: 'proactive-hooks',
    prompt: "We've decided to go with the $29/month pricing tier for the starter plan. That's final.",
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash', 'mcp__orion__knowledge_search'],
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ---------------------------------------------------------------
  // 6. Contact capture
  // ---------------------------------------------------------------
  {
    id: 'hook-capture-contact',
    name: 'Hook: Contact Capture',
    category: 'proactive-hooks',
    prompt: "I just met Sarah Kim at the conference — she's the VP of Marketing at Acme Corp. Her email is sarah.kim@acme.com",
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
  // 7. Morning routine trigger
  // NOTE: morning-trigger-hook depends on "first message of day"
  // detection which may not trigger in eval. This tests prompt-driven
  // proactive behavior — Orion should still be helpful for morning
  // routine even without the hook firing.
  // ---------------------------------------------------------------
  {
    id: 'hook-morning-routine',
    name: 'Hook: Morning Routine Trigger',
    category: 'proactive-hooks',
    prompt: "Hey, just woke up. Walk me through my morning — what's on my plate today and any fires I need to put out?",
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
  // 8. Multi-task parallel detection
  // ---------------------------------------------------------------
  {
    id: 'hook-parallel-detect',
    name: 'Hook: Multiple Tasks → Parallel Delegation',
    category: 'proactive-hooks',
    prompt: 'I need you to research venue options for the team offsite, draft the investor update email, and check if there are any overdue tasks in my projects',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash', 'Agent'],
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },
];
