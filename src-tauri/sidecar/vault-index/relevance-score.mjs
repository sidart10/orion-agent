import {
  classifyFileKind,
  classifyVaultIndexPath,
  isGeneratedVaultIndexPath,
  normalizeRelativePath,
} from './ignore-rules.mjs';

export function scoreVaultIndexChange(event) {
  const path = normalizeRelativePath(event?.path || event?.filePath || '');
  const classification = classifyVaultIndexPath(path, { isDirectory: Boolean(event?.isDirectory) });
  if (event?.kind === 'generated_vault_index_write') {
    return { score: -5, action: 'skip', reasons: ['generated-vault-index-write'] };
  }
  if (!path || classification.excluded || isGeneratedVaultIndexPath(path) || event?.generated === true) {
    return { score: 0, action: 'skip', reasons: [classification.reason || 'generated-or-empty'] };
  }

  let score = 0;
  const reasons = [];
  if (event?.manual === true) {
    score += 6;
    reasons.push('manual');
  }
  if (event?.entityEvent || ['entity_created', 'entity_archived', 'entity_restored'].includes(event?.kind)) {
    score += 5;
    reasons.push('entity-event');
  }
  if (['file_added', 'file_removed', 'file_moved', 'added', 'removed', 'moved', 'renamed'].includes(event?.kind)) {
    score += 4;
    reasons.push(event.kind);
  }
  if (event?.kind === 'frontmatter_updated' || event?.frontmatterChanged) {
    score += 2;
    reasons.push('frontmatter');
  }
  if (event?.kind === 'metadata_updated') {
    score += 1;
    reasons.push('metadata');
  }
  const fileKind = classifyFileKind(path);
  if (['markdown', 'manifest', 'html', 'pdf', 'data', 'media', 'text'].includes(fileKind)) {
    score += 3;
    reasons.push(`material:${fileKind}`);
  }
  if (score === 0) {
    score = 1;
    reasons.push('minor');
  }
  return { score, action: classifyVaultIndexQueueAction(score, { manual: event?.manual }), reasons };
}

export function classifyVaultIndexQueueAction(score, options = {}) {
  if (options.manual) return 'run-immediately';
  if (score == null || score <= 2) return 'noop';
  if (score <= 5) return 'mark-stale';
  return 'enqueue-soon';
}
