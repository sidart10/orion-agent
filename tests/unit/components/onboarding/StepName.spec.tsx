import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { StepName } from '@/components/onboarding/wizard/StepName'

const mocks = vi.hoisted(() => ({
  getPreference: vi.fn<() => Promise<string | null>>(),
  setDisplayName: vi.fn(),
}))

vi.mock('@/lib/ipc/preferences', () => ({
  getPreference: mocks.getPreference,
  PREFERENCE_KEYS: { DISPLAY_NAME: 'display_name' },
}))

vi.mock('@/stores/authStore', () => ({
  useAuthStore: (selector: (state: { user: { displayName: string } }) => unknown) =>
    selector({ user: { displayName: 'Sid Test' } }),
}))

vi.mock('@/stores/onboardingTourStore', () => ({
  useOnboardingTourStore: {
    getState: () => ({ setDisplayName: mocks.setDisplayName }),
  },
}))

describe('StepName', () => {
  beforeEach(() => {
    mocks.getPreference.mockReset()
    mocks.getPreference.mockResolvedValue(null)
    mocks.setDisplayName.mockClear()
  })

  it('uses sharp Orion form controls with visible keyboard focus', async () => {
    render(<StepName state={{} as never} onAdvance={vi.fn()} />)

    const input = screen.getByRole('textbox', { name: /your name/i })
    await waitFor(() => expect(input).toHaveValue('Sid'))

    expect(input).toHaveClass('bg-orion-bg')
    expect(input).toHaveClass('placeholder:text-orion-fg-muted')
    expect(input).toHaveClass('focus-visible:ring-orion-gold')
    expect(input).not.toHaveClass('rounded-card')

    expect(screen.getByRole('button', { name: /i'll decide later/i })).toHaveClass('h-11')
    expect(screen.getByRole('button', { name: /continue/i })).toHaveClass('h-11')
  })

  it('submits the entered display name', async () => {
    const onAdvance = vi.fn()
    render(<StepName state={{} as never} onAdvance={onAdvance} />)

    const input = screen.getByRole('textbox', { name: /your name/i })
    await waitFor(() => expect(input).toHaveValue('Sid'))

    fireEvent.change(input, { target: { value: 'Priya' } })
    fireEvent.click(screen.getByRole('button', { name: /continue/i }))

    await waitFor(() => {
      expect(mocks.setDisplayName).toHaveBeenCalledWith('Priya')
      expect(onAdvance).toHaveBeenCalledWith({ user_name: 'Priya' })
    })
  })
})
