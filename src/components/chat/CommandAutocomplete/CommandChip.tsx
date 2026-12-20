/**
 * CommandChip Component
 * Slash Command Chip
 *
 * Gold-tinted chip for displaying a selected command.
 * Used as a standalone display component (not inside Tiptap — that uses
 * CommandChipNode's renderHTML for inline chips).
 */

export interface CommandChipProps {
  /** Command name (e.g., "/brainstorm" or "brainstorm") */
  command: string
}

export function CommandChip({ command }: CommandChipProps) {
  const displayName = command.startsWith('/') ? command.slice(1) : command

  return (
    <span
      data-testid="command-chip"
      className="inline-flex items-center bg-orion-gold/20 text-orion-gold text-[12.5px] font-medium px-2.5 py-0.5 shrink-0 border border-orion-gold/30 tracking-[0.01em]"
    >
      {displayName}
    </span>
  )
}
