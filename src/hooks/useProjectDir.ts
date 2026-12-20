/**
 * Hook that returns the absolute filesystem path of the active project directory,
 * or null if no project is active or path service isn't ready.
 *
 * Resolution: sessionStore.activeSession.projectId
 *   -> projectStore.allProjects.find(p => p.id === projectId)
 *   -> getProjectDir(project.path) (strips _meta.yaml, handles absolute/relative)
 */

import { useSessionStore } from '@/stores/sessionStore'
import { useProjectStore } from '@/stores/projectStore'
import { getHomeDir, isPathServiceReady } from '@/lib/path-service'
import { getProjectDir, isAbsoluteProjectPath } from '@/lib/para/project-path'

export function useProjectDir(): string | null {
  const projectId = useSessionStore((s) => s.activeSession?.projectId ?? null)
  const projectPath = useProjectStore((s) => {
    if (!projectId) return null
    const project = s.allProjects.find((p) => p.id === projectId)
    return project?.path ?? null
  })

  if (!projectPath || !isPathServiceReady()) return null

  const dir = getProjectDir(projectPath)
  // Vault-era paths are already absolute
  if (isAbsoluteProjectPath(dir)) return dir
  // Legacy relative paths need home dir prefix
  return `${getHomeDir()}/${dir}`
}
