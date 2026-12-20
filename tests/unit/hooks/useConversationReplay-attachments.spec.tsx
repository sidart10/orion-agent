import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { createThumbnailFromBase64 } from '@/lib/file-encoding'
import type { ImageBlockParam } from '@/lib/sdk/content-blocks'

let mockImageWidth = 800
let mockImageHeight = 600

beforeAll(() => {
  vi.stubGlobal('Image', class MockImage {
    width = 0; height = 0; naturalWidth = mockImageWidth; naturalHeight = mockImageHeight
    onload: (() => void) | null = null; onerror: ((err: Error) => void) | null = null
    set src(_url: string) {
      queueMicrotask(() => {
        this.naturalWidth = mockImageWidth; this.naturalHeight = mockImageHeight
        this.width = mockImageWidth; this.height = mockImageHeight; this.onload?.()
      })
    }
  })
  // Only mock static methods — keep URL as a constructor so `new URL(...)` still works
  globalThis.URL.createObjectURL = vi.fn(() => 'blob:mock-thumbnail') as typeof URL.createObjectURL
  globalThis.URL.revokeObjectURL = vi.fn() as typeof URL.revokeObjectURL
  const origCreateElement = document.createElement.bind(document)
  vi.spyOn(document, 'createElement').mockImplementation((tagName: string, options?: ElementCreationOptions) => {
    if (tagName === 'canvas') {
      return { width: 0, height: 0, getContext: vi.fn().mockReturnValue({ drawImage: vi.fn() }), toBlob: vi.fn((cb: (blob: Blob | null) => void) => { cb(new Blob(['fake-thumb'], { type: 'image/jpeg' })) }) } as unknown as HTMLCanvasElement
    }
    return origCreateElement(tagName, options)
  })
})
afterAll(() => { vi.unstubAllGlobals() })
beforeEach(() => { vi.clearAllMocks(); mockImageWidth = 800; mockImageHeight = 600 })

function makeImageBlock(overrides?: Partial<{ media_type: string; data: string }>): ImageBlockParam {
  return { type: 'image', source: { type: 'base64', media_type: overrides?.media_type ?? 'image/png', data: overrides?.data ?? 'iVBORw0KGgoAAAANSUhEUg==' } }
}

describe('createThumbnailFromBase64', () => {
  it('CRA-020: creates thumbnail blob URL', async () => {
    expect(await createThumbnailFromBase64('image/png', 'iVBORw0KGgoAAAANSUhEUg==')).toBe('blob:mock-thumbnail')
  })
  it('CRA-021: respects maxSize for dimensions', async () => {
    mockImageWidth = 1000; mockImageHeight = 500
    await createThumbnailFromBase64('image/png', 'abc', 100)
    const createEl = document.createElement as ReturnType<typeof vi.fn>
    const canvasCalls = createEl.mock.results.filter((r: { type: string; value: unknown }) => r.type === 'return' && (r.value as HTMLCanvasElement)?.getContext)
    expect(canvasCalls.length).toBeGreaterThan(0)
    const canvas = canvasCalls[canvasCalls.length - 1].value as { width: number; height: number }
    expect(canvas.width).toBe(100); expect(canvas.height).toBe(50)
  })
  it('CRA-022: returns undefined for PDFs', async () => {
    expect(await createThumbnailFromBase64('application/pdf', 'x')).toBeUndefined()
  })
  it('CRA-023: resolves undefined on image load error', async () => {
    vi.stubGlobal('Image', class FailImage {
      onload: (() => void) | null = null; onerror: ((err: Error) => void) | null = null
      set src(_: string) { queueMicrotask(() => this.onerror?.(new Error('fail'))) }
    })
    expect(await createThumbnailFromBase64('image/png', 'bad')).toBeUndefined()
    vi.stubGlobal('Image', class MockImage {
      width = 0; height = 0; naturalWidth = mockImageWidth; naturalHeight = mockImageHeight
      onload: (() => void) | null = null; onerror: ((err: Error) => void) | null = null
      set src(_: string) { queueMicrotask(() => { this.naturalWidth = mockImageWidth; this.naturalHeight = mockImageHeight; this.width = mockImageWidth; this.height = mockImageHeight; this.onload?.() }) }
    })
  })
})

describe('LazyMessageAttachments', () => {
  let observerCb: IntersectionObserverCallback
  let observerInst: { observe: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }
  beforeEach(() => {
    observerInst = { observe: vi.fn(), disconnect: vi.fn() }
    vi.stubGlobal('IntersectionObserver', class MockIO {
      constructor(cb: IntersectionObserverCallback) { observerCb = cb; return observerInst }
      observe = observerInst.observe; disconnect = observerInst.disconnect
    })
  })
  it('CRA-030: shows placeholder before intersection', async () => {
    const { LazyMessageAttachments } = await import('@/components/chat/LazyMessageAttachments')
    render(<LazyMessageAttachments contentBlocks={[makeImageBlock()]} />)
    expect(screen.getByTestId('attachment-placeholder')).toBeTruthy()
  })
  it('CRA-031: renders attachments after intersection', async () => {
    const { LazyMessageAttachments } = await import('@/components/chat/LazyMessageAttachments')
    render(<LazyMessageAttachments contentBlocks={[makeImageBlock()]} />)
    observerCb([{ isIntersecting: true } as IntersectionObserverEntry], observerInst as unknown as IntersectionObserver)
    await vi.waitFor(() => { expect(screen.queryByTestId('attachment-placeholder')).toBeNull() })
  })
})
