import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

function safeId(id) {
  return String(id || 'bundle').replace(/[^a-zA-Z0-9_.-]+/g, '_').slice(0, 120);
}

export function snapshotPathFor(vaultRoot, bundleId) {
  return join(vaultRoot, '.orion', 'vault-index-maintenance', 'snapshots', `${safeId(bundleId)}.json`);
}

export function loadSnapshot(vaultRoot, bundleId) {
  const path = snapshotPathFor(vaultRoot, bundleId);
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, 'utf-8'));
}

export function saveSnapshot(vaultRoot, bundleId, snapshot) {
  if (snapshot === undefined && bundleId && typeof bundleId === 'object') {
    snapshot = bundleId;
    bundleId = snapshot.bundleId;
  }
  const path = snapshotPathFor(vaultRoot, bundleId);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(snapshot, null, 2), 'utf-8');
  return path;
}

export function buildSnapshotFromScan(scan, options = {}) {
  return {
    version: 1,
    bundleId: scan.bundle.id,
    bundlePath: scan.bundle.path,
    createdAt: options.createdAt || new Date().toISOString(),
    files: scan.entries
      .filter((entry) => entry.kind !== 'folder')
      .map((entry) => ({
        path: entry.path,
        hash: entry.hash,
        size: entry.size,
        mtimeMs: entry.mtimeMs,
        kind: entry.kind,
      }))
      .sort((a, b) => a.path.localeCompare(b.path)),
  };
}

export const createSnapshotFromScan = buildSnapshotFromScan;

export function diffSnapshots(previous, next) {
  const prevFiles = new Map((previous?.files || []).map((file) => [file.path, file]));
  const nextFiles = new Map((next?.files || []).map((file) => [file.path, file]));
  const added = [];
  const removed = [];
  const updated = [];

  for (const [path, file] of nextFiles) {
    const before = prevFiles.get(path);
    if (!before) added.push(file);
    else if (before.hash !== file.hash || before.size !== file.size) updated.push({ before, after: file });
  }
  for (const [path, file] of prevFiles) {
    if (!nextFiles.has(path)) removed.push(file);
  }

  const moved = [];
  for (const add of [...added]) {
    const remove = removed.find((candidate) => candidate.hash === add.hash && candidate.size === add.size);
    if (remove) {
      moved.push({ from: remove, to: add });
      added.splice(added.indexOf(add), 1);
      removed.splice(removed.indexOf(remove), 1);
    }
  }

  return { added, removed, updated, moved };
}
