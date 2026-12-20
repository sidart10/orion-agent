#!/usr/bin/env node
// Spec 8 (Phase C, C2) — installed-app smoke orchestrator + FAIL-CLOSED
// proof-receipt writer.
//
// Drives the two proof legs against a BUILT, VERIFIED .app candidate and
// writes digest-bound receipts to artifacts/pi-only-proof/ (gitignored):
//
//   Leg A (launch proof)  — shell-launch Contents/MacOS/<binary>, poll the
//     production localhost server http://localhost:1420 (tauri_plugin_localhost,
//     src-tauri/src/lib.rs), capture `[sidecar]` stderr markers.
//   Leg B (scripted smoke) — run the INSTALLED sidecar's live smoke under the
//     BUNDLED node: $RES/node/bin/node
//       $RES/sidecar/scripts/pi-installed-live-smoke.mjs --sidecar-root $RES/sidecar
//     (double-gated: --confirm-network + ORION_PI_LIVE_SMOKE=1).
//   Manual UI proof — launches and owns the same flag-on candidate while the
//     operator drives one text-only production-UI query. That receipt binds
//     the Firebase-backed active-vault marker + exact-PID open profile DB to
//     the real Pi transcript/runtime identity and a stabilized exactly-one
//     billing assertion. Billing is deliberately NOT attached to Leg B: the
//     tool canary uses two provider turns (tool request + final response).
//
// Receipt contract (slim, fail-closed):
//   - statuses are ONLY PASS | FAIL | BLOCKED_CREDENTIALS |
//     BLOCKED_USER_INTERACTION; any other status REFUSES to write.
//   - a PASS receipt REQUIRES a fresh same-digest bundle-attestation.json:
//     digests are RECOMPUTED from the .app at write time and compared to the
//     attestation (and to the receipt's own digest fields) — a bundle that
//     changed since attestation cannot mint a PASS.
//
// Usage (owner-run — see C3):
//   npm run smoke:pi-installed -- --app <path/to/Orion.app> \
//     --model google/gemini-3-pro-preview --confirm-network \
//     [--out-dir artifacts/pi-only-proof]
//
//   npm run smoke:pi-installed -- --manual-ui --app <path/to/Orion.app> \
//     --model claude-sonnet-4-6 --app-data-dir <dir> --db-path <orion.db> \
//     --device-id <id> [--out-dir artifacts/pi-only-proof]

import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  realpathSync,
  readSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  assertAttestationFresh,
  computeBundleDigests,
  verifyPiOnlyBundle,
} from './verify-pi-only-bundle.mjs'
import { EXIT_CODES as BILLING_EXIT_CODES, runBillingAssert } from './assert-pi-billing-row.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, '..')
const runtimeRequire = createRequire(import.meta.url)

export const DEFAULT_OUT_DIR = join(REPO_ROOT, 'artifacts', 'pi-only-proof')
const LAUNCH_URL = 'http://localhost:1420'
const LAUNCH_TIMEOUT_MS = 90_000

// Spec 9 Task 16: this held '[sidecar] ORION_PI_ONLY forwarded: 1', whose
// emitter Task 10 deleted along with the flag — so EVERY installed run failed
// on an unsatisfiable marker. It is empty rather than repopulated because
// nothing Pi-specific is emitted at LAUNCH: the model registry is lazy and the
// runtime is resolved per query, so the launch leg can only prove bundle
// identity (the four resource-path markers below). Pi-ness is proven at query
// time by REQUIRED_QUERY_MARKERS + the report's `engine` field, and the
// absence of the Claude runtime is proven by verify-pi-only-bundle.mjs's
// embedded scanClaudeRuntimeAbsence — not by any stderr string.
export const REQUIRED_LAUNCH_MARKERS = Object.freeze([])

export function requiredInstalledLaunchMarkers(appPath) {
  const resourcesDir = join(resolve(appPath), 'Contents', 'Resources')
  return [
    ...REQUIRED_LAUNCH_MARKERS,
    `[sidecar] Project root (prod): ${resourcesDir}`,
    `[sidecar] Sidecar dir: ${join(resourcesDir, 'sidecar')}`,
    `[sidecar] Entry script: ${join(resourcesDir, 'sidecar', 'sdk-runner.mjs')}`,
    `[sidecar] Using bundled Node.js (resources): ${join(resourcesDir, 'node', 'bin', 'node')}`,
  ]
}

// Spec 9 Task 16: the literal drifted. pi-model-registry.mjs:382 emits
// '(bare-Claude Pi transport)'; this array still demanded the flag-era
// '(ORION_PI_ONLY bare-claude transport)'. Corrected to the string the runtime
// actually prints — asserted by a unit test against the emitter, so the two
// cannot drift apart again silently.
export const REQUIRED_QUERY_MARKERS = Object.freeze([
  '[pi-model-registry] Registered orion-anthropic (bare-Claude Pi transport)',
])

export function requiredInstalledQueryMarkers(appPath, conversationId) {
  const resourcesDir = join(resolve(appPath), 'Contents', 'Resources')
  return [
    ...REQUIRED_QUERY_MARKERS,
    // Spec 9 Task 16: the '[pi-runtime-provenance] ...' marker was removed
    // here. Its emitter lived inside an `ORION_PI_ONLY === '1'` guard in
    // run-pi-engine.mjs and was deleted with the flag, so this leg was as
    // unsatisfiable as the launch leg. `conversationId` and `resourcesDir`
    // remain in the signature: the caller still binds the assertion to a
    // specific conversation and bundle, and the stderr forwarder prefixes
    // every line with `[sidecar:<conversationId>:stderr]`.
  ]
}

// Spec 9 Task 16: REQUIRED_PI_ONLY_STARTUP_MARKERS was deleted here — a true
// orphan (its only repo-wide reference was its own definition).

export const MANUAL_UI_PROMPT =
  'Do not use tools. Reply exactly ORION_PI_MANUAL_OK and nothing else.'
export const MANUAL_UI_RESPONSE = 'ORION_PI_MANUAL_OK'

function isPathWithin(root, candidate) {
  const rel = relative(resolve(root), resolve(candidate))
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`))
}

const PROOF_ID_PATTERN = /^[A-Za-z0-9._:-]+$/

export function readOpenProfileDbPaths({
  pid,
  appDataDir,
  execFileSyncImpl = execFileSync,
}) {
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    throw new Error('candidate PID must be a positive integer')
  }
  const appDataReal = realpathSync(resolve(appDataDir))
  const profilesReal = join(appDataReal, 'profiles')
  const stdout = execFileSyncImpl(
    '/usr/sbin/lsof',
    ['-nP', '-a', '-p', String(pid), '-Fn'],
    { encoding: 'utf8' },
  )
  const realPaths = new Set()
  for (const line of String(stdout).split('\n')) {
    if (!line.startsWith('n/')) continue
    const openPath = resolve(line.slice(1))
    if (!existsSync(openPath)) continue
    let openPathReal
    try {
      openPathReal = realpathSync(openPath)
    } catch {
      continue
    }
    const rel = relative(profilesReal, openPathReal)
    const parts = rel.split(sep)
    if (
      isAbsolute(rel) ||
      rel === '..' ||
      rel.startsWith(`..${sep}`) ||
      parts.length !== 2 ||
      parts[1] !== 'orion.db' ||
      !PROOF_ID_PATTERN.test(parts[0])
    ) {
      continue
    }
    realPaths.add(openPathReal)
  }
  return [...realPaths].sort()
}

export function resolveLocalBillingIdentity({
  appDataDir,
  dbPath,
  deviceId = null,
  firebaseUid = null,
}) {
  const appDataRoot = resolve(appDataDir)
  const devicePath = join(appDataRoot, 'device_id.txt')
  if (!existsSync(devicePath)) {
    throw new Error(`canonical device identity is missing: ${devicePath}`)
  }
  const canonicalDeviceId = readFileSync(devicePath, 'utf8').trim()
  if (!PROOF_ID_PATTERN.test(canonicalDeviceId)) {
    throw new Error('canonical device identity has an invalid format')
  }
  if (deviceId != null && deviceId !== canonicalDeviceId) {
    throw new Error('--device-id does not match appData/device_id.txt')
  }

  // Account binding was removed in a16650f4c. Existing bound-account.json
  // files are inert legacy state and can disagree with the live Firebase
  // account. Bind proof identity to the explicit active profile DB instead.
  const canonicalDbPath = resolve(dbPath)
  const profilesRoot = join(appDataRoot, 'profiles')
  const dbRelative = relative(profilesRoot, canonicalDbPath)
  const dbParts = dbRelative.split(sep)
  if (
    isAbsolute(dbRelative) ||
    dbRelative === '' ||
    dbRelative === '..' ||
    dbRelative.startsWith(`..${sep}`) ||
    dbParts.length !== 2 ||
    dbParts[1] !== 'orion.db'
  ) {
    throw new Error('--db-path must be exactly appData/profiles/<uid>/orion.db')
  }
  const canonicalUid = dbParts[0]
  if (!PROOF_ID_PATTERN.test(canonicalUid)) {
    throw new Error('active profile UID encoded by --db-path is invalid')
  }
  if (!existsSync(canonicalDbPath) || !statSync(canonicalDbPath).isFile()) {
    throw new Error('--db-path active profile DB does not exist or is not a file')
  }
  const expectedRealDbPath = join(realpathSync(appDataRoot), 'profiles', canonicalUid, 'orion.db')
  if (realpathSync(canonicalDbPath) !== expectedRealDbPath) {
    throw new Error('--db-path must resolve to the canonical profile DB without symlink indirection')
  }
  if (firebaseUid != null && firebaseUid !== canonicalUid) {
    throw new Error('--firebase-uid does not match the active profile DB')
  }
  return {
    deviceId: canonicalDeviceId,
    firebaseUid: canonicalUid,
    devicePath,
    profileDbPath: canonicalDbPath,
  }
}

// ---------------------------------------------------------------------------
// Receipt writer (fail-closed)
// ---------------------------------------------------------------------------

export const RECEIPT_STATUSES = Object.freeze([
  'PASS',
  'FAIL',
  'BLOCKED_CREDENTIALS',
  'BLOCKED_USER_INTERACTION',
])

export const REQUIRED_RECEIPT_FIELDS = Object.freeze([
  'schemaVersion',
  'proofRunId',
  'caseId',
  'runtime',
  'modelRoute',
  'status',
  'sourceCommit',
  'appPath',
  'appVersion',
  'bundleSha256',
  'packageManifestSha256',
  'startedAt',
  'finishedAt',
  'artifacts',
])

const FILENAME_SAFE = /^[A-Za-z0-9._-]+$/

/**
 * F5 — overall process exit for a set of leg statuses:
 *   1  any FAIL (or any unknown status — fail-closed)
 *   78 completed, but at least one typed BLOCKED_* receipt (matches
 *      assert-pi-billing-row's EX_CONFIG BLOCKED convention)
 *   0  all PASS
 */
export function resolveExitCode(statuses) {
  if (!Array.isArray(statuses) || statuses.length === 0) return 1
  if (statuses.some((s) => !RECEIPT_STATUSES.includes(s))) return 1
  if (statuses.includes('FAIL')) return 1
  if (statuses.some((s) => String(s).startsWith('BLOCKED_'))) return 78
  return 0
}

/** Map an assert-pi-billing-row exit code onto a receipt status. */
export function mapBillingExitCode(code) {
  if (code === BILLING_EXIT_CODES.PASS) return 'PASS'
  if (code === BILLING_EXIT_CODES.BLOCKED_CREDENTIALS) return 'BLOCKED_CREDENTIALS'
  return 'FAIL'
}

const BILLING_POLL_TIMEOUT_MS = 60_000
const BILLING_STABILITY_MS = 10_000
const BILLING_POLL_MS = 2_000

/**
 * Wait for the async Worker/server row, then keep observing a quiet window so
 * a delayed client duplicate cannot arrive just after a one-shot PASS.
 * Duplicate counts and expectedRows > 1 are monotonic for the fixed run
 * window, so they fail immediately; only an all-zero not-yet-visible state is
 * retried before the first candidate PASS.
 */
export async function waitForStableBillingAssert({
  runSnapshot,
  timeoutMs = BILLING_POLL_TIMEOUT_MS,
  stabilityMs = BILLING_STABILITY_MS,
  pollMs = BILLING_POLL_MS,
  now = () => Date.now(),
  sleep = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms)),
}) {
  const deadline = now() + timeoutMs
  let stableSince = null
  let stableObservations = 0
  let observations = 0
  let last = null

  while (now() <= deadline) {
    last = await runSnapshot()
    observations += 1
    if (last?.exitCode === BILLING_EXIT_CODES.BLOCKED_CREDENTIALS) {
      return { ...last, observations }
    }
    const counts = last?.counts
    const expected = Number(counts?.expectedRows)
    const otherServer = Number(counts?.otherServerRows)
    const clientDuplicates = Number(counts?.clientDuplicateRows)
    if (![expected, otherServer, clientDuplicates].every(Number.isFinite)) {
      return {
        exitCode: BILLING_EXIT_CODES.FAIL,
        ok: false,
        reason: `billing snapshot ${observations} did not return canonical counts`,
        counts: counts ?? null,
        observations,
      }
    }
    if (expected > 1 || otherServer > 0 || clientDuplicates > 0) {
      return { ...last, exitCode: BILLING_EXIT_CODES.FAIL, ok: false, observations }
    }
    if (expected === 1) {
      stableSince ??= now()
      stableObservations += 1
      if (now() - stableSince >= stabilityMs && stableObservations >= 2) {
        return {
          ...last,
          exitCode: BILLING_EXIT_CODES.PASS,
          ok: true,
          reason:
            `${last.reason}; stable for ${now() - stableSince}ms across ` +
            `${stableObservations} observations`,
          observations,
        }
      }
    } else if (expected === 0 && otherServer === 0 && clientDuplicates === 0) {
      stableSince = null
      stableObservations = 0
    } else {
      return { ...last, exitCode: BILLING_EXIT_CODES.FAIL, ok: false, observations }
    }
    await sleep(pollMs)
  }

  return {
    ...(last ?? {}),
    exitCode: BILLING_EXIT_CODES.FAIL,
    ok: false,
    reason: `billing evidence did not stabilize within ${timeoutMs}ms`,
    observations,
  }
}

/** Validate the slim receipt schema. Throws on any violation (fail-closed). */
export function validateReceipt(receipt) {
  if (!receipt || typeof receipt !== 'object') {
    throw new Error('receipt must be an object')
  }
  for (const field of REQUIRED_RECEIPT_FIELDS) {
    if (!(field in receipt) || receipt[field] === undefined || receipt[field] === null) {
      throw new Error(`receipt is missing required field: ${field}`)
    }
  }
  if (receipt.schemaVersion !== 1) {
    throw new Error(`unknown receipt schemaVersion: ${JSON.stringify(receipt.schemaVersion)}`)
  }
  if (!RECEIPT_STATUSES.includes(receipt.status)) {
    throw new Error(
      `unknown receipt status ${JSON.stringify(receipt.status)} — fail-closed; allowed: ${RECEIPT_STATUSES.join(
        ' | ',
      )}`,
    )
  }
  if (!Array.isArray(receipt.artifacts)) {
    throw new Error('receipt artifacts must be an array')
  }
  for (const idField of ['proofRunId', 'caseId']) {
    if (typeof receipt[idField] !== 'string' || !FILENAME_SAFE.test(receipt[idField])) {
      throw new Error(`receipt ${idField} must be a filename-safe string`)
    }
  }
}

function writeFileAtomic(destAbs, content) {
  mkdirSync(dirname(destAbs), { recursive: true })
  const tmp = join(dirname(destAbs), `.receipt-tmp-${randomUUID()}`)
  writeFileSync(tmp, content)
  renameSync(tmp, destAbs)
}

/**
 * Write one proof receipt. PASS receipts re-verify the bundle attestation
 * digests at write time (fresh recomputation from the .app) and refuse on
 * any mismatch.
 *
 * @param {object} options
 * @param {object} options.receipt
 * @param {string} options.outDir
 * @param {string} [options.appPath] - required for PASS (digest recompute)
 * @param {string} [options.attestationPath] - required for PASS
 * @param {(appPath: string) => object} [options.computeDigests] - test seam
 * @returns {string} the written receipt path
 */
export function writeReceipt({
  receipt,
  outDir,
  appPath = null,
  attestationPath = null,
  computeDigests = computeBundleDigests,
}) {
  validateReceipt(receipt)

  if (receipt.status === 'PASS') {
    if (!attestationPath || !existsSync(attestationPath)) {
      throw new Error(
        'refusing to write a PASS receipt without a bundle attestation — run verify:pi-only-bundle first',
      )
    }
    const attestation = JSON.parse(readFileSync(attestationPath, 'utf8'))
    const app = resolve(appPath ?? attestation.appPath)
    const fresh = computeDigests(app)
    for (const field of [
      'executableSha256',
      'resourceInventorySha256',
      'packageManifestSha256',
      'detachedManifestSha256',
      'auxiliaryInventorySha256',
      'bundleSha256',
    ]) {
      if (attestation[field] !== fresh[field]) {
        throw new Error(
          `refusing to write a PASS receipt: stale bundle attestation (${field} mismatch — the bundle changed since it was attested)`,
        )
      }
    }
    // The receipt itself must be digest-bound to the same attestation.
    if (receipt.bundleSha256 !== attestation.bundleSha256) {
      throw new Error(
        'refusing to write a PASS receipt: receipt bundleSha256 does not match the fresh attestation',
      )
    }
    if (receipt.packageManifestSha256 !== attestation.packageManifestSha256) {
      throw new Error(
        'refusing to write a PASS receipt: receipt packageManifestSha256 does not match the fresh attestation',
      )
    }
  }

  const receiptPath = join(
    outDir,
    `receipt-${receipt.caseId}-${receipt.proofRunId}.json`,
  )
  writeFileAtomic(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`)
  return receiptPath
}

// ---------------------------------------------------------------------------
// Manual-UI evidence leg (F1 — amendment criterion 2 / M4)
// ---------------------------------------------------------------------------

function defaultIsProcessAlive(pid, child) {
  if (
    !Number.isInteger(pid) ||
    pid <= 0 ||
    child?.pid !== pid ||
    child?.exitCode !== null ||
    child?.signalCode != null
  ) {
    return false
  }
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** Read at most the Pi SDK's 4 KiB header bound; never trust a filename alone. */
function readPiSessionHeader(filePath) {
  const fd = openSync(filePath, 'r')
  try {
    const buffer = Buffer.alloc(4096)
    const bytesRead = readSync(fd, buffer, 0, buffer.length, 0)
    const chunk = buffer.toString('utf8', 0, bytesRead)
    const newlineIndex = chunk.indexOf('\n')
    if (newlineIndex < 0) return null
    const parsed = JSON.parse(chunk.slice(0, newlineIndex))
    if (
      parsed?.type !== 'session' ||
      parsed.version !== 3 ||
      typeof parsed.id !== 'string' ||
      !parsed.id ||
      typeof parsed.cwd !== 'string' ||
      !parsed.cwd ||
      !Number.isFinite(Date.parse(parsed.timestamp ?? ''))
    ) {
      return null
    }
    return parsed
  } catch {
    return null
  } finally {
    closeSync(fd)
  }
}

function readPiSessionCanary(filePath) {
  const fd = openSync(filePath, 'r')
  try {
    const buffer = Buffer.alloc(64 * 1024)
    const bytesRead = readSync(fd, buffer, 0, buffer.length, 0)
    const lines = buffer.toString('utf8', 0, bytesRead).split('\n')
    let modelChangeRoute = null
    let assistantRoute = null
    let userEntry = null
    let assistantEntry = null
    let toolCalls = 0
    let toolResults = 0
    for (const line of lines.slice(1)) {
      if (!line) continue
      try {
        const entry = JSON.parse(line)
        const canonicalEntry =
          typeof entry?.id === 'string' &&
          entry.id.length > 0 &&
          (entry.parentId == null || typeof entry.parentId === 'string') &&
          Number.isFinite(Date.parse(entry.timestamp ?? ''))
        if (
          canonicalEntry &&
          entry?.type === 'model_change' &&
          typeof entry.provider === 'string' &&
          typeof entry.modelId === 'string'
        ) {
          if (modelChangeRoute) return null
          modelChangeRoute = { provider: entry.provider, modelId: entry.modelId }
        }
        if (canonicalEntry && entry?.type === 'message' && entry.message?.role === 'user') {
          const content = entry.message.content
          if (
            Array.isArray(content) &&
            content.some((block) => block?.type !== 'text' || typeof block.text !== 'string')
          ) {
            return null
          }
          const text =
            typeof content === 'string'
              ? content
              : Array.isArray(content)
                ? content
                    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
                    .map((block) => block.text)
                    .join('')
                : ''
          if (userEntry) return null
          userEntry = { id: entry.id, text: text.trim() }
        }
        if (
          canonicalEntry &&
          entry?.type === 'message' &&
          entry.message?.role === 'assistant' &&
          typeof entry.message.provider === 'string' &&
          typeof entry.message.model === 'string' &&
          typeof entry.message.api === 'string' &&
          Array.isArray(entry.message.content) &&
          entry.message.usage &&
          typeof entry.message.usage === 'object' &&
          typeof entry.message.stopReason === 'string' &&
          Number.isFinite(entry.message.timestamp)
        ) {
          if (assistantEntry) return null
          assistantRoute ??= {
            provider: entry.message.provider,
            modelId: entry.message.model,
          }
          const content = entry.message.content
          toolCalls += content.filter((block) => block?.type === 'toolCall').length
          assistantEntry = {
            parentId: entry.parentId,
            text: content
              .filter((block) => block?.type === 'text' && typeof block.text === 'string')
              .map((block) => block.text)
              .join('')
              .trim(),
          }
        } else if (
          canonicalEntry &&
          entry?.type === 'message' &&
          entry.message?.role === 'toolResult'
        ) {
          toolResults += 1
        }
      } catch {
        return null
      }
    }
    if (!modelChangeRoute || !assistantRoute || !userEntry || !assistantEntry) return null
    if (
      modelChangeRoute.provider !== assistantRoute.provider ||
      modelChangeRoute.modelId !== assistantRoute.modelId
    ) {
      return null
    }
    if (
      userEntry.text !== MANUAL_UI_PROMPT ||
      assistantEntry.text !== MANUAL_UI_RESPONSE ||
      assistantEntry.parentId !== userEntry.id ||
      toolCalls !== 0 ||
      toolResults !== 0
    ) {
      return null
    }
    return {
      ...modelChangeRoute,
      userPrompt: userEntry.text,
      assistantText: assistantEntry.text,
    }
  } finally {
    closeSync(fd)
  }
}

function expectedManualModelRoute(selectedModel) {
  if (typeof selectedModel !== 'string' || !selectedModel.trim()) return null
  const normalized = selectedModel.trim().replace(/^pi:/, '').replace(/\[1m\]$/, '')
  if (normalized.startsWith('claude-') || normalized === 'claude') {
    return { provider: 'orion-anthropic', modelId: normalized === 'claude' ? 'claude-sonnet-4-6' : normalized }
  }
  const slash = normalized.indexOf('/')
  if (slash <= 0 || slash === normalized.length - 1) return null
  return { provider: normalized.slice(0, slash), modelId: normalized.slice(slash + 1) }
}

function validateLaunchContext({
  launchContext,
  proofRunId = null,
  appPath = null,
  appDataDir = null,
  sinceMs,
  isProcessAlive,
}) {
  const failures = []
  if (!launchContext || typeof launchContext !== 'object') {
    return { failures: ['missing same-process launch context'], artifacts: [], detail: null }
  }
  const expectedExecutable = appPath
    ? join(resolve(appPath), 'Contents', 'MacOS', readExecutableName(resolve(appPath)))
    : null
  if (proofRunId && launchContext.proofRunId !== proofRunId) {
    failures.push(
      `launch proofRunId=${JSON.stringify(launchContext.proofRunId)} does not match ${proofRunId}`,
    )
  }
  if (appPath && resolve(launchContext.appPath ?? '') !== resolve(appPath)) {
    failures.push('launch appPath does not match the attested candidate')
  }
  if (expectedExecutable && resolve(launchContext.executable ?? '') !== resolve(expectedExecutable)) {
    failures.push('launch executable does not match the attested candidate executable')
  }
  if (
    appDataDir &&
    resolve(launchContext.appDataDir ?? '') !== resolve(appDataDir)
  ) {
    failures.push('launch appDataDir does not match the evidence root')
  }
  const observedMarkers =
    typeof launchContext.getObservedMarkers === 'function'
      ? launchContext.getObservedMarkers()
      : Array.isArray(launchContext.startupMarkers)
        ? launchContext.startupMarkers
        : []
  const requiredLaunchMarkers = appPath
    ? requiredInstalledLaunchMarkers(appPath)
    : REQUIRED_LAUNCH_MARKERS
  const missingMarkers = requiredLaunchMarkers.filter(
    (marker) => !observedMarkers.includes(marker),
  )
  if (missingMarkers.length > 0) {
    failures.push(`launch is missing installed-runtime markers: ${missingMarkers.join(' | ')}`)
  }
  if (!Number.isFinite(launchContext.startedAtMs) || launchContext.startedAtMs > sinceMs + 1_000) {
    failures.push('manual evidence window predates the bound candidate launch')
  }
  if (!isProcessAlive(launchContext.pid, launchContext.child)) {
    failures.push(`bound launch pid ${launchContext.pid ?? '<missing>'} is not alive as the same child`)
  }
  return {
    failures,
    artifacts:
      failures.length === 0
        ? [
            `launch-process:proofRunId=${launchContext.proofRunId} pid=${launchContext.pid} ` +
              `executable=${launchContext.executable}`,
            ...observedMarkers.map((marker) => `launch-marker:${marker}`),
          ]
        : [],
    detail: {
      proofRunId: launchContext.proofRunId ?? null,
      pid: launchContext.pid ?? null,
      executable: launchContext.executable ?? null,
      startupMarkers: observedMarkers,
    },
  }
}

export async function verifyCandidateProfileBinding({
  launchContext,
  expectedProfileDbPath = launchContext?.profileDbPath ?? null,
  markerTimeoutMs = 5_000,
  phase = 'profile-binding',
}) {
  const failures = []
  const artifacts = []
  const expectedProfileDb = expectedProfileDbPath
    ? existsSync(resolve(expectedProfileDbPath))
      ? realpathSync(resolve(expectedProfileDbPath))
      : resolve(expectedProfileDbPath)
    : null
  const detail = { phase, expectedProfileDbPath: expectedProfileDb, openProfileDbPaths: [] }

  if (!launchContext || !expectedProfileDb) {
    failures.push('same-process launch context is missing the claimed profile DB path')
    return { failures, artifacts, detail }
  }

  if (typeof launchContext.waitForActiveProfileDb !== 'function') {
    failures.push('same-process launch context cannot verify the active-vault DB marker')
  } else {
    try {
      const vaultMarker = await launchContext.waitForActiveProfileDb(
        expectedProfileDb,
        markerTimeoutMs,
      )
      detail.activeVaultMarker = vaultMarker ?? null
      if (!vaultMarker) {
        failures.push(`same-process candidate never selected claimed profile DB ${expectedProfileDb}`)
      } else {
        artifacts.push(`active-vault-marker:phase=${phase} ${vaultMarker}`)
      }
    } catch (error) {
      failures.push(`active-vault DB marker probe failed: ${error?.message ?? error}`)
    }
  }

  if (typeof launchContext.getOpenProfileDbPaths !== 'function') {
    failures.push('same-process launch context cannot inspect candidate PID open profile DBs')
  } else {
    try {
      const observed = await launchContext.getOpenProfileDbPaths()
      const openProfileDbPaths = Array.isArray(observed)
        ? [
            ...new Set(
              observed.map((path) =>
                existsSync(resolve(path)) ? realpathSync(resolve(path)) : resolve(path),
              ),
            ),
          ].sort()
        : []
      detail.openProfileDbPaths = openProfileDbPaths
      if (
        openProfileDbPaths.length !== 1 ||
        openProfileDbPaths[0] !== expectedProfileDb
      ) {
        failures.push(
          `candidate PID ${launchContext.pid ?? '<missing>'} must have exactly claimed profile DB ` +
            `${expectedProfileDb} open during ${phase}; observed ${JSON.stringify(openProfileDbPaths)}`,
        )
      } else {
        artifacts.push(
          `process-profile-db:pid=${launchContext.pid} phase=${phase} path=${expectedProfileDb}`,
        )
      }
    } catch (error) {
      failures.push(`candidate PID profile DB probe failed: ${error?.message ?? error}`)
    }
  }

  return { failures, artifacts, detail }
}

/**
 * Collect the machine evidence for the MANUAL production-UI query leg:
 *   (a) a FRESH {appDataDir}/pi-sessions/{conversationId}/ transcript dir
 *       created INSIDE the run window (birthtime/mtime >= sinceMs),
 *   (b) the conversation row stamped runtime_kind='pi' with a non-null
 *       runtime_session_id and project_id IS NULL (injectable
 *       readConversationRow seam),
 *   (c) the exactly-one billing row via the assert-pi-billing-row seam.
 * PASS requires ALL of them; any missing/failed artifact -> FAIL; billing
 * BLOCKED_CREDENTIALS passes through; no conversation id (the query was
 * never driven) -> BLOCKED_USER_INTERACTION. The receipt itself is minted
 * by the caller through the SAME fail-closed writeReceipt (fresh
 * same-digest attestation required for PASS).
 *
 * @param {object} options
 * @param {string} options.appDataDir - ORION app data dir (holds pi-sessions/)
 * @param {string|null} options.conversationId
 * @param {number} options.sinceMs - run-window start (epoch ms)
 * @param {() => Promise<object|null>|object|null} options.readConversationRow
 * @param {() => Promise<{exitCode: number, reason: string, counts?: object|null}>} options.runBilling
 * @returns {Promise<{status: string, artifacts: string[], detail: object}>}
 */
export async function collectManualUiEvidence({
  appDataDir,
  conversationId,
  sinceMs,
  readConversationRow,
  runBilling,
  launchContext,
  proofRunId = null,
  appPath = null,
  isProcessAlive = defaultIsProcessAlive,
  selectedModel = null,
}) {
  const launch = validateLaunchContext({
    launchContext,
    proofRunId,
    appPath,
    appDataDir,
    sinceMs,
    isProcessAlive,
  })
  if (launch.failures.length > 0) {
    return {
      status: 'FAIL',
      artifacts: [],
      detail: { reason: 'manual UI evidence is not causally bound to the live candidate', failures: launch.failures },
    }
  }
  if (!conversationId) {
    return {
      status: 'BLOCKED_USER_INTERACTION',
      artifacts: [],
      detail: {
        reason:
          'no conversation id — the manual production-UI query was not driven ' +
          '(user interaction unavailable)',
      },
    }
  }

  const failures = []
  const artifacts = [...launch.artifacts]
  const detail = { conversationId, sinceMs, launch: launch.detail }

  // The registry marker is query-triggered, not launch-triggered. Wait for it
  // only after the operator's fresh conversation is visible, while the exact
  // same child remains alive.
  let queryMarkers = []
  const requiredQueryMarkers = appPath
    ? requiredInstalledQueryMarkers(appPath, conversationId)
    : REQUIRED_QUERY_MARKERS
  const queryLinePrefix = `[sidecar:${conversationId}:stderr] `
  try {
    queryMarkers =
      typeof launchContext.waitForMarkers === 'function'
        ? await launchContext.waitForMarkers(requiredQueryMarkers, 5_000, {
            linePrefix: queryLinePrefix,
          })
        : (typeof launchContext.getObservedMarkers === 'function'
            ? launchContext.getObservedMarkers(requiredQueryMarkers, {
                linePrefix: queryLinePrefix,
              })
            : launchContext.startupMarkers ?? []
          ).filter((marker) => requiredQueryMarkers.includes(marker))
  } catch (error) {
    failures.push(`could not observe the query-time Pi provenance markers: ${error?.message ?? error}`)
  }
  const missingQueryMarkers = requiredQueryMarkers.filter(
    (marker) => !queryMarkers.includes(marker),
  )
  if (missingQueryMarkers.length > 0) {
    failures.push(
      `same-process query is missing Pi provenance markers: ${missingQueryMarkers.join(' | ')}`,
    )
  } else {
    artifacts.push(...queryMarkers.map((marker) => `query-marker:${marker}`))
  }

  // The Rust vault marker is sourced from the Firebase-backed UI path, and
  // lsof must show exactly that profile DB open by this candidate PID.
  const afterQueryBinding = await verifyCandidateProfileBinding({
    launchContext,
    phase: 'after-query',
  })
  failures.push(...afterQueryBinding.failures)
  artifacts.push(...afterQueryBinding.artifacts)
  detail.profileBinding = { afterQuery: afterQueryBinding.detail }

  // (a)/(b) DB identity first, then the REAL Pi JSONL header must carry the
  // same runtime session id and have been created inside this launch window.
  let row = null
  try {
    row = await readConversationRow()
  } catch (error) {
    failures.push(`conversation row read failed: ${error?.message ?? error}`)
  }
  if (row) {
    detail.rowConversationId = row.id ?? null
    detail.runtimeKind = row.runtime_kind ?? null
    detail.runtimeSessionId = row.runtime_session_id ?? null
    detail.projectId = row.project_id ?? null
    if (row.id !== conversationId) {
      failures.push(
        `conversation row id=${JSON.stringify(row.id ?? null)} does not match ${conversationId}`,
      )
    } else if (row.runtime_kind !== 'pi') {
      failures.push(
        `conversation runtime_kind=${JSON.stringify(row.runtime_kind ?? null)} — expected 'pi'`,
      )
    } else if (!row.runtime_session_id) {
      failures.push('conversation runtime_session_id is null — expected the real Pi session id')
    }
    if (row.project_id !== null) {
      failures.push(
        `manual proof chat must be unbound, but project_id=${JSON.stringify(row.project_id)}`,
      )
    }
  } else if (!failures.some((f) => f.startsWith('conversation row read failed'))) {
    failures.push(`no conversations row found for id ${conversationId}`)
  }

  const transcriptDir = join(appDataDir, 'pi-sessions', conversationId)
  detail.transcriptDir = transcriptDir
  if (!existsSync(transcriptDir)) {
    failures.push(`missing transcript dir: ${transcriptDir}`)
  } else {
    const files = readdirSync(transcriptDir)
      .filter((name) => name.endsWith('.jsonl'))
      .sort()
      .reverse()
    const candidates = files.map((name) => {
      const filePath = join(transcriptDir, name)
      const header = readPiSessionHeader(filePath)
      const stat = statSync(filePath)
      return { filePath, header, createdMs: stat.birthtimeMs > 0 ? stat.birthtimeMs : stat.mtimeMs }
    })
    const transcript = candidates.find(
      (candidate) => candidate.header?.id === row?.runtime_session_id,
    )
    if (!transcript) {
      const observed = candidates.map((candidate) => candidate.header?.id ?? '<invalid>').join(', ')
      failures.push(
        `no valid Pi session JSONL header matches DB runtime_session_id=${JSON.stringify(
          row?.runtime_session_id ?? null,
        )}; observed: ${observed || '<none>'}`,
      )
    } else {
      const headerTimeMs = Date.parse(transcript.header.timestamp ?? '')
      const canary = readPiSessionCanary(transcript.filePath)
      const observedRoute = canary
        ? { provider: canary.provider, modelId: canary.modelId }
        : null
      const expectedRoute = expectedManualModelRoute(selectedModel)
      detail.transcriptFile = transcript.filePath
      detail.transcriptHeaderId = transcript.header.id
      detail.transcriptModelRoute = observedRoute
      detail.transcriptCanaryValidated = canary != null
      detail.transcriptCreatedAtMs = transcript.createdMs
      detail.transcriptHeaderTimestampMs = Number.isFinite(headerTimeMs) ? headerTimeMs : null
      if (!canary) {
        failures.push(
          'Pi transcript does not contain the canonical one-turn manual prompt/response chain',
        )
      } else if (selectedModel && !expectedRoute) {
        failures.push(`selected model is not a routable Orion model id: ${JSON.stringify(selectedModel)}`)
      } else if (
        expectedRoute &&
        (observedRoute?.provider !== expectedRoute.provider ||
          observedRoute?.modelId !== expectedRoute.modelId)
      ) {
        failures.push(
          `Pi transcript model route ${JSON.stringify(observedRoute)} does not match selected ` +
            `${JSON.stringify(selectedModel)} -> ${JSON.stringify(expectedRoute)}`,
        )
      } else if (
        transcript.createdMs < sinceMs ||
        !Number.isFinite(headerTimeMs) ||
        headerTimeMs < sinceMs
      ) {
        failures.push(
          `stale Pi session JSONL header/file predates the run window start ${new Date(
            sinceMs,
          ).toISOString()} — reused evidence is refused`,
        )
      } else {
        artifacts.push(
          `pi-session:${transcript.filePath} header.id=${transcript.header.id} ` +
            `createdAtMs=${Math.floor(transcript.createdMs)} ` +
            `route=${observedRoute?.provider ?? '<missing>'}/${observedRoute?.modelId ?? '<missing>'}`,
        )
      }
    }
  }
  if (row?.runtime_kind === 'pi' && row.runtime_session_id) {
    artifacts.push(
      `db-row:conversation=${conversationId} runtime_kind=pi runtime_session_id=${row.runtime_session_id}`,
    )
  }

  // (c) exactly-one billing row via the billing script seam
  let billingBlocked = false
  try {
    const billing = await runBilling()
    detail.billing = {
      exitCode: billing.exitCode,
      reason: billing.reason,
      counts: billing.counts ?? null,
    }
    const billingStatus = mapBillingExitCode(billing.exitCode)
    if (billingStatus === 'PASS') {
      artifacts.push(`billing:${billing.reason}`)
    } else if (billingStatus === 'BLOCKED_CREDENTIALS') {
      billingBlocked = true
    } else {
      failures.push(`billing assert failed: ${billing.reason}`)
    }
  } catch (error) {
    failures.push(`billing assert errored: ${error?.message ?? error}`)
  }

  const beforeReceiptBinding = await verifyCandidateProfileBinding({
    launchContext,
    phase: 'before-receipt',
  })
  failures.push(...beforeReceiptBinding.failures)
  artifacts.push(...beforeReceiptBinding.artifacts)
  detail.profileBinding.beforeReceipt = beforeReceiptBinding.detail

  if (!isProcessAlive(launchContext.pid, launchContext.child)) {
    failures.push(
      `bound launch pid ${launchContext.pid ?? '<missing>'} exited before evidence collection finished`,
    )
  }

  if (failures.length > 0) {
    return { status: 'FAIL', artifacts, detail: { ...detail, failures } }
  }
  if (billingBlocked) {
    return { status: 'BLOCKED_CREDENTIALS', artifacts, detail }
  }
  return { status: 'PASS', artifacts, detail }
}

/**
 * Default (b) reader: --db-json <file> (a JSON dump of the row — the
 * injected-query seam) when provided, else better-sqlite3 resolved from the
 * sidecar's node_modules against the local orion.db.
 */
export function createDefaultConversationRowReader({
  dbPath,
  dbJsonPath,
  conversationId,
  sinceMs = null,
}) {
  return async () => {
    if (dbJsonPath) {
      const parsed = JSON.parse(readFileSync(dbJsonPath, 'utf8'))
      const row = Array.isArray(parsed) ? parsed[0] : parsed
      return row ?? null
    }
    if (!dbPath) throw new Error('manual-ui: --db-path <orion.db> is required')
    // Binding-free on the repo's required Node >=22.23.1. This avoids loading
    // a native better-sqlite3 artifact compiled for a different Node ABI.
    const { DatabaseSync } = runtimeRequire('node:sqlite')
    const db = new DatabaseSync(dbPath, { readOnly: true })
    try {
      if (!conversationId) {
        if (!Number.isFinite(sinceMs)) {
          throw new Error('manual-ui auto-discovery requires an internally minted sinceMs')
        }
        return (
          db
            .prepare(
              `SELECT id, runtime_kind, runtime_session_id, project_id, started_at, last_message_at
               FROM conversations
               WHERE started_at >= ? AND last_message_at >= ?
               ORDER BY started_at DESC LIMIT 1`,
            )
            .get(new Date(sinceMs).toISOString(), new Date(sinceMs).toISOString()) ?? null
        )
      }
      return (
        db
          .prepare(
            'SELECT id, runtime_kind, runtime_session_id, project_id, started_at, last_message_at FROM conversations WHERE id = ?',
          )
          .get(conversationId) ?? null
      )
    } finally {
      db.close()
    }
  }
}

export async function waitForManualConversationRow({
  readConversationRow,
  timeoutMs,
  pollMs = 500,
}) {
  const deadline = Date.now() + timeoutMs
  let lastFreshRow = null
  while (Date.now() < deadline) {
    const row = await readConversationRow()
    if (row?.id) lastFreshRow = row
    if (row?.id && row.runtime_kind === 'pi' && row.runtime_session_id) return row
    await new Promise((resolveWait) => setTimeout(resolveWait, pollMs))
  }
  // A fresh user-driven row that never received a Pi completion stamp is a
  // runtime FAIL, not BLOCKED_USER_INTERACTION. The collector diagnoses it.
  return lastFreshRow
}

// ---------------------------------------------------------------------------
// Orchestrator legs (owner-run; NOT exercised by unit tests)
// ---------------------------------------------------------------------------

export function parseArgs(argv) {
  const args = {
    appPath: null,
    model: null,
    requestPrefix: 'proxy-',
    deviceId: null,
    firebaseUid: null,
    confirmNetwork: false,
    skipLaunch: false,
    skipBilling: false,
    outDir: DEFAULT_OUT_DIR,
    // F1 — manual-UI receipt mode
    manualUi: false,
    vaultRoot: null,
    appDataDir: null,
    conversationId: null,
    dbPath: null,
    dbJsonPath: null,
    sinceMs: null,
    manualTimeoutMs: 300_000,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    // L1: value flags refuse a missing value instead of resolving '' (or
    // silently eating the next flag).
    const need = (flag) => {
      const value = argv[i + 1]
      if (value === undefined || value.startsWith('--')) {
        throw new Error(`missing value for ${flag}`)
      }
      i += 1
      return value
    }
    if (a === '--app') args.appPath = resolve(need(a))
    else if (a === '--model') args.model = need(a)
    else if (a === '--request-prefix') args.requestPrefix = need(a)
    else if (a === '--device-id') args.deviceId = need(a)
    else if (a === '--firebase-uid') args.firebaseUid = need(a)
    else if (a === '--confirm-network') args.confirmNetwork = true
    else if (a === '--skip-launch') args.skipLaunch = true
    else if (a === '--skip-billing') args.skipBilling = true
    else if (a === '--out-dir') args.outDir = resolve(need(a))
    else if (a === '--manual-ui') args.manualUi = true
    else if (a === '--vault-root') args.vaultRoot = resolve(need(a))
    else if (a === '--app-data-dir') args.appDataDir = resolve(need(a))
    else if (a === '--conversation-id') args.conversationId = need(a)
    else if (a === '--db-path') args.dbPath = resolve(need(a))
    else if (a === '--db-json') args.dbJsonPath = resolve(need(a))
    else if (a === '--since') args.sinceMs = Number(need(a))
    else if (a === '--manual-timeout-ms') args.manualTimeoutMs = Number(need(a))
    else if (a === '--help' || a === '-h') {
      console.log(
        'Usage: run-pi-installed-smoke.mjs --app <Orion.app> --model <Orion model route> ' +
          '--confirm-network [--out-dir <dir>]\n' +
          '  --confirm-network is double-gated: ORION_PI_LIVE_SMOKE=1 must also be set ' +
          'in the environment or the run refuses before minting any receipt.\n' +
          '  manual-UI receipt mode: --manual-ui --app <Orion.app> --model <non-Haiku bare claude-*> ' +
          '--app-data-dir <dir> --db-path <orion.db> ' +
          '[--manual-timeout-ms 300000]. The orchestrator launches and owns the flag-on ' +
          'candidate, derives the billing identity from that app-data root, and prints the exact ' +
          'text-only prompt. Explicit subscription routes in the ' +
          'scripted canary require --vault-root <active vault>. Legacy --skip-launch/--skip-billing ' +
          'flags are recognized only to refuse partial proof.',
      )
      process.exit(0)
    } else throw new Error(`unknown argument: ${a}`)
  }
  return args
}

function readExecutableName(appPath) {
  const plist = readFileSync(join(appPath, 'Contents', 'Info.plist'), 'utf8')
  const match = plist.match(/<key>CFBundleExecutable<\/key>\s*<string>([^<]*)<\/string>/)
  if (!match) throw new Error('Info.plist does not declare CFBundleExecutable')
  return match[1]
}

/**
 * Single probe of the launch URL: true when SOMETHING already answers on
 * the port (any completed fetch), false when nothing listens. F6: any
 * completed fetch means a listener — there is no status-code tautology.
 */
async function probeLaunchUrlOnce() {
  const controller = new AbortController()
  const t = setTimeout(() => controller.abort(), 2_000)
  try {
    await fetch(LAUNCH_URL, { signal: controller.signal })
    return true
  } catch {
    return false
  } finally {
    // L3: always clear the abort timer — a rejected fetch must not leave
    // the 2s timer holding the event loop open.
    clearTimeout(t)
  }
}

async function pollLaunchUrl(timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await probeLaunchUrlOnce()) return true
    await new Promise((r) => setTimeout(r, 1_000))
  }
  return false
}

export function collectExactStderrMarkers(stderr, markers, { linePrefix = '' } = {}) {
  const lines = new Set(
    String(stderr)
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean),
  )
  return markers.filter((marker) => lines.has(`${linePrefix}${marker}`))
}

async function waitForMarkers(getStderr, markers, timeoutMs, options = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() <= deadline) {
    const observed = collectExactStderrMarkers(getStderr(), markers, options)
    if (observed.length === markers.length) {
      return [...markers]
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 25))
  }
  return collectExactStderrMarkers(getStderr(), markers, options)
}

async function waitForStderrLine(getStderr, predicate, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() <= deadline) {
    const match = getStderr()
      .split('\n')
      .map((line) => line.trim())
      .find((line) => predicate(line))
    if (match) return match
    await new Promise((resolveWait) => setTimeout(resolveWait, 25))
  }
  return null
}

function defaultPortOwnerProbe() {
  const pids = execFileSync(
    '/usr/sbin/lsof',
    ['-nP', '-iTCP:1420', '-sTCP:LISTEN', '-Fp'],
    { encoding: 'utf8' },
  )
    .split('\n')
    .filter((line) => /^p\d+$/.test(line))
    .map((line) => Number(line.slice(1)))
  if (pids.length !== 1) {
    return { pid: null, executable: null, error: `expected one :1420 owner, found ${pids.length}` }
  }
  const pid = pids[0]
  const executable = execFileSync(
    '/usr/sbin/lsof',
    ['-nP', '-a', '-p', String(pid), '-d', 'txt', '-Fn'],
    { encoding: 'utf8' },
  )
    .split('\n')
    .find((line) => line.startsWith('n/'))
    ?.slice(1)
  return { pid, executable: executable ?? null }
}

async function gracefulKill(child, graceMs = 5_000) {
  try {
    child.kill('SIGTERM')
  } catch {
    return
  }
  if (child.exitCode !== null) return
  await new Promise((resolveExit) => {
    const escalation = setTimeout(() => {
      try {
        child.kill('SIGKILL')
      } catch {
        /* already gone */
      }
      resolveExit()
    }, graceMs)
    child.once('exit', () => {
      clearTimeout(escalation)
      resolveExit()
    })
  })
}

/**
 * Leg A: launch the installed binary, poll :1420, capture [sidecar] stderr.
 *
 * F6: a stale Orion instance on :1420 must not mint a launch-proof PASS —
 * the port is pre-flight-checked FREE before the candidate spawns, so the
 * poll can only ever observe a listener that came up AFTER our child did.
 * `spawnImpl` / `probeLaunchUrl` / `pollLaunch` are injectable test seams.
 */
export async function runLaunchLeg({
  appPath,
  appDataDir = null,
  profileDbPath = null,
  outDir,
  proofRunId,
  spawnImpl = spawn,
  probeLaunchUrl = probeLaunchUrlOnce,
  pollLaunch = pollLaunchUrl,
  portOwnerProbe = defaultPortOwnerProbe,
  markerWaitMs = 15_000,
  keepAlive = false,
}) {
  if (await probeLaunchUrl()) {
    return {
      status: 'FAIL',
      artifacts: [],
      detail: {
        launchUrl: LAUNCH_URL,
        error:
          `port 1420 occupied before launch — close other Orion instances (a pre-existing ` +
          `listener on ${LAUNCH_URL} cannot prove THIS candidate launched)`,
      },
    }
  }
  const executable = join(appPath, 'Contents', 'MacOS', readExecutableName(appPath))
  const requiredLaunchMarkers = requiredInstalledLaunchMarkers(appPath)
  const stderrLog = join(outDir, `launch-stderr-${proofRunId}.log`)
  const sidecarMarkers = []
  const startedAtMs = Date.now()
  const child = spawnImpl(executable, [], {
    env: {
      ...process.env,
      // Spec 9 Task 16: ORION_PI_ONLY was set here for a candidate that has
      // not read it since Task 10.
      ...(appDataDir ? { ORION_APP_DATA_DIR: resolve(appDataDir) } : {}),
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  // M1: a spawn failure ('error' fires async, exit never does) must resolve
  // a FAIL leg result — never crash the run and lose the receipt (mirrors
  // runScriptedSmokeLeg's handling).
  let spawnError = null
  const spawnFailure = new Promise((resolveFailure) => {
    child.on('error', (error) => {
      spawnError = error
      resolveFailure(false)
    })
  })
  let stderrBuffer = ''
  child.stderr.on('data', (chunk) => {
    stderrBuffer += chunk.toString()
    for (const line of chunk.toString().split('\n')) {
      if (line.includes('[sidecar]') || line.includes('[pi-model-registry]')) {
        sidecarMarkers.push(line.trim())
      }
    }
  })
  let preserveChild = false
  try {
    // The poll starts strictly AFTER the child spawn — with the pre-flight
    // above, a responding listener can only be the candidate.
    const up = await Promise.race([pollLaunch(LAUNCH_TIMEOUT_MS), spawnFailure])
    if (spawnError) {
      writeFileAtomic(stderrLog, stderrBuffer)
      return {
        status: 'FAIL',
        artifacts: [stderrLog],
        detail: {
          launchUrl: LAUNCH_URL,
          error: `launch spawn failed: ${spawnError.message}`,
        },
      }
    }
    const startupMarkers = up
      ? await waitForMarkers(() => stderrBuffer, requiredLaunchMarkers, markerWaitMs)
      : []
    let portOwner = null
    let ownershipError = null
    if (up) {
      try {
        portOwner = await portOwnerProbe()
        if (portOwner?.pid !== child.pid) {
          ownershipError = `port 1420 owner pid ${portOwner?.pid ?? '<missing>'} does not match spawned candidate pid ${child.pid ?? '<missing>'}`
        } else if (resolve(portOwner?.executable ?? '') !== resolve(executable)) {
          ownershipError =
            `port 1420 owner executable ${JSON.stringify(portOwner?.executable ?? null)} ` +
            `does not match candidate ${executable}`
        }
      } catch (error) {
        ownershipError = `could not validate port 1420 owner: ${error?.message ?? error}`
      }
    }
    const missingMarkers = requiredLaunchMarkers.filter(
      (marker) => !startupMarkers.includes(marker),
    )
    writeFileAtomic(stderrLog, stderrBuffer)
    const status = up && missingMarkers.length === 0 && ownershipError == null ? 'PASS' : 'FAIL'
    const detail = {
      launchUrl: LAUNCH_URL,
      pid: child.pid ?? null,
      executable,
      portOwner,
      startupMarkers,
      sidecarMarkers: sidecarMarkers.slice(0, 50),
      ...(missingMarkers.length > 0
        ? { error: `missing installed-runtime startup markers: ${missingMarkers.join(' | ')}` }
        : ownershipError
          ? { error: ownershipError }
          : {}),
    }
    if (status === 'PASS' && keepAlive) {
      preserveChild = true
      return {
        status,
        artifacts: [stderrLog],
        detail,
        launchContext: {
          proofRunId,
          pid: child.pid,
          executable,
          appPath: resolve(appPath),
          appDataDir: appDataDir ? resolve(appDataDir) : null,
          profileDbPath: profileDbPath ? resolve(profileDbPath) : null,
          startedAtMs,
          startupMarkers,
          getObservedMarkers: (markers = requiredLaunchMarkers, options = {}) =>
            collectExactStderrMarkers(stderrBuffer, markers, options),
          waitForMarkers: (markers, timeoutMs, options = {}) =>
            waitForMarkers(() => stderrBuffer, markers, timeoutMs, options),
          waitForActiveProfileDb: (expectedDbPath, timeoutMs) =>
            waitForStderrLine(
              () => stderrBuffer,
              (line) =>
                line.includes('[vault] Active vault set:') &&
                line.endsWith(`, db=${resolve(expectedDbPath)}`),
              timeoutMs,
            ),
          getOpenProfileDbPaths: () =>
            readOpenProfileDbPaths({
              pid: child.pid,
              appDataDir,
            }),
          stderrLog,
          child,
        },
        stop: async () => {
          await gracefulKill(child)
          writeFileAtomic(stderrLog, stderrBuffer)
        },
      }
    }
    return {
      status,
      artifacts: [stderrLog],
      detail,
    }
  } finally {
    if (!preserveChild) await gracefulKill(child)
  }
}

// M2: hard ceiling for the scripted smoke child — a hung installed sidecar
// must not hang the proof run forever; the receipt records the timeout.
const SCRIPTED_SMOKE_WATCHDOG_MS = 150_000

// SORTED — line ~1572 compares this against Object.keys(report).sort() with
// JSON.stringify, so ordering is part of the contract, not cosmetic.
const INSTALLED_SMOKE_REPORT_KEYS = Object.freeze([
  'completeEvents',
  'engine',
  'errorEvents',
  'finalMarker',
  'modelId',
  'ok',
  'provider',
  'schemaVersion',
  'selectedModel',
  'sidecarRoot',
  'toolExecutions',
  'toolStarts',
])

/**
 * Does this scripted leg exercise the internal bare-Claude transport?
 *
 * Spec 9 Task 16: renamed from `scriptedSmokeRunsPiOnly`, which named a flag
 * that no longer exists. The BODY is deliberately byte-identical — a bare id
 * (no `/`) is the one that rewrites to `orion-anthropic`. It is NOT safe to
 * redefine this as "is a bare Claude id": `orion-anthropic/<id>` is an
 * ACCEPTED input (pi-model-resolver.mjs — already-routed strings are
 * idempotent on re-entry) that routes to the same provider while containing a
 * slash, so a stricter predicate would newly enforce the registry-marker gate
 * on a leg that passes today.
 */
export function scriptedSmokeNeedsBareClaudeTransport(selectedModel) {
  const normalized = String(selectedModel ?? '')
    .replace(/^pi:/, '')
    .replace(/\[1m\]$/, '')
  return !normalized.includes('/')
}

export function buildScriptedSmokeEnv({
  model,
  vaultRoot = null,
  baseEnv = process.env,
}) {
  const env = { ...baseEnv }
  // Spec 9 Task 16: this set ORION_PI_ONLY, which nothing reads since Task 10
  // (verified: zero readers in src-tauri/src and src-tauri/sidecar). It is
  // DELETED from the child env rather than left unset, so a stale value
  // inherited from the operator's shell cannot reach the candidate.
  delete env.ORION_PI_ONLY

  // Never let an inherited vault silently choose the credential source. A
  // subscription canary must name its vault explicitly at the CLI boundary.
  delete env.ORION_VAULT_ROOT
  if (vaultRoot) env.ORION_VAULT_ROOT = resolve(vaultRoot)

  const normalized = String(model ?? '').replace(/^pi:/, '').replace(/\[1m\]$/, '')
  if (normalized.startsWith('anthropic/')) {
    // Prove the vault-scoped subscription OAuth route specifically. Any one
    // of these inherited variables could outrank the stored OAuth credential
    // or initialize the unrelated internal Credits transport.
    delete env.ANTHROPIC_OAUTH_TOKEN
    delete env.ANTHROPIC_API_KEY
    delete env.ANTHROPIC_BASE_URL
    delete env.ANTHROPIC_AUTH_TOKEN
  }
  return env
}

export function validateInstalledSmokeReport(stdout, { sidecarRoot, selectedModel }) {
  const lines = String(stdout)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  if (lines.length !== 1) {
    throw new Error(`expected exactly one sanitized success JSON line, received ${lines.length}`)
  }
  let report
  try {
    report = JSON.parse(lines[0])
  } catch {
    throw new Error('installed smoke stdout is not valid JSON')
  }
  if (!report || typeof report !== 'object' || Array.isArray(report)) {
    throw new Error('installed smoke report must be one JSON object')
  }
  const keys = Object.keys(report).sort()
  if (JSON.stringify(keys) !== JSON.stringify([...INSTALLED_SMOKE_REPORT_KEYS])) {
    throw new Error('installed smoke report contains missing or non-sanitized fields')
  }
  const expectedRoute = expectedManualModelRoute(selectedModel)
  if (!expectedRoute) {
    throw new Error(`selected model is not a supported Orion route: ${JSON.stringify(selectedModel)}`)
  }
  if (
    report.schemaVersion !== 1 ||
    report.ok !== true ||
    report.engine !== 'pi' ||
    resolve(report.sidecarRoot) !== resolve(sidecarRoot) ||
    report.selectedModel !== selectedModel ||
    report.provider !== expectedRoute.provider ||
    report.modelId !== expectedRoute.modelId ||
    report.toolExecutions !== 1 ||
    report.toolStarts !== 1 ||
    report.errorEvents !== 0 ||
    report.completeEvents !== 1 ||
    report.finalMarker !== true
  ) {
    throw new Error('installed smoke success JSON failed the sanitized contract')
  }
  return report
}

/** Leg B: scripted smoke via the BUNDLED node against the INSTALLED sidecar. */
export async function runScriptedSmokeLeg({
  appPath,
  model,
  vaultRoot = null,
  confirmNetwork,
  outDir,
  proofRunId,
  spawnImpl = spawn,
  watchdogMs = SCRIPTED_SMOKE_WATCHDOG_MS,
}) {
  const resourcesDir = join(appPath, 'Contents', 'Resources')
  const bundledNode = join(resourcesDir, 'node', 'bin', 'node')
  const smokeScript = join(resourcesDir, 'sidecar', 'scripts', 'pi-installed-live-smoke.mjs')
  for (const [label, path] of [
    ['bundled node', bundledNode],
    ['installed smoke script', smokeScript],
  ]) {
    if (!existsSync(path)) {
      return { status: 'FAIL', artifacts: [], detail: { error: `missing ${label}: ${path}` } }
    }
  }
  const smokeArgs = [
    smokeScript,
    '--sidecar-root',
    join(resourcesDir, 'sidecar'),
    '--model',
    model,
  ]
  if (confirmNetwork) smokeArgs.push('--confirm-network')
  const needsBareClaudeTransport = scriptedSmokeNeedsBareClaudeTransport(model)
  const childEnv = buildScriptedSmokeEnv({ model, vaultRoot })
  const resultLog = join(outDir, `installed-smoke-${proofRunId}.json`)
  return await new Promise((resolvePromise) => {
    const child = spawnImpl(bundledNode, smokeArgs, {
      // Explicit provider/model canaries are already Pi routes. The helper
      // pins them flag-off and scrubs competing credential sources; the
      // manual bare-Claude receipt separately owns the flag-on cutover proof.
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    const settle = (leg) => {
      if (settled) return
      settled = true
      clearTimeout(watchdog)
      resolvePromise(leg)
    }
    const watchdog = setTimeout(() => {
      try {
        child.kill('SIGKILL')
      } catch {
        /* already gone */
      }
      writeFileAtomic(
        resultLog,
        JSON.stringify({ code: null, stdout, stderr, watchdogTimeout: true }, null, 2),
      )
      settle({
        status: 'FAIL',
        artifacts: [resultLog],
        detail: { error: `watchdog timeout after ${watchdogMs}ms` },
      })
    }, watchdogMs)
    if (typeof watchdog.unref === 'function') watchdog.unref()
    child.stdout.on('data', (chunk) => (stdout += chunk.toString()))
    child.stderr.on('data', (chunk) => (stderr += chunk.toString()))
    // `close`, not `exit`: Node guarantees stdio pipes have closed here, so
    // the success JSON and marker stderr cannot race validation.
    child.on('close', (code) => {
      if (settled) return
      let report = null
      let validationError = null
      if (code === 0) {
        try {
          report = validateInstalledSmokeReport(stdout, {
            sidecarRoot: join(resourcesDir, 'sidecar'),
            selectedModel: model,
          })
        } catch (error) {
          validationError = error?.message ?? String(error)
        }
        // Only the bare-Claude route registers orion-anthropic, so only that
        // leg can observe the registry marker. Explicit provider/model routes
        // never touch the internal transport.
        const missingQueryMarkers = needsBareClaudeTransport
          ? REQUIRED_QUERY_MARKERS.filter((marker) => !stderr.includes(marker))
          : []
        if (missingQueryMarkers.length > 0) {
          validationError =
            `installed smoke is missing the Pi registry marker: ${missingQueryMarkers.join(' | ')}`
        }
      }
      writeFileAtomic(
        resultLog,
        JSON.stringify({ code, stdout, stderr, report, validationError }, null, 2),
      )
      settle({
        status:
          code === BILLING_EXIT_CODES.BLOCKED_CREDENTIALS
            ? 'BLOCKED_CREDENTIALS'
            : code === 0 && validationError == null
              ? 'PASS'
              : 'FAIL',
        artifacts: [resultLog],
        detail: {
          exitCode: code,
          ...(report ? { report } : {}),
          ...(validationError ? { error: validationError } : {}),
        },
      })
    })
    child.on('error', (error) => {
      settle({ status: 'FAIL', artifacts: [], detail: { error: error.message } })
    })
  })
}

// ---------------------------------------------------------------------------
// CLI entry (owner-run)
// ---------------------------------------------------------------------------

const isMain =
  process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))

if (isMain) {
  ;(async () => {
    const args = parseArgs(process.argv.slice(2))
    if (!args.appPath || !args.model) {
      process.stderr.write('run-pi-installed-smoke: --app and --model are required\n')
      process.exitCode = 2
      return
    }
    // M3: enforce the double-gate at THIS boundary — --confirm-network alone
    // must never reach the network legs without ORION_PI_LIVE_SMOKE=1, and
    // the refusal happens BEFORE any receipt or attestation is minted. This
    // usage-class check deliberately precedes the platform refusal so the
    // gate is exercised by CI's linux runners too (both are pre-receipt
    // exit-2 refusals; ordering between them carries no semantics).
    if (!args.manualUi && args.confirmNetwork && process.env.ORION_PI_LIVE_SMOKE !== '1') {
      process.stderr.write(
        'run-pi-installed-smoke: --confirm-network is double-gated — also set ' +
          'ORION_PI_LIVE_SMOKE=1 in the environment (refusing before any receipt is minted)\n',
      )
      process.exitCode = 2
      return
    }
    if (args.skipLaunch || args.skipBilling) {
      process.stderr.write(
        'run-pi-installed-smoke: --skip-launch/--skip-billing are refused — partial proof legs ' +
          'cannot produce a proof-green exit\n',
      )
      process.exitCode = 2
      return
    }
    if (args.manualUi && args.sinceMs != null) {
      process.stderr.write(
        'run-pi-installed-smoke --manual-ui: --since is refused — the evidence window is ' +
          'minted internally when this command launches the candidate\n',
      )
      process.exitCode = 2
      return
    }
    const normalizedScriptedRoute = args.model.replace(/^pi:/, '').replace(/\[1m\]$/, '')
    const subscriptionRoute = /^(anthropic|openai-codex)\//.test(normalizedScriptedRoute)
    if (!args.manualUi && subscriptionRoute) {
      const authPath = args.vaultRoot
        ? join(args.vaultRoot, '.orion', 'codex-oauth', 'auth.json')
        : null
      if (!args.vaultRoot || !existsSync(args.vaultRoot) || !authPath || !existsSync(authPath)) {
        process.stderr.write(
          'run-pi-installed-smoke: explicit subscription routes require --vault-root ' +
            '<active vault> with its existing .orion/codex-oauth/auth.json\n',
        )
        process.exitCode = 2
        return
      }
      if (!isPathWithin(args.vaultRoot, authPath)) {
        process.stderr.write('run-pi-installed-smoke: resolved OAuth store escaped --vault-root\n')
        process.exitCode = 2
        return
      }
    }
    if (
      args.manualUi &&
      (!Number.isFinite(args.manualTimeoutMs) || args.manualTimeoutMs <= 0)
    ) {
      process.stderr.write('run-pi-installed-smoke --manual-ui: --manual-timeout-ms must be positive\n')
      process.exitCode = 2
      return
    }
    if (args.manualUi && !/^claude-[A-Za-z0-9._-]+(?:\[1m\])?$/.test(args.model)) {
      process.stderr.write(
        'run-pi-installed-smoke --manual-ui: --model must be a bare claude-* Orion selection ' +
          'so the installed model-router cutover is proved\n',
      )
      process.exitCode = 2
      return
    }
    if (args.manualUi && /haiku/i.test(args.model)) {
      process.stderr.write(
        'run-pi-installed-smoke --manual-ui: use a non-Haiku bare Claude model so ' +
          'background evaluator traffic cannot collide with the billing proof\n',
      )
      process.exitCode = 2
      return
    }
    if (args.manualUi && args.requestPrefix !== 'proxy-') {
      process.stderr.write(
        'run-pi-installed-smoke --manual-ui: bare-Claude Credits proof requires --request-prefix proxy-\n',
      )
      process.exitCode = 2
      return
    }
    if (args.manualUi) {
      const missing = []
      if (!args.appDataDir) missing.push('--app-data-dir')
      if (!args.dbPath) missing.push('--db-path <orion.db>')
      if (missing.length > 0) {
        process.stderr.write(`run-pi-installed-smoke --manual-ui: missing ${missing.join(', ')}\n`)
        process.exitCode = 2
        return
      }
      if (args.dbJsonPath) {
        process.stderr.write(
          'run-pi-installed-smoke --manual-ui: --db-json is diagnostic-only and cannot mint a formal proof receipt\n',
        )
        process.exitCode = 2
        return
      }
      if (!existsSync(args.dbPath) || !isPathWithin(args.appDataDir, args.dbPath)) {
        process.stderr.write(
          'run-pi-installed-smoke --manual-ui: --db-path must exist inside --app-data-dir\n',
        )
        process.exitCode = 2
        return
      }
      try {
        const identity = resolveLocalBillingIdentity({
          appDataDir: args.appDataDir,
          dbPath: args.dbPath,
          deviceId: args.deviceId,
          firebaseUid: args.firebaseUid,
        })
        args.deviceId = identity.deviceId
        args.firebaseUid = identity.firebaseUid
      } catch (error) {
        process.stderr.write(
          `run-pi-installed-smoke --manual-ui: ${error?.message ?? String(error)}\n`,
        )
        process.exitCode = 2
        return
      }
    }
    if (process.platform !== 'darwin') {
      process.stderr.write(
        'run-pi-installed-smoke: the installed-app smoke drives a macOS .app bundle; run this on macOS.\n',
      )
      process.exitCode = 2
      return
    }

    const proofRunId = `run-${Date.now()}-${randomUUID().slice(0, 8)}`
    const startedAt = new Date().toISOString()
    mkdirSync(args.outDir, { recursive: true })

    // Verify + attest FIRST — everything downstream is digest-bound to this.
    const attestationPath = join(args.outDir, 'bundle-attestation.json')
    const { attestation } = verifyPiOnlyBundle({
      appPath: args.appPath,
      outPath: attestationPath,
    })

    const receiptBase = {
      schemaVersion: 1,
      proofRunId,
      runtime: 'pi',
      modelRoute: args.model,
      sourceCommit: attestation.sourceCommit,
      appPath: resolve(args.appPath),
      appVersion: attestation.version,
      bundleSha256: attestation.bundleSha256,
      packageManifestSha256: attestation.packageManifestSha256,
    }
    const finishReceipt = (caseId, leg) =>
      writeReceipt({
        receipt: {
          ...receiptBase,
          caseId,
          status: leg.status,
          startedAt,
          finishedAt: new Date().toISOString(),
          artifacts: leg.artifacts ?? [],
          detail: leg.detail ?? {},
        },
        outDir: args.outDir,
        appPath: args.appPath,
        attestationPath,
      })

    // F1 — manual-UI receipt mode: collect the amendment's machine evidence
    // for the manually-driven production-UI query and mint a `manual-ui`
    // receipt through the same fail-closed writer. Skips the launch/scripted
    // legs (they have their own receipts).
    if (args.manualUi) {
      const slash = args.model.indexOf('/')
      const chatModelId = slash >= 0 ? args.model.slice(slash + 1) : args.model
      const launchLeg = await runLaunchLeg({
        appPath: args.appPath,
        appDataDir: args.appDataDir,
        profileDbPath: args.dbPath,
        outDir: args.outDir,
        proofRunId,
        keepAlive: true,
      })
      if (launchLeg.status !== 'PASS' || !launchLeg.launchContext || !launchLeg.stop) {
        const path = finishReceipt('manual-ui', launchLeg)
        console.log(`[smoke:pi-installed] manual-ui ${launchLeg.status} -> ${path}`)
        process.exitCode = resolveExitCode([launchLeg.status])
        return
      }
      try {
        const prePromptBinding = await verifyCandidateProfileBinding({
          launchContext: launchLeg.launchContext,
          markerTimeoutMs: 15_000,
          phase: 'pre-prompt',
        })
        if (prePromptBinding.failures.length > 0) {
          const leg = {
            status: 'FAIL',
            artifacts: [...launchLeg.artifacts, ...prePromptBinding.artifacts],
            detail: {
              reason: 'candidate profile binding failed before owner interaction',
              profileBinding: prePromptBinding.detail,
              failures: prePromptBinding.failures,
            },
          }
          assertAttestationFresh(attestationPath, args.appPath)
          const path = finishReceipt('manual-ui', leg)
          console.log(`[smoke:pi-installed] manual-ui ${leg.status} -> ${path}`)
          process.exitCode = resolveExitCode([leg.status])
          return
        }
        const manualSinceMs = launchLeg.launchContext.startedAtMs
        process.stderr.write(
          `[smoke:pi-installed] candidate pid ${launchLeg.launchContext.pid} is flag-on and ` +
            `bound to ${proofRunId}. Create one NEW, UNBOUND chat with NO project selected ` +
            `in the production UI within ` +
            `${args.manualTimeoutMs}ms and send exactly:\n${MANUAL_UI_PROMPT}\n`,
        )
        const discoverRow = createDefaultConversationRowReader({
          dbPath: args.dbPath,
          dbJsonPath: args.dbJsonPath,
          conversationId: args.conversationId,
          sinceMs: manualSinceMs,
        })
        const row = await waitForManualConversationRow({
          readConversationRow: discoverRow,
          timeoutMs: args.manualTimeoutMs,
        })
        const conversationId = args.conversationId ?? row?.id ?? null
        const leg = await collectManualUiEvidence({
          appDataDir: args.appDataDir,
          conversationId,
          sinceMs: manualSinceMs,
          readConversationRow: async () => row,
          runBilling: () =>
            waitForStableBillingAssert({
              runSnapshot: () =>
                runBillingAssert({
                  requestPrefix: args.requestPrefix,
                  model: chatModelId.replace(/\[1m\]$/, ''),
                  since: new Date(manualSinceMs).toISOString(),
                  deviceId: args.deviceId,
                  firebaseUid: args.firebaseUid,
                }),
            }),
          launchContext: launchLeg.launchContext,
          proofRunId,
          appPath: args.appPath,
          selectedModel: args.model,
        })
        leg.artifacts = [...launchLeg.artifacts, ...(leg.artifacts ?? [])]
        assertAttestationFresh(attestationPath, args.appPath)
        const path = finishReceipt('manual-ui', leg)
        console.log(`[smoke:pi-installed] manual-ui ${leg.status} -> ${path}`)
        process.exitCode = resolveExitCode([leg.status])
      } finally {
        await launchLeg.stop()
      }
      return
    }

    const legStatuses = []

    if (!args.skipLaunch) {
      const leg = await runLaunchLeg({ appPath: args.appPath, outDir: args.outDir, proofRunId })
      // Re-check attestation freshness after the app ran (launch must not
      // self-mutate the bundle).
      assertAttestationFresh(attestationPath, args.appPath)
      const path = finishReceipt('launch-proof', leg)
      console.log(`[smoke:pi-installed] launch-proof ${leg.status} -> ${path}`)
      legStatuses.push(leg.status)
    }

    const smokeLeg = await runScriptedSmokeLeg({
      appPath: args.appPath,
      model: args.model,
      vaultRoot: args.vaultRoot,
      confirmNetwork: args.confirmNetwork,
      outDir: args.outDir,
      proofRunId,
    })
    assertAttestationFresh(attestationPath, args.appPath)
    const smokePath = finishReceipt('installed-live-smoke', smokeLeg)
    console.log(`[smoke:pi-installed] installed-live-smoke ${smokeLeg.status} -> ${smokePath}`)
    legStatuses.push(smokeLeg.status)

    // F5: FAIL -> 1; completed with typed BLOCKED_* receipts -> 78
    // (distinct from PASS so automation can never read BLOCKED as green);
    // all PASS -> 0.
    process.exitCode = resolveExitCode(legStatuses)
  })().catch((error) => {
    process.stderr.write(`run-pi-installed-smoke failed: ${error?.message ?? String(error)}\n`)
    process.exitCode = 1
  })
}
