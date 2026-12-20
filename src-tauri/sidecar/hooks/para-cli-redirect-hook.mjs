#!/usr/bin/env node
/**
 * PARA CLI Redirect Hook — PreToolUse (Bash|Glob|Grep)
 *
 * Intercepts filesystem search commands that target PARA task/entity files
 * in the vault and redirects the agent to use `orion para` CLI instead.
 *
 * The agent tends to fall back to find/grep/Glob for tasks because Claude Code's
 * base prompt teaches filesystem tools. This hook enforces CLI-first behavior
 * by denying raw filesystem searches and suggesting the correct CLI command.
 *
 * Target latency: <5ms (regex only, no filesystem I/O)
 *
 * Input:  { hook_event_name, tool_name, tool_input: { command | pattern | path } }
 * Output: { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", reason } } | {}
 */

// Patterns that indicate PARA task/entity filesystem searches in the vault
const VAULT_TASK_PATTERNS = [
  // find commands targeting vault task dirs
  /\bfind\b.*\/Orion\/.*\btask/i,
  /\bfind\b.*\/Orion\/.*\b(Projects|Areas|Resources|Inbox|Archive)\b/i,
  // ls commands listing vault task dirs
  /\bls\b.*\/Orion\/.*\btask/i,
  // cat/head reading task files in vault
  /\b(cat|head|tail)\b.*\/Orion\/.*\btask.*\.md\b/i,
  // grep searching task content in vault
  /\bgrep\b.*\/Orion\/.*\btask/i,
  /\bgrep\b.*\btask.*\/Orion\b/i,
  // find/ls looking for _meta.yaml in vault PARA dirs
  /\bfind\b.*\/Orion\/.*_meta\.yaml/i,
];

// Glob/Grep patterns targeting vault PARA paths
const GLOB_GREP_VAULT_PATTERNS = [
  /\/Orion\/.*\btask/i,
  /\/Orion\/vaults\/.*\/(Projects|Areas|Resources|Inbox|Archive)\b/i,
];

// Commands that are OK even in vault dirs (e.g., the orion CLI itself)
const ALLOWED_COMMANDS = [
  /\borion\s+para\b/,
  /\borion\s+knowledge\b/,
  /\borion\s+session\b/,
];

/**
 * Suggest the right CLI command based on what the agent was trying to do.
 */
function suggestCliCommand(command) {
  const cmd = (command || '').toLowerCase();
  if (cmd.includes('task') && (cmd.includes('list') || cmd.includes('find') || cmd.includes('ls'))) {
    return 'orion para list-tasks --json';
  }
  if (cmd.includes('project') || cmd.includes('area') || cmd.includes('resource')) {
    return 'orion para list-entities --type project --json';
  }
  if (cmd.includes('inbox')) {
    return 'orion para list-inbox --json';
  }
  if (cmd.includes('_meta.yaml')) {
    return 'orion para list-entities --json';
  }
  return 'orion para list-tasks --json';
}

let input = '';
process.stdin.setEncoding('utf-8');
process.stdin.on('data', chunk => { input += chunk; });
process.stdin.on('end', () => {
  try {
    const data = JSON.parse(input);
    const toolName = data.tool_name || '';
    const toolInput = data.tool_input || {};

    // --- Bash commands ---
    if (toolName === 'Bash') {
      const command = toolInput.command || '';

      // Allow orion CLI commands through
      for (const pattern of ALLOWED_COMMANDS) {
        if (pattern.test(command)) {
          process.stdout.write('{}');
          return;
        }
      }

      // Check for vault task/entity filesystem searches
      for (const pattern of VAULT_TASK_PATTERNS) {
        if (pattern.test(command)) {
          const suggested = suggestCliCommand(command);
          process.stderr.write(`[para-cli-redirect] REDIRECTED Bash: ${command.slice(0, 80)}...\n`);
          process.stdout.write(JSON.stringify({
            hookSpecificOutput: {
              hookEventName: 'PreToolUse',
              permissionDecision: 'deny',
              reason: `Don't search the vault filesystem directly for PARA data. ` +
                `Use the CLI instead: \`${suggested}\`. ` +
                `The CLI queries the SQLite index — it's faster, returns structured JSON, and is the authoritative source. ` +
                `Other useful commands: \`orion para list-tasks --today --json\`, ` +
                `\`orion para list-tasks --status executing --json\`, ` +
                `\`orion para list-entities --type project --json\`.`,
            },
          }));
          return;
        }
      }
    }

    // --- Glob tool ---
    if (toolName === 'Glob') {
      const pattern = toolInput.pattern || '';
      const path = toolInput.path || '';
      const combined = pattern + ' ' + path;

      for (const re of GLOB_GREP_VAULT_PATTERNS) {
        if (re.test(combined)) {
          process.stderr.write(`[para-cli-redirect] REDIRECTED Glob: ${combined.slice(0, 80)}\n`);
          process.stdout.write(JSON.stringify({
            hookSpecificOutput: {
              hookEventName: 'PreToolUse',
              permissionDecision: 'deny',
              reason: `Don't search the vault filesystem for PARA data. ` +
                `Use: \`orion para list-tasks --json\` or \`orion para list-entities --json\`. ` +
                `The CLI returns structured JSON from the SQLite index.`,
            },
          }));
          return;
        }
      }
    }

    // --- Grep tool ---
    if (toolName === 'Grep') {
      const path = toolInput.path || '';

      for (const re of GLOB_GREP_VAULT_PATTERNS) {
        if (re.test(path)) {
          process.stderr.write(`[para-cli-redirect] REDIRECTED Grep: path=${path.slice(0, 80)}\n`);
          process.stdout.write(JSON.stringify({
            hookSpecificOutput: {
              hookEventName: 'PreToolUse',
              permissionDecision: 'deny',
              reason: `Don't grep the vault filesystem for PARA data. ` +
                `Use: \`orion para list-tasks --json\` or \`orion para list-entities --json\`. ` +
                `The CLI returns structured JSON from the SQLite index.`,
            },
          }));
          return;
        }
      }
    }

    // Not a PARA filesystem search — allow
    process.stdout.write('{}');
  } catch (err) {
    process.stderr.write(`[para-cli-redirect] Error (non-fatal): ${err?.message || err}\n`);
    process.stdout.write('{}');
  }
});
