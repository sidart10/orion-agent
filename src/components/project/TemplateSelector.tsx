/**
 * TemplateSelector Component
 *
 * Displays a grid of project template cards. Each card shows the template's
 * icon, name, and description. Clicking a card calls the onSelect callback.
 *
 * Designed for use within the project creation flow as an optional first step.
 * Uses Orion design tokens throughout — no raw Tailwind colors.
 *
 * @module components/project/TemplateSelector
 */

'use client'

import {
  Rocket,
  Calendar,
  BookOpen,
  Handshake,
  ListChecks,
  type LucideIcon,
} from 'lucide-react'
import { TEMPLATES, type TemplateDefinition } from '@/lib/templates'

// =============================================================================
// Icon mapping
// =============================================================================

const ICON_MAP: Record<string, LucideIcon> = {
  Rocket,
  Calendar,
  BookOpen,
  Handshake,
  ListChecks,
}

// =============================================================================
// Types
// =============================================================================

interface TemplateSelectorProps {
  /** Called when the user selects a template */
  onSelect: (template: TemplateDefinition) => void
  /** Called when the user wants to skip templates */
  onSkip?: () => void
}

// =============================================================================
// Component
// =============================================================================

export function TemplateSelector({ onSelect, onSkip }: TemplateSelectorProps) {
  return (
    <div className="space-y-5">
      {/* Section header */}
      <div>
        <p className="text-sm text-orion-fg-muted leading-relaxed">
          Start with a template to get organized quickly, or skip to create a blank project.
        </p>
      </div>

      {/* Template grid */}
      <div className="grid grid-cols-2 gap-3">
        {TEMPLATES.map((template) => {
          const Icon = ICON_MAP[template.icon]
          return (
            <button
              key={template.id}
              type="button"
              onClick={() => onSelect(template)}
              className="group relative p-5 bg-orion-surface border border-orion-border-muted text-left transition-all duration-100 hover:bg-orion-gold/[0.04] hover:border-orion-gold/40 cursor-pointer"
            >
              {/* Icon + label row */}
              <div className="flex items-center gap-2.5 mb-2.5">
                {Icon && (
                  <Icon className="w-4 h-4 text-orion-gold/70 group-hover:text-orion-gold transition-colors" />
                )}
                <span className="text-sm font-medium text-orion-fg">
                  {template.name}
                </span>
              </div>

              {/* Description */}
              <p className="text-xs text-orion-fg-muted/70 leading-relaxed">
                {template.description}
              </p>

              {/* Folder count hint */}
              <p className="mt-2.5 text-[10px] text-orion-fg-subtle/60 uppercase tracking-wider">
                {template.folders.length} folders included
              </p>
            </button>
          )
        })}
      </div>

      {/* Skip option */}
      {onSkip && (
        <div className="pt-1">
          <button
            type="button"
            onClick={onSkip}
            className="text-xs text-orion-fg-muted/60 hover:text-orion-fg-muted transition-colors cursor-pointer underline underline-offset-2 decoration-orion-border-muted"
          >
            Skip — start with a blank project
          </button>
        </div>
      )}
    </div>
  )
}
