#!/usr/bin/env node
/**
 * generate-hooks-catalog.mjs — build-time catalog of Orion's runtime hooks
 * for the Studio Hooks tab.
 *
 * Same architecture decision as generate-tools-catalog.mjs (LOCKED by Sid
 * 2026-06-09): the hooks live in `prompts/settings.json` (bundled, read-only,
 * loaded by `loadHooksConfig` in src-tauri/sidecar/engine/pi-hook-adapter.mjs)
 * and the hook scripts in
 * `src-tauri/sidecar/hooks/` — neither is reachable from the browser, and
 * they only change with an app build, so a build-time generated catalog is
 * the correct source for the frontend (browser-safe, synchronous, no Rust).
 *
 * Output: src/lib/generated/hooks-catalog.json
 *   { _meta, events: [{ event, label, groups: [{ matcher, hooks: [...] }] }] }
 *
 * Each hook carries: id (stable `event:group:index`), slug (from the script
 * filename), curated name/description (HOOK_COPY below — settings.json has
 * no description field), command, timeout, scriptFile, and the script SOURCE
 * (for the workspace Raw view).
 *
 * Usage:
 *   node scripts/generate-hooks-catalog.mjs           # Write the catalog
 *   node scripts/generate-hooks-catalog.mjs --check   # Verify freshness (CI)
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SETTINGS_FILE = join(ROOT, 'prompts', 'settings.json')
const HOOKS_DIR = join(ROOT, 'src-tauri', 'sidecar', 'hooks')
const OUTPUT_DIR = join(ROOT, 'src', 'lib', 'generated')
const OUTPUT_FILE = join(OUTPUT_DIR, 'hooks-catalog.json')

// ---------------------------------------------------------------------------
// Event humanization (order = render order)
// ---------------------------------------------------------------------------

const EVENT_LABELS = {
  UserPromptSubmit: 'When you submit a prompt',
  PreToolUse: 'Before a tool runs',
  PostToolUse: 'After a tool runs',
  PostToolUseFailure: 'A tool fails',
  Stop: 'Orion finishes responding',
  SubagentStop: 'A subagent finishes',
  SessionStart: 'Session starts',
  SessionEnd: 'Session ends',
  PreCompact: 'Before context compaction',
  Notification: 'Orion sends a notification',
}

const EVENT_ORDER = Object.keys(EVENT_LABELS)

// ---------------------------------------------------------------------------
// Curated copy (settings.json carries no descriptions). A hook whose slug has
// no entry here gets its slug as the name and "Runs on <event label>" as the
// description — see harvest().
// ---------------------------------------------------------------------------

const HOOK_COPY = {
  'para-context': {
    name: 'Add project context',
    description: 'Adds current project context to the prompt',
    detail:
      "Before Orion reads your prompt, this hook pulls in the active PARA project's notes, task metadata, and recent decisions — so the agent always knows where you are and what you care about.",
  },
  'morning-trigger': {
    name: 'Morning briefing trigger',
    description: 'Catches "good morning" → runs the briefing flow',
    detail:
      'Watches your prompt for morning greetings and kicks off the daily briefing flow when it sees one.',
  },
  'automation-intent': {
    name: 'Automation intent detector',
    description: 'Catches "every Thursday" → offers to schedule it',
    detail:
      'Detects recurring-task language in your prompt ("every Thursday", "each morning") and offers to set up an automation instead of doing the task once.',
  },
  'initiative-intent': {
    name: 'Initiative intent detector',
    description: 'Catches intent that should become a project',
    detail:
      'Spots when a request is really the start of a larger initiative and suggests capturing it as a PARA project.',
  },
  'para-system-guard': {
    name: 'PARA structure guard',
    description: 'Protects PARA structure from writes',
    detail:
      'Blocks writes that would corrupt the PARA vault structure (category folders, _meta.yaml invariants) before the tool runs.',
  },
  'para-cli-redirect': {
    name: 'PARA CLI redirect',
    description: 'Routes shell commands to the para CLI',
    detail:
      'Intercepts shell commands that should go through the `orion para` CLI and redirects them so PARA state stays consistent.',
  },
  'todo-reminder': {
    name: 'Todo staleness reminder',
    description: 'Nudges if the todo list looks stale',
    detail:
      'After TodoWrite runs, checks whether the task list looks out of date and nudges the agent to refresh it.',
  },
  'inbox-confirmer': {
    name: 'Inbox capture confirmer',
    description: 'Confirms when items landed in Inbox',
    detail:
      'After an edit or write that captures something into the Inbox, confirms the capture so you know it landed.',
  },
  'para-metadata-validator': {
    name: 'Metadata validator',
    description: 'Checks _meta.yaml after edits',
    detail:
      'Validates _meta.yaml files after the agent edits them, catching malformed metadata before it breaks PARA indexing.',
  },
  'failure-evaluator': {
    name: 'Failure evaluator',
    description: 'Decides if a tool failure is worth surfacing',
    detail:
      'When a tool fails, evaluates whether the failure matters enough to surface to you or is safely recoverable noise.',
  },
  'capture-evaluator': {
    name: 'Capture evaluator',
    description: 'Decides what to save from the session',
    detail:
      'When Orion finishes responding, evaluates the session for decisions, contacts, and notes worth capturing into the vault.',
  },
  'next-step': {
    name: 'Next-step suggester',
    description: 'Suggests a follow-up action',
    detail:
      'After Orion finishes responding, suggests the natural next step so momentum is never lost.',
  },
  'session-briefing': {
    name: 'Session briefing',
    description: 'Loads project context when a session starts',
    detail:
      'On session start, loads the active project context so the first response already knows the terrain.',
  },
  'output-style': {
    name: 'Output style applier',
    description: 'Applies your chosen output style',
    detail:
      'On session start, applies your configured output style so responses match your preferences from the first message.',
  },
  'session-closer': {
    name: 'Session closer',
    description: 'Summarises and files the session log',
    detail:
      'On session end, writes a session summary into the vault session logs so past work stays findable.',
  },
}

// ---------------------------------------------------------------------------
// Harvest
// ---------------------------------------------------------------------------

function slugFromCommand(command) {
  // e.g. node "$ORION_SIDECAR_DIR/hooks/para-context-hook.mjs" → para-context
  const m = /hooks\/([\w.-]+?)(?:-hook)?\.mjs/.exec(command)
  return m ? { slug: m[1], file: /hooks\/([\w.-]+\.mjs)/.exec(command)[1] } : null
}

function readScriptSource(file) {
  try {
    return readFileSync(join(HOOKS_DIR, file), 'utf-8')
  } catch {
    return null
  }
}

function harvest() {
  const settings = JSON.parse(readFileSync(SETTINGS_FILE, 'utf-8'))
  const hooksConfig = settings.hooks || {}

  // Known events first (EVENT_ORDER), then any unknown events appended so a
  // future settings.json addition can never silently vanish from the catalog.
  const presentEvents = Object.keys(hooksConfig)
  const ordered = [
    ...EVENT_ORDER.filter((e) => presentEvents.includes(e)),
    ...presentEvents.filter((e) => !EVENT_ORDER.includes(e)),
  ]

  const events = []
  let totalHooks = 0

  for (const event of ordered) {
    const groups = []
    const matcherGroups = hooksConfig[event] || []
    matcherGroups.forEach((group, groupIdx) => {
      const hooks = []
      ;(group.hooks || []).forEach((h, hookIdx) => {
        const parsed = h.command ? slugFromCommand(h.command) : null
        const slug = parsed?.slug ?? `${event.toLowerCase()}-${groupIdx}-${hookIdx}`
        const copy = HOOK_COPY[slug] || {}
        hooks.push({
          id: `${event}:${groupIdx}:${hookIdx}`,
          slug,
          name: copy.name || slug,
          description: copy.description || `Runs on ${EVENT_LABELS[event] || event}`,
          detail: copy.detail || null,
          type: h.type || 'command',
          command: h.command || null,
          timeout: h.timeout ?? null,
          scriptFile: parsed?.file ?? null,
          source: parsed?.file ? readScriptSource(parsed.file) : null,
          registrationKey: `hooks.${event}[${groupIdx}].hooks[${hookIdx}]`,
        })
        totalHooks += 1
      })
      groups.push({ matcher: group.matcher ?? null, hooks })
    })
    events.push({ event, label: EVENT_LABELS[event] || event, groups })
  }

  // Events in EVENT_LABELS with NO hooks in settings.json (the Studio Hooks
  // tab lists them under "Unwired events").
  const unwired = EVENT_ORDER.filter((e) => !presentEvents.includes(e)).map(
    (e) => ({ event: e, label: EVENT_LABELS[e] }),
  )

  return { events, unwired, totalHooks }
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

function buildCatalog({ events, unwired, totalHooks }) {
  return {
    _meta: {
      generator: 'scripts/generate-hooks-catalog.mjs',
      doNotEdit: true,
      description:
        'Generated catalog of the Orion runtime hooks (prompts/settings.json + sidecar hook scripts). Regenerate with `npm run generate:hooks`.',
      sources: {
        config: 'prompts/settings.json (hooks)',
        scripts: 'src-tauri/sidecar/hooks/*.mjs',
        copy: 'curated in this generator (v3 studio-hooks mockup language)',
      },
      totals: { hooks: totalHooks, events: events.length },
    },
    events,
    unwired,
  }
}

function serialize(catalog) {
  return JSON.stringify(catalog, null, 2) + '\n'
}

function main() {
  const checkMode = process.argv.includes('--check')

  const harvested = harvest()
  console.log(
    `Harvested ${harvested.totalHooks} hooks across ${harvested.events.length} events (${harvested.unwired.length} known events unwired).`,
  )
  const output = serialize(buildCatalog(harvested))

  if (checkMode) {
    if (!existsSync(OUTPUT_FILE)) {
      console.error('ERROR: hooks-catalog.json is missing — run `npm run generate:hooks`')
      process.exit(1)
    }
    const current = readFileSync(OUTPUT_FILE, 'utf-8')
    if (current !== output) {
      console.error('ERROR: hooks-catalog.json is STALE — run `npm run generate:hooks`')
      process.exit(1)
    }
    console.log('hooks-catalog.json is up to date.')
    return
  }

  if (!existsSync(OUTPUT_DIR)) mkdirSync(OUTPUT_DIR, { recursive: true })
  writeFileSync(OUTPUT_FILE, output, 'utf-8')
  console.log(`Wrote ${OUTPUT_FILE}`)
}

try {
  main()
} catch (err) {
  console.error(`ERROR: ${err.stack || err.message}`)
  process.exit(1)
}
