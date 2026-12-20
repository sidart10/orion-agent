/**
 * HtmlPreview src rewriting tests
 * Phase 3.5: Canvas Production Overhaul
 *
 * Tests the resolveLocalMediaSrcs function exported from HtmlPreview.tsx.
 * The function is exported for direct testing — no component mounting needed.
 *
 * The function rewrites relative `src` attributes on <img>, <video>,
 * and <source> tags to resolve local file paths via Tauri's asset protocol.
 */

import { describe, test, it, expect, vi, beforeEach } from 'vitest'

// ── Mock convertFileSrc ──────────────────────────────────────────────

const mockConvertFileSrc = vi.fn((path: string) => `asset://localhost/${encodeURIComponent(path)}`)

vi.mock('@tauri-apps/api/core', () => ({
  convertFileSrc: (...args: [string]) => mockConvertFileSrc(...args),
  invoke: vi.fn(),
}))

// ── Import the actual function from HtmlPreview ─────────────────────
// The function is exported for testing. We test the real implementation
// rather than a reimplementation to avoid silent divergence.
import { resolveLocalMediaSrcs } from '@/components/canvas/editors/HtmlPreview'

// ── Tests ────────────────────────────────────────────────────────────

describe('resolveLocalMediaSrcs', () => {
  const filePath = '/Users/example/Orion/Projects/demo/index.html'

  beforeEach(() => {
    vi.clearAllMocks()
    mockConvertFileSrc.mockImplementation((path: string) => `asset://localhost/${encodeURIComponent(path)}`)
  })

  test('HTML with relative <img src="images/photo.png"> -> src gets resolved', () => {
    const html = '<img src="images/photo.png" alt="Photo">'
    const result = resolveLocalMediaSrcs(html, filePath)

    expect(mockConvertFileSrc).toHaveBeenCalledWith('/Users/example/Orion/Projects/demo/images/photo.png')
    expect(result).toContain('asset://localhost/')
    expect(result).not.toContain('"images/photo.png"')
    expect(result).toContain('alt="Photo"')
  })

  test('HTML with absolute <img src="https://example.com/photo.png"> -> left unchanged', () => {
    const html = '<img src="https://example.com/photo.png" alt="Remote">'
    const result = resolveLocalMediaSrcs(html, filePath)

    expect(result).toBe(html)
    expect(mockConvertFileSrc).not.toHaveBeenCalled()
  })

  test('HTML with <video src="clip.mp4"> -> resolved', () => {
    const html = '<video src="clip.mp4" controls></video>'
    const result = resolveLocalMediaSrcs(html, filePath)

    expect(mockConvertFileSrc).toHaveBeenCalledWith('/Users/example/Orion/Projects/demo/clip.mp4')
    expect(result).toContain('asset://localhost/')
    expect(result).not.toContain('"clip.mp4"')
    expect(result).toContain('controls')
  })

  test('HTML with <source src="audio.mp3"> -> resolved', () => {
    const html = '<source src="audio.mp3" type="audio/mpeg">'
    const result = resolveLocalMediaSrcs(html, filePath)

    expect(mockConvertFileSrc).toHaveBeenCalledWith('/Users/example/Orion/Projects/demo/audio.mp3')
    expect(result).toContain('asset://localhost/')
    expect(result).not.toContain('"audio.mp3"')
    expect(result).toContain('type="audio/mpeg"')
  })

  test('HTML with <a href="page.html"> -> NOT affected (only img/video/source)', () => {
    const html = '<a href="page.html">Click me</a>'
    const result = resolveLocalMediaSrcs(html, filePath)

    expect(result).toBe(html)
    expect(mockConvertFileSrc).not.toHaveBeenCalled()
  })

  test('HTML with <img src="data:image/png;base64,..."> -> left unchanged', () => {
    const html = '<img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAUA">'
    const result = resolveLocalMediaSrcs(html, filePath)

    expect(result).toBe(html)
    expect(mockConvertFileSrc).not.toHaveBeenCalled()
  })

  test('HTML with <img src="asset://..."> -> left unchanged', () => {
    const html = '<img src="asset://localhost/Users/example/photo.jpg">'
    const result = resolveLocalMediaSrcs(html, filePath)

    expect(result).toBe(html)
    expect(mockConvertFileSrc).not.toHaveBeenCalled()
  })

  test('HTML without any media tags -> returned as-is', () => {
    const html = '<div><h1>Hello World</h1><p>No media here</p></div>'
    const result = resolveLocalMediaSrcs(html, filePath)

    expect(result).toBe(html)
    expect(mockConvertFileSrc).not.toHaveBeenCalled()
  })

  test('HTML with http:// src -> left unchanged', () => {
    const html = '<img src="http://example.com/image.png">'
    const result = resolveLocalMediaSrcs(html, filePath)

    expect(result).toBe(html)
    expect(mockConvertFileSrc).not.toHaveBeenCalled()
  })

  test('HTML with blob: src -> left unchanged', () => {
    const html = '<img src="blob:http://localhost:3000/abc-123">'
    const result = resolveLocalMediaSrcs(html, filePath)

    expect(result).toBe(html)
    expect(mockConvertFileSrc).not.toHaveBeenCalled()
  })

  test('HTML with protocol-relative // src -> left unchanged', () => {
    const html = '<img src="//cdn.example.com/image.png">'
    const result = resolveLocalMediaSrcs(html, filePath)

    expect(result).toBe(html)
    expect(mockConvertFileSrc).not.toHaveBeenCalled()
  })

  test('multiple media tags in same HTML -> all relative srcs resolved', () => {
    const html = `
      <img src="photo1.jpg" alt="A">
      <img src="https://remote.com/b.png" alt="B">
      <video src="clip.mp4"></video>
      <source src="track.ogg">
    `
    const result = resolveLocalMediaSrcs(html, filePath)

    // 3 relative paths resolved (photo1.jpg, clip.mp4, track.ogg)
    expect(mockConvertFileSrc).toHaveBeenCalledTimes(3)
    expect(mockConvertFileSrc).toHaveBeenCalledWith('/Users/example/Orion/Projects/demo/photo1.jpg')
    expect(mockConvertFileSrc).toHaveBeenCalledWith('/Users/example/Orion/Projects/demo/clip.mp4')
    expect(mockConvertFileSrc).toHaveBeenCalledWith('/Users/example/Orion/Projects/demo/track.ogg')

    // Remote URL left unchanged
    expect(result).toContain('"https://remote.com/b.png"')
  })

  test('nested directory relative paths are resolved correctly', () => {
    const html = '<img src="../assets/bg.png">'
    const result = resolveLocalMediaSrcs(html, filePath)

    // The dir is /Users/example/Orion/Projects/demo, so the resolved path is:
    expect(mockConvertFileSrc).toHaveBeenCalledWith('/Users/example/Orion/Projects/demo/../assets/bg.png')
    expect(result).toContain('asset://localhost/')
  })

  test('<link> and <script> tags are NOT affected', () => {
    const html = '<link rel="stylesheet" href="style.css"><script src="app.js"></script>'
    const result = resolveLocalMediaSrcs(html, filePath)

    expect(result).toBe(html)
    expect(mockConvertFileSrc).not.toHaveBeenCalled()
  })

  test('self-closing <img/> tags are handled', () => {
    const html = '<img src="icon.svg" />'
    const result = resolveLocalMediaSrcs(html, filePath)

    expect(mockConvertFileSrc).toHaveBeenCalledWith('/Users/example/Orion/Projects/demo/icon.svg')
    expect(result).toContain('asset://localhost/')
  })

  test('img with other attributes before src still matches', () => {
    const html = '<img alt="test" class="hero" src="banner.webp">'
    const result = resolveLocalMediaSrcs(html, filePath)

    expect(mockConvertFileSrc).toHaveBeenCalledWith('/Users/example/Orion/Projects/demo/banner.webp')
    expect(result).toContain('asset://localhost/')
    expect(result).toContain('alt="test"')
    expect(result).toContain('class="hero"')
  })

  test("single-quoted src='path' is also resolved", () => {
    const html = "<img src='photos/sunset.jpg' alt='Sunset'>"
    const result = resolveLocalMediaSrcs(html, filePath)

    expect(mockConvertFileSrc).toHaveBeenCalledWith('/Users/example/Orion/Projects/demo/photos/sunset.jpg')
    expect(result).toContain('asset://localhost/')
    expect(result).not.toContain("'photos/sunset.jpg'")
    expect(result).toContain("alt='Sunset'")
  })

  test('mixed single and double quoted srcs are both resolved', () => {
    const html = `<img src="double.png"><img src='single.png'>`
    const result = resolveLocalMediaSrcs(html, filePath)

    expect(mockConvertFileSrc).toHaveBeenCalledTimes(2)
    expect(mockConvertFileSrc).toHaveBeenCalledWith('/Users/example/Orion/Projects/demo/double.png')
    expect(mockConvertFileSrc).toHaveBeenCalledWith('/Users/example/Orion/Projects/demo/single.png')
  })

  // ── IMPL-001 expanded branches (absolute, file://, poster, srcset, css url) ──
  // NOTE: assertions use `it(` (Vitest alias for `test`) per convergence criterion.

  describe('IMPL-001: expanded path branches', () => {
    // ── Branch 2: absolute Unix path ──────────────────────────────────────
    it('absolute Unix <img src="/Users/example/Orion/.../photo.png"> -> convertFileSrc(path) verbatim', () => {
      const abs = '/Users/example/Orion/vaults/uid/Resources/media/images/foo.png'
      const html = `<img src="${abs}" alt="Abs">`
      const result = resolveLocalMediaSrcs(html, filePath)

      // Absolute path passed straight through (NOT joined with baseDir).
      expect(mockConvertFileSrc).toHaveBeenCalledWith(abs)
      expect(result).toContain('asset://localhost/')
      expect(result).not.toContain(`"${abs}"`)
      expect(result).toContain('alt="Abs"')
    })

    // ── Branch 3: file:// URL ─────────────────────────────────────────────
    it('file:// <img src="file:///Users/example/photo.png"> -> prefix stripped then resolved', () => {
      const html = '<img src="file:///Users/example/Orion/photo.png">'
      const result = resolveLocalMediaSrcs(html, filePath)

      // file:// prefix stripped → /Users/example/Orion/photo.png
      expect(mockConvertFileSrc).toHaveBeenCalledWith('/Users/example/Orion/photo.png')
      expect(result).toContain('asset://localhost/')
      expect(result).not.toContain('file://')
    })

    // ── Branch 4: <video poster="..."> ────────────────────────────────────
    it('<video poster="thumb.png"> relative poster -> resolved', () => {
      const html = '<video poster="thumb.png" controls></video>'
      const result = resolveLocalMediaSrcs(html, filePath)

      expect(mockConvertFileSrc).toHaveBeenCalledWith('/Users/example/Orion/Projects/demo/thumb.png')
      expect(result).toContain('asset://localhost/')
      expect(result).not.toContain('"thumb.png"')
      expect(result).toContain('controls')
    })

    it("<video poster='./thumb.png'> single-quoted poster -> resolved", () => {
      const html = "<video poster='./thumb.png'></video>"
      const result = resolveLocalMediaSrcs(html, filePath)

      expect(mockConvertFileSrc).toHaveBeenCalledWith('/Users/example/Orion/Projects/demo/./thumb.png')
      expect(result).toContain('asset://localhost/')
    })

    it('<video poster="https://cdn.example.com/p.png"> remote poster -> left unchanged', () => {
      const html = '<video poster="https://cdn.example.com/p.png"></video>'
      const result = resolveLocalMediaSrcs(html, filePath)

      expect(result).toBe(html)
      expect(mockConvertFileSrc).not.toHaveBeenCalled()
    })

    // ── Branch 5: <img srcset="..."> descriptor list ──────────────────────
    it('srcset with density descriptors (1x/2x) -> each URL resolved, descriptors preserved', () => {
      const html = '<img srcset="small.png 1x, large.png 2x" src="small.png">'
      const result = resolveLocalMediaSrcs(html, filePath)

      // small.png appears in BOTH srcset and src → resolved in each context.
      expect(mockConvertFileSrc).toHaveBeenCalledWith('/Users/example/Orion/Projects/demo/small.png')
      expect(mockConvertFileSrc).toHaveBeenCalledWith('/Users/example/Orion/Projects/demo/large.png')
      // Density descriptors preserved verbatim.
      expect(result).toContain(' 1x')
      expect(result).toContain(' 2x')
      expect(result).toContain('asset://localhost/')
    })

    it('srcset with width descriptors (480w/800w) -> URLs resolved, widths preserved', () => {
      const html = '<img srcset="a.png 480w, b.png 800w">'
      const result = resolveLocalMediaSrcs(html, filePath)

      expect(mockConvertFileSrc).toHaveBeenCalledWith('/Users/example/Orion/Projects/demo/a.png')
      expect(mockConvertFileSrc).toHaveBeenCalledWith('/Users/example/Orion/Projects/demo/b.png')
      expect(result).toContain(' 480w')
      expect(result).toContain(' 800w')
    })

    it('srcset entry without descriptor -> bare URL resolved', () => {
      const html = '<img srcset="only.png">'
      const result = resolveLocalMediaSrcs(html, filePath)

      expect(mockConvertFileSrc).toHaveBeenCalledWith('/Users/example/Orion/Projects/demo/only.png')
      expect(result).toContain('asset://localhost/')
    })

    it('srcset with mixed local + remote -> only local resolved, remote left intact', () => {
      const html = '<img srcset="local.png 1x, https://cdn.example.com/remote.png 2x">'
      const result = resolveLocalMediaSrcs(html, filePath)

      expect(mockConvertFileSrc).toHaveBeenCalledTimes(1)
      expect(mockConvertFileSrc).toHaveBeenCalledWith('/Users/example/Orion/Projects/demo/local.png')
      expect(result).toContain('https://cdn.example.com/remote.png 2x')
    })

    // ── Branch 6: CSS url() inside <style> + style="" ─────────────────────
    it('<style> block url(bg.png) -> resolved', () => {
      const html = '<style>.hero { background: url(bg.png); }</style>'
      const result = resolveLocalMediaSrcs(html, filePath)

      expect(mockConvertFileSrc).toHaveBeenCalledWith('/Users/example/Orion/Projects/demo/bg.png')
      expect(result).toContain('asset://localhost/')
      expect(result).not.toContain('url(bg.png)')
    })

    it('<style> url() with single + double quotes both resolved, quote style preserved', () => {
      const html = `<style>.a{background:url('q1.png')}.b{background:url("q2.png")}</style>`
      const result = resolveLocalMediaSrcs(html, filePath)

      expect(mockConvertFileSrc).toHaveBeenCalledWith('/Users/example/Orion/Projects/demo/q1.png')
      expect(mockConvertFileSrc).toHaveBeenCalledWith('/Users/example/Orion/Projects/demo/q2.png')
      // Quotes preserved around the rewritten URL.
      expect(result).toContain("url('asset://localhost/")
      expect(result).toContain('url("asset://localhost/')
    })

    it('inline style="background:url(inline.png)" attribute -> resolved', () => {
      const html = '<div style="background: url(inline.png)"></div>'
      const result = resolveLocalMediaSrcs(html, filePath)

      expect(mockConvertFileSrc).toHaveBeenCalledWith('/Users/example/Orion/Projects/demo/inline.png')
      expect(result).toContain('asset://localhost/')
    })

    it('CSS url() with remote/data URLs -> left unchanged', () => {
      const html = `<style>.a{background:url(https://cdn.x/y.png)}.b{background:url(data:image/png;base64,AAAA)}</style>`
      const result = resolveLocalMediaSrcs(html, filePath)

      expect(result).toBe(html)
      expect(mockConvertFileSrc).not.toHaveBeenCalled()
    })

    // ── FIND-013 anti-test: url() inside <script> JS string MUST NOT rewrite ──
    it('FIND-013: <script>const url = url(\'foo.png\')</script> -> NOT rewritten', () => {
      const html = "<script>const url = url('foo.png')</script>"
      const result = resolveLocalMediaSrcs(html, filePath)

      expect(result).toBe(html)
      expect(mockConvertFileSrc).not.toHaveBeenCalled()
    })

    it('FIND-013: url() in <script> NOT rewritten but url() in adjacent <style> IS', () => {
      const html =
        "<style>.x{background:url(real.png)}</style>" +
        "<script>const s = \"url(fake.png)\";</script>"
      const result = resolveLocalMediaSrcs(html, filePath)

      // Only the <style> url() is resolved.
      expect(mockConvertFileSrc).toHaveBeenCalledTimes(1)
      expect(mockConvertFileSrc).toHaveBeenCalledWith('/Users/example/Orion/Projects/demo/real.png')
      // The JS string literal is untouched.
      expect(result).toContain('"url(fake.png)"')
    })

    // ── byte-identity / convertFileSrc reconciliation note ────────────────
    it('absolute path resolution matches buildAssetUrl input contract (FIND-012)', () => {
      // buildAssetUrl(abs) = 'http://asset.localhost/' + encodeURIComponent(abs).
      // The renderer convertFileSrc(abs) yields the same on macOS/Windows. Here we
      // verify the INPUT to convertFileSrc is the unmodified absolute path — the
      // single load-bearing requirement for byte-identity with the sidecar.
      const abs = '/Users/example/Orion/vaults/uid/Resources/media/images/x.png'
      const html = `<img src="${abs}">`
      resolveLocalMediaSrcs(html, filePath)

      expect(mockConvertFileSrc).toHaveBeenCalledWith(abs)
      // Sanity: the input is passed verbatim (no baseDir prefix, no encoding here).
      const callArg = mockConvertFileSrc.mock.calls[0][0]
      expect(callArg).toBe(abs)
    })
  })
})
