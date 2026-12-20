/**
 * ToolItemV3 Component Tests
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { ToolItemV3 } from '@/components/chat/ActivityStreamV3/ToolItemV3'

// Mock IconifyIcon
vi.mock('@iconify/react', () => ({
  Icon: ({ icon, className }: { icon: string; className?: string }) => (
    <span data-testid="iconify-icon" data-icon={icon} className={className} />
  ),
}))

describe('ToolItemV3', () => {
  it('renders tool name', () => {
    render(<ToolItemV3 name="Read" status="complete" />)

    expect(screen.getByText('Read')).toBeInTheDocument()
  })

  it('shows spinner when running', () => {
    render(<ToolItemV3 name="Read" status="running" />)

    expect(screen.getByTestId('spinner')).toBeInTheDocument()
  })

  it('shows spinner when pending', () => {
    render(<ToolItemV3 name="Read" status="pending" />)

    expect(screen.getByTestId('spinner')).toBeInTheDocument()
  })

  it('does not show a checkmark when complete (success needs no glyph)', () => {
    render(<ToolItemV3 name="Read" status="complete" />)

    expect(screen.queryByTestId('check-icon')).not.toBeInTheDocument()
  })

  it('shows X icon when error', () => {
    render(<ToolItemV3 name="Read" status="complete" isError={true} />)

    expect(screen.getByTestId('error-icon')).toBeInTheDocument()
  })

  it('applies shimmer class when running', () => {
    render(<ToolItemV3 name="Read" status="running" />)

    const nameElement = screen.getByText('Read')
    expect(nameElement).toHaveClass('text-shimmer')
  })

  it('applies muted class when complete', () => {
    render(<ToolItemV3 name="Read" status="complete" />)

    const nameElement = screen.getByText('Read')
    expect(nameElement).toHaveClass('text-orion-fg-muted')
  })

  it('shows duration when provided', () => {
    render(<ToolItemV3 name="Read" status="complete" durationMs={500} />)

    expect(screen.getByText('500ms')).toBeInTheDocument()
  })

  it('formats duration in seconds', () => {
    render(<ToolItemV3 name="Read" status="complete" durationMs={1500} />)

    expect(screen.getByText('1.5s')).toBeInTheDocument()
  })

  it('shows external tool logo when applicable', () => {
    render(<ToolItemV3 name="slack_search" status="complete" />)

    const icon = screen.getByTestId('iconify-icon')
    expect(icon).toHaveAttribute('data-icon', 'logos:slack-icon')
  })

  it('does not show a letter fallback when no logo', () => {
    render(<ToolItemV3 name="CustomTool" status="complete" />)

    expect(screen.getByText('CustomTool')).toBeInTheDocument()
    expect(screen.queryByText('C')).not.toBeInTheDocument()
  })

  it('shows expand chevron when has args', () => {
    render(<ToolItemV3 name="Read" status="complete" args='{"path": "/test"}' />)

    expect(screen.getByTestId('expand-chevron')).toBeInTheDocument()
  })

  it('expands detail view when clicked', () => {
    render(
      <ToolItemV3
        name="Read"
        status="complete"
        args='{"path": "/test"}'
        result='{"content": "hello"}'
      />
    )

    // Initially collapsed
    expect(screen.queryByTestId('tool-detail-v3')).not.toBeInTheDocument()

    // Click to expand
    fireEvent.click(screen.getByTestId('tool-item-button'))

    // Detail should now be visible
    expect(screen.getByTestId('tool-detail-v3')).toBeInTheDocument()
  })

  it('collapses detail view when clicked again', () => {
    render(
      <ToolItemV3
        name="Read"
        status="complete"
        args='{"path": "/test"}'
      />
    )

    // Click to expand
    fireEvent.click(screen.getByTestId('tool-item-button'))
    expect(screen.getByTestId('tool-detail-v3')).toBeInTheDocument()

    // Click to collapse
    fireEvent.click(screen.getByTestId('tool-item-button'))
    expect(screen.queryByTestId('tool-detail-v3')).not.toBeInTheDocument()
  })

  it('rotates chevron when expanded', () => {
    render(<ToolItemV3 name="Read" status="complete" args='{"path": "/test"}' />)

    const chevron = screen.getByTestId('expand-chevron')
    expect(chevron).not.toHaveClass('rotate-90')

    fireEvent.click(screen.getByTestId('tool-item-button'))

    expect(chevron).toHaveClass('rotate-90')
  })

  it('does not preview the raw args on the collapsed row (clean name only)', () => {
    const longArgs = '{"path": "/very/long/path/to/file/that/should/be/truncated/test.ts"}'
    render(<ToolItemV3 name="Read" status="complete" args={longArgs} />)

    // Technical args are not previewed inline — only the clean tool name.
    expect(screen.queryByText(/\.\.\.$/)).not.toBeInTheDocument()
    expect(screen.getByText('Read')).toBeInTheDocument()
  })

  it('disables button when no detail to show', () => {
    render(<ToolItemV3 name="Read" status="complete" />)

    const button = screen.getByTestId('tool-item-button')
    expect(button).toBeDisabled()
  })

  it('applies custom className', () => {
    render(<ToolItemV3 name="Read" status="complete" className="mt-2" />)

    expect(screen.getByTestId('tool-item-v3')).toHaveClass('mt-2')
  })

  describe('Elapsed Time Display', () => {
    beforeEach(() => {
      vi.useFakeTimers()
    })
    afterEach(() => {
      vi.useRealTimers()
    })

    it('shows live elapsed time when running with startedAt', () => {
      const now = Date.now()
      vi.setSystemTime(now)
      render(
        <ToolItemV3 name="Bash" status="running" startedAt={now - 3000} />
      )
      expect(screen.getByTestId('tool-duration')).toHaveTextContent('3.0s')
    })

    it('updates elapsed time as timer ticks', () => {
      const now = Date.now()
      vi.setSystemTime(now)
      render(
        <ToolItemV3 name="Bash" status="running" startedAt={now} />
      )
      // At t=0, elapsedMs is 0, so duration element is not rendered
      expect(screen.queryByTestId('tool-duration')).not.toBeInTheDocument()

      act(() => { vi.advanceTimersByTime(2000) })
      expect(screen.getByTestId('tool-duration')).toHaveTextContent('2.0s')
    })

    it('shows final duration after completion (not elapsed)', () => {
      render(
        <ToolItemV3
          name="Read"
          status="complete"
          startedAt={1000}
          durationMs={1500}
        />
      )
      expect(screen.getByTestId('tool-duration')).toHaveTextContent('1.5s')
    })

    it('shows nothing when running without startedAt', () => {
      render(<ToolItemV3 name="Read" status="running" />)
      expect(screen.queryByTestId('tool-duration')).not.toBeInTheDocument()
    })

    it('uses tabular-nums class for stable layout', () => {
      const now = Date.now()
      vi.setSystemTime(now)
      render(
        <ToolItemV3 name="Bash" status="running" startedAt={now - 1000} />
      )
      expect(screen.getByTestId('tool-duration')).toHaveClass('tabular-nums')
    })

    it('uses muted color for running tools', () => {
      const now = Date.now()
      vi.setSystemTime(now)
      render(
        <ToolItemV3 name="Bash" status="running" startedAt={now - 1000} />
      )
      expect(screen.getByTestId('tool-duration')).toHaveClass('text-orion-fg-muted')
    })

    it('uses faint color for completed tools (drained)', () => {
      render(
        <ToolItemV3 name="Read" status="complete" durationMs={500} />
      )
      expect(screen.getByTestId('tool-duration')).toHaveClass('text-orion-fg-faint')
    })
  })

  describe('Skill tool detection', () => {
    it('renders the skill inline as "Skill · {name}" (thinking-row style)', () => {
      render(
        <ToolItemV3
          name="Skill"
          args='{"skill": "commit"}'
          status="running"
        />
      )
      // The label is just "Skill"; the name is a separate sibling span.
      expect(screen.getByTestId('skill-label')).toHaveTextContent('Skill')
      expect(screen.getByText('commit')).toBeInTheDocument()
    })

    it('shows the skill name for a Skill tool with skill arg', () => {
      render(
        <ToolItemV3
          name="Skill"
          args='{"skill": "review-pr", "args": "123"}'
          status="complete"
        />
      )
      expect(screen.getByTestId('skill-label')).toHaveTextContent('Skill')
      expect(screen.getByText('review-pr')).toBeInTheDocument()
    })

    it('reads the skill name from rawInput, surviving the 100-char args truncation', () => {
      const longArgs =
        'review the entire billing architecture across orion-worker/src/proxy.ts and index.ts and commit a summary'
      render(
        <ToolItemV3
          name="Skill"
          // a deliberately truncated/garbled args string — must NOT be relied on
          args={'{"skill":"review-code","args":"' + longArgs.slice(0, 60)}
          rawInput={{ skill: 'review-code', args: longArgs }}
          status="complete"
        />
      )
      expect(screen.getByText('review-code')).toBeInTheDocument()
    })

    it('renders no dot and no checkmark — a clean, de-emphasized thinking-style row', () => {
      render(<ToolItemV3 name="Skill" rawInput={{ skill: 'commit', args: '' }} status="complete" />)
      // No gold dot, no success checkmark, no letter glyph
      expect(screen.queryByTestId('skill-dot')).not.toBeInTheDocument()
      expect(screen.queryByTestId('check-icon')).not.toBeInTheDocument()
      expect(screen.queryByText('S')).not.toBeInTheDocument()
      // Completed skill label is muted (not gold)
      expect(screen.getByTestId('skill-label')).toHaveClass('text-orion-fg-subtle')
    })

    it('never shows the raw {skill,args} JSON; an arg-less skill is a clean single line', () => {
      render(
        <ToolItemV3
          name="Skill"
          rawInput={{ skill: 'brainstorm', args: '' }}
          args='{"skill":"brainstorm","args":""}'
          status="complete"
        />
      )
      expect(screen.queryByText(/\{"skill"/)).not.toBeInTheDocument()
      // arg-less skill: nothing meaningful to expand → no chevron, no Output dump
      expect(screen.queryByTestId('expand-chevron')).not.toBeInTheDocument()
    })

    it('shows clean args text for a skill invoked with args', () => {
      render(<ToolItemV3 name="Skill" rawInput={{ skill: 'commit', args: 'team summary' }} status="complete" />)
      expect(screen.getByText('team summary')).toBeInTheDocument()
    })

    it('falls back to "Skill" when args are malformed', () => {
      render(
        <ToolItemV3
          name="Skill"
          args='not-valid-json'
          status="running"
        />
      )
      expect(screen.getByText('Skill')).toBeInTheDocument()
    })

    it('falls back to "Skill" when args have no skill field', () => {
      render(
        <ToolItemV3
          name="Skill"
          args='{"foo": "bar"}'
          status="running"
        />
      )
      expect(screen.getByText('Skill')).toBeInTheDocument()
    })

    it('does not apply skill detection to non-Skill tools', () => {
      render(
        <ToolItemV3
          name="Read"
          args='{"skill": "commit"}'
          status="complete"
        />
      )
      expect(screen.getByText('Read')).toBeInTheDocument()
      expect(screen.queryByText('Skill: commit')).not.toBeInTheDocument()
    })
  })

  describe('Bash orion media label (Phase 5)', () => {
    it('shows "Media -- a sunset" for orion media image generate --prompt "a sunset"', () => {
      render(
        <ToolItemV3
          name="Bash"
          args='orion media image generate --prompt "a sunset"'
          status="running"
        />
      )
      expect(screen.getByText(/Media \u2014 a sunset/)).toBeInTheDocument()
    })

    it('shows "Media -- abstract motion" for orion media video generate --prompt "abstract motion"', () => {
      render(
        <ToolItemV3
          name="Bash"
          args='orion media video generate --prompt "abstract motion"'
          status="running"
        />
      )
      expect(screen.getByText(/Media \u2014 abstract motion/)).toBeInTheDocument()
    })

    it('shows "Media -- caption templates" for orion media caption templates (no --prompt)', () => {
      render(
        <ToolItemV3
          name="Bash"
          args="orion media caption templates"
          status="complete"
        />
      )
      expect(screen.getByText(/Media \u2014 caption templates/)).toBeInTheDocument()
    })

    it('shows default "Bash" label for non-orion Bash command', () => {
      render(
        <ToolItemV3
          name="Bash"
          args="ls -la /tmp"
          status="complete"
        />
      )
      expect(screen.getByText('Bash')).toBeInTheDocument()
      expect(screen.queryByText(/Media/)).not.toBeInTheDocument()
    })
  })

  describe('CLI delegation label (orion cli / ccw cli)', () => {
    it('shows "CLI — Gemini" for orion cli --tool gemini', () => {
      render(
        <ToolItemV3
          name="Bash"
          args='orion cli -p "Analyze this code" --tool gemini --mode analysis'
          status="running"
        />
      )
      expect(screen.getByText(/CLI \u2014 Gemini/)).toBeInTheDocument()
    })

    it('shows "CLI — Claude" for orion cli --tool claude', () => {
      render(
        <ToolItemV3
          name="Bash"
          args='orion cli -p "Review the auth module" --tool claude'
          status="running"
        />
      )
      expect(screen.getByText(/CLI \u2014 Claude/)).toBeInTheDocument()
    })

    it('shows "CLI — Codex" for orion cli --tool codex', () => {
      render(
        <ToolItemV3
          name="Bash"
          args='orion cli --tool codex --mode review --uncommitted'
          status="complete"
        />
      )
      expect(screen.getByText(/CLI \u2014 Codex/)).toBeInTheDocument()
    })

    it('shows "CLI — Qwen" for orion cli --tool qwen', () => {
      render(
        <ToolItemV3
          name="Bash"
          args='orion cli -p "Check patterns" --tool qwen --mode analysis'
          status="complete"
        />
      )
      expect(screen.getByText(/CLI \u2014 Qwen/)).toBeInTheDocument()
    })

    it('shows generic "CLI" when no --tool flag', () => {
      render(
        <ToolItemV3
          name="Bash"
          args='orion cli -p "PURPOSE: Research and design a Chrome extension"'
          status="running"
        />
      )
      expect(screen.getByText('CLI')).toBeInTheDocument()
    })

    it('also matches ccw cli (developer alias)', () => {
      render(
        <ToolItemV3
          name="Bash"
          args='ccw cli -p "test" --tool gemini'
          status="complete"
        />
      )
      expect(screen.getByText(/CLI \u2014 Gemini/)).toBeInTheDocument()
    })

    it('shows Gemini icon for orion cli --tool gemini', () => {
      render(
        <ToolItemV3
          name="Bash"
          args='orion cli -p "test" --tool gemini'
          status="complete"
        />
      )
      const icon = screen.getByTestId('iconify-icon')
      expect(icon).toHaveAttribute('data-icon', 'simple-icons:googlegemini')
    })

    it('shows Anthropic icon for orion cli --tool claude', () => {
      render(
        <ToolItemV3
          name="Bash"
          args='orion cli -p "test" --tool claude'
          status="complete"
        />
      )
      const icon = screen.getByTestId('iconify-icon')
      expect(icon).toHaveAttribute('data-icon', 'simple-icons:anthropic')
    })

    it('shows OpenAI icon for orion cli --tool codex', () => {
      render(
        <ToolItemV3
          name="Bash"
          args='orion cli -p "test" --tool codex'
          status="complete"
        />
      )
      const icon = screen.getByTestId('iconify-icon')
      expect(icon).toHaveAttribute('data-icon', 'simple-icons:openai')
    })

    it('does not interfere with orion media detection', () => {
      render(
        <ToolItemV3
          name="Bash"
          args='orion media image generate --prompt "a dog"'
          status="running"
        />
      )
      expect(screen.getByText(/Media \u2014 a dog/)).toBeInTheDocument()
      expect(screen.queryByText(/CLI/)).not.toBeInTheDocument()
    })

    it('does not match non-orion Bash commands', () => {
      render(
        <ToolItemV3
          name="Bash"
          args="npm run test"
          status="complete"
        />
      )
      expect(screen.getByText('Bash')).toBeInTheDocument()
      expect(screen.queryByText(/CLI/)).not.toBeInTheDocument()
    })
  })

  describe('Orion CLI group branding (para, cron, session, knowledge)', () => {
    it('shows "PARA — list entities" for orion para list-entities', () => {
      render(
        <ToolItemV3
          name="Bash"
          args='orion para list-entities --type project --json'
          status="complete"
        />
      )
      expect(screen.getByText(/PARA \u2014 list entities/)).toBeInTheDocument()
    })

    it('shows "PARA — create task" for orion para create-task', () => {
      render(
        <ToolItemV3
          name="Bash"
          args='orion para create-task --title "Buy groceries" --auto-project'
          status="running"
        />
      )
      expect(screen.getByText(/PARA \u2014 create task/)).toBeInTheDocument()
    })

    it('shows "PARA — list tasks" for orion para list-tasks', () => {
      render(
        <ToolItemV3
          name="Bash"
          args='orion para list-tasks --status todo --today --json'
          status="complete"
        />
      )
      expect(screen.getByText(/PARA \u2014 list tasks/)).toBeInTheDocument()
    })

    it('shows "Automations — list" for orion cron list', () => {
      render(
        <ToolItemV3
          name="Bash"
          args="orion cron list --json"
          status="complete"
        />
      )
      expect(screen.getByText(/Automations \u2014 list/)).toBeInTheDocument()
    })

    it('shows "Session — history" for orion session history', () => {
      render(
        <ToolItemV3
          name="Bash"
          args="orion session history abc-123 --limit 10"
          status="complete"
        />
      )
      expect(screen.getByText(/Session \u2014 history/)).toBeInTheDocument()
    })

    it('shows "Knowledge — search" for orion knowledge search', () => {
      render(
        <ToolItemV3
          name="Bash"
          args='orion knowledge search "AI patterns" --limit 5'
          status="running"
        />
      )
      expect(screen.getByText(/Knowledge \u2014 search/)).toBeInTheDocument()
    })

    it('shows Lucide icon for PARA commands', () => {
      render(
        <ToolItemV3
          name="Bash"
          args='orion para list-entities --type project'
          status="complete"
        />
      )
      const icon = screen.getByTestId('iconify-icon')
      expect(icon).toHaveAttribute('data-icon', 'lucide:list-checks')
    })

    it('shows Lucide icon for cron commands', () => {
      render(
        <ToolItemV3
          name="Bash"
          args="orion cron list"
          status="complete"
        />
      )
      const icon = screen.getByTestId('iconify-icon')
      expect(icon).toHaveAttribute('data-icon', 'lucide:clock')
    })

    it('does not match orion media (handled separately)', () => {
      render(
        <ToolItemV3
          name="Bash"
          args='orion media image generate --prompt "a sunset"'
          status="running"
        />
      )
      expect(screen.getByText(/Media \u2014 a sunset/)).toBeInTheDocument()
      expect(screen.queryByText(/PARA/)).not.toBeInTheDocument()
    })

    it('does not match unknown orion groups', () => {
      render(
        <ToolItemV3
          name="Bash"
          args="orion unknown-group do-something"
          status="complete"
        />
      )
      expect(screen.getByText('Bash')).toBeInTheDocument()
    })
  })

  describe('Server-reported elapsed time (elapsedSeconds)', () => {
    beforeEach(() => {
      vi.useFakeTimers()
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    it('renders server elapsed time when elapsedSeconds prop is provided', () => {
      render(
        <ToolItemV3
          name="Bash"
          status="running"
          startedAt={Date.now()}
          elapsedSeconds={7.3}
        />
      )

      // Should show server-reported time, not client-side
      expect(screen.getByTestId('tool-duration')).toHaveTextContent('7.3s')
    })

    it('falls back to client-side elapsed time when elapsedSeconds is undefined', () => {
      const now = Date.now()
      vi.setSystemTime(now)

      render(
        <ToolItemV3
          name="Bash"
          status="running"
          startedAt={now}
        />
      )

      // Advance timer
      act(() => {
        vi.advanceTimersByTime(3000)
      })

      // Should show client-side timer
      const duration = screen.getByTestId('tool-duration')
      expect(duration).toHaveTextContent('3.0s')
    })
  })

  // WS-C: the "Open in canvas" tool drill-in (FE-W2-06) was removed entirely —
  // its tests are gone with it. The hook itself remains covered by
  // tests/unit/hooks/useCanvasDrillIn.spec.ts.

  it('does NOT render an "Open in canvas" affordance on a settled tool', () => {
    render(
      <ToolItemV3
        toolId="tool_1"
        name="Read"
        args='{"file":"a.ts"}'
        result='{"ok":true}'
        status="complete"
      />
    )
    fireEvent.click(screen.getByTestId('tool-item-button')) // expand
    expect(screen.queryByTestId('tool-drillin-canvas')).not.toBeInTheDocument()
    expect(screen.queryByText('Open in canvas')).not.toBeInTheDocument()
  })
})
