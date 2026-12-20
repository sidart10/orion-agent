#!/usr/bin/env node
// Skill & Command Registry Generator
//
// Scans prompts/skills/*/SKILL.md and, when the directory exists,
// prompts/commands/**/*.md for YAML frontmatter and generates
// src/lib/slash-commands/generated-registry.ts
//
// Usage:
//   node scripts/generate-skill-registry.mjs          # Generate
//   node scripts/generate-skill-registry.mjs --check   # Verify freshness (CI)

import { readdirSync, readFileSync, writeFileSync, existsSync, statSync } from 'fs'
import { join, resolve, dirname, relative, basename } from 'path'
import { fileURLToPath } from 'url'
import { parse as parseYaml } from 'yaml'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')
const SKILLS_DIR = join(ROOT, 'prompts', 'skills')
const COMMANDS_DIR = join(ROOT, 'prompts', 'commands')
const OUTPUT_FILE = join(ROOT, 'src', 'lib', 'slash-commands', 'generated-registry.ts')

function normalizeGeneratedAt(source) {
  return source.replace(/Generated at: .*/, 'Generated at: <timestamp>')
}

// ---------------------------------------------------------------------------
// Frontmatter parsing
// ---------------------------------------------------------------------------

/**
 * @param {string} content - SKILL.md file content
 * @param {string} dirName - skill directory name
 * @returns {object|null} parsed frontmatter or null
 */
function parseFrontmatter(content, dirName) {
  const match = content.match(/^---\n([\s\S]*?)\n---/)
  if (!match) return null

  try {
    const parsed = parseYaml(match[1])
    if (!parsed || typeof parsed !== 'object') return null

    const name = String(parsed.name ?? dirName)
    let description = parsed.description
      ? String(parsed.description).split('\n')[0].trim()
      : ''

    if (!description) {
      console.warn(`  WARN: ${dirName}/SKILL.md has no description — using directory name`)
      description = dirName
    }

    const commandName = parsed.commandName ?? parsed['command-name']
    const priority = typeof parsed.priority === 'number' && isFinite(parsed.priority)
      ? parsed.priority
      : undefined

    return {
      name,
      description,
      trigger: parsed.trigger ? String(parsed.trigger) : undefined,
      commandName: commandName ? String(commandName) : undefined,
      category: parsed.category ? String(parsed.category) : undefined,
      hidden: parsed.hidden === true,
      priority,
      execution: parsed.execution === 'local' ? 'local' : undefined,
      // Phase 1: Enriched frontmatter fields
      argumentHint: parsed['argument-hint'] ? String(parsed['argument-hint']) : undefined,
      whenToUse: parsed['when_to_use'] || parsed.when_to_use
        ? String(parsed['when_to_use'] || parsed.when_to_use) : undefined,
      allowedTools: Array.isArray(parsed['allowed-tools'])
        ? parsed['allowed-tools'].map(String) : undefined,
      userInvocable: parsed['user-invocable'] === false ? false : undefined,
      disableModelInvocation: parsed['disable-model-invocation'] === true ? true : undefined,
      model: parsed.model ? String(parsed.model) : undefined,
      version: parsed.version ? String(parsed.version) : undefined,
    }
  } catch {
    console.warn(`  WARN: ${dirName}/SKILL.md has malformed YAML — skipping`)
    return null
  }
}

// ---------------------------------------------------------------------------
// Skill scanning
// ---------------------------------------------------------------------------

function scanSkills() {
  const dirs = readdirSync(SKILLS_DIR, { withFileTypes: true })
    .filter(d => d.isDirectory())
    .map(d => d.name)
    .sort()

  /** @type {Array<object>} */
  const entries = []
  let skippedCount = 0

  for (const dir of dirs) {
    const filePath = join(SKILLS_DIR, dir, 'SKILL.md')
    if (!existsSync(filePath)) continue

    const content = readFileSync(filePath, 'utf-8')
    const fm = parseFrontmatter(content, dir)

    if (!fm) {
      console.warn(`  WARN: ${dir}/SKILL.md — no valid frontmatter, skipping`)
      skippedCount++
      continue
    }

    if (fm.hidden) {
      console.warn(`  INFO: ${dir}/SKILL.md — hidden, skipping`)
      skippedCount++
      continue
    }

    const commandName = fm.commandName || fm.name || dir
    const skillName = dir  // Always the directory name
    const priority = fm.priority ?? 500
    const dbCategory = fm.category || 'workflow'

    const entry = {
      name: `/${commandName}`,
      description: fm.description,
      category: 'skill',
      source: 'skill',
      dbCategory,
      priority,
    }

    // Set skillName only when command name differs from directory name
    if (commandName !== skillName) {
      entry.skillName = skillName
    }

    // Set localExecution for PARA skills
    if (fm.execution === 'local') {
      entry.localExecution = true
    }

    // Phase 1: Enriched frontmatter fields
    if (fm.argumentHint) entry.argumentHint = fm.argumentHint
    if (fm.whenToUse) entry.whenToUse = fm.whenToUse
    if (fm.allowedTools) entry.allowedTools = fm.allowedTools
    if (fm.userInvocable === false) entry.userInvocable = false
    if (fm.disableModelInvocation === true) entry.disableModelInvocation = true
    if (fm.model) entry.model = fm.model
    if (fm.version) entry.version = fm.version

    // Phase 2: Build-time enabled always true (runtime filtering via manifest)
    entry.enabled = true

    entries.push(entry)
  }

  // Sort by priority (ascending), then alphabetically by name
  entries.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority
    return a.name.localeCompare(b.name)
  })

  console.log(`Scanned ${dirs.length} skill directories, generated ${entries.length} entries (${skippedCount} skipped)`)

  return entries
}

// ---------------------------------------------------------------------------
// Command scanning (prompts/commands/**/*.md — recursive)
// ---------------------------------------------------------------------------

/**
 * Recursively collect all .md files under a directory.
 * @param {string} dir
 * @returns {string[]} absolute file paths
 */
function collectMarkdownFiles(dir) {
  const results = []
  if (!existsSync(dir)) return results

  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name)
    if (entry.isDirectory()) {
      results.push(...collectMarkdownFiles(fullPath))
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      results.push(fullPath)
    }
  }
  return results
}

function scanCommands() {
  if (!existsSync(COMMANDS_DIR)) {
    console.log('No prompts/commands/ directory — skipping command scan')
    return []
  }

  const mdFiles = collectMarkdownFiles(COMMANDS_DIR).sort()

  /** @type {Array<object>} */
  const entries = []
  let skippedCount = 0

  for (const filePath of mdFiles) {
    const relPath = relative(COMMANDS_DIR, filePath)
    const fileBase = basename(filePath, '.md')
    const content = readFileSync(filePath, 'utf-8')
    const fm = parseFrontmatter(content, fileBase)

    if (!fm) {
      console.warn(`  WARN: commands/${relPath} — no valid frontmatter, skipping`)
      skippedCount++
      continue
    }

    if (fm.hidden) {
      console.warn(`  INFO: commands/${relPath} — hidden, skipping`)
      skippedCount++
      continue
    }

    // Auto-derive command name from folder path
    // e.g., 'workflow/session/start.md' → 'workflow:session:start'
    const pathDerivedName = relPath.replace(/\.md$/, '').split(/[\\/]/).join(':')
    const commandName = fm.commandName || pathDerivedName
    const priority = fm.priority ?? 500
    const dbCategory = fm.category || 'workflow'

    const entry = {
      name: `/${commandName}`,
      description: fm.description,
      category: 'command',
      source: 'command',
      dbCategory,
      priority,
    }

    // Enriched frontmatter fields (same as skills)
    if (fm.argumentHint) entry.argumentHint = fm.argumentHint
    if (fm.whenToUse) entry.whenToUse = fm.whenToUse
    if (fm.allowedTools) entry.allowedTools = fm.allowedTools
    if (fm.userInvocable === false) entry.userInvocable = false
    if (fm.disableModelInvocation === true) entry.disableModelInvocation = true
    if (fm.model) entry.model = fm.model
    if (fm.version) entry.version = fm.version

    entry.enabled = true
    entries.push(entry)
  }

  // Sort by priority (ascending), then alphabetically by name
  entries.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority
    return a.name.localeCompare(b.name)
  })

  console.log(`Scanned ${mdFiles.length} command files, generated ${entries.length} entries (${skippedCount} skipped)`)

  return entries
}

// ---------------------------------------------------------------------------
// Code generation
// ---------------------------------------------------------------------------

function escapeString(s) {
  return s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
}

/**
 * Format an array of registry entries into TypeScript source lines.
 * Shared by skills and commands — the caller sets category/source.
 */
function formatEntryLines(entries) {
  return entries.map(s => {
    const fields = [
      `name: '${escapeString(s.name)}'`,
      `description: '${escapeString(s.description)}'`,
      `category: '${s.category}'`,
      `source: '${s.source}'`,
      `dbCategory: '${escapeString(s.dbCategory)}'`,
      `priority: ${s.priority}`,
    ]
    if (s.skillName) {
      fields.push(`skillName: '${escapeString(s.skillName)}'`)
    }
    if (s.localExecution) {
      fields.push(`localExecution: true`)
    }
    if (s.argumentHint) {
      fields.push(`argumentHint: '${escapeString(s.argumentHint)}'`)
    }
    if (s.whenToUse) {
      fields.push(`whenToUse: '${escapeString(s.whenToUse)}'`)
    }
    if (s.allowedTools) {
      fields.push(`allowedTools: [${s.allowedTools.map(t => `'${escapeString(t)}'`).join(', ')}]`)
    }
    if (s.userInvocable === false) {
      fields.push(`userInvocable: false`)
    }
    if (s.disableModelInvocation === true) {
      fields.push(`disableModelInvocation: true`)
    }
    if (s.model) {
      fields.push(`model: '${escapeString(s.model)}'`)
    }
    if (s.version) {
      fields.push(`version: '${escapeString(s.version)}'`)
    }
    if (s.enabled === true) {
      fields.push(`enabled: true`)
    }
    return `  { ${fields.join(', ')} },`
  })
}

function generateOutput(skills, commands) {
  const now = new Date().toISOString()

  const builtinBlock = `// Built-in commands (not auto-discovered — hardcoded)
const BUILTIN_COMMANDS: SkillRegistryEntry[] = [
  { name: '/clear', description: 'Clear conversation', category: 'command', source: 'builtin', dbCategory: 'conversation', priority: 10 },
  { name: '/compact', description: 'Summarize and continue', category: 'command', source: 'builtin', dbCategory: 'conversation', priority: 20 },
  { name: '/terminal', description: 'Open interactive terminal', category: 'command', source: 'builtin', dbCategory: 'conversation', priority: 10, userInvocable: true, disableModelInvocation: true, localExecution: true },
]`

  const skillLines = formatEntryLines(skills)
  const commandLines = formatEntryLines(commands)

  return `// AUTO-GENERATED — DO NOT EDIT
// Generated by: scripts/generate-skill-registry.mjs
// Source: prompts/skills/<slug>/SKILL.md frontmatter (prompts/commands/**/*.md when that directory exists)
// Generated at: ${now}
//
// To regenerate: node scripts/generate-skill-registry.mjs

import type { CommandCategory } from '@/types/commands'

export interface SkillRegistryEntry {
  name: string
  description: string
  category: 'command' | 'skill'
  source: 'builtin' | 'skill' | 'command'
  dbCategory: CommandCategory
  priority: number
  skillName?: string
  /** Whether this skill executes locally (PARA skills) vs SDK passthrough */
  localExecution?: boolean
  /** Placeholder hint for autocomplete (e.g. "<query>") */
  argumentHint?: string
  /** Description of when to use this skill */
  whenToUse?: string
  /** Restricted tool list for this skill */
  allowedTools?: string[]
  /** Whether the user can invoke this skill directly (false = model-only) */
  userInvocable?: boolean
  /** Whether model invocation is disabled (true = user-only) */
  disableModelInvocation?: boolean
  /** Model override for this skill */
  model?: string
  /** Semantic version of the skill */
  version?: string
  /** Whether this skill is enabled (build-time: always true; runtime: filtered by manifest) */
  enabled?: boolean
}

${builtinBlock}

// Auto-discovered skills from prompts/skills/*/SKILL.md
const DISCOVERED_SKILLS: SkillRegistryEntry[] = [
${skillLines.join('\n')}
]

// Auto-discovered commands from prompts/commands/**/*.md
const DISCOVERED_COMMANDS: SkillRegistryEntry[] = [
${commandLines.join('\n')}
]

export const COMMAND_REGISTRY: readonly SkillRegistryEntry[] = [
  ...BUILTIN_COMMANDS,
  ...DISCOVERED_SKILLS,
  ...DISCOVERED_COMMANDS,
] as const
`
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function main() {
  const isCheck = process.argv.includes('--check')

  console.log('Scanning prompts/skills/*/SKILL.md...')
  const skills = scanSkills()
  console.log('Scanning prompts/commands/**/*.md...')
  const commands = scanCommands()
  const output = generateOutput(skills, commands)

  if (isCheck) {
    if (!existsSync(OUTPUT_FILE)) {
      console.error('ERROR: generated-registry.ts does not exist. Run without --check to generate.')
      process.exit(1)
    }
    const existing = readFileSync(OUTPUT_FILE, 'utf-8')
    // Compare ignoring the "Generated at:" timestamp line
    if (normalizeGeneratedAt(existing) !== normalizeGeneratedAt(output)) {
      console.error('ERROR: generated-registry.ts is stale. Run: node scripts/generate-skill-registry.mjs')
      process.exit(1)
    }
    console.log('OK: generated-registry.ts is up to date')
    return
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
