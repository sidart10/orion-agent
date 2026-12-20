/**
 * LaunchpadView — chat-first Command Center home (WFS-command-center-home,
 * IMPL-005 / VF-008: NEW spec — no LaunchpadView spec existed before).
 *
 * Verifies the rebuilt structure (long-form reference:
 * docs/design/reference/new-chat-launchpad.md): no ✲ star; Inter greeting
 * (font-serif resolves to Inter), no stat line above the composer; the four real-data
 * modules (Needs-you-today / In-progress / Active-projects / Automations) render
 * from mocked hooks and hide gracefully when empty; row clicks STAGE
 * (onTaskActivate) while the gold CTA HANDS OFF (onTaskHandoff); project /
 * automation rows fire their callbacks; the composer receives initialText.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

// ── mocks (mock-prefixed so vi.mock hoisting can reference them) ───────────
const mockNeeds = vi.fn()
const mockInProgress = vi.fn()
const mockProjects = vi.fn()
const mockStats = vi.fn()
const mockJobs = vi.fn()
const mockLoadJobs = vi.fn()
const mockHasUserCreatedData = vi.fn()

// Stub the heavy ChatInput (Tiptap editor + stores) — assert initialText passes.
vi.mock('@/components/chat/ChatInput', () => ({
  ChatInput: ({ initialText }: { initialText?: string }) => (
    <div data-testid="chat-input" data-initial-text={initialText ?? ''} />
  ),
}))

vi.mock('@/hooks/useNeedsAttention', () => ({
  useNeedsAttention: () => mockNeeds(),
}))

vi.mock('@/hooks/useCommandCenter', () => ({
  useInProgressTasks: () => mockInProgress(),
  useActiveProjectsWithCounts: () => mockProjects(),
  useHomeStats: () => mockStats(),
}))

vi.mock('@/stores/authStore', () => ({
  useAuthStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({ user: { displayName: 'Sid Dani' } }),
}))

vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: Object.assign(
    (selector: (s: Record<string, unknown>) => unknown) =>
      selector({ activeSession: { conversationId: 'conv-1' }, recentSessions: [] }),
    {
      getState: () => ({
        activeSession: { conversationId: 'conv-1' },
        recentSessions: [],
      }),
    },
  ),
}))

vi.mock('@/stores/cronStore', () => ({
  useCronStore: Object.assign(
    (selector: (s: Record<string, unknown>) => unknown) => selector({ jobs: mockJobs() }),
    { getState: () => ({ jobs: mockJobs(), loadJobs: mockLoadJobs }) },
  ),
}))

vi.mock('@/lib/cron-helpers', () => ({
  formatRelativeTime: () => 'recently',
  formatDateTime: () => 'soon',
  isFailingStatus: (s: string | null | undefined) => s === 'error' || s === 'timeout',
}))

vi.mock('@/lib/para/queries/home-stats', () => ({
  hasUserCreatedData: () => mockHasUserCreatedData(),
}))

import { LaunchpadView } from '@/components/chat/LaunchpadView'

// Minimal ActiveTaskWithProject-shaped fixture (hooks are mocked, so the full
// ParaTask type is not required at the call boundary).
type Taskish = {
  id: string
  title: string
  projectId: string | null
  projectName: string | null
  status: string
  dueDate: string | null
  sessionId: string | null
}
const task = (over: Partial<Taskish> = {}): Taskish => ({
  id: 't1',
  title: 'Configure Phase 0 Discord channels',
  projectId: 'p1',
  projectName: 'Orion Go-to-Market',
  status: 'todo',
  dueDate: null,
  sessionId: null,
  ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  mockNeeds.mockReturnValue({ tasks: [], total: 0 })
  mockInProgress.mockReturnValue([])
  mockProjects.mockReturnValue([])
  mockStats.mockReturnValue({ notes: 0, sessions: 0, areas: 0 })
  mockJobs.mockReturnValue([])
  mockHasUserCreatedData.mockResolvedValue(true)
})

describe('LaunchpadView — Command Center home', () => {
  it('renders the greeting and NO ✲ star glyph', () => {
    const { container } = render(<LaunchpadView />)
    expect(screen.getByTestId('launchpad')).toBeInTheDocument()
    expect(screen.getByText(/Good \w+, Sid\./)).toBeInTheDocument()
    expect(container.textContent).not.toContain('✲')
  })

  it('calls cron loadJobs on mount (rail data is not loaded app-wide)', () => {
    render(<LaunchpadView />)
    expect(mockLoadJobs).toHaveBeenCalled()
  })

  it('does NOT render the stat line above the composer (removed 2026-06-14)', () => {
    mockNeeds.mockReturnValue({ tasks: [task()], total: 9 })
    mockJobs.mockReturnValue([
      { id: 'j1', name: 'A', enabled: true, lastStatus: 'ok', lastRunAt: null, nextRunAt: null, runningAtMs: null },
    ])
    mockStats.mockReturnValue({ notes: 14450, sessions: 661, areas: 9 })
    render(<LaunchpadView />)
    // The "N need you today · M automations live · NN notes" line is gone.
    expect(screen.queryByText(/need you today/)).toBeNull()
    expect(screen.queryByText(/automations live/)).toBeNull()
    expect(screen.queryByText(/notes in memory/)).toBeNull()
  })

  it('Needs-you-today: row click STAGES (onTaskActivate); CTA HANDS OFF (onTaskHandoff)', async () => {
    const user = userEvent.setup()
    const onTaskActivate = vi.fn()
    const onTaskHandoff = vi.fn()
    mockNeeds.mockReturnValue({ tasks: [task()], total: 1 })
    render(<LaunchpadView onTaskActivate={onTaskActivate} onTaskHandoff={onTaskHandoff} />)

    // Plain row click → stage (not hand off).
    await user.click(screen.getByText('Configure Phase 0 Discord channels'))
    expect(onTaskActivate).toHaveBeenCalledTimes(1)
    expect(onTaskHandoff).not.toHaveBeenCalled()

    // CTA click → hand off, and stopPropagation prevents a second stage.
    // Exact name disambiguates the CTA button from the row div[role=button],
    // whose accessible name also contains the CTA text.
    await user.click(screen.getByRole('button', { name: 'Ask Orion to handle it' }))
    expect(onTaskHandoff).toHaveBeenCalledTimes(1)
    expect(onTaskActivate).toHaveBeenCalledTimes(1)
  })

  it('row actions expose Orion focus rings for keyboard users', async () => {
    mockNeeds.mockReturnValue({ tasks: [task()], total: 1 })
    mockProjects.mockReturnValue([{ id: 'p1', name: 'Orion Go-to-Market', openCount: 10, hot: true }])
    mockJobs.mockReturnValue([
      { id: 'j1', name: 'Morning Finance Brief', enabled: true, lastStatus: 'ok', lastRunAt: 'x', nextRunAt: 'y', runningAtMs: null },
    ])

    render(<LaunchpadView />)

    expect(
      screen.getByRole('button', { name: /Configure Phase 0 Discord channels/i }).className,
    ).toContain('focus-visible:ring-orion-gold')
    expect(
      screen.getByRole('button', { name: 'Ask Orion to handle it' }).className,
    ).toContain('focus-visible:ring-orion-gold')
    await screen.findByRole('button', { name: /Morning Finance Brief/i })

    const projectRow = screen
      .getAllByRole('button', { name: /Orion Go-to-Market/i })
      .find((button) => button.textContent?.includes('10 open'))
    expect(projectRow?.className).toContain(
      'focus-visible:ring-orion-gold',
    )
    expect(screen.getByRole('button', { name: /Morning Finance Brief/i }).className).toContain(
      'focus-visible:ring-orion-gold',
    )
  })

  it('In-progress row click fires onInProgressActivate', async () => {
    const user = userEvent.setup()
    const onInProgressActivate = vi.fn()
    mockInProgress.mockReturnValue([task({ id: 'ip1', title: 'EP1: Scene-level video assembly' })])
    render(<LaunchpadView onInProgressActivate={onInProgressActivate} />)

    expect(screen.getByText(/In progress/i)).toBeInTheDocument()
    await user.click(screen.getByText('EP1: Scene-level video assembly'))
    expect(onInProgressActivate).toHaveBeenCalledTimes(1)
  })

  it('Active projects render with open counts; click fires onProjectActivate', async () => {
    const user = userEvent.setup()
    const onProjectActivate = vi.fn()
    mockProjects.mockReturnValue([
      { id: 'p1', name: 'Orion Go-to-Market', openCount: 10, hot: true },
      { id: 'p2', name: 'AI Consciousness Novel', openCount: 1, hot: false },
    ])
    render(<LaunchpadView onProjectActivate={onProjectActivate} />)

    expect(screen.getByText('10 open')).toBeInTheDocument()
    // Project name appears in the rail row (the only "Active projects" surface here).
    await user.click(screen.getByText('AI Consciousness Novel'))
    expect(onProjectActivate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'p2', name: 'AI Consciousness Novel' }),
    )
  })

  it('Automations: healthy rows + a single amber attention summary; click fires onAutomationActivate', async () => {
    const user = userEvent.setup()
    const onAutomationActivate = vi.fn()
    mockJobs.mockReturnValue([
      { id: 'j1', name: 'Morning Finance Brief', enabled: true, lastStatus: 'ok', lastRunAt: 'x', nextRunAt: 'y', runningAtMs: null },
      { id: 'j2', name: 'VC Monitor', enabled: false, lastStatus: null, lastRunAt: null, nextRunAt: null, runningAtMs: null },
    ])
    render(<LaunchpadView onAutomationActivate={onAutomationActivate} />)

    expect(screen.getByText('Morning Finance Brief')).toBeInTheDocument()
    expect(screen.getByText(/1 automation need.*attention/i)).toBeInTheDocument()
    await user.click(screen.getByText('Morning Finance Brief'))
    expect(onAutomationActivate).toHaveBeenCalled()
  })

  it('hides every module + footer when all data is empty (no fake empty-state)', () => {
    render(<LaunchpadView />)
    // Exact, case-sensitive section-label strings, so a looser match such as
    // `/Automations/i` cannot hit other copy that mentions automations.
    expect(screen.queryByText('Needs you today')).toBeNull()
    expect(screen.queryByText('In progress')).toBeNull()
    expect(screen.queryByText('Active projects')).toBeNull()
    expect(screen.queryByText('Automations')).toBeNull()
    expect(screen.queryByText(/second brain/i)).toBeNull()
    // Greeting + composer are always present.
    expect(screen.getByText(/Good \w+, Sid\./)).toBeInTheDocument()
    expect(screen.getByTestId('chat-input')).toBeInTheDocument()
  })

  it('renders first-run starters when only seeded data exists', async () => {
    const onStarterDraft = vi.fn()
    const onSend = vi.fn()
    mockHasUserCreatedData.mockResolvedValue(false)

    render(<LaunchpadView onSend={onSend} onStarterDraft={onStarterDraft} />)

    await screen.findByRole('button', { name: "Start a project I've been putting off" })
    expect(screen.queryByText('Needs you today')).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: 'Make a plan for this week' }))
    expect(onStarterDraft).toHaveBeenCalledWith('Help me make a practical plan for this week.')

    await userEvent.click(screen.getByRole('button', { name: 'What can you actually do?' }))
    expect(onSend).toHaveBeenCalledWith('What can you actually do for me in Orion?')
  })

  it('renders the footer stat line when notes > 0', () => {
    mockStats.mockReturnValue({ notes: 14450, sessions: 661, areas: 9 })
    render(<LaunchpadView />)
    expect(screen.getByText(/second brain, indexed/)).toBeInTheDocument()
    expect(screen.getByText('661')).toBeInTheDocument()
  })

  it('passes initialText through to the composer (stage-not-send seam)', () => {
    render(<LaunchpadView initialText="Let's work on: Configure Discord" />)
    expect(screen.getByTestId('chat-input')).toHaveAttribute(
      'data-initial-text',
      "Let's work on: Configure Discord",
    )
  })
})
