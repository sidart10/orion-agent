/**
 * Library in-place editing — the frontmatter round-trip invariant the
 * MarkdownFileEditor relies on: Tiptap edits the BODY only, and the save is
 * `fmRaw + editedBody`, so `splitRawFrontmatter` must reassemble losslessly
 * (`fmRaw + body === text`) for every input shape.
 */

import { describe, test, expect } from 'vitest'
import { splitRawFrontmatter } from '@/components/markdown/frontmatter'

describe('splitRawFrontmatter', () => {
  test('splits the raw block verbatim, fences + trailing newline included', () => {
    const text = '---\ntitle: "Decision"\ndate: 2026-03-23\n---\n# Body\n\nText.\n'
    const { fmRaw, body } = splitRawFrontmatter(text)
    expect(fmRaw).toBe('---\ntitle: "Decision"\ndate: 2026-03-23\n---\n')
    expect(body).toBe('# Body\n\nText.\n')
  })

  test('lossless reassembly: fmRaw + body === text', () => {
    const cases = [
      '---\na: 1\n---\nbody',
      '---\r\na: 1\r\n---\r\nbody with crlf',
      'no frontmatter at all\n---\nnot a leading block\n---\n',
      '',
      '---\nonly: frontmatter\n---\n',
      '# Heading first\n\n---\n\nthematic break, not frontmatter\n',
    ]
    for (const text of cases) {
      const { fmRaw, body } = splitRawFrontmatter(text)
      expect(fmRaw + body).toBe(text)
    }
  })

  test('no frontmatter → empty fmRaw, whole doc as body', () => {
    const { fmRaw, body } = splitRawFrontmatter('# Just markdown\n')
    expect(fmRaw).toBe('')
    expect(body).toBe('# Just markdown\n')
  })

  test('edited body re-attaches under the untouched frontmatter', () => {
    const original = '---\nname: note\n---\nold body\n'
    const { fmRaw } = splitRawFrontmatter(original)
    const saved = fmRaw + 'new body from Tiptap\n'
    expect(saved).toBe('---\nname: note\n---\nnew body from Tiptap\n')
    // The frontmatter survives byte-for-byte.
    expect(splitRawFrontmatter(saved).fmRaw).toBe(fmRaw)
  })
})
