/**
 * CompletionStatsV3 Component Tests
 */

import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { CompletionStatsV3 } from '@/components/chat/ActivityStreamV3/CompletionStatsV3'

describe('CompletionStatsV3', () => {
  it('renders token count, cost, and duration', () => {
    render(
      <CompletionStatsV3
        costUsd={0.042}
        tokenCount={4200}
        durationMs={3500}
        stopReason="end_turn"
      />
    )

    expect(screen.getByText('4.2k tokens')).toBeInTheDocument()
    expect(screen.getByText('$0.042')).toBeInTheDocument()
    expect(screen.getByText('3.5s')).toBeInTheDocument()
  })

  it('formats small token counts without k suffix', () => {
    render(
      <CompletionStatsV3
        costUsd={0.001}
        tokenCount={500}
        durationMs={200}
        stopReason="end_turn"
      />
    )

    expect(screen.getByText('500 tokens')).toBeInTheDocument()
    expect(screen.getByText('200ms')).toBeInTheDocument()
  })

  it('hides cost when zero', () => {
    render(
      <CompletionStatsV3
        costUsd={0}
        tokenCount={100}
        durationMs={50}
        stopReason="end_turn"
      />
    )

    expect(screen.getByText('100 tokens')).toBeInTheDocument()
    expect(screen.queryByText('$0.000')).not.toBeInTheDocument()
  })

  it('hides stop reason for end_turn', () => {
    render(
      <CompletionStatsV3
        costUsd={0.01}
        tokenCount={1000}
        durationMs={1000}
        stopReason="end_turn"
      />
    )

    expect(screen.queryByTestId('stop-reason-warning')).not.toBeInTheDocument()
  })

  it('hides stop reason for tool_use', () => {
    render(
      <CompletionStatsV3
        costUsd={0.01}
        tokenCount={1000}
        durationMs={1000}
        stopReason="tool_use"
      />
    )

    expect(screen.queryByTestId('stop-reason-warning')).not.toBeInTheDocument()
  })

  it('shows stop reason warning for max_tokens', () => {
    render(
      <CompletionStatsV3
        costUsd={0.05}
        tokenCount={8000}
        durationMs={5000}
        stopReason="max_tokens"
      />
    )

    const warning = screen.getByTestId('stop-reason-warning')
    expect(warning).toBeInTheDocument()
    expect(warning).toHaveTextContent('Stopped: max_tokens')
  })

  it('shows stop reason warning for unknown reasons', () => {
    render(
      <CompletionStatsV3
        costUsd={0.01}
        tokenCount={100}
        durationMs={100}
        stopReason="content_filter"
      />
    )

    const warning = screen.getByTestId('stop-reason-warning')
    expect(warning).toHaveTextContent('Stopped: content_filter')
  })

  it('has correct data-testid', () => {
    render(
      <CompletionStatsV3
        costUsd={0.01}
        tokenCount={100}
        durationMs={100}
        stopReason="end_turn"
      />
    )

    expect(screen.getByTestId('completion-stats-v3')).toBeInTheDocument()
  })
})
