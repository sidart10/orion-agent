import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { wrapWithLibraryTemplate } from '@/lib/canvas/html-artifact-template'
import { SUCRASE_IIFE } from '@/lib/canvas/sucrase-bundle.generated'

describe('html-artifact-template', () => {
  describe('wrapWithLibraryTemplate', () => {
    it('wraps HTML fragment with full document template', () => {
      const result = wrapWithLibraryTemplate('<h1>Hello</h1>')
      expect(result).toContain('<!DOCTYPE html>')
      expect(result).toContain('<h1>Hello</h1>')
    })

    it('includes Tailwind Play CDN', () => {
      const result = wrapWithLibraryTemplate('<p>test</p>')
      expect(result).toContain('cdn.tailwindcss.com')
    })

    it('includes Lucide icons script', () => {
      const result = wrapWithLibraryTemplate('<p>test</p>')
      expect(result).toContain('lucide')
    })

    it('includes React and ReactDOM', () => {
      const result = wrapWithLibraryTemplate('<p>test</p>')
      expect(result).toContain('react.production.min.js')
      expect(result).toContain('react-dom.production.min.js')
    })

    it('includes Babel and Recharts', () => {
      const result = wrapWithLibraryTemplate('<p>test</p>')
      expect(result).toContain('babel.min.js')
      expect(result).toContain('Recharts.js')
    })

    it('includes Playfair Display font', () => {
      const result = wrapWithLibraryTemplate('<p>test</p>')
      expect(result).toContain('Playfair+Display')
    })

    it('includes Orion color tokens as CSS custom properties', () => {
      const result = wrapWithLibraryTemplate('<p>test</p>')
      expect(result).toContain('--orion-bg')
      expect(result).toContain('--orion-surface')
      expect(result).toContain('--orion-fg')
      expect(result).toContain('--orion-gold')
    })

    it('initializes lucide icons after content', () => {
      const result = wrapWithLibraryTemplate('<p>test</p>')
      expect(result).toContain('lucide.createIcons()')
    })

    describe('light mode (default)', () => {
      it('uses light background color', () => {
        const result = wrapWithLibraryTemplate('<p>test</p>', false)
        expect(result).toContain('#FAF8F5')
      })

      it('uses dark foreground color', () => {
        const result = wrapWithLibraryTemplate('<p>test</p>', false)
        expect(result).toContain('#1A1A1A')
      })
    })

    describe('dark mode', () => {
      it('uses dark background color', () => {
        const result = wrapWithLibraryTemplate('<p>test</p>', true)
        expect(result).toContain('#121212')
      })

      it('uses light foreground color', () => {
        const result = wrapWithLibraryTemplate('<p>test</p>', true)
        expect(result).toContain('#E8E6E3')
      })
    })

    describe('full document passthrough', () => {
      it('returns as-is if content starts with <!DOCTYPE', () => {
        const fullDoc = '<!DOCTYPE html><html><body>Full doc</body></html>'
        const result = wrapWithLibraryTemplate(fullDoc)
        expect(result).toBe(fullDoc)
      })

      it('returns as-is if content starts with <html', () => {
        const fullDoc = '<html><body>Full doc</body></html>'
        const result = wrapWithLibraryTemplate(fullDoc)
        expect(result).toBe(fullDoc)
      })

      it('returns as-is if content starts with <!doctype (lowercase)', () => {
        const fullDoc = '<!doctype html><html><body>Full doc</body></html>'
        const result = wrapWithLibraryTemplate(fullDoc)
        expect(result).toBe(fullDoc)
      })

      it('injects active design-system tokens into full documents when a brand is active', () => {
        const fullDoc = '<!DOCTYPE html><html><head><title>x</title></head><body>Full doc</body></html>'
        const result = wrapWithLibraryTemplate(fullDoc, false, {
          brand: {
            slug: 'webflow',
            tokensCss: ':root { --accent: #146ef5; --bg: #ffffff; }',
          },
        })

        expect(result).toContain('data-orion-design-system-tokens="webflow"')
        expect(result).toContain('--accent: #146ef5')
        expect(result.indexOf('data-orion-design-system-tokens="webflow"')).toBeLessThan(
          result.indexOf('</head>'),
        )
        expect(result).toContain('<body>Full doc</body>')
      })

      it('trims whitespace before checking for full document', () => {
        const fullDoc = '  \n<!DOCTYPE html><html><body>Full doc</body></html>'
        const result = wrapWithLibraryTemplate(fullDoc)
        expect(result).toBe(fullDoc.trim())
      })
    })

    // ── R3 (CODE_REVIEW): $-substitution neutralization in content injection ──
    // String.replace interprets $&, $`, $', $$ in a STRING replacement. The fix
    // uses a function replacement so HTML/JS bodies containing `$` inject verbatim.
    describe('$-pattern injection (R3)', () => {
      it('injects content containing $& verbatim (not the matched substring)', () => {
        // With a string replacement, `$&` would expand to '__CONTENT__'.
        const content = '<p>regex: str.replace(/x/, "$&")</p>'
        const result = wrapWithLibraryTemplate(content)
        expect(result).toContain('str.replace(/x/, "$&")')
        // The placeholder must NOT have leaked into the output via $& expansion.
        expect(result).not.toContain('__CONTENT__')
      })

      it('injects content containing $$ verbatim (not a single $)', () => {
        // With a string replacement, `$$` would collapse to a single `$`.
        const content = '<p>price: $$5 and jQuery $$(el)</p>'
        const result = wrapWithLibraryTemplate(content)
        expect(result).toContain('$$5')
        expect(result).toContain('$$(el)')
      })

      it("injects content containing $` and $' verbatim", () => {
        const content = "<p>before:$` after:$' literal</p>"
        const result = wrapWithLibraryTemplate(content)
        expect(result).toContain("before:$` after:$' literal")
        expect(result).not.toContain('__CONTENT__')
      })
    })

    describe('tailwind config', () => {
      it('includes orion color tokens in tailwind config', () => {
        const result = wrapWithLibraryTemplate('<p>test</p>')
        expect(result).toContain('tailwind.config')
        expect(result).toContain('orion')
        expect(result).toContain('gold')
      })

      it('includes Playfair Display serif font family in tailwind config', () => {
        const result = wrapWithLibraryTemplate('<p>test</p>')
        expect(result).toContain('Playfair Display')
        expect(result).toContain('serif')
      })
    })

    describe('Sucrase static bundle (offline TS/TSX)', () => {
      it('inlines the Sucrase IIFE bundle (statically bundled, not from a CDN)', () => {
        const result = wrapWithLibraryTemplate('<p>test</p>')
        // The minified bundle assigns window.Sucrase = { transform }.
        expect(result).toContain('Sucrase')
        // Must be inlined, NOT loaded from a CDN.
        expect(result).not.toMatch(/src=["'][^"']*sucrase/i)
      })

      it('includes an auto-transpile bootstrap for text/typescript blocks', () => {
        const result = wrapWithLibraryTemplate('<p>test</p>')
        expect(result).toContain('autoTranspile')
        expect(result).toContain('script[type="text/typescript"]')
      })

      it('includes an auto-transpile bootstrap for text/tsx blocks', () => {
        const result = wrapWithLibraryTemplate('<p>test</p>')
        expect(result).toContain('script[type="text/tsx"]')
      })
    })

    // IMPL-020 — security hardening: cross-origin sandbox needs an in-template
    // CSP <meta> + a WebRTC block. These assert the STATIC generated markup
    // (the template is a string; jsdom is not asked to load anything live).
    describe('IMPL-020 security hardening (CSP meta + WebRTC block)', () => {
      it('injects a Content-Security-Policy <meta> tag into <head>', () => {
        const result = wrapWithLibraryTemplate('<p>test</p>')
        expect(result).toMatch(/<meta\s+http-equiv="Content-Security-Policy"/i)
      })

      it('CSP meta carries the exact PRE-DECIDED directive list (FIND-005)', () => {
        const result = wrapWithLibraryTemplate('<p>test</p>')
        // script-src allowlist — the five CDNs the canvas may pull from.
        expect(result).toContain(
          "script-src 'self' 'unsafe-inline' https://esm.sh https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://unpkg.com https://cdn.tailwindcss.com",
        )
        expect(result).toContain("style-src 'unsafe-inline' https://*")
        expect(result).toContain("font-src 'self' data: asset: https://*")
        expect(result).toContain("img-src 'self' asset: data: blob: https://*")
        expect(result).toContain("media-src 'self' asset: data: blob: https://*")
        expect(result).toContain("connect-src 'self' https://*")
        expect(result).toContain("frame-src 'none'")
        expect(result).toContain("object-src 'none'")
      })

      it('blocks WebRTC by deleting RTCPeerConnection constructors', () => {
        const result = wrapWithLibraryTemplate('<p>test</p>')
        expect(result).toContain('delete window.RTCPeerConnection')
        expect(result).toContain('delete window.webkitRTCPeerConnection')
      })

      it('places the WebRTC block as the FIRST <script> in the document', () => {
        const result = wrapWithLibraryTemplate('<p>test</p>')
        const rtcIdx = result.indexOf('delete window.RTCPeerConnection')
        const firstScriptIdx = result.indexOf('<script')
        expect(rtcIdx).toBeGreaterThan(-1)
        // The RTC block IS the first <script> tag encountered.
        expect(result.indexOf('<script>delete window.RTCPeerConnection')).toBe(firstScriptIdx)
        // And it runs before Tailwind / Sucrase / Comlink / bridge load.
        expect(rtcIdx).toBeLessThan(result.indexOf('cdn.tailwindcss.com'))
        expect(rtcIdx).toBeLessThan(result.indexOf('orion:bridge-bootstrap'))
      })

      it('WebRTC block runs before the CSP meta is parsed (first thing in head)', () => {
        const result = wrapWithLibraryTemplate('<p>test</p>')
        const rtcIdx = result.indexOf('delete window.RTCPeerConnection')
        const cspIdx = result.indexOf('http-equiv="Content-Security-Policy"')
        expect(rtcIdx).toBeGreaterThan(-1)
        expect(cspIdx).toBeGreaterThan(-1)
        expect(rtcIdx).toBeLessThan(cspIdx)
      })

      it('CSP connect-src forbids non-allowlisted origins (only self + https://*)', () => {
        const result = wrapWithLibraryTemplate('<p>test</p>')
        const csp = result.slice(
          result.indexOf('http-equiv="Content-Security-Policy"'),
        )
        const connectDirective = csp.slice(
          csp.indexOf('connect-src'),
          csp.indexOf(';', csp.indexOf('connect-src')),
        )
        // No plaintext ws:// or wss:// or arbitrary http:// exfil channels.
        expect(connectDirective).not.toContain('ws:')
        expect(connectDirective).not.toContain('wss:')
        expect(connectDirective).not.toContain('http://')
        expect(connectDirective).toContain("'self'")
        expect(connectDirective).toContain('https://*')
      })

      it('does NOT clobber the IMPL-018 OrionBridge bootstrap', () => {
        const result = wrapWithLibraryTemplate('<p>test</p>')
        expect(result).toContain('orion:bridge-bootstrap')
        expect(result).toContain('orion:comlink-port')
        expect(result).toContain('window.Comlink.wrap')
      })

      it('does NOT clobber the console relay', () => {
        const result = wrapWithLibraryTemplate('<p>test</p>')
        expect(result).toContain('orion:console-relay')
        expect(result).toContain('__orionConsoleRelayInstalled')
      })

      it('CSP still allows asset:/data:/blob: media so vault images can render', () => {
        const result = wrapWithLibraryTemplate('<p>test</p>')
        // A5: asset:// must remain loadable as a subresource even though the
        // iframe origin is now opaque (allow-same-origin dropped in HtmlPreview).
        const csp = result.slice(
          result.indexOf('http-equiv="Content-Security-Policy"'),
        )
        const imgDirective = csp.slice(csp.indexOf('img-src'), csp.indexOf(';', csp.indexOf('img-src')))
        const mediaDirective = csp.slice(csp.indexOf('media-src'), csp.indexOf(';', csp.indexOf('media-src')))
        expect(imgDirective).toContain('asset:')
        expect(mediaDirective).toContain('asset:')
      })
    })

    describe('active design-system rendering', () => {
      it('injects brand tokens, font aliases, and renderable font links', () => {
        const result = wrapWithLibraryTemplate('<main>Branded artifact</main>', false, {
          brand: {
            slug: 'modern',
            name: 'Modern',
            tokensCss: `:root {
  --bg: #101010;
  --surface: #181818;
  --fg: #f7f7f2;
  --muted: #a0a0a0;
  --border: rgba(255,255,255,0.16);
  --accent: #7dd3fc;
  --font-display: Inter, system-ui, sans-serif;
  --font-body: Inter, system-ui, sans-serif;
}`,
            preview: {
              bg: '#101010',
              surface: '#181818',
              fg: '#f7f7f2',
              muted: '#a0a0a0',
              border: 'rgba(255,255,255,0.16)',
              accent: '#7dd3fc',
              fontDisplay: 'Inter, system-ui, sans-serif',
              fontBody: 'Inter, system-ui, sans-serif',
            },
          },
        })

        expect(result).toContain('Active design-system tokens: modern')
        expect(result).toContain('--bg: #101010')
        expect(result).toContain('--orion-bg: var(--bg, #101010)')
        expect(result).toContain('--orion-gold: var(--accent, #7dd3fc)')
        expect(result).toContain('font-family: Inter, system-ui, sans-serif')
        expect(result).toContain('display: ["Inter", "system-ui", "sans-serif"]')
        expect(result).toContain('family=Inter:wght@400;500;600;700;800')
      })

      it('applies the same brand to streaming previews without the bridge scripts', () => {
        const result = wrapWithLibraryTemplate('<p>partial</p>', false, {
          bridge: false,
          brand: {
            slug: 'source-serif',
            tokensCss: ':root { --accent: #ff5500; --font-body: Source Serif Pro, Georgia, serif; }',
            preview: {
              accent: '#ff5500',
              fontBody: 'Source Serif Pro, Georgia, serif',
            },
          },
        })

        expect(result).toContain('--orion-gold: var(--accent, #ff5500)')
        expect(result).toContain('Source+Serif+Pro:wght@400;600;700')
        expect(result).not.toContain('orion:bridge-bootstrap')
      })
    })
  })
})

/**
 * Bootstrap-execution tests.
 *
 * These exercise the actual runtime behavior the template ships: load the
 * statically-bundled Sucrase IIFE into a jsdom window, then run the
 * auto-transpile bootstrap against a DOM containing TS / TSX / JS script
 * blocks and assert the resulting DOM mutation.
 */
describe('html-artifact iframe bootstrap (Sucrase auto-transpile)', () => {
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>

  // The auto-transpile bootstrap, mirrored from the template body. Kept in
  // sync with html-artifact-template.ts (the template is a string, so we run
  // the equivalent function here against the live jsdom document).
  function runAutoTranspile() {
    const SucraseGlobal = (globalThis as unknown as { Sucrase?: { transform: Function } }).Sucrase
    if (typeof SucraseGlobal === 'undefined' || !SucraseGlobal || typeof SucraseGlobal.transform !== 'function') {
      console.error('Sucrase not available — TypeScript blocks will not run.')
      return
    }
    const blocks = document.querySelectorAll('script[type="text/typescript"], script[type="text/tsx"]')
    blocks.forEach((el) => {
      const isTsx = el.getAttribute('type') === 'text/tsx'
      const transforms = isTsx ? ['typescript', 'jsx'] : ['typescript']
      try {
        const out = SucraseGlobal.transform(el.textContent || '', {
          transforms,
          production: true,
        }) as { code: string }
        const s = document.createElement('script')
        s.textContent = out.code
        el.replaceWith(s)
      } catch (e) {
        console.error('Sucrase transpile failed', e)
      }
    })
  }

  beforeEach(() => {
    // Install window.Sucrase exactly as the template's inlined IIFE does.
    // The IIFE assigns globalThis.Sucrase = { transform }.
    // eslint-disable-next-line no-new-func
    new Function(SUCRASE_IIFE)()
    document.body.innerHTML = ''
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    consoleErrorSpy.mockRestore()
    delete (globalThis as unknown as { Sucrase?: unknown }).Sucrase
    document.body.innerHTML = ''
  })

  it('exposes window.Sucrase.transform after loading the inlined IIFE', () => {
    const Sucrase = (globalThis as unknown as { Sucrase?: { transform: Function } }).Sucrase
    expect(Sucrase).toBeDefined()
    expect(typeof Sucrase!.transform).toBe('function')
  })

  it('transpiles a text/typescript block (types stripped) and swaps in an executable script', () => {
    document.body.innerHTML =
      '<script type="text/typescript">interface Foo { bar: number } const f: Foo = { bar: 1 }; window.__tsResult = f.bar;</script>'
    runAutoTranspile()

    // The original TS block is gone, replaced by a plain executable <script>.
    expect(document.querySelector('script[type="text/typescript"]')).toBeNull()
    const swapped = document.querySelector('script:not([type])')
    expect(swapped).not.toBeNull()
    // TS-only constructs must be stripped from the emitted JS.
    expect(swapped!.textContent).not.toContain('interface Foo')
    expect(swapped!.textContent).not.toContain(': Foo')
    expect(swapped!.textContent).toContain('bar')
    expect(consoleErrorSpy).not.toHaveBeenCalled()
  })

  it('transpiles a text/tsx block (TS + JSX) into React.createElement calls', () => {
    document.body.innerHTML =
      '<script type="text/tsx">const App = () => <div className="x">{(1 as number)}</div>;</script>'
    runAutoTranspile()

    expect(document.querySelector('script[type="text/tsx"]')).toBeNull()
    const swapped = document.querySelector('script:not([type])')
    expect(swapped).not.toBeNull()
    // JSX must be transformed; `as number` must be stripped.
    expect(swapped!.textContent).toContain('React.createElement')
    expect(swapped!.textContent).not.toContain('as number')
    expect(swapped!.textContent).not.toContain('<div')
    expect(consoleErrorSpy).not.toHaveBeenCalled()
  })

  it('leaves plain JavaScript script blocks untouched', () => {
    document.body.innerHTML =
      '<script>window.__plain = 42;</script><script type="text/typescript">const x: number = 1;</script>'
    runAutoTranspile()

    // The plain JS block is not a TS/TSX type — it must remain in the DOM verbatim.
    const plain = Array.from(document.querySelectorAll('script')).find((s) =>
      (s.textContent || '').includes('__plain'),
    )
    expect(plain).toBeDefined()
    expect(plain!.getAttribute('type')).toBeNull()
    expect(plain!.textContent).toContain('window.__plain = 42;')
    // And the plain block still contains its source unmodified (not re-emitted).
    expect(plain!.textContent).toBe('window.__plain = 42;')
  })

  it('logs a console.error when a TS block has a syntax error (does not throw)', () => {
    document.body.innerHTML =
      '<script type="text/typescript">const broken: = ;;;function (</script>'
    expect(() => runAutoTranspile()).not.toThrow()
    expect(consoleErrorSpy).toHaveBeenCalled()
    const [msg] = consoleErrorSpy.mock.calls[0]
    expect(String(msg)).toContain('Sucrase transpile failed')
  })

  it('logs a console.error and bails gracefully when Sucrase is unavailable', () => {
    delete (globalThis as unknown as { Sucrase?: unknown }).Sucrase
    document.body.innerHTML = '<script type="text/typescript">const x: number = 1;</script>'
    expect(() => runAutoTranspile()).not.toThrow()
    expect(consoleErrorSpy).toHaveBeenCalled()
    // The TS block is left in place (not silently dropped).
    expect(document.querySelector('script[type="text/typescript"]')).not.toBeNull()
  })
})
