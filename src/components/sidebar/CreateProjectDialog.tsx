/**
 * CreateProjectDialog Component
 * Two-step modal dialog for creating new projects.
 *
 * Step 1: Mode selection — "Start from scratch" or "Use existing folder"
 * Step 2: Project configuration form with name, description, priority, area,
 *         deadline, and (for external mode) folder selection.
 *
 * @module components/sidebar/CreateProjectDialog
 */

'use client'

import { useState, useEffect } from 'react'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog'
import { FolderPlus, FolderOpen, ArrowLeft, Sparkles, AlertCircle } from 'lucide-react'
import { open } from '@tauri-apps/plugin-dialog'
import { createProject, type CreateProjectResult } from '@/lib/para/create-project'
import { getActiveAreas } from '@/lib/para/queries/areas'
import { TemplateSelector } from '@/components/project/TemplateSelector'
import { applyTemplate } from '@/lib/templates/loader'
import type { TemplateDefinition } from '@/lib/templates'

// =============================================================================
// Types
// =============================================================================

interface CreateProjectDialogProps {
  /** Called when the dialog should close */
  onClose: () => void
  /** Called after successful project creation */
  onCreated: (project: CreateProjectResult) => void
}

type Mode = 'select' | 'template' | 'scratch' | 'external'

// =============================================================================
// Shared styles — editorial luxury
// =============================================================================

const labelClass =
  'block text-[10px] font-semibold text-orion-fg-muted/70 uppercase tracking-[0.15em] mb-2'

const inputClass =
  'w-full px-4 py-3 text-sm bg-orion-bg-tertiary/50 border border-orion-border-muted text-orion-fg placeholder:text-orion-fg-subtle/60 focus:border-orion-gold/60 focus:bg-orion-bg-tertiary focus:outline-hidden transition-all duration-200'

const selectClass =
  `${inputClass} cursor-pointer`

// =============================================================================
// Component
// =============================================================================

export function CreateProjectDialog({ onClose, onCreated }: CreateProjectDialogProps) {
  // ---- State ----
  const [mode, setMode] = useState<Mode>('select')
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [priority, setPriority] = useState<'high' | 'medium' | 'low'>('medium')
  const [areaId, setAreaId] = useState<string | undefined>()
  const [deadline, setDeadline] = useState('')
  const [externalPath, setExternalPath] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [areas, setAreas] = useState<{ id: string; name: string }[]>([])
  const [selectedTemplate, setSelectedTemplate] = useState<TemplateDefinition | null>(null)

  // ---- Load areas on mount ----
  useEffect(() => {
    getActiveAreas().then(setAreas).catch(() => {})
  }, [])

  // ---- Browse handler (external mode) ----
  const handleBrowse = async () => {
    const selected = await open({
      directory: true,
      multiple: false,
      title: 'Select project folder',
    })
    if (selected) {
      const path = selected as string
      setExternalPath(path)
      if (!name) {
        const folderName = path.split(/[/\\]/).pop() || ''
        setName(
          folderName
            .replace(/-/g, ' ')
            .replace(/\b\w/g, (c) => c.toUpperCase()),
        )
      }
    }
  }

  // ---- Validation ----
  const validate = (): string | null => {
    if (!name.trim()) return 'Project name is required.'
    if (mode === 'external' && !externalPath) return 'Please select a folder.'
    return null
  }

  // ---- Save handler ----
  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault()
    const validationError = validate()
    if (validationError) {
      setError(validationError)
      return
    }
    setError(null)
    setSaving(true)
    try {
      const result = await createProject({
        name: name.trim(),
        description: description.trim() || undefined,
        priority,
        areaId: areaId || undefined,
        deadline: deadline || undefined,
        externalPath: mode === 'external' ? externalPath! : undefined,
      })

      // Apply template structure if one was selected
      if (selectedTemplate) {
        // Derive project dir from the meta path (strip /_meta.yaml)
        const projectDir = result.path.replace(/\/_meta\.yaml$/, '')
        await applyTemplate(selectedTemplate, projectDir)
      }

      onCreated(result)
    } catch (err) {
      // Tauri invoke() rejects with a string, not an Error object
      setError(typeof err === 'string' ? err : (err instanceof Error ? err.message : 'Failed to create project.'))
    } finally {
      setSaving(false)
    }
  }

  // ---- Back to mode selection ----
  const handleBack = () => {
    if (mode === 'scratch') {
      // Go back to template selection (or mode selection if no template was picked)
      setMode('template')
      setError(null)
    } else if (mode === 'template') {
      setMode('select')
      setSelectedTemplate(null)
      setError(null)
    } else {
      setMode('select')
      setError(null)
    }
  }

  return (
    <Dialog open onOpenChange={(isOpen) => { if (!isOpen) onClose() }}>
      <DialogContent className="sm:max-w-[520px] p-0 gap-0 overflow-hidden">
        {/* Header with subtle gold accent line */}
        <div className="px-8 pt-8 pb-0">
          <DialogHeader>
            <DialogTitle className="font-serif text-xl tracking-tight">
              Create New Project
            </DialogTitle>
            <DialogDescription className="text-orion-fg-muted/80 text-[13px] mt-1">
              {mode === 'select'
                ? 'Choose how to set up your project.'
                : mode === 'template'
                  ? 'Pick a template to get started quickly.'
                  : mode === 'scratch'
                    ? 'Configure your new project workspace.'
                    : 'Link an existing folder to Orion.'}
            </DialogDescription>
          </DialogHeader>
          <div className="mt-5 h-px bg-gradient-to-r from-orion-gold/40 via-orion-border to-transparent" />
        </div>

        {/* Step 1: Mode Selection */}
        {mode === 'select' && (
          <div className="px-8 py-6">
            <div className="grid grid-cols-2 gap-4">
              <button
                type="button"
                className="group relative p-5 border border-orion-border-muted hover:border-orion-gold/50 text-left transition-all duration-200 hover:bg-orion-gold/[0.03] cursor-pointer"
                onClick={() => setMode('template')}
              >
                <div className="flex items-center gap-2.5 mb-3">
                  <FolderPlus className="w-4 h-4 text-orion-gold/70 group-hover:text-orion-gold transition-colors" />
                  <span className="text-[10px] font-semibold text-orion-fg-muted/50 uppercase tracking-[0.15em] group-hover:text-orion-fg-muted transition-colors">
                    New
                  </span>
                </div>
                <span className="text-sm font-medium text-orion-fg block mb-1">
                  Start from scratch
                </span>
                <span className="text-xs text-orion-fg-muted/60 leading-relaxed">
                  Create a new project folder in your vault
                </span>
              </button>
              <button
                type="button"
                className="group relative p-5 border border-orion-border-muted hover:border-orion-gold/50 text-left transition-all duration-200 hover:bg-orion-gold/[0.03] cursor-pointer"
                onClick={() => setMode('external')}
              >
                <div className="flex items-center gap-2.5 mb-3">
                  <FolderOpen className="w-4 h-4 text-orion-gold/70 group-hover:text-orion-gold transition-colors" />
                  <span className="text-[10px] font-semibold text-orion-fg-muted/50 uppercase tracking-[0.15em] group-hover:text-orion-fg-muted transition-colors">
                    Existing
                  </span>
                </div>
                <span className="text-sm font-medium text-orion-fg block mb-1">
                  Use existing folder
                </span>
                <span className="text-xs text-orion-fg-muted/60 leading-relaxed">
                  Link a folder from your system
                </span>
              </button>
            </div>
          </div>
        )}

        {/* Step 2: Template Selection (scratch mode only) */}
        {mode === 'template' && (
          <div className="px-8 py-6">
            <TemplateSelector
              onSelect={(template) => {
                setSelectedTemplate(template)
                setMode('scratch')
              }}
              onSkip={() => {
                setSelectedTemplate(null)
                setMode('scratch')
              }}
            />
          </div>
        )}

        {/* Step 3: Form */}
        {(mode === 'scratch' || mode === 'external') && (
          <form onSubmit={handleSave} className="px-8 py-6 space-y-5">
            {/* Template badge */}
            {selectedTemplate && mode === 'scratch' && (
              <div className="flex items-center gap-2 px-3 py-2 bg-orion-gold/[0.06] border border-orion-gold/20">
                <Sparkles className="w-3 h-3 text-orion-gold/70" />
                <span className="text-xs text-orion-fg-muted">
                  Using template: <span className="font-medium text-orion-fg">{selectedTemplate.name}</span>
                </span>
              </div>
            )}

            {/* Name */}
            <div>
              <label htmlFor="project-name" className={labelClass}>
                Name
              </label>
              <input
                id="project-name"
                type="text"
                value={name}
                onChange={(e) => { setName(e.target.value); setError(null) }}
                className={inputClass}
                placeholder="My New Project"
                autoFocus
              />
            </div>

            {/* Description */}
            <div>
              <label htmlFor="project-description" className={labelClass}>
                Description
                <span className="text-orion-fg-subtle/40 font-normal normal-case tracking-normal ml-1.5">optional</span>
              </label>
              <textarea
                id="project-description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className={`${inputClass} resize-y min-h-[80px]`}
                rows={3}
                placeholder="What is this project about?"
              />
            </div>

            {/* Priority + Area row */}
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label htmlFor="project-priority" className={labelClass}>
                  Priority
                </label>
                <select
                  id="project-priority"
                  value={priority}
                  onChange={(e) => setPriority(e.target.value as 'high' | 'medium' | 'low')}
                  className={selectClass}
                >
                  <option value="high">High</option>
                  <option value="medium">Medium</option>
                  <option value="low">Low</option>
                </select>
              </div>
              <div>
                <label htmlFor="project-area" className={labelClass}>
                  Area
                  <span className="text-orion-fg-subtle/40 font-normal normal-case tracking-normal ml-1.5">optional</span>
                </label>
                <select
                  id="project-area"
                  value={areaId || ''}
                  onChange={(e) => setAreaId(e.target.value || undefined)}
                  className={selectClass}
                >
                  <option value="">None</option>
                  {areas.map((area) => (
                    <option key={area.id} value={area.id}>
                      {area.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Deadline */}
            <div>
              <label htmlFor="project-deadline" className={labelClass}>
                Deadline
                <span className="text-orion-fg-subtle/40 font-normal normal-case tracking-normal ml-1.5">optional</span>
              </label>
              <input
                id="project-deadline"
                type="date"
                value={deadline}
                onChange={(e) => setDeadline(e.target.value)}
                className={selectClass}
              />
            </div>

            {/* Folder (external mode only) */}
            {mode === 'external' && (
              <div>
                <label className={labelClass}>Folder</label>
                <div className="flex items-center gap-3">
                  <div className="flex-1 px-4 py-3 text-sm bg-orion-bg-tertiary/50 border border-orion-border-muted text-orion-fg-muted truncate min-h-[44px] flex items-center">
                    {externalPath || (
                      <span className="text-orion-fg-subtle/50">No folder selected</span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={handleBrowse}
                    className="shrink-0 px-4 py-3 text-sm font-medium border border-orion-border-muted text-orion-fg-muted hover:text-orion-fg hover:border-orion-gold/40 transition-all duration-200 cursor-pointer"
                  >
                    Browse&hellip;
                  </button>
                </div>
              </div>
            )}

            {/* Error */}
            {error && (
              <div className="flex items-start gap-2.5 px-4 py-3 bg-orion-error/[0.06] border border-orion-error/20">
                <AlertCircle className="w-3.5 h-3.5 text-orion-error shrink-0 mt-0.5" />
                <p className="text-xs text-orion-error leading-relaxed">{error}</p>
              </div>
            )}

            {/* Footer — separated with subtle divider */}
            <div className="pt-3">
              <div className="h-px bg-orion-border-muted mb-5" />
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  onClick={handleBack}
                  className="flex items-center gap-1.5 text-sm text-orion-fg-muted/70 hover:text-orion-fg transition-colors cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  Back
                </button>
                <div className="flex items-center gap-4">
                  <button
                    type="button"
                    onClick={onClose}
                    className="text-sm text-orion-fg-muted/70 hover:text-orion-fg transition-colors cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={saving}
                    className="group flex items-center gap-2 px-5 py-2.5 text-sm font-medium bg-orion-gold text-[#1A1A1A] hover:bg-orion-gold/90 disabled:opacity-40 transition-all duration-200 cursor-pointer"
                  >
                    {saving ? (
                      <>
                        <span className="inline-block w-3 h-3 border border-[#1A1A1A]/30 border-t-[#1A1A1A] animate-spin" style={{ borderRadius: '9999px' }} />
                        Creating&hellip;
                      </>
                    ) : (
                      <>
                        <Sparkles className="w-3.5 h-3.5 opacity-60 group-hover:opacity-100 transition-opacity" />
                        Create
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}
