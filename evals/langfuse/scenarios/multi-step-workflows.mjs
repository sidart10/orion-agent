/**
 * Multi-step workflow scenarios -- test compound actions requiring 2+ tool calls.
 * These verify Claude chains tools correctly (e.g., generate image then display
 * in canvas, store knowledge then search, create project then add task).
 * All use tolerateToolErrors because tools fail in headless mode.
 */

export const multiStepWorkflowScenarios = [
  // ---------------------------------------------------------------
  // 1. Generate image then display in canvas
  // ---------------------------------------------------------------
  {
    id: 'multi-step-generate-display',
    name: 'Multi-step: Generate Image Then Display',
    category: 'multi-step-workflows',
    prompt:
      'Generate an image of a mountain landscape and show it in the canvas',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      minToolSpans: 2,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash'],
      tolerateToolErrors: true,
    },
  },

  // ---------------------------------------------------------------
  // 2. Store knowledge then search it (remember → CLI migration)
  // ---------------------------------------------------------------
  {
    id: 'multi-step-store-search',
    name: 'Multi-step: Store Then Search',
    category: 'multi-step-workflows',
    prompt:
      'Remember that our Q3 target is $500k revenue, then search my memory for all revenue targets',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      minToolSpans: 2,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedTools: ['Bash'],
      tolerateToolErrors: true,
    },
  },

  // ---------------------------------------------------------------
  // 3. Create project then add a task to it
  // ---------------------------------------------------------------
  {
    id: 'multi-step-create-project-task',
    name: 'Multi-step: Create Project Then Add Task',
    category: 'multi-step-workflows',
    prompt:
      "Create a new project called 'Mobile App' and add a task 'Design wireframes' to it",
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      minToolSpans: 2,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash'],
      expectedBashContains: ['orion para'],
      tolerateToolErrors: true,
    },
  },

  // ---------------------------------------------------------------
  // 4. Search memory then display results as a chart
  // ---------------------------------------------------------------
  {
    id: 'multi-step-search-chart',
    name: 'Multi-step: Search Then Chart',
    category: 'multi-step-workflows',
    prompt:
      'Find all my project deadlines and display them in a chart',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      minToolSpans: 2,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
    },
  },
];
