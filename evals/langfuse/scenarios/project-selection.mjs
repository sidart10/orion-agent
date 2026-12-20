/**
 * Project selection scenarios -- test project switching and context-dependent actions.
 *
 * NOTE: The eval environment has no vault with real projects. These test that
 * Orion ATTEMPTS the right action (calls select_project or para CLI) even though
 * the tool will fail. tolerateToolErrors covers the execution failure.
 *
 * The prompts are written as a real user would ask them — referencing projects
 * by natural names, not internal IDs.
 */
export const projectSelectionScenarios = [
  {
    id: 'project-switch-by-name',
    name: 'Project Selection: Switch by Name',
    category: 'project-selection',
    prompt: 'Switch to my Website Redesign project',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['mcp__orion__select_project', 'Bash'],
      tolerateToolErrors: true,
    },
  },
  {
    id: 'project-switch-and-list-tasks',
    name: 'Project Selection: Switch and List Tasks',
    category: 'project-selection',
    prompt: 'Go to my Marketing project and show me what tasks I have there',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['mcp__orion__select_project', 'Bash'],
      tolerateToolErrors: true,
    },
  },
  {
    id: 'project-switch-and-add-task',
    name: 'Project Selection: Switch and Add Task',
    category: 'project-selection',
    prompt: 'Go to my Health project and add a task to schedule a doctor appointment',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['mcp__orion__select_project', 'Bash'],
      tolerateToolErrors: true,
    },
  },
  {
    id: 'project-switch-context',
    name: 'Project Selection: Implicit Context Switch',
    category: 'project-selection',
    prompt: 'I want to work on the Q3 Product Launch project now',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['mcp__orion__select_project', 'Bash'],
      tolerateToolErrors: true,
    },
  },
];
