import { describe, it, expect } from 'vitest'
import {
  extractStreamingHtmlInput,
  extractTopLevelStringField,
} from '@/lib/canvas/partial-tool-input'

/**
 * Exhaustive coverage for the partial-JSON canvas-tool-input extractor.
 *
 * The canvas html tool input is a FLAT object:
 *   {"action":"html","title":"..","html":"<!DOCTYPE html>.."}
 * fed to us as a growing buffer that is usually truncated mid-value.
 */
describe('extractTopLevelStringField', () => {
  it('returns undefined when the key is absent', () => {
    expect(extractTopLevelStringField('{"action":"html"}', 'html')).toBeUndefined()
    expect(extractTopLevelStringField('{"foo":"bar"}', 'title')).toBeUndefined()
  })

  it('returns undefined for an empty buffer', () => {
    expect(extractTopLevelStringField('', 'html')).toBeUndefined()
  })

  it('returns undefined for a lone opening brace', () => {
    expect(extractTopLevelStringField('{', 'html')).toBeUndefined()
  })

  it('returns undefined when the key token has arrived but the colon has not', () => {
    expect(extractTopLevelStringField('{"html"', 'html')).toBeUndefined()
    expect(extractTopLevelStringField('{"html" ', 'html')).toBeUndefined()
  })

  it('returns undefined when the colon arrived but the value string has not started', () => {
    expect(extractTopLevelStringField('{"html":', 'html')).toBeUndefined()
    expect(extractTopLevelStringField('{"html": ', 'html')).toBeUndefined()
  })

  it('returns the empty string once the value string has opened but no chars yet', () => {
    expect(extractTopLevelStringField('{"html":"', 'html')).toBe('')
  })

  it('extracts a value that is still streaming (mid-value, no closing quote)', () => {
    expect(extractTopLevelStringField('{"html":"<!DOCTYPE htm', 'html')).toBe('<!DOCTYPE htm')
  })

  it('extracts a complete value (closing quote reached)', () => {
    expect(extractTopLevelStringField('{"html":"<p>hi</p>"}', 'html')).toBe('<p>hi</p>')
  })

  it('does NOT mistake a partial key token for a complete one', () => {
    // The buffer ends inside the key name itself.
    expect(extractTopLevelStringField('{"htm', 'html')).toBeUndefined()
    expect(extractTopLevelStringField('{"ht', 'html')).toBeUndefined()
  })

  it('tolerates a backslash sitting at the very edge of the buffer (incomplete escape)', () => {
    // Trailing lone backslash = an escape whose second char has not arrived.
    const r = extractTopLevelStringField('{"html":"a\\', 'html')
    expect(r).toBe('a')
  })
})

describe('extractTopLevelStringField — escape sequences', () => {
  it('decodes \\" (escaped quote) without ending the value', () => {
    expect(extractTopLevelStringField('{"html":"say \\"hi\\""}', 'html')).toBe('say "hi"')
  })

  it('decodes \\\\ (escaped backslash)', () => {
    expect(extractTopLevelStringField('{"html":"a\\\\b"}', 'html')).toBe('a\\b')
  })

  it('decodes \\/ (escaped solidus)', () => {
    expect(extractTopLevelStringField('{"html":"</div\\/>"}', 'html')).toBe('</div/>')
  })

  it('decodes \\n \\t \\r \\b \\f (control escapes)', () => {
    expect(extractTopLevelStringField('{"html":"a\\nb"}', 'html')).toBe('a\nb')
    expect(extractTopLevelStringField('{"html":"a\\tb"}', 'html')).toBe('a\tb')
    expect(extractTopLevelStringField('{"html":"a\\rb"}', 'html')).toBe('a\rb')
    expect(extractTopLevelStringField('{"html":"a\\bb"}', 'html')).toBe('a\bb')
    expect(extractTopLevelStringField('{"html":"a\\fb"}', 'html')).toBe('a\fb')
  })

  it('decodes a \\uXXXX BMP escape', () => {
    // é = é, — = em dash
    expect(extractTopLevelStringField('{"html":"caf\\u00e9"}', 'html')).toBe('café')
    expect(extractTopLevelStringField('{"html":"a\\u2014b"}', 'html')).toBe('a—b')
  })

  it('decodes a \\uXXXX\\uXXXX surrogate pair into one astral codepoint', () => {
    // U+1F600 GRINNING FACE = 😀
    expect(extractTopLevelStringField('{"html":"\\ud83d\\ude00"}', 'html')).toBe('\u{1F600}')
    expect(extractTopLevelStringField('{"html":"x\\ud83d\\ude00y"}', 'html')).toBe('x\u{1F600}y')
  })

  it('treats a truncated \\uXXXX escape at the buffer edge as pending', () => {
    // Only "\u00e" present — last hex digit not yet streamed. The incomplete
    // escape is held back so the decoded value never emits a half-formed char.
    expect(extractTopLevelStringField('{"html":"caf\\u00e', 'html')).toBe('caf')
    expect(extractTopLevelStringField('{"html":"caf\\u', 'html')).toBe('caf')
    expect(extractTopLevelStringField('{"html":"caf\\', 'html')).toBe('caf')
  })

  it('holds back a high surrogate until its low half arrives', () => {
    // High surrogate present, low half not yet streamed => pending.
    expect(extractTopLevelStringField('{"html":"x\\ud83d', 'html')).toBe('x')
    expect(extractTopLevelStringField('{"html":"x\\ud83d\\ud', 'html')).toBe('x')
  })
})

describe('extractTopLevelStringField — depth-0 safety / adversarial', () => {
  it('does NOT false-match a key substring that appears INSIDE another value', () => {
    // The `title` value literally contains the substring "html" (quoted).
    // The real top-level html key comes AFTER. The extractor must return the
    // real top-level html, never the substring inside the title value.
    const buf = '{"action":"html","title":"the \\"html\\" lane","html":"<p>real</p>"}'
    expect(extractTopLevelStringField(buf, 'title')).toBe('the "html" lane')
    expect(extractTopLevelStringField(buf, 'html')).toBe('<p>real</p>')
  })

  it('returns undefined for html when only the title (which contains "html") has streamed so far', () => {
    // Buffer truncated mid-title — the top-level html key has not appeared yet.
    // A naive indexOf('"html"') would false-match the substring in the title.
    const buf = '{"action":"html","title":"the \\"html\\" lane'
    expect(extractTopLevelStringField(buf, 'html')).toBeUndefined()
  })

  it('does not match a key that only appears nested inside a non-top-level object', () => {
    // `html` only appears as a nested key; there is no top-level html field.
    const buf = '{"action":"open_file","metadata":{"html":"nested"}}'
    expect(extractTopLevelStringField(buf, 'html')).toBeUndefined()
  })

  it('matches the top-level key even when a same-named key is nested elsewhere', () => {
    const buf = '{"spec":{"title":"nested"},"title":"top"}'
    expect(extractTopLevelStringField(buf, 'title')).toBe('top')
  })
})

describe('extractStreamingHtmlInput', () => {
  it('returns {} for an empty buffer', () => {
    expect(extractStreamingHtmlInput('')).toEqual({})
  })

  it('returns {} for a lone opening brace', () => {
    expect(extractStreamingHtmlInput('{')).toEqual({})
  })

  it('extracts action/title/html when complete (action-before-html ordering)', () => {
    const buf = '{"action":"html","title":"My Page","html":"<!DOCTYPE html><p>hi</p>"}'
    expect(extractStreamingHtmlInput(buf)).toEqual({
      action: 'html',
      title: 'My Page',
      html: '<!DOCTYPE html><p>hi</p>',
    })
  })

  it('extracts fields regardless of key ordering (html-before-action)', () => {
    const buf = '{"html":"<p>body</p>","action":"html","title":"T"}'
    expect(extractStreamingHtmlInput(buf)).toEqual({
      html: '<p>body</p>',
      action: 'html',
      title: 'T',
    })
  })

  it('extracts only what has streamed so far (action present, html still arriving)', () => {
    const buf = '{"action":"html","title":"My Page","html":"<!DOCTYPE htm'
    expect(extractStreamingHtmlInput(buf)).toEqual({
      action: 'html',
      title: 'My Page',
      html: '<!DOCTYPE htm',
    })
  })

  it('omits keys that have not appeared yet', () => {
    // Only action present so far.
    expect(extractStreamingHtmlInput('{"action":"html"')).toEqual({ action: 'html' })
    // action + opening of html value -> empty html string is extractable.
    expect(extractStreamingHtmlInput('{"action":"html","html":"')).toEqual({
      action: 'html',
      html: '',
    })
  })

  it('handles trailing comma + extra fields after html without throwing', () => {
    const buf = '{"action":"html","html":"<p>x</p>","title":"T","filePath":"/tmp/a.html"}'
    expect(extractStreamingHtmlInput(buf)).toEqual({
      action: 'html',
      html: '<p>x</p>',
      title: 'T',
    })
  })

  it('never throws on malformed / non-object input', () => {
    expect(() => extractStreamingHtmlInput('not json at all')).not.toThrow()
    expect(extractStreamingHtmlInput('not json at all')).toEqual({})
    expect(() => extractStreamingHtmlInput('[1,2,3]')).not.toThrow()
    expect(() => extractStreamingHtmlInput('{{{{')).not.toThrow()
  })

  it('adversarial: a title containing "html" never corrupts the real html field', () => {
    const buf = '{"action":"html","title":"the \\"html\\" lane","html":"<main>real body</main>"}'
    expect(extractStreamingHtmlInput(buf)).toEqual({
      action: 'html',
      title: 'the "html" lane',
      html: '<main>real body</main>',
    })
  })
})

describe('extractStreamingHtmlInput — monotonic-growth property', () => {
  it('decoded html is non-decreasing across successive prefixes and equals the final value when complete', () => {
    // A realistic canvas html tool-input JSON, with escapes the decoder must
    // handle: \n, \", \/, \uXXXX, a surrogate pair, and \t.
    const finalInput = {
      action: 'html',
      title: 'Café \u{1F600} — "Special" </report>',
      html:
        '<!DOCTYPE html>\n<html>\n  <head><title>Café \u{1F600}</title></head>\n' +
        '  <body>\n    <h1>Hello "World"</h1>\n    <p>Path: a\\b\\c and a\tab</p>\n' +
        '    <div class="lane">the "html" lane</div>\n    <p>End <\/p>\n  </body>\n</html>',
    }
    // Serialize exactly as Claude would assemble it from input_json_delta.
    const fullJson = JSON.stringify(finalInput)

    let prevHtmlLen = 0
    let sawAnyHtml = false

    // Feed every prefix length 0..N.
    for (let len = 0; len <= fullJson.length; len += 1) {
      const prefix = fullJson.slice(0, len)
      const result = extractStreamingHtmlInput(prefix)

      // Must never throw and must always return an object.
      expect(typeof result).toBe('object')

      if (result.html !== undefined) {
        sawAnyHtml = true
        // The decoded partial html must be a PREFIX of the final html...
        expect(finalInput.html.startsWith(result.html)).toBe(true)
        // ...and must never shrink as more bytes arrive.
        expect(result.html.length).toBeGreaterThanOrEqual(prevHtmlLen)
        prevHtmlLen = result.html.length
      }
    }

    // The full buffer must converge EXACTLY to the final decoded values.
    expect(sawAnyHtml).toBe(true)
    const finalResult = extractStreamingHtmlInput(fullJson)
    expect(finalResult).toEqual({
      action: finalInput.action,
      title: finalInput.title,
      html: finalInput.html,
    })
  })

  it('title (with astral + quotes) also converges monotonically over prefixes', () => {
    const finalInput = { action: 'html', title: 'Hi \u{1F389} "quoted" /slash', html: '<p>x</p>' }
    const fullJson = JSON.stringify(finalInput)

    let prevTitleLen = 0
    for (let len = 0; len <= fullJson.length; len += 1) {
      const result = extractStreamingHtmlInput(fullJson.slice(0, len))
      if (result.title !== undefined) {
        expect(finalInput.title.startsWith(result.title)).toBe(true)
        expect(result.title.length).toBeGreaterThanOrEqual(prevTitleLen)
        prevTitleLen = result.title.length
      }
    }
    expect(extractStreamingHtmlInput(fullJson).title).toBe(finalInput.title)
  })
})
