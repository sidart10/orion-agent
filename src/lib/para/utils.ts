/**
 * Shared PARA utilities used across hooks and components.
 */

/** DB stores _meta.yaml path; strip it to get the folder directory */
export function toDirectoryPath(path: string): string {
  return path.endsWith('/_meta.yaml') ? path.slice(0, -'/_meta.yaml'.length) : path
}

/** Internal/hidden files that should never appear in file lists or counts */
export const HIDDEN_FILES = new Set([
  '_meta.yaml',
  '_index.yaml',
  '_queue.yaml',
  'tasks.yaml',
  '.DS_Store',
  'Thumbs.db',
])
