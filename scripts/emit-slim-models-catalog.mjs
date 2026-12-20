#!/usr/bin/env node
// Slim Model Catalog Emitter (bundle-size fix)
//
// Derives src/lib/generated/models-catalog.slim.json from the FULL vendored
// models.dev snapshot (src/lib/generated/models-catalog.json). The full catalog
// is 4.4 MB; `src/lib/models.ts` statically imports the catalog and models.ts
// is in the chat-chrome startup chunk (via chatSettingsStore), so bundling the
// full dump ships+parses 4.4 MB of JSON at app launch. The slim file carries
// ONLY the models Orion actually resolves through the catalog path:
//
//   1. Every OFFERED Pi id ('provider/model') in chatSettingsStore.MODEL_REGISTRY
//      — extracted with the same tolerant regex scripts/check-offered-models.mjs
//      already uses (fail-loud when it matches zero ids, so a store refactor
//      can never silently produce an empty slim catalog).
//   2. A small pinned set of test-fixture ids (tests/unit/lib/models.spec.ts
//      exercises non-offered catalog entries as modality fixtures).
//
// Deliberately NOT included:
//   - bare 'claude-*' ids — the Claude SDK route resolves from Orion routing
//     constants in models.ts, never the catalog.
//   - MODEL_OVERRIDES ids (openai-codex/*, xai/grok-4, ...) — overrides are
//     consulted BEFORE the catalog, so the catalog entry (which mostly doesn't
//     exist anyway) is never read for them.
//   - everything else models.dev publishes — a slim-catalog miss falls through
//     to getModelInfo's existing DEFAULT path, exactly as a full-catalog miss
//     does today. The TASK-005 staleness guard (tests/unit/lib/
//     models-catalog.spec.ts) still fails loud if an OFFERED id ends up on
//     that path.
//
// This script is pure-local (reads the committed full catalog; NO network).
// It runs automatically after every `npm run update-models` so the two files
// can never drift, and can be re-run standalone any time:
//
//   node scripts/emit-slim-models-catalog.mjs
//
// FAIL-LOUD CONTRACT: exits non-zero (temp-file + atomic rename, no partial
// write) on: missing/unparsable full catalog, zero offered ids extracted from
// chatSettingsStore.ts, or a required test-fixture id missing from the full
// catalog.

import { readFileSync, writeFileSync, renameSync, rmSync, existsSync } from 'fs'
import { join, resolve, dirname } from 'path'
import { fileURLToPath } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')
const FULL_CATALOG_FILE = join(ROOT, 'src', 'lib', 'generated', 'models-catalog.json')
const STORE_FILE = join(ROOT, 'src', 'stores', 'chatSettingsStore.ts')
const OUTPUT_FILE = join(ROOT, 'src', 'lib', 'generated', 'models-catalog.slim.json')
const TMP_FILE = OUTPUT_FILE + '.tmp'

// Non-offered catalog ids that tests resolve through the catalog path.
// tests/unit/lib/models.spec.ts uses these as modality fixtures ("verified
// against src/lib/generated/models-catalog.json" in its header). They MUST be
// full-catalog HITs — a miss here means the fixture rotted and the emit fails
// loud so the test file and this list get fixed together.
const TEST_FIXTURE_IDS = [
  'google/gemini-2.5-flash', // full multimodal fixture
  'openai/gpt-5', //            image-but-no-pdf fixture
  'openai/gpt-4o', //           image+pdf fixture
  'openrouter/z-ai/glm-4.6', // text-only fixture
]

function fail(msg) {
  console.error(`ERROR: ${msg}`)
  try {
    if (existsSync(TMP_FILE)) rmSync(TMP_FILE)
  } catch {
    /* best-effort cleanup */
  }
  process.exit(1)
}

// ---- load the full vendored catalog (the single source of truth) ----
let full
try {
  full = JSON.parse(readFileSync(FULL_CATALOG_FILE, 'utf-8'))
} catch (err) {
  fail(`cannot read full catalog ${FULL_CATALOG_FILE}: ${err?.message ?? err}`)
}
if (!full || typeof full !== 'object' || Array.isArray(full)) {
  fail('full catalog is not a JSON object')
}

// ---- extract offered Pi ids from MODEL_REGISTRY ----
// Same extraction pattern as scripts/check-offered-models.mjs: any
// `id: '<value-with-slash>'` literal in chatSettingsStore.ts. Claude ids and
// effort ids carry no slash, so '/' uniquely selects provider/model Pi ids.
const storeSrc = readFileSync(STORE_FILE, 'utf8')
const offered = [
  ...new Set([...storeSrc.matchAll(/id:\s*'([^']*\/[^']*)'/g)].map((m) => m[1])),
]
if (offered.length === 0) {
  fail(
    'found 0 offered Pi ids in src/stores/chatSettingsStore.ts — the MODEL_REGISTRY ' +
      'parse likely broke; refusing to emit an empty slim catalog.',
  )
}

// ---- resolve each wanted id against the full catalog ----
// Split at the FIRST '/': provider = head, modelId = FULL remainder — the exact
// rule parseModelRoute/routeModel use (openrouter/z-ai/glm-5.1 → provider
// 'openrouter', modelId 'z-ai/glm-5.1', which is how models.dev keys it).
function splitRoute(id) {
  const i = id.indexOf('/')
  return [id.slice(0, i), id.slice(i + 1)]
}

const slim = {}
let included = 0
const skipped = []

function includeId(id, { required }) {
  const [provider, modelId] = splitRoute(id)
  const entry = full[provider]?.models?.[modelId]
  if (!entry) {
    if (required) {
      fail(
        `test-fixture id '${id}' is NOT in the full catalog — update TEST_FIXTURE_IDS ` +
          'here and the fixtures in tests/unit/lib/models.spec.ts together.',
      )
    }
    skipped.push(id)
    return
  }
  // Only the per-provider `models` map is carried: src/lib/models.ts reads
  // CATALOG[provider].models[modelId] and nothing else. Entries are verbatim.
  if (!slim[provider]) slim[provider] = { models: {} }
  slim[provider].models[modelId] = entry
  included++
}

for (const id of offered) includeId(id, { required: false })
for (const id of TEST_FIXTURE_IDS) includeId(id, { required: true })

if (included === 0) {
  fail('0 catalog entries resolved — refusing to emit an empty slim catalog.')
}

// ---- provenance + atomic write ----
const out = {
  _meta: {
    source: 'src/lib/generated/models-catalog.json',
    sourceMeta: full._meta ?? null,
    generator: 'scripts/emit-slim-models-catalog.mjs',
    note:
      'DERIVED FILE — DO NOT EDIT. Slim subset of the vendored models.dev catalog ' +
      'containing only the models Orion resolves through the catalog path (offered ' +
      'MODEL_REGISTRY Pi ids + pinned test fixtures). Regenerated by ' +
      '`npm run update-models` (or run this script directly). Any id absent here ' +
      'falls through to the DEFAULT path in src/lib/models.ts::getModelInfo, ' +
      'identical to a full-catalog miss.',
    modelCount: included,
  },
  ...slim,
}

try {
  writeFileSync(TMP_FILE, JSON.stringify(out, null, 2) + '\n', 'utf-8')
  renameSync(TMP_FILE, OUTPUT_FILE) // atomic on same filesystem
} catch (err) {
  fail(`failed to write slim catalog: ${err?.message ?? err}`)
}

const skippedNote =
  skipped.length > 0
    ? `\n  skipped (no catalog entry — override- or SDK-resolved, or absent upstream; the ` +
      `staleness guard fails loud if an OFFERED id is truly unresolved):\n    ${skipped.join('\n    ')}`
    : ''
console.log(
  `Written: ${OUTPUT_FILE}\n  providers: ${Object.keys(slim).length}  models: ${included}` +
    skippedNote,
)
