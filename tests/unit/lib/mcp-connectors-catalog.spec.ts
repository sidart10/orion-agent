/**
 * MCP Connectors Catalog — staleness guard (fail-loud) [VAL-A2]
 *
 * Mirrors tests/unit/lib/models-catalog.spec.ts: a fail-loud CI backstop that
 * FAILS if the vendored connector catalog ever drifts out of its canonical
 * shape, and PASSES on the current authored catalog.
 *
 * The catalog (src/lib/generated/mcp-connectors-catalog.json) is browse-time
 * metadata vendored to all users (mirrors the models-catalog.json vendoring
 * pattern). Each entry's `_meta.note` documents the HONESTY CONTRACT: an
 * `endpoint` URL is present ONLY where it literally appears in the research
 * docs; remote (http/sse) connectors whose URL is not transcribed carry
 * `endpoint: null` + `maturity: "needs-endpoint"`. The most important assertion
 * below (the HONESTY INVARIANT) prevents a silently-broken entry: a remote
 * http/sse entry with a null endpoint that is NOT flagged `needs-endpoint`
 * (and is not an embedded-user-key apikey aggregator) is a FAILURE.
 *
 * Fix a failure by re-deriving the catalog from the research docs cited in
 * `_meta.source` — NEVER by weakening this test.
 *
 * @see src/lib/generated/mcp-connectors-catalog.json
 * @see tests/unit/lib/models-catalog.spec.ts (the precedent staleness guard)
 */

import { describe, it, expect } from 'vitest'
import catalog from '@/lib/generated/mcp-connectors-catalog.json'
// Reserved server names — JS mirror. The exported plugin-path set
// (RESERVED_MCP_SERVERS) + 'orion-tools' reconstructs the full
// RESERVED_EXTERNAL_SERVER_NAMES set defined (module-locally, un-exported) in
// src-tauri/sidecar/config/mcp-loader.mjs, which itself mirrors the Rust
// write-side guard RESERVED_MCP_SERVER_NAMES in src-tauri/src/commands/mcp.rs
// (the canonical 7: services, canvas, orion, orion-tools, shadcn, docs,
// claude-code-docs).
import { RESERVED_MCP_SERVERS } from '../../../src-tauri/sidecar/plugins/constants.mjs'

const RESERVED_NAMES = new Set<string>([...(RESERVED_MCP_SERVERS as Set<string>), 'orion-tools'])

interface Connector {
  slug: string
  name: string
  endpoint: string | null
  /** Per-store URL template with a `{shop}` placeholder (Phase 4 templated remotes). */
  endpointTemplate?: string | null
  transport: string
  auth: string
  category: string
  maturity: string
  flags: string[]
  mutating: string | null
  /** Custom header an apikey remote injects its key into (Increment B, e.g. exa). */
  apiKeyHeader?: string | null
  /** Env var an apikey stdio server reads its key from (Increment C, e.g. posteverywhere). */
  apiKeyEnvVar?: string | null
  /** Launch command for a stdio connector. */
  command?: string | null
  /** Slug of a companion skill bundled alongside (Increment D), or null. */
  companionSkill?: string | null
  // (other optional fields: dcr, description, docsUrl, iconUrl, args)
}

const TRANSPORTS = new Set(['http', 'sse', 'stdio'])
const AUTHS = new Set(['oauth', 'apikey', 'none'])
const MATURITIES = new Set(['stable', 'beta', 'needs-endpoint'])
const MUTATINGS = new Set(['publish', 'send', 'pay', null])

const connectors = (catalog as { connectors: Connector[] }).connectors
const meta = (catalog as { _meta?: Record<string, unknown> })._meta

describe('mcp-connectors catalog — _meta provenance (DO-NOT-EDIT header)', () => {
  it('has a _meta block with doNotEdit:true, a non-empty source, and a generatedAt', () => {
    expect(meta, 'catalog is missing its _meta provenance block').toBeTruthy()
    expect(meta!.doNotEdit, '_meta.doNotEdit must be true (vendored, generated file)').toBe(true)
    expect(
      typeof meta!.source === 'string' && (meta!.source as string).length > 0,
      '_meta.source must be a non-empty string citing the research provenance',
    ).toBe(true)
    expect(
      typeof meta!.generatedAt === 'string' && (meta!.generatedAt as string).length > 0,
      '_meta.generatedAt must be a non-empty string',
    ).toBe(true)
  })
})

describe('mcp-connectors catalog — connectors array', () => {
  it('is a non-empty array', () => {
    expect(Array.isArray(connectors), 'connectors must be an array').toBe(true)
    expect(connectors.length, 'connectors must be non-empty').toBeGreaterThan(0)
  })
})

describe('mcp-connectors catalog — per-entry canonical shape (fail-loud)', () => {
  it('every entry has all required fields present', () => {
    const bad: string[] = []
    connectors.forEach((c, i) => {
      const label = `[${i}] slug=${c?.slug ?? '<missing>'}`
      if (typeof c.slug !== 'string' || c.slug.length === 0) bad.push(`${label}: slug must be a non-empty string`)
      if (typeof c.name !== 'string' || c.name.length === 0) bad.push(`${label}: name must be a non-empty string`)
      if (typeof c.transport !== 'string') bad.push(`${label}: transport missing`)
      if (typeof c.auth !== 'string') bad.push(`${label}: auth missing`)
      if (typeof c.category !== 'string' || c.category.length === 0) bad.push(`${label}: category must be a non-empty string`)
      if (typeof c.maturity !== 'string') bad.push(`${label}: maturity missing`)
      if (!Array.isArray(c.flags)) bad.push(`${label}: flags must be an array`)
      // `mutating` is required as a KEY (value may be null).
      if (!('mutating' in c)) bad.push(`${label}: 'mutating' key absent (value may be null)`)
    })
    expect(bad, `\nentries missing required fields:\n  ${bad.join('\n  ')}\n`).toEqual([])
  })

  it('every entry has valid enum values for transport / auth / maturity / mutating', () => {
    const bad: string[] = []
    connectors.forEach((c) => {
      if (!TRANSPORTS.has(c.transport)) bad.push(`${c.slug}: transport='${c.transport}' ∉ {http,sse,stdio}`)
      if (!AUTHS.has(c.auth)) bad.push(`${c.slug}: auth='${c.auth}' ∉ {oauth,apikey,none}`)
      if (!MATURITIES.has(c.maturity)) bad.push(`${c.slug}: maturity='${c.maturity}' ∉ {stable,beta,needs-endpoint}`)
      if (!MUTATINGS.has(c.mutating)) bad.push(`${c.slug}: mutating='${c.mutating}' ∉ {publish,send,pay,null}`)
    })
    expect(bad, `\nentries with out-of-range enum values:\n  ${bad.join('\n  ')}\n`).toEqual([])
  })
})

describe('mcp-connectors catalog — slug uniqueness + reserved-name exclusion', () => {
  it('slugs are unique (no duplicates)', () => {
    const seen = new Map<string, number>()
    const dupes: string[] = []
    for (const c of connectors) {
      const n = (seen.get(c.slug) ?? 0) + 1
      seen.set(c.slug, n)
      if (n === 2) dupes.push(c.slug)
    }
    expect(dupes, `\nduplicate slug(s):\n  ${dupes.join('\n  ')}\n`).toEqual([])
  })

  it('no slug collides with a RESERVED server name', () => {
    const collisions = connectors.map((c) => c.slug).filter((s) => RESERVED_NAMES.has(s))
    expect(
      collisions,
      `\nslug(s) collide with RESERVED_MCP_SERVER_NAMES {${[...RESERVED_NAMES].join(', ')}}:\n  ${collisions.join('\n  ')}\n` +
        `A reserved-name connector would shadow a built-in/trusted server (auto-trust bypass).\n`,
    ).toEqual([])
  })
})

describe('mcp-connectors catalog — HONESTY INVARIANT (no silently-broken entries)', () => {
  // The point of the catalog: never fabricate an endpoint. A remote http/sse
  // entry MUST be wireable OR explicitly flagged unresolved. Every entry must
  // satisfy at least one of:
  //   (a) endpoint is a non-empty string                          (resolved remote)
  //   (b) transport === 'stdio'                                   (command-based, no URL)
  //   (c) maturity === 'needs-endpoint'                           (explicitly flagged unresolved)
  //   (d) auth === 'apikey' AND endpoint is null                 (embedded-user-key aggregator,
  //                                                                e.g. postiz/ayrshare — URL embeds
  //                                                                the per-user key, supplied at Add time)
  // => a remote http/sse entry with a null endpoint that is NOT flagged
  //    needs-endpoint (and is not an apikey aggregator) is a FAILURE.
  it('every entry is wireable, a stdio command, an apikey aggregator, OR flagged needs-endpoint', () => {
    const broken: string[] = []
    for (const c of connectors) {
      const hasEndpoint = typeof c.endpoint === 'string' && c.endpoint.length > 0
      const isStdio = c.transport === 'stdio'
      const isFlaggedUnresolved = c.maturity === 'needs-endpoint'
      const isApiKeyAggregator = c.auth === 'apikey' && c.endpoint === null
      // A per-store templated remote (Phase 4, e.g. shopify-storefront) resolves
      // its URL at Add time from `endpointTemplate`, so a null endpoint is fine.
      const isTemplated =
        typeof c.endpointTemplate === 'string' && c.endpointTemplate.includes('{')
      const ok =
        hasEndpoint || isStdio || isFlaggedUnresolved || isApiKeyAggregator || isTemplated
      if (!ok) {
        broken.push(
          `${c.slug} (transport=${c.transport}, auth=${c.auth}, maturity=${c.maturity}, endpoint=${JSON.stringify(c.endpoint)})`,
        )
      }
    }
    expect(
      broken,
      `\nsilently-broken entr(ies) — remote http/sse with null endpoint, not flagged needs-endpoint, not an apikey aggregator:\n  ${broken.join('\n  ')}\n` +
        `Either transcribe the real endpoint from the research, set maturity:'needs-endpoint', or re-derive the catalog.\n`,
    ).toEqual([])
  })
})

describe('mcp-connectors catalog — endpoints are valid absolute https URLs', () => {
  it('every non-null endpoint parses as an absolute https:// URL', () => {
    const bad: string[] = []
    for (const c of connectors) {
      if (c.endpoint === null) continue
      let parsed: URL | null = null
      try {
        parsed = new URL(c.endpoint)
      } catch {
        bad.push(`${c.slug}: endpoint='${c.endpoint}' is not a parseable absolute URL`)
        continue
      }
      if (parsed.protocol !== 'https:') {
        bad.push(`${c.slug}: endpoint='${c.endpoint}' protocol='${parsed.protocol}' (must be https:)`)
      }
    }
    expect(bad, `\nentries with invalid endpoint URLs:\n  ${bad.join('\n  ')}\n`).toEqual([])
  })
})

describe('mcp-connectors catalog — addable oauth connectors must support anonymous DCR', () => {
  // 2026-06-14 live MCP `initialize` probes (session mcp-connectors): an addable
  // oauth connector MUST present the 401/WWW-Authenticate DCR challenge that
  // Orion's anonymous Add flow drives. The Google `*mcp.googleapis.com/mcp/v1`
  // surfaces return HTTP 200 with NO challenge (404 on both OAuth `.well-known`
  // discovery paths); pipedream returns HTTP 400. They are dcr:false → not
  // addable. Locking this prevents a re-derivation from silently flipping them
  // back to dcr:true (which would re-author a dead Add flow — the exact bug this
  // session fixed). Fix a failure by re-PROBING the endpoint, not by editing
  // this test: keep dcr:false unless the endpoint now issues a real challenge.
  const NON_DCR = ['gmail', 'google-calendar', 'google-drive', 'pipedream']
  it('the live-probed non-DCR oauth endpoints stay dcr:false', () => {
    const bad: string[] = []
    for (const slug of NON_DCR) {
      const c = connectors.find((x) => x.slug === slug) as (Connector & { dcr?: boolean }) | undefined
      if (!c) {
        bad.push(`${slug}: expected in catalog (non-DCR oauth endpoint) but missing`)
        continue
      }
      if (c.dcr === true) {
        bad.push(`${slug}: dcr:true but the endpoint issues no anonymous-DCR challenge (200/400, no WWW-Authenticate — live-probed 2026-06-14)`)
      }
    }
    expect(bad, `\nnon-DCR endpoints wrongly marked dcr:true:\n  ${bad.join('\n  ')}\n`).toEqual([])
  })
})

describe('mcp-connectors catalog — Increment A resolutions (plan PLAN-mcp-cli-finish-properly)', () => {
  // 2026-06-16 live re-probe (matches scripts/data/dcr-probe-results.json):
  //   clickup → HTTP 401 (oauth anonymous-DCR), apify → HTTP 401 (oauth anonymous-DCR),
  //   context7 → HTTP 200 (auth:none). youtube-transcript flipped apikey→none stdio
  //   (npm youtube-transcript-mcp@0.1.5, no key). Lock the probed facts so a future
  //   re-derivation can't silently flip them back to coming-soon. Fix a failure by
  //   re-PROBING, not by editing this test.
  it('clickup + apify stay oauth/dcr:true (anonymous-DCR → one-click)', () => {
    const bad: string[] = []
    for (const slug of ['clickup', 'apify']) {
      const c = connectors.find((x) => x.slug === slug) as (Connector & { dcr?: boolean }) | undefined
      if (!c) { bad.push(`${slug}: expected addable oauth connector but missing`); continue }
      if (c.auth !== 'oauth') bad.push(`${slug}: auth='${c.auth}' (expected oauth)`)
      if (c.dcr !== true) bad.push(`${slug}: dcr=${c.dcr} (expected true — live-probed 401 anonymous-DCR 2026-06-16)`)
    }
    expect(bad, `\nIncrement-A oauth connectors regressed:\n  ${bad.join('\n  ')}\n`).toEqual([])
  })

  it('context7 + youtube-transcript stay auth:none (no key needed → one-click)', () => {
    const bad: string[] = []
    for (const slug of ['context7', 'youtube-transcript']) {
      const c = connectors.find((x) => x.slug === slug)
      if (!c) { bad.push(`${slug}: expected addable no-auth connector but missing`); continue }
      if (c.auth !== 'none') bad.push(`${slug}: auth='${c.auth}' (expected none — verified anonymous 2026-06-16)`)
    }
    expect(bad, `\nIncrement-A no-auth connectors regressed:\n  ${bad.join('\n  ')}\n`).toEqual([])
  })

  it('clockwise + inkwell stay RETIRED (dropped — dead host / no MCP server exists)', () => {
    const present = ['clockwise', 'inkwell'].filter((slug) => connectors.some((c) => c.slug === slug))
    expect(
      present,
      `\nretired connector(s) reappeared in the catalog:\n  ${present.join('\n  ')}\n` +
        `clockwise = product EOL 2026-03-27 (host DNS-fail); inkwell = no runnable MCP server exists.\n`,
    ).toEqual([])
  })

  // Increment B (2026-06-16): exa is the apikey-header gallery vehicle. Lock its
  // shape so a re-derivation can't drop the header (which would silently make it
  // un-addable) or flip its auth.
  it('exa stays apikey with apiKeyHeader:x-api-key + a real endpoint (apikey-header gallery path)', () => {
    const exa = connectors.find((c) => c.slug === 'exa')
    expect(exa, 'exa must be in the catalog').toBeTruthy()
    expect(exa!.auth, 'exa.auth must be apikey (BYO key)').toBe('apikey')
    expect(exa!.apiKeyHeader, 'exa must carry apiKeyHeader for the gallery key path').toBe('x-api-key')
    expect(
      typeof exa!.endpoint === 'string' && exa!.endpoint.length > 0,
      'exa must have a real endpoint',
    ).toBe(true)
  })

  // Increment C (2026-06-16): posteverywhere + autoposting are the apikey-env stdio
  // vehicles. Lock command + env var (verified vs each package README) so a
  // re-derivation can't drop the env var (→ un-addable) or break the invocation.
  it('posteverywhere + autoposting stay stdio apikey with a command + apiKeyEnvVar', () => {
    const expected: Record<string, string> = {
      posteverywhere: 'POSTEVERYWHERE_API_KEY',
      autoposting: 'AUTOPOSTING_API_KEY',
    }
    const bad: string[] = []
    for (const [slug, envVar] of Object.entries(expected)) {
      const c = connectors.find((x) => x.slug === slug)
      if (!c) { bad.push(`${slug}: missing`); continue }
      if (c.transport !== 'stdio') bad.push(`${slug}: transport='${c.transport}' (expected stdio)`)
      if (c.auth !== 'apikey') bad.push(`${slug}: auth='${c.auth}' (expected apikey)`)
      if (c.apiKeyEnvVar !== envVar) bad.push(`${slug}: apiKeyEnvVar='${c.apiKeyEnvVar}' (expected ${envVar})`)
      if (!(typeof c.command === 'string' && c.command.length > 0)) bad.push(`${slug}: missing command`)
    }
    expect(bad, `\nIncrement-C apikey stdio connectors regressed:\n  ${bad.join('\n  ')}\n`).toEqual([])
  })

  // Increment D audit (2026-06-16): every non-null companionSkill must point to a
  // REAL skill. Fabricated values (stripe-ops/github-ops/gitlab-ops/cf-deploy/
  // deploy-ops) were nulled. Locking the allow-set prevents a re-derivation from
  // re-introducing a phantom companion skill (T2 — would make install-on-Add write
  // an empty/missing skill into the user's vault).
  it('every companionSkill is a real, known skill (no fabricated values)', () => {
    const REAL_SKILLS = new Set(['composio', 'shopify-dev', 'shopify-storefront-graphql'])
    const bad = connectors
      .filter((c) => c.companionSkill != null && !REAL_SKILLS.has(c.companionSkill as string))
      .map((c) => `${c.slug} → ${c.companionSkill}`)
    expect(
      bad,
      `\nconnector(s) carry a companionSkill that points to no real bundled content:\n  ${bad.join('\n  ')}\n` +
        `Either vendor the skill (add to REAL_SKILLS + the install allowlist) or null it in the generator.\n`,
    ).toEqual([])
  })
})
