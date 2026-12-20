#!/usr/bin/env node
/**
 * Settings screenshot harness.
 *
 * Boots `next dev` on :3005, stubs the Tauri IPC bridge
 * (`window.__TAURI_INTERNALS__`) with canned fixtures, then screenshots each
 * settings section to an output dir. Unknown IPC commands resolve `null` and
 * are listed per-page so the fixture map can grow deliberately.
 *
 * Usage:
 *   node scripts/settings-screenshot-harness/shoot.mjs                 # all sections
 *   node scripts/settings-screenshot-harness/shoot.mjs --sections connections,about
 *   node scripts/settings-screenshot-harness/shoot.mjs --no-server    # reuse a :3005 dev server
 *   node scripts/settings-screenshot-harness/shoot.mjs --out /tmp/shots --dark
 */

import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from 'playwright'
import { FIXTURES } from './fixtures.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const PORT = 3005
const BASE = `http://localhost:${PORT}`

function parseArgs(argv) {
  const out = {
    sections: null,
    server: true,
    out: resolve(ROOT, '.claude/reviews/settings-shots'),
    dark: false,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--sections') out.sections = (argv[++i] ?? '').split(',').filter(Boolean)
    else if (a.startsWith('--sections=')) out.sections = a.slice(11).split(',').filter(Boolean)
    else if (a === '--no-server') out.server = false
    else if (a === '--out') out.out = resolve(argv[++i] ?? out.out)
    else if (a.startsWith('--out=')) out.out = resolve(a.slice(6))
    else if (a === '--dark') out.dark = true
  }
  return out
}

/** Enumerate landable sections (id + nav label) from the registry (never hardcode). */
function sectionEntries() {
  const src = readFileSync(resolve(ROOT, 'src/components/settings/settings-sections.ts'), 'utf8')
  const entries = []
  const entryRe = /\{\s*id:\s*'([^']+)',\s*label:\s*'([^']+)'[\s\S]*?\}/g
  for (const m of src.matchAll(entryRe)) {
    if (!/redirect:/.test(m[0])) entries.push({ id: m[1], label: m[2] })
  }
  return entries
}

/** Init script — stubs the Tauri v2 IPC bridge before any app code runs. */
function tauriStub() {
  return `
    (() => {
      const FIXTURES = ${JSON.stringify(FIXTURES)};
      window.__HARNESS_UNKNOWN__ = new Set();
      let cbId = 0;
      window.__TAURI_INTERNALS__ = {
        transformCallback(cb) {
          const id = ++cbId;
          window['_' + id] = cb || (() => {});
          return id;
        },
        invoke(cmd, _args, _options) {
          if (cmd.startsWith('plugin:event|')) return Promise.resolve(++cbId);
          if (cmd in FIXTURES) return Promise.resolve(FIXTURES[cmd]);
          window.__HARNESS_UNKNOWN__.add(cmd);
          return Promise.resolve(null);
        },
        metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
        plugins: { path: { sep: '/', delimiter: ':' } },
      };
    })();
  `
}

async function waitForServer(timeoutMs = 120_000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${BASE}/settings`)
      if (res.ok) return
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 1000))
  }
  throw new Error(`dev server did not answer on :${PORT} within ${timeoutMs / 1000}s`)
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  const all = sectionEntries()
  const sections = opts.sections
    ? opts.sections.map((id) => all.find((e) => e.id === id) ?? { id, label: id })
    : all
  mkdirSync(opts.out, { recursive: true })

  let server = null
  if (opts.server) {
    console.log(`[harness] starting next dev on :${PORT}…`)
    server = spawn('npx', ['next', 'dev', '--webpack', '-p', String(PORT)], {
      cwd: ROOT,
      stdio: 'ignore',
      detached: true,
    })
  }

  try {
    await waitForServer()
    const browser = await chromium.launch()
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      colorScheme: opts.dark ? 'dark' : 'light',
    })
    await context.addInitScript(tauriStub())

    const report = []
    for (const { id, label } of sections) {
      const page = await context.newPage()
      const errors = []
      page.on('pageerror', (err) => errors.push(String(err.message).slice(0, 200)))
      page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(msg.text().slice(0, 200))
      })
      // Load WITHOUT the hash, then hash-navigate: `/settings` renders
      // DEFAULT_SECTION, and setting `location.hash` fires the `hashchange`
      // listener in src/hooks/useSettingsHash.ts, which switches the section.
      //
      // Retry loop: under cold `next dev`, the section's lazy chunk can arrive
      // mid-compile ("Invalid or unexpected token"), the lazy import throws,
      // React discards the section transition, and the app silently stays on
      // the default section (hash updates, nav does not). Sentinel = the
      // nav-active row matching the section label; on failure, reload (chunk
      // is compiled by then) and re-navigate.
      let landed = false
      for (let attempt = 0; attempt < 3 && !landed; attempt += 1) {
        if (attempt === 0) {
          await page.goto(`${BASE}/settings`, { waitUntil: 'networkidle' }).catch(() => {})
        } else {
          await page.reload({ waitUntil: 'networkidle' }).catch(() => {})
        }
        await page.waitForTimeout(800)
        await page.evaluate((section) => {
          window.location.hash = section
        }, id)
        await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {})
        landed = await page
          .waitForFunction(
            (l) =>
              document
                .querySelector('[aria-current], .active, [data-active="true"]')
                ?.textContent?.includes(l),
            label,
            { timeout: 10_000 },
          )
          .then(() => true)
          .catch(() => false)
      }
      await page.waitForTimeout(1200)
      const file = resolve(opts.out, `${id}${opts.dark ? '.dark' : ''}.png`)
      await page.screenshot({ path: file, fullPage: false })
      const unknown = await page
        .evaluate(() => Array.from(window.__HARNESS_UNKNOWN__ ?? []))
        .catch(() => [])
      report.push({ id, file, landed, errors: errors.slice(0, 5), unknown })
      await page.close()
      console.log(
        `[harness] ${id}: ${landed ? 'shot ✓' : 'FAILED TO LAND (shot hub?)'}${
          errors.length ? ` · ${errors.length} console error(s): ${errors[0]}` : ''
        }${unknown.length ? ` · unstubbed: ${unknown.join(', ')}` : ''}`,
      )
    }

    await browser.close()
    console.log(`\n[harness] ${report.length} screenshots → ${opts.out}`)
    const withErrors = report.filter((r) => r.errors.length)
    if (withErrors.length) {
      console.log(`[harness] pages with console errors: ${withErrors.map((r) => r.id).join(', ')}`)
    }
    const unlanded = report.filter((r) => !r.landed)
    if (unlanded.length) {
      console.log(`[harness] FAILED to land after retries: ${unlanded.map((r) => r.id).join(', ')}`)
      process.exitCode = 1
    }
  } finally {
    if (server?.pid) {
      try {
        process.kill(-server.pid, 'SIGTERM')
      } catch {
        /* already gone */
      }
    }
  }
}

main().catch((err) => {
  console.error('[harness] fatal:', err)
  process.exit(1)
})
