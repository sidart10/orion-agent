/**
 * OrionImage loading integration tests
 * Phase 3.3: Canvas Production Overhaul
 *
 * Tests error/fallback behavior for image resolution:
 * - Primary load via asset:// (convertFileSrc)
 * - Fallback via base64 data URL (invoke read_file_base64)
 * - Both fail -> "Failed to load image"
 * - asset:// URLs recognized by isRemoteOrData (B1 fix)
 */

import { describe, test, expect, vi, beforeEach } from 'vitest'
import { render, screen, act, fireEvent, waitFor } from '@testing-library/react'
import React from 'react'

// ── Mocks ────────────────────────────────────────────────────────────

const mockConvertFileSrc = vi.fn((path: string) => `asset://localhost/${encodeURIComponent(path)}`)
const mockInvoke = vi.fn()

vi.mock('@tauri-apps/api/core', () => ({
  convertFileSrc: (...args: [string]) => mockConvertFileSrc(...args),
  invoke: (...args: [string, ...unknown[]]) => mockInvoke(...args),
}))

vi.mock('@/lib/canvas/file-io', () => ({
  stripAssetUrl: (path: string) => {
    if (!path.startsWith('asset://')) return path
    try {
      const url = new URL(path)
      const decoded = decodeURIComponent(url.pathname)
      return decoded.startsWith('//') ? decoded.slice(1) : decoded
    } catch {
      return path
    }
  },
}))

vi.mock('@/components/canvas/widgets/ImagePreviewContext', () => ({
  useImagePreview: () => ({
    showImage: vi.fn(),
    showGallery: vi.fn(),
  }),
}))

vi.mock('@/components/canvas/widgets/ImageSelectionContext', () => ({
  useImageSelection: () => null,
}))

vi.mock('@/components/canvas/widgets/ImageActionBar', () => ({
  ImageActionBar: () => <div data-testid="image-action-bar" />,
}))

vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), info: vi.fn(), debug: vi.fn(), warn: vi.fn() },
}))

import { OrionImage, useResolvedImage } from '@/components/canvas/widgets/OrionImage'
import { isRemoteOrData } from '@/lib/canvas/media-url'
import { renderHook, act as actHook } from '@testing-library/react'

// ── Helpers ──────────────────────────────────────────────────────────

/** Simulate an <img> onError event on the first img in the container */
function triggerImgError(container: HTMLElement) {
  const img = container.querySelector('img')
  if (img) fireEvent.error(img)
}

/** Simulate an <img> onLoad event on the first img in the container */
function triggerImgLoad(container: HTMLElement) {
  const img = container.querySelector('img')
  if (img) fireEvent.load(img)
}

// ── Tests ────────────────────────────────────────────────────────────

describe('OrionImage loading behavior', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockConvertFileSrc.mockImplementation((path: string) => `asset://localhost/${encodeURIComponent(path)}`)
    mockInvoke.mockReset()
  })

  test('primary load succeeds -> renders image with asset:// URL', () => {
    const { container } = render(<OrionImage src="/Users/example/photo.jpg" alt="test photo" />)
    const img = container.querySelector('img')
    expect(img).toBeTruthy()
    expect(img?.getAttribute('src')).toBe('asset://localhost/%2FUsers%2Fsid%2Fphoto.jpg')
    expect(img?.getAttribute('alt')).toBe('test photo')
    expect(mockConvertFileSrc).toHaveBeenCalledWith('/Users/example/photo.jpg')
  })

  test('primary load fails, fallback succeeds -> renders base64 data URL', async () => {
    const base64Data = 'data:image/png;base64,iVBORw0KGgo='
    mockInvoke.mockResolvedValueOnce(base64Data)

    const { container } = render(<OrionImage src="/Users/example/photo.jpg" />)

    // Trigger the img error to start fallback
    await act(async () => {
      triggerImgError(container)
    })

    // Wait for the fallback invoke to resolve
    await waitFor(() => {
      const img = container.querySelector('img')
      expect(img?.getAttribute('src')).toBe(base64Data)
    })

    expect(mockInvoke).toHaveBeenCalledWith('read_file_base64', { path: '/Users/example/photo.jpg' })
  })

  test('both primary and fallback fail -> renders "Failed to load image"', async () => {
    mockInvoke.mockResolvedValueOnce(null) // fallback returns null

    const { container } = render(<OrionImage src="/Users/example/broken.jpg" />)

    // Trigger error to start fallback
    await act(async () => {
      triggerImgError(container)
    })

    // Wait for the fallback to fail and show error message
    await waitFor(() => {
      expect(screen.getByText('Failed to load image')).toBeTruthy()
    })
  })

  test('asset:// URL as src -> recognized by isRemoteOrData, no double-encoding (B1 fix)', () => {
    // B1 fix: asset:// URLs should be recognized as remote/data, so convertFileSrc
    // is NOT called again. The src is passed through as-is.
    const assetUrl = 'asset://localhost/Users/example/photo.jpg'
    expect(isRemoteOrData(assetUrl)).toBe(true)

    // When OrionImage receives an asset:// URL, resolveMediaSrc passes it through
    const { container } = render(<OrionImage src={assetUrl} />)
    const img = container.querySelector('img')
    // The src should be the asset URL itself, NOT double-encoded
    expect(img?.getAttribute('src')).toBe(assetUrl)
  })

  test('https:// URL as src -> passed through without convertFileSrc', () => {
    const httpsUrl = 'https://example.com/photo.jpg'
    const { container } = render(<OrionImage src={httpsUrl} />)
    const img = container.querySelector('img')
    expect(img?.getAttribute('src')).toBe(httpsUrl)
  })

  test('data: URI as src -> passed through without convertFileSrc', () => {
    const dataUri = 'data:image/png;base64,abc123'
    const { container } = render(<OrionImage src={dataUri} />)
    const img = container.querySelector('img')
    expect(img?.getAttribute('src')).toBe(dataUri)
  })

  test('error on remote URL goes directly to error (no fallback attempt)', async () => {
    const httpsUrl = 'https://example.com/missing.jpg'
    const { container } = render(<OrionImage src={httpsUrl} />)

    await act(async () => {
      triggerImgError(container)
    })

    // For remote URLs, isRemoteOrData returns true so no fallback is attempted
    await waitFor(() => {
      expect(screen.getByText('Failed to load image')).toBeTruthy()
    })
    expect(mockInvoke).not.toHaveBeenCalled()
  })
})

describe('useResolvedImage hook', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockConvertFileSrc.mockImplementation((path: string) => `asset://localhost/${encodeURIComponent(path)}`)
    mockInvoke.mockReset()
  })

  test('initial state has resolved URL and no error', () => {
    const { result } = renderHook(() => useResolvedImage('/path/to/img.png'))
    expect(result.current.url).toBe('asset://localhost/%2Fpath%2Fto%2Fimg.png')
    expect(result.current.error).toBe(false)
    expect(result.current.loading).toBe(false)
  })

  test('onImgError triggers fallback load for local path', async () => {
    const base64Data = 'data:image/jpeg;base64,/9j/4AAQ'
    mockInvoke.mockResolvedValueOnce(base64Data)

    const { result } = renderHook(() => useResolvedImage('/path/to/img.png'))

    await actHook(async () => {
      result.current.onImgError()
    })

    await waitFor(() => {
      expect(result.current.url).toBe(base64Data)
      expect(result.current.error).toBe(false)
    })
  })

  test('resets state when src changes', () => {
    const { result, rerender } = renderHook(
      ({ src }) => useResolvedImage(src),
      { initialProps: { src: '/path/a.png' } }
    )

    expect(result.current.url).toContain('path%2Fa.png')

    rerender({ src: '/path/b.png' })

    expect(result.current.url).toContain('path%2Fb.png')
    expect(result.current.error).toBe(false)
    expect(result.current.loading).toBe(false)
  })
})
