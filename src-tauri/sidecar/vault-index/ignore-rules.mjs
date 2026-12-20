import { relative, sep } from 'node:path';

export const VAULT_INDEX_POLICY_VERSION = 'vault-index-policy-v1';

const PARA_ROOTS = new Set(['Projects', 'Areas', 'Resources', 'Archive', 'Inbox']);

const NOISY_DIRS = new Set([
  '.cache',
  '.git',
  '.next',
  '.orion',
  '.workflow',
  'coverage',
  'dist',
  'build',
  'out',
  'node_modules',
  'target',
  '__pycache__',
]);

const SESSION_LOG_DIRS = new Set([
  'session-logs',
  'session_logs',
  'transcripts',
  'chat-history',
  'chat_history',
  'lifecycle-cache',
  'lifecycle_cache',
]);

const SECRET_FILE_RE =
  /(^\.env($|\.)|\.pem$|\.key$|\.p12$|\.pfx$|id_rsa$|id_ed25519$|credentials\.json$|secrets?\.ya?ml$|token\.json$)/i;

const TEXT_SNIPPET_EXTS = new Set([
  '.md',
  '.markdown',
  '.txt',
  '.text',
  '.html',
  '.htm',
  '.json',
  '.yaml',
  '.yml',
  '.csv',
  '.tsv',
]);

const SCRIPT_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.py', '.rs', '.sh']);
const MEDIA_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.mp4', '.mov', '.webm', '.mp3', '.wav', '.flac']);
const DATA_EXTS = new Set(['.json', '.yaml', '.yml', '.csv', '.tsv', '.toml', '.xml']);

export function toPosixPath(path) {
  return String(path || '').split(sep).join('/').replace(/\\/g, '/');
}

export function normalizeRelativePath(path) {
  return toPosixPath(path).replace(/^\/+/, '').replace(/\/+/g, '/');
}

export function relativeToVault(vaultRoot, absPath) {
  return normalizeRelativePath(relative(vaultRoot, absPath));
}

export function isParaRootName(name) {
  return PARA_ROOTS.has(name);
}

export function isSessionLogLikePath(path) {
  const rel = normalizeRelativePath(path).toLowerCase();
  const parts = rel.split('/').filter(Boolean);
  if (rel.includes('.orion/logs/')) return true;
  if (rel === '.orion/logs') return true;
  return parts.some((part) => SESSION_LOG_DIRS.has(part));
}

export function isSecretLikePath(path) {
  const parts = normalizeRelativePath(path).split('/').filter(Boolean);
  return parts.some((part) => SECRET_FILE_RE.test(part));
}

export function isGeneratedVaultIndexPath(path) {
  const rel = normalizeRelativePath(path);
  return rel.startsWith('.orion/vault-index-maintenance/')
    || rel.startsWith('.orion/backups/vault-index-maintenance/');
}

export function classifyVaultIndexPath(path, options = {}) {
  const rel = normalizeRelativePath(path);
  const parts = rel.split('/').filter(Boolean);
  const basename = parts.at(-1) || '';

  if (!rel || rel === '.') {
    return { excluded: false, reason: null, category: 'root' };
  }

  if (isSessionLogLikePath(rel)) {
    return { excluded: true, reason: 'session-log-source', category: 'session-log' };
  }

  if (isGeneratedVaultIndexPath(rel)) {
    return { excluded: true, reason: 'generated-vault-index-state', category: 'internal' };
  }

  if (isSecretLikePath(rel)) {
    return { excluded: true, reason: 'secret-like-path', category: 'secret' };
  }

  for (const part of parts) {
    if (NOISY_DIRS.has(part)) {
      return { excluded: true, reason: `noisy-internal:${part}`, category: 'noisy' };
    }
  }

  if (options.isDirectory && basename.startsWith('.') && basename !== '.') {
    return { excluded: true, reason: 'hidden-directory', category: 'hidden' };
  }

  if (!options.isDirectory && basename.startsWith('.') && basename !== '.keep') {
    return { excluded: true, reason: 'hidden-file', category: 'hidden' };
  }

  return { excluded: false, reason: null, category: 'included' };
}

export function shouldExcludeVaultIndexPath(path, options = {}) {
  return classifyVaultIndexPath(path, options).excluded;
}

export function isTextSnippetCandidate(path) {
  const rel = normalizeRelativePath(path).toLowerCase();
  const dot = rel.lastIndexOf('.');
  const ext = dot >= 0 ? rel.slice(dot) : '';
  return TEXT_SNIPPET_EXTS.has(ext);
}

export function classifyFileKind(path) {
  const rel = normalizeRelativePath(path).toLowerCase();
  const name = rel.split('/').at(-1) || '';
  const dot = name.lastIndexOf('.');
  const ext = dot >= 0 ? name.slice(dot) : '';

  if (name === 'index.md') return 'manifest';
  if (name === 'log.md') return 'log';
  if (ext === '.md' || ext === '.markdown') return 'markdown';
  if (ext === '.html' || ext === '.htm') return 'html';
  if (ext === '.pdf') return 'pdf';
  if (MEDIA_EXTS.has(ext)) return 'media';
  if (DATA_EXTS.has(ext)) return 'data';
  if (SCRIPT_EXTS.has(ext)) return 'script';
  if (TEXT_SNIPPET_EXTS.has(ext)) return 'text';
  return 'other';
}

export function isVaultIndexLogPath(path) {
  return normalizeRelativePath(path).split('/').at(-1)?.toLowerCase() === 'log.md';
}
