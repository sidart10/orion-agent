/**
 * ContextSection Component Tests (Redesigned)
 * Shows commands from COMMAND_REGISTRY (static, build-time generated).
 * Future: skills, agents, web, MCPs.
 *
 * Test IDs: CS-CTX-001 through CS-CTX-007
 */

import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'

// Mock COMMAND_REGISTRY with controlled data
vi.mock('@/lib/slash-commands/generated-registry', () => ({
  COMMAND_REGISTRY: [
    { name: '/clear', description: 'Clear', category: 'command', source: 'builtin', dbCategory: 'conversation', priority: 10 },
    { name: '/compact', description: 'Compact', category: 'command', source: 'builtin', dbCategory: 'conversation', priority: 20 },
  ],
}))

import { ContextSection } from '@/components/context/ContextSection'

describe('ContextSection (Redesigned)', () => {
  describe('Commands subsection', () => {
    it('CS-CTX-002: renders section header', () => {
      render(<ContextSection sessionId="session-1" />)
      expect(screen.getByText('Context')).toBeInTheDocument()
    })

    it('CS-CTX-003: renders Commands subsection header when commands exist', () => {
      render(<ContextSection sessionId="session-1" />)
      expect(screen.getByText('Commands')).toBeInTheDocument()
    })

    it('CS-CTX-005: renders individual command items from COMMAND_REGISTRY', () => {
      render(<ContextSection sessionId="session-1" />)

      expect(screen.getByText('/clear')).toBeInTheDocument()
      expect(screen.getByText('/compact')).toBeInTheDocument()
    })

    it('CS-CTX-006: applies custom className', () => {
      const { container } = render(
        <ContextSection sessionId="session-1" className="custom-class" />
      )
      expect(container.firstChild).toHaveClass('custom-class')
    })
  })

  describe('Optional props', () => {
    it('CS-CTX-007: renders when sessionId is undefined', () => {
      render(<ContextSection />)
      expect(screen.getByText('/clear')).toBeInTheDocument()
    })
  })
})
