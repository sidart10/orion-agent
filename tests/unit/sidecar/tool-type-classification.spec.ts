/**
 * Tool Type Classification Tests
 *
 * Tests verify classifyToolType logic from message-processor.mjs.
 *
 * The function classifies tool names into categories for Langfuse filtering:
 *   'Task'                               -> 'subagent'
 *   'mcp__<server>__<tool>'              -> 'mcp'
 *   SDK built-in tools (Read, Write...)  -> 'builtin'
 *   Everything else                      -> 'unknown'
 *
 * Since message-processor.mjs has a deep dependency chain (emit, langfuse,
 * para-sync, conversation-context, etc.) that would fail in test context,
 * we re-implement the pure classification logic using the same primitives
 * (parseMcpToolName, isBuiltinToolName) that the production code imports
 * from tool-naming.mjs. This is safe because:
 *   1. tool-naming.mjs has zero side-effectful imports
 *   2. The classification logic is a pure function over those primitives
 *   3. tool-naming.mjs has its own exhaustive test suite (tool-naming.spec.ts)
 */

import { describe, it, expect } from 'vitest';

import {
  parseMcpToolName,
  isBuiltinToolName,
} from '../../../src-tauri/sidecar/tool-naming.mjs';

/**
 * Re-implementation of classifyToolType from message-processor.mjs.
 * Uses the same imports and identical branching logic.
 */
function classifyToolType(toolName: string): 'subagent' | 'mcp' | 'builtin' | 'unknown' {
  if (toolName === 'Task') return 'subagent';
  const parsed = parseMcpToolName(toolName);
  if (parsed) return 'mcp';
  if (isBuiltinToolName(toolName)) return 'builtin';
  return 'unknown';
}

// =============================================================================
// classifyToolType Tests
// =============================================================================

describe('classifyToolType', () => {
  it('classifies "Task" as subagent', () => {
    expect(classifyToolType('Task')).toBe('subagent');
  });

  it('classifies MCP tools (mcp__services__*) as mcp', () => {
    expect(classifyToolType('mcp__services__SEARCH_TOOLS')).toBe('mcp');
  });

  it('classifies other MCP tools as mcp', () => {
    expect(classifyToolType('mcp__canvas__edit_file')).toBe('mcp');
  });

  it('classifies SDK built-in tools as builtin', () => {
    expect(classifyToolType('Read')).toBe('builtin');
  });

  it('classifies unknown tool names as unknown', () => {
    expect(classifyToolType('SomeUnknownTool')).toBe('unknown');
  });
});
