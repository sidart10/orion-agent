/**
 * PermissionHeader — access profile badge (#587 Phase A, B6 / user story 21).
 *
 * The prompt shows which access profile the session is in so the user
 * understands why they are being asked. The field is additive: an event
 * without `accessMode` renders no badge.
 */

import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { PermissionHeader } from '@/components/chat/permission'
import { createMockPermissionRequest } from '../../../../utils/permission-mocks'

describe('PermissionHeader access profile', () => {
  it('PERM-HDR-013: shows "Sandboxed" when the session asked in Sandboxed', () => {
    render(
      <PermissionHeader
        request={createMockPermissionRequest({ accessMode: 'sandboxed' })}
        onCollapse={vi.fn()}
      />
    )
    expect(screen.getByTestId('permission-access-profile')).toHaveTextContent('Sandboxed')
  })

  it('PERM-HDR-014: shows "Unrestricted" when the session asked in Unrestricted', () => {
    render(
      <PermissionHeader
        request={createMockPermissionRequest({ accessMode: 'unrestricted' })}
        onCollapse={vi.fn()}
      />
    )
    expect(screen.getByTestId('permission-access-profile')).toHaveTextContent('Unrestricted')
  })

  it('PERM-HDR-015: omits the profile badge when the event carried no accessMode', () => {
    render(
      <PermissionHeader
        request={createMockPermissionRequest()}
        onCollapse={vi.fn()}
      />
    )
    expect(screen.queryByTestId('permission-access-profile')).not.toBeInTheDocument()
  })
})
