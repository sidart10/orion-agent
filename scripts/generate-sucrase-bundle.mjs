#!/usr/bin/env node
/**
 * Generate the inline Sucrase browser bundle for the HTML artifact iframe.
 *
 * The canvas HTML lane runs user/agent-authored markup inside a sandboxed
 * `srcDoc` iframe. To transpile TypeScript / TSX *offline* (no runtime CDN,
 * no CSP widen — per FIND-006 of WFS-canvas-html-stabilize-2026-05-02), we
 * statically bundle Sucrase's `transform` API into a self-contained browser
 * IIFE and inline it into the iframe template at host-build time.
 *
 * Output: src/lib/canvas/sucrase-bundle.generated.ts
 *   export const SUCRASE_IIFE: string  // minified IIFE that sets globalThis.Sucrase = { transform }
 *
 * Regenerate after bumping the `sucrase` dependency:
 *   node scripts/generate-sucrase-bundle.mjs
 * Verify in CI without writing:
 *   node scripts/generate-sucrase-bundle.mjs --check
 *
 * Why Sucrase (not esbuild-wasm / Babel TS preset)?
 *   - Sucrase is a *type-stripping* transpiler — no type-checking, no WASM init
 *     cost, ~47KB gzipped vs esbuild-wasm's ~3MB. The iframe is for execution,
 *     not type-checking, so type-stripping is exactly the right scope.
 *   - See AGENTS.md (Repo workflow) — bundle the
 *     library's real `transform()` rather than hand-rolling regex TS stripping.
 */
import { build } from 'esbuild'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { gzipSync } from 'node:zlib'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = join(__dirname, '..')
const OUT_PATH = join(ROOT, 'src/lib/canvas/sucrase-bundle.generated.ts')

// Cap (gzipped) enforced by the IMPL-010 convergence criterion (<250KB gz).
const MAX_GZIP_BYTES = 250 * 1024

const isCheck = process.argv.includes('--check')

async function bundleSucrase() {
  const entry = `import { transform } from 'sucrase';\n(globalThis).Sucrase = { transform };\n`
  const result = await build({
    stdin: {
      contents: entry,
      resolveDir: ROOT,
      sourcefile: 'sucrase-iife-entry.mjs',
      loader: 'js',
    },
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'es2020',
    minify: true,
    legalComments: 'none',
    define: {
      'process.env.NODE_ENV': '"production"',
      'process.platform': '"browser"',
      global: 'globalThis',
    },
  })
  return result.outputFiles[0].text
}

function renderModule(iife) {
  const sucraseVersion = JSON.parse(
    readFileSync(join(ROOT, 'node_modules/sucrase/package.json'), 'utf8'),
  ).version
  // Embed the IIFE as a JSON-encoded string so backticks/`${}`/special chars
  // in the bundle never break the TS module or interfere with the template's
  // own template-literal interpolation.
  const encoded = JSON.stringify(iife)
  return `/**
 * AUTO-GENERATED — DO NOT EDIT BY HAND.
 *
 * Sucrase ${sucraseVersion} browser IIFE bundle, statically inlined into the
 * canvas HTML iframe for offline TypeScript / TSX transpilation.
 *
 * Regenerate via: node scripts/generate-sucrase-bundle.mjs
 * (CI check: node scripts/generate-sucrase-bundle.mjs --check)
 *
 * The IIFE assigns \`globalThis.Sucrase = { transform }\`. No CDN, no network.
 */

/** Minified Sucrase browser bundle (IIFE). Sets \`window.Sucrase = { transform }\`. */
export const SUCRASE_IIFE: string = ${encoded}

/** Bundled Sucrase version, for diagnostics. */
export const SUCRASE_VERSION = '${sucraseVersion}'
`
}

async function main() {
  const iife = await bundleSucrase()
  const gzBytes = gzipSync(iife).length
  const rawKb = (iife.length / 1024).toFixed(1)
  const gzKb = (gzBytes / 1024).toFixed(1)

  if (gzBytes > MAX_GZIP_BYTES) {
    console.error(
      `[generate-sucrase-bundle] FAIL: bundle is ${gzKb}KB gzipped, exceeds ${MAX_GZIP_BYTES / 1024}KB cap.`,
    )
    process.exit(1)
  }

  const moduleSource = renderModule(iife)

  if (isCheck) {
    let current = ''
    try {
      current = readFileSync(OUT_PATH, 'utf8')
    } catch {
      console.error('[generate-sucrase-bundle] FAIL: generated file missing. Run without --check.')
      process.exit(1)
    }
    if (current !== moduleSource) {
      console.error(
        '[generate-sucrase-bundle] FAIL: sucrase-bundle.generated.ts is stale. Run: node scripts/generate-sucrase-bundle.mjs',
      )
      process.exit(1)
    }
    console.log(`[generate-sucrase-bundle] OK (check): ${rawKb}KB raw / ${gzKb}KB gzipped.`)
    return
  }

  writeFileSync(OUT_PATH, moduleSource)
  console.log(
    `[generate-sucrase-bundle] wrote ${OUT_PATH} — ${rawKb}KB raw / ${gzKb}KB gzipped.`,
  )
}

main().catch((err) => {
  console.error('[generate-sucrase-bundle] ERROR:', err)
  process.exit(1)
})
