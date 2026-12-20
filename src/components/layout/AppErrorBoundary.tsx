'use client'

import React from 'react'
import { Sentry } from '@/lib/sentry'

interface Props {
  children: React.ReactNode
  fallbackLabel?: string
}

interface State {
  hasError: boolean
  error: Error | null
}

/**
 * Component-level error boundary for the main content area.
 * Catches React render crashes in chat + canvas without taking down the sidebar or shell.
 * Reports to Sentry with 'component' boundary tag.
 */
export class AppErrorBoundary extends React.Component<Props, State> {
  constructor(props: Props) {
    super(props)
    this.state = { hasError: false, error: null }
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error }
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    Sentry.captureException(error, {
      tags: { boundary: 'component' },
      extra: { componentStack: errorInfo.componentStack },
    })
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex flex-col items-center justify-center h-full bg-orion-bg text-orion-fg p-8">
          <h2 className="text-lg font-serif mb-3">
            {this.props.fallbackLabel || 'Something went wrong'}
          </h2>
          <p className="text-sm text-orion-fg-muted mb-6 text-center max-w-md">
            {this.state.error?.message || 'An unexpected error occurred in this panel.'}
          </p>
          <button
            onClick={() => this.setState({ hasError: false, error: null })}
            className="px-5 py-2.5 bg-orion-fg text-orion-bg text-sm font-medium hover:bg-orion-gold hover:text-[#1A1A1A] transition-colors"
          >
            Reload panel
          </button>
        </div>
      )
    }

    return this.props.children
  }
}
