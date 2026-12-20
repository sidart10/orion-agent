import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { OrionImage } from '@/components/canvas/widgets/OrionImage'
import { useCanvasStore } from '@/stores/canvasStore'

const mockInvoke = vi.fn()

vi.mock('@tauri-apps/api/core', () => ({
  convertFileSrc: (path: string) => `asset://localhost/${encodeURIComponent(path)}`,
  invoke: (...args: unknown[]) => mockInvoke(...args),
}))

const imagePath = '/tmp/orion-image.png'

function setImageMetrics(img: HTMLImageElement) {
  Object.defineProperty(img, 'naturalWidth', {
    value: 1000,
    configurable: true,
  })
  Object.defineProperty(img, 'naturalHeight', {
    value: 500,
    configurable: true,
  })
  vi.spyOn(img, 'getBoundingClientRect').mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 200,
    bottom: 100,
    width: 200,
    height: 100,
    toJSON: () => ({}),
  })
}

describe('OrionImage visual annotation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockInvoke.mockResolvedValue('data:image/png;base64,QUJD')
    useCanvasStore.getState().reset()
    useCanvasStore.getState().openFile(imagePath, 'image')
  })

  it('enters image annotation mode from the hover action bar', async () => {
    render(<OrionImage src={imagePath} alt="Orion image" />)

    fireEvent.load(screen.getByRole('img', { name: 'Orion image' }))
    fireEvent.click(screen.getByTestId('image-annotate'))

    const state = useCanvasStore.getState().visualAnnotation
    expect(state.status).toBe('active')
    if (state.status !== 'active') return
    expect(state.surface).toMatchObject({
      kind: 'image',
      filePath: imagePath,
    })
    expect(state.intent).toBe('stage')
  })

  it('uses the edit action to enter send-intent annotation mode', () => {
    render(<OrionImage src={imagePath} alt="Orion image" />)

    fireEvent.load(screen.getByRole('img', { name: 'Orion image' }))
    fireEvent.click(screen.getByTestId('image-edit-with-ai'))

    const state = useCanvasStore.getState().visualAnnotation
    expect(state.status).toBe('active')
    if (state.status !== 'active') return
    expect(state.intent).toBe('send')
    expect(state.markKind).toBe('box')
  })

  it('records viewport and natural-image coordinates for a box mark', async () => {
    expect(useCanvasStore.getState().enterVisualAnnotationMode()).toBe(true)

    render(<OrionImage src={imagePath} alt="Orion image" />)

    const img = screen.getByRole('img', { name: 'Orion image' }) as HTMLImageElement
    setImageMetrics(img)
    fireEvent.load(img)

    const layer = screen.getByTestId('image-widget-annotation-layer')
    vi.spyOn(layer, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 200,
      bottom: 100,
      width: 200,
      height: 100,
      toJSON: () => ({}),
    })

    fireEvent.pointerDown(layer, {
      clientX: 20,
      clientY: 10,
      button: 0,
      pointerId: 1,
    })
    fireEvent.pointerMove(layer, {
      clientX: 120,
      clientY: 60,
      pointerId: 1,
    })
    fireEvent.pointerUp(layer, {
      clientX: 120,
      clientY: 60,
      pointerId: 1,
    })

    await waitFor(() => {
      const state = useCanvasStore.getState().visualAnnotation
      expect(state.status).toBe('active')
      if (state.status !== 'active') return
      expect(state.draft?.geometry).toEqual({
        viewportRect: { x: 20, y: 10, width: 100, height: 50, unit: 'px' },
        imageNaturalRect: { x: 100, y: 50, width: 500, height: 250, unit: 'px' },
      })
      expect(state.draft?.screenshot?.captureStatus).toBe('captured')
      expect(state.draft?.screenshot?.dataUrl).toBe('data:image/png;base64,QUJD')
    })
  })

  it('does not render the retired marquee overlay', () => {
    expect(useCanvasStore.getState().enterVisualAnnotationMode()).toBe(true)

    render(<OrionImage src={imagePath} alt="Orion image" />)

    expect(screen.queryByTestId('image-marquee-overlay')).toBeNull()
  })
})
