/**
 * useResourceFiles — Lists files in a Resources subdirectory.
 *
 * Uses @tauri-apps/plugin-fs readDir + stat to enumerate files,
 * filtering out directories. Supports loading state and manual refresh.
 */

import { useState, useEffect, useCallback } from 'react'
import { readDir, stat } from '@tauri-apps/plugin-fs'
import { logger } from '@/lib/logger'
import { HIDDEN_FILES } from '@/lib/para/utils'

export interface ResourceFileEntry {
  /** File name (e.g., "photo.png") */
  name: string
  /** Absolute file path */
  path: string
  /** File size in bytes */
  size: number
  /** Last modified date */
  modifiedAt: Date
}

interface UseResourceFilesReturn {
  files: ResourceFileEntry[]
  loading: boolean
  error: string | null
  refresh: () => Promise<void>
}


export function useResourceFiles(directoryPath: string): UseResourceFilesReturn {
  const [files, setFiles] = useState<ResourceFileEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const fetchFiles = useCallback(async () => {
    // Bug 1: Guard against empty path — readDir('') would throw
    if (!directoryPath) {
      setFiles([])
      setLoading(false)
      return
    }

    try {
      setLoading(true)
      setError(null)

      const entries = await readDir(directoryPath)

      // Filter to files only (exclude directories), hidden files, and dotfiles
      const fileEntries = entries.filter(
        (entry) =>
          entry.isFile &&
          !entry.isDirectory &&
          entry.name !== null &&
          !entry.name.startsWith('.') &&
          !HIDDEN_FILES.has(entry.name)
      )

      // Enrich with stat metadata
      const enriched: ResourceFileEntry[] = await Promise.all(
        fileEntries.map(async (entry) => {
          const filePath = `${directoryPath}/${entry.name}`
          try {
            const info = await stat(filePath)
            return {
              name: entry.name,
              path: filePath,
              size: typeof info.size === 'number' ? info.size : 0,
              modifiedAt: info.mtime instanceof Date
                ? info.mtime
                : new Date(info.mtime ?? Date.now()),
            }
          } catch {
            // If stat fails, return with defaults
            return {
              name: entry.name,
              path: filePath,
              size: 0,
              modifiedAt: new Date(),
            }
          }
        })
      )

      // Sort by modification time (newest first)
      enriched.sort((a, b) => b.modifiedAt.getTime() - a.modifiedAt.getTime())

      setFiles(enriched)
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to list files'
      logger.error('[useResourceFiles]', message)
      setError(message)
      setFiles([])
    } finally {
      setLoading(false)
    }
  }, [directoryPath])

  useEffect(() => {
    // Bug 1: Don't fire fetchFiles when path is empty
    if (!directoryPath) {
      setFiles([])
      setLoading(false)
      return
    }
    fetchFiles()
  }, [fetchFiles, directoryPath])

  return { files, loading, error, refresh: fetchFiles }
}
