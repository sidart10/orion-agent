import { describe, expect, it, beforeAll } from 'vitest'
import { execSync } from 'child_process'
import { readFileSync } from 'fs'
import { join } from 'path'
import { assertAliasesMatchRuntime } from '../../../scripts/lib/compat-alias-policy.mjs'

const ROOT = join(import.meta.dirname, '..', '..', '..')
const MANIFEST_FILE = join(ROOT, 'src', 'lib', 'generated', 'cross-engine-tools.json')

type ToolAvailability = {
  claude: boolean
  pi: boolean
  piProxyOnly: boolean
  servers: string[]
  source: string
}

type CrossEngineManifest = {
  _meta: {
    collisions: {
      piCoreMcp: Array<{ name: string, server: string }>
      allowedPiCoreMcp: string[]
    }
  }
  tools: Record<string, ToolAvailability>
}

function runGenerator(args = ''): string {
  return execSync(`node scripts/generate-tools-catalog.mjs${args}`, {
    cwd: ROOT,
    encoding: 'utf-8',
  })
}

function readManifest(): CrossEngineManifest {
  return JSON.parse(readFileSync(MANIFEST_FILE, 'utf-8'))
}

describe('generate-tools-catalog cross-engine manifest', () => {
  beforeAll(() => {
    runGenerator()
  })

  it('classifies the knowledge_search collision as direct Pi, not proxy-only', () => {
    const manifest = readManifest()
    expect(manifest.tools.knowledge_search).toMatchObject({
      piProxyOnly: false,
      source: 'pi-core',
    })
    expect(manifest.tools.knowledge_search.servers).toEqual(['orion', 'pi-core'])
    expect(manifest._meta.collisions.piCoreMcp).toEqual([
      { name: 'knowledge_search', server: 'orion' },
    ])
    expect(manifest._meta.collisions.allowedPiCoreMcp).toEqual([
      'knowledge_search',
    ])
  })

  it('classifies bridged internal tools as OpenAI-Pi proxy-only while preserving non-OpenAI Pi reachability', () => {
    const manifest = readManifest()
    expect(manifest.tools.query_para).toMatchObject({
      piProxyOnly: true,
      source: 'mcp-bridge',
    })
    expect(manifest.tools.query_para.servers).toEqual(['orion'])
  })

  it('OMITS tools that resolve on no engine — presence IS availability', () => {
    const manifest = readManifest()
    // Spec 9 Task 13: the eight former Claude-only built-ins are gone from the
    // manifest entirely, so tool_validation.rs rejects them on lookup miss
    // rather than on a claude/pi flag comparison.
    for (const gone of [
      'BashOutput',
      'ExitPlanMode',
      'KillShell',
      'MultiEdit',
      'NotebookEdit',
      'SlashCommand',
      'WebFetch',
      'WebSearch',
    ]) {
      expect(manifest.tools[gone], gone).toBeUndefined()
    }
    // No entry may carry the retired engine booleans.
    for (const [name, entry] of Object.entries(manifest.tools)) {
      expect(entry, name).not.toHaveProperty('claude')
      expect(entry, name).not.toHaveProperty('pi')
    }
    expect(manifest.tools.mcp).toMatchObject({
      piProxyOnly: false,
      source: 'pi-core',
    })
  })

  it('maps PascalCase compat aliases through the live Pi alias table', () => {
    const manifest = readManifest()
    expect(manifest.tools.Read).toMatchObject({
      piProxyOnly: false,
      source: 'compat-alias',
    })
    expect(manifest.tools.Read.servers).toEqual(['builtin', 'pi-core'])
  })

  it('maps author-facing non-coding aliases to Pi equivalents', () => {
    const manifest = readManifest()
    expect(manifest.tools.AskUserQuestion).toMatchObject({ piProxyOnly: false })
    expect(manifest.tools.Task).toMatchObject({ piProxyOnly: false })
  })

  it('--check verifies both generated artifacts are fresh', () => {
    const result = runGenerator(' --check')
    expect(result).toContain('tools-catalog.json is up to date.')
    expect(result).toContain('cross-engine-tools.json is up to date.')
  })

  it('is deterministic across regeneration', () => {
    const before = readFileSync(MANIFEST_FILE, 'utf-8')
    runGenerator()
    const after = readFileSync(MANIFEST_FILE, 'utf-8')
    expect(after).toBe(before)
  })
})

// ---------------------------------------------------------------------------
// Compat-alias drift guard (Spec 9 Task 13)
// ---------------------------------------------------------------------------

describe('assertAliasesMatchRuntime', () => {
  // The real curated list is COMPAT_ALIAS_TOOLS inside the generator; these
  // inputs model the runtime side (CLAUDE_TO_PI_TOOLS + the harvested Pi tool
  // names) so each drift shape can be exercised independently.
  const REAL_ALIASES = {
    Read: 'read',
    Write: 'write',
    Edit: 'edit',
    Bash: 'bash',
    Glob: 'find',
    Grep: 'grep',
    Agent: 'spawn_subagent',
    Task: 'spawn_subagent',
    AskUserQuestion: 'ask_user_question',
  }
  const REAL_PI_TOOLS = new Set([
    'read', 'write', 'edit', 'grep', 'find', 'ls', 'bash', 'knowledge_search',
    'spawn_subagent', 'agents_list', 'agent_info', 'ask_user_question',
    'TodoWrite', 'switch_model', 'mcp',
  ])

  it('passes on the real runtime shape', () => {
    expect(() => assertAliasesMatchRuntime(REAL_ALIASES, REAL_PI_TOOLS)).not.toThrow()
  })

  it('fails when an alias TARGET is retargeted', () => {
    expect(() =>
      assertAliasesMatchRuntime({ ...REAL_ALIASES, Glob: 'ls' }, REAL_PI_TOOLS),
    ).toThrow(/Glob: catalog says -> find, runtime says -> ls/)
  })

  it('fails when an alias is REMOVED from the runtime map', () => {
    const { Glob: _dropped, ...withoutGlob } = REAL_ALIASES
    expect(() => assertAliasesMatchRuntime(withoutGlob, REAL_PI_TOOLS)).toThrow(
      /Glob: no runtime alias/,
    )
  })

  it('fails when an alias TARGET vanishes from the Pi tool surface', () => {
    // The dependency-bump case: the alias still exists, but pi-coding-agent
    // renamed the tool it points at. Without this the catalog would keep
    // advertising Glob while nothing could invoke it.
    const withoutFind = new Set([...REAL_PI_TOOLS].filter((n) => n !== 'find'))
    expect(() => assertAliasesMatchRuntime(REAL_ALIASES, withoutFind)).toThrow(
      /alias target 'find' no longer exists/,
    )
  })

  it('fails when a NATIVE entry stops being native (TodoWrite)', () => {
    const withoutTodo = new Set([...REAL_PI_TOOLS].filter((n) => n !== 'TodoWrite'))
    expect(() => assertAliasesMatchRuntime(REAL_ALIASES, withoutTodo)).toThrow(
      /TodoWrite: claimed native on Pi/,
    )
  })

  it('fails when the runtime gains an alias the catalog does not advertise', () => {
    expect(() =>
      assertAliasesMatchRuntime({ ...REAL_ALIASES, LS: 'ls' }, REAL_PI_TOOLS),
    ).toThrow(/LS: runtime aliases it to 'ls' but the catalog does not advertise it/)
  })

  it('REFUSES to verify against an empty Pi harvest instead of passing vacuously', () => {
    expect(() => assertAliasesMatchRuntime(REAL_ALIASES, new Set())).toThrow(
      /returned no tools/,
    )
  })
})
