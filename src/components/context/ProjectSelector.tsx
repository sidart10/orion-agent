/**
 * ProjectSelector Component
 * Right Sidebar Phase 3: UI Components
 *
 * Dropdown to select the current project.
 * Uses Listbox pattern for full accessibility and testability.
 */

import { useState, useRef, useEffect } from 'react';
import { ChevronDown, Check } from 'lucide-react';
import { useProjectStore } from '@/stores/projectStore';
import { useSessionStore } from '@/stores/sessionStore';
import { updateConversationProjectId, switchConversationProject } from '@/lib/ipc/conversation';
import { cn } from '@/lib/utils';
import { logger } from '@/lib/logger';
import { saveFolderPermission } from '@/lib/ipc/folderPermission';
import { ProjectSwitchConfirmDialog } from './ProjectSwitchConfirmDialog';
import { getProjectDir } from '@/lib/para/project-path';

export interface ProjectSelectorProps {
  /** Callback when project selection changes */
  onProjectChange?: (projectId: string) => void;
  /** Override displayed project (e.g. from landing page). Selector becomes read-only. */
  overrideProjectId?: string | null;
}

/**
 * Project selector dropdown component
 *
 * Features:
 * - Custom listbox with full ARIA support
 * - Loading and error states
 * - Empty state when no projects
 * - Keyboard navigation
 * - Calls store action on selection change
 * - Mid-conversation project switch with confirmation dialog
 */
export function ProjectSelector({ onProjectChange, overrideProjectId }: ProjectSelectorProps) {
  const { allProjects, isLoading, error } =
    useProjectStore();
  const activeSession = useSessionStore((state) => state.activeSession);

  // When overrideProjectId is provided (landing page mode), use it instead of session's project.
  // Otherwise use the session's projectId (normal chat mode).
  const selectedProjectId = overrideProjectId !== undefined
    ? overrideProjectId
    : (activeSession?.projectId ?? null);

  const [isOpen, setIsOpen] = useState(false);
  const [focusedIndex, setFocusedIndex] = useState(-1);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  // Mid-conversation project switch confirmation
  const [pendingSwitch, setPendingSwitch] = useState<{
    projectId: string | null
    projectName: string | null
  } | null>(null);

  const currentProject = allProjects.find((p) => p.id === selectedProjectId);

  // Close on outside click
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (
        listRef.current &&
        !listRef.current.contains(e.target as Node) &&
        buttonRef.current &&
        !buttonRef.current.contains(e.target as Node)
      ) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  /**
   * Apply the project switch (shared by immediate and confirmed paths)
   */
  const applyProjectSwitch = async (projectId: string | null, resetSdk: boolean = false) => {
    if (projectId !== null) {
      onProjectChange?.(projectId);
    }

    if (!activeSession?.conversationId) return;

    // Ephemeral launchpad session: NO `conversations` DB row exists yet
    // (ensure_session_row only runs on the first reply token). Writing the
    // project to the DB now would fail "Conversation not found" — and, because
    // the store sync below runs only AFTER the awaited IPC, the chosen project
    // would be silently LOST. Instead bind it in the store now;
    // promoteEphemeralOnFirstDelta forwards session.projectId + session.type
    // into ensure_session_row, so it persists atomically (both tables) on the
    // first delta. Mirrors the ephemeral guard at useSessionIPC.ts (title write).
    if (useSessionStore.getState().activeSession?.ephemeral) {
      const projectName = projectId
        ? allProjects.find((p) => p.id === projectId)?.name
        : undefined;
      useSessionStore
        .getState()
        .updateSessionProject(activeSession.conversationId, projectId, projectName);
      logger.debug(`[ProjectSelector] ${projectId ? 'Staged' : 'Cleared'} project on ephemeral session — persists on first message`);

      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('project-session-linked'));
      }

      // Auto-grant folder permission for the chosen project (same as the
      // persisted path — folder_permissions is keyed by sessionId and does not
      // depend on the conversations row existing).
      if (projectId) {
        const project = allProjects.find((p) => p.id === projectId);
        if (project?.path) {
          const projectDir = getProjectDir(project.path);
          try {
            await saveFolderPermission({
              folderPath: projectDir,
              permission: 'allow',
              scope: 'session',
              sessionId: activeSession.conversationId,
            });
          } catch (permErr) {
            const msg = String(permErr);
            if (!msg.includes('UNIQUE constraint')) {
              logger.error('[ProjectSelector] Failed to auto-grant folder permission:', permErr);
            }
          }
        }
      }
      return;
    }

    try {
      // Step 1+2: Apply the project binding in the DB.
      if (resetSdk) {
        // Confirmed mid-conversation switch: ONE authenticated command updates
        // BOTH tables. #609: the transcript and the FULL runtime identity
        // survive — nothing is archived and runtime_session_id is preserved;
        // the sidecar live-session cache self-invalidates on the next turn
        // (authority fingerprint covers projectPath) and resumes from JSONL.
        await switchConversationProject(activeSession.conversationId, projectId);
        logger.debug('[ProjectSelector] Switched project via transactional command');
      } else {
        // Lightweight pre-first-message binding: no runtime session to archive.
        await updateConversationProjectId(activeSession.conversationId, projectId);
        logger.debug(`[ProjectSelector] ${projectId ? 'Linked' : 'Unlinked'} session`);
      }

      // Step 3: Sync store — update project info (only after the DB write succeeded)
      const { updateSessionProject } = useSessionStore.getState();
      const projectName = projectId
        ? allProjects.find((p) => p.id === projectId)?.name
        : undefined;
      updateSessionProject(activeSession.conversationId, projectId, projectName);

      // Step 4 (RETIRED by #609, machinery REMOVED by #613): the in-memory
      // runtime is deliberately NOT reset — the Pi session survives a project
      // switch (transcript and runtime_session_id both preserved), so
      // resetting here would desync the frontend identity from the DB and
      // fail-close the next send. The resetRuntimeForProjectSwitch store
      // action and its projectSwitchPending → resetSdkSession consumer no
      // longer exist; do not reintroduce them.

      // Step 5: Notify sidebar
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('project-session-linked'));
      }

      // Step 6: Auto-grant folder permission
      if (projectId) {
        const project = allProjects.find((p) => p.id === projectId);
        if (project?.path) {
          const projectDir = getProjectDir(project.path);
          try {
            await saveFolderPermission({
              folderPath: projectDir,
              permission: 'allow',
              scope: 'session',
              sessionId: activeSession.conversationId,
            });
          } catch (permErr) {
            const msg = String(permErr);
            if (!msg.includes('UNIQUE constraint')) {
              logger.error('[ProjectSelector] Failed to auto-grant folder permission:', permErr);
            }
          }
        }
      }
    } catch (err) {
      const msg = String(err)
      if (msg.includes('Conversation not found')) {
        logger.warn('[ProjectSelector] Conversation not yet persisted, will retry on next message')
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('orion-toast', {
            detail: {
              message: 'Project will be linked after the next message.',
              type: 'info',
              duration: 3000,
            },
          }))
        }
      } else {
        logger.error('[ProjectSelector] Failed to apply project switch:', err)
      }
    }
  };

  const handleSelect = async (projectId: string | null) => {
    // Don't trigger if selecting same project (including null -> null)
    if (projectId === selectedProjectId) {
      setIsOpen(false);
      return;
    }

    setIsOpen(false);
    buttonRef.current?.focus();

    // Check if we need confirmation:
    // - Session has an sdkSessionId (Claude backend session exists)
    // - OR session has messages (conversation in progress)
    const needsConfirmation =
      activeSession?.sdkSessionId ||
      (activeSession?.messages && activeSession.messages.length > 0);

    if (needsConfirmation) {
      const projectName = projectId
        ? allProjects.find((p) => p.id === projectId)?.name ?? null
        : null;
      setPendingSwitch({ projectId, projectName });
      return;
    }

    // No active session — apply immediately (no SDK reset needed)
    await applyProjectSwitch(projectId);
  };

  const handleConfirmSwitch = async () => {
    if (!pendingSwitch) return;
    const { projectId } = pendingSwitch;
    setPendingSwitch(null);
    await applyProjectSwitch(projectId, true);
  };

  const handleCancelSwitch = () => {
    setPendingSwitch(null);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!isOpen) {
      if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        setIsOpen(true);
        setFocusedIndex(0);
      }
      return;
    }

    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        setFocusedIndex((prev) =>
          prev < allProjects.length - 1 ? prev + 1 : prev
        );
        break;
      case 'ArrowUp':
        e.preventDefault();
        setFocusedIndex((prev) => (prev > 0 ? prev - 1 : prev));
        break;
      case 'Enter':
      case ' ':
        e.preventDefault();
        if (focusedIndex >= 0) {
          handleSelect(allProjects[focusedIndex].id);
        }
        break;
      case 'Escape':
        e.preventDefault();
        setIsOpen(false);
        buttonRef.current?.focus();
        break;
    }
  };

  // Error state
  if (error) {
    return (
      <div className="text-[13px] text-orion-error" role="alert">
        {error}
      </div>
    );
  }

  // Loading state
  if (isLoading) {
    return (
      <div className="flex items-center gap-2">
        <button
          type="button"
          role="combobox"
          aria-label="Select project"
          aria-expanded={false}
          disabled
          className="w-full h-10 px-3 text-orion-base bg-orion-surface border border-orion-border opacity-50 text-left"
        >
          Loading...
        </button>
      </div>
    );
  }

  // Empty state
  if (allProjects.length === 0) {
    return (
      <div className="text-sm text-orion-fg-muted">
        No projects available
      </div>
    );
  }

  return (
    <div className="relative">
      <button
        ref={buttonRef}
        type="button"
        role="combobox"
        aria-label="Select project"
        aria-expanded={isOpen}
        aria-haspopup="listbox"
        aria-controls="project-listbox"
        onClick={() => setIsOpen(!isOpen)}
        onKeyDown={handleKeyDown}
        className={cn(
          'w-full flex items-center gap-2.5 px-3 py-2.5',
          'bg-orion-bg-tertiary border border-orion-border rounded-card',
          'text-[13px] text-orion-fg transition-colors group',
          'hover:border-orion-fg-faint/40',
          'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-orion-gold/50'
        )}
      >
        {selectedProjectId && !isOpen && (
          <span
            data-testid="gold-dot-indicator"
            className="w-1.5 h-1.5 bg-orion-gold rounded-dot shrink-0"
            aria-hidden="true"
          />
        )}
        <span className={cn('flex-1 text-left truncate', isOpen && 'text-orion-fg-muted')}>
          {isOpen ? 'Select project…' : (currentProject?.name ?? 'Assign to project…')}
        </span>
        <ChevronDown
          className={cn(
            'w-3.5 h-3.5 text-orion-fg-subtle group-hover:text-orion-fg-muted transition-transform shrink-0',
            isOpen && 'rotate-180'
          )}
        />
      </button>

      {isOpen && (
        <ul
          ref={listRef}
          id="project-listbox"
          role="listbox"
          aria-label="Project"
          style={{ boxShadow: '0 10px 38px rgba(0,0,0,0.55)' }}
          className="absolute z-50 mt-1.5 left-0 right-0 bg-orion-surface border border-orion-border rounded-card py-1.5 max-h-72 overflow-auto"
        >
          {allProjects.map((project, index) => {
            const isSelected = project.id === selectedProjectId
            return (
              <li
                key={project.id}
                role="option"
                aria-selected={isSelected}
                onClick={() => handleSelect(project.id)}
                onMouseEnter={() => setFocusedIndex(index)}
                className={cn(
                  'flex items-center gap-3 px-3.5 py-2 cursor-pointer text-[13px] transition-colors',
                  index === focusedIndex ? 'bg-orion-bg-tertiary' : 'hover:bg-orion-bg-tertiary',
                  isSelected ? 'text-orion-gold' : 'text-orion-fg'
                )}
              >
                {/* Pattern B: gold check on the selected row only — no marker on others */}
                <span className="w-3.5 shrink-0 flex items-center justify-center">
                  {isSelected && <Check className="w-3.5 h-3.5 text-orion-gold" aria-hidden="true" />}
                </span>
                <span className="flex-1 truncate">{project.name}</span>
              </li>
            )
          })}

          {selectedProjectId && (
            <>
              <li
                role="presentation"
                aria-hidden="true"
                className="my-1.5 mx-3.5 h-px bg-orion-border-subtle"
              />
              <li>
                <button
                  type="button"
                  onClick={() => handleSelect(null)}
                  className="w-full flex items-center gap-3 px-3.5 py-2 text-[13px] text-orion-fg-muted hover:bg-orion-bg-tertiary hover:text-orion-fg transition-colors text-left"
                  data-testid="remove-from-project"
                >
                  <span className="w-3.5 shrink-0" />
                  Remove from project
                </button>
              </li>
            </>
          )}
        </ul>
      )}

      {pendingSwitch && (
        <ProjectSwitchConfirmDialog
          targetProjectName={pendingSwitch.projectName}
          onConfirm={handleConfirmSwitch}
          onCancel={handleCancelSwitch}
        />
      )}
    </div>
  );
}
