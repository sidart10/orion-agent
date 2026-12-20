#!/usr/bin/env node
// Spec 8 (Phase C, C1) — SLIM verifier for a built Orion .app candidate.
//
// Validates the installed bundle and writes a DIGEST-BOUND
// bundle-attestation.json that later proof receipts must re-verify against
// (scripts/run-pi-installed-smoke.mjs refuses a PASS receipt unless the
// attestation still matches freshly recomputed digests).
//
// Checks (slim — Spec 8 scope):
//   - .app structure (Contents/Resources + Contents/MacOS + Info.plist)
//   - private @orion/pi-runtime package present under Resources/sidecar
//   - staged generated/ inventory authenticates: detached manifest.sha256
//     matches the exact manifest.json bytes; every entry exists with the
//     manifest byte length + sha256; NO unlisted payloads
//   - sourceCommit read ONLY from the bundled generated/build-provenance.json;
//     REFUSES "development-unattested"
//   - locked Pi packages (@earendil-works/pi-ai + pi-coding-agent) resolve
//     from the INSTALLED sidecar and match the installed sidecar
//     package.json exact pins
//   - containment: no runtime resource resolves from outside the .app
//     (symlinks escaping into the source checkout, $HOME, or a project .pi
//     tree fail)
//
//   - Spec 9 Task 11: the INSTALLED sidecar carries no Claude Agent SDK
//     runtime — direct manifest/lock ownership, installed package bytes,
//     Claude-only runtime modules, and live runtime imports (the shared
//     definition lives in src-tauri/sidecar/scripts/verify-claude-sdk-absence.mjs,
//     so release jobs and this verifier can never drift apart)
//
// DELIBERATE OMISSION:
//   - NO per-entry mode check (the packaged contract canary already owns
//     exec-bit tampering; this verifier is byte/digest-bound).
//
// Attestation fields (schemaVersion 2 adds absenceScan): appPath,
// executableSha256, resourceInventorySha256
// (sha256 over the sorted "<sha256>  <path>\n" content inventory of
// Contents/Resources), packageManifestSha256 (the @orion/pi-runtime
// package.json bytes), detachedManifestSha256 (the verified content of
// generated/manifest.sha256), auxiliaryInventorySha256 (Spec 8 F7 — sha256
// over the sorted "<sha256>  <path>\n" inventory of Contents/Info.plist,
// every file under Contents/Frameworks/ when present, and every additional
// Contents/MacOS entry beyond the CFBundleExecutable; paths app-relative),
// bundleSha256 (composite of the five digests), version (Info.plist
// CFBundleShortVersionString), sourceCommit.
//
// Usage:
//   npm run verify:pi-only-bundle -- --app <path/to/Orion.app>
//   node scripts/verify-pi-only-bundle.mjs --app <app> [--out <attestation>]

import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  ABSENCE_SCANNER_VERSION,
  scanClaudeRuntimeAbsence,
} from '../src-tauri/sidecar/scripts/verify-claude-sdk-absence.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, '..')

export const DEFAULT_ATTESTATION_PATH = join(
  REPO_ROOT,
  'artifacts',
  'pi-only-proof',
  'bundle-attestation.json',
)

const sha256Hex = (bytes) => createHash('sha256').update(bytes).digest('hex')

function fail(message) {
  throw new Error(`verify-pi-only-bundle: ${message}`)
}

export function parseArgs(argv) {
  const args = { appPath: null, outPath: DEFAULT_ATTESTATION_PATH, json: false }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--app') args.appPath = resolve(argv[++i] ?? '')
    else if (a === '--out') args.outPath = resolve(argv[++i] ?? '')
    else if (a === '--json') args.json = true
    else if (a === '--help' || a === '-h') {
      console.log(
        'Usage: verify-pi-only-bundle.mjs --app <path/to/Orion.app> [--out <attestation.json>] [--json]',
      )
      process.exit(0)
    } else throw new Error(`unknown argument: ${a}`)
  }
  return args
}

// ---------------------------------------------------------------------------
// Bundle inspection helpers
// ---------------------------------------------------------------------------

/** Minimal Info.plist string-value reader (no plist dependency). */
function readPlistString(plistXml, key) {
  const pattern = new RegExp(
    `<key>${key}</key>\\s*<string>([^<]*)</string>`,
  )
  const match = plistXml.match(pattern)
  return match ? match[1] : null
}

/**
 * Sorted posix-relative file inventory of a tree. Every symlink must
 * resolve INSIDE `containRoot` (containment: nothing in the bundle may
 * resolve from the source checkout, $HOME, or a project .pi tree).
 *
 * M4: `visitedDirs` tracks the realpath identity of every directory already
 * walked — a directory symlink that loops back to an ancestor (infinite
 * recursion) or aliases an already-walked sibling (duplicate inventory
 * entries) fails typed instead of recursing/double-counting.
 */
function walkContained(dir, base, containRootReal, acc = [], visitedDirs = new Set()) {
  const dirReal = realpathSync(dir)
  if (visitedDirs.has(dirReal)) {
    fail(
      `symlink cycle / aliased directory inside bundle (already walked): ${dir} -> ${dirReal}`,
    )
  }
  visitedDirs.add(dirReal)
  for (const name of readdirSync(dir).sort()) {
    const abs = join(dir, name)
    const st = lstatSync(abs)
    if (st.isSymbolicLink()) {
      const real = realpathSync(abs)
      if (real !== containRootReal && !real.startsWith(containRootReal + sep)) {
        fail(
          `runtime resource resolves from outside the bundle (containment violation): ${abs} -> ${real}`,
        )
      }
      const target = statSync(abs)
      if (target.isDirectory()) {
        walkContained(abs, base, containRootReal, acc, visitedDirs)
        continue
      }
      acc.push(relative(base, abs).split(sep).join('/'))
      continue
    }
    if (st.isDirectory()) walkContained(abs, base, containRootReal, acc, visitedDirs)
    else if (st.isFile()) acc.push(relative(base, abs).split(sep).join('/'))
    else fail(`non-regular entry in bundle: ${abs}`)
  }
  return acc
}

function resolveExecutablePath(appPath) {
  const plistPath = join(appPath, 'Contents', 'Info.plist')
  if (!existsSync(plistPath)) fail(`missing Info.plist under ${appPath}`)
  const plist = readFileSync(plistPath, 'utf8')
  const executableName = readPlistString(plist, 'CFBundleExecutable')
  if (!executableName) fail('Info.plist does not declare CFBundleExecutable')
  const execPath = join(appPath, 'Contents', 'MacOS', executableName)
  if (!existsSync(execPath)) fail(`missing bundle executable: ${execPath}`)
  const version = readPlistString(plist, 'CFBundleShortVersionString')
  if (!version) fail('Info.plist does not declare CFBundleShortVersionString')
  return { execPath, executableName, version }
}

/**
 * Compute the four bound digests + the composite bundle digest for an .app.
 * Pure inspection: no attestation writes, but containment violations fail.
 */
export function computeBundleDigests(appPath) {
  const app = resolve(appPath)
  if (!existsSync(app)) fail(`app bundle does not exist: ${app}`)
  const resourcesDir = join(app, 'Contents', 'Resources')
  if (!existsSync(resourcesDir)) fail(`missing Contents/Resources under ${app}`)
  const { execPath, executableName, version } = resolveExecutablePath(app)

  const executableSha256 = sha256Hex(readFileSync(execPath))

  // Content-bound inventory of every Resources file: sorted
  // "<sha256>  <path>\n" lines hashed. Containment enforced during the walk.
  const appReal = realpathSync(app)
  const inventoryPaths = walkContained(resourcesDir, resourcesDir, appReal)
  const inventoryLines = inventoryPaths
    .map((rel) => `${sha256Hex(readFileSync(join(resourcesDir, ...rel.split('/'))))}  ${rel}\n`)
    .join('')
  const resourceInventorySha256 = sha256Hex(Buffer.from(inventoryLines, 'utf8'))

  const packageManifestPath = join(resourcesDir, 'sidecar', 'orion-pi-runtime', 'package.json')
  if (!existsSync(packageManifestPath)) {
    fail(`missing @orion/pi-runtime package manifest: ${packageManifestPath}`)
  }
  const packageManifestSha256 = sha256Hex(readFileSync(packageManifestPath))

  const detachedPath = join(
    resourcesDir,
    'sidecar',
    'orion-pi-runtime',
    'generated',
    'manifest.sha256',
  )
  if (!existsSync(detachedPath)) fail(`missing detached manifest hash: ${detachedPath}`)
  const detachedManifestSha256 = readFileSync(detachedPath, 'utf8').trim()
  if (!/^[0-9a-f]{64}$/.test(detachedManifestSha256)) {
    fail(`detached manifest.sha256 is not a lowercase sha256: ${detachedPath}`)
  }

  // Auxiliary inventory (Spec 8, F7): everything executable-adjacent that the
  // Resources walk does NOT cover — Contents/Info.plist, the whole
  // Contents/Frameworks/ tree when present, and any additional binary in
  // Contents/MacOS beyond the CFBundleExecutable. Same sorted
  // "<sha256>  <path>\n" shape as the resource inventory (paths app-relative)
  // so an edited plist, a swapped/injected dylib, or a smuggled helper
  // binary invalidates the attestation.
  const contentsDir = join(app, 'Contents')
  const auxiliaryLines = [
    `${sha256Hex(readFileSync(join(contentsDir, 'Info.plist')))}  Contents/Info.plist\n`,
  ]
  const frameworksDir = join(contentsDir, 'Frameworks')
  if (existsSync(frameworksDir)) {
    for (const rel of walkContained(frameworksDir, app, appReal)) {
      auxiliaryLines.push(`${sha256Hex(readFileSync(join(app, ...rel.split('/'))))}  ${rel}\n`)
    }
  }
  const executableRel = `Contents/MacOS/${executableName}`
  for (const rel of walkContained(join(contentsDir, 'MacOS'), app, appReal)) {
    if (rel === executableRel) continue // already bound as executableSha256
    auxiliaryLines.push(`${sha256Hex(readFileSync(join(app, ...rel.split('/'))))}  ${rel}\n`)
  }
  auxiliaryLines.sort()
  const auxiliaryInventorySha256 = sha256Hex(Buffer.from(auxiliaryLines.join(''), 'utf8'))

  const bundleSha256 = sha256Hex(
    Buffer.from(
      `${executableSha256}\n${resourceInventorySha256}\n${packageManifestSha256}\n${detachedManifestSha256}\n${auxiliaryInventorySha256}\n`,
      'utf8',
    ),
  )

  return {
    executableSha256,
    resourceInventorySha256,
    packageManifestSha256,
    detachedManifestSha256,
    auxiliaryInventorySha256,
    bundleSha256,
    executableName,
    version,
  }
}

// ---------------------------------------------------------------------------
// Verification
// ---------------------------------------------------------------------------

function verifyStagedRuntime(resourcesDir) {
  const sidecarDir = join(resourcesDir, 'sidecar')
  if (!existsSync(sidecarDir)) fail(`missing Resources/sidecar under ${resourcesDir}`)
  const packageRoot = join(sidecarDir, 'orion-pi-runtime')
  const packageManifestPath = join(packageRoot, 'package.json')
  if (!existsSync(packageManifestPath)) {
    fail(`missing private @orion/pi-runtime package under installed sidecar: ${packageRoot}`)
  }
  const pkg = JSON.parse(readFileSync(packageManifestPath, 'utf8'))
  if (pkg.name !== '@orion/pi-runtime') fail(`unexpected runtime package name: ${pkg.name}`)
  if (pkg.private !== true) fail('the @orion/pi-runtime package must be private')

  // Contract 7 inventory authentication.
  const generatedDir = join(packageRoot, 'generated')
  if (!existsSync(generatedDir)) fail(`missing staged generated/ under ${packageRoot}`)
  // L9: existence-check both inventory files in house style before reading —
  // a missing file is a verification failure, not a raw ENOENT crash.
  const manifestPath = join(generatedDir, 'manifest.json')
  if (!existsSync(manifestPath)) fail(`missing staged manifest.json: ${manifestPath}`)
  const detachedManifestPath = join(generatedDir, 'manifest.sha256')
  if (!existsSync(detachedManifestPath)) {
    fail(`missing detached manifest hash: ${detachedManifestPath}`)
  }
  const manifestBytes = readFileSync(manifestPath)
  const detached = readFileSync(detachedManifestPath, 'utf8')
  if (detached !== `${sha256Hex(manifestBytes)}\n`) {
    fail('detached manifest.sha256 does not authenticate the exact manifest.json bytes')
  }
  const manifest = JSON.parse(manifestBytes.toString('utf8'))
  if (manifest.schemaVersion !== 1) fail('unexpected staged manifest schemaVersion')
  const entries = manifest.entries ?? []
  for (const entry of entries) {
    // F9 (Spec 8 hardening): a manifest entry path must stay INSIDE
    // generated/ — reject absolute paths, drive-letter/backslash forms, and
    // any `..` (or empty) segment BEFORE joining, so a hostile manifest can
    // never authenticate bytes outside the staged tree.
    const entryPath = typeof entry.path === 'string' ? entry.path : ''
    const segments = entryPath.split('/')
    if (
      !entryPath ||
      entryPath.startsWith('/') ||
      /^[A-Za-z]:/.test(entryPath) ||
      entryPath.includes('\\') ||
      segments.includes('..') ||
      segments.includes('.') ||
      segments.includes('')
    ) {
      fail(
        `manifest entry path is absolute or traverses outside generated/ (refused): ${JSON.stringify(entry.path)}`,
      )
    }
    const abs = join(generatedDir, ...entry.path.split('/'))
    if (!existsSync(abs)) fail(`manifest entry missing on disk: ${entry.path}`)
    const bytes = readFileSync(abs)
    if (bytes.length !== entry.bytes) fail(`byte-length mismatch for ${entry.path}`)
    if (sha256Hex(bytes) !== entry.sha256) fail(`sha256 mismatch for ${entry.path}`)
  }
  const listed = new Set(entries.map((entry) => entry.path))
  const appReal = realpathSync(resolve(resourcesDir, '..', '..'))
  const actual = walkContained(generatedDir, generatedDir, appReal).filter(
    (p) => p !== 'manifest.json' && p !== 'manifest.sha256',
  )
  const unlisted = actual.filter((p) => !listed.has(p))
  if (unlisted.length > 0) {
    fail(`unlisted payload(s) under generated/: ${unlisted.join(', ')}`)
  }

  // Provenance: read ONLY from the bundled build-provenance.json.
  const provenancePath = join(generatedDir, 'build-provenance.json')
  if (!existsSync(provenancePath)) fail(`missing bundled build provenance: ${provenancePath}`)
  const provenance = JSON.parse(readFileSync(provenancePath, 'utf8'))
  if (typeof provenance.sourceCommit !== 'string' || provenance.sourceCommit.length === 0) {
    fail('bundled build provenance is missing sourceCommit')
  }
  if (provenance.sourceCommit === 'development-unattested') {
    fail(
      'REFUSED: the bundle attests development-unattested provenance — build the candidate ' +
        'through scripts/build-pi-only-candidate.mjs (or release CI) so ORION_BUILD_SOURCE_COMMIT is set',
    )
  }
  if (!/^[0-9a-f]{7,40}$/i.test(provenance.sourceCommit)) {
    fail(`attested sourceCommit must be a commit sha, received ${JSON.stringify(provenance.sourceCommit)}`)
  }

  return { sidecarDir, packageRoot, sourceCommit: provenance.sourceCommit }
}

function verifyLockedPiPackages(sidecarDir) {
  const sidecarManifestPath = join(sidecarDir, 'package.json')
  if (!existsSync(sidecarManifestPath)) fail(`missing installed sidecar package.json: ${sidecarManifestPath}`)
  const sidecarManifest = JSON.parse(readFileSync(sidecarManifestPath, 'utf8'))
  const pin = (name) => {
    const spec = sidecarManifest.dependencies?.[name]
    if (typeof spec !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(spec)) {
      fail(`installed sidecar must pin ${name} to one exact version, received ${JSON.stringify(spec)}`)
    }
    return spec
  }
  const piAiPin = pin('@earendil-works/pi-ai')
  const codingAgentPin = pin('@earendil-works/pi-coding-agent')

  const codingAgentRoot = join(sidecarDir, 'node_modules', '@earendil-works', 'pi-coding-agent')
  if (!existsSync(join(codingAgentRoot, 'dist', 'index.js'))) {
    fail(`locked pi-coding-agent does not resolve from the installed sidecar: ${codingAgentRoot}`)
  }
  const codingAgentVersion = JSON.parse(
    readFileSync(join(codingAgentRoot, 'package.json'), 'utf8'),
  ).version
  if (codingAgentVersion !== codingAgentPin) {
    fail(`installed pi-coding-agent ${codingAgentVersion} does not match the locked pin ${codingAgentPin}`)
  }

  // Nested shrinkwrapped copy first (the copy pi-coding-agent actually
  // loads), hoisted sibling second — mirrors the packaged contract canary.
  const compatCandidates = [
    join(codingAgentRoot, 'node_modules', '@earendil-works', 'pi-ai', 'dist', 'compat.js'),
    join(sidecarDir, 'node_modules', '@earendil-works', 'pi-ai', 'dist', 'compat.js'),
  ]
  const compatEntry = compatCandidates.find((candidate) => existsSync(candidate))
  if (!compatEntry) fail(`locked pi-ai does not resolve from the installed sidecar: ${sidecarDir}`)
  const piAiVersion = JSON.parse(
    readFileSync(resolve(dirname(compatEntry), '..', 'package.json'), 'utf8'),
  ).version
  if (piAiVersion !== piAiPin) {
    fail(`installed pi-ai ${piAiVersion} does not match the locked pin ${piAiPin}`)
  }
}

/**
 * Spec 9 Task 11 — the installed sidecar must carry no Claude Agent SDK
 * runtime. Delegates to the SHARED definition so this verifier, the release
 * jobs, and the repo-side gate can never disagree about what "absent" means.
 *
 * @param {string} sidecarDir
 * @returns {{scannerVersion: number, violationCount: number}}
 */
function verifyClaudeRuntimeAbsent(sidecarDir) {
  const result = scanClaudeRuntimeAbsence({ sidecarRoot: sidecarDir })
  if (!result.ok) {
    fail(
      `installed sidecar still carries the Claude Agent SDK runtime (${result.violations.length} violation(s)):\n` +
        result.violations.map((v) => `  - ${v.kind}: ${v.path} — ${v.detail}`).join('\n'),
    )
  }
  return { scannerVersion: result.scannerVersion, violationCount: result.violations.length }
}

function writeFileAtomic(destAbs, content) {
  mkdirSync(dirname(destAbs), { recursive: true })
  const tmp = join(dirname(destAbs), `.attest-tmp-${randomUUID()}`)
  writeFileSync(tmp, content)
  renameSync(tmp, destAbs)
}

/**
 * @typedef {object} BundleAttestation
 * @property {number} schemaVersion
 * @property {string} appPath
 * @property {string} executableSha256
 * @property {string} resourceInventorySha256
 * @property {string} packageManifestSha256
 * @property {string} detachedManifestSha256
 * @property {string} auxiliaryInventorySha256
 * @property {string} bundleSha256
 * @property {string} version
 * @property {string} sourceCommit
 * @property {AbsenceScanRecord} absenceScan
 * @property {string} createdAt
 */

/**
 * @typedef {object} AbsenceScanRecord
 * @property {number} scannerVersion
 * @property {boolean} ok
 * @property {number} violationCount
 * @property {string} scannedRoot - app-relative sidecar root that was scanned
 */

/**
 * Verify a built .app candidate and write the digest-bound attestation.
 *
 * @param {object} options
 * @param {string} options.appPath
 * @param {string} [options.outPath]
 * @param {(msg: string) => void} [options.log]
 * @returns {{attestation: BundleAttestation, attestationPath: string}}
 */
export function verifyPiOnlyBundle({ appPath, outPath = DEFAULT_ATTESTATION_PATH, log = console.log }) {
  if (!appPath) fail('an --app path is required')
  const app = resolve(appPath)
  const resourcesDir = join(app, 'Contents', 'Resources')

  const { sidecarDir, sourceCommit } = verifyStagedRuntime(resourcesDir)
  verifyLockedPiPackages(sidecarDir)

  // Digests BEFORE the absence scan: computeBundleDigests runs the containment
  // walk, so a bundle whose node_modules symlinks out into a dev checkout
  // fails with the crisp containment error rather than an absence violation
  // citing a path outside the .app.
  const digests = computeBundleDigests(app)
  const absence = verifyClaudeRuntimeAbsent(sidecarDir)

  /** @type {BundleAttestation} */
  const attestation = {
    schemaVersion: 2,
    appPath: app,
    executableSha256: digests.executableSha256,
    resourceInventorySha256: digests.resourceInventorySha256,
    packageManifestSha256: digests.packageManifestSha256,
    detachedManifestSha256: digests.detachedManifestSha256,
    auxiliaryInventorySha256: digests.auxiliaryInventorySha256,
    bundleSha256: digests.bundleSha256,
    version: digests.version,
    sourceCommit,
    absenceScan: {
      scannerVersion: absence.scannerVersion,
      ok: true,
      violationCount: absence.violationCount,
      scannedRoot: relative(app, sidecarDir).split(sep).join('/'),
    },
    createdAt: new Date().toISOString(),
  }
  const attestationPath = resolve(outPath)
  writeFileAtomic(attestationPath, `${JSON.stringify(attestation, null, 2)}\n`)
  log(
    `[verify-pi-only-bundle] attested ${app} (sourceCommit=${sourceCommit}, bundleSha256=${digests.bundleSha256})`,
  )
  return { attestation, attestationPath }
}

/**
 * Re-verify an existing attestation against freshly recomputed digests.
 * Throws when the bundle changed since the attestation was written.
 */
export function assertAttestationFresh(attestationPath, appPath) {
  const path = resolve(attestationPath)
  if (!existsSync(path)) fail(`missing bundle attestation: ${path}`)
  const attestation = JSON.parse(readFileSync(path, 'utf8'))
  const app = resolve(appPath ?? attestation.appPath)
  // Spec 9 Task 11: an attestation minted before the absence scan existed (or
  // one that recorded violations) can never back a proof receipt. The bytes
  // themselves stay bound by resourceInventorySha256 below — reinstalling the
  // SDK into Contents/Resources goes stale on the digest check.
  if (attestation.absenceScan?.ok !== true) {
    fail(
      `bundle attestation does not record a passing Claude-runtime absence scan (schemaVersion=${JSON.stringify(attestation.schemaVersion)}): ${path}`,
    )
  }
  // A scanner bump means the definition of "absent" widened; an attestation
  // minted by the weaker version must be re-earned, not honoured.
  if (attestation.absenceScan.scannerVersion !== ABSENCE_SCANNER_VERSION) {
    fail(
      `bundle attestation was minted by absence scanner v${attestation.absenceScan.scannerVersion}, current is v${ABSENCE_SCANNER_VERSION} — re-run verify:pi-only-bundle: ${path}`,
    )
  }
  const fresh = computeBundleDigests(app)
  for (const field of [
    'executableSha256',
    'resourceInventorySha256',
    'packageManifestSha256',
    'detachedManifestSha256',
    'auxiliaryInventorySha256',
    'bundleSha256',
  ]) {
    if (attestation[field] !== fresh[field]) {
      fail(
        `stale bundle attestation — ${field} mismatch (the bundle changed since it was attested): ${path}`,
      )
    }
  }
  return attestation
}

// ---------------------------------------------------------------------------
// CLI entry
// ---------------------------------------------------------------------------

const isMain =
  process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))

if (isMain) {
  try {
    const args = parseArgs(process.argv.slice(2))
    const { attestation, attestationPath } = verifyPiOnlyBundle({
      appPath: args.appPath,
      outPath: args.outPath,
    })
    if (args.json) process.stdout.write(`${JSON.stringify({ ...attestation, attestationPath })}\n`)
  } catch (error) {
    process.stderr.write(`${error?.message ?? String(error)}\n`)
    process.exitCode = 1
  }
}
