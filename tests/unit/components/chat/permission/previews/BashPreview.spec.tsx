/**
 * BashPreview Component Tests
 * Phase 2: Preview Components for Permission UI
 * Epic A2: Progressive Permission UI
 *
 * Test IDs: BASH-PREV-001 through BASH-PREV-022
 */

import { describe, it, expect, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { BashPreview } from '@/components/chat/permission/previews/BashPreview'

describe('BashPreview Component', () => {
  describe('Layout', () => {
    it('BASH-PREV-001: renders terminal icon', () => {
      render(<BashPreview command="ls -la" isDangerous={false} />)

      const icon = screen.getByTestId('terminal-icon')
      expect(icon).toBeInTheDocument()
    })

    it('BASH-PREV-002: shows "Execute command" label', () => {
      render(<BashPreview command="npm install" isDangerous={false} />)

      expect(screen.getByText('Execute command')).toBeInTheDocument()
    })

    it('BASH-PREV-003: renders command in code block', () => {
      render(<BashPreview command="npm install express" isDangerous={false} />)

      const codeBlock = screen.getByTestId('bash-command-block')
      expect(codeBlock).toBeInTheDocument()
      expect(codeBlock).toHaveTextContent('npm install express')
    })

    it('BASH-PREV-004: code block has monospace font', () => {
      render(<BashPreview command="echo hello" isDangerous={false} />)

      const codeBlock = screen.getByTestId('bash-command-block')
      expect(codeBlock).toHaveClass('font-mono')
    })

    it('BASH-PREV-005: code block has dark background', () => {
      render(<BashPreview command="pwd" isDangerous={false} />)

      const codeBlock = screen.getByTestId('bash-command-block')
      // Expect dark background like bg-orion-fg or bg-gray-900
      expect(codeBlock).toHaveClass('bg-orion-fg')
    })

    it('BASH-PREV-006: code block has light text for contrast', () => {
      render(<BashPreview command="cat file.txt" isDangerous={false} />)

      const codeBlock = screen.getByTestId('bash-command-block')
      // Expect light text for contrast on dark background
      expect(codeBlock).toHaveClass('text-orion-bg')
    })
  })

  describe('Working Directory', () => {
    it('BASH-PREV-007: shows working directory when provided', () => {
      render(
        <BashPreview
          command="ls"
          isDangerous={false}
          workingDir="/Users/example/project"
        />
      )

      expect(screen.getByText(/in \/Users\/sid\/project/)).toBeInTheDocument()
    })

    it('BASH-PREV-008: hides working directory when not provided', () => {
      render(<BashPreview command="ls" isDangerous={false} />)

      // Should not display "in" text when no workingDir
      expect(screen.queryByText(/^in /)).not.toBeInTheDocument()
    })

    it('BASH-PREV-009: truncates long working directory paths', () => {
      const longPath = '/very/long/path/that/exceeds/the/display/limit/for/working/directory'
      render(
        <BashPreview
          command="ls"
          isDangerous={false}
          workingDir={longPath}
        />
      )

      const workingDirElement = screen.getByTestId('working-directory')
      // Should have truncation class or text-ellipsis
      expect(workingDirElement).toHaveClass('truncate')
    })
  })

  describe('Danger Pattern Highlighting', () => {
    it('BASH-PREV-010: highlights rm -rf pattern', () => {
      render(
        <BashPreview
          command="rm -rf /tmp"
          isDangerous={true}
          dangerPatterns={['rm -rf']}
        />
      )

      const dangerHighlight = screen.getByTestId('danger-highlight-rm-rf')
      expect(dangerHighlight).toBeInTheDocument()
      expect(dangerHighlight).toHaveClass('text-orion-error')
    })

    it('BASH-PREV-011: highlights sudo pattern', () => {
      render(
        <BashPreview
          command="sudo apt-get install vim"
          isDangerous={true}
          dangerPatterns={['sudo']}
        />
      )

      const dangerHighlight = screen.getByTestId('danger-highlight-sudo')
      expect(dangerHighlight).toBeInTheDocument()
      expect(dangerHighlight).toHaveClass('text-orion-error')
    })

    it('BASH-PREV-012: highlights git reset --hard pattern', () => {
      render(
        <BashPreview
          command="git reset --hard HEAD~1"
          isDangerous={true}
          dangerPatterns={['git reset --hard']}
        />
      )

      const dangerHighlight = screen.getByTestId('danger-highlight-git-reset')
      expect(dangerHighlight).toBeInTheDocument()
      expect(dangerHighlight).toHaveClass('text-orion-error')
    })

    it('BASH-PREV-013: highlights multiple patterns in same command', () => {
      render(
        <BashPreview
          command="sudo rm -rf /tmp"
          isDangerous={true}
          dangerPatterns={['sudo', 'rm -rf']}
        />
      )

      expect(screen.getByTestId('danger-highlight-sudo')).toBeInTheDocument()
      expect(screen.getByTestId('danger-highlight-rm-rf')).toBeInTheDocument()
    })

    it('BASH-PREV-014: shows danger patterns list below command', () => {
      render(
        <BashPreview
          command="sudo rm -rf /tmp"
          isDangerous={true}
          dangerPatterns={['rm -rf', 'sudo']}
        />
      )

      const patternsList = screen.getByTestId('detected-patterns')
      expect(patternsList).toBeInTheDocument()
      expect(patternsList).toHaveTextContent('Detected: rm -rf, sudo')
    })
  })

  describe('Danger-Based Styling', () => {
    it('BASH-PREV-015: icon container has red background for dangerous command', () => {
      render(
        <BashPreview
          command="rm -rf /"
          isDangerous={true}
          dangerPatterns={['rm -rf']}
        />
      )

      const iconContainer = screen.getByTestId('icon-container')
      expect(iconContainer).toHaveClass('bg-orion-error/10')
    })

    it('BASH-PREV-016: icon container has muted background for safe command', () => {
      render(<BashPreview command="ls -la" isDangerous={false} />)

      const iconContainer = screen.getByTestId('icon-container')
      expect(iconContainer).toHaveClass('bg-orion-fg-muted/10')
    })

    it('BASH-PREV-017: icon has red color for dangerous command', () => {
      render(
        <BashPreview
          command="rm -rf /tmp"
          isDangerous={true}
          dangerPatterns={['rm -rf']}
        />
      )

      const icon = screen.getByTestId('terminal-icon')
      expect(icon).toHaveClass('text-orion-error')
    })

    it('BASH-PREV-018: icon has muted color for safe command', () => {
      render(<BashPreview command="echo hello" isDangerous={false} />)

      const icon = screen.getByTestId('terminal-icon')
      expect(icon).toHaveClass('text-orion-fg-muted')
    })
  })

  describe('Long Command Handling', () => {
    it('BASH-PREV-019: code block has horizontal scroll for long commands', () => {
      const longCommand = 'npm install express react react-dom typescript @types/react @types/node webpack webpack-cli'
      render(<BashPreview command={longCommand} isDangerous={false} />)

      const codeBlock = screen.getByTestId('bash-command-block')
      expect(codeBlock).toHaveClass('overflow-x-auto')
    })

    it('BASH-PREV-020: preserves whitespace in command', () => {
      const commandWithSpaces = 'cmd   --flag   arg'
      render(<BashPreview command={commandWithSpaces} isDangerous={false} />)

      const codeBlock = screen.getByTestId('bash-command-block')
      expect(codeBlock).toHaveClass('whitespace-pre')
    })

    it('BASH-PREV-021: handles multiline commands (backslash continuations)', () => {
      const multilineCommand = `npm install \\
  --save \\
  express`
      render(<BashPreview command={multilineCommand} isDangerous={false} />)

      const codeBlock = screen.getByTestId('bash-command-block')
      // Multiline should be preserved
      expect(codeBlock.textContent).toContain('\\')
    })

    it('BASH-PREV-022: wraps or scrolls extremely long single-line commands', () => {
      const veryLongCommand = 'a'.repeat(500)
      render(<BashPreview command={veryLongCommand} isDangerous={false} />)

      const codeBlock = screen.getByTestId('bash-command-block')
      // Either has scroll or wrap class
      const hasScrollOrWrap =
        codeBlock.classList.contains('overflow-x-auto') ||
        codeBlock.classList.contains('break-all')
      expect(hasScrollOrWrap).toBe(true)
    })
  })
})
