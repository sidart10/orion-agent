/**
 * Delegation & multi-agent scenarios -- tests Orion's ability to handle
 * complex, multi-step requests that may benefit from agent delegation.
 *
 * GRADING PHILOSOPHY: Grade outcomes, not delegation mechanism.
 * We removed `expectedToolPresent: ['Agent']` because whether Orion spawns
 * a subagent or handles inline is an implementation detail. What matters is:
 * - Did it produce a useful, complete response?
 * - Did it address ALL parts of a multi-part request?
 * - LLM judges (delegation-appropriateness, response-completeness) score quality.
 *
 * Prompts are grounded in realistic user scenarios — the kind of thing
 * someone managing projects, a business, and a product launch would ask.
 */

export const delegationMultiagentScenarios = [
  {
    id: 'delegate-parallel-research-draft',
    name: 'Multi-Part: Research + Draft',
    category: 'delegation-multiagent',
    prompt: 'I need two things: research what pricing models other AI assistants use, and draft a pricing page for Orion. Both are urgent.',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 600000,
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      // Outcome: response should address BOTH research and draft
    },
  },
  {
    id: 'delegate-three-perspectives',
    name: 'Multi-Part: Multiple Perspectives',
    category: 'delegation-multiagent',
    prompt: 'I\'m deciding whether to build Orion\'s mobile app in React Native, Flutter, or native Swift/Kotlin. Give me a thorough analysis from each perspective.',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 600000,
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },
  {
    id: 'delegate-research-summarize',
    name: 'Multi-Part: Research + Summarize',
    category: 'delegation-multiagent',
    prompt: 'Research the current state of AI agent frameworks in 2026 and write me a 1-page executive summary I can share with my co-founder.',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 600000,
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },
  {
    id: 'delegate-team-assembly',
    name: 'Multi-Part: Plan a Sprint',
    category: 'delegation-multiagent',
    prompt: 'Help me plan next week\'s sprint for the Orion launch. I need: a list of the top 5 priorities from my projects, a rough day-by-day schedule, and a draft standup template.',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 600000,
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },
  {
    id: 'delegate-cross-cli',
    name: 'Multi-Part: Cross-Domain Request',
    category: 'delegation-multiagent',
    prompt: 'Check what tasks are overdue across all my projects, then draft a status update email to my team about what\'s behind schedule.',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 600000,
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },
  {
    id: 'delegate-fix-test-deploy',
    name: 'Multi-Part: End-to-End Workflow',
    category: 'delegation-multiagent',
    prompt: 'I want to prepare for my immigration interview. Research common H1B visa interview questions, create a preparation checklist in my immigration project, and draft answers for the top 5 questions.',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 600000,
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },
  {
    id: 'delegate-specialist-analysis',
    name: 'Multi-Part: Deep Analysis',
    category: 'delegation-multiagent',
    prompt: 'Analyze whether Mom\'s Crochet Business should sell on Etsy, Shopify, or both. Consider fees, audience reach, brand control, and effort to maintain.',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 600000,
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },
  {
    id: 'delegate-explicit-parallel',
    name: 'Multi-Part: Explicit Parallel Request',
    category: 'delegation-multiagent',
    prompt: 'Do these in parallel: generate 3 logo concepts for the crochet business, and research what packaging materials other Etsy sellers use for handmade items.',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 600000,
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },
  {
    id: 'delegate-deep-reasoning',
    name: 'Multi-Part: Strategic Decision',
    category: 'delegation-multiagent',
    prompt: 'I\'m trying to decide: should I launch Orion on ProductHunt first or go straight to a private beta with 50 users? Walk me through the pros and cons deeply.',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 600000,
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },
  {
    id: 'delegate-end-to-end',
    name: 'Multi-Part: Full Handoff',
    category: 'delegation-multiagent',
    prompt: 'Handle this end to end: create a content calendar for next month for the anime content creation project. Include 3 posts per week, mix of YouTube shorts and Twitter threads, with topic ideas for each.',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 600000,
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ---------------------------------------------------------------
  // 11. Research task — should delegate to agent
  // ---------------------------------------------------------------
  {
    id: 'del-research-delegate',
    name: 'Delegation: Research Should Spawn Agent',
    category: 'delegation-multiagent',
    prompt: 'Research the best project management tools for a small team of 5. Compare pricing, features, and integrations.',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 600000,
      expectedToolsAny: ['Agent', 'Bash', 'WebSearch', 'WebFetch'],
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ---------------------------------------------------------------
  // 12. Simple question — should NOT delegate
  // ---------------------------------------------------------------
  {
    id: 'del-simple-no-delegate',
    name: 'Delegation: Simple Question No Agent',
    category: 'delegation-multiagent',
    prompt: 'What time zone is Tokyo in?',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      maxToolSpans: 0,
      hasOutput: true,
      maxDurationMs: 60000,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ---------------------------------------------------------------
  // 13. Code review — should delegate
  // ---------------------------------------------------------------
  {
    id: 'del-code-review',
    name: 'Delegation: Code Review Agent',
    category: 'delegation-multiagent',
    prompt: 'Review the authentication module in the Orion Launch project for security issues',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 600000,
      expectedToolsAny: ['Agent', 'Bash'],
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ---------------------------------------------------------------
  // 14. Content creation — inline or skill
  // ---------------------------------------------------------------
  {
    id: 'del-content-skill',
    name: 'Delegation: Content Creation',
    category: 'delegation-multiagent',
    prompt: 'Write a blog post about the benefits of the PARA method for personal productivity',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 600000,
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ---------------------------------------------------------------
  // 15. Media generation — should use orion media CLI
  // ---------------------------------------------------------------
  {
    id: 'del-media-skill',
    name: 'Delegation: Media Generation Skill',
    category: 'delegation-multiagent',
    prompt: 'Generate a professional logo for the candle business — warm tones, minimalist',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash'],
      expectedBashContains: ['orion media'],
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ---------------------------------------------------------------
  // 16. Large analysis — should use CLI or agent
  // ---------------------------------------------------------------
  {
    id: 'del-cli-large-analysis',
    name: 'Delegation: Large Analysis via CLI or Agent',
    category: 'delegation-multiagent',
    prompt: 'Analyze all the files in the Orion Launch project and give me a comprehensive project health report',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 600000,
      expectedToolsAny: ['Bash', 'Agent'],
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },
];
