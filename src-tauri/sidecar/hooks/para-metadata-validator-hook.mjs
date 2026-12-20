#!/usr/bin/env node
/**
 * PARA Metadata Validator Hook — PostToolUse (Write|Edit)
 *
 * Advisory validation of PARA entity manifests (the new `index.md` and the
 * legacy `_meta.yaml`) after Write/Edit. Checks for required fields (title or
 * name, type) and warns if missing. Never denies — only provides
 * additionalContext warnings.
 *
 * Both-format invariant: for an `index.md` only the leading `---` frontmatter
 * fence is scanned (via {@link readManifest}); a markdown body line such as
 * `type: foo` is NEVER surfaced and cannot falsely satisfy a required field.
 * Legacy `_meta.yaml` is scanned whole-file as before.
 *
 * Target latency: <10ms (file read + manifest parse + key check)
 *
 * Input:  { hook_event_name, tool_name, tool_input: { file_path } }
 * Output: { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext } } | {}
 */

import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { readManifest } from '../para/manifest-frontmatter.mjs';

const REQUIRED_FIELDS = ['title', 'type'];
const TITLE_ALIASES = ['title', 'name'];

// Manifest basenames this hook validates. `index.md` is the new format; the
// legacy `_meta.yaml` is still accepted during the migration window.
const MANIFEST_BASENAMES = new Set(['index.md', '_meta.yaml']);

/**
 * Extract the set of top-level manifest keys (lowercased) from the FRONTMATTER
 * FENCE only — for `index.md` the markdown body is never scanned; for legacy
 * `_meta.yaml` (no fence) the whole-file YAML object is used. Returns an empty
 * Set when the content is not a recognizable manifest.
 */
function extractTopLevelKeys(content) {
  const keys = new Set();
  const data = readManifest(content).data;
  if (!data || typeof data !== 'object') return keys;
  for (const key of Object.keys(data)) {
    keys.add(key.toLowerCase());
  }
  return keys;
}

let input = '';
process.stdin.setEncoding('utf-8');
process.stdin.on('data', chunk => { input += chunk; });
process.stdin.on('end', () => {
  try {
    const data = JSON.parse(input);
    const toolName = data.tool_name || '';
    const toolInput = data.tool_input || {};
    const filePath = toolInput.file_path || '';

    // Only validate Write and Edit operations
    if (toolName !== 'Write' && toolName !== 'Edit') {
      process.stdout.write('{}');
      return;
    }

    // Only validate PARA entity manifests (new index.md or legacy _meta.yaml).
    if (!filePath || !MANIFEST_BASENAMES.has(basename(filePath))) {
      process.stdout.write('{}');
      return;
    }

    // Read the file content
    let content;
    try {
      content = readFileSync(filePath, 'utf-8');
    } catch {
      // File may not exist yet or be unreadable — skip silently
      process.stderr.write(`[para-metadata-validator] Cannot read ${filePath}, skipping\n`);
      process.stdout.write('{}');
      return;
    }

    // Extract top-level keys
    const keys = extractTopLevelKeys(content);

    // Check required fields
    const missing = [];

    // title or name (either satisfies the requirement)
    const hasTitleOrName = TITLE_ALIASES.some(alias => keys.has(alias));
    if (!hasTitleOrName) {
      missing.push('title (or name)');
    }

    // type is required
    if (!keys.has('type')) {
      missing.push('type');
    }

    if (missing.length > 0) {
      const missingStr = missing.join(', ');
      process.stderr.write(`[para-metadata-validator] Warning: ${filePath} missing: ${missingStr}\n`);
      process.stdout.write(JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PostToolUse',
          additionalContext:
            `Warning: PARA manifest at "${filePath}" is missing required field(s): ${missingStr}. ` +
            'PARA metadata files should include at least "title" (or "name") and "type" fields. ' +
            'Consider adding the missing fields to ensure proper indexing and display.',
        },
      }));
      return;
    }

    // All required fields present
    process.stdout.write('{}');
  } catch (err) {
    process.stderr.write(`[para-metadata-validator] Error (non-fatal): ${err?.message || err}\n`);
    process.stdout.write('{}');
  }
});
