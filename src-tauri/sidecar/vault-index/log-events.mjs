import { createHash } from 'node:crypto';

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

function isGeneratedOnlyPath(path) {
  const name = String(path || '').split('/').at(-1)?.toLowerCase();
  return name === 'index.md' || name === 'log.md';
}

function eventId(kind, payload) {
  return `sha256:${sha256(`${kind}:${JSON.stringify(payload)}`)}`;
}

export function buildLogEventsFromSnapshotDiff(diff, options = {}) {
  const date = options.date || new Date().toISOString().slice(0, 10);
  const events = [];

  for (const file of diff.added || []) {
    if (isGeneratedOnlyPath(file.path)) continue;
    events.push(makeEvent('Added', date, [file.path], file.hash, `Added ${file.path}.`));
  }
  for (const file of diff.removed || []) {
    if (isGeneratedOnlyPath(file.path)) continue;
    events.push(makeEvent('Removed', date, [file.path], file.hash, `Removed ${file.path}.`));
  }
  for (const change of diff.updated || []) {
    if (isGeneratedOnlyPath(change.after.path)) continue;
    events.push(makeEvent('Updated', date, [change.after.path], change.after.hash, `Updated ${change.after.path}.`));
  }
  for (const move of diff.moved || []) {
    if (isGeneratedOnlyPath(move.from.path) || isGeneratedOnlyPath(move.to.path)) continue;
    events.push(makeEvent('Moved', date, [move.from.path, move.to.path], move.to.hash, `Moved ${move.from.path} to ${move.to.path}.`));
  }

  return events;
}

export function snapshotFromScan(scan) {
  return {
    version: 1,
    bundleId: scan.bundle.id || scan.bundle.stableId,
    bundlePath: scan.bundle.path || scan.bundle.relativePath,
    files: (scan.entries || [])
      .filter((entry) => entry.kind !== 'folder')
      .map((entry) => ({
        path: entry.relativePath || entry.path,
        hash: entry.hash,
        size: entry.size,
        mtimeMs: entry.mtimeMs,
        kind: entry.kind,
      }))
      .sort((a, b) => a.path.localeCompare(b.path)),
  };
}

export function diffSnapshotToEvents(previous, next, options = {}) {
  return buildLogEventsFromSnapshotDiff(diffSnapshotsCompat(previous, next), options);
}

function diffSnapshotsCompat(previous, next) {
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

function makeEvent(kind, date, affectedPaths, hash, summary) {
  const id = eventId(kind, { date, affectedPaths, hash });
  return {
    eventId: id,
    evidenceId: `event:${id.slice('sha256:'.length, 'sha256:'.length + 16)}`,
    kind,
    date,
    affectedPaths,
    summary,
  };
}

export function dedupeLogEvents(events, existingEventIds = []) {
  const existing = new Set(existingEventIds);
  const seen = new Set();
  return (events || []).filter((event) => {
    if (!event?.eventId || existing.has(event.eventId) || seen.has(event.eventId)) return false;
    seen.add(event.eventId);
    return true;
  });
}
