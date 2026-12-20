/**
 * Phase B Regression Guard — Pi Stream Path Deletion
 *
 * Asserts zero references to deleted symbols across src-tauri/ and tests/.
 * If this test fails, someone re-introduced code that depended on the Pi
 * stream path. The stream path was removed in IMPL-006 (2026-04-15): Pi
 * sessions always use the agent path (piAgentQuery) now.
 *
 * Deleted symbols:
 *   - piStreamQuery         (function from pi-stream.mjs)
 *   - pi-stream.mjs         (deleted file)
 *   - pi-stream-history.mjs (deleted file)
 *   - runPiQuery            (function from pi-query-lifecycle.mjs)
 *   - selectPiEngine        (function from model-router.mjs)
 *
 * Implementation: native Node recursive walk + regex — no dependency on
 * ripgrep/grep binaries (rg is not on PATH in Vitest's sandbox).
 * This spec file itself is excluded from the search.
 */

import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { resolve, join, relative } from 'node:path';

const REPO_ROOT = resolve(__dirname, '..', '..', '..', '..');
const SELF_REL = 'tests/unit/sidecar/engine/pi-no-stream-refs.spec.ts';

const DELETED_SYMBOLS = [
  { pattern: /\bpiStreamQuery\b/, label: 'piStreamQuery' },
  { pattern: /pi-stream\.mjs/, label: 'pi-stream.mjs' },
  { pattern: /pi-stream-history/, label: 'pi-stream-history' },
  { pattern: /\brunPiQuery\b/, label: 'runPiQuery' },
  { pattern: /\bselectPiEngine\b/, label: 'selectPiEngine' },
];

const SEARCH_ROOTS = ['src-tauri/sidecar', 'src', 'tests'];

const EXCLUDED_DIRS = new Set(['node_modules', 'target', 'dist', 'build', '.next', '.turbo']);

const TEXT_EXTS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs',
  '.rs',
  '.json', '.md',
]);

/** Recursively collect file paths under root, skipping excluded dirs. */
function* walk(dir: string): Generator<string> {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const ent of entries) {
    if (EXCLUDED_DIRS.has(ent.name)) continue;
    const full = join(dir, ent.name);
    if (ent.isDirectory()) {
      yield* walk(full);
    } else if (ent.isFile()) {
      // Extension filter to skip binaries
      const dot = ent.name.lastIndexOf('.');
      const ext = dot >= 0 ? ent.name.slice(dot) : '';
      if (TEXT_EXTS.has(ext)) yield full;
    }
  }
}

interface Match { file: string; line: number; text: string; }

/** Search all files under the configured roots for the given regex. */
function findMatches(re: RegExp): Match[] {
  const hits: Match[] = [];
  for (const root of SEARCH_ROOTS) {
    const abs = join(REPO_ROOT, root);
    if (!existsSync(abs)) continue;
    for (const file of walk(abs)) {
      const rel = relative(REPO_ROOT, file);
      if (rel === SELF_REL) continue;
      let content: string;
      try {
        content = readFileSync(file, 'utf-8');
      } catch {
        continue;
      }
      if (!re.test(content)) continue;
      // Re-scan with line info (test() already confirmed a match exists)
      const lines = content.split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (re.test(lines[i])) {
          hits.push({ file: rel, line: i + 1, text: lines[i].trim().slice(0, 200) });
        }
      }
    }
  }
  return hits;
}

describe('Phase B regression: Pi stream path stays deleted', () => {
  for (const { pattern, label } of DELETED_SYMBOLS) {
    it(`zero references to ${label}`, () => {
      const matches = findMatches(pattern);
      const formatted = matches
        .map(m => `  ${m.file}:${m.line}  ${m.text}`)
        .join('\n');
      expect(
        matches.length,
        `Found ${matches.length} reference(s) to deleted symbol \`${label}\`:\n${formatted}\n\nThe Pi stream path was removed in IMPL-006 (2026-04-15). If you need this symbol back, revert Phase B deliberately — don't reintroduce the indirection.`,
      ).toBe(0);
    });
  }

  it('deleted files do not exist on disk', () => {
    const deletedFiles = [
      'src-tauri/sidecar/engine/pi-stream.mjs',
      'src-tauri/sidecar/engine/pi-stream-history.mjs',
    ];
    for (const relPath of deletedFiles) {
      const abs = join(REPO_ROOT, relPath);
      expect(
        existsSync(abs),
        `Deleted file ${relPath} has reappeared. Phase B removed it; reintroduction is a regression.`,
      ).toBe(false);
    }
  });
});
