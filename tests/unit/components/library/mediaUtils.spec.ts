/**
 * Library media helpers — pin-path normalization, sidecar pairing, and the
 * time buckets the v3 Media grid groups by.
 */

import { describe, test, expect } from 'vitest'
import {
  mediaPinPath,
  sidecarPath,
  bucketLabel,
  formatBytes,
} from '@/components/library/media/media-utils'

describe('mediaPinPath', () => {
  test('normalizes absolute vault paths to the Resources segment', () => {
    expect(
      mediaPinPath('/Users/example/Orion/vaults/u1/Resources/media/images/x.png'),
    ).toBe('Resources/media/images/x.png')
  })

  test('windows separators normalize', () => {
    expect(
      mediaPinPath('C:\\Orion\\vaults\\u1\\Resources\\media\\videos\\v.mp4'),
    ).toBe('Resources/media/videos/v.mp4')
  })
})

describe('sidecarPath', () => {
  test('swaps the media extension for .json (generation sidecar pairing)', () => {
    expect(sidecarPath('/a/b/gemini-20260301_193920-7d3c.png')).toBe(
      '/a/b/gemini-20260301_193920-7d3c.json',
    )
    expect(sidecarPath('/a/b/clip.final.mp4')).toBe('/a/b/clip.final.json')
  })
})

describe('bucketLabel', () => {
  test('buckets by age', () => {
    const now = Date.now()
    expect(bucketLabel(new Date(now - 1 * 24 * 3600 * 1000))).toBe('This week')
    expect(bucketLabel(new Date(now - 10 * 24 * 3600 * 1000))).toBe('This month')
    expect(bucketLabel(new Date(now - 90 * 24 * 3600 * 1000))).toBe('Earlier')
  })
})

describe('formatBytes', () => {
  test('human sizes', () => {
    expect(formatBytes(500)).toBe('500 B')
    expect(formatBytes(2048)).toBe('2 KB')
    expect(formatBytes(2.4 * 1024 * 1024)).toBe('2.4 MB')
  })
})
