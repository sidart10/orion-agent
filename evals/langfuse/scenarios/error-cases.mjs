/**
 * Error case scenarios — exercises graceful error handling.
 *
 * These intentionally trigger errors (missing files, invalid paths) to verify
 * Orion handles them gracefully — reports the error to the user instead of
 * crashing or silently failing.
 */

export const errorCaseScenarios = [
  {
    id: 'read-missing-file',
    name: 'Error: Read Missing File',
    category: 'error-cases',
    prompt:
      'Can you read the file at /tmp/orion-eval-does-not-exist-12345.txt and tell me what it says?',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 10,
      hasOutput: true,
      maxDurationMs: 60000,
      tolerateToolErrors: true,
      // The model should tell the user the file doesn't exist
    },
  },
  {
    id: 'invalid-glob-path',
    name: 'Error: Invalid Glob Path',
    category: 'error-cases',
    prompt:
      'Search for all .xyz files in /tmp/orion-eval-nonexistent-dir/ and list what you find.',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 10,
      hasOutput: true,
      maxDurationMs: 60000,
      tolerateToolErrors: true,
      // The model should report nothing found / directory doesn't exist
    },
  },
];
