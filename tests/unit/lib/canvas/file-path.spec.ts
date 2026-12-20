import { describe, it, expect } from 'vitest'
import { basename } from '@/lib/canvas/file-path'

// Guards the right-rail / Files-tab title bug (TFD-2026-06-13-rail-file-titles):
// titles must always be a clean leaf basename, never a directory path or fragment.
describe('basename', () => {
  it('returns the leaf of a deeply-nested POSIX path (the bug repro path)', () => {
    expect(
      basename('production/video/ep1/scene-07-underground-descent/clips/shot-05-v1.mp4'),
    ).toBe('shot-05-v1.mp4')
  })

  it('returns the leaf of a Windows backslash path', () => {
    expect(basename('production\\video\\ep1\\clips\\shot-05-v1.mp4')).toBe('shot-05-v1.mp4')
  })

  it('handles mixed separators', () => {
    expect(basename('production\\video/ep1\\clips/shot-05-v1.mp4')).toBe('shot-05-v1.mp4')
  })

  it('ignores a trailing slash and returns the last real segment', () => {
    expect(basename('a/b/c/')).toBe('c')
    expect(basename('a\\b\\c\\')).toBe('c')
  })

  it('returns a bare filename unchanged', () => {
    expect(basename('02-sumire-samurai.mp4')).toBe('02-sumire-samurai.mp4')
  })

  it('returns empty string for empty input', () => {
    expect(basename('')).toBe('')
  })

  it('handles an absolute POSIX path', () => {
    expect(basename('/Users/example/Orion/Projects/slug/media/videos/clip.mp4')).toBe('clip.mp4')
  })

  it('returns the basename of a basename (idempotent — no-op on clean data)', () => {
    expect(basename(basename('a/b/clip.mp4'))).toBe('clip.mp4')
  })
})
