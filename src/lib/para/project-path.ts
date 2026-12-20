/**
 * Centralized utility for resolving ParaProject stored paths.
 *
 * The `para_projects.path` column is converging from the manifest FILE path
 * (legacy: `<dir>/_meta.yaml`) to the bundle DIRECTORY path (`<dir>`). Both
 * shapes coexist on the live DB during the transition, so this is the ONE
 * back-compat convergence point: every consumer needs the project DIRECTORY,
 * and `getProjectDir` resolves it identically for a dir-row, a legacy
 * `_meta.yaml` file-row, and a future `index.md` file-row.
 *
 *   getProjectDir("<dir>")               === "<dir>"   // dir-row (new)
 *   getProjectDir("<dir>/_meta.yaml")    === "<dir>"   // legacy file-row
 *   getProjectDir("<dir>/index.md")      === "<dir>"   // future file-row
 *
 * Some legacy rows may still hold relative paths — the suffix-strip works the
 * same for relative inputs.
 */

/**
 * Resolve a ParaProject's stored `path` to its bundle DIRECTORY.
 *
 * Idempotent + back-compat: strips a trailing manifest filename
 * (`/_meta.yaml` or `/index.md`, POSIX or Windows separator) when present;
 * returns an already-directory path unchanged.
 *
 * @param projectPath - The `path` field from a ParaProject record
 * @returns Directory path (absolute for vault-era, relative for legacy)
 */
export function getProjectDir(projectPath: string): string {
  return projectPath.replace(/[/\\](?:_meta\.yaml|index\.md)$/, '')
}

/**
 * Check if a project path is absolute (vault-era) vs relative (legacy).
 * Handles both POSIX (/Users/...) and Windows (C:\Users\...) absolute paths.
 */
export function isAbsoluteProjectPath(projectPath: string): boolean {
  return projectPath.startsWith('/') || /^[A-Za-z]:[\\/]/.test(projectPath)
}
