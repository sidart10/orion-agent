import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const FALLBACK_PROMPT = `# Vault Index Maintenance

Author concise managed index.md and log.md prose from the supplied evidence packet only.

Rules:
- Use only evidence IDs, paths, and event facts in the packet.
- Do not mention session logs, chat transcripts, lifecycle caches, .orion/logs, secrets, caches, dependencies, or noisy internal folders.
- Do not invent files, paths, relationships, events, citations, or history.
- Return JSON only with index.summary, index.sections[].items[], and log.events[].
- Do not include chain-of-thought or hidden reasoning.`;

export function resolveMaintainerSkillPath(options = {}) {
  const projectRoot = options.projectRoot || resolve(import.meta.dirname, '..', '..', '..');
  return join(projectRoot, 'prompts', 'skills', 'vault-index-maintenance', 'SKILL.md');
}

export function loadVaultIndexMaintenancePrompt(options = {}) {
  const skillPath = options.skillPath || resolveMaintainerSkillPath(options);
  if (!existsSync(skillPath)) return FALLBACK_PROMPT;
  return readFileSync(skillPath, 'utf-8');
}

export function buildVaultIndexMaintainerMessages(evidencePacket, options = {}) {
  const instructions = loadVaultIndexMaintenancePrompt(options);
  return {
    system: instructions,
    user: [
      'Create a Vault Index Maintenance proposal for this evidence packet.',
      'Return JSON only. The JSON must validate against the documented proposal schema.',
      '',
      JSON.stringify(evidencePacket, null, 2),
    ].join('\n'),
  };
}
