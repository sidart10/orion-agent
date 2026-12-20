/**
 * Doc Utils — shared helpers for generate-module-docs and generate-ddd-docs.
 *
 * Extracted to avoid duplication of createPromptFile / buildCliCommand.
 */

import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { writeFileSync } from 'node:fs';

/**
 * Create temporary prompt file and return path.
 * @param {string} prompt
 * @param {string} [prefix='docs-prompt'] - Temp file name prefix
 * @returns {string}
 */
export function createPromptFile(prompt, prefix = 'docs-prompt') {
  const timestamp = Date.now();
  const randomSuffix = Math.random().toString(36).substring(2, 8);
  const promptFile = join(tmpdir(), `${prefix}-${timestamp}-${randomSuffix}.txt`);
  writeFileSync(promptFile, prompt, 'utf8');
  return promptFile;
}

/**
 * Build CLI command using stdin piping (avoids shell escaping issues).
 * @param {string} tool
 * @param {string} promptFile
 * @param {string} model
 * @returns {string}
 */
const ALLOWED_TOOLS = new Set(['gemini', 'qwen', 'codex']);
const ALLOWED_MODEL_PATTERN = /^[a-zA-Z0-9._:/-]+$/;

export function buildCliCommand(tool, promptFile, model) {
  if (!ALLOWED_TOOLS.has(tool)) {
    throw new Error(`Unknown tool: ${tool}. Allowed: ${[...ALLOWED_TOOLS].join(', ')}`);
  }
  if (model && !ALLOWED_MODEL_PATTERN.test(model)) {
    throw new Error(`Invalid model name: ${model}. Only alphanumeric, dots, slashes, colons, hyphens allowed.`);
  }
  const normalizedPath = promptFile.replace(/\\/g, '/');
  const isWindows = process.platform === 'win32';

  const catCmd = isWindows ? `Get-Content -Raw "${normalizedPath}" | ` : `cat "${normalizedPath}" | `;
  const modelFlag = model ? ` -m "${model}"` : '';

  switch (tool) {
    case 'qwen':
      return `${catCmd}qwen${modelFlag} --yolo`;
    case 'codex':
      if (isWindows) {
        return `codex --full-auto exec (Get-Content -Raw "${normalizedPath}")${modelFlag} --skip-git-repo-check -s danger-full-access`;
      }
      return `codex --full-auto exec "$(cat "${normalizedPath}")"${modelFlag} --skip-git-repo-check -s danger-full-access`;
    case 'gemini':
    default:
      return `${catCmd}gemini${modelFlag} --yolo`;
  }
}
