/**
 * WebPreview Component Tests
 * Phase 2: Preview Components for Permission UI
 * Epic A2: Progressive Permission UI
 *
 * Test IDs: WEB-PREV-001 through WEB-PREV-012
 */

import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { WebPreview } from '@/components/chat/permission/previews/WebPreview'

describe('WebPreview Component', () => {
  describe('WebFetch Layout', () => {
    it('WEB-PREV-001: renders globe icon for WebFetch', () => {
      render(<WebPreview toolName="WebFetch" url="https://example.com" />)

      const icon = screen.getByTestId('globe-icon')
      expect(icon).toBeInTheDocument()
    })

    it('WEB-PREV-002: shows "Fetch content from" label for WebFetch', () => {
      render(<WebPreview toolName="WebFetch" url="https://api.example.com" />)

      expect(screen.getByText('Fetch content from')).toBeInTheDocument()
    })

    it('WEB-PREV-003: shows URL', () => {
      render(<WebPreview toolName="WebFetch" url="https://docs.example.com/api" />)

      expect(screen.getByText(/docs\.example\.com/)).toBeInTheDocument()
    })

    it('WEB-PREV-004: URL is a clickable link', () => {
      render(<WebPreview toolName="WebFetch" url="https://example.com/page" />)

      const link = screen.getByRole('link')
      expect(link).toHaveAttribute('href', 'https://example.com/page')
    })
  })

  describe('WebSearch Layout', () => {
    it('WEB-PREV-005: renders search icon for WebSearch', () => {
      render(<WebPreview toolName="WebSearch" query="typescript patterns" />)

      const icon = screen.getByTestId('search-icon')
      expect(icon).toBeInTheDocument()
    })

    it('WEB-PREV-006: shows "Search web for" label for WebSearch', () => {
      render(<WebPreview toolName="WebSearch" query="react best practices" />)

      expect(screen.getByText('Search web for')).toBeInTheDocument()
    })

    it('WEB-PREV-007: shows search query', () => {
      render(<WebPreview toolName="WebSearch" query="vitest mocking guide" />)

      expect(screen.getByText(/vitest mocking guide/)).toBeInTheDocument()
    })
  })

  describe('URL Handling', () => {
    it('WEB-PREV-008: truncates long URLs with ellipsis', () => {
      const longUrl = 'https://very-long-domain.example.com/path/to/some/very/long/endpoint?with=params&and=more'
      render(<WebPreview toolName="WebFetch" url={longUrl} />)

      const urlElement = screen.getByTestId('web-url-display')
      // Should be truncated
      expect(urlElement).toHaveClass('truncate')
    })

    it('WEB-PREV-009: highlights domain in URL (visually distinct)', () => {
      render(
        <WebPreview
          toolName="WebFetch"
          url="https://api.example.com/v2/users"
        />
      )

      const domain = screen.getByTestId('url-domain')
      expect(domain).toHaveTextContent('api.example.com')
      // Domain should be visually distinct (bold or different color)
      expect(domain).toHaveClass('font-medium')
    })
  })

  describe('Styling', () => {
    it('WEB-PREV-010: icon has muted color (safe operation)', () => {
      render(<WebPreview toolName="WebFetch" url="https://example.com" />)

      const icon = screen.getByTestId('globe-icon')
      expect(icon).toHaveClass('text-orion-fg-muted')
    })

    it('WEB-PREV-011: link has appropriate hover state', () => {
      render(<WebPreview toolName="WebFetch" url="https://example.com" />)

      const link = screen.getByRole('link')
      expect(link).toHaveClass('hover:underline')
    })

    it('WEB-PREV-012: link opens in new tab with security attributes', () => {
      render(<WebPreview toolName="WebFetch" url="https://example.com" />)

      const link = screen.getByRole('link')
      expect(link).toHaveAttribute('target', '_blank')
      expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    })
  })
})
