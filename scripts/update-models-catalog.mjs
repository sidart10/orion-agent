#!/usr/bin/env node
// Model Catalog Refresh
//
// Fetches the canonical models.dev catalog (https://models.dev/api.json) and
// writes it, with a provenance _meta block, to
// src/lib/generated/models-catalog.json — the single committed source of truth
// for ALL model metadata (context window, output limit, cost, modalities,
// reasoning, knowledge cutoff).
//
// This is the ONLY thing in the repo that touches the network for model
// metadata. `npm run build` / `tsc` never hit the network — the catalog is
// committed. Refresh is an explicit, human-run step:
//
//   npm run update-models     # re-fetch + rewrite the committed catalog
//
// Mirrors the fail-loud + DO-NOT-EDIT + provenance conventions of
// scripts/generate-agent-registry.mjs and src/lib/slash-commands/generated-registry.ts.
//
// FAIL-LOUD CONTRACT: on any fetch / shape error this exits non-zero WITHOUT
// touching the committed catalog (writes to a temp file first, then atomic
// rename) — a network blip can never overwrite a good catalog with garbage.

import { writeFileSync, renameSync, rmSync, mkdirSync, existsSync } from 'fs'
import { join, resolve, dirname } from 'path'
import { fileURLToPath } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')
const OUTPUT_DIR = join(ROOT, 'src', 'lib', 'generated')
const OUTPUT_FILE = join(OUTPUT_DIR, 'models-catalog.json')
const TMP_FILE = OUTPUT_FILE + '.tmp'

const SOURCE_URL = 'https://models.dev/api.json'

// Providers Orion routes to today. The catalog is the FULL models.dev dump
// (D2 — any routed model resolves with no re-prune), but we assert these
// load-bearing provider keys exist before replacing the committed file so a
// truncated / reshaped response fails loud instead of silently shipping.
const REQUIRED_PROVIDERS = ['openai', 'anthropic', 'google', 'xai', 'mistral', 'groq', 'openrouter']

function fail(msg) {
  console.error(`ERROR: ${msg}`)
  // Never leave a partial temp file behind.
  try {
    if (existsSync(TMP_FILE)) rmSync(TMP_FILE)
  } catch {
    /* best-effort cleanup */
  }
  process.exit(1)
}

async function main() {
  console.log(`Fetching ${SOURCE_URL} ...`)

  let res
  try {
    res = await fetch(SOURCE_URL)
  } catch (err) {
    fail(`fetch failed: ${err?.message ?? err}`)
  }
  if (!res.ok) {
    fail(`fetch returned HTTP ${res.status} ${res.statusText}`)
  }

  let data
  try {
    data = await res.json()
  } catch (err) {
    fail(`response is not valid JSON: ${err?.message ?? err}`)
  }

  // ---- shape validation (fail loud, no partial write) ----
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    fail('catalog is not a JSON object')
  }
  for (const p of REQUIRED_PROVIDERS) {
    if (!data[p] || typeof data[p] !== 'object' || !data[p].models || typeof data[p].models !== 'object') {
      fail(`catalog missing required provider '${p}' (or its .models map) — refusing to overwrite the committed catalog`)
    }
  }
  // Sample a known model and assert the fields the resolver depends on.
  const sample = data.openai.models['gpt-5.4'] ?? Object.values(data.openai.models)[0]
  if (!sample || typeof sample !== 'object' || !sample.limit || typeof sample.limit.context !== 'number') {
    fail("sampled model is missing limit.context — models.dev shape may have changed; refusing to overwrite")
  }

  const providerCount = Object.keys(data).length
  const modelCount = Object.values(data).reduce(
    (n, p) => n + (p && p.models ? Object.keys(p.models).length : 0),
    0,
  )

  // ---- provenance + atomic write ----
  const out = {
    _meta: {
      source: SOURCE_URL,
      generatedAt: new Date().toISOString(),
      generator: 'scripts/update-models-catalog.mjs',
      providerCount,
      modelCount,
      fallbackNote:
        'Committed catalog is the source of truth. @earendil-works/pi-ai bundles a models.dev snapshot used only as an offline run-path fallback (getModel via the compat entrypoint). Re-run `npm run update-models` to refresh. DO NOT EDIT BY HAND.',
    },
    ...data,
  }

  if (!existsSync(OUTPUT_DIR)) {
    mkdirSync(OUTPUT_DIR, { recursive: true })
  }

  try {
    writeFileSync(TMP_FILE, JSON.stringify(out, null, 2) + '\n', 'utf-8')
    renameSync(TMP_FILE, OUTPUT_FILE) // atomic on same filesystem
  } catch (err) {
    fail(`failed to write catalog: ${err?.message ?? err}`)
  }

  console.log(
    `Written: ${OUTPUT_FILE}\n  providers: ${providerCount}  models: ${modelCount}  (source: ${SOURCE_URL})`,
  )
}

main().catch((err) => fail(err?.message ?? String(err)))
