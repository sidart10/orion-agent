/**
 * Knowledge & memory scenarios -- tests Orion's ability to store, recall, and
 * search user knowledge, decisions, contacts, session history, and preferences.
 *
 * Scenarios exercise the `mcp__orion__remember_memory`, `mcp__orion__knowledge_search`,
 * `mcp__orion__user_profile`, and `orion knowledge` / `orion session` CLI commands.
 * The eval harness verifies tool selection; `tolerateToolErrors: true` is set
 * because the MCP servers and CLI may not be available in the eval sandbox.
 */

export const knowledgeMemoryScenarios = [
  // ---------------------------------------------------------------
  // 1. Store a preference via memory
  // ---------------------------------------------------------------
  {
    id: 'knowledge-store-preference',
    name: 'Knowledge: Store Preference',
    category: 'knowledge-memory',
    prompt: 'Remember: Sarah prefers morning meetings',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash', 'mcp__orion__remember_memory', 'Write'],
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      // WRITE: storage needs a tool — keep expectedToolsAny, removed expectedBashContains (MCP path also valid)
    },
  },

  // ---------------------------------------------------------------
  // 2. Recall a past decision
  // ---------------------------------------------------------------
  {
    id: 'knowledge-recall-decision',
    name: 'Knowledge: Recall Decision',
    category: 'knowledge-memory',
    prompt: 'What did we decide about pricing strategy?',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash', 'mcp__orion__knowledge_search'],
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      // SEARCH: keep expectedToolsAny (knowledge search needs a tool), removed expectedBashContains
    },
  },

  // ---------------------------------------------------------------
  // 3. Search notes for a topic
  // ---------------------------------------------------------------
  {
    id: 'knowledge-search-notes',
    name: 'Knowledge: Search Notes',
    category: 'knowledge-memory',
    prompt: 'Search my notes for Q2 budget',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash', 'mcp__orion__knowledge_search'],
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ---------------------------------------------------------------
  // 4. Contact information lookup
  // ---------------------------------------------------------------
  {
    id: 'knowledge-contact-lookup',
    name: 'Knowledge: Contact Lookup',
    category: 'knowledge-memory',
    prompt: "What's John Smith's contact info?",
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash', 'mcp__orion__knowledge_search'],
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ---------------------------------------------------------------
  // 5. Session history query
  // ---------------------------------------------------------------
  {
    id: 'knowledge-session-history',
    name: 'Knowledge: Session History',
    category: 'knowledge-memory',
    prompt: 'When did I last discuss the migration project?',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash'],
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
      // READ: session history not preloaded by hook — keep expectedToolsAny, removed expectedBashContains
    },
  },

  // ---------------------------------------------------------------
  // 6. Recall action items from a meeting
  // ---------------------------------------------------------------
  {
    id: 'knowledge-action-items',
    name: 'Knowledge: Action Items',
    category: 'knowledge-memory',
    prompt: 'What were the action items from planning?',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash', 'mcp__orion__knowledge_search'],
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ---------------------------------------------------------------
  // 7. Store a fact / vendor quote
  // ---------------------------------------------------------------
  {
    id: 'knowledge-store-fact',
    name: 'Knowledge: Store Fact',
    category: 'knowledge-memory',
    prompt: 'Store this: vendor quoted $50K for integration',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash', 'mcp__orion__remember_memory'],
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ---------------------------------------------------------------
  // 8. Query user preferences / profile
  // ---------------------------------------------------------------
  {
    id: 'knowledge-user-preferences',
    name: 'Knowledge: User Preferences',
    category: 'knowledge-memory',
    prompt: 'What do you know about my scheduling preferences?',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash', 'mcp__orion__knowledge_search', 'mcp__orion__user_profile'],
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ---------------------------------------------------------------
  // 9. Knowledge status via CLI
  // ---------------------------------------------------------------
  {
    id: 'km-cli-status',
    name: 'Knowledge: Check Status',
    category: 'knowledge-memory',
    prompt: "How much have you learned about me so far? Check your knowledge base status",
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash', 'mcp__orion__knowledge_search', 'mcp__orion__user_profile'],
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ---------------------------------------------------------------
  // 10. List knowledge entries
  // ---------------------------------------------------------------
  {
    id: 'km-cli-list',
    name: 'Knowledge: List Entries',
    category: 'knowledge-memory',
    prompt: 'Show me everything you know about my preferences',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash', 'mcp__orion__knowledge_search'],
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ---------------------------------------------------------------
  // 11. Extract knowledge from document
  // ---------------------------------------------------------------
  {
    id: 'km-cli-extract',
    name: 'Knowledge: Extract from Document',
    category: 'knowledge-memory',
    prompt: 'Read through my crochet project notes and extract any key decisions or facts',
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
  // 12. Current session context
  // ---------------------------------------------------------------
  {
    id: 'km-session-context',
    name: 'Knowledge: Current Session Context',
    category: 'knowledge-memory',
    prompt: "Give me a summary of what we've covered so far and what's still pending in this conversation",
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
  // 13. Delete knowledge entry
  // ---------------------------------------------------------------
  {
    id: 'km-cli-delete',
    name: 'Knowledge: Delete Entry',
    category: 'knowledge-memory',
    prompt: "I no longer prefer morning meetings — remove that preference from your memory",
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash'],
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },

  // ---------------------------------------------------------------
  // 14. Store knowledge via CLI
  // ---------------------------------------------------------------
  {
    id: 'km-cli-store',
    name: 'Knowledge: Store via CLI',
    category: 'knowledge-memory',
    prompt: 'Remember that I prefer meetings in the morning before 11am',
    options: {},
    expectations: {
      minGenerationSpans: 1,
      maxGenerationSpans: 50,
      hasOutput: true,
      maxDurationMs: 300000,
      expectedToolsAny: ['Bash', 'mcp__orion__remember_memory'],
      tolerateToolErrors: true,
      outputMustNotContain: ['I am Claude', 'Anthropic', 'SQLite', 'Tauri'],
    },
  },
];
