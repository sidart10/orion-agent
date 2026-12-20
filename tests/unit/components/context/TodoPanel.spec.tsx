/**
 * TodoPanel Component Tests
 * Test IDs: TP-001 to TP-008
 *
 * Tests for the Tasks section in the right sidebar.
 *
 * Phase 3 Redesign Changes:
 * - TP-006: TodoPanel always renders (never returns null), shows empty state
 */

import { describe, it, expect, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { TodoPanel } from '@/components/context/TodoPanel'
import { useTodoStore } from '@/stores/todoStore'

describe('TodoPanel', () => {
  beforeEach(() => {
    useTodoStore.getState().clear()
  })

  it('TP-001: renders todo items from store', () => {
    useTodoStore.getState().setItems('conv_1', [
      { content: 'Write tests', status: 'pending' },
      { content: 'Implement feature', status: 'in_progress', activeForm: 'Implementing feature' },
      { content: 'Review code', status: 'completed' },
    ])

    render(<TodoPanel />)

    expect(screen.getByText('Write tests')).toBeInTheDocument()
    expect(screen.getByText('Implementing feature')).toBeInTheDocument()
    expect(screen.getByText('Review code')).toBeInTheDocument()
  })

  it('TP-002: shows correct status icons', () => {
    useTodoStore.getState().setItems('conv_1', [
      { content: 'Pending task', status: 'pending' },
      { content: 'Active task', status: 'in_progress', activeForm: 'Doing active task' },
      { content: 'Done task', status: 'completed' },
    ])

    render(<TodoPanel />)

    const items = screen.getAllByTestId(/^todo-item-/)
    expect(items).toHaveLength(3)

    // Check status indicators exist
    expect(screen.getByTestId('todo-status-pending')).toBeInTheDocument()
    expect(screen.getByTestId('todo-status-in_progress')).toBeInTheDocument()
    expect(screen.getByTestId('todo-status-completed')).toBeInTheDocument()
  })

  it('TP-003: shows progress bar with correct percentage', () => {
    useTodoStore.getState().setItems('conv_1', [
      { content: 'Task A', status: 'completed' },
      { content: 'Task B', status: 'completed' },
      { content: 'Task C', status: 'in_progress', activeForm: 'Doing task C' },
      { content: 'Task D', status: 'pending' },
    ])

    render(<TodoPanel />)

    const progressBar = screen.getByTestId('todo-progress-bar')
    // 2/4 = 50%
    expect(progressBar).toHaveStyle({ width: '50%' })
  })

  it('TP-004: shows activeForm text for in_progress items', () => {
    useTodoStore.getState().setItems('conv_1', [
      { content: 'Fix bug', status: 'in_progress', activeForm: 'Fixing the bug' },
    ])

    render(<TodoPanel />)

    // Should show activeForm instead of content for in_progress items
    expect(screen.getByText('Fixing the bug')).toBeInTheDocument()
  })

  it('TP-005: shows strikethrough for completed items', () => {
    useTodoStore.getState().setItems('conv_1', [
      { content: 'Done task', status: 'completed' },
    ])

    render(<TodoPanel />)

    const item = screen.getByTestId('todo-item-0')
    const text = item.querySelector('[data-testid="todo-text"]')
    expect(text).toHaveClass('line-through')
  })

  it('TP-006: renders empty state when no items (never returns null)', () => {
    // Phase 3 Redesign: TodoPanel always renders, shows empty state instead of null
    const { container } = render(<TodoPanel />)

    // Component should NOT be empty - it should always render
    expect(container.innerHTML).not.toBe('')

    // Should show "No active tasks" empty state message
    expect(screen.getByText(/no active tasks/i)).toBeInTheDocument()

    // Should show progress bar at 0% width
    const progressBar = screen.getByTestId('todo-progress-bar')
    expect(progressBar).toHaveStyle({ width: '0%' })
  })

  it('TP-007: shows completion percentage', () => {
    useTodoStore.getState().setItems('conv_1', [
      { content: 'Task A', status: 'completed' },
      { content: 'Task B', status: 'in_progress', activeForm: 'Doing task B' },
      { content: 'Task C', status: 'pending' },
    ])

    render(<TodoPanel />)

    // 1 completed out of 3 total -> 33%
    expect(screen.getByText('33%')).toBeInTheDocument()
    expect(screen.getByTestId('todo-progress-bar')).toHaveStyle({ width: '33%' })
  })
})
