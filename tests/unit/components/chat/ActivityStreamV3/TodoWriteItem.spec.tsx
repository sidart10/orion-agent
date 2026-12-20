/**
 * TodoWriteItem Component Tests
 *
 * Phase 2 Redesign Changes:
 * - "View in Sidebar" link/button is REMOVED entirely
 * - onViewClick prop is REMOVED from the component interface
 * - New test: verifies view-sidebar-link testid never appears
 */

import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { TodoWriteItem } from '@/components/chat/ActivityStreamV3/TodoWriteItem'

describe('TodoWriteItem', () => {
  it('renders item count', () => {
    render(<TodoWriteItem itemCount={5} />)

    expect(screen.getByText('- 5 items')).toBeInTheDocument()
  })

  it('singularizes item when count is 1', () => {
    render(<TodoWriteItem itemCount={1} />)

    expect(screen.getByText('- 1 item')).toBeInTheDocument()
  })

  it('shows "Updated task list" text', () => {
    render(<TodoWriteItem itemCount={3} />)

    expect(screen.getByText('Updated task list')).toBeInTheDocument()
  })

  it('does NOT render view sidebar link (removed in Phase 2)', () => {
    // Phase 2 Redesign: onViewClick prop and "view in sidebar" link are removed
    // The component should NEVER render a view-sidebar-link, even if somehow
    // an onViewClick prop is passed (TypeScript would catch this, but test runtime too)
    render(<TodoWriteItem itemCount={3} />)

    expect(screen.queryByTestId('view-sidebar-link')).not.toBeInTheDocument()
    expect(screen.queryByText('view in sidebar')).not.toBeInTheDocument()
  })

  it('does NOT accept onViewClick prop (interface removed)', () => {
    // Phase 2 Redesign: The onViewClick prop should not exist on the interface
    // If the component still accepts it, this test will FAIL because the link will render
    //
    // We cast to any to bypass TypeScript in the test - we're testing runtime behavior
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const props: any = { itemCount: 3, onViewClick: () => {} }
    render(<TodoWriteItem {...props} />)

    // Even with onViewClick passed, the link should NOT render (prop is removed from component)
    expect(screen.queryByTestId('view-sidebar-link')).not.toBeInTheDocument()
    expect(screen.queryByText('view in sidebar')).not.toBeInTheDocument()
  })

  it('renders checklist icon', () => {
    const { container } = render(<TodoWriteItem itemCount={3} />)

    // ListChecks icon should be present
    const svg = container.querySelector('svg')
    expect(svg).toBeInTheDocument()
    expect(svg).toHaveClass('text-orion-gold')
  })

  it('applies custom className', () => {
    render(<TodoWriteItem itemCount={3} className="mt-4" />)

    expect(screen.getByTestId('todo-write-item')).toHaveClass('mt-4')
  })

  it('handles zero items', () => {
    render(<TodoWriteItem itemCount={0} />)

    expect(screen.getByText('- 0 items')).toBeInTheDocument()
  })
})