/**
 * Multi-tool scenarios — exercises multiple tool calls per query.
 *
 * All prompts reference files/dirs that exist in the repo root (the eval cwd).
 */

export const multiToolScenarios = [
  {
    id: 'glob-then-read',
    name: 'Glob Then Read',
    category: 'multi-tool',
    prompt:
      'Find all TypeScript files in the src/stores/ directory and read the first one you find. Tell me what store it defines.',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 10,
      minToolSpans: 2,
      maxToolSpans: 10,
      hasOutput: true,
      maxDurationMs: 120000,
    },
  },
  {
    id: 'search-and-read',
    name: 'Search And Read',
    category: 'multi-tool',
    prompt:
      'Search for "canvasStore" in the src/stores/ directory, then read the file that contains it. What are the main actions it exposes?',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 10,
      minToolSpans: 2,
      maxToolSpans: 10,
      hasOutput: true,
      maxDurationMs: 120000,
    },
  },
  {
    id: 'multi-file-read',
    name: 'Multi File Read',
    category: 'multi-tool',
    prompt:
      'Read both package.json and tsconfig.json from this project. What is the project name and what TypeScript target does it use?',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 10,
      minToolSpans: 2,
      maxToolSpans: 10,
      hasOutput: true,
      maxDurationMs: 120000,
    },
  },
];
