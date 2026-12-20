#!/usr/bin/env node
/**
 * PARA System Guard Hook — PreToolUse (Write|Edit)
 *
 * Blocks Write/Edit operations to Orion runtime paths. Protects bundled
 * agents, skills, system prompts, and config from accidental modification
 * by PARA agents.
 *
 * Exception: vault/.orion/agents/ (user-created agents) is always allowed.
 *
 * Target latency: <5ms (regex only, no filesystem I/O beyond env read)
 *
 * Input:  { hook_event_name, tool_name, tool_input: { file_path } }
 * Output: { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", reason } } | {}
 */

import { dirname } from 'path';
import { fileURLToPath } from 'url';

// Anchor protected patterns to the Orion project root to prevent false positives
// on user vault directories that happen to contain "prompts/agents/" in their path.
const __dirname = dirname(fileURLToPath(import.meta.url));
// sidecar/hooks/ → sidecar/ → src-tauri/ → project root (orion-butler/)
const ORION_PROJECT_ROOT = dirname(dirname(dirname(__dirname)));

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const ROOT = escapeRegex(ORION_PROJECT_ROOT);
const PROTECTED_PATH_PATTERNS = [
  new RegExp(`^${ROOT}/prompts/agents/`),
  new RegExp(`^${ROOT}/prompts/skills/`),
  new RegExp(`^${ROOT}/prompts/system/`),
  new RegExp(`^${ROOT}/prompts/system-reminders/`),
  new RegExp(`^${ROOT}/prompts/settings\\.json$`),
  new RegExp(`^${ROOT}/\\.claude/rules/`),
  new RegExp(`^${ROOT}/\\.claude/settings\\.json$`),
  new RegExp(`^${ROOT}/\\.claude/settings\\.orion\\.json$`),
];

// Exception: user-created agents in their vault are allowed
const ALLOWED_EXCEPTIONS = [
  /\/\.orion\/agents\//,
];

let input = '';
process.stdin.setEncoding('utf-8');
process.stdin.on('data', chunk => { input += chunk; });
process.stdin.on('end', () => {
  try {
    const data = JSON.parse(input);
    const toolName = data.tool_name || '';
    const toolInput = data.tool_input || {};
    const filePath = toolInput.file_path || '';

    // Only guard Write and Edit operations
    if (toolName !== 'Write' && toolName !== 'Edit') {
      process.stdout.write('{}');
      return;
    }

    // No file path — nothing to guard
    if (!filePath) {
      process.stdout.write('{}');
      return;
    }

    // Check if path matches an allowed exception first
    for (const pattern of ALLOWED_EXCEPTIONS) {
      if (pattern.test(filePath)) {
        process.stderr.write(`[para-system-guard] Allowed exception: ${filePath}\n`);
        process.stdout.write('{}');
        return;
      }
    }

    // Check if path matches any protected pattern
    for (const pattern of PROTECTED_PATH_PATTERNS) {
      if (pattern.test(filePath)) {
        process.stderr.write(`[para-system-guard] BLOCKED: ${toolName} to ${filePath}\n`);
        process.stdout.write(JSON.stringify({
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
            reason: `Blocked: "${filePath}" is a protected Orion runtime path. ` +
              'Bundled agents, skills, system prompts, and config files must not be modified by PARA agents. ' +
              'If you need to customize behavior, create files in the vault .orion/agents/ directory instead.',
          },
        }));
        return;
      }
    }

    // Not a protected path — allow
    process.stdout.write('{}');
  } catch (err) {
    process.stderr.write(`[para-system-guard] Error (non-fatal): ${err?.message || err}\n`);
    process.stdout.write('{}');
  }
});
