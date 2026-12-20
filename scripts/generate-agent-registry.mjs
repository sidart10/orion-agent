#!/usr/bin/env node
// Agent Registry Generator
//
// Scans prompts/agents/<slug>/config.yaml (folder-per-agent layout introduced
// by IMPL-008 of WFS-agent-folder-unification) and generates
// src/lib/agents/generated-agent-registry.ts.
//
// Each agent folder contains:
//   prompts/agents/<slug>/
//     AGENTS.md      # required - system prompt body
//     config.yaml    # required - typed config (name, description, tools, ...)
//     SOUL.md        # optional - persona (top-level only)
//     MEMORY.md      # optional - static seed memory (top-level only)
//
// Subdirectories that are missing AGENTS.md or config.yaml are skipped silently
// (they are not yet valid workspaces). The .legacy/ folder (containing pre-IMPL-008
// flat *.md files preserved for rollback) is ignored.
//
// Output shape (preserved from prior flat-frontmatter scanner) — DO NOT change
// without auditing every consumer in src/ (MentionAutocomplete, slash command
// registry, activity-stream display names, resource config store):
//
//   export interface AgentRegistryEntry {
//     slug: string
//     name: string
//     description: string
//     visibility: 'chat' | 'subagent' | 'both'   // resolved via sidecar resolveVisibility
//     tools?: string[]
//     disallowedTools?: string[]
//   }
//
// Usage:
//   node scripts/generate-agent-registry.mjs          # Generate
//   node scripts/generate-agent-registry.mjs --check   # Verify freshness (CI)

import { readdirSync, readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs'
import { join, resolve, dirname } from 'path'
import { fileURLToPath } from 'url'
import { parse as parseYaml } from 'yaml'
// Cross-tree import (dev-time only — this generator runs under plain Node):
// the sidecar's visibility resolver is the single source of truth for the
// default policy (CHAT_ALLOWLIST personas → 'both', other built-ins →
// 'subagent'). Re-deriving it here would drift.
import { resolveVisibility } from '../src-tauri/sidecar/agents/visibility.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')
const AGENTS_DIR = join(ROOT, 'prompts', 'agents')
const OUTPUT_DIR = join(ROOT, 'src', 'lib', 'agents')
const OUTPUT_FILE = join(OUTPUT_DIR, 'generated-agent-registry.ts')

function normalizeGeneratedAt(source) {
  return source.replace(/Generated at: .*/, 'Generated at: <timestamp>')
}

// ---------------------------------------------------------------------------
// config.yaml parsing
// ---------------------------------------------------------------------------

/**
 * Coerce an array-or-comma-string to a non-empty string array, or null.
 *
 * @param {unknown} raw
 * @returns {string[]|null}
 */
function asStringArray(raw) {
  if (raw === undefined || raw === null) return null
  if (Array.isArray(raw)) {
    const arr = raw.map((s) => String(s).trim()).filter(Boolean)
    return arr.length > 0 ? arr : null
  }
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  const parts = trimmed
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  return parts.length > 0 ? parts : null
}

/**
 * Parse a config.yaml file into the registry shape.
 *
 * Required fields: name, description. Returns null if either is missing or the
 * file is unreadable / malformed YAML — the directory is then skipped.
 *
 * Mirrors the validation in src-tauri/sidecar/agents/loader.mjs::parseConfigYaml
 * but produces only the registry-relevant subset (no provider/model/thinking).
 *
 * @param {string} configPath
 * @param {string} slug
 * @returns {{name: string, description: string, tools?: string[], disallowedTools?: string[]}|null}
 */
function parseAgentConfig(configPath, slug) {
  let content
  try {
    content = readFileSync(configPath, 'utf-8')
  } catch {
    return null
  }

  let parsed
  try {
    parsed = parseYaml(content)
  } catch {
    console.warn(`  WARN: ${slug}/config.yaml has malformed YAML — skipping`)
    return null
  }

  if (!parsed || typeof parsed !== 'object') {
    console.warn(`  WARN: ${slug}/config.yaml is empty or not an object — skipping`)
    return null
  }

  const name = parsed.name ? String(parsed.name).trim() : ''
  if (!name) {
    console.warn(`  WARN: ${slug}/config.yaml missing required 'name' field — skipping`)
    return null
  }

  // Description preserves prior frontmatter behaviour: take only the first line
  // so multi-line examples in YAML block scalars don't bleed into the registry.
  let description = ''
  if (parsed.description) {
    description = String(parsed.description).split('\n')[0].trim()
  }
  if (!description) {
    console.warn(`  WARN: ${slug}/config.yaml has no description — using slug`)
    description = slug
  }

  const tools = asStringArray(parsed.tools) ?? undefined
  const disallowedTools =
    asStringArray(parsed.disallowedTools ?? parsed.disallowed_tools) ?? undefined

  // Raw visibility from config.yaml — resolveVisibility applies the default
  // policy at the push site (needs the slug + isBuiltin context).
  const visibility =
    typeof parsed.visibility === 'string' ? parsed.visibility.trim() : null

  return { name, description, tools, disallowedTools, visibility }
}

// ---------------------------------------------------------------------------
// Agent scanning (folder-per-agent)
// ---------------------------------------------------------------------------

/**
 * Scan prompts/agents/ for folder-per-agent workspaces. Returns one entry per
 * subdirectory whose AGENTS.md and config.yaml are both present and valid.
 *
 * Skips:
 *   - hidden directories (e.g. .legacy/)
 *   - non-directory entries (e.g. stray .md files left over from migration)
 *   - directories missing AGENTS.md or config.yaml
 *   - directories whose config.yaml lacks required fields or is malformed
 *
 * Sorted alphabetically by slug for deterministic output.
 */
function scanAgents() {
  if (!existsSync(AGENTS_DIR)) {
    console.error(`ERROR: agents directory not found: ${AGENTS_DIR}`)
    process.exit(1)
  }

  let entries
  try {
    entries = readdirSync(AGENTS_DIR, { withFileTypes: true })
  } catch (err) {
    console.error(`ERROR: failed to read ${AGENTS_DIR}: ${err.message}`)
    process.exit(1)
  }

  /** @type {Array<{slug: string, name: string, description: string, tools?: string[], disallowedTools?: string[]}>} */
  const out = []
  let scannedDirs = 0
  let skipped = 0

  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    if (entry.name.startsWith('.')) continue // skip .legacy and any other dotted dirs

    scannedDirs++
    const slug = entry.name
    const dir = join(AGENTS_DIR, slug)
    const agentsPath = join(dir, 'AGENTS.md')
    const configPath = join(dir, 'config.yaml')

    if (!existsSync(agentsPath)) {
      console.warn(`  WARN: ${slug}/ missing AGENTS.md — skipping`)
      skipped++
      continue
    }
    if (!existsSync(configPath)) {
      console.warn(`  WARN: ${slug}/ missing config.yaml — skipping`)
      skipped++
      continue
    }

    const cfg = parseAgentConfig(configPath, slug)
    if (!cfg) {
      skipped++
      continue
    }

    out.push({
      slug,
      name: cfg.name,
      description: cfg.description,
      tools: cfg.tools,
      disallowedTools: cfg.disallowedTools,
      // Everything under prompts/agents/ is the built-in layer by definition.
      visibility: resolveVisibility(slug, cfg.visibility, { isBuiltin: true }),
    })
  }

  out.sort((a, b) => a.slug.localeCompare(b.slug))
  console.log(
    `Scanned ${scannedDirs} agent folders, generated ${out.length} entries (${skipped} skipped)`,
  )
  return out
}

// ---------------------------------------------------------------------------
// Code generation (output template preserved from flat-frontmatter scanner)
// ---------------------------------------------------------------------------

function escapeString(s) {
  return s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
}

function generateOutput(agents) {
  const now = new Date().toISOString()

  const agentLines = agents.map((a) => {
    const fields = [
      `slug: '${escapeString(a.slug)}'`,
      `name: '${escapeString(a.name)}'`,
      `description: '${escapeString(a.description)}'`,
      `visibility: '${escapeString(a.visibility)}'`,
    ]
    if (a.tools) {
      fields.push(`tools: [${a.tools.map((t) => `'${escapeString(t)}'`).join(', ')}]`)
    }
    if (a.disallowedTools) {
      fields.push(
        `disallowedTools: [${a.disallowedTools.map((t) => `'${escapeString(t)}'`).join(', ')}]`,
      )
    }
    return `  { ${fields.join(', ')} },`
  })

  return `// AUTO-GENERATED — DO NOT EDIT
// Generated by: scripts/generate-agent-registry.mjs
// Source: prompts/agents/<slug>/config.yaml (folder-per-agent layout, IMPL-008)
// Generated at: ${now}
//
// To regenerate: node scripts/generate-agent-registry.mjs

export interface AgentRegistryEntry {
  slug: string
  name: string
  description: string
  /** Resolved chat-picker/subagent visibility (sidecar resolveVisibility policy). */
  visibility: 'chat' | 'subagent' | 'both'
  tools?: string[]
  disallowedTools?: string[]
}

export const AGENT_REGISTRY: readonly AgentRegistryEntry[] = [
${agentLines.join('\n')}
] as const
`
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function main() {
  const isCheck = process.argv.includes('--check')

  console.log('Scanning prompts/agents/<slug>/config.yaml...')
  const agents = scanAgents()
  const output = generateOutput(agents)

  if (isCheck) {
    if (!existsSync(OUTPUT_FILE)) {
      console.error('ERROR: generated-agent-registry.ts does not exist. Run without --check to generate.')
      process.exit(1)
    }
    const existing = readFileSync(OUTPUT_FILE, 'utf-8')
    // Compare ignoring the "Generated at:" timestamp line
    if (normalizeGeneratedAt(existing) !== normalizeGeneratedAt(output)) {
      console.error('ERROR: generated-agent-registry.ts is stale. Run: node scripts/generate-agent-registry.mjs')
      process.exit(1)
    }
    console.log('OK: generated-agent-registry.ts is up to date')
    return
  }

  // Ensure output directory exists
  if (!existsSync(OUTPUT_DIR)) {
    mkdirSync(OUTPUT_DIR, { recursive: true })
  }

  if (existsSync(OUTPUT_FILE)) {
    const existing = readFileSync(OUTPUT_FILE, 'utf-8')
    if (normalizeGeneratedAt(existing) === normalizeGeneratedAt(output)) {
      console.log(`Unchanged: ${OUTPUT_FILE}`)
      return
    }
  }

  writeFileSync(OUTPUT_FILE, output)
  console.log(`Written: ${OUTPUT_FILE}`)
}

main()
