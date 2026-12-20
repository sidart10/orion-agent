#!/usr/bin/env node
/* global console, process */
/**
 * Release-blocking Node/package compatibility gate.
 *
 * `.nvmrc` is the single exact Node source. This gate checks both package
 * engine floors, every production sidecar dependency engine, pinned Pi package
 * versions, and (when supplied) the actual Node binary that will be packaged.
 */
import { readFileSync, realpathSync} from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import semver from 'semver'

const here = dirname(fileURLToPath(import.meta.url))
const defaultRoot = resolve(here, '..')

function parseArgs(argv) {
  const args = {
    json: false,
    manifestOnly: false,
    root: defaultRoot,
    sidecarRoot: null,
    nodeBinary: undefined,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--json') args.json = true
    else if (arg === '--manifest-only') args.manifestOnly = true
    else if (arg === '--root') args.root = resolve(argv[++index] ?? '')
    else if (arg === '--sidecar-root') args.sidecarRoot = resolve(argv[++index] ?? '')
    else if (arg === '--node-binary') args.nodeBinary = resolve(argv[++index] ?? '')
    else throw new Error(`unknown argument: ${arg}`)
  }
  args.sidecarRoot ??= join(args.root, 'src-tauri', 'sidecar')
  if (args.manifestOnly && args.nodeBinary !== undefined) {
    throw new Error('--manifest-only and --node-binary are mutually exclusive')
  }
  args.nodeBinary = args.manifestOnly ? null : (args.nodeBinary ?? resolve(process.execPath))
  return args
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

function packageNameFromLockPath(lockPath, entry) {
  return entry.name ?? lockPath.replace(/^.*node_modules\//, '')
}

function exactDependencyVersion(manifest, packageName, errors) {
  const spec = manifest.dependencies?.[packageName]
  if (typeof spec !== 'string' || !semver.valid(spec) || spec.startsWith('v')) {
    errors.push(
      `${packageName} must use one exact semantic version in sidecar package.json, received ${JSON.stringify(spec)}`,
    )
    return null
  }
  return spec
}

function evaluate(args) {
  const errors = []
  const targetNodeVersion = readFileSync(join(args.root, '.nvmrc'), 'utf8').trim()
  if (!semver.valid(targetNodeVersion) || targetNodeVersion.startsWith('v')) {
    errors.push(`.nvmrc must contain one exact semantic version, received ${JSON.stringify(targetNodeVersion)}`)
  }

  const rootPackage = readJson(join(args.root, 'package.json'))
  const sidecarPackage = readJson(join(args.sidecarRoot, 'package.json'))
  const sidecarLock = readJson(join(args.sidecarRoot, 'package-lock.json'))
  const rootEngine = rootPackage.engines?.node ?? null
  const sidecarEngine = sidecarPackage.engines?.node ?? null
  const expectedPiAiVersion = exactDependencyVersion(
    sidecarPackage,
    '@earendil-works/pi-ai',
    errors,
  )
  const expectedPiCodingAgentVersion = exactDependencyVersion(
    sidecarPackage,
    '@earendil-works/pi-coding-agent',
    errors,
  )
  const expectedFloor = `>=${targetNodeVersion}`

  if (rootEngine !== expectedFloor) {
    errors.push(`root package engine must be ${expectedFloor}, received ${String(rootEngine)}`)
  }
  if (sidecarEngine !== expectedFloor) {
    errors.push(`sidecar package engine must be ${expectedFloor}, received ${String(sidecarEngine)}`)
  }
  for (const [label, range] of [['root', rootEngine], ['sidecar', sidecarEngine]]) {
    if (typeof range === 'string' && semver.valid(targetNodeVersion) && !semver.satisfies(targetNodeVersion, range)) {
      errors.push(`${label} package engine ${range} rejects .nvmrc ${targetNodeVersion}`)
    }
  }

  const packages = sidecarLock.packages ?? {}
  const incompatibleDependencies = []
  for (const [lockPath, entry] of Object.entries(packages)) {
    if (!lockPath || entry?.dev === true) continue
    const range = entry?.engines?.node
    if (!range || !semver.valid(targetNodeVersion)) continue
    if (!semver.validRange(range)) {
      errors.push(`${packageNameFromLockPath(lockPath, entry)} has invalid node engine range ${range}`)
      continue
    }
    if (!semver.satisfies(targetNodeVersion, range, { includePrerelease: true })) {
      incompatibleDependencies.push({
        package: packageNameFromLockPath(lockPath, entry),
        version: entry.version ?? null,
        engine: range,
      })
    }
  }
  if (incompatibleDependencies.length > 0) {
    errors.push(
      `.nvmrc ${targetNodeVersion} is incompatible with ${incompatibleDependencies.length} production sidecar dependencies`,
    )
  }

  const piAiVersion = packages['node_modules/@earendil-works/pi-ai']?.version ?? null
  const piCodingAgentVersion = packages['node_modules/@earendil-works/pi-coding-agent']?.version ?? null
  if (piAiVersion !== expectedPiAiVersion) {
    errors.push(`expected pi-ai ${String(expectedPiAiVersion)}, received ${String(piAiVersion)}`)
  }
  if (piCodingAgentVersion !== expectedPiCodingAgentVersion) {
    errors.push(
      `expected pi-coding-agent ${String(expectedPiCodingAgentVersion)}, received ${String(piCodingAgentVersion)}`,
    )
  }

  let binaryNodeVersion = null
  if (args.nodeBinary) {
    const binary = spawnSync(args.nodeBinary, ['--version'], { encoding: 'utf8', timeout: 10_000 })
    if (binary.status !== 0) {
      errors.push(`Node binary failed (${args.nodeBinary}): ${binary.stderr || binary.stdout}`)
    } else {
      binaryNodeVersion = binary.stdout.trim().replace(/^v/, '')
      if (binaryNodeVersion !== targetNodeVersion) {
        errors.push(
          `Node binary ${args.nodeBinary} is ${binaryNodeVersion}; does not match .nvmrc ${targetNodeVersion}`,
        )
      }
    }
  }

  return {
    ok: errors.length === 0,
    targetNodeVersion,
    rootEngine,
    sidecarEngine,
    expectedPiAiVersion,
    expectedPiCodingAgentVersion,
    piAiVersion,
    piCodingAgentVersion,
    nodeBinary: args.nodeBinary,
    binaryNodeVersion,
    incompatibleDependencies,
    errors,
  }
}

const isMain = process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
if (isMain) {
  let args
  try {
    args = parseArgs(process.argv.slice(2))
    const report = evaluate(args)
    if (args.json) console.log(JSON.stringify(report))
    else if (report.ok) {
      console.log(
        `Runtime compatibility passed: Node ${report.targetNodeVersion}; Pi ${report.piCodingAgentVersion}; 0 incompatible dependencies.`,
      )
    } else {
      console.error(`Runtime compatibility failed:\n- ${report.errors.join('\n- ')}`)
    }
    if (!report.ok) process.exitCode = 1
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (args?.json ?? process.argv.includes('--json')) {
      console.log(JSON.stringify({ ok: false, errors: [message] }))
    }
    console.error(message)
    process.exitCode = 1
  }
}

export { evaluate }
