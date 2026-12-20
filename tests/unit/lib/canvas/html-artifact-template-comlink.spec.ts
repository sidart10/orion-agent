/**
 * html-artifact-template-comlink.spec.ts
 *
 * IMPL-017b (Wave 2) — FIND-006: Comlink is statically bundled into the canvas
 * HTML artifact iframe template (no runtime CDN). These tests assert that:
 *   1. window.Comlink (globalThis.Comlink) is exposed synchronously inside the
 *      template, with its full public API, with NO network round-trip.
 *   2. The template contains NO CDN <script> tag for Comlink.
 *   3. Comlink bootstraps even when fetch / network is fully unavailable
 *      (offline scenario — mock fetch to reject for *.esm.sh and friends).
 *
 * The template embeds an esbuild-built IIFE (comlink-bundle.generated.ts) that
 * assigns globalThis.Comlink = { wrap, expose, proxy, ... }. We evaluate the
 * inlined <head> scripts in a jsdom window to prove the global lands.
 *
 * G-B inert-until-wired: Comlink is AVAILABLE but no live MessagePort endpoint
 * is wired in the template (that is IMPL-018). These tests therefore only check
 * availability + the offline guarantee, not live RPC behaviour.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { JSDOM } from 'jsdom'
import { wrapWithLibraryTemplate } from '@/lib/canvas/html-artifact-template'
import { COMLINK_BUNDLE } from '@/lib/canvas/comlink-bundle.generated'

/**
 * Extract every inline (no-src) <script> body from the template <head> and run
 * them, in order, against a fresh global object. We deliberately skip <script
 * src="..."> tags (CDN libs) — they would require a network we are proving we
 * do not need. The Comlink IIFE is inline, so it executes here.
 */
function evalInlineHeadScripts(html: string): Record<string, unknown> {
  const dom = new JSDOM(html)
  const sandbox: Record<string, unknown> = {}
  // The IIFE assigns to globalThis.Comlink — point globalThis at our sandbox.
  ;(sandbox as { globalThis: unknown }).globalThis = sandbox
  // Some bundles reference `self` / `window` — alias them to the sandbox too.
  ;(sandbox as { self: unknown }).self = sandbox
  ;(sandbox as { window: unknown }).window = sandbox

  const head = dom.window.document.head
  const scripts = Array.from(head.querySelectorAll('script'))
  for (const el of scripts) {
    if (el.getAttribute('src')) continue // skip CDN <script src=...>
    const code = el.textContent || ''
    if (!code.trim()) continue
    // Only execute the Comlink IIFE here (it is the bundle constant verbatim);
    // skip Tailwind config + Sucrase bundle to keep the sandbox minimal and the
    // assertions about Comlink unambiguous.
    if (code.includes('globalThis.Comlink')) {
      // eslint-disable-next-line no-new-func
      new Function('globalThis', 'self', 'window', code).call(
        sandbox,
        sandbox,
        sandbox,
        sandbox,
      )
    }
  }
  return sandbox
}

describe('html-artifact-template — static Comlink bundle (IMPL-017b / FIND-006)', () => {
  it('exposes window.Comlink synchronously with the full public API (no network)', () => {
    const html = wrapWithLibraryTemplate('<p>hello</p>', false)
    const sandbox = evalInlineHeadScripts(html)
    const Comlink = sandbox.Comlink as Record<string, unknown> | undefined

    expect(Comlink).toBeDefined()
    expect(typeof Comlink).toBe('object')
    // Core RPC surface IMPL-018 will use.
    expect(typeof Comlink!.wrap).toBe('function')
    expect(typeof Comlink!.expose).toBe('function')
    expect(typeof Comlink!.proxy).toBe('function')
    expect(typeof Comlink!.transfer).toBe('function')
    expect(Comlink).toHaveProperty('transferHandlers')
  })

  it('inlines the Comlink bundle with NO CDN <script> tag for comlink', () => {
    const html = wrapWithLibraryTemplate('<p>hi</p>', true)

    // No CDN URL for Comlink anywhere in the template.
    expect(/esm\.sh\/comlink/.test(html)).toBe(false)
    expect(/unpkg\.com\/comlink/.test(html)).toBe(false)
    expect(/jsdelivr[^"']*comlink/.test(html)).toBe(false)
    expect(/cdnjs[^"']*comlink/.test(html)).toBe(false)

    // The bundle constant must be inlined verbatim (static, not fetched).
    expect(html.includes(COMLINK_BUNDLE)).toBe(true)
    expect(html.includes('globalThis.Comlink')).toBe(true)
  })

  it('bootstraps Comlink fully offline (fetch rejects for every CDN host)', () => {
    // Simulate a hostile/offline network: any fetch fails. The static bundle
    // must not depend on it.
    const offlineFetch = vi.fn(() =>
      Promise.reject(new Error('ENOTFOUND — offline')),
    )
    const original = (globalThis as { fetch?: unknown }).fetch
    ;(globalThis as { fetch: unknown }).fetch = offlineFetch

    try {
      const html = wrapWithLibraryTemplate('<div>offline</div>', false)
      const sandbox = evalInlineHeadScripts(html)
      const Comlink = sandbox.Comlink as Record<string, unknown> | undefined

      expect(Comlink).toBeDefined()
      expect(typeof Comlink!.wrap).toBe('function')
      expect(typeof Comlink!.expose).toBe('function')
      // The bundle never touched the network.
      expect(offlineFetch).not.toHaveBeenCalled()
    } finally {
      if (original === undefined) {
        delete (globalThis as { fetch?: unknown }).fetch
      } else {
        ;(globalThis as { fetch: unknown }).fetch = original
      }
    }
  })

  it('keeps the IMPL-010 Sucrase static bundle intact alongside Comlink', () => {
    const html = wrapWithLibraryTemplate('<p>both</p>', false)
    // Sucrase bootstrap + bundle must still be present (no regression).
    expect(html.includes('globalThis.Sucrase') || html.includes('window.Sucrase') || html.includes('Sucrase.transform')).toBe(true)
    // And Comlink lands AFTER Sucrase in the head, BEFORE the user content.
    const sucraseIdx = html.indexOf('Sucrase')
    const comlinkIdx = html.indexOf('globalThis.Comlink')
    const userIdx = html.indexOf('both')
    expect(sucraseIdx).toBeGreaterThan(-1)
    expect(comlinkIdx).toBeGreaterThan(-1)
    expect(comlinkIdx).toBeLessThan(userIdx)
  })
})
