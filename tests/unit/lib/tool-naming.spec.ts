/**
 * Frontend Tool Naming Utilities Tests
 *
 * Epic A4.2: Frontend Tool Naming
 *
 * Tests verify:
 * - TypeScript types compile correctly
 * - Behavior matches sidecar implementation
 * - Works with ActivityStream tool display
 * - Type guards work correctly
 */

import { describe, it, expect } from 'vitest';
import {
  parseToolName,
  isExternalTool,
  isBuiltinTool,
  formatToolNameForDisplay,
  getToolIconHint,
  BUILTIN_TOOLS,
  INTERNAL_SERVERS,
  type ParsedToolName,
  type BuiltinToolName,
  type ToolIconHint,
} from '@/lib/tool-naming';

// =============================================================================
// parseToolName Tests
// =============================================================================

describe('parseToolName', () => {
  describe('MCP format', () => {
    it('parses standard MCP tool name', () => {
      const result = parseToolName('mcp__slack__send_message');
      expect(result).toEqual({
        server: 'slack',
        tool: 'send_message',
        type: 'mcp',
      } satisfies ParsedToolName);
    });

    it('parses hyphenated server name', () => {
      const result = parseToolName('mcp__claude-code-docs__searchDocs');
      expect(result).toEqual({
        server: 'claude-code-docs',
        tool: 'searchDocs',
        type: 'mcp',
      } satisfies ParsedToolName);
    });

    it('handles mixed case', () => {
      const result = parseToolName('mcp__GitHub__createPR');
      expect(result?.server).toBe('GitHub');
      expect(result?.tool).toBe('createPR');
    });
  });

  describe('returns null for non-external tools', () => {
    it('returns null for built-in tools', () => {
      expect(parseToolName('Write')).toBeNull();
      expect(parseToolName('Bash')).toBeNull();
    });

    it('returns null for invalid formats', () => {
      expect(parseToolName('mcp_single')).toBeNull();
      expect(parseToolName('')).toBeNull();
    });
  });
});

// =============================================================================
// isExternalTool Tests
// =============================================================================

describe('isExternalTool', () => {
  it('returns true for MCP tools', () => {
    expect(isExternalTool('mcp__slack__send')).toBe(true);
    expect(isExternalTool('mcp__claude-code-docs__search')).toBe(true);
  });

  it('returns false for built-in tools', () => {
    expect(isExternalTool('Write')).toBe(false);
    expect(isExternalTool('Edit')).toBe(false);
  });

  it('returns false for invalid input', () => {
    expect(isExternalTool('')).toBe(false);
    expect(isExternalTool(null as unknown as string)).toBe(false);
  });
});

// =============================================================================
// isBuiltinTool Tests
// =============================================================================

describe('isBuiltinTool', () => {
  it('returns true for all built-in tools', () => {
    for (const tool of BUILTIN_TOOLS) {
      expect(isBuiltinTool(tool)).toBe(true);
    }
  });

  it('returns false for external tools', () => {
    expect(isBuiltinTool('mcp__slack__send')).toBe(false);
  });

  it('acts as type guard', () => {
    const toolName: string = 'Write';
    if (isBuiltinTool(toolName)) {
      // TypeScript should narrow this to BuiltinToolName
      const _typed: BuiltinToolName = toolName;
      expect(_typed).toBe('Write');
    }
  });
});

// =============================================================================
// formatToolNameForDisplay Tests
// =============================================================================

describe('formatToolNameForDisplay', () => {
  it('formats MCP tool for display', () => {
    expect(formatToolNameForDisplay('mcp__slack__send_message')).toBe(
      'Slack \u203A Send Message'
    );
  });

  it('formats hyphenated server name', () => {
    expect(formatToolNameForDisplay('mcp__claude-code-docs__search')).toBe(
      'Claude Code Docs \u203A Search'
    );
  });

  it('returns original for non-external tools', () => {
    expect(formatToolNameForDisplay('Write')).toBe('Write');
    expect(formatToolNameForDisplay('Bash')).toBe('Bash');
  });
});

// =============================================================================
// getToolIconHint Tests
// =============================================================================

describe('getToolIconHint', () => {
  it('returns correct icon for known servers', () => {
    expect(getToolIconHint('mcp__gmail__send')).toBe('mail' satisfies ToolIconHint);
    expect(getToolIconHint('mcp__slack__post')).toBe('message-square' satisfies ToolIconHint);
    expect(getToolIconHint('mcp__github__list')).toBe('github' satisfies ToolIconHint);
    expect(getToolIconHint('mcp__shadcn__add')).toBe('component' satisfies ToolIconHint);
  });

  it('returns tool for unknown servers', () => {
    expect(getToolIconHint('mcp__unknown__action')).toBe('tool');
  });

  it('returns tool for non-external tools', () => {
    expect(getToolIconHint('Write')).toBe('tool');
  });
});

// =============================================================================
// BUILTIN_TOOLS constant Tests
// =============================================================================

describe('BUILTIN_TOOLS', () => {
  it('is readonly array', () => {
    // TypeScript compile-time check - this should not compile if not readonly
    const _tools: readonly string[] = BUILTIN_TOOLS;
    expect(Array.isArray(_tools)).toBe(true);
  });

  it('includes core SDK tools', () => {
    expect(BUILTIN_TOOLS).toContain('Write');
    expect(BUILTIN_TOOLS).toContain('Edit');
    expect(BUILTIN_TOOLS).toContain('Read');
    expect(BUILTIN_TOOLS).toContain('Bash');
    expect(BUILTIN_TOOLS).toContain('Glob');
    expect(BUILTIN_TOOLS).toContain('Grep');
    expect(BUILTIN_TOOLS).toContain('Task');
    expect(BUILTIN_TOOLS).toContain('TodoWrite');
    expect(BUILTIN_TOOLS).toContain('AskUserQuestion');
    expect(BUILTIN_TOOLS).toContain('WebFetch');
    expect(BUILTIN_TOOLS).toContain('WebSearch');
  });

  it('includes MCP-related tools', () => {
    expect(BUILTIN_TOOLS).toContain('ListMcpResourcesTool');
    expect(BUILTIN_TOOLS).toContain('ReadMcpResourceTool');
    expect(BUILTIN_TOOLS).toContain('ToolSearch');
  });
});

// =============================================================================
// Type Tests (compile-time verification)
// =============================================================================

describe('TypeScript types', () => {
  it('ParsedToolName has correct shape', () => {
    const parsed: ParsedToolName = {
      server: 'test',
      tool: 'action',
      type: 'mcp',
    };
    expect(parsed.type).toBe('mcp');
  });

  it('ToolIconHint accepts valid values', () => {
    const icons: ToolIconHint[] = [
      'mail',
      'message-square',
      'calendar',
      'component',
      'book-open',
      'github',
      'folder',
      'database',
      'tool',
    ];
    expect(icons).toHaveLength(9);
  });

  it('BuiltinToolName type works with BUILTIN_TOOLS', () => {
    // This is a compile-time check
    const tool: BuiltinToolName = 'Write';
    expect(BUILTIN_TOOLS).toContain(tool);
  });
});

// =============================================================================
// Parity with Sidecar Implementation
// =============================================================================

describe('parity with sidecar implementation', () => {
  // These tests ensure frontend and sidecar implementations match

  const testCases = [
    // MCP format
    { input: 'mcp__slack__send_message', expectedServer: 'slack', expectedTool: 'send_message' },
    { input: 'mcp__claude-code-docs__search', expectedServer: 'claude-code-docs', expectedTool: 'search' },
    { input: 'mcp__github__list-issues', expectedServer: 'github', expectedTool: 'list-issues' },
  ];

  for (const { input, expectedServer, expectedTool } of testCases) {
    it(`parses "${input}" correctly`, () => {
      const result = parseToolName(input);
      expect(result?.server).toBe(expectedServer);
      expect(result?.tool).toBe(expectedTool);
    });
  }

  const nonExternalCases = [
    'Write',
    'Edit',
    'Read',
    'Bash',
    'mcp_invalid',
    'random_string',
    '',
  ];

  for (const input of nonExternalCases) {
    it(`returns null for "${input || '(empty string)'}"`, () => {
      expect(parseToolName(input)).toBeNull();
    });
  }
});

// =============================================================================
// INTERNAL_SERVERS Tests
// =============================================================================

describe('INTERNAL_SERVERS', () => {
  it('contains orion and canvas (cron-management and workbench removed in Phase 6)', () => {
    expect(INTERNAL_SERVERS.has('orion')).toBe(true);
    expect(INTERNAL_SERVERS.has('canvas')).toBe(true);
    expect(INTERNAL_SERVERS.has('cron-management')).toBe(false);
    expect(INTERNAL_SERVERS.has('workbench')).toBe(false);
  });

  it('does not contain external servers', () => {
    expect(INTERNAL_SERVERS.has('slack')).toBe(false);
    expect(INTERNAL_SERVERS.has('github')).toBe(false);
  });
});

// =============================================================================
// formatToolNameForDisplay - internal servers Tests
// =============================================================================

describe('formatToolNameForDisplay - internal servers', () => {
  it('strips prefix for orion tools', () => {
    expect(formatToolNameForDisplay('mcp__orion__knowledge_search')).toBe('Knowledge Search');
    expect(formatToolNameForDisplay('mcp__orion__select_project')).toBe('Select Project');
    expect(formatToolNameForDisplay('mcp__orion__user_profile')).toBe('User Profile');
  });

  it('strips prefix for canvas tools', () => {
    expect(formatToolNameForDisplay('mcp__canvas__open_file')).toBe('Open File');
    expect(formatToolNameForDisplay('mcp__canvas__close_canvas')).toBe('Close Canvas');
  });

  it('treats removed servers as external (shows prefix)', () => {
    expect(formatToolNameForDisplay('mcp__cron-management__manage_schedule')).toBe('Cron Management \u203A Manage Schedule');
    expect(formatToolNameForDisplay('mcp__workbench__local_workbench')).toBe('Workbench \u203A Local Workbench');
  });

  it('still shows server prefix for external tools', () => {
    expect(formatToolNameForDisplay('mcp__slack__send_message')).toBe('Slack \u203A Send Message');
    expect(formatToolNameForDisplay('mcp__github__list-issues')).toBe('Github \u203A List Issues');
  });
});

// =============================================================================
// getToolIconHint - internal servers Tests
// =============================================================================

describe('getToolIconHint - internal servers', () => {
  it('returns database for orion tools', () => {
    expect(getToolIconHint('mcp__orion__knowledge_search')).toBe('database');
  });

  it('returns component for canvas tools', () => {
    expect(getToolIconHint('mcp__canvas__open_file')).toBe('component');
  });

  it('returns default for removed cron server', () => {
    expect(getToolIconHint('mcp__cron-management__manage_schedule')).toBe('tool');
  });
});

