#!/usr/bin/env node
// Spec 9, Task 11 — EXACT Claude Agent SDK runtime absence.
//
// Defines what "the Claude runtime is gone" means, mechanically, so Task 12
// (delete the runtime) and Task 13 (drop the dependencies) have a red gate to
// turn green, and Task 14 can enforce the same definition in macOS/Windows
// release jobs against BOTH a staged repo sidecar and an INSTALLED bundle
// sidecar.
//
// Five violation classes (each deterministic, each pointing at one path):
//   1. direct-dependency  — a scanned manifest DECLARES a forbidden package
//                           in any dependency/override field (nested override
//                           keys included).
//   2. lock-entry         — a lockfile names a forbidden package
//                           (package-lock.json + npm-shrinkwrap.json;
//                           lockfileVersion 1 `dependencies` and 2/3
//                           `packages` shapes; the OWNING name is the final
//                           `node_modules/<name>` path segment).
//   3. installed-package  — a forbidden package physically exists under a
//                           scanned `node_modules/` (directory OR bytes,
//                           nested copies included).
//   4. deleted-runtime-file — a Claude-only runtime module still on disk.
//   5. runtime-import     — live sidecar runtime source still IMPORTS a
//                           forbidden package or a deleted runtime module.
//
// ALLOWLIST SAFETY (the hard part — this repo is full of legitimate Claude
// text). The scan NEVER rejects:
//   - arbitrary `claude` prose, model IDs (`claude-haiku-4-5-…`), the
//     `orion-anthropic` transport, `CLAUDE_CONFIG_DIR`, or historical docs;
//   - the GENERIC Anthropic SDK `@anthropic-ai/sdk` — Pi's own transport
//     depends on it transitively (pi-ai / pi-coding-agent) and Orion may keep
//     it (Task 13 removes the DIRECT dep only if `npm ls` proves the survivors
//     are Pi-owned);
//   - generic OpenInference (`@arizeai/openinference-core`,
//     `@arizeai/openinference-semantic-conventions`) — only the
//     removed Claude-Agent-SDK INSTRUMENTATION package is forbidden;
//   - COMMENTS naming the SDK. Several surviving modules document that they
//     never import it (`query/neutral-mcp-catalog.mjs`,
//     `engine/pi-mcp-services.mjs`); those docblocks must stay legal forever.
//     Only AST-backed `import` / `export … from` / `import()` / require-like
//     calls count (including the `_require(…)` createRequire idiom this
//     codebase uses and template-literal specifiers), so comment prose stays
//     legal.
//
// NOT SCANNED for imports: installed dependencies (`node_modules/`), the
// staged `orion-pi-runtime/generated` payload (data, not code), and `.d.mts`/
// `.d.ts` declarations — Task 13 owns declaration cleanup, and a declaration
// cannot execute an import. Everything else under the sidecar root IS live
// Orion source and IS scanned.
//
// KNOWN IMPORT-FORM GAPS, and why none is an unbacked false negative. Not
// matched: `require.resolve('…')`, an inline `createRequire(…)('…')` with no
// alias binding, a SUBSTITUTED template literal (`` `${BASE}pkg` ``), and a
// concatenated specifier (`"@anthropic-ai/" + "claude-agent-sdk"`, the removed package). Every one
// of them still needs the package to be installed (→ installed-package,
// including nested/pnpm/aliased copies) or declared (→ direct-dependency /
// lock-entry), and a relative dynamic import of a Task-12 module still needs
// the file on disk (→ deleted-runtime-file). The import class is the
// diagnostic layer; the package classes are the containment layer.
//
// Import extraction is parser-backed and fail-closed: if a live runtime file
// cannot be parsed as one of the scanned JS/TS source forms, the verifier
// throws and the gate goes red rather than minting a false green.
//
// Usage:
//   node src-tauri/sidecar/scripts/verify-claude-sdk-absence.mjs \
//     --repo-root . --sidecar-root src-tauri/sidecar [--json]
//
// At least one root is required. `--repo-root` is omitted when scanning an
// installed bundle (there is no repo there); `--sidecar-root` is omitted only
// when scanning a repo root that has no sidecar.
//
// Exit status: 0 when clean, 1 when any violation is found (or on bad args).

import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from '@babel/parser'

export const ABSENCE_SCANNER_VERSION = 4

// ---------------------------------------------------------------------------
// The forbidden set (exact — never substring-matched against free text)
// ---------------------------------------------------------------------------

/** The Agent SDK itself. */
const AGENT_SDK = '@anthropic-ai/claude-agent-sdk'

/** The removed Composio wrapper that hard-coupled Orion to the Claude SDK. */
const COMPOSIO_AGENT_SDK = '@composio/claude-agent-sdk'

/**
 * Per-platform native siblings the Agent SDK ships as optional deps
 * (`…-darwin-arm64`, `…-linux-x64-musl`, `…-win32-arm64`, …). Matched by
 * prefix so a NEW platform triple is forbidden the day it is published,
 * without this file needing an update.
 */
const AGENT_SDK_PLATFORM_PREFIX = `${AGENT_SDK}-`

/** OpenInference auto-instrumentation for the Agent SDK (Task 13). */
const CLAUDE_INSTRUMENTATION = '@arizeai/openinference-instrumentation-claude-agent-sdk'

/**
 * Explicitly legal Anthropic/OpenInference packages. Listed to document
 * intent and to keep a future prefix widening from silently swallowing them.
 */
export const ALLOWED_ANTHROPIC_PACKAGES = Object.freeze([
  '@anthropic-ai/sdk',
  '@arizeai/openinference-core',
  '@arizeai/openinference-semantic-conventions',
])

/**
 * Is `name` an exact forbidden npm package name?
 *
 * @param {unknown} name
 * @returns {boolean}
 */
export function isForbiddenPackageName(name) {
  if (typeof name !== 'string' || name.length === 0) return false
  if (ALLOWED_ANTHROPIC_PACKAGES.includes(name)) return false
  return (
    name === AGENT_SDK ||
    name === COMPOSIO_AGENT_SDK ||
    name.startsWith(AGENT_SDK_PLATFORM_PREFIX) ||
    name === CLAUDE_INSTRUMENTATION
  )
}

/**
 * Claude-only runtime modules that must not exist after Task 12. Paths are
 * POSIX-relative to the SIDECAR root.
 *
 * Scope note: the 7 modules Task 12 deletes unconditionally, plus the two it
 * proved dead during execution — `query/message-processor.mjs` (its only
 * production consumer was handler.mjs's module-private `iterateQuery`, which
 * only the Claude engine injected, so both went together) and
 * `agents/claude-agents-map.mjs` (zero production callers).
 */
export const DELETED_RUNTIME_FILES = Object.freeze([
  'query/run-claude-engine.mjs',
  'query/claude-mcp-adapter.mjs',
  'query/build-claude-sdk-options.mjs',
  'query/build-sdk-hooks.mjs',
  'query/run-iteration.mjs',
  'query/try-start-query.mjs',
  'query/finalize-query-success.mjs',
  'query/message-processor.mjs',
  'agents/claude-agents-map.mjs',
])

/**
 * Manifest fields that DECLARE ownership of a package. `overrides` and
 * `resolutions` count: pinning a version is ownership even when no other
 * field names the package.
 */
const DEPENDENCY_FIELDS = Object.freeze([
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
  'overrides',
  'resolutions',
])

/** Lockfiles read at each scanned root. */
const LOCKFILES = Object.freeze(['package-lock.json', 'npm-shrinkwrap.json'])

/** Source extensions whose import specifiers are scanned. */
const SOURCE_EXTENSIONS = Object.freeze(['.mjs', '.cjs', '.js', '.mts', '.cts', '.ts'])

/**
 * Directory BASENAMES never walked for live runtime source. Only installed
 * dependencies — every other sidecar directory is Orion's own code.
 */
const SOURCE_SKIP_DIRS = new Set(['node_modules'])

/**
 * Sidecar-relative POSIX paths never walked for live runtime source.
 *
 * `orion-pi-runtime/generated` is the STAGED payload (prompts, skills,
 * design systems) — data, not code. The rest of `orion-pi-runtime/`
 * (runtime-context.mjs, extensions/, adapters/) is live Orion source that
 * imports back into the sidecar, so it MUST be scanned.
 */
const SOURCE_SKIP_PATHS = new Set(['orion-pi-runtime/generated'])
const MANIFEST_SKIP_DIRS = new Set(['node_modules'])
const MANIFEST_SKIP_PATHS = new Set(['orion-pi-runtime/generated'])

// ---------------------------------------------------------------------------
// Import-specifier extraction
// ---------------------------------------------------------------------------

const PARSER_PLUGINS = Object.freeze(['typescript', 'importAttributes'])

const isObjectNode = (value) => value && typeof value === 'object'

function literalSpecifier(node) {
  if (!isObjectNode(node)) return null
  if (node.type === 'StringLiteral') return node.value
  if (
    node.type === 'TemplateLiteral' &&
    node.expressions.length === 0 &&
    node.quasis.length === 1
  ) {
    return node.quasis[0]?.value?.cooked ?? node.quasis[0]?.value?.raw ?? null
  }
  return null
}

function isRequireLikeCallee(node) {
  return node?.type === 'Identifier' && typeof node.name === 'string' && node.name.includes('require')
}

function parserOptionsForFile(filePath) {
  return {
    sourceType: 'unambiguous',
    sourceFilename: filePath,
    allowAwaitOutsideFunction: true,
    allowReturnOutsideFunction: true,
    errorRecovery: false,
    createImportExpressions: true,
    plugins: [...PARSER_PLUGINS],
  }
}

function walkAst(node, visit) {
  if (!isObjectNode(node)) return
  visit(node)
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) {
      for (const child of value) walkAst(child, visit)
      continue
    }
    walkAst(value, visit)
  }
}

/**
 * Every literal import/require specifier in a source file, extracted from a
 * real JS/TS parser AST. Parse failures throw so the gate fails closed.
 *
 * @param {string} source
 * @param {string} [filePath]
 * @returns {string[]}
 */
export function extractImportSpecifiers(source, filePath = 'inline.mjs') {
  let ast
  try {
    ast = parse(source, parserOptionsForFile(filePath))
  } catch (err) {
    throw new Error(
      `verify-claude-sdk-absence: refusing to scan — ${filePath} could not be parsed (${err?.message ?? String(err)})`,
    )
  }
  const found = new Set()
  walkAst(ast.program, (node) => {
    if (node.type === 'ImportDeclaration' || node.type === 'ExportAllDeclaration') {
      const specifier = literalSpecifier(node.source)
      if (specifier) found.add(specifier)
      return
    }
    if (node.type === 'ExportNamedDeclaration') {
      const specifier = literalSpecifier(node.source)
      if (specifier) found.add(specifier)
      return
    }
    if (node.type === 'ImportExpression') {
      const specifier = literalSpecifier(node.source)
      if (specifier) found.add(specifier)
      return
    }
    if (node.type !== 'CallExpression' || !isRequireLikeCallee(node.callee)) return
    const specifier = literalSpecifier(node.arguments[0])
    if (specifier) found.add(specifier)
  })
  return [...found]
}

/**
 * The owning package name for a bare import specifier
 * (`@scope/name/deep/path` → `@scope/name`, `pkg/sub` → `pkg`). Relative and
 * absolute specifiers have no package name.
 *
 * @param {string} specifier
 * @returns {string|null}
 */
export function packageNameFromSpecifier(specifier) {
  if (typeof specifier !== 'string' || specifier.length === 0) return null
  if (specifier.startsWith('.') || specifier.startsWith('/')) return null
  if (specifier.startsWith('node:') || specifier.startsWith('data:')) return null
  const parts = specifier.split('/')
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]
}

/**
 * The package a lockfile key owns. v2/v3 keys are install PATHS
 * (`node_modules/a/node_modules/b` → `b`); v1 `dependencies` keys are already
 * bare names.
 *
 * @param {string} key
 * @returns {string|null}
 */
export function packageNameFromLockKey(key) {
  if (typeof key !== 'string' || key.length === 0) return null
  const marker = 'node_modules/'
  const at = key.lastIndexOf(marker)
  const name = at === -1 ? key : key.slice(at + marker.length)
  return name.length > 0 ? name : null
}

// ---------------------------------------------------------------------------
// Scans
// ---------------------------------------------------------------------------

/** @typedef {{kind: string, package?: string, path: string, detail: string}} AbsenceViolation */

const toPosix = (p) => p.split(sep).join('/')

/**
 * Read a JSON file that is known to exist. A parse failure THROWS: silently
 * treating an unreadable manifest/lock as "nothing declared" would disable a
 * whole violation class and mint a false green.
 *
 * @param {string} absPath
 * @returns {object|null} null only when the parsed value is not an object
 */
function readJsonStrict(absPath) {
  let parsed
  try {
    parsed = JSON.parse(readFileSync(absPath, 'utf8'))
  } catch (err) {
    throw new Error(
      `verify-claude-sdk-absence: refusing to scan — ${absPath} exists but could not be read as JSON (${err?.message ?? String(err)})`,
    )
  }
  return parsed && typeof parsed === 'object' ? parsed : null
}

/**
 * @param {string} manifestPath
 * @param {AbsenceViolation[]} violations
 */
function scanManifest(manifestPath, violations) {
  if (!existsSync(manifestPath)) return
  const manifest = readJsonStrict(manifestPath)
  if (!manifest) return
  for (const field of DEPENDENCY_FIELDS) {
    // `overrides`/`resolutions` nest (`{"pkg": {"nested": "1.0"}}`), so every
    // key at every depth is a potential ownership declaration.
    const walk = (block, trail) => {
      if (!block || typeof block !== 'object' || Array.isArray(block)) return
      for (const [name, value] of Object.entries(block)) {
        if (isForbiddenPackageName(name)) {
          violations.push({
            kind: 'direct-dependency',
            package: name,
            path: manifestPath,
            detail: `${[...trail, name].join('.')} is declared (${JSON.stringify(value)})`,
          })
        }
        walk(value, [...trail, name])
      }
    }
    walk(manifest[field], [field])
  }
}

/**
 * @param {string} lockPath
 * @param {AbsenceViolation[]} violations
 */
function scanLockfile(lockPath, violations) {
  if (!existsSync(lockPath)) return
  const lock = readJsonStrict(lockPath)
  if (!lock) return
  const seen = new Set()
  /**
   * @param {string} key - lock key (v2/v3 install path, or v1 bare name)
   * @param {object} [node] - the lock entry, for alias detection
   */
  const record = (key, node) => {
    // An npm ALIAS hides the real package behind an innocent key
    // (`"legacy-engine": "npm:@anthropic-ai/claude-agent-sdk@0.3.199"` →
    // key `node_modules/legacy-engine`). The entry's own `name`/`resolved`
    // still names the truth, so all three are checked.
    const candidates = [packageNameFromLockKey(key), node?.name, aliasTargetFromResolved(node)]
    const name = candidates.find((candidate) => isForbiddenPackageName(candidate))
    if (!name) return
    if (seen.has(key)) return
    seen.add(key)
    const aliased = packageNameFromLockKey(key) !== name
    violations.push({
      kind: 'lock-entry',
      package: name,
      path: lockPath,
      detail: `lock entry ${key} resolves ${name}${aliased ? ' (npm alias)' : ''}`,
    })
  }
  // lockfileVersion 2/3
  const packageKeys = Object.keys(lock.packages ?? {})
  for (const key of packageKeys) record(key, lock.packages[key])
  // lockfileVersion 1 (recursive `dependencies` tree). v2 carries BOTH shapes;
  // walking the v1 tree whenever `packages` is absent OR empty means a lock
  // with `"packages": {}` and a populated tree is still read.
  const walkV1 = (tree) => {
    if (!tree || typeof tree !== 'object') return
    for (const [name, node] of Object.entries(tree)) {
      record(name, node)
      walkV1(node?.dependencies)
    }
  }
  if (packageKeys.length === 0) walkV1(lock.dependencies)
}

/**
 * The aliased package name in a lock entry's `version`/`resolved`
 * (`npm:@scope/pkg@1.2.3` → `@scope/pkg`), or null.
 *
 * @param {object} [node]
 * @returns {string|null}
 */
function aliasTargetFromResolved(node) {
  for (const field of [node?.version, node?.resolved]) {
    if (typeof field !== 'string' || !field.startsWith('npm:')) continue
    const spec = field.slice('npm:'.length)
    const at = spec.lastIndexOf('@')
    return at > 0 ? spec.slice(0, at) : spec
  }
  return null
}

/**
 * A forbidden package physically installed under `<root>/node_modules`,
 * including NESTED copies (a transitive dep re-installing the Agent SDK
 * deeper in the tree still ships it).
 *
 * `visited` holds the realpath of every `node_modules` already walked, so a
 * symlinked/hoisted tree (npm workspaces, pnpm-style links) terminates
 * instead of recursing forever.
 *
 * @param {string} root
 * @param {AbsenceViolation[]} violations
 * @param {Set<string>} [visited]
 */
function scanInstalledPackages(root, violations, visited = new Set()) {
  const nodeModules = join(root, 'node_modules')
  if (!existsSync(nodeModules)) return
  let nodeModulesReal
  try {
    nodeModulesReal = realpathSync(nodeModules)
  } catch {
    return
  }
  if (visited.has(nodeModulesReal)) return
  visited.add(nodeModulesReal)

  /**
   * @param {string} abs - the installed package directory or file
   * @param {string} name - the name it is installed UNDER
   */
  const recordInstalled = (abs, name) => {
    // An npm alias installs the package under an innocent directory name, so
    // the directory's own package.json `name` is checked too.
    const manifestPath = join(abs, 'package.json')
    const realName = existsSync(manifestPath) ? readJsonStrict(manifestPath)?.name : null
    const forbidden = isForbiddenPackageName(name)
      ? name
      : isForbiddenPackageName(realName)
        ? realName
        : null
    if (!forbidden) return
    violations.push({
      kind: 'installed-package',
      package: forbidden,
      path: abs,
      detail: `${forbidden} is installed (${lstatSync(abs).isDirectory() ? 'directory' : 'file'})${
        forbidden === name ? '' : ` under the alias ${name}`
      } in ${toPosix(relative(root, nodeModules)) || 'node_modules'}`,
    })
  }

  for (const entry of readdirSync(nodeModules, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    // `.pnpm` is NOT skipped: a non-hoisted pnpm store is exactly where a
    // forbidden package would hide. Other dot-entries (`.bin`, `.package-lock`)
    // hold no packages.
    if (entry.name.startsWith('.') && entry.name !== '.pnpm') continue
    const abs = join(nodeModules, entry.name)
    let isDir
    try {
      isDir = statSync(abs).isDirectory()
    } catch {
      continue
    }
    if (!isDir) continue
    // `@scope/` and the pnpm store `.pnpm/<pkg>@<ver>/` are CONTAINERS — the
    // package roots are one level deeper.
    if (entry.name.startsWith('@')) {
      for (const child of readdirSync(abs).sort()) {
        const childAbs = join(abs, child)
        recordInstalled(childAbs, `${entry.name}/${child}`)
        scanInstalledPackages(childAbs, violations, visited)
      }
      continue
    }
    if (entry.name === '.pnpm') {
      for (const child of readdirSync(abs).sort()) {
        scanInstalledPackages(join(abs, child), violations, visited)
      }
      continue
    }
    // Unscoped top-level dirs are checked by their own manifest name so an
    // npm alias (`node_modules/legacy-engine` → the Agent SDK) is caught.
    recordInstalled(abs, entry.name)
    scanInstalledPackages(abs, violations, visited)
  }
}

/**
 * Nested shipped package manifests under sidecarRoot, excluding installed
 * dependencies and generated payload data.
 *
 * @param {string} sidecarRoot
 * @param {string} [root]
 * @param {string[]} [acc]
 * @returns {string[]}
 */
function collectNestedManifestPaths(sidecarRoot, root = sidecarRoot, acc = []) {
  if (!existsSync(root)) return acc
  for (const entry of readdirSync(root, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (entry.name.startsWith('.')) continue
    const abs = join(root, entry.name)
    if (entry.isDirectory()) {
      if (MANIFEST_SKIP_DIRS.has(entry.name)) continue
      if (MANIFEST_SKIP_PATHS.has(toPosix(relative(sidecarRoot, abs)))) continue
      collectNestedManifestPaths(sidecarRoot, abs, acc)
      continue
    }
    if (
      entry.isFile() &&
      entry.name === 'package.json' &&
      abs !== join(sidecarRoot, 'package.json')
    ) {
      acc.push(abs)
    }
  }
  return acc
}

/**
 * Scans nested shipped package manifests for forbidden ownership declarations
 * and vendored copies of forbidden packages outside node_modules.
 *
 * @param {string} sidecarRoot
 * @param {AbsenceViolation[]} violations
 */
function scanNestedShippedManifests(sidecarRoot, violations) {
  for (const manifestPath of collectNestedManifestPaths(sidecarRoot)) {
    scanManifest(manifestPath, violations)
    const manifest = readJsonStrict(manifestPath)
    if (!isForbiddenPackageName(manifest?.name)) continue
    violations.push({
      kind: 'installed-package',
      package: manifest.name,
      path: dirname(manifestPath),
      detail: `${manifest.name} is vendored outside node_modules via ${toPosix(relative(sidecarRoot, manifestPath))}`,
    })
  }
}

/**
 * @param {string} sidecarRoot
 * @param {AbsenceViolation[]} violations
 */
function scanDeletedRuntimeFiles(sidecarRoot, violations) {
  for (const rel of DELETED_RUNTIME_FILES) {
    const abs = join(sidecarRoot, ...rel.split('/'))
    if (!existsSync(abs)) continue
    violations.push({
      kind: 'deleted-runtime-file',
      path: abs,
      detail: `Claude-only runtime module still present: ${rel}`,
    })
  }
}

/**
 * Every live runtime source file under `sidecarRoot` (installed dependencies
 * and the staged `orion-pi-runtime/generated` payload excluded).
 *
 * @param {string} sidecarRoot - the scan root, used for skip-path matching
 * @param {string} root - the directory currently being walked
 * @param {string[]} acc
 * @returns {string[]}
 */
function collectSourceFiles(sidecarRoot, root = sidecarRoot, acc = []) {
  if (!existsSync(root)) return acc
  for (const entry of readdirSync(root, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (entry.name.startsWith('.')) continue
    const abs = join(root, entry.name)
    if (entry.isDirectory()) {
      if (SOURCE_SKIP_DIRS.has(entry.name)) continue
      if (SOURCE_SKIP_PATHS.has(toPosix(relative(sidecarRoot, abs)))) continue
      collectSourceFiles(sidecarRoot, abs, acc)
      continue
    }
    if (!entry.isFile()) continue
    if (entry.name.endsWith('.d.mts') || entry.name.endsWith('.d.ts')) continue
    if (SOURCE_EXTENSIONS.some((ext) => entry.name.endsWith(ext))) acc.push(abs)
  }
  return acc
}

/**
 * @param {string} sidecarRoot
 * @param {AbsenceViolation[]} violations
 */
function scanRuntimeImports(sidecarRoot, violations) {
  const deletedAbs = new Set(
    DELETED_RUNTIME_FILES.map((rel) => resolve(sidecarRoot, ...rel.split('/'))),
  )
  for (const file of collectSourceFiles(sidecarRoot)) {
    let source
    try {
      source = readFileSync(file, 'utf8')
    } catch {
      continue
    }
    for (const specifier of extractImportSpecifiers(source, file)) {
      const pkg = packageNameFromSpecifier(specifier)
      if (isForbiddenPackageName(pkg)) {
        violations.push({
          kind: 'runtime-import',
          package: /** @type {string} */ (pkg),
          path: file,
          detail: `imports ${specifier}`,
        })
        continue
      }
      if (pkg !== null) continue
      // Relative specifier — does it land on a module Task 12 deletes?
      if (!specifier.startsWith('.')) continue
      const target = resolve(dirname(file), specifier)
      if (!deletedAbs.has(target)) continue
      violations.push({
        kind: 'runtime-import',
        path: file,
        detail: `imports deleted runtime module ${specifier}`,
      })
    }
  }
}

/**
 * Scan a repo root and/or a sidecar root for the removed Claude Agent SDK
 * runtime's presence.
 *
 * @param {{repoRoot?: string|null, sidecarRoot?: string|null}} options
 * @returns {{ok: boolean, scannerVersion: number, scannedRoots: string[], violations: AbsenceViolation[]}}
 */
export function scanClaudeRuntimeAbsence({ repoRoot = null, sidecarRoot = null } = {}) {
  if (!repoRoot && !sidecarRoot) {
    throw new Error('verify-claude-sdk-absence: at least one of --repo-root / --sidecar-root is required')
  }
  /** @type {AbsenceViolation[]} */
  const violations = []
  const scannedRoots = []

  // A root that exists but holds no package.json is almost certainly a
  // misconfigured path (a shifted bundle layout, a shell variable that did not
  // expand). Scanning it would report a confident, VACUOUS green — refuse.
  const requireScannableRoot = (value, label) => {
    const root = resolve(value)
    if (!existsSync(root)) {
      throw new Error(`verify-claude-sdk-absence: ${label} does not exist: ${root}`)
    }
    if (!existsSync(join(root, 'package.json'))) {
      throw new Error(
        `verify-claude-sdk-absence: refusing to report a vacuous pass — ${label} has no package.json (not a scannable root): ${root}`,
      )
    }
    return root
  }

  if (repoRoot) {
    const root = requireScannableRoot(repoRoot, 'repo root')
    scannedRoots.push(root)
    scanManifest(join(root, 'package.json'), violations)
    for (const lockfile of LOCKFILES) scanLockfile(join(root, lockfile), violations)
    scanInstalledPackages(root, violations)
  }

  if (sidecarRoot) {
    const root = requireScannableRoot(sidecarRoot, 'sidecar root')
    scannedRoots.push(root)
    scanManifest(join(root, 'package.json'), violations)
    for (const lockfile of LOCKFILES) scanLockfile(join(root, lockfile), violations)
    scanInstalledPackages(root, violations)
    scanNestedShippedManifests(root, violations)
    scanDeletedRuntimeFiles(root, violations)
    scanRuntimeImports(root, violations)
  }

  return {
    ok: violations.length === 0,
    scannerVersion: ABSENCE_SCANNER_VERSION,
    scannedRoots,
    violations,
  }
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

export const USAGE =
  'Usage: verify-claude-sdk-absence.mjs [--repo-root <dir>] [--sidecar-root <dir>] [--json]'

export function parseArgs(argv) {
  const args = { repoRoot: null, sidecarRoot: null, json: false, help: false }
  // A missing option value must NOT silently resolve to cwd — that is how a
  // misconfigured release job scans the wrong tree and reports a vacuous pass.
  const takeValue = (flag, value) => {
    if (typeof value !== 'string' || value.length === 0 || value.startsWith('-')) {
      throw new Error(`${flag} requires a directory argument`)
    }
    return resolve(value)
  }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--repo-root') args.repoRoot = takeValue(a, argv[++i])
    else if (a === '--sidecar-root') args.sidecarRoot = takeValue(a, argv[++i])
    else if (a === '--json') args.json = true
    else if (a === '--help' || a === '-h') args.help = true
    else throw new Error(`unknown argument: ${a}`)
  }
  return args
}

/**
 * @param {string[]} argv
 * @param {{log?: (msg: string) => void, error?: (msg: string) => void}} [io]
 * @returns {number} process exit code
 */
export function main(argv, io = {}) {
  const log = io.log ?? ((msg) => process.stdout.write(`${msg}\n`))
  const error = io.error ?? ((msg) => process.stderr.write(`${msg}\n`))
  let args
  try {
    args = parseArgs(argv)
  } catch (err) {
    error(`verify-claude-sdk-absence: ${err?.message ?? String(err)}`)
    return 1
  }
  if (args.help) {
    log(USAGE)
    return 0
  }
  let result
  try {
    result = scanClaudeRuntimeAbsence({ repoRoot: args.repoRoot, sidecarRoot: args.sidecarRoot })
  } catch (err) {
    error(`${err?.message ?? String(err)}`)
    return 1
  }
  if (args.json) {
    log(JSON.stringify(result))
  } else if (result.ok) {
    log(
      `[verify-claude-sdk-absence] OK — no Claude Agent SDK runtime under ${result.scannedRoots.join(', ')}`,
    )
  } else {
    error(`[verify-claude-sdk-absence] ${result.violations.length} violation(s):`)
    for (const v of result.violations) {
      error(`  - ${v.kind}: ${v.path} — ${v.detail}`)
    }
  }
  return result.ok ? 0 : 1
}

// Spec 9 Task 16: realpath BOTH sides. Node's ESM loader realpaths the main
// entry before deriving `import.meta.url`, but `resolve()` does not resolve
// symlinks — so invoking this script through a symlinked path (on macOS every
// `/tmp` and `/var` path is one) made `isMain` false, `main()` never run, and
// the process exit 0 SILENTLY. For a gate script a silent 0 is a pass, so the
// verifier reported clean on a tree that still carried the SDK.
const isMain = (() => {
  const entry = process.argv[1]
  if (!entry) return false
  const self = fileURLToPath(import.meta.url)
  try {
    return realpathSync(entry) === realpathSync(self)
  } catch {
    return resolve(entry) === self
  }
})()
if (isMain) {
  process.exitCode = main(process.argv.slice(2))
}
