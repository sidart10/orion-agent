/**
 * ProjectAssignMenu Component
 * Phase 3: Project Association UI
 *
 * Dropdown menu for assigning a canvas artifact to a project.
 * Shows all projects from projectStore with a checkmark next to the
 * currently assigned project. Includes a "None" option to unassign.
 *
 * Design tokens: orion-* only, no rounded-*, no dark: variants.
 *
 * @see src/stores/galleryStore.ts — setArtifactProject
 * @see src/stores/projectStore.ts — allProjects
 */

'use client'

import { useState, useRef, useEffect } from 'react'
import { FolderOpen, Check } from 'lucide-react'
import { useGalleryStore } from '@/stores/galleryStore'
import { useProjectStore } from '@/stores/projectStore'

// ─── Props ───────────────────────────────────────────────────────────────────

export interface ProjectAssignMenuProps {
  artifactId: string
  currentProjectId: string | null
}

// ─── Component ───────────────────────────────────────────────────────────────

export function ProjectAssignMenu({ artifactId, currentProjectId }: ProjectAssignMenuProps) {
  const [isOpen, setIsOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const allProjects = useProjectStore((s) => s.allProjects)

  // Close menu when clicking outside
  useEffect(() => {
    if (!isOpen) return

    function handleClickOutside(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setIsOpen(false)
      }
    }

    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [isOpen])

  function handleSelect(projectId: string | null) {
    useGalleryStore.getState().setArtifactProject(artifactId, projectId)
    setIsOpen(false)
  }

  return (
    <div className="relative" ref={menuRef}>
      {/* Trigger */}
      <button
        data-testid="project-assign-trigger"
        className="p-1 text-orion-fg-muted hover:text-orion-fg transition-colors"
        onClick={(e) => {
          e.stopPropagation()
          setIsOpen((prev) => !prev)
        }}
      >
        <FolderOpen className="w-4 h-4" />
      </button>

      {/* Dropdown menu */}
      {isOpen && (
        <div
          data-testid="project-assign-menu"
          className="absolute right-0 top-full mt-1 z-50 min-w-[200px] border border-orion-border bg-orion-surface shadow-sm py-1"
        >
          {/* Section header */}
          <div className="px-3 py-1.5">
            <span className="text-[10px] uppercase tracking-wider font-semibold text-orion-fg-faint">
              Assign to Project
            </span>
          </div>

          {/* None option */}
          <button
            data-testid="project-option-none"
            className="w-full flex items-center gap-2 px-3 py-1.5 text-sm text-orion-fg hover:bg-orion-gold/[0.04] transition-colors text-left"
            onClick={(e) => {
              e.stopPropagation()
              handleSelect(null)
            }}
          >
            <span className="w-4 h-4 shrink-0">
              {currentProjectId === null && (
                <Check className="w-4 h-4 text-orion-gold" data-testid="check-icon" />
              )}
            </span>
            <span>None</span>
          </button>

          {/* Divider */}
          <div className="h-px bg-orion-border-muted mx-2 my-1" />

          {/* Project list */}
          {allProjects.length === 0 ? (
            <div className="px-3 py-2 text-xs text-orion-fg-muted">
              No projects available
            </div>
          ) : (
            allProjects.map((project) => (
              <button
                key={project.id}
                data-testid={`project-option-${project.id}`}
                className="w-full flex items-center gap-2 px-3 py-1.5 text-sm text-orion-fg hover:bg-orion-gold/[0.04] transition-colors text-left"
                onClick={(e) => {
                  e.stopPropagation()
                  handleSelect(project.id)
                }}
              >
                <span className="w-4 h-4 shrink-0">
                  {currentProjectId === project.id && (
                    <Check className="w-4 h-4 text-orion-gold" data-testid="check-icon" />
                  )}
                </span>
                <span className="truncate">{project.name}</span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  )
}
