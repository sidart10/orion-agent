import { parseLlmJson } from '../cli/lib/parse-llm-json.mjs';
import { buildVaultIndexMaintainerMessages } from './maintainer-prompt.mjs';
import { normalizeVaultIndexProposal } from './proposal-schema.mjs';

function firstEntriesByKind(evidencePacket, kinds) {
  const wanted = new Set(kinds);
  return (evidencePacket.entries || []).filter((entry) => wanted.has(entry.kind));
}

export function buildEvidenceOnlyProposal(evidencePacket, options = {}) {
  const docs = firstEntriesByKind(evidencePacket, [
    'manifest',
    'markdown',
    'html',
    'pdf',
    'data',
    'media',
    'text',
    'folder',
  ]).slice(0, options.maxItems ?? 12);

  return {
    index: {
      summary: `${evidencePacket.bundle.name || evidencePacket.bundle.path} contains ${evidencePacket.entries.length} visible item(s) after Vault Index Maintenance safety filtering.`,
      sections: [
        {
          heading: 'Contents',
          items: docs.map((entry) => ({
            title: entry.title || entry.path,
            path: `./${entry.path.split('/').slice(evidencePacket.bundle.path === '.' ? 0 : evidencePacket.bundle.path.split('/').length).join('/') || entry.path}`,
            description: entry.description || `${entry.kind} item in this bundle.`,
            evidenceIds: [entry.evidenceId],
          })),
        },
      ],
    },
    log: {
      events: (evidencePacket.events || []).slice(0, options.maxEvents ?? 8).map((event) => ({
        eventId: event.eventId,
        date: event.date,
        kind: event.kind,
        text: event.summary || `${event.kind} ${event.affectedPaths?.join(', ') || 'bundle item'}.`,
        affectedPaths: event.affectedPaths || [],
        evidenceIds: [event.evidenceId || event.eventId],
      })),
    },
    meta: {
      model: 'evidence-only-local',
      generatedBy: 'vault-index proposal runner fallback',
    },
  };
}

async function runCcwProposal({ prompt, tool, dir, timeoutMs, log }) {
  const { execute } = await import('../ccw/cli/executor.mjs');
  const result = await execute(
    {
      tool,
      prompt,
      mode: 'analysis',
      dir,
      timeoutMs,
    },
    {
      requestId: `vault-index-propose-${Date.now()}`,
      emit: () => {},
      log: (...args) => log?.(...args),
    },
  );
  if (!result.success) {
    throw new Error(`Vault Index proposal model call failed with status ${result.status || result.exitCode}`);
  }
  return result.agentOutput || result.parsedOutput || result.stdout || '';
}

export async function proposeVaultIndexMaintenance(options) {
  const {
    evidencePacket,
    modelClient,
    tool,
    cwd,
    timeoutMs = 120_000,
    log,
  } = options || {};
  if (!evidencePacket) throw new Error('evidencePacket is required');

  const messages = buildVaultIndexMaintainerMessages(evidencePacket, options);
  let raw;

  if (typeof modelClient === 'function') {
    raw = await modelClient({
      messages,
      schema: 'vault-index-maintenance-proposal-v1',
      tools: [],
      timeoutMs,
    });
  } else if (tool) {
    raw = await runCcwProposal({
      prompt: `${messages.system}\n\n${messages.user}`,
      tool,
      dir: cwd || process.cwd(),
      timeoutMs,
      log,
    });
  } else {
    return buildEvidenceOnlyProposal(evidencePacket);
  }

  const parsed = typeof raw === 'string' ? parseLlmJson(raw) : raw;
  if (!parsed) {
    throw new Error('Vault Index proposal runner did not return valid JSON');
  }
  return normalizeVaultIndexProposal(parsed);
}
