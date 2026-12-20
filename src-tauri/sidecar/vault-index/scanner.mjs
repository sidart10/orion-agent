import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  statSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { readManifest } from '../para/manifest-frontmatter.mjs';
import {
  classifyFileKind,
  classifyVaultIndexPath,
  isParaRootName,
  isTextSnippetCandidate,
  normalizeRelativePath,
  relativeToVault,
  toPosixPath,
  VAULT_INDEX_POLICY_VERSION,
} from './ignore-rules.mjs';
import { metadataFromPath, parseMetadataFromText } from './entry-metadata.mjs';

const PARA_ENTITY_ROOTS = new Set(['Projects', 'Areas', 'Resources']);
const CATEGORY_ROOTS = new Set(['Projects', 'Areas', 'Resources', 'Archive', 'Inbox']);
const MANAGED_CONTENTS_RE = /<!--\s*orion:contents:start\b[\s\S]*?-->([\s\S]*?)<!--\s*orion:contents:end\s*-->/m;
const MANAGED_LOG_EVENT_RE = /<!--\s*orion:log-event\b[^>]*id="([^"]+)"[^>]*-->/g;

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

function readSmallText(path, limitBytes) {
  const buf = readFileSync(path);
  const truncated = buf.length > limitBytes;
  return {
    text: buf.subarray(0, limitBytes).toString('utf-8'),
    truncated,
  };
}

function safeStat(path) {
  try {
    return statSync(path);
  } catch {
    return null;
  }
}

function resolveInputPath(vaultRoot, inputPath) {
  if (!inputPath) return resolve(vaultRoot);
  return isAbsolute(inputPath) ? resolve(inputPath) : resolve(vaultRoot, inputPath);
}

function hasManifest(dir) {
  return existsSync(join(dir, 'index.md')) || existsSync(join(dir, '_meta.yaml'));
}

function categoryForRel(relPath) {
  const first = normalizeRelativePath(relPath).split('/')[0];
  return isParaRootName(first) ? first : null;
}

function entityTypeForCategory(category) {
  switch (category) {
    case 'Projects': return 'project';
    case 'Areas': return 'area';
    case 'Resources': return 'resource';
    case 'Archive': return 'archive';
    case 'Inbox': return 'inbox';
    default: return 'category';
  }
}

function bundleRelForPath(vaultRoot, absPath) {
  let target = absPath;
  if (existsSync(target) && lstatSync(target).isFile()) target = dirname(target);
  const rel = normalizeRelativePath(relative(vaultRoot, target));
  const parts = rel.split('/').filter(Boolean);
  if (parts.length === 0) return '';
  const [category] = parts;

  if (PARA_ENTITY_ROOTS.has(category)) {
    return parts.length >= 2 ? `${category}/${parts[1]}` : category;
  }

  if (category === 'Inbox') {
    return parts.length >= 2 ? `Inbox/${parts[1]}` : 'Inbox';
  }

  if (category === 'Archive') {
    let cursor = target;
    while (cursor.startsWith(join(vaultRoot, 'Archive'))) {
      if (hasManifest(cursor)) return relativeToVault(vaultRoot, cursor);
      const parent = dirname(cursor);
      if (parent === cursor) break;
      cursor = parent;
    }
    return parts.length >= 2 ? `Archive/${parts[1]}` : 'Archive';
  }

  return rel;
}

function bundleIdFromManifest(manifestData, relPath) {
  const id = typeof manifestData?.id === 'string' && manifestData.id.trim()
    ? manifestData.id.trim()
    : null;
  return id || `path:${sha256(relPath || 'vault-root').slice(0, 16)}`;
}

function extractManagedLogEventIds(text) {
  const ids = [];
  for (const match of text.matchAll(MANAGED_LOG_EVENT_RE)) ids.push(match[1]);
  return ids;
}

function stripManagedIndexContents(text) {
  return String(text || '').replace(MANAGED_CONTENTS_RE, '').replace(/\n{3,}/g, '\n\n').trim();
}

function evidenceBytesForFile(raw, kind) {
  if (kind === 'manifest') return stripManagedIndexContents(raw.toString('utf-8'));
  if (kind === 'log') return '';
  return raw;
}

function snippetTextForFile(raw, kind, maxBytes) {
  if (kind === 'log') return null;
  const text = kind === 'manifest'
    ? stripManagedIndexContents(raw.toString('utf-8'))
    : raw.subarray(0, maxBytes).toString('utf-8');
  return {
    text: text.slice(0, maxBytes),
    truncated: Buffer.byteLength(text) > maxBytes,
  };
}

function readManifestState(bundlePath) {
  const indexPath = join(bundlePath, 'index.md');
  const metaPath = join(bundlePath, '_meta.yaml');
  const parseIssues = [];
  let manifestPath = null;
  let manifest = null;
  let body = '';
  let managedContents = null;

  if (existsSync(indexPath)) {
    manifestPath = indexPath;
    const raw = readFileSync(indexPath, 'utf-8');
    const parsed = readManifest(raw);
    manifest = parsed.data;
    body = parsed.body;
    const frontmatterFenceCount = (raw.match(/^---\s*$/gm) || []).length;
    if (!manifest) parseIssues.push({ path: 'index.md', issue: 'manifest-frontmatter-unparseable' });
    if (frontmatterFenceCount > 2) parseIssues.push({ path: 'index.md', issue: 'possible-double-frontmatter' });
    const managed = raw.match(MANAGED_CONTENTS_RE);
    managedContents = managed ? managed[1].trim() : null;
  } else if (existsSync(metaPath)) {
    manifestPath = metaPath;
    const raw = readFileSync(metaPath, 'utf-8');
    const parsed = readManifest(raw);
    manifest = parsed.data;
    if (!manifest) parseIssues.push({ path: '_meta.yaml', issue: 'manifest-yaml-unparseable' });
  } else {
    parseIssues.push({ path: 'index.md', issue: 'missing-manifest' });
  }

  const logPath = join(bundlePath, 'log.md');
  const logState = existsSync(logPath)
    ? {
        exists: true,
        managedEventIds: extractManagedLogEventIds(readFileSync(logPath, 'utf-8')),
      }
    : { exists: false, managedEventIds: [] };

  return {
    manifestPath,
    manifest,
    body,
    managedContents,
    log: logState,
    parseIssues,
  };
}

function scanDirectory(bundleAbsPath, vaultRoot, options) {
  const {
    maxEntries = 250,
    maxSnippetBytes = 1600,
    maxFileBytes = 256_000,
  } = options;
  const entries = [];
  const snippets = [];
  const denied = [];
  const omittedFolders = [];
  let truncated = false;

  function visit(dir) {
    if (truncated) return;
    let children = [];
    try {
      children = readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      denied.push({
        path: relativeToVault(vaultRoot, dir),
        reason: `unreadable:${err.code || 'error'}`,
      });
      return;
    }

    children.sort((a, b) => a.name.localeCompare(b.name));
    for (const child of children) {
      const abs = join(dir, child.name);
      const rel = relativeToVault(vaultRoot, abs);
      const classification = classifyVaultIndexPath(rel, { isDirectory: child.isDirectory() });

      if (classification.excluded) {
        const record = { path: rel, reason: classification.reason, category: classification.category };
        if (child.isDirectory()) {
          omittedFolders.push(record);
          if (child.name === '.orion' && existsSync(join(abs, 'logs'))) {
            omittedFolders.push({
              path: `${rel}/logs`,
              reason: 'session-log-source',
              category: 'session-log',
            });
          }
        } else {
          denied.push(record);
        }
        continue;
      }

      if (entries.length >= maxEntries) {
        truncated = true;
        return;
      }

      if (child.isDirectory()) {
        entries.push({
          evidenceId: `folder:${sha256(rel).slice(0, 16)}`,
          kind: 'folder',
          path: rel,
          title: basename(abs),
        });
        visit(abs);
        continue;
      }

      if (!child.isFile()) continue;
      const stats = safeStat(abs);
      if (!stats) continue;
      const kind = classifyFileKind(rel);
      const raw = readFileSync(abs);
      const hash = sha256(evidenceBytesForFile(raw, kind));
      const entry = {
        evidenceId: `file:${sha256(`${rel}\0${hash}`).slice(0, 16)}`,
        kind,
        path: rel,
        size: stats.size,
        mtimeMs: Math.floor(stats.mtimeMs),
        hash: `sha256:${hash}`,
        title: basename(abs),
        description: null,
      };

      if (stats.size <= maxFileBytes && isTextSnippetCandidate(rel)) {
        const snippet = snippetTextForFile(raw, kind, maxSnippetBytes);
        if (snippet) {
          const meta = parseMetadataFromText(snippet.text, rel);
          entry.title = meta.title || entry.title;
          entry.description = meta.description;
          snippets.push({
            evidenceId: entry.evidenceId,
            path: rel,
            text: snippet.text,
            truncated: snippet.truncated,
          });
        }
      } else {
        Object.assign(entry, metadataFromPath(rel));
      }

      entries.push(entry);
    }
  }

  visit(bundleAbsPath);
  return { entries, snippets, denied, omittedFolders, truncated };
}

export function discoverVaultBundles(vaultRoot, options = {}) {
  if (vaultRoot && typeof vaultRoot === 'object') {
    options = vaultRoot;
    vaultRoot = options.vaultRoot;
  }
  const root = resolve(vaultRoot);
  if (!existsSync(root)) return [];

  if (options.path) {
    const abs = resolveInputPath(root, options.path);
    const rel = bundleRelForPath(root, abs);
    return [{ absPath: join(root, rel), relPath: rel, absolutePath: join(root, rel), relativePath: rel }];
  }

  const bundles = [];
  for (const category of CATEGORY_ROOTS) {
    const categoryAbs = join(root, category);
    if (!existsSync(categoryAbs) || !lstatSync(categoryAbs).isDirectory()) continue;
    bundles.push({ absPath: categoryAbs, relPath: category });

    if (PARA_ENTITY_ROOTS.has(category) || category === 'Inbox') {
      for (const entry of readdirSync(categoryAbs, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          bundles.push({
            absPath: join(categoryAbs, entry.name),
            relPath: `${category}/${entry.name}`,
          });
        }
      }
    }
  }

  const archiveAbs = join(root, 'Archive');
  if (existsSync(archiveAbs)) {
    const stack = [archiveAbs];
    while (stack.length > 0) {
      const dir = stack.pop();
      for (const child of readdirSync(dir, { withFileTypes: true })) {
        if (!child.isDirectory()) continue;
        const abs = join(dir, child.name);
        const rel = relativeToVault(root, abs);
        if (classifyVaultIndexPath(rel, { isDirectory: true }).excluded) continue;
        if (hasManifest(abs)) bundles.push({ absPath: abs, relPath: rel });
        stack.push(abs);
      }
    }
  }

  const seen = new Set();
  return bundles
    .filter((bundle) => existsSync(bundle.absPath))
    .filter((bundle) => {
      const key = bundle.relPath || '.';
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((bundle) => ({
      ...bundle,
      absolutePath: bundle.absPath,
      relativePath: bundle.relPath,
    }))
    .sort((a, b) => a.relPath.localeCompare(b.relPath));
}

export function scanVaultBundle(vaultRoot, options = {}) {
  if (vaultRoot && typeof vaultRoot === 'object') {
    options = vaultRoot;
    vaultRoot = options.vaultRoot;
  }
  const root = resolve(vaultRoot);
  const bundleAbsPath = options.path
    ? join(root, bundleRelForPath(root, resolveInputPath(root, options.path)))
    : root;
  const bundleRelPath = normalizeRelativePath(relative(root, bundleAbsPath));
  if (!existsSync(bundleAbsPath)) {
    throw new Error(`Bundle path does not exist: ${toPosixPath(bundleAbsPath)}`);
  }
  if (!lstatSync(bundleAbsPath).isDirectory()) {
    throw new Error(`Bundle path is not a directory: ${toPosixPath(bundleAbsPath)}`);
  }

  const manifestState = readManifestState(bundleAbsPath);
  const { entries, snippets, denied, omittedFolders, truncated } =
    scanDirectory(bundleAbsPath, root, options);
  const category = categoryForRel(bundleRelPath);
  const bundle = {
    id: bundleIdFromManifest(manifestState.manifest, bundleRelPath),
    stableId: bundleIdFromManifest(manifestState.manifest, bundleRelPath),
    path: bundleRelPath || '.',
    relativePath: bundleRelPath || '.',
    absPath: bundleAbsPath,
    absolutePath: bundleAbsPath,
    category,
    entityType: category ? entityTypeForCategory(category) : 'vault',
    name: manifestState.manifest?.name || manifestState.manifest?.title || basename(bundleAbsPath),
    manifest: {
      path: manifestState.manifestPath ? relativeToVault(root, manifestState.manifestPath) : null,
      data: manifestState.manifest,
      bodyLength: manifestState.body.length,
      hasManagedContents: Boolean(manifestState.managedContents),
      managedContents: manifestState.managedContents,
      parseIssues: manifestState.parseIssues,
    },
    log: manifestState.log,
  };

  return {
    policyVersion: VAULT_INDEX_POLICY_VERSION,
    vaultRoot: root,
    bundle,
    entries,
    snippets,
    denied,
    omittedFolders,
    truncated,
    stats: {
      entries: entries.length,
      snippets: snippets.length,
      denied: denied.length,
      omittedFolders: omittedFolders.length,
    },
  };
}

export function scanVault(vaultRoot, options = {}) {
  if (vaultRoot && typeof vaultRoot === 'object') {
    options = vaultRoot;
    vaultRoot = options.vaultRoot;
  }
  const bundles = discoverVaultBundles(vaultRoot, options);
  return bundles.map((bundle) => scanVaultBundle(vaultRoot, { ...options, path: bundle.relPath }));
}

function legacyDeniedCounts(scan) {
  const counts = {
    sessionLog: 0,
    secretLike: 0,
    noisy: 0,
    internal: 0,
    oversized: 0,
    unsupported: 0,
  };
  for (const row of [...(scan.denied || []), ...(scan.omittedFolders || [])]) {
    if (row.category === 'session-log' || String(row.path || '').includes('/.orion') || String(row.path || '') === '.orion') counts.sessionLog += 1;
    else if (row.category === 'secret') counts.secretLike += 1;
    else if (row.category === 'noisy') counts.noisy += 1;
    else counts.internal += 1;
  }
  return counts;
}

function legacyRelativeEntry(scan, entry) {
  const prefix = scan.bundle.path && scan.bundle.path !== '.' ? `${scan.bundle.path}/` : '';
  const relativePath = entry.path.startsWith(prefix) ? entry.path.slice(prefix.length) : entry.path;
  return {
    ...entry,
    relativePath,
    hash: String(entry.hash || '').replace(/^sha256:/, ''),
  };
}

export async function scanBundle(bundlePath, options = {}) {
  const vaultRoot = options.vaultRoot || bundlePath;
  const rel = relativeToVault(vaultRoot, bundlePath);
  const scan = scanVaultBundle(vaultRoot, { ...options, path: rel });
  const entries = scan.entries
    .filter((entry) => entry.kind !== 'folder')
    .filter((entry) => !['manifest', 'log'].includes(entry.kind))
    .map((entry) => legacyRelativeEntry(scan, entry));
  const issues = [];
  for (const issue of scan.bundle.manifest.parseIssues || []) {
    issues.push({ code: 'MANIFEST_PARSE_ERROR', severity: 'warning', path: issue.path, detail: issue.issue });
  }
  if (!scan.bundle.manifest.path) {
    issues.push({ code: 'MISSING_MANIFEST', severity: 'warning' });
  }
  if (!scan.bundle.manifest.hasManagedContents) {
    issues.push({ code: 'EMPTY_MANAGED_CONTENTS', severity: 'info' });
  }
  return {
    ...scan,
    bundle: {
      ...scan.bundle,
      stableId: scan.bundle.id,
      relativePath: scan.bundle.path,
      absolutePath: scan.bundle.absPath,
      manifest: {
        ...scan.bundle.manifest,
        format: scan.bundle.manifest.path?.endsWith('_meta.yaml') ? '_meta.yaml' : scan.bundle.manifest.path ? 'index.md' : 'none',
      },
    },
    entries,
    deniedCounts: legacyDeniedCounts(scan),
    omitted: [...(scan.denied || []), ...(scan.omittedFolders || [])],
    issues,
    managedContents: {
      present: scan.bundle.manifest.hasManagedContents,
      empty: !scan.bundle.manifest.managedContents,
      text: scan.bundle.manifest.managedContents || '',
    },
  };
}
