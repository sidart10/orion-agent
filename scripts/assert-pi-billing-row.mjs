#!/usr/bin/env node
// Spec 8 (Phase C, C2) — remote billing-row assertion for the installed
// smoke proof.
//
// Asserts against the production D1 `usage` table (database "orion-usage",
// config orion-worker/wrangler.toml) that the smoke's model call produced
// EXACTLY ONE new usage row with the expected server request_id prefix and
// ZERO rows on every duplicate channel in the same window: the OTHER server
// prefix plus the client-report `pi-` / `cron-pi-` prefixes. NEVER a bare
// row-count delta: concurrent evaluator/utility completions write `proxy-`
// rows continuously, so a delta would false-positive; the window + model +
// prefix + optional device/user filters isolate the smoke's own row.
//
// Verified row shape (orion-worker/src/index.ts — pi-proxy write at :1712,
// Claude proxy metering at :2240): table `usage`, columns include
// device_id, firebase_uid, timestamp (ms epoch, Date.now()), model,
// request_id (`pi-proxy-<uuid>` | `proxy-<uuid>` | `pi-<uuid>` |
// `cron-pi-<uuid>`), provider. The client `pi-%` predicate explicitly
// excludes `pi-proxy-%`, so the server row can never count as its own
// duplicate.
//
// Exit codes (EXIT_CODES): 0 PASS, 1 FAIL, 2 usage error, 78 BLOCKED —
// only an identifiable Cloudflare credential/auth failure is blocked.
// Missing/mismatched local tooling and ENOENT are real FAILs. The receipt
// writer (scripts/run-pi-installed-smoke.mjs) maps 78 to
// BLOCKED_CREDENTIALS.
//
// Usage:
//   node scripts/assert-pi-billing-row.mjs \
//     --request-prefix pi-proxy- --model gemini-3-pro-preview \
//     --since 2026-07-19T00:00:00Z [--device-id <id>] [--firebase-uid <uid>] \
//     [--dry-run] [--json]

import { execFile } from 'node:child_process'
import { existsSync, readFileSync, realpathSync} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, '..')

export const EXIT_CODES = Object.freeze({
  PASS: 0,
  FAIL: 1,
  USAGE: 2,
  // Distinct, receipt-mappable "environment cannot run this" code (EX_CONFIG).
  BLOCKED_CREDENTIALS: 78,
})

const ALLOWED_PREFIXES = ['proxy-', 'pi-proxy-']
const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/:-]*$/
const ID_FILTER_PATTERN = /^[A-Za-z0-9._:-]+$/

/** The other forbidden SERVER prefix for a given expected server prefix. */
export function counterPrefix(prefix) {
  if (prefix === 'pi-proxy-') return 'proxy-'
  if (prefix === 'proxy-') return 'pi-proxy-'
  throw new Error(
    `unknown request prefix ${JSON.stringify(prefix)} — expected one of ${ALLOWED_PREFIXES.join(', ')}`,
  )
}

export function parseArgs(argv) {
  const args = {
    requestPrefix: null,
    model: null,
    since: null,
    deviceId: null,
    firebaseUid: null,
    dryRun: false,
    json: false,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--request-prefix') args.requestPrefix = argv[++i] ?? null
    else if (a === '--model') args.model = argv[++i] ?? null
    else if (a === '--since') args.since = argv[++i] ?? null
    else if (a === '--device-id') args.deviceId = argv[++i] ?? null
    else if (a === '--firebase-uid') args.firebaseUid = argv[++i] ?? null
    else if (a === '--dry-run') args.dryRun = true
    else if (a === '--json') args.json = true
    else if (a === '--help' || a === '-h') {
      console.log(
        'Usage: assert-pi-billing-row.mjs --request-prefix <proxy-|pi-proxy-> ' +
          '--model <chat model id> --since <ISO> [--device-id <id>] [--firebase-uid <uid>] [--dry-run] [--json]',
      )
      process.exit(0)
    } else throw new Error(`unknown argument: ${a}`)
  }
  return args
}

/**
 * Build the single exactly-one/zero-forbidden SQL statement. Inputs are
 * validated against strict character allowlists BEFORE interpolation — this
 * script never forwards untrusted strings into the remote SQL.
 *
 * @param {object} params
 * @param {string} params.requestPrefix
 * @param {string} params.model
 * @param {number} params.sinceMs
 * @param {string|null} [params.deviceId]
 * @param {string|null} [params.firebaseUid]
 */
export function buildAssertQuery({ requestPrefix, model, sinceMs, deviceId = null, firebaseUid = null }) {
  const forbiddenServerPrefix = counterPrefix(requestPrefix)
  if (typeof model !== 'string' || !MODEL_ID_PATTERN.test(model)) {
    throw new Error(`model contains SQL-unsafe characters: ${JSON.stringify(model)}`)
  }
  if (!Number.isFinite(sinceMs) || sinceMs < 0) {
    throw new Error(`--since must parse to a finite ms epoch, received ${sinceMs}`)
  }
  const filters = [`model = '${model}'`, `timestamp >= ${Math.floor(sinceMs)}`]
  if (deviceId != null) {
    if (!ID_FILTER_PATTERN.test(deviceId)) {
      throw new Error(`device id contains SQL-unsafe characters: ${JSON.stringify(deviceId)}`)
    }
    filters.push(`device_id = '${deviceId}'`)
  }
  if (firebaseUid != null) {
    if (!ID_FILTER_PATTERN.test(firebaseUid)) {
      throw new Error(`firebase uid contains SQL-unsafe characters: ${JSON.stringify(firebaseUid)}`)
    }
    filters.push(`firebase_uid = '${firebaseUid}'`)
  }
  const sql =
    'SELECT ' +
    `SUM(CASE WHEN request_id LIKE '${requestPrefix}%' THEN 1 ELSE 0 END) AS expected_rows, ` +
    `SUM(CASE WHEN request_id LIKE '${forbiddenServerPrefix}%' THEN 1 ELSE 0 END) AS other_server_rows, ` +
    `SUM(CASE WHEN (` +
    `(request_id LIKE 'pi-%' AND request_id NOT LIKE 'pi-proxy-%') ` +
    `OR request_id LIKE 'cron-pi-%'` +
    `) THEN 1 ELSE 0 END) AS client_duplicate_rows ` +
    `FROM usage WHERE ${filters.join(' AND ')}`
  return { sql, forbiddenServerPrefix }
}

/** EXACTLY ONE expected server row, ZERO other-server or client duplicates. */
export function evaluateBillingCounts({ expectedRows, otherServerRows, clientDuplicateRows }) {
  const expected = Number(expectedRows ?? 0)
  const otherServer = Number(otherServerRows ?? 0)
  const clientDuplicates = Number(clientDuplicateRows ?? 0)
  if (expected !== 1) {
    return {
      ok: false,
      reason: `expected EXACTLY ONE matching usage row, found ${expected}`,
    }
  }
  if (otherServer !== 0) {
    return {
      ok: false,
      reason: `expected ZERO rows on the other server prefix, found ${otherServer}`,
    }
  }
  if (clientDuplicates !== 0) {
    return {
      ok: false,
      reason: `expected ZERO pi-/cron-pi- client duplicate rows, found ${clientDuplicates}`,
    }
  }
  return {
    ok: true,
    reason: 'exactly one expected server row, zero other-server/client duplicate rows',
  }
}

/** Classify a wrangler failure: missing tool/credentials vs real failure. */
export function classifyWranglerFailure(error) {
  if (error?.code === 'ENOENT') return 'fail'
  const text = [error?.message, error?.stderr, error?.stdout]
    .filter((part) => typeof part === 'string')
    .join('\n')
  if (
    /authentication|not authenticated|wrangler login|api token|cloudflare_api_token|oauth|unauthorized|missing.*credential/i.test(
      text,
    )
  ) {
    return 'blocked-credentials'
  }
  return 'fail'
}

function defaultExec() {
  return async (cmd, cmdArgs, options = {}) => {
    const { stdout } = await execFileAsync(cmd, cmdArgs, {
      cwd: options.cwd ?? REPO_ROOT,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    })
    return stdout
  }
}

/**
 * H1: execute orion-worker's lockfile-installed Wrangler binary directly.
 * No npx/PATH resolution is allowed: a missing local binary is a fixable
 * tooling FAIL instead of selecting another Wrangler or masquerading as a
 * credential blocker.
 */
export function resolveLockedWrangler(workerRoot = join(REPO_ROOT, 'orion-worker')) {
  const command = join(workerRoot, 'node_modules', '.bin', 'wrangler')
  const installedPackage = join(workerRoot, 'node_modules', 'wrangler', 'package.json')
  const lockfilePath = join(workerRoot, 'package-lock.json')
  for (const [label, path] of [
    ['worker-local Wrangler binary', command],
    ['installed Wrangler package', installedPackage],
    ['orion-worker lockfile', lockfilePath],
  ]) {
    if (!existsSync(path)) return { ok: false, reason: `${label} is missing: ${path}` }
  }
  try {
    const installedVersion = JSON.parse(readFileSync(installedPackage, 'utf8')).version
    const lockfile = JSON.parse(readFileSync(lockfilePath, 'utf8'))
    const lockedVersion = lockfile?.packages?.['node_modules/wrangler']?.version
    if (!installedVersion || !lockedVersion) {
      return { ok: false, reason: 'Wrangler version is absent from the installed package or lockfile' }
    }
    if (installedVersion !== lockedVersion) {
      return {
        ok: false,
        reason: `Wrangler version mismatch: installed=${installedVersion} locked=${lockedVersion}`,
      }
    }
    return { ok: true, command, cwd: workerRoot, installedVersion, lockedVersion }
  } catch (error) {
    return { ok: false, reason: `could not validate worker-local Wrangler: ${error?.message ?? error}` }
  }
}

function wranglerCommand(sql, wrangler) {
  return [
    wrangler.command,
    [
      'd1',
      'execute',
      'orion-usage',
      '--remote',
      '--json',
      '--config',
      'wrangler.toml',
      '--command',
      sql,
    ],
    { cwd: wrangler.cwd },
  ]
}

function extractCounts(stdout) {
  const parsed = JSON.parse(stdout)
  const first = Array.isArray(parsed) ? parsed[0] : parsed
  if (first?.success !== true) {
    throw new Error('wrangler d1 execute did not return success=true')
  }
  const row = first?.results?.[0]
  if (!row || typeof row !== 'object') {
    throw new Error('wrangler d1 execute returned no result rows to evaluate')
  }
  return {
    expectedRows: row.expected_rows ?? 0,
    otherServerRows: row.other_server_rows ?? 0,
    clientDuplicateRows: row.client_duplicate_rows ?? 0,
  }
}

/**
 * Run the assertion. `exec` is the injectable command seam (tests inject it;
 * --dry-run never executes anything).
 *
 * @returns {Promise<{exitCode: number, ok: boolean, reason: string, sql: string}>}
 */
export async function runBillingAssert({
  requestPrefix,
  model,
  since,
  deviceId = null,
  firebaseUid = null,
  dryRun = false,
  exec = defaultExec(),
  log = console.error,
  resolveWrangler = resolveLockedWrangler,
}) {
  const sinceMs = Date.parse(since ?? '')
  if (!Number.isFinite(sinceMs)) {
    return {
      exitCode: EXIT_CODES.USAGE,
      ok: false,
      reason: `--since must be an ISO timestamp, received ${JSON.stringify(since)}`,
      sql: null,
    }
  }
  const { sql } = buildAssertQuery({ requestPrefix, model, sinceMs, deviceId, firebaseUid })
  const wrangler = resolveWrangler()
  if (!wrangler?.ok) {
    const reason = wrangler?.reason ?? 'worker-local Wrangler validation failed'
    log(`[assert-pi-billing-row] FAIL: ${reason}`)
    return {
      exitCode: EXIT_CODES.FAIL,
      ok: false,
      reason,
      sql,
    }
  }
  const [cmd, cmdArgs, execOptions] = wranglerCommand(sql, wrangler)

  if (dryRun) {
    return {
      exitCode: EXIT_CODES.PASS,
      ok: true,
      reason: 'dry run — no wrangler invocation',
      sql,
      command: [cmd, ...cmdArgs],
      cwd: execOptions.cwd,
    }
  }

  let stdout
  try {
    stdout = await exec(cmd, cmdArgs, execOptions)
  } catch (error) {
    const kind = classifyWranglerFailure(error)
    if (kind === 'blocked-credentials') {
      log(
        '[assert-pi-billing-row] BLOCKED: wrangler or Cloudflare credentials unavailable — ' +
          (error?.message ?? String(error)),
      )
      return {
        exitCode: EXIT_CODES.BLOCKED_CREDENTIALS,
        ok: false,
        reason: 'wrangler or Cloudflare credentials unavailable',
        sql,
      }
    }
    log(`[assert-pi-billing-row] wrangler execution failed: ${error?.message ?? String(error)}`)
    return { exitCode: EXIT_CODES.FAIL, ok: false, reason: 'wrangler execution failed', sql }
  }

  let counts
  try {
    counts = extractCounts(stdout)
  } catch (error) {
    log(`[assert-pi-billing-row] could not parse wrangler output: ${error?.message}`)
    return { exitCode: EXIT_CODES.FAIL, ok: false, reason: 'unparseable wrangler output', sql }
  }
  const verdict = evaluateBillingCounts(counts)
  return {
    exitCode: verdict.ok ? EXIT_CODES.PASS : EXIT_CODES.FAIL,
    ok: verdict.ok,
    reason: verdict.reason,
    sql,
    counts,
  }
}

// ---------------------------------------------------------------------------
// CLI entry
// ---------------------------------------------------------------------------

const isMain =
  process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))

if (isMain) {
  ;(async () => {
    let args
    try {
      args = parseArgs(process.argv.slice(2))
      if (!args.requestPrefix || !args.model || !args.since) {
        throw new Error('--request-prefix, --model, and --since are required')
      }
    } catch (error) {
      process.stderr.write(`${error?.message ?? String(error)}\n`)
      process.exitCode = EXIT_CODES.USAGE
      return
    }
    const result = await runBillingAssert({
      requestPrefix: args.requestPrefix,
      model: args.model,
      since: args.since,
      deviceId: args.deviceId,
      firebaseUid: args.firebaseUid,
      dryRun: args.dryRun,
    })
    const summary = args.json
      ? JSON.stringify(result)
      : `[assert-pi-billing-row] ${result.ok ? 'PASS' : 'NOT-PASS'}: ${result.reason}`
    process.stdout.write(`${summary}\n`)
    process.exitCode = result.exitCode
  })()
}
