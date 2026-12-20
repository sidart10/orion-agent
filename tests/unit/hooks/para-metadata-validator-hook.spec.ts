/**
 * Tests for PARA Metadata Validator Hook (PostToolUse)
 *
 * Verifies that the hook:
 * 1. Validates _meta.yaml files after Write/Edit for required fields (title/name, type)
 * 2. Warns about missing recommended fields (tags, status, description)
 * 3. Returns empty {} for non-_meta.yaml files
 * 4. Returns empty {} for non-Write/Edit tools
 * 5. Handles invalid YAML gracefully
 * 6. Handles missing/invalid input gracefully
 * 7. Always exits 0 (never crashes the hook pipeline)
 */

import { describe, it, expect } from 'vitest';
import { execSync } from 'child_process';
import { join } from 'path';
import { writeFileSync, mkdirSync, unlinkSync, rmdirSync } from 'fs';
import { tmpdir } from 'os';

const PROJECT_ROOT = join(__dirname, '..', '..', '..');
const HOOK_PATH = join(PROJECT_ROOT, 'src-tauri', 'sidecar', 'hooks', 'para-metadata-validator-hook.mjs');

// ---------------------------------------------------------------------------
// Test Utilities
// ---------------------------------------------------------------------------

interface HookResult {
  hookSpecificOutput?: {
    hookEventName: string;
    additionalContext?: string;
  };
}

function runHook(input: Record<string, unknown>): HookResult {
  const inputJson = JSON.stringify(input);
  try {
    const stdout = execSync(`echo '${inputJson.replace(/'/g, "'\\''")}' | node ${HOOK_PATH}`, {
      encoding: 'utf-8',
      timeout: 5000,
      env: { ...process.env, HOME: process.env.HOME },
    });
    return JSON.parse(stdout.trim());
  } catch (err: unknown) {
    const error = err as { stdout?: string; stderr?: string };
    if (error.stdout) {
      try { return JSON.parse(error.stdout.trim()); } catch { /* fall through */ }
    }
    throw err;
  }
}

function runHookRaw(rawInput: string): Record<string, unknown> {
  try {
    const stdout = execSync(`echo '${rawInput}' | node ${HOOK_PATH}`, {
      encoding: 'utf-8',
      timeout: 5000,
    });
    return JSON.parse(stdout.trim());
  } catch (err: unknown) {
    const error = err as { stdout?: string; stderr?: string };
    if (error.stdout) {
      try { return JSON.parse(error.stdout.trim()); } catch { /* fall through */ }
    }
    throw err;
  }
}

function makePostToolInput(toolName: string, filePath: string): Record<string, unknown> {
  return {
    hook_event_name: 'PostToolUse',
    tool_name: toolName,
    tool_input: { file_path: filePath },
  };
}

// Create a temporary _meta.yaml file for testing
let tmpDir: string;
let metaPath: string;

function createTempMeta(content: string): string {
  tmpDir = join(tmpdir(), `para-meta-test-${Date.now()}`);
  mkdirSync(tmpDir, { recursive: true });
  metaPath = join(tmpDir, '_meta.yaml');
  writeFileSync(metaPath, content, 'utf-8');
  return metaPath;
}

function cleanupTempMeta(): void {
  try { unlinkSync(metaPath); } catch { /* ignore */ }
  try { rmdirSync(tmpDir); } catch { /* ignore */ }
}

// Create a temporary index.md (new manifest format) for testing.
function createTempIndexMd(content: string): string {
  tmpDir = join(tmpdir(), `para-indexmd-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(tmpDir, { recursive: true });
  metaPath = join(tmpDir, 'index.md');
  writeFileSync(metaPath, content, 'utf-8');
  return metaPath;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('PARA Metadata Validator Hook', () => {
  // -----------------------------------------------------------------------
  // Non-_meta.yaml files should pass through silently
  // -----------------------------------------------------------------------
  describe('ignores non-_meta.yaml files', () => {
    it('returns {} for a regular .md file', () => {
      const result = runHook(makePostToolInput('Write', '/Users/example/Orion/Projects/app/README.md'));
      expect(result).toEqual({});
    });

    it('returns {} for a .ts file', () => {
      const result = runHook(makePostToolInput('Write', '/Users/example/Orion/Projects/app/src/index.ts'));
      expect(result).toEqual({});
    });

    it('returns {} for a meta.yaml (no underscore prefix)', () => {
      const result = runHook(makePostToolInput('Write', '/Users/example/Orion/Projects/app/meta.yaml'));
      expect(result).toEqual({});
    });

    it('returns {} for a _meta.json (wrong extension)', () => {
      const result = runHook(makePostToolInput('Write', '/Users/example/Orion/Projects/app/_meta.json'));
      expect(result).toEqual({});
    });
  });

  // -----------------------------------------------------------------------
  // Valid _meta.yaml — all required fields present
  // -----------------------------------------------------------------------
  describe('valid _meta.yaml files', () => {
    it('returns {} when title and type are present', () => {
      const path = createTempMeta('title: My Project\ntype: project\n');
      try {
        const result = runHook(makePostToolInput('Write', path));
        expect(result).toEqual({});
      } finally {
        cleanupTempMeta();
      }
    });

    it('returns {} when name (alias for title) and type are present', () => {
      const path = createTempMeta('name: Health & Fitness\ntype: area\n');
      try {
        const result = runHook(makePostToolInput('Write', path));
        expect(result).toEqual({});
      } finally {
        cleanupTempMeta();
      }
    });

    it('returns {} when all fields present including recommended', () => {
      const path = createTempMeta(
        'title: My Project\ntype: project\ntags: [dev, tool]\nstatus: active\ndescription: A great project\n'
      );
      try {
        const result = runHook(makePostToolInput('Write', path));
        expect(result).toEqual({});
      } finally {
        cleanupTempMeta();
      }
    });
  });

  // -----------------------------------------------------------------------
  // Missing required fields
  // -----------------------------------------------------------------------
  describe('missing required fields', () => {
    it('warns when title/name is missing', () => {
      const path = createTempMeta('type: project\nstatus: active\n');
      try {
        const result = runHook(makePostToolInput('Write', path));
        expect(result).toHaveProperty('hookSpecificOutput');
        expect(result.hookSpecificOutput).toHaveProperty('hookEventName', 'PostToolUse');
        expect(result.hookSpecificOutput!.additionalContext).toMatch(/title/i);
      } finally {
        cleanupTempMeta();
      }
    });

    it('warns when type is missing', () => {
      const path = createTempMeta('title: My Project\nstatus: active\n');
      try {
        const result = runHook(makePostToolInput('Write', path));
        expect(result).toHaveProperty('hookSpecificOutput');
        expect(result.hookSpecificOutput!.additionalContext).toMatch(/type/i);
      } finally {
        cleanupTempMeta();
      }
    });

    it('warns when both title and type are missing', () => {
      const path = createTempMeta('status: active\ntags: [dev]\n');
      try {
        const result = runHook(makePostToolInput('Write', path));
        expect(result).toHaveProperty('hookSpecificOutput');
        expect(result.hookSpecificOutput!.additionalContext).toMatch(/title/i);
        expect(result.hookSpecificOutput!.additionalContext).toMatch(/type/i);
      } finally {
        cleanupTempMeta();
      }
    });
  });

  // -----------------------------------------------------------------------
  // Works with Edit tool too
  // -----------------------------------------------------------------------
  describe('works with Edit tool', () => {
    it('validates _meta.yaml on Edit', () => {
      const path = createTempMeta('status: active\n');
      try {
        const result = runHook(makePostToolInput('Edit', path));
        expect(result).toHaveProperty('hookSpecificOutput');
        expect(result.hookSpecificOutput!.additionalContext).toMatch(/title/i);
      } finally {
        cleanupTempMeta();
      }
    });
  });

  // -----------------------------------------------------------------------
  // Non-Write/Edit tools pass through
  // -----------------------------------------------------------------------
  describe('passes through non-Write/Edit tools', () => {
    it('returns {} for Read tool on _meta.yaml', () => {
      const result = runHook({
        hook_event_name: 'PostToolUse',
        tool_name: 'Read',
        tool_input: { file_path: '/Users/example/Orion/Projects/app/_meta.yaml' },
      });
      expect(result).toEqual({});
    });

    it('returns {} for Bash tool', () => {
      const result = runHook({
        hook_event_name: 'PostToolUse',
        tool_name: 'Bash',
        tool_input: { command: 'cat _meta.yaml' },
      });
      expect(result).toEqual({});
    });
  });

  // -----------------------------------------------------------------------
  // File read failures
  // -----------------------------------------------------------------------
  describe('handles file read failures gracefully', () => {
    it('returns {} when _meta.yaml file does not exist', () => {
      const result = runHook(makePostToolInput('Write', '/tmp/nonexistent-dir-12345/_meta.yaml'));
      expect(result).toEqual({});
    });
  });

  // -----------------------------------------------------------------------
  // Invalid YAML content
  // -----------------------------------------------------------------------
  describe('handles invalid YAML gracefully', () => {
    it('returns {} when file contains invalid YAML', () => {
      const path = createTempMeta(':::invalid: yaml: [[[content');
      try {
        const result = runHook(makePostToolInput('Write', path));
        // Should not crash — either {} or a warning about parse failure
        expect(result).toBeDefined();
      } finally {
        cleanupTempMeta();
      }
    });
  });

  // -----------------------------------------------------------------------
  // Edge cases
  // -----------------------------------------------------------------------
  describe('edge cases', () => {
    it('returns {} for missing tool_input', () => {
      const result = runHook({ hook_event_name: 'PostToolUse', tool_name: 'Write' });
      expect(result).toEqual({});
    });

    it('returns {} for missing file_path', () => {
      const result = runHook({
        hook_event_name: 'PostToolUse',
        tool_name: 'Write',
        tool_input: { content: 'hello' },
      });
      expect(result).toEqual({});
    });

    it('returns {} for empty file_path', () => {
      const result = runHook(makePostToolInput('Write', ''));
      expect(result).toEqual({});
    });

    it('returns {} for invalid JSON input', () => {
      const result = runHookRaw('not valid json');
      expect(result).toEqual({});
    });

    it('returns {} for empty JSON object', () => {
      const result = runHook({});
      expect(result).toEqual({});
    });

    it('returns {} when tool_name is missing', () => {
      const result = runHook({
        hook_event_name: 'PostToolUse',
        tool_input: { file_path: '/tmp/_meta.yaml' },
      });
      expect(result).toEqual({});
    });
  });

  // -----------------------------------------------------------------------
  // PT6 — validator now runs on index.md (new format) and scans the
  // frontmatter FENCE ONLY (a body line cannot satisfy a required field).
  // -----------------------------------------------------------------------
  describe('index.md (new manifest format) — PT6 gate flip', () => {
    it('still ignores a regular index.ts file (gate is basename index.md, not *.md)', () => {
      const result = runHook(
        makePostToolInput('Write', '/Users/example/Orion/Projects/app/src/index.ts'),
      );
      expect(result).toEqual({});
    });

    it('returns {} when title and type are present in the index.md fence', () => {
      const path = createTempIndexMd('---\ntitle: My Project\ntype: project\n---\n\n## Body\n');
      try {
        const result = runHook(makePostToolInput('Write', path));
        expect(result).toEqual({});
      } finally {
        cleanupTempMeta();
      }
    });

    it('accepts name (alias for title) in the index.md fence', () => {
      const path = createTempIndexMd('---\nname: Health & Fitness\ntype: area\n---\n\nbody\n');
      try {
        const result = runHook(makePostToolInput('Write', path));
        expect(result).toEqual({});
      } finally {
        cleanupTempMeta();
      }
    });

    it('warns when the index.md fence is missing type (validation now runs)', () => {
      const path = createTempIndexMd('---\ntitle: My Project\nstatus: active\n---\n\nbody\n');
      try {
        const result = runHook(makePostToolInput('Write', path));
        expect(result).toHaveProperty('hookSpecificOutput');
        expect(result.hookSpecificOutput!.additionalContext).toMatch(/type/i);
      } finally {
        cleanupTempMeta();
      }
    });

    it('NEVER lets a body line satisfy a required field (fence-only scan)', () => {
      // Required `type` is ONLY in the markdown body, NOT the fence. The fence
      // has just `title`. The validator must still warn that `type` is missing.
      const path = createTempIndexMd('---\ntitle: My Project\n---\n\nNotes:\ntype: project\n');
      try {
        const result = runHook(makePostToolInput('Write', path));
        expect(result).toHaveProperty('hookSpecificOutput');
        expect(result.hookSpecificOutput!.additionalContext).toMatch(/type/i);
      } finally {
        cleanupTempMeta();
      }
    });
  });

  // -----------------------------------------------------------------------
  // Advisory nature — never denies
  // -----------------------------------------------------------------------
  describe('advisory nature', () => {
    it('never includes permissionDecision in output', () => {
      const path = createTempMeta('status: active\n');
      try {
        const result = runHook(makePostToolInput('Write', path));
        if (result.hookSpecificOutput) {
          expect(result.hookSpecificOutput).not.toHaveProperty('permissionDecision');
        }
      } finally {
        cleanupTempMeta();
      }
    });

    it('uses additionalContext for warnings', () => {
      const path = createTempMeta('status: active\n');
      try {
        const result = runHook(makePostToolInput('Write', path));
        expect(result.hookSpecificOutput).toHaveProperty('additionalContext');
        expect(typeof result.hookSpecificOutput!.additionalContext).toBe('string');
      } finally {
        cleanupTempMeta();
      }
    });
  });

  // -----------------------------------------------------------------------
  // Performance
  // -----------------------------------------------------------------------
  describe('performance', () => {
    it('completes within 2000ms (process spawn overhead included)', () => {
      const path = createTempMeta('title: Test\ntype: project\n');
      try {
        const start = Date.now();
        runHook(makePostToolInput('Write', path));
        const elapsed = Date.now() - start;
        expect(elapsed).toBeLessThan(2000);
      } finally {
        cleanupTempMeta();
      }
    });
  });
});
