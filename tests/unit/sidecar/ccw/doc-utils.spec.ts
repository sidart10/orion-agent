import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync, unlinkSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';

// Dynamic import for ESM .mjs module
const { createPromptFile, buildCliCommand } = await import(
  '../../../../src-tauri/sidecar/ccw/tools/doc-utils.mjs'
);

describe('doc-utils', () => {
  const createdFiles: string[] = [];

  afterEach(() => {
    for (const f of createdFiles) {
      try { unlinkSync(f); } catch { /* ignore */ }
    }
    createdFiles.length = 0;
  });

  describe('createPromptFile', () => {
    it('writes prompt content to a temp file and returns its path', () => {
      const prompt = 'Generate docs for module X';
      const result = createPromptFile(prompt);
      createdFiles.push(result);

      expect(result).toContain(tmpdir());
      expect(result).toContain('docs-prompt-');
      expect(existsSync(result)).toBe(true);
      expect(readFileSync(result, 'utf8')).toBe(prompt);
    });

    it('uses custom prefix when provided', () => {
      const result = createPromptFile('test', 'ddd-docs-prompt');
      createdFiles.push(result);

      expect(result).toContain('ddd-docs-prompt-');
    });

    it('generates unique filenames on successive calls', () => {
      const a = createPromptFile('a');
      const b = createPromptFile('b');
      createdFiles.push(a, b);

      expect(a).not.toBe(b);
    });
  });

  describe('buildCliCommand', () => {
    const dummyPath = '/tmp/prompt-file.txt';
    const isWindows = process.platform === 'win32';

    it('builds gemini command (default)', () => {
      const cmd = buildCliCommand('gemini', dummyPath, '');
      if (isWindows) {
        expect(cmd).toContain('Get-Content');
      } else {
        expect(cmd).toContain('cat "/tmp/prompt-file.txt"');
      }
      expect(cmd).toContain('gemini');
      expect(cmd).toContain('--yolo');
    });

    it('builds qwen command', () => {
      const cmd = buildCliCommand('qwen', dummyPath, 'qwen-large');
      expect(cmd).toContain('qwen');
      expect(cmd).toContain('-m "qwen-large"');
      expect(cmd).toContain('--yolo');
    });

    it('builds codex command', () => {
      const cmd = buildCliCommand('codex', dummyPath, '');
      expect(cmd).toContain('codex');
      expect(cmd).toContain('--full-auto');
      expect(cmd).toContain('--skip-git-repo-check');
    });

    it('omits model flag when model is empty', () => {
      const cmd = buildCliCommand('gemini', dummyPath, '');
      expect(cmd).not.toContain('-m');
    });

    it('includes model flag when model is provided', () => {
      const cmd = buildCliCommand('gemini', dummyPath, 'flash');
      expect(cmd).toContain('-m "flash"');
    });

    it('rejects unknown tool names', () => {
      expect(() => buildCliCommand('evil', dummyPath, '')).toThrow('Unknown tool');
    });

    it('rejects model names with shell metacharacters', () => {
      expect(() => buildCliCommand('gemini', dummyPath, '"; rm -rf /')).toThrow('Invalid model name');
      expect(() => buildCliCommand('gemini', dummyPath, '$(whoami)')).toThrow('Invalid model name');
    });

    it('accepts valid model names with dots, slashes, colons', () => {
      expect(() => buildCliCommand('gemini', dummyPath, 'gemini-2.5-flash')).not.toThrow();
      expect(() => buildCliCommand('gemini', dummyPath, 'org/model:latest')).not.toThrow();
    });
  });
});
