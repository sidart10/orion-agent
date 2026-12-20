/**
 * Agent Model Configuration — Reads per-agent model from YAML frontmatter.
 *
 * Agent markdown files live at `${CLAUDE_CONFIG_DIR}/agents/${agentName}.md`.
 * Each file MAY contain a `model` field in its YAML frontmatter:
 *
 *   ---
 *   name: cli-explore-agent
 *   model: google/gemini-2.5-flash
 *   description: ...
 *   ---
 *
 * When present, this model is used for routing that agent's queries through
 * the appropriate engine (SDK or Pi). When absent, the user's selected model
 * (or system default) is used.
 *
 * @module engine/agent-model
 */

import { readFileSync, existsSync, readdirSync } from 'fs';
import { join } from 'path';
import matter from 'gray-matter';

/**
 * Cached agent model map.
 * Key = agent name (without .md), Value = model string or null.
 * Populated lazily on first call per agent, cleared by resetCache().
 * @type {Map<string, string|null>}
 */
const _cache = new Map();

/**
 * Resolve the directory containing agent markdown files.
 * Priority: CLAUDE_CONFIG_DIR env var, then fallback to prompts/ relative
 * to the sidecar's parent directory (orion-butler root).
 *
 * @returns {string}
 */
export function resolveAgentsDir() {
  const configDir = process.env.CLAUDE_CONFIG_DIR;
  if (configDir) {
    return join(configDir, 'agents');
  }
  // Fallback: sidecar is at src-tauri/sidecar/, agents at prompts/agents/
  return join(process.cwd(), 'prompts', 'agents');
}

/**
 * Get the configured model for an agent from its YAML frontmatter.
 *
 * @param {string} agentName - Agent name (e.g. 'cli-explore-agent')
 * @returns {string|null} Model string (e.g. 'google/gemini-2.5-flash') or null
 */
export function getAgentModel(agentName) {
  if (!agentName || typeof agentName !== 'string') {
    return null;
  }

  // Normalize: strip .md extension if provided
  const name = agentName.endsWith('.md')
    ? agentName.slice(0, -3)
    : agentName;

  // Check cache
  if (_cache.has(name)) {
    return _cache.get(name);
  }

  const model = readAgentModel(name);
  _cache.set(name, model);
  return model;
}

/**
 * Read the model field from an agent's markdown frontmatter.
 *
 * @param {string} name - Agent name without extension
 * @returns {string|null}
 */
function readAgentModel(name) {
  const agentsDir = resolveAgentsDir();
  const filePath = join(agentsDir, `${name}.md`);

  if (!existsSync(filePath)) {
    return null;
  }

  try {
    const content = readFileSync(filePath, 'utf8');
    const { data } = matter(content);

    if (data && typeof data.model === 'string' && data.model.trim()) {
      return data.model.trim();
    }

    return null;
  } catch {
    // Parse errors, permission issues — fail gracefully
    return null;
  }
}

/**
 * Get all agents that have a model configured in their frontmatter.
 * Useful for the settings UI to show which agents have model overrides.
 *
 * @returns {Array<{ agent: string, model: string }>}
 */
export function getAgentsWithModels() {
  const agentsDir = resolveAgentsDir();
  const results = [];

  try {
    const files = readdirSync(agentsDir).filter(f => f.endsWith('.md'));

    for (const file of files) {
      const name = file.slice(0, -3);
      const model = getAgentModel(name);
      if (model) {
        results.push({ agent: name, model });
      }
    }
  } catch {
    // Directory not found or read error — return empty
  }

  return results;
}

/**
 * Clear the cached agent model map.
 * Call after agent files are modified to force re-read.
 */
export function resetAgentModelCache() {
  _cache.clear();
}
