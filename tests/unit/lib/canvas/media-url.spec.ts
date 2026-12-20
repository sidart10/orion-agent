/**
 * Unit tests for src/lib/canvas/media-url.ts
 *
 * Tests the shared media URL utilities: isRemoteOrData, resolveMediaSrc, stripToFilePath.
 * These functions centralize asset:// protocol detection to prevent double-encoding
 * by convertFileSrc.
 */

import { describe, test, expect, vi, beforeEach } from 'vitest'

// The global setup.tsx already mocks @tauri-apps/api/core with:
//   convertFileSrc: vi.fn((path) => `asset://localhost/${path}`)
// We import it here so we can assert it was called.
import { convertFileSrc } from '@tauri-apps/api/core'

// Mock @/lib/canvas/file-io for stripAssetUrl
vi.mock('@/lib/canvas/file-io', () => ({
  stripAssetUrl: (path: string) => {
    if (!path.startsWith('asset://')) return path
    try {
      const url = new URL(path)
      const decoded = decodeURIComponent(url.pathname)
      if (decoded.startsWith('//')) return decoded.slice(1)
      return decoded
    } catch {
      return path
    }
  },
}))

import { isRemoteOrData, resolveMediaSrc, stripToFilePath } from '@/lib/canvas/media-url'

describe('media-url', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe('isRemoteOrData', () => {
    test('http:// URL returns true', () => {
      expect(isRemoteOrData('http://example.com')).toBe(true)
    })

    test('https:// URL returns true', () => {
      expect(isRemoteOrData('https://example.com/image.png')).toBe(true)
    })

    test('data: URI returns true', () => {
      expect(isRemoteOrData('data:image/png;base64,iVBOR...')).toBe(true)
    })

    test('blob: URL returns true', () => {
      expect(isRemoteOrData('blob:http://localhost:3000/abc-123')).toBe(true)
    })

    test('asset:// URL returns true (B1 bug fix — was missing before)', () => {
      expect(isRemoteOrData('asset://localhost/Users/example/img.jpg')).toBe(true)
    })

    test('absolute local path returns false', () => {
      expect(isRemoteOrData('/Users/example/image.png')).toBe(false)
    })

    test('relative path returns false', () => {
      expect(isRemoteOrData('relative/path.jpg')).toBe(false)
    })

    test('empty string returns false', () => {
      expect(isRemoteOrData('')).toBe(false)
    })

    test('bare filename returns false', () => {
      expect(isRemoteOrData('photo.png')).toBe(false)
    })

    test('Windows absolute path returns false', () => {
      expect(isRemoteOrData('C:\\Users\\sid\\image.png')).toBe(false)
    })
  })

  describe('resolveMediaSrc', () => {
    test('https URL is passed through unchanged', () => {
      const url = 'https://example.com/img.png'
      expect(resolveMediaSrc(url)).toBe(url)
      expect(convertFileSrc).not.toHaveBeenCalled()
    })

    test('http URL is passed through unchanged', () => {
      const url = 'http://cdn.example.com/photo.jpg'
      expect(resolveMediaSrc(url)).toBe(url)
      expect(convertFileSrc).not.toHaveBeenCalled()
    })

    test('asset:// URL is passed through unchanged (no double-encoding)', () => {
      const url = 'asset://localhost/Users/example/img.jpg'
      expect(resolveMediaSrc(url)).toBe(url)
      expect(convertFileSrc).not.toHaveBeenCalled()
    })

    test('data: URI is passed through unchanged', () => {
      const uri = 'data:image/png;base64,abc123'
      expect(resolveMediaSrc(uri)).toBe(uri)
      expect(convertFileSrc).not.toHaveBeenCalled()
    })

    test('blob: URL is passed through unchanged', () => {
      const url = 'blob:http://localhost:3000/uuid-here'
      expect(resolveMediaSrc(url)).toBe(url)
      expect(convertFileSrc).not.toHaveBeenCalled()
    })

    test('absolute local path calls convertFileSrc', () => {
      const path = '/Users/example/image.png'
      const result = resolveMediaSrc(path)
      expect(convertFileSrc).toHaveBeenCalledWith(path)
      // The global mock returns `asset://localhost/${path}`
      expect(result).toBe(`asset://localhost/${path}`)
    })

    test('relative path calls convertFileSrc', () => {
      const path = 'images/photo.jpg'
      const result = resolveMediaSrc(path)
      expect(convertFileSrc).toHaveBeenCalledWith(path)
      expect(result).toBe(`asset://localhost/${path}`)
    })
  })

  describe('stripToFilePath', () => {
    test('asset:// URL is stripped to raw filesystem path', () => {
      expect(stripToFilePath('asset://localhost/Users/example/img.jpg')).toBe(
        '/Users/example/img.jpg',
      )
    })

    test('raw filesystem path is returned unchanged', () => {
      expect(stripToFilePath('/Users/example/img.jpg')).toBe('/Users/example/img.jpg')
    })

    test('percent-encoded asset:// URL is decoded', () => {
      const encoded = 'asset://localhost/Users/example/My%20Photos/img.jpg'
      expect(stripToFilePath(encoded)).toBe('/Users/example/My Photos/img.jpg')
    })

    test('relative path is returned unchanged', () => {
      expect(stripToFilePath('images/photo.png')).toBe('images/photo.png')
    })
  })
})
