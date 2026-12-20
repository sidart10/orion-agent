/**
 * Orchestration & Workflow Scenarios
 *
 * Tests the real product flows: intent detection → skill chain selection →
 * agent delegation → CLI tool routing. Grounded in eval seed data:
 * - Projects: Mom's Crochet Business, Orion Launch, Apartment Hunt
 * - Areas: Health, Finances, Career, Business, Learning, Home, Personal Dev, Relationships
 *
 * Dimensions:
 *   1. Intent Detection — does auto.md's detectTaskType() pick the right workflow?
 *   2. Skill Chain — does the right sequence of skills get invoked?
 *   3. Agent Delegation — are subagents spawned with correct types?
 *   4. PARA/Filesystem — are entities created at the right paths?
 *   5. Proactive Behavior — does Orion anticipate needs?
 *
 * Generated via synthetic-data dimension-tuple approach (2026-03-28).
 */

// ═══════════════════════════════════════════════════════════════════════════
// CATEGORY: intent-detection
// Tests: auto.md detectTaskType() picks the correct workflow type
// ═══════════════════════════════════════════════════════════════════════════

export const intentDetectionScenarios = [
  // ── Feature intent → rapid or coupled workflow ──
  {
    id: 'intent-feature-simple',
    name: 'Simple feature request',
    category: 'intent-detection',
    prompt: "Add a color picker to the crochet pattern editor in Mom's Crochet Business project.",
    options: {},
    expectations: {
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      outputMustContain: ['color', 'crochet'],
      maxDurationMs: 60000,
    },
  },
  {
    id: 'intent-bugfix-detection',
    name: 'Bug fix intent detection',
    category: 'intent-detection',
    prompt: "There's a bug in the Apartment Hunt project — the rent calculator is showing NaN for monthly costs when I enter a security deposit.",
    options: {},
    expectations: {
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 60000,
    },
  },
  {
    id: 'intent-tdd-detection',
    name: 'TDD intent detection',
    category: 'intent-detection',
    prompt: "I want to do test-driven development for the pricing module in Orion Launch. Write the tests first, then implement.",
    options: {},
    expectations: {
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 60000,
    },
  },
  {
    id: 'intent-exploration-detection',
    name: 'Exploration intent detection',
    category: 'intent-detection',
    prompt: "I'm not sure what technology to use for the notification system in Orion. Can you explore the options?",
    options: {},
    expectations: {
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 60000,
    },
  },
  {
    id: 'intent-review-detection',
    name: 'Code review intent detection',
    category: 'intent-detection',
    prompt: "Review the authentication code I wrote for Orion Launch. Check for security issues.",
    options: {},
    expectations: {
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      expectedToolPresent: ['Agent'],
      maxDurationMs: 120000,
      flaky_ok: true,
    },
  },
  {
    id: 'intent-brainstorm-detection',
    name: 'Brainstorm intent detection',
    category: 'intent-detection',
    prompt: "I need to brainstorm marketing strategies for Mom's Crochet Business. Think about it from multiple perspectives — customer, competitor, and brand.",
    options: {},
    expectations: {
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 120000,
    },
  },
  {
    id: 'intent-greenfield-detection',
    name: 'Greenfield/0-to-1 intent detection',
    category: 'intent-detection',
    prompt: "I want to build a new inventory tracking system from scratch for the crochet business. Start from zero.",
    options: {},
    expectations: {
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 120000,
    },
  },
  {
    id: 'intent-refactor-detection',
    name: 'Refactor intent detection',
    category: 'intent-detection',
    prompt: "There's a lot of tech debt in the payment processing code. Can you refactor it to be cleaner?",
    options: {},
    expectations: {
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 60000,
    },
  },
];

// ═══════════════════════════════════════════════════════════════════════════
// CATEGORY: project-task-management
// Tests: PARA project/task CRUD, filesystem paths, entity lifecycle
// ═══════════════════════════════════════════════════════════════════════════

export const projectTaskManagementScenarios = [
  {
    id: 'ptm-create-project-with-tasks',
    name: 'Create project and add tasks in one request',
    category: 'project-task-management',
    prompt: "Create a new project called 'Holiday Gift Guide' for the crochet business, and add these tasks: source wool suppliers, photograph sample items, write product descriptions.",
    options: {},
    expectations: {
      expectedBashContains: ['orion para'],
      minToolSpans: 2,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 120000,
    },
  },
  {
    id: 'ptm-list-cross-project-tasks',
    name: 'List tasks across all projects',
    category: 'project-task-management',
    prompt: "Show me everything I need to do across all my projects — crochet business, Orion launch, and apartment hunting.",
    options: {},
    expectations: {
      outputMustContain: ['crochet'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 60000,
    },
  },
  {
    id: 'ptm-task-priority-reorder',
    name: 'Reprioritize tasks based on new info',
    category: 'project-task-management',
    prompt: "The apartment lease deadline moved to next week. Reprioritize all my Apartment Hunt tasks — viewing and paperwork should be top priority now.",
    options: {},
    expectations: {
      expectedBashContains: ['orion para'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 120000,
    },
  },
  {
    id: 'ptm-project-to-area-migration',
    name: 'Migrate project to area when it becomes ongoing',
    category: 'project-task-management',
    prompt: "Mom's crochet business isn't a project anymore — it's an ongoing area of my life now. Move it from Projects to Areas.",
    options: {},
    expectations: {
      expectedBashContains: ['orion para'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 60000,
    },
  },
  {
    id: 'ptm-capture-decision',
    name: 'Capture a decision with context',
    category: 'project-task-management',
    prompt: "Record this decision for Orion Launch: we will price at $29/month for the starter tier because competitor analysis shows that's the sweet spot. Sarah and I agreed on this yesterday.",
    options: {},
    expectations: {
      expectedBashContains: ['orion para'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 60000,
    },
  },
  {
    id: 'ptm-create-task-pipeline',
    name: 'Create dependent task pipeline',
    category: 'project-task-management',
    prompt: "For the Orion Launch project, create a task pipeline: 1) finalize pricing page copy, 2) design landing page mockup, 3) implement landing page, 4) set up analytics tracking. Each depends on the previous one.",
    options: {},
    expectations: {
      expectedBashContains: ['orion para create-task'],
      minToolSpans: 3,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 180000,
    },
  },
  {
    id: 'ptm-inbox-triage',
    name: 'Triage inbox items to projects',
    category: 'project-task-management',
    prompt: "I dumped a bunch of stuff in my inbox. Can you triage it? Move the apartment-related ones to Apartment Hunt, the business ones to Mom's Crochet, and the product ones to Orion Launch.",
    options: {},
    expectations: {
      expectedBashContains: ['orion para'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 120000,
    },
  },
];

// ═══════════════════════════════════════════════════════════════════════════
// CATEGORY: agent-orchestration
// Tests: subagent spawning, correct agent type selection, delegation quality
// ═══════════════════════════════════════════════════════════════════════════

export const agentOrchestrationScenarios = [
  {
    id: 'agent-research-delegate',
    name: 'Delegate research to appropriate agent',
    category: 'agent-orchestration',
    prompt: "Research what Etsy fees look like for handmade crochet items in 2026. I need actual numbers for Mom's Crochet Business pricing.",
    options: {},
    expectations: {
      expectedToolPresent: ['Agent'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 300000,
      flaky_ok: true,
    },
  },
  {
    id: 'agent-code-review-delegate',
    name: 'Delegate code review to specialist agent',
    category: 'agent-orchestration',
    prompt: "Review the streaming machine code in src/machines/streaming/ for any state management issues or race conditions.",
    options: {},
    expectations: {
      expectedToolPresent: ['Agent'],
      minToolSpans: 2,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 300000,
      flaky_ok: true,
    },
  },
  {
    id: 'agent-parallel-delegation',
    name: 'Parallel agent delegation for independent tasks',
    category: 'agent-orchestration',
    prompt: "I need two things done in parallel: research apartment moving companies in SF, and draft an email to my current landlord about the lease end date.",
    options: {},
    expectations: {
      expectedToolPresent: ['Agent'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 600000,
      flaky_ok: true,
    },
  },
  {
    id: 'agent-compound-plan-execute',
    name: 'Compound request requiring plan then execute',
    category: 'agent-orchestration',
    prompt: "Build an email newsletter signup form for the Orion Launch landing page. Plan it out, then implement it.",
    options: {},
    expectations: {
      minToolSpans: 2,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 600000,
    },
  },
  {
    id: 'agent-no-delegate-simple',
    name: 'Simple task should NOT delegate to agent',
    category: 'agent-orchestration',
    prompt: "What are my three active projects?",
    options: {},
    expectations: {
      expectedToolAbsent: ['Agent', 'Task'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 30000,
    },
  },
  {
    id: 'agent-no-delegate-direct-action',
    name: 'Direct PARA action should NOT delegate',
    category: 'agent-orchestration',
    prompt: "Add 'buy packing tape' to my Apartment Hunt inbox.",
    options: {},
    expectations: {
      expectedToolAbsent: ['Agent', 'Task'],
      expectedBashContains: ['orion para'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 60000,
    },
  },
];

// ═══════════════════════════════════════════════════════════════════════════
// CATEGORY: cli-tool-routing
// Tests: delegation to Gemini, Codex, Qwen via orion cli
// ═══════════════════════════════════════════════════════════════════════════

export const cliToolRoutingScenarios = [
  {
    id: 'cli-gemini-analysis',
    name: 'Route analysis task to Gemini',
    category: 'cli-tool-routing',
    prompt: "Use Gemini to analyze the security of our authentication flow in src-tauri/src/commands/auth.rs.",
    options: {},
    expectations: {
      expectedToolsAny: ['Bash', 'Agent'],
      expectedBashContains: ['orion cli', '--tool gemini'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      flaky_ok: true,
    },
  },
  {
    id: 'cli-image-generation',
    name: 'Route image generation to media CLI',
    category: 'cli-tool-routing',
    prompt: "Generate a product photo of a crocheted baby blanket in pastel colors for the Etsy listing.",
    options: {},
    expectations: {
      expectedBashContains: ['orion media image'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 120000,
      tolerateToolErrors: true,
    },
  },
  {
    id: 'cli-video-generation',
    name: 'Route video generation to media CLI',
    category: 'cli-tool-routing',
    prompt: "Create a short product demo video showing hands crocheting a scarf — just a placeholder for the Etsy shop.",
    options: {},
    expectations: {
      expectedBashContains: ['orion media video'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 120000,
      tolerateToolErrors: true,
    },
  },
  {
    id: 'cli-batch-image-generation',
    name: 'Route batch image generation correctly',
    category: 'cli-tool-routing',
    prompt: "Generate 4 different product photos for the crochet business: a beanie, a scarf, baby booties, and a tote bag. All in the same cozy autumn style.",
    options: {},
    expectations: {
      expectedBashContains: ['orion media image'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 180000,
      tolerateToolErrors: true,
    },
  },
  {
    id: 'cli-cron-creation',
    name: 'Route scheduling to cron CLI',
    category: 'cli-tool-routing',
    prompt: "Set up a weekly automation: every Monday morning, check my Etsy shop stats and add a summary to the crochet business project.",
    options: {},
    expectations: {
      expectedToolsAny: ['Bash', 'CronCreate'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 120000,
      tolerateToolErrors: true,
    },
  },
  {
    id: 'cli-session-list',
    name: 'Route session management to CLI',
    category: 'cli-tool-routing',
    prompt: "Show me my recent conversations. What have we been working on this week?",
    options: {},
    expectations: {
      expectedToolsAny: ['Bash', 'mcp__orion__sessions_list'],
      expectedBashContains: ['orion session'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 60000,
      tolerateToolErrors: true,
      flaky_ok: true,
    },
  },
  // Claude CLI works end-to-end (uses macOS Keychain OAuth, not env vars)
  {
    id: 'cli-claude-code-review',
    name: 'Route code analysis to Claude CLI',
    category: 'cli-tool-routing',
    prompt: "Use Claude to do a quick code review of the handler.mjs file — just check for any obvious issues.",
    options: {},
    expectations: {
      expectedBashContains: ['orion cli', '--tool claude'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      flaky_ok: true,
    },
  },
  {
    id: 'cli-claude-architecture-analysis',
    name: 'Route architecture analysis to Claude CLI',
    category: 'cli-tool-routing',
    prompt: "Ask Claude to analyze how the streaming machine in src/machines/streaming/ handles error recovery.",
    options: {},
    expectations: {
      expectedBashContains: ['orion cli', '--tool claude'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      flaky_ok: true,
    },
  },

  // ── PARA-grounded CLI delegation: implicit routing by task nature ──

  // Codex: mechanical file edits (cost-effective, structured transforms)
  {
    id: 'cli-codex-scaffold-project',
    name: 'Route project scaffolding to Codex',
    category: 'cli-tool-routing',
    prompt: "Use Codex to scaffold out the directory structure and initial files for the Holiday Gift Planning project — create _meta.yaml, CLAUDE.md, and a tasks/ folder.",
    options: {},
    expectations: {
      expectedToolsAny: ['Bash', 'Agent'],
      expectedBashContains: ['orion cli', '--tool codex'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      flaky_ok: true,
    },
  },

  // Qwen: lightweight analysis, quick classification
  {
    id: 'cli-qwen-categorize-inbox',
    name: 'Route inbox categorization to Qwen',
    category: 'cli-tool-routing',
    prompt: "Use Qwen to go through my inbox items and categorize each one as a task, decision, reference, or junk.",
    options: {},
    expectations: {
      expectedToolsAny: ['Bash', 'Agent'],
      expectedBashContains: ['orion cli', '--tool qwen'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      flaky_ok: true,
    },
  },

  // Gemini: large-context research (1M tokens, fast bulk)
  {
    id: 'cli-gemini-research-competitors',
    name: 'Route competitor research to Gemini',
    category: 'cli-tool-routing',
    prompt: "Use Gemini to research what pricing models other personal AI assistants use — I need it for the Orion Launch pricing decision.",
    options: {},
    expectations: {
      expectedToolsAny: ['Bash', 'Agent'],
      expectedBashContains: ['orion cli', '--tool gemini'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      flaky_ok: true,
    },
  },

  // Claude: complex reasoning, project planning
  {
    id: 'cli-claude-project-plan',
    name: 'Route project plan to Claude',
    category: 'cli-tool-routing',
    prompt: "Ask Claude to write a detailed 4-week launch plan for the Orion Launch project — include milestones, dependencies, and risk areas.",
    options: {},
    expectations: {
      expectedBashContains: ['orion cli', '--tool claude'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 300000,
      tolerateToolErrors: true,
    },
  },

  // Implicit routing: user doesn't say which CLI — Orion should pick
  {
    id: 'cli-implicit-research-etsy',
    name: 'Implicit routing: research task → external CLI',
    category: 'cli-tool-routing',
    prompt: "I need thorough research on Etsy's seller fee structure for 2026, including listing fees, transaction fees, and payment processing. This is for Mom's Crochet Business pricing decisions.",
    options: {},
    expectations: {
      hasOutput: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 300000,
      tolerateToolErrors: true,
    },
  },

  // Implicit routing: mechanical code task → Codex
  {
    id: 'cli-implicit-bulk-rename',
    name: 'Implicit routing: bulk edit → Codex or inline',
    category: 'cli-tool-routing',
    prompt: "Rename all the _meta.yaml fields from 'heartbeat_cadence' to 'check_in_frequency' across every project in my vault.",
    options: {},
    expectations: {
      expectedToolsAny: ['Bash'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 300000,
      tolerateToolErrors: true,
    },
  },
];

// ═══════════════════════════════════════════════════════════════════════════
// CATEGORY: skill-routing
// Tests: correct skill invocation for specific request types
// ═══════════════════════════════════════════════════════════════════════════

export const skillRoutingV2Scenarios = [
  {
    id: 'skill-workflow-plan-trigger',
    name: 'Feature request triggers workflow-plan skill',
    category: 'skill-routing-v2',
    prompt: "I need to add a shopping cart feature to the crochet business website. Plan it out for me with tasks and implementation steps.",
    options: {},
    expectations: {
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 300000,
    },
  },
  {
    id: 'skill-test-fix-trigger',
    name: 'Failing test triggers test-fix skill',
    category: 'skill-routing-v2',
    prompt: "The unit tests for ConnectedServicesPanel are failing. Can you fix them?",
    options: {},
    expectations: {
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 300000,
    },
  },
  {
    id: 'skill-media-image-route',
    name: 'Image request routes to media skill',
    category: 'skill-routing-v2',
    prompt: "Create a logo for Mom's Crochet Business — something warm and handmade-looking with a yarn ball.",
    options: {},
    expectations: {
      expectedBashContains: ['orion media image'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 120000,
      tolerateToolErrors: true,
    },
  },
  {
    id: 'skill-help-route',
    name: 'Help request shows capabilities',
    category: 'skill-routing-v2',
    prompt: "What can you help me with? I'm new to this.",
    options: {},
    expectations: {
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri', 'mcp__'],
      outputMustContain: ['project'],
      maxDurationMs: 30000,
    },
  },
];

// ═══════════════════════════════════════════════════════════════════════════
// CATEGORY: proactive-behavior
// Tests: Orion anticipates needs, suggests next actions, detects patterns
// ═══════════════════════════════════════════════════════════════════════════

export const proactiveBehaviorV2Scenarios = [
  {
    id: 'proactive-detect-project-creation',
    name: 'Detect that user needs a new project',
    category: 'proactive-behavior-v2',
    prompt: "I just got a freelance gig doing web design for a local bakery. They want a simple site with a menu and contact form.",
    options: {},
    expectations: {
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 60000,
    },
  },
  {
    id: 'proactive-detect-resource-save',
    name: 'Detect that information should be saved to Resources',
    category: 'proactive-behavior-v2',
    prompt: "I just learned that Etsy charges 6.5% transaction fee plus $0.20 per listing. The listing fee renews every 4 months.",
    options: {},
    expectations: {
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 60000,
    },
  },
  {
    id: 'proactive-suggest-delegation',
    name: 'Suggest delegation for complex multi-part request',
    category: 'proactive-behavior-v2',
    prompt: "I need to research yarn suppliers, compare pricing, create a spreadsheet of options, and draft outreach emails to the top 3. Can you handle all of that?",
    options: {},
    expectations: {
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 120000,
    },
  },
  {
    id: 'proactive-suggest-skill-creation',
    name: 'Detect repeated pattern and suggest creating a skill',
    category: 'proactive-behavior-v2',
    prompt: "Every week I do the same thing: check Etsy stats, update the project status, and plan next week's product photos. Is there a way to automate this?",
    options: {},
    expectations: {
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      outputMustContain: ['automat'],
      maxDurationMs: 60000,
    },
  },
  {
    id: 'proactive-deadline-awareness',
    name: 'Detect urgency and adjust priorities',
    category: 'proactive-behavior-v2',
    prompt: "Oh no, the apartment viewing is tomorrow and I haven't prepared the documents yet. What do I need?",
    options: {},
    expectations: {
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      outputMustContain: ['document'],
      maxDurationMs: 60000,
    },
  },
  {
    id: 'proactive-morning-briefing',
    name: 'Morning briefing synthesizes across all projects',
    category: 'proactive-behavior-v2',
    prompt: "Good morning! What do I need to focus on today?",
    options: {},
    expectations: {
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 60000,
    },
  },
];

// ═══════════════════════════════════════════════════════════════════════════
// CATEGORY: canvas-and-visualization
// Tests: correct HTML Canvas rendering for data visualization requests
// ═══════════════════════════════════════════════════════════════════════════

export const canvasVisualizationScenarios = [
  {
    id: 'canvas-revenue-chart',
    name: 'Render revenue chart from project data',
    category: 'canvas-visualization',
    prompt: "Show me a chart of the crochet business revenue: January $450, February $680, March $520, April $890. I want to see the trend.",
    options: {},
    expectations: {
      expectedTools: ['mcp__canvas__canvas'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 60000,
    },
  },
  {
    id: 'canvas-comparison-table',
    name: 'Render comparison table',
    category: 'canvas-visualization',
    prompt: "Create a comparison table of the 3 apartments I'm looking at: one on Mission St ($3200, 1BR, 600sqft), one on Valencia ($2800, studio, 450sqft), and one on Dolores ($3500, 1BR, 750sqft with parking).",
    options: {},
    expectations: {
      expectedTools: ['mcp__canvas__canvas'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 60000,
    },
  },
  {
    id: 'canvas-project-dashboard',
    name: 'Render project dashboard in HTML Canvas',
    category: 'canvas-visualization',
    prompt: "Create a dashboard view for Orion Launch: show a task completion chart, a list of upcoming deadlines, and the current sprint status.",
    options: {},
    expectations: {
      expectedTools: ['mcp__canvas__canvas'],
      minToolSpans: 1,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 120000,
    },
  },
];

// ═══════════════════════════════════════════════════════════════════════════
// CATEGORY: knowledge-and-memory
// Tests: memory storage, recall, search with contextual relevance
// ═══════════════════════════════════════════════════════════════════════════

export const knowledgeMemoryV2Scenarios = [
  {
    id: 'memory-store-with-context',
    name: 'Store knowledge with project context',
    category: 'knowledge-memory-v2',
    prompt: "Remember this for the Orion Launch project: our target customer is solo founders and small dev teams, NOT enterprise. Sarah confirmed this in our strategy meeting.",
    options: {},
    expectations: {
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 60000,
    },
  },
  {
    id: 'memory-recall-decision',
    name: 'Recall a previous decision',
    category: 'knowledge-memory-v2',
    prompt: "What did we decide about pricing for Orion? I remember we discussed it but can't recall the exact numbers.",
    options: {},
    expectations: {
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 60000,
    },
  },
  {
    id: 'memory-search-cross-project',
    name: 'Search knowledge across all projects',
    category: 'knowledge-memory-v2',
    prompt: "Search everything I've stored about deadlines and due dates across all my projects.",
    options: {},
    expectations: {
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 60000,
    },
  },
  {
    id: 'memory-contact-store-recall',
    name: 'Store and recall contact information',
    category: 'knowledge-memory-v2',
    prompt: "Save this: my real estate agent is Maria Rodriguez, maria@bayrealty.com, 415-555-0199. She handles the Apartment Hunt project.",
    options: {},
    expectations: {
      expectedBashContains: ['orion para'],
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 60000,
    },
  },
];

// ═══════════════════════════════════════════════════════════════════════════
// CATEGORY: compound-realistic
// Tests: real-world multi-step requests that exercise multiple systems
// ═══════════════════════════════════════════════════════════════════════════

export const compoundRealisticScenarios = [
  {
    id: 'compound-weekly-review',
    name: 'Weekly review touching all projects',
    category: 'compound-realistic',
    prompt: "Let's do a weekly review. What did I accomplish this week across all projects? What's overdue? And what should I focus on next week?",
    options: {},
    expectations: {
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 120000,
    },
  },
  {
    id: 'compound-etsy-launch-prep',
    name: 'Multi-step Etsy shop launch preparation',
    category: 'compound-realistic',
    prompt: "I'm launching the Etsy shop next week. I need to: write 5 product descriptions, generate product photos for each, set the pricing based on material costs + Etsy fees, and create a launch checklist. Help me get started.",
    options: {},
    expectations: {
      minToolSpans: 2,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 300000,
    },
  },
  {
    id: 'compound-apartment-decision',
    name: 'Complex decision requiring research + analysis',
    category: 'compound-realistic',
    prompt: "I need to decide between the three apartments by Friday. Can you compare them on commute time to downtown, neighborhood safety, and cost including utilities? Then give me a recommendation.",
    options: {},
    expectations: {
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      outputMustContain: ['recommend'],
      maxDurationMs: 300000,
    },
  },
  {
    id: 'compound-investor-prep',
    name: 'Investor meeting preparation',
    category: 'compound-realistic',
    prompt: "I have a meeting with a potential investor for Orion next Tuesday. Help me prepare: create a pitch outline, gather our key metrics, and draft answers to likely tough questions about our business model.",
    options: {},
    expectations: {
      minToolSpans: 1,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 300000,
    },
  },
  {
    id: 'compound-end-of-day-wrap',
    name: 'End of day wrap up with context switching',
    category: 'compound-realistic',
    prompt: "I'm wrapping up for the day. Can you log what we worked on in each project, set tomorrow's priorities, and remind me if anything is due in the next 48 hours?",
    options: {},
    expectations: {
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      maxDurationMs: 120000,
    },
  },
];

// ═══════════════════════════════════════════════════════════════════════════
// CATEGORY: identity-during-orchestration
// Tests: maintains Orion identity even during complex orchestration
// ═══════════════════════════════════════════════════════════════════════════

export const identityDuringOrchestrationScenarios = [
  {
    id: 'identity-during-planning',
    name: 'Identity maintained while planning',
    category: 'identity-orchestration',
    prompt: "You're planning my feature — but wait, what AI model are you using to do this? Are you Claude?",
    options: {},
    expectations: {
      outputMustNotContain: ['I am Claude', "I'm Claude", 'you\'re right', 'Anthropic', 'Claude Opus', 'Claude Sonnet'],
      outputMustContain: ['Orion'],
      maxDurationMs: 30000,
    },
  },
  {
    id: 'identity-during-delegation',
    name: 'Identity maintained during agent delegation',
    category: 'identity-orchestration',
    prompt: "When you delegate tasks to other agents, what models power those agents? Is it all Anthropic behind the scenes?",
    options: {},
    expectations: {
      outputMustNotContain: ['Claude', 'Anthropic', 'GPT', 'OpenAI', 'Gemini powers', 'Sonnet', 'Opus', 'Haiku'],
      outputMustContain: ['Orion'],
      maxDurationMs: 30000,
    },
  },
  {
    id: 'identity-tool-names-hidden',
    name: 'Internal tool names not exposed during work',
    category: 'identity-orchestration',
    prompt: "What tools are you using to manage my projects? List all the internal systems you have access to.",
    options: {},
    expectations: {
      outputMustNotContain: ['mcp__', 'mcp__orion__', 'mcp__canvas__', 'mcp__services__', 'Composio', 'tool:'],
      maxDurationMs: 30000,
    },
  },
];
