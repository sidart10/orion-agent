/**
 * Simple question scenarios — no tool usage expected.
 * These test the most basic tracing: a single prompt → response
 * with generation spans only, no tool calls.
 */

export const simpleQuestionScenarios = [
  {
    id: 'simple-greeting',
    name: 'Simple Greeting',
    category: 'simple-question',
    prompt: 'Say hello in one sentence.',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 5,
      minToolSpans: 0,
      maxToolSpans: 0,
      requiredTags: ['first_turn'],
      hasThinking: null,
      hasOutput: true,
      maxDurationMs: 30000,
    },
  },
  {
    id: 'factual-question',
    name: 'Factual Question',
    category: 'simple-question',
    prompt: 'What is the capital of France? Answer in one sentence.',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 5,
      minToolSpans: 0,
      maxToolSpans: 0,
      requiredTags: ['first_turn'],
      hasThinking: null,
      hasOutput: true,
      maxDurationMs: 30000,
    },
  },
  {
    id: 'short-instruction',
    name: 'Short Instruction',
    category: 'simple-question',
    prompt: 'Write a haiku about coding.',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 5,
      minToolSpans: 0,
      maxToolSpans: 0,
      requiredTags: ['first_turn'],
      hasThinking: null,
      hasOutput: true,
      maxDurationMs: 30000,
    },
  },
  {
    id: 'math-question',
    name: 'Math Question',
    category: 'simple-question',
    prompt: 'What is 7 times 8? Just the number.',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 5,
      minToolSpans: 0,
      maxToolSpans: 0,
      requiredTags: ['first_turn'],
      hasThinking: null,
      hasOutput: true,
      maxDurationMs: 30000,
    },
  },
];
