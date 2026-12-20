/**
 * Tests for the agent registry generator script.
 *
 * Validates that scripts/generate-agent-registry.mjs scans the
 * folder-per-agent layout (prompts/agents/<slug>/config.yaml, post IMPL-008
 * of WFS-agent-folder-unification) and produces a valid TypeScript registry
 * whose AGENT_REGISTRY shape stays compatible with downstream UI consumers
 * (MentionAutocomplete, slash commands, activity stream display names,
 * resource config store).
 */

import { describe, it, expect } from 'vitest'
import { execSync } from 'child_process'
import { readFileSync, readdirSync, existsSync, statSync } from 'fs'
import { join } from 'path'
import { parse as parseYaml } from 'yaml'

const ROOT = join(import.meta.dirname, '..', '..', '..')
const AGENTS_DIR = join(ROOT, 'prompts', 'agents')
const OUTPUT_FILE = join(ROOT, 'src', 'lib', 'agents', 'generated-agent-registry.ts')

// =========================================================================
// Generator execution
// =========================================================================

describe('generate-agent-registry', () => {
  it('should run without errors against the folder-per-agent layout', () => {
    const result = execSync('node scripts/generate-agent-registry.mjs', {
      cwd: ROOT,
      encoding: 'utf-8',
    })
    expect(result).toContain('Scanned')
    expect(result).toContain('agent folders')
    expect(result).toContain('generated')
  })

  it('--check should exit 0 when registry is fresh', () => {
    execSync('node scripts/generate-agent-registry.mjs', { cwd: ROOT })
    const result = execSync('node scripts/generate-agent-registry.mjs --check', {
      cwd: ROOT,
      encoding: 'utf-8',
    })
    expect(result).toContain('up to date')
  })

  // =========================================================================
  // Generated output validation
  // =========================================================================

  describe('generated output', () => {
    it('should be valid TypeScript with line comments', () => {
      const content = readFileSync(OUTPUT_FILE, 'utf-8')
      expect(content).toMatch(/^\/\/ AUTO-GENERATED/)
    })

    it('should reference the folder-per-agent layout in the source comment', () => {
      const content = readFileSync(OUTPUT_FILE, 'utf-8')
      expect(content).toContain('config.yaml')
    })

    it('should export AgentRegistryEntry interface', () => {
      const content = readFileSync(OUTPUT_FILE, 'utf-8')
      expect(content).toContain('export interface AgentRegistryEntry')
    })

    it('should export AGENT_REGISTRY array', () => {
      const content = readFileSync(OUTPUT_FILE, 'utf-8')
      expect(content).toContain('export const AGENT_REGISTRY')
    })

    it('should preserve the AGENT_REGISTRY shape contract', () => {
      const content = readFileSync(OUTPUT_FILE, 'utf-8')
      // Required fields
      expect(content).toContain('slug: string')
      expect(content).toContain('name: string')
      expect(content).toContain('description: string')
      // Optional fields (preserved for downstream consumers)
      expect(content).toContain('tools?: string[]')
      expect(content).toContain('disallowedTools?: string[]')
    })
  })

  // =========================================================================
  // Visibility field (Stage B, PLAN-agent-picker-selection-fix-2026-06-10)
  // =========================================================================

  describe('visibility field', () => {
    it('interface declares the resolved visibility union', () => {
      const content = readFileSync(OUTPUT_FILE, 'utf-8')
      expect(content).toContain("visibility: 'chat' | 'subagent' | 'both'")
    })

    it('every entry carries a valid visibility value', () => {
      const content = readFileSync(OUTPUT_FILE, 'utf-8')
      // Entry lines only (the interface declaration also says `visibility:`).
      const entryLines = content.split('\n').filter((l) => l.includes("slug: '"))
      expect(entryLines.length).toBeGreaterThan(0)
      for (const line of entryLines) {
        const m = line.match(/visibility: '([^']+)'/)
        expect(m, `entry missing visibility: ${line.slice(0, 60)}`).not.toBeNull()
        expect(['chat', 'subagent', 'both']).toContain(m![1])
      }
    })

    it('explicit config.yaml visibility values are emitted verbatim', () => {
      const content = readFileSync(OUTPUT_FILE, 'utf-8')
      const folders = readdirSync(AGENTS_DIR, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
        .map((e) => e.name)

      for (const slug of folders) {
        const configPath = join(AGENTS_DIR, slug, 'config.yaml')
        if (!existsSync(configPath)) continue
        let cfg: Record<string, unknown> | null = null
        try {
          const parsed = parseYaml(readFileSync(configPath, 'utf-8'))
          cfg = parsed && typeof parsed === 'object' ? parsed : null
        } catch {
          continue
        }
        if (!cfg) continue
        const raw = typeof cfg.visibility === 'string' ? cfg.visibility.trim() : null
        // Default-policy entries (no explicit value) are covered by the
        // valid-union test above; here we assert explicit values round-trip.
        if (!raw || !['chat', 'subagent', 'both'].includes(raw)) continue
        const line = content.split('\n').find((l) => l.includes(`slug: '${slug}'`))
        expect(line, `registry line missing for '${slug}'`).toBeDefined()
        expect(
          line!.includes(`visibility: '${raw}'`),
          `visibility mismatch for '${slug}' (expected '${raw}')`,
        ).toBe(true)
      }
    })
  })

  // =========================================================================
  // Completeness — one entry per valid agent folder
  // =========================================================================

  describe('completeness', () => {
    function listAgentFolders(): string[] {
      return readdirSync(AGENTS_DIR, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .filter((entry) => !entry.name.startsWith('.')) // skip .legacy
        .map((entry) => entry.name)
        .filter((slug) => {
          const dir = join(AGENTS_DIR, slug)
          return (
            existsSync(join(dir, 'AGENTS.md')) && existsSync(join(dir, 'config.yaml'))
          )
        })
    }

    it('should include exactly one entry per valid agent folder', () => {
      const folders = listAgentFolders()
      const content = readFileSync(OUTPUT_FILE, 'utf-8')
      const entryCount = (content.match(/slug: '/g) || []).length
      expect(entryCount).toBe(folders.length)
    })

    it('should include every agent folder by slug', () => {
      const folders = listAgentFolders()
      const content = readFileSync(OUTPUT_FILE, 'utf-8')
      for (const slug of folders) {
        // Escape any single quotes (defensive, slugs shouldn't contain them).
        const escaped = slug.replace(/'/g, "\\'")
        expect(
          content.includes(`slug: '${escaped}'`),
          `expected registry to contain slug '${slug}'`,
        ).toBe(true)
      }
    })

    it('should ignore the .legacy/ directory', () => {
      const legacyDir = join(AGENTS_DIR, '.legacy')
      // .legacy is the rollback path from IMPL-008; if it exists it must NOT
      // produce registry entries (those agents already migrated to folders).
      if (!existsSync(legacyDir) || !statSync(legacyDir).isDirectory()) return
      const content = readFileSync(OUTPUT_FILE, 'utf-8')
      // Sanity check: no comment line should advertise the legacy dir as the source.
      expect(content).not.toMatch(/Source:.*\.legacy/)
    })
  })

  // =========================================================================
  // Sort order
  // =========================================================================

  describe('sort order', () => {
    it('should sort agents alphabetically by slug', () => {
      const content = readFileSync(OUTPUT_FILE, 'utf-8')
      const slugs = Array.from(content.matchAll(/slug: '([^']+)'/g)).map((m) => m[1])
      expect(slugs.length).toBeGreaterThan(0)
      const sorted = [...slugs].sort((a, b) => a.localeCompare(b))
      expect(slugs).toEqual(sorted)
    })
  })

  // =========================================================================
  // Field-shape parity with config.yaml source
  // =========================================================================

  describe('field-shape parity', () => {
    function readConfig(slug: string): Record<string, unknown> | null {
      const configPath = join(AGENTS_DIR, slug, 'config.yaml')
      if (!existsSync(configPath)) return null
      const text = readFileSync(configPath, 'utf-8')
      try {
        const parsed = parseYaml(text)
        return parsed && typeof parsed === 'object' ? parsed : null
      } catch {
        return null
      }
    }

    it('should preserve description first-line semantics', () => {
      const content = readFileSync(OUTPUT_FILE, 'utf-8')
      // For every agent, the description in the registry must equal the
      // first non-empty line of the config.yaml description (or the slug
      // when description is empty/missing).
      const folders = readdirSync(AGENTS_DIR, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
        .map((e) => e.name)

      for (const slug of folders) {
        const cfg = readConfig(slug)
        if (!cfg) continue
        const rawDesc = typeof cfg.description === 'string' ? cfg.description : ''
        const expected = (rawDesc.split('\n')[0] || '').trim() || slug
        // Find the registry line for this slug.
        const line = content
          .split('\n')
          .find((l) => l.includes(`slug: '${slug}'`))
        if (!line) continue
        // The line should contain the expected description.
        // Use includes() rather than equality because the line also has
        // name/tools/disallowedTools fields.
        const descMatch = line.match(/description: '((?:[^'\\]|\\.)*)'/)
        expect(descMatch, `slug '${slug}' missing description in registry`).not.toBeNull()
        // Unescape the captured description to compare against the YAML source.
        const captured = (descMatch![1] as string).replace(/\\'/g, "'").replace(/\\\\/g, '\\')
        expect(captured, `description mismatch for '${slug}'`).toBe(expected)
      }
    })
  })
})
