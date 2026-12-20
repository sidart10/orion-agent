#!/usr/bin/env node
// Spec 8 (Phase C, C1) — clean-commit ATTESTED candidate build wrapper.
//
// The Pi-only candidate ritual demands a build whose bundled
// generated/build-provenance.json attests the exact source commit it was
// built from (release CI does this by exporting
// ORION_BUILD_SOURCE_COMMIT=github.sha — see .github/workflows/release.yml;
// scripts/stage-orion-pi-runtime.mjs stamps the value, or the literal
// "development-unattested" when it is absent). This wrapper reproduces the
// same attestation locally:
//
//   1. REFUSE unless `git status --short` is empty (clean commit, no
//      untracked strays — the candidate must be reproducible from HEAD).
//   2. Export ORION_BUILD_SOURCE_COMMIT=$(git rev-parse HEAD) and run the
//      production app build. It uses the same Tauri release compilation and
//      beforeBuildCommand as release CI, but intentionally bundles only the
//      local .app, disables updater artifacts (which require the release-only
//      TAURI_SIGNING_PRIVATE_KEY), and requests ad-hoc macOS signing.
//   3. REFUSE unless `codesign --verify --deep --strict` accepts the .app.
//   4. REFUSE if the build mutated tracked files (generated/ is gitignored,
//      so an attested restage never dirties the tree — anything else is a
//      build side-effect the candidate must not carry).
//   5. REFUSE unless the bundled build-provenance.json sourceCommit equals
//      HEAD (and is not development-unattested).
//
// macOS-only ritual (the .app bundle path below is the macOS output); on
// other platforms this fails with a clear message instead of crashing.
//
// Usage:
//   npm run build:pi-only-candidate
//   node scripts/build-pi-only-candidate.mjs [--app-path <path/to/Orion.app>]

import { spawn } from 'node:child_process'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, '..')

/** Bundle output of `tauri build` for productName "Orion" on macOS. */
export const DEFAULT_APP_RELATIVE_PATH = join(
  'src-tauri',
  'target',
  'release',
  'bundle',
  'macos',
  'Orion.app',
)

export const PROVENANCE_RELATIVE_PATH = join(
  'Contents',
  'Resources',
  'sidecar',
  'orion-pi-runtime',
  'generated',
  'build-provenance.json',
)

export const LOCAL_CANDIDATE_TAURI_CONFIG = {
  bundle: {
    createUpdaterArtifacts: false,
    macOS: {
      signingIdentity: '-',
      entitlements: 'Entitlements.plist',
    },
  },
}

export function candidateTauriBuildArgs() {
  return [
    'run',
    'tauri:build',
    '--',
    '--bundles',
    'app',
    '--config',
    JSON.stringify(LOCAL_CANDIDATE_TAURI_CONFIG),
  ]
}

export function parseArgs(argv) {
  const args = { appPath: null }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--app-path') args.appPath = resolve(argv[++i] ?? '')
    else if (a === '--help' || a === '-h') {
      console.log('Usage: build-pi-only-candidate.mjs [--app-path <path/to/Orion.app>]')
      process.exit(0)
    } else throw new Error(`unknown argument: ${a}`)
  }
  return args
}

function defaultGitExec(repoRoot) {
  return (...gitArgs) =>
    execFileSync('git', ['-C', repoRoot, ...gitArgs], { encoding: 'utf8' })
}

/** Default build: production Tauri app, without release-only updater signing. */
function defaultBuild(repoRoot, log) {
  return ({ env }) =>
    new Promise((resolvePromise, rejectPromise) => {
      const args = candidateTauriBuildArgs()
      log(`[build-pi-only-candidate] running: npm ${args.join(' ')}`)
      const child = spawn('npm', args, {
        cwd: repoRoot,
        env,
        stdio: 'inherit',
      })
      child.on('error', rejectPromise)
      child.on('exit', (code) => {
        if (code === 0) resolvePromise()
        else rejectPromise(new Error(`release build failed with exit code ${code}`))
      })
    })
}

function defaultVerifySignature(appPath, signatureExec = execFileSync) {
  try {
    signatureExec('codesign', ['--verify', '--deep', '--strict', appPath], {
      encoding: 'utf8',
      stdio: 'pipe',
    })
  } catch (error) {
    throw new Error(
      `build-pi-only-candidate: codesign verification failed for ${appPath}`,
      { cause: error },
    )
  }
}

/**
 * Run the attested candidate build.
 *
 * @param {object} [options]
 * @param {string} [options.repoRoot]
 * @param {string} [options.appPath] - built .app path (default: the macOS
 *   tauri bundle output under repoRoot)
 * @param {string} [options.platform] - injectable process.platform
 * @param {(args: {env: Record<string,string|undefined>}) => Promise<void>} [options.build]
 *   injectable build seam (tests stub this; NEVER launch a real build in tests)
 * @param {(appPath: string) => Promise<void>|void} [options.verifySignature]
 *   injectable signature-verification seam (tests may pair this with `build`)
 * @param {(file: string, args: string[], options: object) => unknown} [options.signatureExec]
 *   injectable process seam for the default codesign verifier
 * @param {(...gitArgs: string[]) => string} [options.gitExec]
 * @param {(msg: string) => void} [options.log]
 * @returns {Promise<{sourceCommit: string, appPath: string}>}
 */
export async function runCandidateBuild(options = {}) {
  const repoRoot = resolve(options.repoRoot ?? REPO_ROOT)
  const platform = options.platform ?? process.platform
  const log = options.log ?? console.log
  const git = options.gitExec ?? defaultGitExec(repoRoot)
  const build = options.build ?? defaultBuild(repoRoot, log)
  const appPath = resolve(options.appPath ?? join(repoRoot, DEFAULT_APP_RELATIVE_PATH))
  const signatureExec = options.signatureExec ?? execFileSync
  const verifySignature =
    options.verifySignature ?? ((candidatePath) => defaultVerifySignature(candidatePath, signatureExec))

  if (platform !== 'darwin') {
    throw new Error(
      'build-pi-only-candidate: the candidate build ritual is macOS-only ' +
        '(.app bundle + codesign); run this on a macOS checkout.',
    )
  }

  // 1. Clean commit gate — includes untracked files: the candidate must be
  //    exactly reproducible from HEAD.
  const status = git('status', '--short')
  if (status.trim() !== '') {
    throw new Error(
      'build-pi-only-candidate: refusing to build — the working tree is not clean. ' +
        'Commit or stash everything first (`git status --short` must be empty):\n' +
        status,
    )
  }

  const sourceCommit = git('rev-parse', 'HEAD').trim()
  if (!/^[0-9a-f]{40}$/i.test(sourceCommit)) {
    throw new Error(`build-pi-only-candidate: unexpected HEAD commit: ${sourceCommit}`)
  }

  // 2. Attested build.
  log(`[build-pi-only-candidate] building with ORION_BUILD_SOURCE_COMMIT=${sourceCommit}`)
  await build({ env: { ...process.env, ORION_BUILD_SOURCE_COMMIT: sourceCommit } })

  // 3. The local candidate must be a valid ad-hoc-signed macOS bundle.
  await verifySignature?.(appPath)

  // 4. The build must not mutate tracked files (untracked build outputs like
  //    target/ are fine — the attested restage of gitignored generated/ is
  //    expected).
  const postStatus = git('status', '--short', '--untracked-files=no')
  if (postStatus.trim() !== '') {
    throw new Error(
      'build-pi-only-candidate: the build mutated tracked files — the candidate is ' +
        'not reproducible from HEAD:\n' +
        postStatus,
    )
  }

  // 5. Bundled provenance must attest HEAD (read ONLY from the bundle).
  const provenancePath = join(appPath, PROVENANCE_RELATIVE_PATH)
  if (!existsSync(provenancePath)) {
    throw new Error(
      `build-pi-only-candidate: built bundle is missing ${PROVENANCE_RELATIVE_PATH} under ${appPath}`,
    )
  }
  const provenance = JSON.parse(readFileSync(provenancePath, 'utf8'))
  if (provenance.sourceCommit === 'development-unattested') {
    throw new Error(
      'build-pi-only-candidate: the bundle staged development-unattested provenance — ' +
        'ORION_BUILD_SOURCE_COMMIT did not reach the stager.',
    )
  }
  if (provenance.sourceCommit !== sourceCommit) {
    throw new Error(
      `build-pi-only-candidate: bundled provenance sourceCommit ${JSON.stringify(
        provenance.sourceCommit,
      )} does not match HEAD ${sourceCommit}`,
    )
  }

  log(
    `[build-pi-only-candidate] attested candidate built: ${appPath} (sourceCommit=${sourceCommit})`,
  )
  return { sourceCommit, appPath }
}

// ---------------------------------------------------------------------------
// CLI entry
// ---------------------------------------------------------------------------

const isMain =
  process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))

if (isMain) {
  const args = parseArgs(process.argv.slice(2))
  runCandidateBuild({ appPath: args.appPath ?? undefined })
    .then((result) => {
      process.stdout.write(`${JSON.stringify(result)}\n`)
    })
    .catch((error) => {
      process.stderr.write(`${error?.message ?? String(error)}\n`)
      process.exitCode = 1
    })
}
