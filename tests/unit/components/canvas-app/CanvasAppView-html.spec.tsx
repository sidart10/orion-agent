import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const closeApp = vi.fn()
const editArtifact = vi.fn()
let activeArtifact: Record<string, unknown> | null = null

vi.mock('@/stores/galleryStore', () => ({
  useGalleryStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ activeArtifact, closeApp, editArtifact }),
}))

vi.mock('@/stores/projectStore', () => ({
  useProjectStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ allProjects: [{ id: 'project-1', name: 'Launch' }] }),
}))

vi.mock('@/stores/themeStore', () => ({
  useThemeStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({ resolvedTheme: 'dark' }),
}))

vi.mock('@/components/gallery/ProjectAssignMenu', () => ({
  ProjectAssignMenu: () => <div data-testid="project-assign-menu" />,
}))

vi.mock('@/components/ui', () => ({
  Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button {...props}>{children}</button>
  ),
}))

vi.mock('@/lib/canvas/html-artifact-template', () => ({
  wrapWithLibraryTemplate: (html: string) => `<!doctype html>${html}`,
}))

import { CanvasAppView } from '@/components/canvas-app/CanvasAppView'

function artifact(spec: string) {
  return {
    id: 'artifact-1',
    name: 'Launch Dashboard',
    spec,
    projectId: 'project-1',
    sourceConversationId: 'conversation-1',
  }
}

describe('CanvasAppView HTML artifact boundary', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    activeArtifact = null
  })

  it('shows an empty state without an artifact', () => {
    render(<CanvasAppView />)
    expect(screen.getByText('No Canvas artifact selected')).toBeInTheDocument()
  })

  it('renders saved HTML in a sandboxed iframe', () => {
    activeArtifact = artifact('<main>Dashboard</main>')
    render(<CanvasAppView />)

    const frame = screen.getByTestId('canvas-app-html')
    expect(frame).toHaveAttribute('sandbox', 'allow-scripts')
    expect(frame).toHaveAttribute('srcdoc', '<!doctype html><main>Dashboard</main>')
    expect(screen.getByText('Launch')).toBeInTheDocument()
  })

  it('does not execute legacy schema artifacts', () => {
    activeArtifact = artifact('{"root":"legacy"}')
    render(<CanvasAppView />)

    expect(screen.queryByTestId('canvas-app-html')).not.toBeInTheDocument()
    expect(screen.getByText('Legacy artifact')).toBeInTheDocument()
  })

  it('closes from the back button and Escape', () => {
    activeArtifact = artifact('<main>Dashboard</main>')
    render(<CanvasAppView />)

    fireEvent.click(screen.getByTestId('canvas-app-back'))
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(closeApp).toHaveBeenCalledTimes(2)
  })
})
