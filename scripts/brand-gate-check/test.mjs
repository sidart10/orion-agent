import { execFileSync, spawnSync } from 'child_process'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const scanner = join(__dirname, 'scanner.mjs')
const fixturesDir = join(__dirname, 'fixtures')

function runJsonScan(fileName) {
  const output = execFileSync(
    'node',
    [scanner, '--path', join(fixturesDir, fileName), '--format=json'],
    { encoding: 'utf8' },
  )

  return JSON.parse(output)
}

const cleanFindings = runJsonScan('clean.tsx')
if (cleanFindings.filter(finding => finding.severity === 'error').length !== 0) {
  console.error('FAIL: clean.tsx should have 0 errors, got', cleanFindings)
  process.exit(1)
}

const violationFindings = runJsonScan('violations.tsx')
if (violationFindings.length < 5) {
  console.error('FAIL: violations.tsx should have ≥5 findings, got', violationFindings.length)
  process.exit(1)
}

const blockingResult = spawnSync(
  'node',
  [scanner, '--path', join(fixturesDir, 'violations.tsx'), '--blocking', '--format=json'],
  { encoding: 'utf8' },
)

if (blockingResult.status !== 1) {
  console.error('FAIL: blocking mode should exit 1 on violations, got', blockingResult.status)
  process.exit(1)
}

const githubResult = spawnSync(
  'node',
  [scanner, '--path', join(fixturesDir, 'violations.tsx'), '--format=github'],
  { encoding: 'utf8' },
)

if (githubResult.status !== 0) {
  console.error('FAIL: github format should stay non-blocking, got', githubResult.status)
  process.exit(1)
}

if (!/::(warning|error|notice)\b/.test(githubResult.stdout)) {
  console.error('FAIL: github format should emit annotation markers, got', githubResult.stdout)
  process.exit(1)
}

console.log('PASS: brand-gate-check scanner smoke test')
