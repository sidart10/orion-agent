#!/usr/bin/env node

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse as parseYaml } from 'yaml'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const PROMPTS_DIR = join(ROOT, 'prompts')
const SKILLS_DIR = join(PROMPTS_DIR, 'skills')
const AGENTS_DIR = join(PROMPTS_DIR, 'agents')

const INTERNAL_SKILLS = new Set([
  'canvas-bridge',
  'canvas-patterns',
  'media-generation',
  'vault-index-maintenance',
])
const RETIRED_SKILLS = new Set(['social-publish'])
const STALE_HELP_ARTIFACTS = [
  'prompts/skills/orion-help/command.json',
  'prompts/skills/orion-help/index',
  'prompts/skills/orion-help/scripts/analyze_orion.py',
]

const BANNED_PROMPT_PATTERNS = [
  { pattern: /\bOrionAgent\b/g, reason: 'internal product codename' },
  { pattern: /\b(?:set_content|get_state)\b/g, reason: 'removed canvas action' },
  {
    pattern: /\b(?:render_widget|WidgetSpec|canvas-widget-builder|widget-composer|json-render)\b/gi,
    reason: 'retired schema-driven Canvas renderer',
  },
  { pattern: /\bteam_msg\b/g, reason: 'removed agent-facing tool' },
  {
    pattern: /\b\d+[ -]components?\b/gi,
    reason: 'hard-coded component counts drift from the generated catalog',
  },
  { pattern: /\bViv owns\b/gi, reason: 'reference to an unshipped agent' },
  {
    pattern: /\b(?:orion-social|social-publish)\b/gi,
    reason: 'retired/unavailable social publishing surface',
  },
  { pattern: /\/generate-(?:synthesis-)?deck\b/g, reason: 'removed slash command' },
]

const POSITIVE_SILENT_WRITE_PATTERNS = [
  /\bstore silently\b/gi,
  /captures? (?:it|them) silently/gi,
  /stores? (?:it|them) silently/gi,
  /stores? them without asking/gi,
  /(?:tasks|decisions|contacts|preferences).{0,60}happen silently/gi,
  /\*\*Silent capture\*\*/g,
]

const AGENT_MODEL_PATTERN =
  /\b(?:claude-(?:sonnet|opus|haiku)-[\w.-]+|gemini-[\w.-]+|gpt-[\w.-]+|grok[\w.-]*|deepseek[\w.-]*)\b/gi

function walk(path) {
  if (!existsSync(path)) return []
  const stat = statSync(path)
  if (stat.isFile()) return [path]
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith('.')) return []
    return walk(join(path, entry.name))
  })
}

function parseFrontmatter(path) {
  const content = readFileSync(path, 'utf8')
  const match = content.match(/^---\n([\s\S]*?)\n---/)
  if (!match) return null
  const parsed = parseYaml(match[1])
  return parsed && typeof parsed === 'object' ? parsed : null
}

function lineNumber(content, index) {
  return content.slice(0, index).split('\n').length
}

const violations = []
function report(path, message, line) {
  const rel = relative(ROOT, path)
  violations.push(`${rel}${line ? `:${line}` : ''} — ${message}`)
}

const skillNames = new Set(
  readdirSync(SKILLS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => entry.name),
)

for (const retired of RETIRED_SKILLS) {
  const path = join(SKILLS_DIR, retired)
  if (existsSync(path)) report(path, 'retired/unavailable skill must not ship')
}

for (const skill of INTERNAL_SKILLS) {
  const path = join(SKILLS_DIR, skill, 'SKILL.md')
  if (!existsSync(path)) {
    report(path, 'required internal skill is missing')
    continue
  }
  const frontmatter = parseFrontmatter(path)
  if (!frontmatter || frontmatter['user-invocable'] !== false) {
    report(path, 'internal/router skill must declare user-invocable: false')
  }
}

for (const artifact of STALE_HELP_ARTIFACTS) {
  const path = join(ROOT, artifact)
  if (existsSync(path)) report(path, 'stale duplicate help index must not ship')
}

for (const entry of readdirSync(AGENTS_DIR, { withFileTypes: true })) {
  if (!entry.isDirectory() || entry.name.startsWith('.')) continue
  const configPath = join(AGENTS_DIR, entry.name, 'config.yaml')
  const bodyPath = join(AGENTS_DIR, entry.name, 'AGENTS.md')
  if (!existsSync(configPath) || !existsSync(bodyPath)) {
    report(join(AGENTS_DIR, entry.name), 'agent requires config.yaml and AGENTS.md')
    continue
  }

  const configBody = readFileSync(configPath, 'utf8')
  const config = parseYaml(configBody)
  if (config?.type === 'utility' && config?.visibility !== 'subagent') {
    report(configPath, 'utility agents must be subagent-only')
  }

  const tools = Array.isArray(config?.tools)
    ? config.tools.map(String)
    : typeof config?.tools === 'string'
      ? config.tools.split(',').map((tool) => tool.trim())
      : []
  for (const tool of tools) {
    if (!tool.startsWith('skill:')) continue
    const skill = tool.slice('skill:'.length)
    if (!skillNames.has(skill)) report(configPath, `references missing skill:${skill}`)
  }

  for (const match of configBody.matchAll(AGENT_MODEL_PATTERN)) {
    report(
      configPath,
      `hard-coded model/version in agent config: ${match[0]}`,
      lineNumber(configBody, match.index),
    )
  }

  const body = readFileSync(bodyPath, 'utf8')
  for (const match of body.matchAll(AGENT_MODEL_PATTERN)) {
    report(
      bodyPath,
      `hard-coded model/version in agent prompt: ${match[0]}`,
      lineNumber(body, match.index),
    )
  }
}

const promptFiles = [
  ...walk(join(PROMPTS_DIR, 'agents')),
  ...walk(join(PROMPTS_DIR, 'skills')),
  ...walk(join(PROMPTS_DIR, 'system')),
  ...walk(join(PROMPTS_DIR, 'system-reminders')),
].filter((path) => /\.(?:md|yaml|yml|json)$/.test(path))

for (const path of promptFiles) {
  const content = readFileSync(path, 'utf8')
  for (const { pattern, reason } of BANNED_PROMPT_PATTERNS) {
    pattern.lastIndex = 0
    for (const match of content.matchAll(pattern)) {
      report(path, `${reason}: ${match[0]}`, lineNumber(content, match.index))
    }
  }
}

for (const path of walk(join(PROMPTS_DIR, 'system')).filter((file) => file.endsWith('.md'))) {
  const content = readFileSync(path, 'utf8')
  for (const pattern of POSITIVE_SILENT_WRITE_PATTERNS) {
    pattern.lastIndex = 0
    for (const match of content.matchAll(pattern)) {
      report(
        path,
        `durable writes cannot be silently inferred: ${match[0]}`,
        lineNumber(content, match.index),
      )
    }
  }
}

if (violations.length > 0) {
  console.error(`Shipped prompt lint failed with ${violations.length} violation(s):`)
  for (const violation of violations) console.error(`  - ${violation}`)
  process.exit(1)
}

console.log(`Shipped prompt lint passed (${skillNames.size} skills checked).`)
