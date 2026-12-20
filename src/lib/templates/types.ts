/**
 * Template Definition Types
 *
 * Defines the shape of PARA project templates. Each template provides
 * a pre-configured project structure with folders, AI behavioral context,
 * and suggested skills to make users productive quickly.
 *
 * @module lib/templates/types
 */

export interface TemplateFolder {
  /** Relative path within the project (e.g., "Resources/research") */
  path: string
  /** Human-readable purpose of this folder */
  purpose: string
}

export interface TemplateDefinition {
  /** Unique template identifier (kebab-case) */
  id: string
  /** Display name shown in the template picker */
  name: string
  /** One-line description of what this template is for */
  description: string
  /** Lucide icon name for the template card */
  icon: string
  /** Folders to create within the project directory */
  folders: TemplateFolder[]
  /** Content for the project's CLAUDE.md — behavioral context for the AI assistant */
  sampleClaudeMd: string
  /** Suggested skill names the user might find useful */
  suggestedSkills: string[]
}
