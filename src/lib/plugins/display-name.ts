/**
 * Convert kebab-case plugin/skill/agent name to Title Case display name.
 * e.g. "calendar-sync" -> "Calendar Sync"
 */
export function pluginDisplayName(name: string): string {
  return name
    .split('-')
    .map(w => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ')
}
