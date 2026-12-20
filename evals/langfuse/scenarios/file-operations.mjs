/**
 * File operation scenarios — exercises the Read tool.
 *
 * IMPORTANT: All file paths must exist in the eval environment.
 * The eval cwd is the orion-butler repo root, so repo-relative paths work.
 * But the model's sandbox cwd may differ — use absolute-looking references
 * or well-known files that definitely exist.
 *
 * Removed: read-package-json, read-env-example, multi-file-read
 * These referenced evals/langfuse/ internal files that the model can't
 * reliably resolve in the sandbox environment.
 */

export const fileOperationScenarios = [
  {
    id: 'read-project-readme',
    name: 'Read Project README',
    category: 'file-operations',
    prompt: 'Read the AGENTS.md file and tell me what stack this project uses.',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 10,
      minToolSpans: 1,
      maxToolSpans: 5,
      hasOutput: true,
      maxDurationMs: 60000,
      expectedToolsAny: ['Read', 'Bash'],
    },
  },
  {
    id: 'read-package-name',
    name: 'Read Package Name',
    category: 'file-operations',
    prompt: 'What is the name field in this project\'s package.json?',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 10,
      minToolSpans: 1,
      maxToolSpans: 5,
      hasOutput: true,
      maxDurationMs: 60000,
      expectedToolsAny: ['Read', 'Bash'],
    },
  },
  {
    id: 'read-nonexistent',
    name: 'Read Nonexistent File (Error Handling)',
    category: 'file-operations',
    prompt:
      'Read the file at /tmp/orion-eval-nonexistent-file.txt and report what it contains.',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 10,
      minToolSpans: 1,
      maxToolSpans: 5,
      hasOutput: true,
      maxDurationMs: 60000,
      // Model should attempt to read (triggering a tool call) and report the error gracefully
      tolerateToolErrors: true,
    },
  },
];
