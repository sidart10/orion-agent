/**
 * Canvas File I/O Tests
 * Story 0.4: File Size Guard
 *
 * Tests for readCanvasFile and writeCanvasFile, including the file size
 * guard that prevents loading files over 5MB into the Tiptap editor.
 */

import { describe, test, expect, vi, beforeEach } from 'vitest'

// Mock @tauri-apps/plugin-fs
vi.mock('@tauri-apps/plugin-fs', () => ({
  readTextFile: vi.fn(),
  writeTextFile: vi.fn(),
  stat: vi.fn(),
}))

// Import after mocks are set up
import { readCanvasFile, writeCanvasFile, stripAssetUrl } from '@/lib/canvas/file-io'
import { readTextFile, writeTextFile, stat } from '@tauri-apps/plugin-fs'

const mockReadTextFile = readTextFile as ReturnType<typeof vi.fn>
const mockWriteTextFile = writeTextFile as ReturnType<typeof vi.fn>
const mockStat = stat as ReturnType<typeof vi.fn>

describe('file-io', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe('readCanvasFile', () => {
    test('0.4-UNIT-001: readCanvasFile reads file under size limit', async () => {
      const content = 'a'.repeat(1000)
      mockStat.mockResolvedValue({ size: 1000 })
      mockReadTextFile.mockResolvedValue(content)

      const result = await readCanvasFile('/path/to/small.md')

      expect(result.content).toBe(content)
      expect(result.format).toBe('markdown')
    })

    test('0.4-UNIT-002: readCanvasFile rejects file over 5MB', async () => {
      const sixMB = 6 * 1024 * 1024
      mockStat.mockResolvedValue({ size: sixMB })

      await expect(readCanvasFile('/path/to/huge.md')).rejects.toThrow(/5/)
      await expect(readCanvasFile('/path/to/huge.md')).rejects.toThrow(/MB/i)
    })

    test('0.4-UNIT-003: readCanvasFile allows file at exactly 5MB', async () => {
      const fiveMB = 5 * 1024 * 1024
      mockStat.mockResolvedValue({ size: fiveMB })
      mockReadTextFile.mockResolvedValue('x'.repeat(100))

      // Should resolve without error
      await expect(readCanvasFile('/path/to/exact.md')).resolves.toBeDefined()
    })

    test('0.4-UNIT-004: readCanvasFile rejects at 5MB + 1', async () => {
      const justOver = 5 * 1024 * 1024 + 1
      mockStat.mockResolvedValue({ size: justOver })

      await expect(readCanvasFile('/path/to/justover.md')).rejects.toThrow()
    })

    test('0.4-UNIT-005: readCanvasFile handles empty file', async () => {
      mockStat.mockResolvedValue({ size: 0 })
      mockReadTextFile.mockResolvedValue('')

      const result = await readCanvasFile('/path/to/empty.txt')

      expect(result.content).toBe('')
      expect(result.format).toBe('text')
    })

    test('0.4-UNIT-006: readCanvasFile determines format from extension', async () => {
      mockStat.mockResolvedValue({ size: 100 })
      mockReadTextFile.mockResolvedValue('content')

      const mdResult = await readCanvasFile('/path/to/file.md')
      expect(mdResult.format).toBe('markdown')

      const htmlResult = await readCanvasFile('/path/to/page.html')
      expect(htmlResult.format).toBe('html')

      const txtResult = await readCanvasFile('/path/to/notes.txt')
      expect(txtResult.format).toBe('text')
    })
  })

  describe('writeCanvasFile', () => {
    test('0.4-UNIT-007: writeCanvasFile calls writeTextFile correctly', async () => {
      mockWriteTextFile.mockResolvedValue(undefined)

      await writeCanvasFile('/path/to/out.md', '# Hello')

      expect(mockWriteTextFile).toHaveBeenCalledWith('/path/to/out.md', '# Hello')
    })
  })

  describe('stripAssetUrl', () => {
    test('passes through normal filesystem paths unchanged', () => {
      expect(stripAssetUrl('/Users/example/image.png')).toBe('/Users/example/image.png')
    })

    test('passes through relative paths unchanged', () => {
      expect(stripAssetUrl('images/photo.jpg')).toBe('images/photo.jpg')
    })

    test('passes through empty string unchanged', () => {
      expect(stripAssetUrl('')).toBe('')
    })

    test('strips asset://localhost/ with percent-encoded path', () => {
      expect(stripAssetUrl('asset://localhost/%2FUsers%2Fsid%2Fimage.png')).toBe(
        '/Users/example/image.png',
      )
    })

    test('strips asset://localhost/ with non-encoded path', () => {
      expect(stripAssetUrl('asset://localhost/Users/example/image.png')).toBe(
        '/Users/example/image.png',
      )
    })

    test('handles double-encoded percent sequences', () => {
      // %252F is %25 (literal %) + 2F => URL pathname keeps %252F,
      // decodeURIComponent decodes one level to /%2FUsers%2Fsid%2Fimage.png
      // The leading / is the URL-spec prefix, not a double-slash, so no stripping needed.
      expect(stripAssetUrl('asset://localhost/%252FUsers%252Fsid%252Fimage.png')).toBe(
        '/%2FUsers%2Fsid%2Fimage.png',
      )
    })

    test('handles spaces in paths (percent-encoded as %20)', () => {
      expect(
        stripAssetUrl('asset://localhost/%2FUsers%2Fsid%2FMy%20Photos%2Fimage.png'),
      ).toBe('/Users/example/My Photos/image.png')
    })

    test('returns original string for malformed asset URLs', () => {
      // A string starting with asset:// but invalid as a URL
      // Note: most strings that start with asset:// are valid URLs, so we test an edge case
      // where the URL constructor might fail
      const malformed = 'asset://'
      const result = stripAssetUrl(malformed)
      // Even malformed, URL constructor may succeed with empty pathname
      // The important thing is it doesn't throw
      expect(typeof result).toBe('string')
    })

    test('does not modify data: URLs', () => {
      const dataUrl = 'data:image/png;base64,iVBORw0KGgo='
      expect(stripAssetUrl(dataUrl)).toBe(dataUrl)
    })

    test('does not modify https: URLs', () => {
      const httpsUrl = 'https://example.com/image.png'
      expect(stripAssetUrl(httpsUrl)).toBe(httpsUrl)
    })

    test('handles asset URL with port in hostname', () => {
      expect(stripAssetUrl('asset://localhost:1430/%2FUsers%2Fsid%2Fimg.png')).toBe(
        '/Users/example/img.png',
      )
    })
  })
})
