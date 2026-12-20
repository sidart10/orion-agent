/**
 * InlineTaskForm — Todoist-style inline task creation
 *
 * Sits at the bottom of the TODO column in the kanban board.
 * Two states:
 *   - Collapsed: "+ New task" gold text button
 *   - Expanded: Compact form with title, description, metadata chips, project dropdown
 *
 * Plan: B6 (mc-b-kanban)
 */

'use client'

import React, { useState, useRef, useCallback, useEffect } from 'react'
import { toast } from 'sonner'
import { createTaskInline } from '@/lib/ipc/task-commands'
import { getOrionRoot } from '@/lib/path-service'
import { DateChip } from './DateChip'
import { cn } from '@/lib/utils'
import { PRIORITY_LABELS, PRIORITY_DOT_COLOR } from '@/lib/para/task-constants'
import type { ParaProject } from '@/db/schema'

// ─── Props ──────────────────────────────────────────────────────────────────

interface InlineTaskFormProps {
  projects: ParaProject[]
  defaultProjectId?: string
}

// ─── Priority Options (derived from shared constants) ───────────────────────

const PRIORITIES = Object.entries(PRIORITY_LABELS).map(([key, label]) => {
  const n = Number(key)
  return { value: n, label, dot: PRIORITY_DOT_COLOR[n] ?? 'bg-orion-fg-muted' }
})

// ─── Component ──────────────────────────────────────────────────────────────

export function InlineTaskForm({ projects, defaultProjectId }: InlineTaskFormProps) {
  const [expanded, setExpanded] = useState(false)
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [priority, setPriority] = useState<number>(3)
  const [dueDate, setDueDate] = useState('')
  const [projectId, setProjectId] = useState(defaultProjectId ?? '')

  const titleRef = useRef<HTMLInputElement>(null)

  // Autofocus title input when form expands
  useEffect(() => {
    if (expanded && titleRef.current) {
      titleRef.current.focus()
    }
  }, [expanded])

  // Reset all form fields (restore defaultProjectId if provided)
  const resetForm = useCallback(() => {
    setTitle('')
    setDescription('')
    setPriority(3)
    setDueDate('')
    setProjectId(defaultProjectId ?? '')
    setExpanded(false)
  }, [defaultProjectId])

  // Resolve entityPath: selected project path, or vault Inbox fallback
  const resolveEntityPath = useCallback((): string => {
    if (projectId) {
      const selected = projects.find((p) => p.id === projectId)
      if (selected?.path) return selected.path
    }
    return `${getOrionRoot()}/Inbox`
  }, [projectId, projects])

  // Submit handler
  const handleSubmit = useCallback(async () => {
    if (!title.trim()) return

    const entityPath = resolveEntityPath()
    const selectedProject = projectId
      ? projects.find((p) => p.id === projectId)
      : undefined

    try {
      await createTaskInline(title.trim(), entityPath, {
        priority,
        dueDate: dueDate || undefined,
        projectId: selectedProject?.id,
        notes: description.trim() || undefined,
      })
      resetForm()
    } catch {
      toast.error('Failed to create task')
    }
  }, [title, description, priority, dueDate, projectId, projects, resolveEntityPath, resetForm])

  // Keyboard handler for Enter (submit) and Escape (cancel)
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        resetForm()
      }
      if (e.key === 'Enter' && !e.shiftKey && (e.target as HTMLElement).tagName !== 'TEXTAREA') {
        e.preventDefault()
        handleSubmit()
      }
    },
    [resetForm, handleSubmit]
  )

  const activePriority = PRIORITIES.find((p) => p.value === priority) ?? PRIORITIES[2] // default: Medium (3)
  const _activeProject = projectId ? projects.find((p) => p.id === projectId) : null

  // ── Collapsed state ───────────────────────────────────────────────────

  if (!expanded) {
    return (
      <button
        type="button"
        onClick={() => setExpanded(true)}
        className="w-full text-left px-3 py-2 text-sm text-orion-gold hover:bg-orion-gold/[0.04] transition-colors duration-100"
      >
        + New task
      </button>
    )
  }

  // ── Expanded state ────────────────────────────────────────────────────

  const isSingleProject = projects.length <= 1

  return (
    <div
      className={cn(
        'border border-orion-border bg-orion-surface',
        isSingleProject && 'border-orion-border-subtle',
      )}
      onKeyDown={handleKeyDown}
    >
      {/* Input area */}
      <div className="px-3 pt-3 pb-1.5">
        <input
          ref={titleRef}
          type="text"
          placeholder="Task name"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          className="w-full bg-transparent text-sm text-orion-fg placeholder:text-orion-fg-muted focus:outline-none"
        />
        {!isSingleProject && (
          <textarea
            placeholder="Description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={1}
            className="w-full bg-transparent text-xs text-orion-fg-muted placeholder:text-orion-fg-subtle focus:outline-none resize-none mt-1"
          />
        )}
      </div>

      {/* Metadata + actions — single row in single-project mode */}
      <div className={cn(
        'flex items-center justify-between px-3 pb-2',
        !isSingleProject && 'border-t border-orion-border-subtle pt-2 mt-1 bg-orion-bg-secondary/50',
      )}>
        <div className="flex items-center gap-1.5">
          {/* Priority chip */}
          <label className="relative inline-flex items-center gap-1.5 px-2 py-1 text-2xs border border-orion-border hover:border-orion-gold/30 transition-colors cursor-pointer">
            <span className={`w-1.5 h-1.5 shrink-0 ${activePriority.dot}`} />
            <select
              aria-label="Priority"
              value={priority}
              onChange={(e) => setPriority(Number(e.target.value))}
              className="appearance-none bg-transparent text-orion-fg-muted focus:outline-none cursor-pointer pr-3 text-2xs"
            >
              {PRIORITIES.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>
            <svg width="8" height="5" viewBox="0 0 8 5" fill="none" className="absolute right-2 pointer-events-none">
              <path d="M1 1L4 4L7 1" stroke="currentColor" strokeWidth="1" strokeLinecap="round" className="text-orion-fg-subtle" />
            </svg>
          </label>

          {/* Due date chip */}
          <DateChip value={dueDate} onChange={setDueDate} direction="up" align="left" />

          {/* Project selector — only in multi-project context */}
          {!isSingleProject && (
            <label className="relative inline-flex items-center gap-1.5 px-2 py-1 text-2xs border border-orion-border hover:border-orion-gold/30 transition-colors cursor-pointer">
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" className="text-orion-fg-subtle shrink-0">
                <rect x="0.5" y="0.5" width="9" height="9" rx="1.5" stroke="currentColor" strokeWidth="0.8" />
                <line x1="3.5" y1="3" x2="7" y2="3" stroke="currentColor" strokeWidth="0.8" strokeLinecap="round" />
                <line x1="3.5" y1="5" x2="6" y2="5" stroke="currentColor" strokeWidth="0.8" strokeLinecap="round" />
                <line x1="3.5" y1="7" x2="5.5" y2="7" stroke="currentColor" strokeWidth="0.8" strokeLinecap="round" />
              </svg>
              <select
                aria-label="Project"
                value={projectId}
                onChange={(e) => setProjectId(e.target.value)}
                className="appearance-none bg-transparent text-orion-fg-muted focus:outline-none cursor-pointer pr-3 text-2xs max-w-[140px]"
              >
                <option value="">Inbox</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <svg width="8" height="5" viewBox="0 0 8 5" fill="none" className="absolute right-2 pointer-events-none">
                <path d="M1 1L4 4L7 1" stroke="currentColor" strokeWidth="1" strokeLinecap="round" className="text-orion-fg-subtle" />
              </svg>
            </label>
          )}
        </div>

        {/* Actions */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={resetForm}
            className="text-2xs text-orion-fg-muted hover:text-orion-fg transition-colors px-2 py-1"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSubmit}
            disabled={!title.trim()}
            className="text-2xs font-medium bg-orion-gold text-[#1A1A1A] px-3 py-1 hover:bg-orion-gold/90 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
          >
            Add task
          </button>
        </div>
      </div>
    </div>
  )
}
