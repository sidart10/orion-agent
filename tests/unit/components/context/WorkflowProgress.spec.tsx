/**
 * WorkflowProgress Component Tests
 *
 * Tests for the CCW workflow progress renderer that replaces TodoPanel
 * in the ContextSidebar when a workflow is active.
 *
 * Covers:
 * - Component rendering for flow-style, queue-style, and loop-style events
 * - Status badge color mapping
 * - Progress bar fill percentage
 * - Auto-dismiss on completion (5s timer)
 * - Failed status persistence (no auto-dismiss)
 * - Event normalization (normalizeCcwEvent)
 * - Active workflow detection (isActiveWorkflow)
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, act } from '@testing-library/react'
import {
  WorkflowProgress,
  normalizeCcwEvent,
  isActiveWorkflow,
} from '@/components/context/WorkflowProgress'

// Mock @iconify/react to avoid network requests
vi.mock('@iconify/react', () => ({
  Icon: ({ icon, className }: { icon: string; className?: string }) => (
    <span data-testid={`icon-${icon}`} className={className} />
  ),
}))

// ─── Helpers ──────────────────────────────────────────────────────────────────

function makeEvent(overrides: Record<string, unknown> = {}): {
  type: string
  timestamp: number
  [key: string]: unknown
} {
  return {
    type: 'CCW_FLOW_UPDATE',
    timestamp: Date.now(),
    status: 'running',
    ...overrides,
  }
}

// ─── Component Tests ──────────────────────────────────────────────────────────

describe('WorkflowProgress', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('renders header and status badge even with minimal event (only status)', () => {
    render(<WorkflowProgress event={makeEvent({ status: 'running' })} />)

    expect(screen.getByTestId('workflow-progress')).toBeInTheDocument()
    // Header text
    expect(screen.getByText('Workflow')).toBeInTheDocument()
    // Status badge text (capitalized)
    expect(screen.getByText('running')).toBeInTheDocument()
  })

  it('renders step list from nodeStates (flow-style event)', () => {
    const event = makeEvent({
      status: 'running',
      nodeStates: {
        'fetch-data': { status: 'completed', startedAt: '2026-03-21T10:00:00Z', completedAt: '2026-03-21T10:00:03Z' },
        'process-data': { status: 'running', startedAt: '2026-03-21T10:00:03Z' },
        'save-results': { status: 'pending' },
      },
    })

    render(<WorkflowProgress event={event} />)

    expect(screen.getByTestId('workflow-step-fetch-data')).toBeInTheDocument()
    expect(screen.getByTestId('workflow-step-process-data')).toBeInTheDocument()
    expect(screen.getByTestId('workflow-step-save-results')).toBeInTheDocument()
    // Progress text: 1 of 3 steps (only fetch-data is completed)
    expect(screen.getByText('1 of 3 steps')).toBeInTheDocument()
  })

  it('renders step list from items nested under event.state (queue stateUpdate)', () => {
    const event = makeEvent({
      status: undefined, // queue events have no top-level status
      state: {
        status: 'running',
        items: [
          { id: 'item-1', status: 'completed' },
          { id: 'item-2', status: 'executing' },
          { id: 'item-3', status: 'queued' },
        ],
      },
    })

    render(<WorkflowProgress event={event} />)

    expect(screen.getByTestId('workflow-step-item-1')).toBeInTheDocument()
    expect(screen.getByTestId('workflow-step-item-2')).toBeInTheDocument()
    expect(screen.getByTestId('workflow-step-item-3')).toBeInTheDocument()
    // 1 completed of 3
    expect(screen.getByText('1 of 3 steps')).toBeInTheDocument()
  })

  it('renders iteration/step text for loop-style events with no steps', () => {
    const event = makeEvent({
      status: 'running',
      currentIteration: 3,
      currentCliStep: 2,
    })

    render(<WorkflowProgress event={event} />)

    expect(screen.getByText(/Iteration 3/)).toBeInTheDocument()
    expect(screen.getByText(/step 2/)).toBeInTheDocument()
  })

  describe('Status badge colors', () => {
    it('shows gold color for running status', () => {
      render(<WorkflowProgress event={makeEvent({ status: 'running' })} />)

      const badge = screen.getByText('running')
      expect(badge.className).toContain('text-orion-gold')
    })

    it('shows success color for completed status', () => {
      render(<WorkflowProgress event={makeEvent({ status: 'completed' })} />)

      const badge = screen.getByText('completed')
      expect(badge.className).toContain('text-orion-success')
    })

    it('shows error color for failed status', () => {
      render(<WorkflowProgress event={makeEvent({ status: 'failed' })} />)

      const badge = screen.getByText('failed')
      expect(badge.className).toContain('text-orion-error')
    })

    it('shows warning color for paused status', () => {
      render(<WorkflowProgress event={makeEvent({ status: 'paused' })} />)

      const badge = screen.getByText('paused')
      expect(badge.className).toContain('text-orion-warning')
    })
  })

  it('reads finalStatus from LOOP_COMPLETED events when status is absent', () => {
    const event = makeEvent({
      type: 'CCW_LOOP_UPDATE',
      status: undefined,
      finalStatus: 'completed',
    })

    render(<WorkflowProgress event={event} />)

    const badge = screen.getByText('completed')
    expect(badge.className).toContain('text-orion-success')
  })

  it('reads state.status from queue stateUpdate events', () => {
    const event = makeEvent({
      type: 'CCW_QUEUE_UPDATE',
      status: undefined,
      state: { status: 'failed', error: 'Queue processing failed' },
    })

    render(<WorkflowProgress event={event} />)

    const badge = screen.getByText('failed')
    expect(badge.className).toContain('text-orion-error')
  })

  it('progress bar fill percentage matches completed/total ratio', () => {
    const event = makeEvent({
      status: 'running',
      nodeStates: {
        'step-1': { status: 'completed' },
        'step-2': { status: 'completed' },
        'step-3': { status: 'running' },
        'step-4': { status: 'pending' },
      },
    })

    render(<WorkflowProgress event={event} />)

    const bar = screen.getByTestId('workflow-progress-bar')
    // 2 of 4 = 50%
    expect(bar.style.width).toBe('50%')
    expect(screen.getByText('2 of 4 steps')).toBeInTheDocument()
  })

  it('auto-dismisses after 5 seconds when status is completed', () => {
    const onDismiss = vi.fn()
    render(
      <WorkflowProgress
        event={makeEvent({ status: 'completed' })}
        onDismiss={onDismiss}
      />
    )

    // Should be visible initially
    expect(screen.getByTestId('workflow-progress')).toBeInTheDocument()
    expect(onDismiss).not.toHaveBeenCalled()

    // Advance 5 seconds
    act(() => {
      vi.advanceTimersByTime(5000)
    })

    expect(onDismiss).toHaveBeenCalledTimes(1)
    // Component should render null after dismissal
    expect(screen.queryByTestId('workflow-progress')).not.toBeInTheDocument()
  })

  it('failed status persists and never auto-dismisses', () => {
    const onDismiss = vi.fn()
    render(
      <WorkflowProgress
        event={makeEvent({ status: 'failed', error: 'Something broke' })}
        onDismiss={onDismiss}
      />
    )

    // Should be visible
    expect(screen.getByTestId('workflow-progress')).toBeInTheDocument()

    // Advance well past the auto-dismiss time
    act(() => {
      vi.advanceTimersByTime(30_000)
    })

    // Should still be visible — no auto-dismiss for failed
    expect(screen.getByTestId('workflow-progress')).toBeInTheDocument()
    expect(onDismiss).not.toHaveBeenCalled()
  })

  it('gracefully handles event with only status field (no steps, no iteration)', () => {
    const event = makeEvent({ status: 'running' })
    // Remove any extra fields
    delete event.nodeStates
    delete event.items

    // Should not crash
    const { container } = render(<WorkflowProgress event={event} />)
    expect(container.firstChild).not.toBeNull()
    expect(screen.getByText('Workflow')).toBeInTheDocument()
    // No progress bar (no steps)
    expect(screen.queryByTestId('workflow-progress-bar')).not.toBeInTheDocument()
  })

  it('gracefully handles queue itemUpdate event (no items array, no top-level status)', () => {
    const event = makeEvent({
      type: 'CCW_QUEUE_UPDATE',
      action: 'itemUpdate',
      status: undefined,
      // itemUpdate events have a single item, not items array
      item: { id: 'item-5', status: 'completed' },
    })

    // Should not crash — falls back to 'unknown' status
    render(<WorkflowProgress event={event} />)
    expect(screen.getByTestId('workflow-progress')).toBeInTheDocument()
    expect(screen.getByText('unknown')).toBeInTheDocument()
  })

  it('unknown status values get default gold styling', () => {
    render(<WorkflowProgress event={makeEvent({ status: 'initializing' })} />)

    const badge = screen.getByText('initializing')
    // Default colors are gold
    expect(badge.className).toContain('text-orion-gold')
  })

  it('renders duration text when step has durationMs via nodeStates timestamps', () => {
    const event = makeEvent({
      status: 'running',
      nodeStates: {
        'slow-step': {
          status: 'completed',
          startedAt: '2026-03-21T10:00:00.000Z',
          completedAt: '2026-03-21T10:00:45.000Z',
        },
      },
    })

    render(<WorkflowProgress event={event} />)

    // 45 seconds formatted as "45s"
    expect(screen.getByText('45s')).toBeInTheDocument()
  })

  // No-italics design lock: label renders in serif WITHOUT italic
  // (stale `italic` assertion fixed 2026-06-11 — pre-existing failure).
  it('renders label in serif when present', () => {
    const event = makeEvent({
      status: 'running',
      label: 'Deploy to production',
    })

    render(<WorkflowProgress event={event} />)

    const labelEl = screen.getByText('Deploy to production')
    expect(labelEl).toBeInTheDocument()
    expect(labelEl.className).not.toContain('italic')
    expect(labelEl.className).toContain('font-serif')
  })

  it('renders error text when error is present', () => {
    render(
      <WorkflowProgress
        event={makeEvent({
          status: 'failed',
          error: 'Connection refused: ECONNREFUSED',
        })}
      />
    )

    expect(screen.getByText('Connection refused: ECONNREFUSED')).toBeInTheDocument()
  })

  it('renders currentAction hint at bottom', () => {
    render(
      <WorkflowProgress
        event={makeEvent({
          status: 'running',
          currentAction: 'Running exa search...',
        })}
      />
    )

    expect(screen.getByText('Running exa search...')).toBeInTheDocument()
  })
})

// ─── normalizeCcwEvent Tests ──────────────────────────────────────────────────

describe('normalizeCcwEvent', () => {
  it('unwraps nested state from queue events', () => {
    const event = makeEvent({
      status: undefined,
      state: {
        status: 'running',
        items: [{ id: 'q1', status: 'pending' }],
        error: 'partial failure',
      },
    })

    const norm = normalizeCcwEvent(event)

    expect(norm.status).toBe('running')
    expect(norm.items).toEqual([{ id: 'q1', status: 'pending' }])
    expect(norm.error).toBe('partial failure')
  })

  it('uses finalStatus when status is absent', () => {
    const event = makeEvent({
      status: undefined,
      finalStatus: 'completed',
    })

    const norm = normalizeCcwEvent(event)
    expect(norm.status).toBe('completed')
  })

  it('falls back to unknown when no status fields are present', () => {
    const event = makeEvent({
      status: undefined,
      finalStatus: undefined,
    })

    const norm = normalizeCcwEvent(event)
    expect(norm.status).toBe('unknown')
  })

  it('extracts currentIteration and currentCliStep from loop events', () => {
    const event = makeEvent({
      status: 'running',
      currentIteration: 5,
      currentCliStep: 3,
    })

    const norm = normalizeCcwEvent(event)
    expect(norm.currentIteration).toBe(5)
    expect(norm.currentCliStep).toBe(3)
  })

  it('prefers top-level items over state.items', () => {
    const event = makeEvent({
      status: 'running',
      items: [{ id: 'top-1', status: 'completed' }],
      state: {
        items: [{ id: 'nested-1', status: 'pending' }],
      },
    })

    const norm = normalizeCcwEvent(event)
    // Top-level items take precedence via `event.items ?? state?.items`
    expect(norm.items).toEqual([{ id: 'top-1', status: 'completed' }])
  })

  it('prefers top-level status over state.status', () => {
    const event = makeEvent({
      status: 'completed',
      state: { status: 'running' },
    })

    const norm = normalizeCcwEvent(event)
    expect(norm.status).toBe('completed')
  })
})

// ─── isActiveWorkflow Tests ──────────────────────────────────────────────────

describe('isActiveWorkflow', () => {
  it('returns true for running status', () => {
    expect(isActiveWorkflow(makeEvent({ status: 'running' }))).toBe(true)
  })

  it('returns true for failed status (persists until dismissed)', () => {
    expect(isActiveWorkflow(makeEvent({ status: 'failed' }))).toBe(true)
  })

  it('returns true for completed status (still active until auto-dismiss)', () => {
    expect(isActiveWorkflow(makeEvent({ status: 'completed' }))).toBe(true)
  })

  it('returns true for paused status (non-terminal)', () => {
    expect(isActiveWorkflow(makeEvent({ status: 'paused' }))).toBe(true)
  })

  it('returns true for unknown status (non-terminal)', () => {
    expect(isActiveWorkflow(makeEvent({ status: 'initializing' }))).toBe(true)
  })
})
