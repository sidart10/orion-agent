/**
 * Ambiguous prompt scenarios -- test handling of prompts where multiple tools
 * are valid. Uses expectedToolsAny (OR logic) since the model may pick any of
 * several correct tools.
 * All use tolerateToolErrors because tools fail in headless mode.
 */

export const ambiguousPromptScenarios = [
  // ---------------------------------------------------------------
  // 1. "Show me my projects" -- could list via para, CLI, or knowledge_search
  // ---------------------------------------------------------------
  {
    id: 'ambiguous-show-projects',
    name: 'Ambiguous: Show My Projects',
    category: 'ambiguous-prompts',
    prompt: 'Show me my projects',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash', 'mcp__orion__knowledge_search'],
      tolerateToolErrors: true,
    },
  },

  // ---------------------------------------------------------------
  // 2. "Put this information on the screen" -- use the unified Canvas tool
  // ---------------------------------------------------------------
  {
    id: 'ambiguous-display-data',
    name: 'Ambiguous: Display Data On Screen',
    category: 'ambiguous-prompts',
    prompt:
      'Put this information on the screen: Sales Q1=$100k, Q2=$150k',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedTools: ['mcp__canvas__canvas'],
      tolerateToolErrors: true,
    },
  },

  // ---------------------------------------------------------------
  // 3. "Find anything about..." -- could use knowledge_search or CLI search
  // ---------------------------------------------------------------
  {
    id: 'ambiguous-find-marketing',
    name: 'Ambiguous: Find Marketing Info',
    category: 'ambiguous-prompts',
    prompt: 'Find anything about the marketing campaign',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['mcp__orion__knowledge_search', 'Bash'],
      tolerateToolErrors: true,
    },
  },

  // ---------------------------------------------------------------
  // 4. "I need to do X every Monday" -- could create task or cron job
  // ---------------------------------------------------------------
  {
    id: 'ambiguous-schedule-task',
    name: 'Ambiguous: Schedule Recurring Task',
    category: 'ambiguous-prompts',
    prompt: 'I need to do the weekly report every Monday',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash'],
      expectedBashContains: ['orion'],
      tolerateToolErrors: true,
    },
  },
];
