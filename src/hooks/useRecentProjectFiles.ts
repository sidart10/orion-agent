'use client'

/**
 * useRecentProjectFiles — newest documents + images for the project Home tab.
 *
 * Reuses the recursive `useProjectFiles` scan (surfaces NESTED media), then
 * `stat`s the candidates to sort by mtime (the scan itself carries no time) and
 * returns the top N as `BrowserFile[]` with size/modified pre-filled — so the
 * reused Files-tab `FileRow`/`MediaThumb` render dates without re-statting.
 *
 * The stat fan-out is bounded by `MAX_STAT` so a project with hundreds of media
 * files stays cheap; for sets larger than that the ranking is over the first
 * MAX_STAT in scan order (a reasonable recent-preview, not an exhaustive sort).
 */

import { useEffect, useMemo, useState } from 'react'
import { stat } from '@tauri-apps/plugin-fs'
import { getProjectDir } from '@/lib/para/project-path'
import { getHomeDir, resolveTilde, isPathServiceReady } from '@/lib/path-service'
import { useProjectFiles } from '@/hooks/useProjectFiles'
import { getExtension } from '@/lib/canvas'
import type { FileEntry } from '@/hooks/useProjectFiles'
import type { BrowserFile } from '@/components/project/ProjectFilesView'

const MAX_STAT = 150

function resolveDir(metaPath: string): string {
  const dir = getProjectDir(metaPath)
  if (dir.startsWith('/')) return dir
  if (dir.startsWith('~/')) return resolveTilde(dir)
  if (isPathServiceReady()) return `${getHomeDir()}/${dir}`
  return dir
}

async function rankByRecency(entries: FileEntry[], limit: number): Promise<BrowserFile[]> {
  if (entries.length === 0) return []
  const candidates = entries.slice(0, MAX_STAT)
  const stated = await Promise.all(
    candidates.map(async (e) => {
      try {
        const s = await stat(e.path)
        return { e, mtime: s.mtime ? s.mtime.getTime() : 0, size: typeof s.size === 'number' ? s.size : undefined }
      } catch {
        return { e, mtime: 0, size: undefined as number | undefined }
      }
    }),
  )
  stated.sort((a, b) => b.mtime - a.mtime)
  return stated.slice(0, limit).map(({ e, mtime, size }) => ({
    name: e.name,
    path: e.path,
    subpath: e.subpath,
    extension: getExtension(e.name),
    kind: e.kind,
    size,
    modified: mtime ? Math.floor(mtime / 1000) : undefined,
  }))
}

/**
 * @param projectMetaPath The project's `_meta.yaml` path (the dir is derived).
 *   Pass `null` to disable (e.g. when the Home tab is not active) → empty result.
 */
export function useRecentProjectFiles(
  projectMetaPath: string | null,
  docLimit = 5,
  imageLimit = 6,
): { documents: BrowserFile[]; images: BrowserFile[] } {
  const dir = useMemo(() => (projectMetaPath ? resolveDir(projectMetaPath) : null), [projectMetaPath])
  const { byType } = useProjectFiles(dir)
  const [documents, setDocuments] = useState<BrowserFile[]>([])
  const [images, setImages] = useState<BrowserFile[]>([])

  const docKey = byType.doc.map((e) => e.path).join('|')
  const imgKey = byType.image.map((e) => e.path).join('|')

  useEffect(() => {
    let alive = true
    void rankByRecency(byType.doc, docLimit).then((r) => {
      if (alive) setDocuments(r)
    })
    return () => {
      alive = false
    }
    // byType.doc identity tracked via docKey (path list); re-rank only on content change.
  }, [docKey, docLimit])

  useEffect(() => {
    let alive = true
    void rankByRecency(byType.image, imageLimit).then((r) => {
      if (alive) setImages(r)
    })
    return () => {
      alive = false
    }
  }, [imgKey, imageLimit])

  return { documents, images }
}
