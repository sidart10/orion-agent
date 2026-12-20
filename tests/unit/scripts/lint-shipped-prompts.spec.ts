import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = join(import.meta.dirname, '..', '..', '..')

describe('lint-shipped-prompts', () => {
  it('accepts the checked-in customer prompt surface', () => {
    const output = execFileSync('node', ['scripts/lint-shipped-prompts.mjs'], {
      cwd: ROOT,
      encoding: 'utf8',
    })

    expect(output).toContain('Shipped prompt lint passed')
  })
})
