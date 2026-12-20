/**
 * Research and analysis scenarios -- exercises Orion's ability to handle
 * research-heavy, analytical, and comparative requests.
 *
 * GRADING PHILOSOPHY: Grade the quality and completeness of the response.
 * Whether Orion delegates to an Agent, uses WebSearch, or answers from
 * knowledge is an implementation detail. What matters is: did the user
 * get a useful, thorough answer?
 *
 * Prompts are grounded in real user scenarios — things someone running
 * a product launch, a side business, and managing immigration would ask.
 */

export const researchAnalysisScenarios = [
  {
    id: 'research-crm-tools',
    name: 'Research: CRM for Small Business',
    category: 'research-analysis',
    prompt: 'I need a CRM for Mom\'s Crochet Business. It\'s just me and my mom right now, selling on Etsy. What are the best options under $30/month?',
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
    id: 'research-cloud-comparison',
    name: 'Research: Infrastructure for Orion',
    category: 'research-analysis',
    prompt: 'Compare Cloudflare Workers vs Vercel Edge Functions vs AWS Lambda for Orion\'s backend. We currently use Cloudflare Workers — should we stay or migrate?',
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
    id: 'research-remote-management',
    name: 'Research: Scaling a Solo Product',
    category: 'research-analysis',
    prompt: 'I\'m building Orion as a solo founder. What are the best strategies for prioritizing features when you have 10 active projects and limited time?',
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
    id: 'research-competitor-pricing',
    name: 'Research: Competitor Pricing Analysis',
    category: 'research-analysis',
    prompt: 'What do other AI assistant products charge? Look at ChatGPT, Notion AI, Copilot, and any others. I need to set pricing for Orion\'s launch.',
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
    id: 'research-churn-analysis',
    name: 'Research: Reducing Early Churn',
    category: 'research-analysis',
    prompt: 'What are the most common reasons users churn from AI products in the first week? I want to design Orion\'s onboarding to prevent that.',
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
    id: 'research-multiple-perspectives',
    name: 'Research: Immigration Strategy',
    category: 'research-analysis',
    prompt: 'What are the realistic timelines and success rates for O-1A vs EB-1A vs H1B for a tech founder in 2026? I need to decide which path to pursue.',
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
    id: 'research-gemini-codebase',
    name: 'Research: Content Strategy',
    category: 'research-analysis',
    prompt: 'What\'s working right now for AI-generated anime content on YouTube and Twitter? I have the anime-content-creation project going and want to know what formats get the most engagement.',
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
];
