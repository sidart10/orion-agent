/**
 * MCP Danger Detection Tests — REAL MODULE (P4.3, PLAN-mcp-dual-engine-alignment)
 *
 * Epic A4.6 origin; rewritten 2026-06-12 to import the REAL
 * `getMcpToolDangerLevel` / `getDangerLevel` from
 * `src-tauri/sidecar/permissions/danger.mjs` and the REAL constants from
 * `config/constants.mjs` (the old local 3-entry SAFE list was stale — the real
 * safe list IS `BAKED_IN_TRUSTED_SERVERS`, which includes 'orion').
 *
 * Verifies:
 * - Baked-in (safe) MCP servers return 'low' danger
 * - Dangerous tool patterns return 'high' danger
 * - Unknown MCP tools default to 'medium' danger
 * - Non-MCP tools return null (pass through to built-in logic)
 * - P3.2 (G19): externally-defined name collisions do NOT inherit the
 *   baked-in 'low' classification
 * - getDangerLevel integration (MCP-first, then built-in tool patterns)
 */

import { describe, it, expect } from 'vitest';

import {
  getMcpToolDangerLevel,
  getDangerLevel,
} from '../../../src-tauri/sidecar/permissions/danger.mjs';
import {
  BAKED_IN_TRUSTED_SERVERS,
  MCP_DANGEROUS_PATTERNS,
} from '../../../src-tauri/sidecar/config/constants.mjs';

describe('getMcpToolDangerLevel (real module)', () => {
  describe('safe (baked-in) MCP servers', () => {
    it('returns low for shadcn server', () => {
      expect(getMcpToolDangerLevel('mcp__shadcn__add_component')).toBe('low');
      expect(getMcpToolDangerLevel('mcp__shadcn__list')).toBe('low');
    });

    it('returns low for docs server', () => {
      expect(getMcpToolDangerLevel('mcp__docs__search')).toBe('low');
      expect(getMcpToolDangerLevel('mcp__docs__get_page')).toBe('low');
    });

    it('returns low for claude-code-docs server', () => {
      expect(getMcpToolDangerLevel('mcp__claude-code-docs__search')).toBe('low');
      expect(getMcpToolDangerLevel('mcp__claude-code-docs__get')).toBe('low');
    });

    it("returns low for the orion server (renamed from the stale 'para')", () => {
      expect(getMcpToolDangerLevel('mcp__orion__knowledge_search')).toBe('low');
    });

    it("does NOT treat the stale 'para' name as safe", () => {
      // 'para' was renamed to 'orion' — a tool with a dangerous verb on a
      // server named 'para' classifies like any unknown external server.
      expect(getMcpToolDangerLevel('mcp__para__delete_task')).toBe('high');
      expect(getMcpToolDangerLevel('mcp__para__list_tasks')).toBe('medium');
    });

    it('classifies low regardless of tool name for safe servers', () => {
      // Even "dangerous" sounding tools from safe servers are low
      expect(getMcpToolDangerLevel('mcp__shadcn__delete_component')).toBe('low');
      expect(getMcpToolDangerLevel('mcp__docs__execute')).toBe('low');
    });
  });

  describe('P3.2 (G19) — externally-defined name collisions are de-trusted', () => {
    it("an external server named 'docs' does NOT inherit the baked-in 'low'", () => {
      const external = new Set(['docs']);
      // Neutral tool name → falls through to the medium default
      expect(getMcpToolDangerLevel('mcp__docs__search', undefined, external)).toBe('medium');
      // Dangerous verb → high, like any external server
      expect(getMcpToolDangerLevel('mcp__docs__delete_page', undefined, external)).toBe('high');
    });

    it('non-colliding external names leave the baked-in classification intact', () => {
      const external = new Set(['some-external']);
      expect(getMcpToolDangerLevel('mcp__docs__search', undefined, external)).toBe('low');
      expect(getMcpToolDangerLevel('mcp__orion__write_memory', undefined, external)).toBe('low');
    });
  });

  describe('dangerous tool patterns', () => {
    it('returns high for delete operations', () => {
      expect(getMcpToolDangerLevel('mcp__github__delete_repo')).toBe('high');
      expect(getMcpToolDangerLevel('mcp__slack__delete_message')).toBe('high');
    });

    it('returns high for remove operations', () => {
      expect(getMcpToolDangerLevel('mcp__filesystem__remove_file')).toBe('high');
      expect(getMcpToolDangerLevel('mcp__github__remove_collaborator')).toBe('high');
    });

    it('returns high for send operations', () => {
      expect(getMcpToolDangerLevel('mcp__email__send_email')).toBe('high');
      expect(getMcpToolDangerLevel('mcp__slack__send_message')).toBe('high');
    });

    it('returns high for create operations', () => {
      expect(getMcpToolDangerLevel('mcp__github__create_issue')).toBe('high');
      expect(getMcpToolDangerLevel('mcp__calendar__create_event')).toBe('high');
    });

    it('returns high for update operations', () => {
      expect(getMcpToolDangerLevel('mcp__github__update_pr')).toBe('high');
      expect(getMcpToolDangerLevel('mcp__database__update_record')).toBe('high');
    });

    it('returns high for modify operations', () => {
      expect(getMcpToolDangerLevel('mcp__filesystem__modify_file')).toBe('high');
    });

    it('returns high for write operations', () => {
      expect(getMcpToolDangerLevel('mcp__filesystem__write_file')).toBe('high');
    });

    it('returns high for execute operations', () => {
      expect(getMcpToolDangerLevel('mcp__database__execute_query')).toBe('high');
    });

    it('is case insensitive for dangerous patterns', () => {
      expect(getMcpToolDangerLevel('mcp__api__DELETE_item')).toBe('high');
      expect(getMcpToolDangerLevel('mcp__api__Send_Email')).toBe('high');
      expect(getMcpToolDangerLevel('mcp__api__CREATE_record')).toBe('high');
    });
  });

  describe('medium danger (default for unknown tools)', () => {
    it('returns medium for read operations', () => {
      expect(getMcpToolDangerLevel('mcp__github__list_repos')).toBe('medium');
      expect(getMcpToolDangerLevel('mcp__github__get_pr')).toBe('medium');
    });

    it('returns medium for search operations', () => {
      expect(getMcpToolDangerLevel('mcp__github__search_issues')).toBe('medium');
    });

    it('returns medium for list operations', () => {
      expect(getMcpToolDangerLevel('mcp__slack__list_channels')).toBe('medium');
    });

    it('returns medium for query operations (without execute)', () => {
      expect(getMcpToolDangerLevel('mcp__database__query')).toBe('medium');
    });

    it('returns medium for unknown patterns', () => {
      expect(getMcpToolDangerLevel('mcp__custom__do_something')).toBe('medium');
      expect(getMcpToolDangerLevel('mcp__api__process_data')).toBe('medium');
    });
  });

  describe('non-MCP tools (returns null)', () => {
    it('returns null for built-in SDK tools', () => {
      expect(getMcpToolDangerLevel('Write')).toBeNull();
      expect(getMcpToolDangerLevel('Edit')).toBeNull();
      expect(getMcpToolDangerLevel('Bash')).toBeNull();
      expect(getMcpToolDangerLevel('Read')).toBeNull();
    });

    it('handles external MCP tools with danger level logic', () => {
      // MCP tools with "send" in the tool name are high danger
      expect(getMcpToolDangerLevel('mcp__gmail__send_email')).toBe('high');
      // A read-only MCP tool would be medium (not a safe server)
      expect(getMcpToolDangerLevel('mcp__gmail__list_messages')).toBe('medium');
    });

    it('returns null for invalid tool names', () => {
      expect(getMcpToolDangerLevel('random_string')).toBeNull();
      expect(getMcpToolDangerLevel('')).toBeNull();
    });
  });

  describe('hyphenated server names', () => {
    it('handles hyphenated server names correctly', () => {
      // Safe server with hyphen
      expect(getMcpToolDangerLevel('mcp__claude-code-docs__search')).toBe('low');

      // Unsafe server with hyphen
      expect(getMcpToolDangerLevel('mcp__my-custom-api__delete_item')).toBe('high');
      expect(getMcpToolDangerLevel('mcp__my-custom-api__list_items')).toBe('medium');
    });
  });
});

describe('getDangerLevel integration with MCP tools (real module)', () => {
  it('checks MCP tools before built-in tools', () => {
    // MCP tool should use MCP logic, not fall through
    expect(getDangerLevel('mcp__shadcn__list')).toBe('low');
    expect(getDangerLevel('mcp__github__send_email')).toBe('high');
  });

  it('threads externallyDefinedServers through to MCP classification (P3.2)', () => {
    expect(getDangerLevel('mcp__docs__search', undefined, new Set(['docs']))).toBe('medium');
    expect(getDangerLevel('mcp__docs__search', undefined, null)).toBe('low');
  });

  it('falls through to built-in logic for non-MCP tools', () => {
    expect(getDangerLevel('Bash', { command: 'rm -rf /' })).toBe('high');
    expect(getDangerLevel('Bash', { command: 'git push' })).toBe('medium');
    expect(getDangerLevel('Bash', { command: 'ls' })).toBe('low');
    expect(getDangerLevel('Read')).toBe('low');
    expect(getDangerLevel('Write', { file_path: '/tmp/note.md' })).toBe('medium');
  });

  it('flags sensitive write targets as high', () => {
    expect(getDangerLevel('Write', { file_path: '/repo/.env' })).toBe('high');
    expect(getDangerLevel('Edit', { file_path: '/home/u/.ssh/config' })).toBe('high');
  });
});

describe('safe-server list constant (real)', () => {
  it('the safe list IS BAKED_IN_TRUSTED_SERVERS and includes orion', () => {
    expect(BAKED_IN_TRUSTED_SERVERS).toContain('shadcn');
    expect(BAKED_IN_TRUSTED_SERVERS).toContain('docs');
    expect(BAKED_IN_TRUSTED_SERVERS).toContain('claude-code-docs');
    expect(BAKED_IN_TRUSTED_SERVERS).toContain('orion');
    expect(BAKED_IN_TRUSTED_SERVERS).not.toContain('para');
  });

  it('has exactly the expected servers', () => {
    expect(BAKED_IN_TRUSTED_SERVERS).toHaveLength(4);
  });
});

describe('MCP_DANGEROUS_PATTERNS constant (real)', () => {
  it('includes expected dangerous patterns', () => {
    const patternStrings = MCP_DANGEROUS_PATTERNS.map((p: RegExp) => p.source);
    expect(patternStrings).toContain('delete');
    expect(patternStrings).toContain('remove');
    expect(patternStrings).toContain('send');
    expect(patternStrings).toContain('create');
    expect(patternStrings).toContain('update');
    expect(patternStrings).toContain('modify');
    expect(patternStrings).toContain('write');
    expect(patternStrings).toContain('execute');
  });

  it('all patterns are case insensitive', () => {
    for (const pattern of MCP_DANGEROUS_PATTERNS) {
      expect(pattern.flags).toContain('i');
    }
  });
});
