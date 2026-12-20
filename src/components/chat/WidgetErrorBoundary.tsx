'use client'
import React from 'react'

/**
 * `fallback` may be a static node OR a function that receives the caught error
 * (so the rich error panel can show the actual failure message). Backward
 * compatible: existing static-node callers keep working unchanged.
 */
interface Props {
  children: React.ReactNode
  fallback: React.ReactNode | ((error?: Error) => React.ReactNode)
}
interface State { hasError: boolean; error?: Error }

export class WidgetErrorBoundary extends React.Component<Props, State> {
  state: State = { hasError: false }
  static getDerivedStateFromError(error: Error) { return { hasError: true, error } }
  componentDidCatch(error: Error) {
    console.warn('[WidgetErrorBoundary] Render failed:', error.message)
  }
  render() {
    if (!this.state.hasError) return this.props.children
    return typeof this.props.fallback === 'function'
      ? this.props.fallback(this.state.error)
      : this.props.fallback
  }
}
