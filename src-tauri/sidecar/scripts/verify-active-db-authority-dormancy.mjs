#!/usr/bin/env node
// Spec 9 Ticket 3B bounded source/package attestation (post-cutover).
// The publication core is PACKAGED and reachable through exactly one runtime
// adapter; this attestor proves the exactly-one-reference boundary, the frozen
// core bytes, and the protocol-3 wire contract on both sides.
// Threat model: accidental or static drift. This is not a defense against an
// attacker who can modify the verifier and every frozen boundary together.

import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from '@babel/parser';

export const ACTIVE_DATABASE_DORMANCY_MANIFEST_RELATIVE =
  'src-tauri/dormant-sidecar/active-database-dormancy-manifest.json';

export const EXPECTED_ACTIVE_DATABASE_BOUNDARIES = Object.freeze(
  [
    ['src-tauri/sidecar/lib/active-database-authority.mjs', 'bundled-raw-authority-only'],
    ['src-tauri/sidecar/lib/active-database-publication-core.mjs', 'packaged-publication-core'],
    [
      'src-tauri/sidecar/lib/active-database-publication-runtime.mjs',
      'publication-runtime-adapter',
    ],
    [
      'src-tauri/sidecar/query/query-profile-authority-ingress.mjs',
      'protocol-3-raw-query-ingress',
    ],
    ['src-tauri/sidecar/sdk-runner.mjs', 'node-protocol-3-boundary'],
    [
      'src-tauri/src/db/active_database_publication.rs',
      'crate-rust-publication-state',
    ],
    ['src-tauri/src/db/mod.rs', 'rust-private-module-owner'],
    ['src-tauri/src/sidecar/events.rs', 'rust-protocol-3-boundary'],
    ['src-tauri/src/sidecar/types.rs', 'protocol-3-raw-query-options'],
    ['src-tauri/tauri.conf.json', 'tauri-resource-boundary'],
  ].map(([path, role]) => Object.freeze({ path, role })),
);

export const FROZEN_DORMANT_CORE_SHA256 =
  'be084ae216dc1d6e79c0c7d87b518ce8272b783db525f066b7f889f413e7c57a';
export const FROZEN_DORMANT_CORE_SIZE_BYTES = 33_246;

const RAW_AUTHORITY_RELATIVE = EXPECTED_ACTIVE_DATABASE_BOUNDARIES[0].path;
const CORE_RELATIVE = EXPECTED_ACTIVE_DATABASE_BOUNDARIES[1].path;
const RUNTIME_ADAPTER_RELATIVE = EXPECTED_ACTIVE_DATABASE_BOUNDARIES[2].path;
const QUERY_INGRESS_RELATIVE = EXPECTED_ACTIVE_DATABASE_BOUNDARIES[3].path;
const NODE_PROTOCOL_RELATIVE = EXPECTED_ACTIVE_DATABASE_BOUNDARIES[4].path;
const RUST_PUBLICATION_RELATIVE = EXPECTED_ACTIVE_DATABASE_BOUNDARIES[5].path;
const RUST_DB_RELATIVE = EXPECTED_ACTIVE_DATABASE_BOUNDARIES[6].path;
const RUST_PROTOCOL_RELATIVE = EXPECTED_ACTIVE_DATABASE_BOUNDARIES[7].path;
const QUERY_OPTIONS_RELATIVE = EXPECTED_ACTIVE_DATABASE_BOUNDARIES[8].path;
const TAURI_CONFIG_RELATIVE = EXPECTED_ACTIVE_DATABASE_BOUNDARIES[9].path;
const SIDECAR_RELATIVE = 'src-tauri/sidecar';
const RUST_SOURCE_RELATIVE = 'src-tauri/src';
const VERIFIER_RELATIVE =
  'src-tauri/sidecar/scripts/verify-active-db-authority-dormancy.mjs';
const ARTIFACT_SIDECAR_ANCHORS = Object.freeze([
  'sidecar/scripts/verify-active-db-authority-dormancy.mjs',
  'sidecar/lib/active-database-authority.mjs',
  'sidecar/lib/active-database-publication-core.mjs',
  'sidecar/lib/active-database-publication-runtime.mjs',
  'sidecar/sdk-runner.mjs',
]);
const ARTIFACT_NODE_ANCHORS = Object.freeze(['node/bin/node', 'node/bin/node.exe']);
const FACTORY_NAME = 'createActiveDatabasePublicationController';
const CORE_BASENAME = basename(CORE_RELATIVE);
// The packaged core may be referenced ONLY by the runtime adapter; any other
// source referencing the factory name, the core basename, or a dormant-era
// path is a boundary violation.
const CORE_REFERENCE_FRAGMENTS = Object.freeze([
  CORE_BASENAME,
  `dormant-sidecar/${CORE_BASENAME}`,
  CORE_RELATIVE,
]);
const ARTIFACT_CORE_RELATIVE = 'sidecar/lib/active-database-publication-core.mjs';
const ARTIFACT_ADAPTER_RELATIVE = 'sidecar/lib/active-database-publication-runtime.mjs';
const FACTORY_NAME_BYTES = Buffer.from(FACTORY_NAME);
const CORE_REFERENCE_BUFFERS = Object.freeze(
  CORE_REFERENCE_FRAGMENTS.map((fragment) => Buffer.from(fragment)),
);
const SOURCE_EXTENSIONS = new Set([
  '.cjs',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.mts',
  '.ts',
  '.tsx',
]);
const GENERATED_SOURCE_RESOURCE_ROOTS = new Set([
  '.env.bundle',
  'node/lib/node_modules/npm/',
  'sidecar/orion-pi-runtime/generated/',
  'sidecar/wasm/',
]);
const SKIP_DIRECTORY_NAMES = new Set(['.git']);
const SHA256 = /^[a-f0-9]{64}$/;
const MANIFEST_KEYS = Object.freeze([
  'schemaVersion',
  'threatModel',
  'entryCount',
  'entries',
]);
const ENTRY_KEYS = Object.freeze(['path', 'role', 'sha256', 'mode']);
const EXPECTED_BOUNDARY_MODE_BY_ROLE = Object.freeze(
  Object.fromEntries(
    EXPECTED_ACTIVE_DATABASE_BOUNDARIES.map(({ role }) => [role, '0644']),
  ),
);

function byteCompare(left, right) {
  return Buffer.compare(Buffer.from(left), Buffer.from(right));
}

function toPosix(value) {
  return value.split(sep).join('/');
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function exactObjectKeys(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const ownKeys = Reflect.ownKeys(value);
  return (
    ownKeys.length === keys.length &&
    ownKeys.every((key) => typeof key === 'string') &&
    keys.every((key) => Object.prototype.hasOwnProperty.call(value, key))
  );
}

function modeString(stat) {
  return (stat.mode & 0o777).toString(8).padStart(4, '0');
}

function violation(kind, path, detail) {
  return { kind, path: path ?? null, detail };
}

function freezeReport(report) {
  report.violations.sort((left, right) => {
    const pathOrder = byteCompare(left.path ?? '', right.path ?? '');
    return pathOrder === 0 ? byteCompare(left.kind, right.kind) : pathOrder;
  });
  for (const item of report.violations) Object.freeze(item);
  Object.freeze(report.violations);
  return Object.freeze(report);
}

function inspectArtifactPath(root, relativePath, expectedType) {
  const segments = relativePath.split('/');
  let current = root;
  for (let index = 0; index < segments.length; index += 1) {
    current = join(current, segments[index]);
    let stat;
    try {
      stat = lstatSync(current);
    } catch {
      return 'missing';
    }
    if (stat.isSymbolicLink()) return 'invalid';
    const final = index === segments.length - 1;
    if (!final && !stat.isDirectory()) return 'invalid';
    if (final) {
      if (expectedType === 'directory') return stat.isDirectory() ? 'valid' : 'invalid';
      return stat.isFile() ? 'valid' : 'invalid';
    }
  }
  return 'invalid';
}

function validateArtifactRootLayout(artifactRoot, violations) {
  const sidecarStatus = inspectArtifactPath(artifactRoot, 'sidecar', 'directory');
  const sidecarAnchors = ARTIFACT_SIDECAR_ANCHORS.map((path) => ({
    path,
    status: inspectArtifactPath(artifactRoot, path, 'file'),
  }));
  const nodeAnchors = ARTIFACT_NODE_ANCHORS.map((path) => ({
    path,
    status: inspectArtifactPath(artifactRoot, path, 'file'),
  }));
  const validNodeAnchors = nodeAnchors.filter(({ status }) => status === 'valid');
  const invalidNodeAnchors = nodeAnchors.filter(({ status }) => status === 'invalid');
  const layoutValid =
    sidecarStatus === 'valid' &&
    sidecarAnchors.every(({ status }) => status === 'valid') &&
    validNodeAnchors.length === 1 &&
    invalidNodeAnchors.length === 0;
  if (!layoutValid) {
    const describe = (entries) => entries.map(({ path, status }) => `${path}=${status}`).join(', ');
    violations.push(
      violation(
        'artifact_root_layout_invalid',
        '.',
        `Expected Resources root anchors; sidecar=${sidecarStatus}; ${describe(sidecarAnchors)}; ${describe(nodeAnchors)}`,
      ),
    );
  }
}

function inspectRegularBoundary(repoRoot, relativePath, violations) {
  const segments = relativePath.split('/');
  let current = repoRoot;
  try {
    const rootStat = lstatSync(current);
    if (rootStat.isSymbolicLink()) {
      violations.push(violation('symlink-ancestor', '.', 'Repository root is a symlink'));
      return null;
    }
    if (!rootStat.isDirectory()) {
      violations.push(violation('missing-boundary', '.', 'Repository root is not a directory'));
      return null;
    }
  } catch {
    violations.push(violation('missing-boundary', '.', 'Repository root is unavailable'));
    return null;
  }

  for (let index = 0; index < segments.length; index += 1) {
    current = join(current, segments[index]);
    let stat;
    try {
      stat = lstatSync(current);
    } catch {
      violations.push(violation('missing-boundary', relativePath, 'Boundary path is missing'));
      return null;
    }
    if (stat.isSymbolicLink()) {
      violations.push(
        violation(
          index === segments.length - 1 ? 'symlink-boundary' : 'symlink-ancestor',
          relativePath,
          index === segments.length - 1
            ? 'Boundary file is a symlink'
            : `Boundary ancestor is a symlink: ${segments.slice(0, index + 1).join('/')}`,
        ),
      );
      return null;
    }
    if (index < segments.length - 1 && !stat.isDirectory()) {
      violations.push(
        violation('missing-boundary', relativePath, 'Boundary ancestor is not a directory'),
      );
      return null;
    }
    if (index === segments.length - 1 && !stat.isFile()) {
      violations.push(violation('non-regular-boundary', relativePath, 'Boundary is not a file'));
      return null;
    }
    if (index === segments.length - 1) {
      return { absolutePath: current, stat, bytes: readFileSync(current) };
    }
  }
  return null;
}

function parseManifest(repoRoot, manifestRelative, violations) {
  const inspected = inspectRegularBoundary(repoRoot, manifestRelative, violations);
  if (!inspected) return null;
  try {
    return JSON.parse(inspected.bytes.toString('utf8'));
  } catch (error) {
    violations.push(
      violation('manifest-shape-invalid', manifestRelative, `Manifest JSON is invalid: ${error.message}`),
    );
    return null;
  }
}

function validateManifestShape(manifest, manifestRelative, violations) {
  let valid = exactObjectKeys(manifest, MANIFEST_KEYS);
  valid = valid && manifest.schemaVersion === 1;
  valid = valid && manifest.threatModel === 'accidental-static-drift';
  valid = valid && manifest.entryCount === EXPECTED_ACTIVE_DATABASE_BOUNDARIES.length;
  valid = valid && Array.isArray(manifest.entries);
  valid = valid && manifest.entries.length === EXPECTED_ACTIVE_DATABASE_BOUNDARIES.length;

  if (valid) {
    for (let index = 0; index < EXPECTED_ACTIVE_DATABASE_BOUNDARIES.length; index += 1) {
      const expected = EXPECTED_ACTIVE_DATABASE_BOUNDARIES[index];
      const entry = manifest.entries[index];
      if (
        !exactObjectKeys(entry, ENTRY_KEYS) ||
        entry.path !== expected.path ||
        entry.role !== expected.role ||
        typeof entry.sha256 !== 'string' ||
        !SHA256.test(entry.sha256) ||
        typeof entry.mode !== 'string' ||
        !/^0[0-7]{3}$/.test(entry.mode)
      ) {
        valid = false;
        break;
      }
      if (index > 0 && byteCompare(manifest.entries[index - 1].path, entry.path) >= 0) {
        valid = false;
        break;
      }
    }
  }

  if (!valid) {
    violations.push(
      violation(
        'manifest-shape-invalid',
        manifestRelative,
        'Manifest must contain the exact ordered path/role/count/hash/mode boundary set',
      ),
    );
  }
  return valid;
}

function isContainedPath(root, candidate) {
  const fromRoot = relative(root, candidate);
  return (
    fromRoot === '' ||
    (fromRoot !== '..' && !fromRoot.startsWith(`..${sep}`) && !isAbsolute(fromRoot))
  );
}

function walkTree(root, options = {}) {
  const files = [];
  const directories = [];
  const symlinks = [];
  const issues = [];
  const skippedDirectoryNames = options.skipDirectoryNames ?? SKIP_DIRECTORY_NAMES;
  const allowedRootReal = realpathSync(options.allowedRoot ?? root);
  const visitedDirectoryRealpaths = new Set();
  const activeDirectoryRealpaths = new Set();

  function recordIssue(kind, relativePath, absolutePath, detail) {
    issues.push({ kind, relativePath, absolutePath, detail });
  }

  function visit(absoluteDirectory, relativeDirectory, directoryRealpath) {
    if (activeDirectoryRealpaths.has(directoryRealpath)) {
      recordIssue(
        'symlink-cycle',
        relativeDirectory,
        absoluteDirectory,
        'Directory symlink forms a traversal cycle',
      );
      return;
    }
    if (visitedDirectoryRealpaths.has(directoryRealpath)) return;
    visitedDirectoryRealpaths.add(directoryRealpath);
    activeDirectoryRealpaths.add(directoryRealpath);

    try {
      const entries = readdirSync(absoluteDirectory, { withFileTypes: true }).sort((left, right) =>
        byteCompare(left.name, right.name),
      );
      for (const entry of entries) {
        if (skippedDirectoryNames.has(entry.name)) continue;
        const relativePath = relativeDirectory
          ? `${relativeDirectory}/${entry.name}`
          : entry.name;
        const absolutePath = join(absoluteDirectory, entry.name);
        const linkStat = lstatSync(absolutePath);
        if (linkStat.isSymbolicLink()) {
          const link = { relativePath, absolutePath };
          symlinks.push(link);
          let targetRealpath;
          try {
            targetRealpath = realpathSync(absolutePath);
          } catch (error) {
            recordIssue(
              error?.code === 'ELOOP' ? 'symlink-cycle' : 'symlink-broken',
              relativePath,
              absolutePath,
              error?.code === 'ELOOP'
                ? 'Symlink forms a traversal cycle'
                : 'Symlink target is unavailable',
            );
            continue;
          }
          if (!isContainedPath(allowedRootReal, targetRealpath)) {
            recordIssue(
              'symlink-outside-root',
              relativePath,
              absolutePath,
              'Symlink target escapes the attested root',
            );
            continue;
          }
          let targetStat;
          try {
            targetStat = statSync(absolutePath);
          } catch {
            recordIssue(
              'symlink-broken',
              relativePath,
              absolutePath,
              'Symlink target is unavailable',
            );
            continue;
          }
          if (targetStat.isFile()) {
            files.push({ relativePath, absolutePath, stat: targetStat, viaSymlink: true });
          } else if (targetStat.isDirectory()) {
            directories.push({ relativePath, absolutePath, viaSymlink: true });
            if (activeDirectoryRealpaths.has(targetRealpath)) {
              recordIssue(
                'symlink-cycle',
                relativePath,
                absolutePath,
                'Directory symlink forms a traversal cycle',
              );
            } else if (!visitedDirectoryRealpaths.has(targetRealpath)) {
              visit(absolutePath, relativePath, targetRealpath);
            }
          } else {
            recordIssue(
              'symlink-target-invalid',
              relativePath,
              absolutePath,
              'Symlink target is not a regular file or directory',
            );
          }
        } else if (linkStat.isDirectory()) {
          directories.push({ relativePath, absolutePath, viaSymlink: false });
          const targetRealpath = realpathSync(absolutePath);
          if (!isContainedPath(allowedRootReal, targetRealpath)) {
            recordIssue(
              'directory-outside-root',
              relativePath,
              absolutePath,
              'Directory resolves outside the attested root',
            );
          } else {
            visit(absolutePath, relativePath, targetRealpath);
          }
        } else if (linkStat.isFile()) {
          files.push({ relativePath, absolutePath, stat: linkStat, viaSymlink: false });
        }
      }
    } finally {
      activeDirectoryRealpaths.delete(directoryRealpath);
    }
  }

  const rootRealpath = realpathSync(root);
  if (!isContainedPath(allowedRootReal, rootRealpath)) {
    recordIssue('root-outside-root', '.', root, 'Traversal root resolves outside its allowed root');
  } else {
    visit(root, '', rootRealpath);
  }
  files.sort((left, right) => byteCompare(left.relativePath, right.relativePath));
  directories.sort((left, right) => byteCompare(left.relativePath, right.relativePath));
  symlinks.sort((left, right) => byteCompare(left.relativePath, right.relativePath));
  issues.sort((left, right) => byteCompare(left.relativePath, right.relativePath));
  return { files, directories, symlinks, issues };
}

function validateFactoryBoundary(coreSource, violations) {
  const factoryExports = coreSource.match(
    /^\s*export\s+function\s+createActiveDatabasePublicationController\s*\(/gm,
  );
  const allExports = coreSource.match(/^\s*export\s+/gm);
  if ((factoryExports?.length ?? 0) !== 1 || (allExports?.length ?? 0) !== 1) {
    violations.push(
      violation(
        'factory-export-invalid',
        CORE_RELATIVE,
        'Dormant core must expose exactly one runtime export: the controller factory',
      ),
    );
  }
  if (coreSource.includes('globalThis') || coreSource.includes('Symbol.for(') || coreSource.includes('process.env')) {
    violations.push(
      violation(
        'factory-export-invalid',
        CORE_RELATIVE,
        'Dormant core must not install globals or capture process environment',
      ),
    );
  }
}

function validateRawAuthoritySurface(rawSource, violations) {
  const exports = [];
  let statements = [];
  let invalid = false;
  try {
    statements = parse(rawSource, {
      sourceType: 'module',
      sourceFilename: RAW_AUTHORITY_RELATIVE,
      errorRecovery: false,
    }).program.body;
  } catch {
    invalid = true;
  }
  for (const statement of statements) {
    if (
      statement.type === 'ExportAllDeclaration' ||
      statement.type === 'ExportDefaultDeclaration'
    ) {
      invalid = true;
      continue;
    }
    if (statement.type !== 'ExportNamedDeclaration') continue;
    const declaration = statement.declaration;
    if (
      statement.source ||
      statement.specifiers.length > 0 ||
      !declaration ||
      (declaration.type !== 'ClassDeclaration' && declaration.type !== 'FunctionDeclaration') ||
      !declaration.id
    ) {
      invalid = true;
      continue;
    }
    exports.push(declaration.id.name);
  }
  exports.sort(byteCompare);
  const expected = [
    'ActiveDatabaseAuthorityError',
    'isActiveDatabaseAuthorityError',
    'withActiveDatabaseAuthority',
    'withUnboundActiveDatabaseAuthority',
  ].sort(byteCompare);
  if (invalid || JSON.stringify(exports) !== JSON.stringify(expected)) {
    violations.push(
      violation(
        'raw-authority-surface-invalid',
        RAW_AUTHORITY_RELATIVE,
        'Bundled authority module must expose only the four raw-authority APIs',
      ),
    );
  }
}

function readExportedNumericConstant(source, constantName, sourceFilename) {
  let statements;
  try {
    statements = parse(source, {
      sourceType: 'module',
      sourceFilename,
      errorRecovery: false,
    }).program.body;
  } catch {
    return null;
  }

  const values = [];
  for (const statement of statements) {
    if (statement.type !== 'ExportNamedDeclaration' || statement.source) continue;
    const declaration = statement.declaration;
    if (!declaration || declaration.type !== 'VariableDeclaration') continue;
    for (const declarator of declaration.declarations) {
      if (declarator.id.type !== 'Identifier' || declarator.id.name !== constantName) continue;
      if (
        declaration.kind !== 'const' ||
        declarator.init?.type !== 'NumericLiteral' ||
        !Number.isSafeInteger(declarator.init.value)
      ) {
        return null;
      }
      values.push(declarator.init.value);
    }
  }
  return values.length === 1 ? values[0] : null;
}

function maskRustNonCode(source) {
  const masked = source.split('');
  const blank = (start, end) => {
    for (let index = start; index < end; index += 1) {
      if (masked[index] !== '\n' && masked[index] !== '\r') masked[index] = ' ';
    }
  };

  let index = 0;
  while (index < source.length) {
    if (source.startsWith('//', index)) {
      const end = source.indexOf('\n', index + 2);
      const boundary = end === -1 ? source.length : end;
      blank(index, boundary);
      index = boundary;
      continue;
    }

    if (source.startsWith('/*', index)) {
      const start = index;
      let depth = 1;
      index += 2;
      while (index < source.length && depth > 0) {
        if (source.startsWith('/*', index)) {
          depth += 1;
          index += 2;
        } else if (source.startsWith('*/', index)) {
          depth -= 1;
          index += 2;
        } else {
          index += 1;
        }
      }
      if (depth !== 0) return null;
      blank(start, index);
      continue;
    }

    const previous = index === 0 ? '' : source[index - 1];
    const rawString = /^(?:br|rb|r)(#{0,255})"/.exec(source.slice(index));
    if (rawString && !/[A-Za-z0-9_]/.test(previous)) {
      const terminator = `"${rawString[1]}`;
      const closing = source.indexOf(terminator, index + rawString[0].length);
      if (closing === -1) return null;
      const end = closing + terminator.length;
      blank(index, end);
      index = end;
      continue;
    }

    if (source[index] === '"') {
      const start = index;
      index += 1;
      let closed = false;
      while (index < source.length) {
        if (source[index] === '\\') {
          index += 2;
        } else if (source[index] === '"') {
          index += 1;
          closed = true;
          break;
        } else {
          index += 1;
        }
      }
      if (!closed) return null;
      blank(start, index);
      continue;
    }

    if (source[index] === "'") {
      const start = index;
      let cursor = index + 1;
      let closed = false;
      while (cursor < source.length && source[cursor] !== '\n' && source[cursor] !== '\r') {
        if (source[cursor] === '\\') {
          cursor += 2;
        } else if (source[cursor] === "'") {
          cursor += 1;
          closed = true;
          break;
        } else {
          cursor += 1;
        }
      }
      if (closed) {
        blank(start, cursor);
        index = cursor;
        continue;
      }
    }

    index += 1;
  }
  return masked.join('');
}

function readRustU32Constant(source, constantName) {
  const executableSource = maskRustNonCode(source);
  if (executableSource === null) return null;
  const escapedName = constantName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const markers = [
    ...executableSource.matchAll(
      new RegExp(`\\bconst[ \\t\\r\\n]+${escapedName}\\b`, 'g'),
    ),
  ];
  // The committed boundary is one unconditional, crate-root `pub const`.
  // Count every same-name declaration first so nested or cfg-alternate decoys
  // cannot make a different executable value disappear from this check.
  if (markers.length !== 1 || markers[0].index === undefined) return null;

  const constIndex = markers[0].index;
  let braceDepth = 0;
  let bracketDepth = 0;
  let parenthesisDepth = 0;
  for (let index = 0; index < constIndex; index += 1) {
    if (executableSource[index] === '{') braceDepth += 1;
    if (executableSource[index] === '}') braceDepth -= 1;
    if (executableSource[index] === '[') bracketDepth += 1;
    if (executableSource[index] === ']') bracketDepth -= 1;
    if (executableSource[index] === '(') parenthesisDepth += 1;
    if (executableSource[index] === ')') parenthesisDepth -= 1;
    if (braceDepth < 0 || bracketDepth < 0 || parenthesisDepth < 0) return null;
  }
  if (braceDepth !== 0 || bracketDepth !== 0 || parenthesisDepth !== 0) return null;

  let visibilityEnd = constIndex;
  while (visibilityEnd > 0 && /\s/.test(executableSource[visibilityEnd - 1])) {
    visibilityEnd -= 1;
  }
  let visibilityStart = visibilityEnd;
  while (visibilityStart > 0 && /[A-Za-z_]/.test(executableSource[visibilityStart - 1])) {
    visibilityStart -= 1;
  }
  if (executableSource.slice(visibilityStart, visibilityEnd) !== 'pub') return null;

  let precedingIndex = visibilityStart - 1;
  while (precedingIndex >= 0 && /\s/.test(executableSource[precedingIndex])) {
    precedingIndex -= 1;
  }
  if (executableSource[precedingIndex] === ']') return null;

  const declaration = new RegExp(
    `^const[ \\t\\r\\n]+${escapedName}[ \\t]*:[ \\t]*u32[ \\t]*=[ \\t]*([0-9][0-9_]*)[ \\t]*;[ \\t]*(?:\\r?\\n|$)`,
  ).exec(executableSource.slice(constIndex));
  if (!declaration) return null;
  const value = Number(declaration[1].replaceAll('_', ''));
  return Number.isSafeInteger(value) ? value : null;
}

function validateProtocolAndRustBoundaries(sources, violations) {
  const nodeProtocol = sources.get(NODE_PROTOCOL_RELATIVE) ?? '';
  const rustProtocol = sources.get(RUST_PROTOCOL_RELATIVE) ?? '';
  const queryOptions = sources.get(QUERY_OPTIONS_RELATIVE) ?? '';
  const queryIngress = sources.get(QUERY_INGRESS_RELATIVE) ?? '';
  const rustDb = sources.get(RUST_DB_RELATIVE) ?? '';
  const rustPublication = sources.get(RUST_PUBLICATION_RELATIVE) ?? '';
  const nodeProtocolVersion = readExportedNumericConstant(
    nodeProtocol,
    'PROTOCOL_VERSION',
    NODE_PROTOCOL_RELATIVE,
  );
  const rustProtocolVersion = readRustU32Constant(
    rustProtocol,
    'SUPPORTED_PROTOCOL_VERSION',
  );

  if (
    nodeProtocolVersion !== 3 ||
    rustProtocolVersion !== 3 ||
    !queryOptions.includes('pub active_database_authority: Option<ActiveDatabaseAuthority>') ||
    queryOptions.includes('pub active_database_publication:') ||
    !queryIngress.includes('activeDatabaseAuthority') ||
    queryIngress.includes('activeDatabasePublication')
  ) {
    violations.push(
      violation(
        'protocol-boundary-invalid',
        null,
        'Protocol 3 must carry only raw activeDatabaseAuthority on the query wire',
      ),
    );
  }

  // Post-cutover: the publication module stays private to db/, its envelope is
  // re-exported crate-wide through exactly the db/mod.rs owner, and the test
  // snapshot seam is preserved.
  if (
    !/(?:^|\n)mod active_database_publication;(?:\n|$)/.test(rustDb) ||
    /(?:^|\n)\s*pub(?:\([^)]*\))?\s+mod\s+active_database_publication\s*;/.test(rustDb) ||
    !rustDb.includes(
      'pub(crate) use active_database_publication::ProfileDatabasePublicationV1;',
    ) ||
    !rustPublication.includes('pub(crate) struct ProfileDatabasePublicationV1') ||
    !rustPublication.includes('#[cfg(test)]') ||
    !rustPublication.includes('snapshot_for_test')
  ) {
    violations.push(
      violation(
        'rust-publication-visibility-invalid',
        RUST_DB_RELATIVE,
        'Publication module must stay db-private with a crate re-export and test snapshot',
      ),
    );
  }
}

function validateTauriResources(configSource, violations) {
  try {
    const config = JSON.parse(configSource);
    const resources = config?.bundle?.resources;
    const serialized = JSON.stringify(resources ?? {});
    if (
      !resources ||
      typeof resources !== 'object' ||
      !Object.prototype.hasOwnProperty.call(resources, 'sidecar/') ||
      serialized.includes('dormant-sidecar')
    ) {
      violations.push(
        violation(
          'dormant-resource-mapping',
          TAURI_CONFIG_RELATIVE,
          'Tauri must package sidecar/ and must not map dormant-sidecar/',
        ),
      );
    }
  } catch {
    violations.push(
      violation('dormant-resource-mapping', TAURI_CONFIG_RELATIVE, 'Tauri config is invalid JSON'),
    );
  }
}

function inspectMappedResourceRoot(repoRoot, absolutePath, sourcePath) {
  const repoPath = relative(repoRoot, absolutePath);
  const displayPath = toPosix(repoPath || '.');
  if (!isContainedPath(repoRoot, absolutePath)) {
    return {
      issue: violation(
        'resource_root_escape',
        displayPath,
        'Tauri resource source escapes the repository root',
      ),
    };
  }

  let repoRootReal;
  try {
    repoRootReal = realpathSync(repoRoot);
  } catch {
    return {
      issue: violation(
        'resource_root_broken',
        displayPath,
        'Tauri resource source has an unavailable repository-root ancestor',
      ),
    };
  }

  const segments = repoPath === '' ? [] : repoPath.split(sep);
  const paths = [repoRoot];
  let currentPath = repoRoot;
  for (const segment of segments) {
    currentPath = join(currentPath, segment);
    paths.push(currentPath);
  }

  let finalStat;
  for (const [index, candidatePath] of paths.entries()) {
    let candidateStat;
    try {
      candidateStat = lstatSync(candidatePath);
    } catch (error) {
      // Source checkouts legitimately omit build-generated resource roots. A
      // broken symlink still reaches the lstat/realpath branch below and fails;
      // artifact mode independently requires the packaged root layout.
      const normalizedSourcePath = sourcePath.replaceAll('\\', '/');
      if (
        index > 0 &&
        error?.code === 'ENOENT' &&
        GENERATED_SOURCE_RESOURCE_ROOTS.has(normalizedSourcePath)
      ) {
        return { missing: true };
      }
      return {
        issue: violation(
          'resource_root_broken',
          displayPath,
          'Tauri resource source or one of its ancestors is unavailable',
        ),
      };
    }

    if (candidateStat.isSymbolicLink()) {
      let targetRealpath;
      try {
        targetRealpath = realpathSync(candidatePath);
      } catch {
        return {
          issue: violation(
            'resource_root_broken',
            displayPath,
            'Tauri resource source or one of its ancestors is a broken symlink',
          ),
        };
      }
      if (!isContainedPath(repoRootReal, targetRealpath)) {
        return {
          issue: violation(
            'resource_root_escape',
            displayPath,
            'Tauri resource source or one of its ancestors resolves outside the repository root',
          ),
        };
      }
      return {
        issue: violation(
          'resource_root_symlink',
          displayPath,
          'Tauri resource source and every ancestor from the repository root must not be symlinks',
        ),
      };
    }

    const isFinal = index === paths.length - 1;
    if (!isFinal && !candidateStat.isDirectory()) {
      return {
        issue: violation(
          'resource_root_broken',
          displayPath,
          'Tauri resource source has a non-directory ancestor',
        ),
      };
    }
    if (isFinal) finalStat = candidateStat;
  }

  const expectsDirectory = sourcePath.endsWith('/') || sourcePath.endsWith('\\');
  const expectedKindMatches = expectsDirectory ? finalStat?.isDirectory() : finalStat?.isFile();
  if (!expectedKindMatches) {
    return {
      issue: violation(
        'resource_root_broken',
        displayPath,
        `Tauri resource source must be a regular ${expectsDirectory ? 'directory' : 'file'}`,
      ),
    };
  }
  return { stat: finalStat };
}

function collectMappedResourceTree(repoRoot, configSource, violations) {
  let resources;
  try {
    resources = JSON.parse(configSource)?.bundle?.resources;
  } catch {
    return { files: [], symlinks: [] };
  }
  if (!resources || typeof resources !== 'object' || Array.isArray(resources)) {
    return { files: [], symlinks: [] };
  }

  const tauriRoot = join(repoRoot, 'src-tauri');
  const mapped = [];
  for (const sourcePath of Object.keys(resources).sort(byteCompare)) {
    const absolutePath = resolve(tauriRoot, sourcePath);
    const inspected = inspectMappedResourceRoot(repoRoot, absolutePath, sourcePath);
    if (inspected.missing) continue;
    if (inspected.issue) {
      violations.push(inspected.issue);
      continue;
    }
    mapped.push({ absolutePath, stat: inspected.stat });
  }

  const directoryRoots = mapped
    .filter(({ stat }) => stat.isDirectory())
    .map(({ absolutePath }) => absolutePath)
    .sort(byteCompare)
    .filter(
      (candidate, index, roots) =>
        !roots.some(
          (other, otherIndex) =>
            otherIndex !== index &&
            candidate.startsWith(`${other}${sep}`) &&
            other.length < candidate.length,
        ),
    );
  const filesByPath = new Map();
  const symlinksByPath = new Map();
  for (const directoryRoot of directoryRoots) {
    const walked = walkTree(directoryRoot, { allowedRoot: repoRoot });
    for (const file of walked.files) filesByPath.set(file.absolutePath, file);
    for (const link of walked.symlinks) symlinksByPath.set(link.absolutePath, link);
    for (const issue of walked.issues) {
      violations.push(
        violation(
          issue.kind,
          toPosix(relative(repoRoot, issue.absolutePath)),
          issue.detail,
        ),
      );
    }
  }
  for (const item of mapped) {
    if (item.stat.isFile()) {
      filesByPath.set(item.absolutePath, {
        relativePath: basename(item.absolutePath),
        absolutePath: item.absolutePath,
        stat: item.stat,
      });
    }
  }
  return {
    files: [...filesByPath.values()].sort((left, right) =>
      byteCompare(left.absolutePath, right.absolutePath),
    ),
    symlinks: [...symlinksByPath.values()].sort((left, right) =>
      byteCompare(left.absolutePath, right.absolutePath),
    ),
  };
}

// Rust modules sanctioned to consume the publication surface post-cutover.
// The getter is the birth-staging seam (config.rs) plus its db owner; the
// envelope type additionally appears in the host-protocol test fixtures.
const RUST_PUBLICATION_GETTER_ALLOWLIST = Object.freeze([
  'src-tauri/src/db/mod.rs',
  'src-tauri/src/sidecar/config.rs',
]);
const RUST_PUBLICATION_TYPE_ALLOWLIST = Object.freeze([
  'src-tauri/src/db/mod.rs',
  'src-tauri/src/db/active_database_publication.rs',
  'src-tauri/src/sidecar/config.rs',
  'src-tauri/src/sidecar/host_protocol.rs',
]);

function validatePublicationBoundary(
  repoRoot,
  tauriConfigSource,
  dormantCoreHash,
  dormantCoreSize,
  violations,
) {
  const adapter = join(repoRoot, RUNTIME_ADAPTER_RELATIVE);
  if (!existsSync(adapter)) {
    violations.push(
      violation(
        'runtime-adapter-missing',
        RUNTIME_ADAPTER_RELATIVE,
        'Ticket 3B requires exactly one runtime adapter for the packaged core',
      ),
    );
  }

  const { files } = collectMappedResourceTree(repoRoot, tauriConfigSource, violations);
  for (const file of files) {
    const repoRelative = toPosix(relative(repoRoot, file.absolutePath));
    let bytes = null;
    if (file.stat.size === dormantCoreSize) {
      bytes = readFileSync(file.absolutePath);
    }
    if (
      bytes &&
      sha256(bytes) === dormantCoreHash &&
      repoRelative !== CORE_RELATIVE
    ) {
      violations.push(
        violation(
          'dormant-core-copy',
          repoRelative,
          'Publication core bytes exist outside the sanctioned packaged path',
        ),
      );
    }
    if (
      repoRelative !== VERIFIER_RELATIVE &&
      repoRelative !== CORE_RELATIVE &&
      repoRelative !== RUNTIME_ADAPTER_RELATIVE &&
      SOURCE_EXTENSIONS.has(extname(file.relativePath))
    ) {
      bytes ??= readFileSync(file.absolutePath);
      if (bytes.includes(FACTORY_NAME_BYTES)) {
        violations.push(
          violation(
            'production-factory-reference',
            repoRelative,
            'Only the runtime adapter may reference the publication factory',
          ),
        );
      }
      if (CORE_REFERENCE_BUFFERS.some((fragment) => bytes.includes(fragment))) {
        violations.push(
          violation(
            'production-dormant-core-reference',
            repoRelative,
            'Only the runtime adapter may reference the publication core path or basename',
          ),
        );
      }
    }
  }

  const rustRoot = join(repoRoot, RUST_SOURCE_RELATIVE);
  const rustWalk = walkTree(rustRoot, { allowedRoot: repoRoot });
  for (const issue of rustWalk.issues) {
    violations.push(
      violation(issue.kind, toPosix(relative(repoRoot, issue.absolutePath)), issue.detail),
    );
  }
  const rustFiles = rustWalk.files.filter((file) => extname(file.relativePath) === '.rs');
  for (const file of rustFiles) {
    const repoRelative = `${RUST_SOURCE_RELATIVE}/${file.relativePath}`;
    const source = readFileSync(file.absolutePath, 'utf8');
    if (
      source.includes('get_active_database_publication') &&
      !RUST_PUBLICATION_GETTER_ALLOWLIST.includes(repoRelative)
    ) {
      violations.push(
        violation(
          'rust-publication-getter-consumer',
          repoRelative,
          'Publication getter may only be consumed by the birth-staging seam',
        ),
      );
    }
    if (
      source.includes('ProfileDatabasePublicationV1') &&
      !RUST_PUBLICATION_TYPE_ALLOWLIST.includes(repoRelative)
    ) {
      violations.push(
        violation(
          'rust-publication-consumer',
          repoRelative,
          'Publication envelope escaped its sanctioned consumers',
        ),
      );
    }
  }
}

export function attestActiveDatabaseDormancy(options = {}) {
  const repoRoot = resolve(options.repoRoot ?? process.cwd());
  const manifestRelative = options.manifestPath
    ? toPosix(relative(repoRoot, resolve(repoRoot, options.manifestPath)))
    : ACTIVE_DATABASE_DORMANCY_MANIFEST_RELATIVE;
  const violations = [];
  const manifest = parseManifest(repoRoot, manifestRelative, violations);
  const shapeValid = manifest && validateManifestShape(manifest, manifestRelative, violations);
  const sources = new Map();
  let dormantCoreHash = null;
  let dormantCoreSize = null;
  let dormantCoreManifestHash = null;

  if (shapeValid) {
    for (const entry of manifest.entries) {
      const inspected = inspectRegularBoundary(repoRoot, entry.path, violations);
      if (!inspected) continue;
      const actualHash = sha256(inspected.bytes);
      const actualMode = modeString(inspected.stat);
      const fixedMode = EXPECTED_BOUNDARY_MODE_BY_ROLE[entry.role];
      if (actualHash !== entry.sha256) {
        violations.push(
          violation('hash-mismatch', entry.path, `Expected ${entry.sha256}; received ${actualHash}`),
        );
      }
      if (actualMode !== entry.mode) {
        violations.push(
          violation('mode-mismatch', entry.path, `Expected ${entry.mode}; received ${actualMode}`),
        );
      }
      if (entry.mode !== fixedMode || actualMode !== fixedMode) {
        violations.push(
          violation(
            'fixed-mode-mismatch',
            entry.path,
            `Role ${entry.role} requires ${fixedMode}; manifest ${entry.mode}; actual ${actualMode}`,
          ),
        );
      }
      sources.set(entry.path, inspected.bytes.toString('utf8'));
      if (entry.path === CORE_RELATIVE) {
        dormantCoreHash = actualHash;
        dormantCoreSize = inspected.stat.size;
        dormantCoreManifestHash = entry.sha256;
      }
    }
  }

  if (dormantCoreHash) {
    if (
      dormantCoreManifestHash !== FROZEN_DORMANT_CORE_SHA256 ||
      dormantCoreHash !== FROZEN_DORMANT_CORE_SHA256
    ) {
      violations.push(
        violation(
          'frozen-core-sha-mismatch',
          CORE_RELATIVE,
          `Expected frozen ${FROZEN_DORMANT_CORE_SHA256}; manifest ${dormantCoreManifestHash}; actual ${dormantCoreHash}`,
        ),
      );
    }
    if (dormantCoreSize !== FROZEN_DORMANT_CORE_SIZE_BYTES) {
      violations.push(
        violation(
          'frozen-core-size-mismatch',
          CORE_RELATIVE,
          `Expected frozen size ${FROZEN_DORMANT_CORE_SIZE_BYTES}; actual ${dormantCoreSize}`,
        ),
      );
    }
    validateFactoryBoundary(sources.get(CORE_RELATIVE) ?? '', violations);
    validateRawAuthoritySurface(sources.get(RAW_AUTHORITY_RELATIVE) ?? '', violations);
    validateProtocolAndRustBoundaries(sources, violations);
    validateTauriResources(sources.get(TAURI_CONFIG_RELATIVE) ?? '', violations);
    validatePublicationBoundary(
      repoRoot,
      sources.get(TAURI_CONFIG_RELATIVE) ?? '',
      dormantCoreHash,
      dormantCoreSize,
      violations,
    );
  }

  return freezeReport({
    schemaVersion: 1,
    mode: 'source',
    threatModel: 'accidental-static-drift',
    ok: violations.length === 0,
    repoRoot,
    manifestPath: manifestRelative,
    manifestEntryCount: shapeValid ? manifest.entryCount : 0,
    dormantCoreSha256: dormantCoreHash,
    violations,
  });
}

export function attestPackagedTree(options = {}) {
  if (!options.artifactRoot) throw new Error('artifactRoot is required');
  const artifactRoot = resolve(options.artifactRoot);
  if (
    options.dormantCoreSha256 !== undefined &&
    options.dormantCoreSha256 !== FROZEN_DORMANT_CORE_SHA256
  ) {
    throw new Error('Artifact SHA-256 must match the frozen dormant-core SHA-256');
  }
  const dormantCoreSha256 = FROZEN_DORMANT_CORE_SHA256;
  if (!SHA256.test(dormantCoreSha256)) {
    throw new Error('A frozen dormant-core SHA-256 is required for artifact attestation');
  }
  const violations = [];
  if (!existsSync(artifactRoot)) {
    violations.push(violation('artifact-root-invalid', '.', 'Artifact root is missing'));
  } else {
    const rootStat = lstatSync(artifactRoot);
    if (rootStat.isSymbolicLink()) {
      violations.push(violation('symlink-ancestor', '.', 'Artifact root is a symlink'));
    } else if (!rootStat.isDirectory()) {
      violations.push(violation('artifact-root-invalid', '.', 'Artifact root is not a directory'));
    }
  }

  if (
    existsSync(artifactRoot) &&
    !lstatSync(artifactRoot).isSymbolicLink() &&
    lstatSync(artifactRoot).isDirectory()
  ) {
    validateArtifactRootLayout(artifactRoot, violations);
  }

  let files = [];
  let directories = [];
  let symlinks = [];
  let linkIssues = [];
  if (existsSync(artifactRoot) && lstatSync(artifactRoot).isDirectory()) {
    ({ files, directories, symlinks, issues: linkIssues } = walkTree(artifactRoot, {
      allowedRoot: artifactRoot,
      skipDirectoryNames: new Set(),
    }));
  }
  for (const issue of linkIssues) {
    violations.push(violation(issue.kind, issue.relativePath, issue.detail));
  }
  for (const link of symlinks) {
    if (basename(link.relativePath) === CORE_BASENAME) {
      violations.push(
        violation('packaged-core-basename', link.relativePath, 'Packaged core symlink is forbidden'),
      );
    }
  }
  const dormantPaths = new Set(
    [...files, ...directories, ...symlinks]
      .map((entry) => toPosix(entry.relativePath))
      .filter((path) => path.split('/').includes('dormant-sidecar')),
  );
  for (const dormantPath of [...dormantPaths].sort(byteCompare)) {
    violations.push(
      violation('packaged-dormant-directory', dormantPath, 'dormant-sidecar is packaged'),
    );
  }
  // Post-cutover: the frozen core must be packaged at EXACTLY the sanctioned
  // path with the frozen bytes, and referenced only by the runtime adapter.
  let packagedCoreCount = 0;
  for (const file of files) {
    const relativePosix = toPosix(file.relativePath);
    let bytes = null;
    if (file.stat.size === FROZEN_DORMANT_CORE_SIZE_BYTES) {
      bytes = readFileSync(file.absolutePath);
    }
    const isFrozenCoreBytes = Boolean(bytes && sha256(bytes) === dormantCoreSha256);
    if (relativePosix === ARTIFACT_CORE_RELATIVE) {
      packagedCoreCount += 1;
      if (!isFrozenCoreBytes) {
        const receivedBytes = bytes ?? readFileSync(file.absolutePath);
        violations.push(
          violation(
            'packaged-core-copy',
            file.relativePath,
            `Packaged publication core does not match the frozen bytes ` +
              `(size ${file.stat.size} vs frozen ${FROZEN_DORMANT_CORE_SIZE_BYTES}; ` +
              `sha256 ${sha256(receivedBytes)} vs frozen ${dormantCoreSha256})`,
          ),
        );
      }
      continue;
    }
    if (basename(file.relativePath) === CORE_BASENAME) {
      violations.push(
        violation(
          'packaged-core-basename',
          file.relativePath,
          'Publication core basename packaged outside the sanctioned path',
        ),
      );
    }
    if (isFrozenCoreBytes) {
      violations.push(
        violation(
          'packaged-core-copy',
          file.relativePath,
          'Publication core bytes packaged outside the sanctioned path',
        ),
      );
    }
    const isVerifier = relativePosix === 'sidecar/scripts/verify-active-db-authority-dormancy.mjs';
    const isAdapter = relativePosix === ARTIFACT_ADAPTER_RELATIVE;
    if (
      !isVerifier &&
      !isAdapter &&
      SOURCE_EXTENSIONS.has(extname(file.relativePath))
    ) {
      bytes ??= readFileSync(file.absolutePath);
      if (bytes.includes(FACTORY_NAME_BYTES)) {
        violations.push(
          violation(
            'packaged-factory-reference',
            file.relativePath,
            'Only the runtime adapter may reference the publication factory',
          ),
        );
      }
      if (CORE_REFERENCE_BUFFERS.some((fragment) => bytes.includes(fragment))) {
        violations.push(
          violation(
            'packaged-dormant-core-reference',
            file.relativePath,
            'Only the runtime adapter may reference the publication core path or basename',
          ),
        );
      }
    }
  }
  if (packagedCoreCount !== 1) {
    violations.push(
      violation(
        'packaged-core-missing',
        ARTIFACT_CORE_RELATIVE,
        'Ticket 3B requires the frozen publication core packaged at the sanctioned path',
      ),
    );
  }

  return freezeReport({
    schemaVersion: 1,
    mode: 'artifact',
    threatModel: 'accidental-static-drift',
    ok: violations.length === 0,
    artifactRoot,
    dormantCoreSha256,
    scannedFiles: files.length,
    violations,
  });
}

function parseCli(argv) {
  const options = { json: false };
  let repoModeRequested = false;
  let artifactModeRequested = false;

  function requiredValue(flag, index) {
    const value = argv[index + 1];
    if (typeof value !== 'string' || value.length === 0 || value.startsWith('--')) {
      throw new Error(`${flag} requires a value`);
    }
    return value;
  }

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--json') {
      options.json = true;
    } else if (argument === '--repo-root') {
      options.repoRoot = requiredValue(argument, index);
      repoModeRequested = true;
      index += 1;
    } else if (argument === '--manifest') {
      options.manifestPath = requiredValue(argument, index);
      index += 1;
    } else if (argument === '--artifact-root') {
      options.artifactRoot = requiredValue(argument, index);
      artifactModeRequested = true;
      index += 1;
    } else if (argument === '--dormant-core-sha256') {
      options.dormantCoreSha256 = requiredValue(argument, index);
      index += 1;
    } else {
      throw new Error(`Unknown argument: ${argument}`);
    }
  }
  if (repoModeRequested && artifactModeRequested) {
    throw new Error('Choose either --repo-root or --artifact-root');
  }
  options.attestationMode = artifactModeRequested ? 'artifact' : 'source';
  return options;
}

function runCli() {
  try {
    const options = parseCli(process.argv.slice(2));
    const report = options.attestationMode === 'artifact'
      ? attestPackagedTree(options)
      : attestActiveDatabaseDormancy(options);
    process.stdout.write(`${JSON.stringify(report, null, options.json ? 2 : 0)}\n`);
    if (!report.ok) process.exitCode = 1;
  } catch (error) {
    process.stderr.write(`verify-active-db-authority-dormancy: ${error.message}\n`);
    process.exitCode = 1;
  }
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : null;
if (invokedPath === fileURLToPath(import.meta.url)) runCli();
