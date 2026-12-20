/**
 * SubagentItemV3 Component Tests
 */

import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'

// useAgents() hits Tauri IPC; mock it so the component resolves names from the
// build-time registry only (empty runtime catalog) in jsdom. With no runtime
// agent rows, resolveDisplayName falls back to the capitalized slug ('Scout').
vi.mock('@/hooks/useAgents', () => ({
  useAgents: () => ({ agents: [], isLoading: false, error: null, refetch: async () => undefined }),
}))

import { SubagentItemV3 } from '@/components/chat/ActivityStreamV3/SubagentItemV3'
import type { NestedToolInfo } from '@/components/chat/activity-types'

describe('SubagentItemV3', () => {
  const defaultProps = {
    agentType: 'scout',
    description: 'Exploring codebase',
    status: 'running' as const,
  }

  it('renders the resolved agent display name', () => {
    render(<SubagentItemV3 {...defaultProps} />)

    // 'scout' has no runtime row + no registry entry → capitalized fallback.
    expect(screen.getByTestId('agent-type')).toHaveTextContent('Scout')
  })

  it('renders description', () => {
    render(<SubagentItemV3 {...defaultProps} />)

    expect(screen.getByText('Exploring codebase')).toBeInTheDocument()
  })

  it('shows running label when running', () => {
    render(<SubagentItemV3 {...defaultProps} status="running" />)

    expect(screen.getByTestId('running-label')).toHaveTextContent('running')
  })

  it('shows done label when complete', () => {
    render(<SubagentItemV3 {...defaultProps} status="complete" />)

    expect(screen.getByTestId('done-label')).toHaveTextContent('done')
  })

  it('shows error label when error', () => {
    render(<SubagentItemV3 {...defaultProps} status="error" />)

    expect(screen.getByTestId('error-label')).toHaveTextContent('error')
  })

  it('applies muted name color when running (identity lives on the dot)', () => {
    render(<SubagentItemV3 {...defaultProps} status="running" />)

    expect(screen.getByTestId('agent-type')).toHaveClass('text-orion-fg-muted')
  })

  it('drains the name color when complete', () => {
    render(<SubagentItemV3 {...defaultProps} status="complete" />)

    expect(screen.getByTestId('agent-type')).toHaveClass('text-orion-fg-faint')
  })

  it('does not shimmer the live summary when running (NO_SHIMMER)', () => {
    render(<SubagentItemV3 {...defaultProps} status="running" />)

    const description = screen.getByText('Exploring codebase')
    expect(description).not.toHaveClass('text-shimmer')
    expect(description).toHaveClass('text-orion-fg-subtle')
  })

  it('applies subtle color to the live summary when complete', () => {
    render(<SubagentItemV3 {...defaultProps} status="complete" />)

    const description = screen.getByText('Exploring codebase')
    expect(description).toHaveClass('text-orion-fg-subtle')
  })

  it('colors the identity dot inline when running', () => {
    render(<SubagentItemV3 {...defaultProps} status="running" />)

    const dot = screen.getByTestId('agent-identity-dot')
    // resolveAgentColor returns a CSS-var string applied via inline style.
    expect(dot.getAttribute('style') ?? '').toMatch(/--color-orion-(gold|agent-[a-z]+)/)
    expect(dot).toHaveClass('animate-pulse')
  })

  it('shows duration when provided', () => {
    render(<SubagentItemV3 {...defaultProps} status="complete" durationMs={2500} />)

    expect(screen.getByTestId('duration')).toHaveTextContent('2.5s')
  })

  it('formats duration in milliseconds for short durations', () => {
    render(<SubagentItemV3 {...defaultProps} status="complete" durationMs={500} />)

    expect(screen.getByTestId('duration')).toHaveTextContent('500ms')
  })

  it('shows token count when provided', () => {
    render(<SubagentItemV3 {...defaultProps} status="complete" tokensUsed={4231} />)

    expect(screen.getByTestId('token-count')).toHaveTextContent('~4.2k')
  })

  it('formats token count without k for small values', () => {
    render(<SubagentItemV3 {...defaultProps} status="complete" tokensUsed={500} />)

    expect(screen.getByTestId('token-count')).toHaveTextContent('~500')
  })

  it('renders nested tools when provided', () => {
    render(
      <SubagentItemV3
        {...defaultProps}
        nestedTools={[
          { id: 't1', name: 'Read file.ts', status: 'complete' },
          { id: 't2', name: 'Grep patterns', status: 'running' },
        ]}
      />
    )

    const nestedTools = screen.getAllByTestId('nested-tool')
    expect(nestedTools).toHaveLength(2)
    expect(screen.getByText('Read file.ts')).toBeInTheDocument()
    expect(screen.getByText('Grep patterns')).toBeInTheDocument()
  })

  it('shows checkmark for complete nested tools', () => {
    render(
      <SubagentItemV3
        {...defaultProps}
        nestedTools={[{ id: 't1', name: 'Read file.ts', status: 'complete' }]}
      />
    )

    // Unicode checkmark -- lucide Check icon renders as SVG, check by testid/class
    // The Check icon from lucide has class text-orion-success
    const nestedTool = screen.getByTestId('nested-tool')
    const svg = nestedTool.querySelector('svg.text-orion-success')
    expect(svg).toBeInTheDocument()
  })

  it('shows spinner for running nested tools', () => {
    render(
      <SubagentItemV3
        {...defaultProps}
        nestedTools={[{ id: 't1', name: 'Grep patterns', status: 'running' }]}
      />
    )

    expect(screen.getByTestId('spinner')).toBeInTheDocument()
  })

  it('applies custom className', () => {
    render(<SubagentItemV3 {...defaultProps} className="mt-4" />)

    expect(screen.getByTestId('subagent-item-v3')).toHaveClass('mt-4')
  })

  // =========================================================================
  // Collapse / Expand behavior
  // =========================================================================

  describe('collapse/expand', () => {
    const nestedTools: NestedToolInfo[] = [
      { id: 't1', name: 'Read', status: 'complete' },
      { id: 't2', name: 'Grep', status: 'running' },
      { id: 't3', name: 'Bash', status: 'complete' },
    ]

    it('shows nested tools when expanded (default while running)', () => {
      render(
        <SubagentItemV3
          {...defaultProps}
          status="running"
          nestedTools={nestedTools}
        />
      )

      expect(screen.getByTestId('nested-tools-container')).toBeInTheDocument()
      expect(screen.getAllByTestId('nested-tool')).toHaveLength(3)
    })

    it('auto-collapses when status changes to complete', () => {
      const { rerender } = render(
        <SubagentItemV3
          {...defaultProps}
          status="running"
          nestedTools={nestedTools}
        />
      )

      // Initially expanded
      expect(screen.getByTestId('nested-tools-container')).toBeInTheDocument()

      // Rerender with complete status -- useEffect fires and collapses
      rerender(
        <SubagentItemV3
          {...defaultProps}
          status="complete"
          nestedTools={nestedTools}
        />
      )

      expect(screen.queryByTestId('nested-tools-container')).not.toBeInTheDocument()
    })

    it('auto-collapses when status changes to error', () => {
      const { rerender } = render(
        <SubagentItemV3
          {...defaultProps}
          status="running"
          nestedTools={nestedTools}
        />
      )

      expect(screen.getByTestId('nested-tools-container')).toBeInTheDocument()

      rerender(
        <SubagentItemV3
          {...defaultProps}
          status="error"
          nestedTools={nestedTools}
        />
      )

      expect(screen.queryByTestId('nested-tools-container')).not.toBeInTheDocument()
    })

    it('shows collapsed tool count when collapsed', () => {
      render(
        <SubagentItemV3
          {...defaultProps}
          status="complete"
          nestedTools={nestedTools}
        />
      )

      const toolCount = screen.getByTestId('collapsed-tool-count')
      expect(toolCount).toHaveTextContent('(3 tools)')
    })

    it('shows singular tool count when only 1 tool', () => {
      render(
        <SubagentItemV3
          {...defaultProps}
          status="complete"
          nestedTools={[{ id: 't1', name: 'Read', status: 'complete' }]}
        />
      )

      const toolCount = screen.getByTestId('collapsed-tool-count')
      expect(toolCount).toHaveTextContent('(1 tool)')
    })

    it('toggles expand/collapse on click', () => {
      render(
        <SubagentItemV3
          {...defaultProps}
          status="running"
          nestedTools={nestedTools}
        />
      )

      // Initially expanded
      expect(screen.getByTestId('nested-tools-container')).toBeInTheDocument()

      // Click button to collapse
      const button = screen.getByRole('button')
      fireEvent.click(button)
      expect(screen.queryByTestId('nested-tools-container')).not.toBeInTheDocument()

      // Click again to re-expand
      fireEvent.click(button)
      expect(screen.getByTestId('nested-tools-container')).toBeInTheDocument()
    })

    it('does not toggle when there are no nested tools', () => {
      render(<SubagentItemV3 {...defaultProps} status="running" />)

      // Click shouldn't cause any crash or change
      const button = screen.getByRole('button')
      fireEvent.click(button)

      // No nested-tools-container should appear
      expect(screen.queryByTestId('nested-tools-container')).not.toBeInTheDocument()
    })

    it('does not show collapsed-tool-count when expanded', () => {
      render(
        <SubagentItemV3
          {...defaultProps}
          status="running"
          nestedTools={nestedTools}
        />
      )

      // Expanded by default while running
      expect(screen.queryByTestId('collapsed-tool-count')).not.toBeInTheDocument()
    })
  })

  // =========================================================================
  // Nested tool status icons
  // =========================================================================

  describe('nested tool status icons', () => {
    it('shows check icon for completed nested tools', () => {
      render(
        <SubagentItemV3
          {...defaultProps}
          nestedTools={[{ id: 't1', name: 'Read', status: 'complete' }]}
        />
      )

      const nestedTool = screen.getByTestId('nested-tool')
      // lucide Check icon renders as SVG with text-orion-success class
      const checkIcon = nestedTool.querySelector('svg.text-orion-success')
      expect(checkIcon).toBeInTheDocument()
    })

    it('shows spinner for running nested tools', () => {
      render(
        <SubagentItemV3
          {...defaultProps}
          nestedTools={[{ id: 't1', name: 'Read', status: 'running' }]}
        />
      )

      expect(screen.getByTestId('spinner')).toBeInTheDocument()
    })

    it('shows X icon for errored nested tools (status=error)', () => {
      render(
        <SubagentItemV3
          {...defaultProps}
          nestedTools={[{ id: 't1', name: 'Read', status: 'error' }]}
        />
      )

      const nestedTool = screen.getByTestId('nested-tool')
      const errorIcon = nestedTool.querySelector('svg.text-orion-error')
      expect(errorIcon).toBeInTheDocument()
    })

    it('shows X icon for nested tools with isError flag', () => {
      render(
        <SubagentItemV3
          {...defaultProps}
          nestedTools={[{ id: 't1', name: 'Read', status: 'complete', isError: true }]}
        />
      )

      const nestedTool = screen.getByTestId('nested-tool')
      const errorIcon = nestedTool.querySelector('svg.text-orion-error')
      expect(errorIcon).toBeInTheDocument()
    })

    it('shows mixed status icons for multiple tools', () => {
      render(
        <SubagentItemV3
          {...defaultProps}
          nestedTools={[
            { id: 't1', name: 'Read', status: 'complete' },
            { id: 't2', name: 'Grep', status: 'running' },
            { id: 't3', name: 'Bash', status: 'error' },
          ]}
        />
      )

      const tools = screen.getAllByTestId('nested-tool')
      expect(tools).toHaveLength(3)

      // First tool: complete (check icon)
      expect(tools[0].querySelector('svg.text-orion-success')).toBeInTheDocument()
      // Second tool: running (spinner)
      expect(screen.getByTestId('spinner')).toBeInTheDocument()
      // Third tool: error (X icon)
      expect(tools[2].querySelector('svg.text-orion-error')).toBeInTheDocument()
    })
  })

  // =========================================================================
  // Edge cases and details
  // =========================================================================

  describe('edge cases', () => {
    it('renders correctly with no nested tools', () => {
      render(<SubagentItemV3 {...defaultProps} />)

      expect(screen.queryByTestId('nested-tools-container')).not.toBeInTheDocument()
      expect(screen.queryByTestId('collapsed-tool-count')).not.toBeInTheDocument()
    })

    it('renders correctly with empty nested tools array', () => {
      render(<SubagentItemV3 {...defaultProps} nestedTools={[]} />)

      expect(screen.queryByTestId('nested-tools-container')).not.toBeInTheDocument()
      expect(screen.queryByTestId('collapsed-tool-count')).not.toBeInTheDocument()
    })

    it('displays tool args truncated to 30 chars', () => {
      const longArgs = 'this/is/a/very/long/path/to/some/deeply/nested/file.ts'
      render(
        <SubagentItemV3
          {...defaultProps}
          nestedTools={[{ id: 't1', name: 'Read', status: 'complete', args: longArgs }]}
        />
      )

      // Should show first 30 chars + '...'
      const truncated = longArgs.slice(0, 30) + '...'
      expect(screen.getByText(truncated)).toBeInTheDocument()
    })

    it('displays full args when 30 chars or fewer', () => {
      const shortArgs = 'src/lib/utils.ts'
      render(
        <SubagentItemV3
          {...defaultProps}
          nestedTools={[{ id: 't1', name: 'Read', status: 'complete', args: shortArgs }]}
        />
      )

      expect(screen.getByText(shortArgs)).toBeInTheDocument()
    })

    it('displays tool duration for completed tools in seconds', () => {
      render(
        <SubagentItemV3
          {...defaultProps}
          nestedTools={[
            {
              id: 't1',
              name: 'Bash',
              status: 'complete',
              startedAt: 1000,
              completedAt: 3500,
            },
          ]}
        />
      )

      // 2500ms = 2.5s
      expect(screen.getByText('2.5s')).toBeInTheDocument()
    })

    it('displays tool duration in milliseconds for short durations', () => {
      render(
        <SubagentItemV3
          {...defaultProps}
          nestedTools={[
            {
              id: 't1',
              name: 'Read',
              status: 'complete',
              startedAt: 1000,
              completedAt: 1800,
            },
          ]}
        />
      )

      // 800ms
      expect(screen.getByText('800ms')).toBeInTheDocument()
    })

    it('does not display duration when startedAt or completedAt is missing', () => {
      render(
        <SubagentItemV3
          {...defaultProps}
          nestedTools={[
            {
              id: 't1',
              name: 'Read',
              status: 'complete',
              startedAt: 1000,
              // no completedAt
            },
          ]}
        />
      )

      expect(screen.queryByText(/ms$/)).not.toBeInTheDocument()
      expect(screen.queryByText(/s$/)).not.toBeInTheDocument()
    })

    it('humanizes mcp__ nested tool names via the shared formatter', () => {
      render(
        <SubagentItemV3
          {...defaultProps}
          nestedTools={[
            { id: 't1', name: 'mcp__orion__knowledge_search', status: 'complete' },
          ]}
        />
      )

      // Shared lib formatToolNameForDisplay strips the internal mcp__orion__
      // prefix and title-cases: 'mcp__orion__knowledge_search' -> 'Knowledge Search'.
      expect(screen.getByText('Knowledge Search')).toBeInTheDocument()
    })
  })
})
