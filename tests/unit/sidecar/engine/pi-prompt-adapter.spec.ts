/**
 * Pi Prompt Adapter Tests
 *
 * Tests adaptPromptForPi() which strips Claude-specific patterns
 * from system prompts for non-Claude models.
 */

import { describe, it, expect } from 'vitest';

import { adaptPromptForPi } from '../../../../src-tauri/sidecar/engine/pi-prompt-adapter.mjs';

describe('pi-prompt-adapter', () => {

  // ===========================================================================
  // Input type handling
  // ===========================================================================

  describe('input types', () => {
    it('returns empty string for undefined', () => {
      expect(adaptPromptForPi(undefined)).toBe('');
    });

    it('returns empty string for null', () => {
      expect(adaptPromptForPi(null as unknown as undefined)).toBe('');
    });

    it('handles plain string input', () => {
      const result = adaptPromptForPi('You are a helpful assistant.');
      expect(result).toBe('You are a helpful assistant.');
    });

    it('extracts append from preset object', () => {
      const prompt = {
        type: 'preset',
        preset: 'claude_code',
        append: 'You are Orion Butler.',
      };
      const result = adaptPromptForPi(prompt);
      expect(result).toBe('You are Orion Butler.');
    });

    it('returns empty string for preset object with no append', () => {
      const prompt = {
        type: 'preset',
        preset: 'claude_code',
      };
      const result = adaptPromptForPi(prompt);
      expect(result).toBe('');
    });

    it('returns empty string for non-string non-object', () => {
      expect(adaptPromptForPi(42 as unknown as string)).toBe('');
    });
  });

  // ===========================================================================
  // MCP tool name stripping
  // ===========================================================================

  describe('MCP tool names', () => {
    it('strips mcp__orion__recall', () => {
      const input = 'Use mcp__orion__recall to search memory.';
      const result = adaptPromptForPi(input);
      expect(result).not.toContain('mcp__orion__recall');
    });

    it('strips mcp__services__ tool references', () => {
      const input = 'Call mcp__services__SEARCH_TOOLS for web search.';
      const result = adaptPromptForPi(input);
      expect(result).not.toContain('mcp__services__SEARCH_TOOLS');
    });

    it('strips mcp__canvas__set_widget', () => {
      const input = 'Use mcp__canvas__set_widget to display images.';
      const result = adaptPromptForPi(input);
      expect(result).not.toContain('mcp__canvas__set_widget');
    });

    it('strips multiple MCP references in one line', () => {
      const input = 'Use mcp__orion__recall or mcp__orion__remember for memory.';
      const result = adaptPromptForPi(input);
      expect(result).not.toContain('mcp__orion__');
    });
  });

  // ===========================================================================
  // Claude Code-specific instruction stripping
  // ===========================================================================

  describe('Claude Code-specific instructions', () => {
    it('strips lines mentioning Claude Code', () => {
      const input = 'You are helpful.\nClaude Code provides file editing tools.\nBe concise.';
      const result = adaptPromptForPi(input);
      expect(result).not.toContain('Claude Code');
      expect(result).toContain('You are helpful.');
      expect(result).toContain('Be concise.');
    });

    it('strips lines mentioning Agent SDK', () => {
      const input = 'Line 1\nThe Agent SDK provides query tools.\nLine 3';
      const result = adaptPromptForPi(input);
      expect(result).not.toContain('Agent SDK');
    });

    it('strips lines mentioning CLAUDE_CONFIG_DIR', () => {
      const input = 'Config is at CLAUDE_CONFIG_DIR/agents/\nGeneral instructions here.';
      const result = adaptPromptForPi(input);
      expect(result).not.toContain('CLAUDE_CONFIG_DIR');
    });
  });

  // ===========================================================================
  // Hook-specific instruction stripping
  // ===========================================================================

  describe('hook-specific instructions', () => {
    it('strips lines mentioning settingSources', () => {
      const input = 'settingSources: [\'user\', \'project\']\nBe helpful.';
      const result = adaptPromptForPi(input);
      expect(result).not.toContain('settingSources');
      expect(result).toContain('Be helpful.');
    });

    it('strips lines mentioning PreToolUse', () => {
      const input = 'The PreToolUse hook validates tool calls.\nRespond concisely.';
      const result = adaptPromptForPi(input);
      expect(result).not.toContain('PreToolUse');
    });
  });

  // ===========================================================================
  // Tool reference stripping
  // ===========================================================================

  describe('tool references', () => {
    it('strips "the Read tool" reference', () => {
      const input = 'Use the Read tool to access files.';
      const result = adaptPromptForPi(input);
      expect(result).not.toContain('the Read tool');
    });

    it('strips "the Bash tool" reference', () => {
      const input = 'The Bash tool can execute commands.';
      const result = adaptPromptForPi(input);
      expect(result).not.toContain('the Bash tool');
    });

    it('does not strip "Read" as an English word', () => {
      const input = 'Read the documentation carefully.';
      const result = adaptPromptForPi(input);
      expect(result).toContain('Read the documentation carefully.');
    });
  });

  // ===========================================================================
  // Whitespace cleanup
  // ===========================================================================

  describe('whitespace cleanup', () => {
    it('collapses multiple blank lines', () => {
      const input = 'Line 1\n\n\n\n\nLine 2';
      const result = adaptPromptForPi(input);
      expect(result).toBe('Line 1\n\nLine 2');
    });

    it('trims leading and trailing whitespace', () => {
      const input = '  \n  Hello world  \n  ';
      const result = adaptPromptForPi(input);
      expect(result).toBe('Hello world');
    });
  });

  // ===========================================================================
  // Preservation of general content
  // ===========================================================================

  describe('preserves general content', () => {
    it('preserves personality instructions', () => {
      const input = 'You are Orion Butler, a proactive AI assistant. Execute tasks, do not just suggest.';
      const result = adaptPromptForPi(input);
      expect(result).toBe(input);
    });

    it('preserves PARA context', () => {
      const input = 'The user\'s project "My App" is located at ~/Orion/vaults/abc/Projects/my-app/';
      const result = adaptPromptForPi(input);
      expect(result).toContain('My App');
      expect(result).toContain('my-app');
    });

    it('preserves behavioral guidelines', () => {
      const input = 'Always respond in a concise manner. Be direct and helpful.';
      const result = adaptPromptForPi(input);
      expect(result).toBe(input);
    });
  });
});
