/**
 * ProjectControl — composer ctrl-strip project scope selector.
 *
 * Lets the user START a chat already attached to a project, from the launchpad
 * composer (docs/design/reference/new-chat-launchpad.md names this control as
 * part of the composer's scope line). Pattern-B menu picker (ComposerMenu.tsx)
 * — same shell as Model / Effort / Mode.
 *
 * Visibility: shown ONLY before the chat has started (no sdkSessionId, zero
 * messages) — i.e. on the launchpad / a freshly-created session. Once the
 * session is promoted on the first message it hides; from then on the project
 * is managed by the right-rail "Working Folder" ProjectSelector.
 *
 * Persistence model ("resets per chat"): the choice lives on the active session
 * object, NOT a persisted setting — so every new blank chat starts fresh. For
 * the (always-ephemeral) launchpad session we bind the project in the store via
 * updateSessionProject; promoteEphemeralOnFirstDelta then forwards
 * session.projectId + session.type into ensure_session_row, persisting it
 * atomically (both tables) on the first reply token — no FK race, no extra IPC.
 * For a rare already-persisted pre-first-message session (started from a project
 * page) we additionally write through to the DB.
 */

'use client'

import { useState } from 'react'
import { cn } from '@/lib/utils'
import { useProjectStore } from '@/stores/projectStore'
import { useSessionStore } from '@/stores/sessionStore'
import { updateConversationProjectId } from '@/lib/ipc/conversation'
import { saveFolderPermission } from '@/lib/ipc/folderPermission'
import { getProjectDir } from '@/lib/para/project-path'
import { logger } from '@/lib/logger'
import { MenuShell, MenuHeader, MenuItem, usePopoverDismiss, useDropDirection } from './ComposerMenu'

export function ProjectControl({ className, disabled }: { className?: string; disabled?: boolean }) {
  const activeSession = useSessionStore((s) => s.activeSession)
  const allProjects = useProjectStore((s) => s.allProjects)
  const [open, setOpen] = useState(false)
  const ref = usePopoverDismiss(open, () => setOpen(false))
  const { dropUp, measure } = useDropDirection(ref, 330)

  // Show only before the chat has started (launchpad / fresh session). After the
  // first message the right-rail ProjectSelector owns project assignment.
  const chatStarted =
    !!activeSession?.sdkSessionId || (activeSession?.messages?.length ?? 0) > 0
  if (!activeSession || chatStarted || allProjects.length === 0) return null

  const selectedProjectId = activeSession.projectId ?? null
  const currentProject = allProjects.find((p) => p.id === selectedProjectId)

  const assign = async (projectId: string | null) => {
    setOpen(false)
    const session = useSessionStore.getState().activeSession
    if (!session?.conversationId || projectId === selectedProjectId) return

    const projectName = projectId
      ? allProjects.find((p) => p.id === projectId)?.name
      : undefined

    // Optimistic store bind (also flips type adhoc→project). For an ephemeral
    // session this is the ONLY write needed — it persists on the first delta.
    useSessionStore
      .getState()
      .updateSessionProject(session.conversationId, projectId, projectName)

    // Already-persisted pre-first-message session: also write through to the DB
    // so the link survives restart. (Ephemeral sessions have no row yet — skip.)
    if (!session.ephemeral) {
      updateConversationProjectId(session.conversationId, projectId).catch((err) => {
        logger.error('[ProjectControl] Failed to persist project on existing session:', err)
      })
    }

    // Auto-grant session-scoped folder permission for the chosen project (parity
    // with the right-rail ProjectSelector). Keyed by sessionId — no dependence
    // on the conversations row existing.
    if (projectId) {
      const project = allProjects.find((p) => p.id === projectId)
      if (project?.path) {
        try {
          await saveFolderPermission({
            folderPath: getProjectDir(project.path),
            permission: 'allow',
            scope: 'session',
            sessionId: session.conversationId,
          })
        } catch (permErr) {
          const msg = String(permErr)
          if (!msg.includes('UNIQUE constraint')) {
            logger.error('[ProjectControl] Failed to auto-grant folder permission:', permErr)
          }
        }
      }
    }
  }

  return (
    <>
      <span className="text-orion-fg-faint text-[10px] leading-none select-none">·</span>
      <div ref={ref} className="relative">
        <button
          type="button"
          data-testid="project-control"
          disabled={disabled}
          onClick={() => {
            if (!open) measure()
            setOpen((v) => !v)
          }}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={`Project: ${currentProject?.name ?? 'All Projects'}. Click to change.`}
          className={cn(
            className,
            selectedProjectId ? 'text-orion-gold' : 'text-orion-fg-faint hover:text-orion-fg-subtle',
          )}
        >
          {currentProject?.name ?? 'All Projects'}
        </button>
        {open && (
          <div className={cn('absolute left-0 z-50', dropUp ? 'bottom-[calc(100%_+_8px)]' : 'top-[calc(100%_+_8px)]')}>
            <MenuShell minWidth={240} className="max-h-72 overflow-y-auto">
              <MenuHeader label="Project" />
              <MenuItem
                label="All Projects"
                selected={selectedProjectId === null}
                onSelect={() => assign(null)}
              />
              {allProjects.map((project) => (
                <MenuItem
                  key={project.id}
                  testId={`project-option-${project.id}`}
                  label={project.name}
                  selected={project.id === selectedProjectId}
                  onSelect={() => assign(project.id)}
                />
              ))}
            </MenuShell>
          </div>
        )}
      </div>
    </>
  )
}
