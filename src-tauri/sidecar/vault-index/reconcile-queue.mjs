import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { classifyVaultIndexQueueAction, scoreVaultIndexChange } from './relevance-score.mjs';

export function queuePath(vaultRoot) {
  return join(vaultRoot, '.orion', 'vault-index-maintenance', 'queue', 'pending.json');
}

export function readReconcileQueue(vaultRoot) {
  const path = queuePath(vaultRoot);
  if (!existsSync(path)) return { version: 1, items: [] };
  return JSON.parse(readFileSync(path, 'utf-8'));
}

export function writeReconcileQueue(vaultRoot, queue) {
  const path = queuePath(vaultRoot);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(queue, null, 2), 'utf-8');
  return path;
}

export function enqueueVaultIndexMaintenance(vaultRoot, eventOrBundlePath, maybeChanges) {
  const event = Array.isArray(maybeChanges)
    ? { bundlePath: eventOrBundlePath, changes: maybeChanges }
    : eventOrBundlePath;
  const changes = event.changes || [event];
  const scoredChanges = changes
    .map((change) => scoreVaultIndexChange(change))
    .filter((result) => result && result.action !== 'skip' && result.score > 0);
  const score = scoredChanges.reduce((sum, result) => sum + result.score, 0);
  const action = classifyVaultIndexQueueAction(score, { manual: event.manual });
  const reasons = [...new Set(scoredChanges.flatMap((result) => result.reasons || []))];
  const scored = { score, action, reasons };
  if (action === 'noop') {
    return { enqueued: false, scored };
  }
  const queue = readReconcileQueue(vaultRoot);
  const bundlePath = event.bundlePath || event.path || event.filePath;
  const existing = queue.items.find((item) => item.bundlePath === bundlePath);
  if (existing) {
    existing.score = Math.max(existing.score, score);
    existing.action = classifyVaultIndexQueueAction(existing.score);
    existing.reasons = [...new Set([...(existing.reasons || []), ...reasons])];
    existing.updatedAt = new Date().toISOString();
  } else {
    queue.items.push({
      bundlePath,
      score,
      action,
      reasons,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  }
  writeReconcileQueue(vaultRoot, queue);
  return { enqueued: true, scored, queue };
}
