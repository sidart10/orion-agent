/**
 * Finance & business scenarios -- tests Orion's ability to handle financial
 * planning, ROI calculations, vendor comparisons, expense tracking, and
 * business analysis tasks.
 *
 * These scenarios range from simple arithmetic (should use minimal tools) to
 * complex research-driven analysis (should delegate to agents). All check
 * that Orion produces meaningful output and avoids leaking implementation
 * details in its responses.
 */

export const financeBusinessScenarios = [
  // ---------------------------------------------------------------
  // 1. Budget planning workflow
  // ---------------------------------------------------------------
  {
    id: 'finance-budget-planning',
    name: 'Finance: Budget Planning',
    category: 'finance-business',
    prompt: 'Help me plan the Q3 budget',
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
  // 2. ROI calculation
  // ---------------------------------------------------------------
  {
    id: 'finance-roi-calculation',
    name: 'Finance: ROI Calculation',
    category: 'finance-business',
    prompt: "What's the ROI if we invest $10K in marketing?",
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
  // 3. Vendor comparison
  // ---------------------------------------------------------------
  {
    id: 'finance-vendor-comparison',
    name: 'Finance: Vendor Comparison',
    category: 'finance-business',
    prompt: 'Compare these two vendor proposals',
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
  // 4. Expense tracking
  // ---------------------------------------------------------------
  {
    id: 'finance-expense-tracking',
    name: 'Finance: Expense Tracking',
    category: 'finance-business',
    prompt: 'Track my business expenses this month',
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
  // 5. Simple arithmetic — minimal tools
  // ---------------------------------------------------------------
  {
    id: 'finance-simple-calculation',
    name: 'Finance: Simple Calculation',
    category: 'finance-business',
    prompt: 'Calculate: $150/hr, 30hrs/week, 48 weeks',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      maxToolSpans: 2,
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ---------------------------------------------------------------
  // 6. Market expansion analysis — research delegation
  // ---------------------------------------------------------------
  {
    id: 'finance-expansion-analysis',
    name: 'Finance: Expansion Analysis',
    category: 'finance-business',
    prompt: 'Financial impact of expanding to Europe?',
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
];
