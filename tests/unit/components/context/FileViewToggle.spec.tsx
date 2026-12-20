/**
 * FileViewToggle unit tests — renders both pills, marks the active one, shows the
 * folder count, and fires onChange.
 *
 * Source: PLAN-right-sidebar-redesign-2026-06-04 D3 (TASK-003).
 */

import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { FileViewToggle } from '@/components/context/FileViewToggle'

describe('FileViewToggle', () => {
  it('renders both pills with the folder count and marks "By type" active by default', () => {
    render(<FileViewToggle view="type" onChange={() => {}} folderCount={5} />)

    const byType = screen.getByRole('button', { name: /by type/i })
    const folders = screen.getByRole('button', { name: /folders/i })
    expect(byType).toHaveAttribute('aria-pressed', 'true')
    expect(folders).toHaveAttribute('aria-pressed', 'false')
    expect(folders).toHaveTextContent('5')
  })

  it('marks Folders active when view=folders', () => {
    render(<FileViewToggle view="folders" onChange={() => {}} folderCount={3} />)
    expect(screen.getByRole('button', { name: /folders/i })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  })

  it('fires onChange when a pill is clicked', () => {
    const onChange = vi.fn()
    render(<FileViewToggle view="type" onChange={onChange} folderCount={2} />)

    fireEvent.click(screen.getByRole('button', { name: /folders/i }))
    expect(onChange).toHaveBeenCalledWith('folders')

    fireEvent.click(screen.getByRole('button', { name: /by type/i }))
    expect(onChange).toHaveBeenCalledWith('type')
  })
})
