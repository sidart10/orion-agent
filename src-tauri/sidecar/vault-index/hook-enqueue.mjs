import { dirname, relative } from 'path';
import { enqueueVaultIndexMaintenance } from './reconcile-queue.mjs';
import { classifyVaultIndexPath, normalizeRelativePath } from './ignore-rules.mjs';

function enabled() {
  return process.env.ORION_VAULT_INDEX_QUEUE_HOOKS === '1';
}

function filePathFromHookInput(input) {
  return input?.tool_input?.file_path || input?.input?.file_path || input?.filePath || null;
}

function bundlePathForFile(vaultRoot, filePath) {
  const rel = normalizeRelativePath(relative(vaultRoot, filePath));
  const parts = rel.split('/').filter(Boolean);
  if (parts.length < 2) return null;
  return `${parts[0]}/${parts[1]}`;
}

export function createVaultIndexPostToolUseHook({ log = () => {} } = {}) {
  return {
    matcher: 'Write|Edit',
    hooks: [
      async (input) => {
        if (!enabled()) return {};
        if (input?.is_error || input?.isError) return {};
        const vaultRoot = process.env.ORION_VAULT_ROOT;
        const filePath = filePathFromHookInput(input);
        if (!vaultRoot || !filePath) return {};
        const rel = normalizeRelativePath(relative(vaultRoot, filePath));
        if (!rel || rel.startsWith('..') || classifyVaultIndexPath(rel).excluded) return {};
        const generated = /orion:contents:start|orion:log-event|vault-index-maintenance/.test(JSON.stringify(input?.tool_input || input?.input || {}));
        const bundlePath = bundlePathForFile(vaultRoot, filePath) || normalizeRelativePath(relative(vaultRoot, dirname(filePath)));
        try {
          await enqueueVaultIndexMaintenance(vaultRoot, bundlePath, [
            { kind: generated ? 'generated_vault_index_write' : 'file_updated', path: rel },
          ]);
        } catch (err) {
          log(`[vault-index] queue enqueue failed: ${err?.message || err}`);
        }
        return {};
      },
    ],
  };
}
