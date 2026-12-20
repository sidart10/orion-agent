import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = join(import.meta.dirname, '..', '..', '..')

const CASES = [
  {
    script: 'scripts/generate-skill-registry.mjs',
    output: 'src/lib/slash-commands/generated-registry.ts',
  },
  {
    script: 'scripts/generate-agent-registry.mjs',
    output: 'src/lib/agents/generated-agent-registry.ts',
  },
] as const

describe('generated registry idempotency', () => {
  for (const { script, output } of CASES) {
    it(`${script} preserves a fresh generated file byte-for-byte`, () => {
      const outputPath = join(ROOT, output)
      const before = readFileSync(outputPath, 'utf8')

      try {
        execFileSync(process.execPath, [script], { cwd: ROOT })
        expect(readFileSync(outputPath, 'utf8')).toBe(before)
      } finally {
        if (readFileSync(outputPath, 'utf8') !== before) {
          writeFileSync(outputPath, before)
        }
      }
    })
  }
})

describe('generated build-file hygiene', () => {
  it('ignores Next.js next-env.d.ts dev/build churn', () => {
    const gitignore = readFileSync(join(ROOT, '.gitignore'), 'utf8')
      .split('\n')
      .map((line) => line.trim())
    const tracked = execFileSync('git', ['ls-files', '--', 'next-env.d.ts'], {
      cwd: ROOT,
      encoding: 'utf8',
    })

    expect(gitignore).toContain('/next-env.d.ts')
    expect(tracked).toBe('')
  })

  it('checks every prebuild catalog before merge', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
    const checkGenerated = String(pkg.scripts['check:generated'])
    const lintPrompts = String(pkg.scripts['lint:prompts'])

    expect(checkGenerated).toContain('generate:registry:check')
    expect(checkGenerated).toContain('generate:agents:check')
    expect(checkGenerated).toContain('generate:tools:check')
    expect(checkGenerated).toContain('generate:hooks:check')
    expect(lintPrompts).toContain('npm run check:generated')
  })
})
