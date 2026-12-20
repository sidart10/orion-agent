import { relative, resolve } from 'node:path';
import {
  classifyVaultIndexPath,
  isParaRootName,
  normalizeRelativePath,
} from './ignore-rules.mjs';

function enabled() {
  return process.env.ORION_VAULT_INDEX_QUEUE_HOOKS === '1';
}

function filePathFromHookInput(input) {
  return input?.tool_input?.file_path
    || input?.tool_input?.path
    || input?.input?.file_path
    || input?.input?.path
    || input?.filePath
    || null;
}

function relativePathInsideVault(vaultRoot, filePath) {
  if (!vaultRoot || !filePath) return null;
  const root = resolve(vaultRoot);
  const abs = resolve(filePath);
  const rel = normalizeRelativePath(relative(root, abs));
  if (!rel || rel === '.' || rel.startsWith('..')) return null;
  return rel;
}

function isManagedVaultIndexDocument(relPath) {
  const parts = normalizeRelativePath(relPath).split('/').filter(Boolean);
  const basename = parts.at(-1)?.toLowerCase();
  return parts.length >= 3 && isParaRootName(parts[0]) && (basename === 'index.md' || basename === 'log.md');
}

function deny(reason, message, log) {
  log?.(`[vault-index] PreToolUse denied: ${reason}`);
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      reason: message,
    },
  };
}

export function classifyVaultIndexWriteIntent(input, env = process.env) {
  if (env.ORION_VAULT_INDEX_QUEUE_HOOKS !== '1') {
    return { action: 'allow', reason: 'disabled' };
  }

  const vaultRoot = env.ORION_VAULT_ROOT;
  const filePath = filePathFromHookInput(input);
  const rel = relativePathInsideVault(vaultRoot, filePath);
  if (!rel) {
    return { action: 'allow', reason: 'outside-vault' };
  }

  const policy = classifyVaultIndexPath(rel);
  if (policy.excluded) {
    return {
      action: 'deny',
      reason: policy.reason,
      relPath: rel,
      message:
        `Blocked: "${rel}" is excluded from vault-index maintenance (${policy.reason}). ` +
        'Do not write session logs, generated maintenance state, hidden/noisy files, or secret-like files from an agent write hook.',
    };
  }

  if (isManagedVaultIndexDocument(rel)) {
    return {
      action: 'deny',
      reason: 'managed-vault-index-document',
      relPath: rel,
      message:
        `Blocked: "${rel}" is a managed vault-index document. ` +
        'Use `orion para index repair --write` so evidence validation, backups, and managed-region boundaries are applied.',
    };
  }

  return { action: 'allow', reason: 'material-vault-write', relPath: rel };
}

export function createVaultIndexPreToolUseGuard({ log = () => {} } = {}) {
  return {
    matcher: 'Write|Edit',
    hooks: [
      async (input) => {
        if (!enabled()) return {};
        const decision = classifyVaultIndexWriteIntent(input);
        if (decision.action !== 'deny') return {};
        return deny(decision.reason, decision.message, log);
      },
    ],
  };
}
