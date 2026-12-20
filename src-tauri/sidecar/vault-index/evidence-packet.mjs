import { createHash } from 'node:crypto';
import { VAULT_INDEX_POLICY_VERSION } from './ignore-rules.mjs';

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function buildVaultIndexEvidencePacket(scan, options = {}) {
  const maxEntries = options.maxEntries ?? 120;
  const maxSnippets = options.maxSnippets ?? 24;
  const events = Array.isArray(options.events) ? options.events : Array.isArray(options.logEvents) ? options.logEvents : Array.isArray(options.eventFacts) ? options.eventFacts : [];
  const legacyShape = 'relativePath' in (scan.bundle || {}) || 'deniedCounts' in scan;
  const rawEntries = (scan.entries || []).filter((entry) => entry.kind !== 'log');
  const entries = rawEntries.slice(0, maxEntries).map((entry) => ({
    evidenceId: entry.evidenceId || `file:${sha256(stableStringify([entry.relativePath || entry.path, entry.hash])).slice(0, 16)}`,
    kind: entry.kind,
    path: entry.path || entry.relativePath,
    relativePath: entry.relativePath || entry.path,
    title: entry.title,
    description: entry.description,
    size: entry.size,
    mtimeMs: entry.mtimeMs,
    hash: entry.hash,
  }));
  const observedDeniedCounts = {
    secret: (scan.denied || []).filter((item) => item.category === 'secret').length,
    secretLike: (scan.denied || []).filter((item) => item.category === 'secret').length,
    sessionLog: [...(scan.denied || []), ...(scan.omittedFolders || [])].filter((item) => item.category === 'session-log').length,
    noisy: [...(scan.denied || []), ...(scan.omittedFolders || [])].filter((item) => item.category === 'noisy').length,
    internal: [...(scan.denied || []), ...(scan.omittedFolders || [])].filter((item) => item.category === 'internal' || item.category === 'hidden').length,
  };
  const legacyCounts = scan.deniedCounts || {};
  const deniedCounts = legacyShape
    ? {
        secret: Math.max(legacyCounts.secretLike || 0, observedDeniedCounts.secret),
        secretLike: Math.max(legacyCounts.secretLike || 0, observedDeniedCounts.secretLike),
        sessionLog: Math.max(legacyCounts.sessionLog || 0, observedDeniedCounts.sessionLog),
        noisy: Math.max(legacyCounts.noisy || 0, observedDeniedCounts.noisy),
        internal: Math.max(legacyCounts.internal || 0, observedDeniedCounts.internal),
      }
    : observedDeniedCounts;
  const packet = {
    policyVersion: VAULT_INDEX_POLICY_VERSION,
    generatedAt: options.generatedAt || new Date().toISOString(),
    bundle: {
      id: scan.bundle.id || scan.bundle.stableId,
      stableId: scan.bundle.stableId || scan.bundle.id,
      path: scan.bundle.path || scan.bundle.relativePath,
      relativePath: scan.bundle.relativePath || scan.bundle.path,
      category: scan.bundle.category,
      entityType: scan.bundle.entityType,
      name: scan.bundle.name,
      manifestPath: scan.bundle.manifest.path,
      hasManagedContents: Boolean(scan.bundle.manifest.hasManagedContents || scan.managedContents?.present),
      hasLog: Boolean(scan.bundle.log?.exists),
    },
    manifest: {
      parseIssues: scan.bundle.manifest.parseIssues || scan.issues || [],
      managedContents: scan.bundle.manifest.managedContents || scan.managedContents?.text || '',
      bodyLength: scan.bundle.manifest.bodyLength || 0,
    },
    entries,
    snippets: (scan.snippets || []).slice(0, maxSnippets),
    events,
    eventFacts: events,
    denied: {
      count: scan.denied?.length || 0,
      byReason: countBy(scan.denied || [], 'reason'),
      examples: (scan.denied || []).slice(0, 12).map(sanitizeDeniedExample),
    },
    omittedFolders: {
      count: scan.omittedFolders?.length || 0,
      byReason: countBy(scan.omittedFolders || [], 'reason'),
      examples: (scan.omittedFolders || []).slice(0, 12),
    },
    deniedCounts,
    current: {
      hasIndex: Boolean(scan.bundle.manifest.path),
      managedContentsPresent: Boolean(scan.bundle.manifest.hasManagedContents || scan.managedContents?.present),
      managedContentsEmpty: !Boolean(scan.bundle.manifest.managedContents || scan.managedContents?.text),
      hasLog: Boolean(scan.bundle.log?.exists),
    },
    parseIssues: scan.bundle.manifest.parseIssues || scan.issues || [],
    excludedSessionSources: [...(scan.denied || []), ...(scan.omittedFolders || [])].filter((item) => item.category === 'session-log'),
    sessionLogExclusion: {
      excluded: deniedCounts.sessionLog > 0,
      policy: 'session logs, chat transcripts, lifecycle caches, .orion/logs, and raw agent activity are never evidence',
    },
    sessionLogPolicy: {
      excluded: deniedCounts.sessionLog > 0,
    },
    truncated: Boolean(scan.truncated),
  };
  const hashInput = {
    policyVersion: packet.policyVersion,
    bundle: {
      id: packet.bundle.id,
      path: packet.bundle.path,
      name: packet.bundle.name,
    },
    entries: packet.entries.map((entry) => [entry.path, entry.hash]),
    events: packet.events.map((event) => [event.eventId, event.evidenceId, event.kind, event.affectedPaths]),
    deniedCounts: packet.deniedCounts,
  };
  packet.evidenceHash = `sha256:${sha256(stableStringify(hashInput))}`;
  return packet;
}

export function summarizeEvidencePacket(packet) {
  return {
    evidenceHash: packet.evidenceHash,
    bundle: packet.bundle,
    entryCount: packet.entries.length,
    entries: packet.entries.length,
    deniedCounts: packet.deniedCounts,
    sessionLogExcluded: packet.sessionLogExclusion.excluded,
    issueCount: packet.parseIssues.length,
  };
}

function countBy(rows, key) {
  const counts = {};
  for (const row of rows) {
    const value = row?.[key] || 'unknown';
    counts[value] = (counts[value] || 0) + 1;
  }
  return counts;
}

function sanitizeDeniedExample(row) {
  if (row?.category !== 'secret') return row;
  return {
    reason: row.reason || 'secret-like-path',
    category: row.category,
  };
}

export function collectEvidenceIds(packet) {
  const ids = new Set();
  for (const entry of packet.entries || []) ids.add(entry.evidenceId);
  for (const snippet of packet.snippets || []) ids.add(snippet.evidenceId);
  for (const event of packet.events || []) ids.add(event.evidenceId || event.eventId);
  for (const event of packet.eventFacts || []) ids.add(event.evidenceId || event.eventId);
  return ids;
}

export function collectEvidencePaths(packet) {
  const paths = new Set();
  for (const entry of packet.entries || []) {
    paths.add(entry.path);
    if (entry.relativePath) paths.add(entry.relativePath);
  }
  for (const snippet of packet.snippets || []) paths.add(snippet.path);
  for (const event of packet.events || []) {
    for (const path of event.affectedPaths || []) paths.add(path);
  }
  for (const event of packet.eventFacts || []) {
    for (const path of event.affectedPaths || []) paths.add(path);
  }
  return paths;
}
