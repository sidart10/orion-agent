#!/usr/bin/env node
/**
 * Document-guard CLI shim (PostToolUse:Read) — prompt-injection screening.
 *
 * Thin stdin/stdout entry point around hooks/document-guard.mjs so the scanner
 * runs as a `type: "command"` hook from prompts/settings.json. Pi's
 * engine/pi-hook-adapter.mjs spawns command hooks (`runHookGroup` handles
 * `hook.type === 'command'` only — an in-process factory is invisible to it).
 * During the former dual-engine runtime, the deleted Claude Agent SDK path also
 * loaded this registration through `settingSources`/`CLAUDE_CONFIG_DIR`.
 *
 * See hooks/document-guard.mjs for why this is PostToolUse rather than
 * PreToolUse (Pi's PreToolUse bridge forwards deny decisions only, so an
 * additionalContext warning would be silently dropped there).
 *
 * Input  (stdin): JSON — { tool_name, tool_input: { file_path | path }, ... }
 * Output (stdout): JSON — `{}` or
 *   { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext } }
 *
 * Fails open in every error path: a malformed payload, an unreadable file, or
 * an unexpected throw prints `{}` and exits 0. This hook must never break a
 * read — it only labels content as untrusted.
 */

import { evaluateDocumentGuard } from './document-guard.mjs';

function emit(result) {
  process.stdout.write(JSON.stringify(result || {}));
}

async function main() {
  let inputData = '';
  process.stdin.setEncoding('utf-8');
  for await (const chunk of process.stdin) {
    inputData += chunk;
  }

  let input;
  try {
    input = JSON.parse(inputData);
  } catch {
    // Invalid input — never block the read.
    emit({});
    return;
  }

  try {
    emit(evaluateDocumentGuard(input));
  } catch (err) {
    process.stderr.write(
      `[document-guard] Error (non-fatal): ${err?.message || err}\n`,
    );
    emit({});
  }
}

main();
