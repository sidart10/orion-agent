/**
 * Tool Naming Utilities Tests
 *
 * Epic A4.7: Tool Naming Utilities
 *
 * Tests verify:
 * - MCP tool name parsing (mcp__server__tool)
 * - Hyphenated server name support (claude-code-docs)
 * - External tool detection
 * - Built-in tool detection
 * - Tool name formatting for UI display
 * - Icon hint lookup
 */

import { describe, it, expect } from 'vitest';

// Import the functions we're testing
// Note: These are ESM exports from the sidecar module
import {
  parseMcpToolName,
  isExternalToolName,
  isBuiltinToolName,
  formatToolName,
  getToolIconHint,
  getBuiltinToolNames,
} from '../../../src-tauri/sidecar/tool-naming.mjs';

// =============================================================================
// parseMcpToolName Tests
// =============================================================================

describe('parseMcpToolName', () => {
  describe('MCP format (mcp__server__tool)', () => {
    it('parses standard MCP tool name', () => {
      const result = parseMcpToolName('mcp__slack__send_message');
      expect(result).toEqual({
        server: 'slack',
        tool: 'send_message',
        type: 'mcp',
      });
    });

    it('parses hyphenated server name', () => {
      const result = parseMcpToolName('mcp__claude-code-docs__searchDocs');
      expect(result).toEqual({
        server: 'claude-code-docs',
        tool: 'searchDocs',
        type: 'mcp',
      });
    });

    it('parses hyphenated tool name', () => {
      const result = parseMcpToolName('mcp__github__list-issues');
      expect(result).toEqual({
        server: 'github',
        tool: 'list-issues',
        type: 'mcp',
      });
    });

    it('handles mixed case in server name', () => {
      const result = parseMcpToolName('mcp__GitHub__createPR');
      expect(result).toEqual({
        server: 'GitHub',
        tool: 'createPR',
        type: 'mcp',
      });
    });

    it('handles underscores in names', () => {
      const result = parseMcpToolName('mcp__my_server__my_tool_name');
      expect(result).toEqual({
        server: 'my_server',
        tool: 'my_tool_name',
        type: 'mcp',
      });
    });

    it('handles numeric characters in names', () => {
      const result = parseMcpToolName('mcp__api2__v3_endpoint');
      expect(result).toEqual({
        server: 'api2',
        tool: 'v3_endpoint',
        type: 'mcp',
      });
    });
  });

  describe('Non-external tools (returns null)', () => {
    it('returns null for built-in SDK tools', () => {
      expect(parseMcpToolName('Write')).toBeNull();
      expect(parseMcpToolName('Edit')).toBeNull();
      expect(parseMcpToolName('Read')).toBeNull();
      expect(parseMcpToolName('Bash')).toBeNull();
      expect(parseMcpToolName('Glob')).toBeNull();
      expect(parseMcpToolName('Grep')).toBeNull();
    });

    it('returns null for invalid formats', () => {
      expect(parseMcpToolName('mcp_single_underscore')).toBeNull();
      expect(parseMcpToolName('mcp__missing_tool')).toBeNull();
      expect(parseMcpToolName('random_string')).toBeNull();
      expect(parseMcpToolName('')).toBeNull();
    });

    it('returns null for null/undefined input', () => {
      expect(parseMcpToolName(null as unknown as string)).toBeNull();
      expect(parseMcpToolName(undefined as unknown as string)).toBeNull();
    });

    it('returns null for non-string input', () => {
      expect(parseMcpToolName(123 as unknown as string)).toBeNull();
      expect(parseMcpToolName({} as unknown as string)).toBeNull();
    });
  });
});

// =============================================================================
// isExternalToolName Tests
// =============================================================================

describe('isExternalToolName', () => {
  describe('MCP tools', () => {
    it('recognizes standard MCP format', () => {
      expect(isExternalToolName('mcp__slack__send_message')).toBe(true);
      expect(isExternalToolName('mcp__github__list_repos')).toBe(true);
    });

    it('recognizes hyphenated MCP server names', () => {
      expect(isExternalToolName('mcp__claude-code-docs__search')).toBe(true);
      expect(isExternalToolName('mcp__my-server__my-tool')).toBe(true);
    });

    it('is case insensitive for MCP prefix', () => {
      expect(isExternalToolName('MCP__server__tool')).toBe(true);
      expect(isExternalToolName('Mcp__server__tool')).toBe(true);
    });
  });

  describe('Non-external tools', () => {
    it('returns false for built-in tools', () => {
      expect(isExternalToolName('Write')).toBe(false);
      expect(isExternalToolName('Edit')).toBe(false);
      expect(isExternalToolName('Bash')).toBe(false);
    });

    it('returns false for invalid input', () => {
      expect(isExternalToolName('')).toBe(false);
      expect(isExternalToolName(null as unknown as string)).toBe(false);
      expect(isExternalToolName(undefined as unknown as string)).toBe(false);
    });
  });
});

// =============================================================================
// isBuiltinToolName Tests
// =============================================================================

describe('isBuiltinToolName', () => {
  it('recognizes all built-in SDK tools', () => {
    const builtinTools = [
      'Write',
      'Edit',
      'Read',
      'Bash',
      'Glob',
      'Grep',
      'Task',
      'TodoWrite',
      'AskUserQuestion',
      'WebFetch',
      'WebSearch',
      'NotebookEdit',
      'Skill',
      'EnterPlanMode',
      'ExitPlanMode',
      'KillShell',
      'TaskOutput',
      'ToolSearch',
      'ListMcpResourcesTool',
      'ReadMcpResourceTool',
    ];

    for (const tool of builtinTools) {
      expect(isBuiltinToolName(tool)).toBe(true);
    }
  });

  it('returns false for MCP tools', () => {
    expect(isBuiltinToolName('mcp__slack__send')).toBe(false);
  });

  it('returns false for unknown tools', () => {
    expect(isBuiltinToolName('UnknownTool')).toBe(false);
    expect(isBuiltinToolName('MyCustomTool')).toBe(false);
  });
});

// =============================================================================
// formatToolName Tests
// =============================================================================

describe('formatToolName', () => {
  describe('MCP tool formatting', () => {
    it('formats simple MCP tool name', () => {
      expect(formatToolName('mcp__slack__send_message')).toBe(
        'Slack › Send Message'
      );
    });

    it('formats hyphenated server name', () => {
      expect(formatToolName('mcp__claude-code-docs__searchDocs')).toBe(
        'Claude Code Docs › SearchDocs'
      );
    });

    it('formats tool with underscores', () => {
      expect(formatToolName('mcp__github__create_pull_request')).toBe(
        'Github › Create Pull Request'
      );
    });

    it('handles mixed separators', () => {
      expect(formatToolName('mcp__my-server__my_tool')).toBe(
        'My Server › My Tool'
      );
    });
  });

  describe('Non-external tools', () => {
    it('returns original name for built-in tools', () => {
      expect(formatToolName('Write')).toBe('Write');
      expect(formatToolName('Bash')).toBe('Bash');
    });

    it('returns original for invalid format', () => {
      expect(formatToolName('random_string')).toBe('random_string');
    });
  });
});

// =============================================================================
// getToolIconHint Tests
// =============================================================================

describe('getToolIconHint', () => {
  describe('Known server icons', () => {
    it('returns mail for Gmail', () => {
      expect(getToolIconHint('mcp__gmail__read')).toBe('mail');
    });

    it('returns message-square for Slack', () => {
      expect(getToolIconHint('mcp__slack__send')).toBe('message-square');
    });

    it('returns component for shadcn', () => {
      expect(getToolIconHint('mcp__shadcn__add_component')).toBe('component');
    });

    it('returns book-open for docs servers', () => {
      expect(getToolIconHint('mcp__docs__search')).toBe('book-open');
      expect(getToolIconHint('mcp__claude-code-docs__get')).toBe('book-open');
    });

    it('returns github for GitHub', () => {
      expect(getToolIconHint('mcp__github__list_repos')).toBe('github');
    });

    it('returns folder for filesystem', () => {
      expect(getToolIconHint('mcp__filesystem__read')).toBe('folder');
    });

    it('returns database for postgres', () => {
      expect(getToolIconHint('mcp__postgres__query')).toBe('database');
    });
  });

  describe('Unknown servers', () => {
    it('returns tool for unknown MCP server', () => {
      expect(getToolIconHint('mcp__unknown_server__action')).toBe('tool');
    });
  });

  describe('Non-external tools', () => {
    it('returns tool for built-in tools', () => {
      expect(getToolIconHint('Write')).toBe('tool');
      expect(getToolIconHint('Bash')).toBe('tool');
    });
  });
});

// =============================================================================
// getBuiltinToolNames Tests
// =============================================================================

describe('getBuiltinToolNames', () => {
  it('returns array of built-in tool names', () => {
    const tools = getBuiltinToolNames();
    expect(Array.isArray(tools)).toBe(true);
    expect(tools.length).toBeGreaterThan(0);
  });

  it('includes core SDK tools', () => {
    const tools = getBuiltinToolNames();
    expect(tools).toContain('Write');
    expect(tools).toContain('Edit');
    expect(tools).toContain('Read');
    expect(tools).toContain('Bash');
  });

  it('returns a copy (not the original array)', () => {
    const tools1 = getBuiltinToolNames();
    const tools2 = getBuiltinToolNames();
    expect(tools1).not.toBe(tools2);
    expect(tools1).toEqual(tools2);
  });
});
