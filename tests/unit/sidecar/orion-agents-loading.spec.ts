/**
 * Orion Bundled Agents — folder-layout hygiene tests.
 *
 * HISTORY: this spec originally validated a flat 6-agent layout
 * (prompts/agents/<name>.md). WFS-agent-folder-unification (2026-04-30)
 * replaced it with folder-per-agent (<slug>/AGENTS.md + config.yaml) and the
 * roster grew to 35 built-ins. Behavioral loading coverage lives in
 * tests/unit/sidecar/agents/{loader,initLoader,claude-agents-map,...}.spec.ts;
 * this file keeps the cheap STRUCTURAL fence on the bundled layer.
 */

import { describe, it, expect } from 'vitest'
import { readdirSync, existsSync, statSync } from 'fs'
import { join } from 'path'

const AGENTS_DIR = join(__dirname, '..', '..', '..', 'prompts', 'agents')

function agentSlugs(): string[] {
  return readdirSync(AGENTS_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
    .map((e) => e.name)
    .sort()
}

describe('bundled agent folder layout (D1/D11)', () => {
  it('has a non-trivial roster of folder-per-agent built-ins', () => {
    const slugs = agentSlugs()
    // 2 as of 2026-06 (general, generative-expression) after the fresh-start
    // redesign archived the old CCW roster; assert a floor, not an exact count,
    // so adding an agent does not break this structural fence.
    expect(slugs.length).toBeGreaterThanOrEqual(2)
  })

  it('every agent folder has the two required files (AGENTS.md + config.yaml)', () => {
    for (const slug of agentSlugs()) {
      const dir = join(AGENTS_DIR, slug)
      expect(existsSync(join(dir, 'AGENTS.md')), `${slug}/AGENTS.md missing`).toBe(true)
      expect(existsSync(join(dir, 'config.yaml')), `${slug}/config.yaml missing`).toBe(true)
    }
  })

  it('no flat .md agent files remain at the agents root (migration D11 complete)', () => {
    const flatMd = readdirSync(AGENTS_DIR, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith('.md'))
      .map((e) => e.name)
    expect(flatMd).toEqual([])
  })

  it('AGENTS.md files are non-empty system prompt bodies', () => {
    for (const slug of agentSlugs()) {
      const body = join(AGENTS_DIR, slug, 'AGENTS.md')
      expect(statSync(body).size, `${slug}/AGENTS.md is empty`).toBeGreaterThan(0)
    }
  })
})
