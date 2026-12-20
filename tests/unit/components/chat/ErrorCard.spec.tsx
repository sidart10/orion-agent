import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { ErrorCard } from '@/components/chat/ErrorCard'
import { OrionError, ErrorCodeMap } from '@/lib/sdk/types'

const noop = () => {}

describe('ErrorCard', () => {
  it('recoverable error → gold Retry + Ask Orion to fix, personified title', () => {
    render(
      <ErrorCard
        error={new Error('Failed reading config.ts')}
        retryAttempt={0}
        maxRetries={5}
        isSidecar={false}
        onRetry={noop}
        onAskOrionToFix={noop}
      />,
    )
    expect(screen.getByTestId('error-card')).toBeInTheDocument()
    expect(screen.getByText('Retry')).toBeInTheDocument()
    expect(screen.getByText('Ask Orion to fix')).toBeInTheDocument()
    expect(screen.getByText('Orion hit a problem reading config.ts')).toBeInTheDocument()
  })

  it('fatal (non-recoverable OrionError) → withholds gold, only Ask Orion to fix', () => {
    const fatal = new OrionError(ErrorCodeMap.AUTH_REQUIRED, 'Auth required')
    render(
      <ErrorCard
        error={fatal}
        retryAttempt={0}
        maxRetries={5}
        isSidecar={false}
        onRetry={noop}
        onAskOrionToFix={noop}
      />,
    )
    expect(screen.queryByText('Retry')).not.toBeInTheDocument()
    expect(screen.queryByText('Try Again')).not.toBeInTheDocument()
    expect(screen.getByText('Ask Orion to fix')).toBeInTheDocument()
    expect(screen.getByText(/can.t continue/)).toBeInTheDocument()
  })

  it('retrying state → disabled Retrying button + attempt counter', () => {
    render(
      <ErrorCard
        error={new Error('boom')}
        retryAttempt={2}
        maxRetries={5}
        isSidecar={false}
        onRetry={noop}
        onAskOrionToFix={noop}
      />,
    )
    expect(screen.getByText(/attempt 2 of 5/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Retrying/ })).toBeDisabled()
  })

  it('retryAttempt > 0 with a retry in flight → Retrying variant', () => {
    const onRetry = vi.fn()
    render(
      <ErrorCard
        error={new Error('boom')}
        retryAttempt={1}
        maxRetries={5}
        isInFlight
        isSidecar={false}
        onRetry={onRetry}
        onAskOrionToFix={noop}
      />,
    )
    expect(screen.getByText(/Retrying… attempt 1 of 5/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Retrying/ })).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
  })

  it('retryAttempt > 0 but nothing in flight (retry failed pre-stream) → recoverable Retry', () => {
    const onRetry = vi.fn()
    render(
      <ErrorCard
        error={new Error('Failed reading config.ts')}
        retryAttempt={1}
        maxRetries={5}
        isInFlight={false}
        isSidecar={false}
        onRetry={onRetry}
        onAskOrionToFix={noop}
      />,
    )
    expect(screen.queryByRole('button', { name: /Retrying/ })).not.toBeInTheDocument()
    expect(screen.queryByText(/attempt 1 of 5/)).not.toBeInTheDocument()
    expect(screen.getByText('Orion hit a problem reading config.ts')).toBeInTheDocument()
    const retry = screen.getByRole('button', { name: 'Retry' })
    expect(retry).toBeEnabled()
    fireEvent.click(retry)
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('exhausted state → Try Again label', () => {
    render(
      <ErrorCard
        error={new Error('boom')}
        retryAttempt={5}
        maxRetries={5}
        isSidecar={false}
        onRetry={noop}
        onAskOrionToFix={noop}
      />,
    )
    expect(screen.getByText('Try Again')).toBeInTheDocument()
  })

  it('sidecar error → recoverable Retry even as a plain Error', () => {
    render(
      <ErrorCard
        error={new Error('engine failed to start')}
        retryAttempt={0}
        maxRetries={5}
        isSidecar
        onRetry={noop}
        onAskOrionToFix={noop}
      />,
    )
    expect(screen.getByText('Retry')).toBeInTheDocument()
    expect(screen.getByText(/couldn.t start the AI engine/)).toBeInTheDocument()
  })
})
