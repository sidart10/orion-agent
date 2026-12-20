/**
 * PostToolUse hook: Detect project creation/modification in PARA filesystem.
 *
 * Two detection paths:
 * 1. Write/Edit tool calls that create or modify _meta.yaml in ~/Orion/Projects/
 * 2. Bash tool calls running `orion para create-entity --type project` (CLI path)
 *
 * When detected, emits a projectContextChange event so the frontend can
 * auto-select the project and refresh the active projects list.
 */
import { homedir } from 'os';
import { join, dirname, basename } from 'path';
import { access, constants } from 'fs/promises';
import { getOrionHome } from '../lib/paths.mjs';
import {
  isCreateEntityProjectCommand,
  extractResultText,
  parseCreateEntityOutput,
} from '../lib/para-project-detect.mjs';

/**
 * Determine whether the _meta.yaml existed before this tool call.
 * If the tool was Write/Edit and created a new file, it's 'created'.
 * If it modified an existing file, it's 'updated'.
 */
async function detectAction(filePath, toolName) {
  // Write tool creating a new file = 'created'
  // Edit tool always modifies existing = 'updated'
  if (toolName === 'Edit') return 'updated';

  // For Write, check if file exists (it does now, post-tool)
  // Heuristic: if the tool just wrote it and it's a _meta.yaml,
  // treat as 'created' since we can't know pre-state in PostToolUse
  return 'created';
}

// NOTE: `parseCreateEntityOutput` / `isCreateEntityProjectCommand` /
// `extractResultText` now live in lib/para-project-detect.mjs so the Pi engine
// middleware (engine/pi-hooks.mjs) shares ONE definition of this detection
// path instead of carrying a drifting second copy.

export function createProjectDetectHook(emitFn, logFn, getRequestId, getConversationId) {
  return {
    matcher: '*',
    hooks: [async (input, output) => {
      try {
        // Only process successful operations
        if (!output?.result) return {};

        // Evaluate per-call — vault root can change after login/vault switch
        const projectsDir = join(getOrionHome(), 'Projects');
        const toolName = input?.tool_name || '';

        // Path 1: Write/Edit tool creating a project MANIFEST in Projects dir —
        // the OKF `index.md` or the legacy `_meta.yaml`.
        const filePath = input?.tool_input?.file_path || input?.tool_input?.path || '';
        const manifestBase = filePath ? basename(filePath) : '';
        if (
          filePath &&
          filePath.startsWith(projectsDir) &&
          (manifestBase === 'index.md' || manifestBase === '_meta.yaml')
        ) {
          const projectDir = dirname(filePath);
          const slug = basename(projectDir);
          const action = await detectAction(filePath, toolName);

          logFn(`[PROJECT-DETECT] Project ${action}: ${slug} at ${projectDir}`);

          emitFn({
            type: 'projectContextChange',
            id: getRequestId?.() || '',
            conversationId: getConversationId?.() || '',
            projectPath: projectDir,
            projectSlug: slug,
            action,
          });
          return {};
        }

        // Path 2: Bash tool running `orion para create-entity --type project`
        if (toolName === 'Bash') {
          const cmd = input?.tool_input?.command || '';
          if (isCreateEntityProjectCommand(cmd)) {
            const stdout = extractResultText(output.result);
            const info = parseCreateEntityOutput(stdout);
            if (info) {
              logFn(`[PROJECT-DETECT] Project created via CLI: ${info.slug} at ${info.path}`);
              emitFn({
                type: 'projectContextChange',
                id: getRequestId?.() || '',
                conversationId: getConversationId?.() || '',
                projectPath: info.path,
                projectSlug: info.slug,
                action: 'created',
              });
            }
          }
        }

        return {};
      } catch (err) {
        logFn?.(`[PROJECT-DETECT] Error (non-fatal): ${err?.message || err}`);
        return {};
      }
    }],
  };
}
