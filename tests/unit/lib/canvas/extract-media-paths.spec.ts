import { describe, it, expect } from 'vitest'
import { extractMediaPaths, parseToolResult } from '@/lib/canvas/extract-media-paths'

describe('extractMediaPaths', () => {
  it('extracts path from top-level keys', () => {
    expect(extractMediaPaths({ image_path: '/out/img.png' })).toEqual(['/out/img.png'])
    expect(extractMediaPaths({ video_path: '/out/vid.mp4' })).toEqual(['/out/vid.mp4'])
    expect(extractMediaPaths({ output_path: '/out/file.txt' })).toEqual(['/out/file.txt'])
    expect(extractMediaPaths({ path: '/out/generic.pdf' })).toEqual(['/out/generic.pdf'])
    expect(extractMediaPaths({ pdf_path: '/out/doc.pdf' })).toEqual(['/out/doc.pdf'])
    expect(extractMediaPaths({ audio_path: '/out/audio.mp3' })).toEqual(['/out/audio.mp3'])
  })

  it('extracts multiple paths from different keys', () => {
    const result = { image_path: '/a.png', video_path: '/b.mp4', pdf_path: '/c.pdf' }
    const paths = extractMediaPaths(result)
    expect(paths).toEqual(['/a.png', '/b.mp4', '/c.pdf'])
  })

  it('extracts from paths array', () => {
    const result = { paths: ['/a.png', '/b.jpg', '/c.gif'] }
    expect(extractMediaPaths(result)).toEqual(['/a.png', '/b.jpg', '/c.gif'])
  })

  it('filters non-string entries from paths array', () => {
    const result = { paths: ['/a.png', 42, null, '/b.jpg'] }
    expect(extractMediaPaths(result)).toEqual(['/a.png', '/b.jpg'])
  })

  it('recurses into results array', () => {
    const result = {
      results: [
        { image_path: '/batch/1.png' },
        { image_path: '/batch/2.png' },
      ],
    }
    expect(extractMediaPaths(result)).toEqual(['/batch/1.png', '/batch/2.png'])
  })

  it('handles deeply nested results', () => {
    const result = {
      results: [
        { results: [{ image_path: '/deep.png' }] },
      ],
    }
    expect(extractMediaPaths(result)).toEqual(['/deep.png'])
  })

  it('returns empty array for null/undefined/non-object', () => {
    expect(extractMediaPaths(null)).toEqual([])
    expect(extractMediaPaths(undefined)).toEqual([])
    expect(extractMediaPaths('string')).toEqual([])
    expect(extractMediaPaths(42)).toEqual([])
  })

  it('returns empty array for object with no matching keys', () => {
    expect(extractMediaPaths({ foo: 'bar', count: 42 })).toEqual([])
  })

  it('ignores non-string values for path keys', () => {
    expect(extractMediaPaths({ image_path: 42, video_path: null })).toEqual([])
  })
})

describe('parseToolResult', () => {
  it('parses JSON string to object', () => {
    const json = JSON.stringify({ image_path: '/out/img.png' })
    const parsed = parseToolResult(json)
    expect(parsed).toEqual({ image_path: '/out/img.png' })
  })

  it('returns object as-is', () => {
    const obj = { image_path: '/out/img.png' }
    expect(parseToolResult(obj)).toBe(obj)
  })

  it('returns null for invalid JSON string', () => {
    expect(parseToolResult('not valid json')).toBeNull()
  })

  it('returns null for null input', () => {
    expect(parseToolResult(null)).toBeNull()
  })

  it('returns undefined for undefined input', () => {
    expect(parseToolResult(undefined)).toBeUndefined()
  })

  it('returns number as-is', () => {
    expect(parseToolResult(42)).toBe(42)
  })
})
