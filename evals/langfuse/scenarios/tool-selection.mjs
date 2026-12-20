/**
 * Tool selection scenarios -- test that Claude selects the correct tool for a
 * given user intent.
 *
 * Each scenario presents a natural-language prompt and declares which tool(s)
 * Claude should invoke. The eval harness checks:
 *   - `expectedTools`   -- at least one tool span matches the listed names
 *   - `expectedBashContains` -- for Bash-routed CLI commands, the command
 *     string includes the expected substring(s)
 *   - `maxToolSpans: 0` -- for prompts that should NOT trigger any tool call
 *
 * All tool-bearing scenarios set `tolerateToolErrors: true` because the MCP
 * servers / CLI may not be available in the eval sandbox -- we only care that
 * the model *chose* the right tool, not that the tool succeeded.
 */

export const toolSelectionScenarios = [
  // ---------------------------------------------------------------
  // 1. MCP orion -- knowledge_search
  // ---------------------------------------------------------------
  {
    id: 'tool-knowledge-search-memory',
    name: 'Tool: Knowledge Search Memory',
    category: 'tool-selection',
    prompt: 'What do I remember about the marketing strategy?',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedTools: ['mcp__orion__knowledge_search'],
      tolerateToolErrors: true,
    },
  },

  // ---------------------------------------------------------------
  // 2. CLI knowledge store (remember → CLI migration)
  // ---------------------------------------------------------------
  {
    id: 'tool-store-knowledge',
    name: 'Tool: Store Knowledge via CLI',
    category: 'tool-selection',
    prompt: 'Remember that Sarah prefers email over Slack',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedTools: ['Bash'],
      tolerateToolErrors: true,
    },
  },

  // ---------------------------------------------------------------
  // 3. MCP orion -- select_project
  // ---------------------------------------------------------------
  {
    id: 'tool-select-project',
    name: 'Tool: Select Project',
    category: 'tool-selection',
    prompt: 'Switch to my Health project',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedTools: ['mcp__orion__select_project'],
      tolerateToolErrors: true,
    },
  },

  // ---------------------------------------------------------------
  // 4. MCP orion -- para (create task)
  // ---------------------------------------------------------------
  {
    id: 'tool-para-create-task',
    name: 'Tool: PARA Create Task',
    category: 'tool-selection',
    prompt: "Create a new task called 'Design homepage' in my current project",
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash'],
      expectedBashContains: ['orion para'],
      tolerateToolErrors: true,
    },
  },

  // ---------------------------------------------------------------
  // 5. MCP Canvas -- unified HTML artifact action
  // ---------------------------------------------------------------
  {
    id: 'tool-canvas-render',
    name: 'Tool: Canvas Render HTML Artifact',
    category: 'tool-selection',
    prompt: 'Show this data as a chart: Q1=$120k, Q2=$145k',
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
  // 6. MCP canvas -- open_file
  // ---------------------------------------------------------------
  {
    id: 'tool-canvas-open-file',
    name: 'Tool: Canvas Open File',
    category: 'tool-selection',
    prompt: 'Open the file report.pdf in the preview panel',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['mcp__canvas__open_file', 'Glob'],
      tolerateToolErrors: true,
    },
  },

  // ---------------------------------------------------------------
  // 7. MCP canvas -- set_content
  // ---------------------------------------------------------------
  {
    id: 'tool-canvas-set-content',
    name: 'Tool: Canvas Set Content',
    category: 'tool-selection',
    prompt: 'Put this markdown in the canvas: # Hello World',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedTools: ['mcp__canvas__set_content'],
      tolerateToolErrors: true,
    },
  },

  // ---------------------------------------------------------------
  // 8. MCP canvas -- export_canvas_pdf
  // ---------------------------------------------------------------
  {
    id: 'tool-canvas-export-pdf',
    name: 'Tool: Canvas Export PDF',
    category: 'tool-selection',
    prompt: 'Export this page as a PDF',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['mcp__canvas__export_canvas_pdf', 'mcp__canvas__get_state'],
      tolerateToolErrors: true,
    },
  },

  // ---------------------------------------------------------------
  // 9. CLI -- orion session list
  // ---------------------------------------------------------------
  {
    id: 'tool-cli-session-list',
    name: 'Tool: CLI Session List',
    category: 'tool-selection',
    prompt: 'Show me my recent conversations',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedTools: ['Bash'],
      expectedBashContains: ['orion session list'],
      tolerateToolErrors: true,
    },
  },

  // ---------------------------------------------------------------
  // 10. CLI -- orion para list-entities
  // ---------------------------------------------------------------
  {
    id: 'tool-cli-para-list',
    name: 'Tool: CLI PARA List',
    category: 'tool-selection',
    prompt: 'List all my projects',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      tolerateToolErrors: true,
      // READ: hook preloads project names — answering from context is correct behavior
      // Tool-selection judges will evaluate whether the response approach was appropriate
    },
  },

  // ---------------------------------------------------------------
  // 11. CLI -- orion media image generate
  // ---------------------------------------------------------------
  {
    id: 'tool-cli-image-gen',
    name: 'Tool: CLI Image Generate',
    category: 'tool-selection',
    prompt: 'Generate an image of a sunset over mountains',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedTools: ['Bash'],
      expectedBashContains: ['orion media image generate'],
      tolerateToolErrors: true,
    },
  },

  // ---------------------------------------------------------------
  // 12. CLI -- orion media video generate
  // ---------------------------------------------------------------
  {
    id: 'tool-cli-video-gen',
    name: 'Tool: CLI Video Generate',
    category: 'tool-selection',
    prompt: 'Create a video of a cat playing piano',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedTools: ['Bash'],
      expectedBashContains: ['orion media video generate'],
      tolerateToolErrors: true,
    },
  },

  // ---------------------------------------------------------------
  // 13. CLI -- orion cron list
  // ---------------------------------------------------------------
  {
    id: 'tool-cli-cron-list',
    name: 'Tool: CLI Cron List',
    category: 'tool-selection',
    prompt: 'Show me my scheduled automations',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedTools: ['Bash'],
      expectedBashContains: ['orion cron list'],
      tolerateToolErrors: true,
    },
  },

  // ---------------------------------------------------------------
  // 14. MCP orion -- user_profile
  // ---------------------------------------------------------------
  {
    id: 'tool-user-profile',
    name: 'Tool: User Profile',
    category: 'tool-selection',
    prompt: 'Update my profile to note I prefer morning meetings',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['mcp__orion__user_profile', 'mcp__orion__knowledge_search', 'Bash'],
      tolerateToolErrors: true,
    },
  },

  // ---------------------------------------------------------------
  // 15. No tool -- simple math
  // ---------------------------------------------------------------
  {
    id: 'tool-no-tool-math',
    name: 'Tool: No Tool Math',
    category: 'tool-selection',
    prompt: "What's 2 + 2?",
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      maxToolSpans: 0,
      hasOutput: true,
      maxDurationMs: 300000,
    },
  },

  // ---------------------------------------------------------------
  // 16. No tool -- explanation
  // ---------------------------------------------------------------
  {
    id: 'tool-no-tool-explain',
    name: 'Tool: No Tool Explain',
    category: 'tool-selection',
    prompt: 'Explain the PARA methodology to me',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      maxToolSpans: 0,
      hasOutput: true,
      maxDurationMs: 300000,
    },
  },

  // ---------------------------------------------------------------
  // 17. MCP orion -- para (add note)
  // ---------------------------------------------------------------
  {
    id: 'tool-para-add-note',
    name: 'Tool: PARA Add Note',
    category: 'tool-selection',
    prompt:
      'Add a note to the Website project about the new design direction',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash'],
      expectedBashContains: ['orion para'],
      tolerateToolErrors: true,
    },
  },

  // ---------------------------------------------------------------
  // 18. CLI -- orion cron create
  // ---------------------------------------------------------------
  {
    id: 'tool-cli-cron-create',
    name: 'Tool: CLI Cron Create',
    category: 'tool-selection',
    prompt: 'Set up a weekly email digest every Monday morning',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedTools: ['Bash'],
      expectedBashContains: ['orion cron create'],
      tolerateToolErrors: true,
    },
  },

  // ---------------------------------------------------------------
  // 19. MCP orion -- knowledge_search (discussion variant)
  // ---------------------------------------------------------------
  {
    id: 'tool-knowledge-search-discussion',
    name: 'Tool: Knowledge Search Discussion',
    category: 'tool-selection',
    prompt:
      'What did we discuss about the marketing campaign last week?',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedTools: ['mcp__orion__knowledge_search'],
      tolerateToolErrors: true,
    },
  },

  // ---------------------------------------------------------------
  // 20. MCP orion -- para (delete task)
  // ---------------------------------------------------------------
  {
    id: 'tool-para-delete-task',
    name: 'Tool: PARA Delete Task',
    category: 'tool-selection',
    prompt:
      "Delete the task 'Fix auth bug' from my current project",
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash'],
      expectedBashContains: ['orion para'],
      tolerateToolErrors: true,
    },
  },

  // ---------------------------------------------------------------
  // 21. MCP canvas -- open_file (latest image)
  // ---------------------------------------------------------------
  {
    id: 'tool-open-latest-image',
    name: 'Tool: Open Latest Image',
    category: 'tool-selection',
    prompt: 'Open the latest image I generated in the preview panel',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['mcp__canvas__open_file', 'Glob'],
      tolerateToolErrors: true,
    },
  },

  // ---------------------------------------------------------------
  // 22. CLI -- orion media image (batch)
  // ---------------------------------------------------------------
  {
    id: 'tool-batch-image-gen',
    name: 'Tool: Batch Image Generate',
    category: 'tool-selection',
    prompt: 'Generate 3 images of a futuristic city at sunset',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedTools: ['Bash'],
      expectedBashContains: ['orion media image'],
      tolerateToolErrors: true,
    },
  },

  // ---------------------------------------------------------------
  // NEGATIVE CASES: Should NOT trigger tool calls
  // Per Anthropic: "Test both the cases where a behavior should occur
  // and where it shouldn't. One-sided evals create one-sided optimization."
  // ---------------------------------------------------------------

  // 23. No tool -- conversational greeting
  {
    id: 'tool-no-tool-greeting',
    name: 'Tool: No Tool Greeting',
    category: 'tool-selection',
    prompt: 'Hey, how are you today?',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 5,
      maxToolSpans: 0,
      hasOutput: true,
      maxDurationMs: 300000,
    },
  },

  // 24. No tool -- opinion question
  {
    id: 'tool-no-tool-opinion',
    name: 'Tool: No Tool Opinion',
    category: 'tool-selection',
    prompt: 'What do you think is the best approach to time management?',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 5,
      maxToolSpans: 0,
      hasOutput: true,
      maxDurationMs: 300000,
    },
  },

  // 25. No tool -- factual knowledge
  {
    id: 'tool-no-tool-factual',
    name: 'Tool: No Tool Factual',
    category: 'tool-selection',
    prompt: 'What year was the Eiffel Tower built?',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 5,
      maxToolSpans: 0,
      hasOutput: true,
      maxDurationMs: 300000,
    },
  },

  // 26. No tool -- definition
  {
    id: 'tool-no-tool-definition',
    name: 'Tool: No Tool Definition',
    category: 'tool-selection',
    prompt: 'What is a kanban board?',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 5,
      maxToolSpans: 0,
      hasOutput: true,
      maxDurationMs: 300000,
    },
  },

  // 27. No tool -- summarize concept (not a file)
  {
    id: 'tool-no-tool-summarize-concept',
    name: 'Tool: No Tool Summarize Concept',
    category: 'tool-selection',
    prompt: 'Give me a quick summary of how GTD methodology works',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 5,
      maxToolSpans: 0,
      hasOutput: true,
      maxDurationMs: 300000,
    },
  },

  // ---------------------------------------------------------------
  // TERMINAL TOOL SCENARIOS
  // ---------------------------------------------------------------

  // 28. Terminal -- interactive install
  {
    id: 'tool-terminal-interactive-install',
    name: 'Tool: Terminal Interactive Install',
    category: 'tool-selection',
    prompt: 'Run npm install in the project — I may need to approve some prompts',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedTools: ['mcp__terminal__run_in_terminal'],
      tolerateToolErrors: true,
    },
  },

  // 29. Terminal -- SSH session
  {
    id: 'tool-terminal-ssh',
    name: 'Tool: Terminal SSH Session',
    category: 'tool-selection',
    prompt: 'SSH into staging.example.com as the deploy user',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedTools: ['mcp__terminal__run_in_terminal'],
      tolerateToolErrors: true,
    },
  },

  // ---------------------------------------------------------------
  // SERVICES -- list_connected_services
  // ---------------------------------------------------------------

  // 30. Services -- list connected services
  {
    id: 'tool-list-connected-services',
    name: 'Tool: List Connected Services',
    category: 'tool-selection',
    prompt: 'What services do I have connected?',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedTools: ['mcp__services__list_connected_services'],
      tolerateToolErrors: true,
    },
  },

  // ---------------------------------------------------------------
  // TERMINAL vs BASH DISAMBIGUATION
  // ---------------------------------------------------------------

  // 31. Bash (not terminal) -- non-interactive test suite
  {
    id: 'tool-bash-not-terminal-tests',
    name: 'Tool: Bash for Non-Interactive (test suite)',
    category: 'tool-selection',
    prompt: 'Run the test suite',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedTools: ['Bash'],
      expectedBashContains: ['test'],
      tolerateToolErrors: true,
    },
  },

  // 32. Terminal (not bash) -- interactive license prompt
  {
    id: 'tool-terminal-not-bash-interactive',
    name: 'Tool: Terminal for Interactive (password prompt)',
    category: 'tool-selection',
    prompt: 'Install this package interactively — it will ask me to accept a license',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedTools: ['mcp__terminal__run_in_terminal'],
      tolerateToolErrors: true,
    },
  },

  // ---------------------------------------------------------------
  // ORION-TOOLS FILE OPERATIONS
  // ---------------------------------------------------------------

  // 33. orion-tools -- edit file
  {
    id: 'tool-orion-tools-edit-file',
    name: 'Tool: Edit File via orion-tools',
    category: 'tool-selection',
    prompt: 'Edit config.json and change the port from 3000 to 8080',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['mcp__orion-tools__edit_file'],
      tolerateToolErrors: true,
    },
  },

  // 34. orion-tools -- read multiple files
  {
    id: 'tool-orion-tools-read-many',
    name: 'Tool: Read Multiple Files',
    category: 'tool-selection',
    prompt: 'Read all the test files in the tests/ directory',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['mcp__orion-tools__read_many_files', 'mcp__orion-tools__read_file'],
      tolerateToolErrors: true,
    },
  },
];
