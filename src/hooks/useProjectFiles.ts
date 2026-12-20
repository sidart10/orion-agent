/**
 * useProjectFiles — bounded recursive scan of a project dir for the chat-rail's
 * "By type" Files view.
 *
 * Tauri's `readDir` is NON-recursive, so this does a manual BFS walk (depth/size
 * capped) and buckets every file by `FileKind`. Type sections aggregate across
 * the whole tree, so nested media (e.g. `media/hero.png`) surfaces under Images
 * with a `media/` subpath chip — top-level-only scanning would miss it.
 *
 * Shares the ignore rules (`file-ignore.ts`) and the fs `watch` refresh pattern
 * with `useFileTree` so the two scans can never drift apart. The Folders view is
 * the existing lazy `FileTree` (its own `useFileTree`) — `folders`/`rootFiles`
 * here are exposed for completeness, not required by that view.
 *
 * Source: PLAN-right-sidebar-redesign-2026-06-04 §5/§6 (TASK-001).
 */

'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import { readDir, exists, watch } from '@tauri-apps/plugin-fs'
import type { DirEntry, UnwatchFn, WatchEvent } from '@tauri-apps/plugin-fs'
import { BaseDirectory } from '@tauri-apps/api/path'
import { getHomeDir, resolveTilde, isPathServiceReady } from '@/lib/path-service'
import { isAbsoluteProjectPath } from '@/lib/para/project-path'
import { shouldIgnore } from '@/lib/canvas/file-ignore'
import { basename } from '@/lib/canvas/file-path'
import { classifyFile, type FileKind } from '@/lib/canvas/file-classifier'
import { logger } from '@/lib/logger'

/** Bounds the recursive walk — content projects are small; guards pathological dirs. */
const MAX_FILES = 1000
const MAX_DEPTH = 6

/** The project instruction file — pinned in the Instructions card, never in Docs. */
const INSTRUCTIONS_FILE = 'CLAUDE.md'

/** A scanned file, carrying its relative subpath so nested files show a chip. */
export interface FileEntry {
  /** File name, e.g. `hero-orion.png`. */
  name: string
  /** Path to open via `canvasStore.openFile` (matches `useFileTree`'s scheme). */
  path: string
  /** Relative dir from the project root (`''` = root, `media` = `media/hero.png`). */
  subpath: string
  /** Classified kind / section bucket. */
  kind: FileKind
}

export interface ProjectFilesResult {
  /** Files bucketed by kind (every kind present, possibly empty). */
  byType: Record<FileKind, FileEntry[]>
  /** Top-level directories (post-ignore) — for completeness; Folders view uses FileTree. */
  folders: DirEntry[]
  /** Top-level loose files (`subpath === ''`). */
  rootFiles: FileEntry[]
  /** Whether a root-level `CLAUDE.md` exists (gates the Instructions card). */
  hasInstructions: boolean
  isLoading: boolean
  error: string | null
}

function emptyByType(): Record<FileKind, FileEntry[]> {
  return { artifact: [], image: [], video: [], audio: [], doc: [], data: [], other: [] }
}

/**
 * Resolve a project dir to an absolute base for `openFile`-able entry paths
 * (mirrors FileTree:99-112). `readDir` still uses the raw path + `baseDir`; only
 * the stored `path` is absolutised so the canvas opens the file correctly.
 */
function resolveAbsBase(projectPath: string): string {
  if (projectPath.startsWith('/')) return projectPath
  if (projectPath.startsWith('~/')) return resolveTilde(projectPath)
  if (isPathServiceReady()) return `${getHomeDir()}/${projectPath}`
  return projectPath // best-effort fallback (path service not yet ready)
}

interface ScanResult {
  byType: Record<FileKind, FileEntry[]>
  folders: DirEntry[]
  rootFiles: FileEntry[]
  hasInstructions: boolean
}

/**
 * Bounded BFS walk of `rootPath`. `isAbsolute` mirrors `useFileTree`'s resolution
 * (absolute paths skip `baseDir: Home`). Caps at MAX_FILES / MAX_DEPTH and logs a
 * truncation warning (never silent).
 */
async function scanProject(
  rootPath: string,
  absBase: string,
  isAbsolute: boolean,
): Promise<ScanResult> {
  const byType = emptyByType()
  const folders: DirEntry[] = []
  const rootFiles: FileEntry[] = []
  let hasInstructions = false
  let fileCount = 0
  let truncated = false

  const queue: { rel: string; depth: number }[] = [{ rel: '', depth: 0 }]

  while (queue.length > 0) {
    if (fileCount >= MAX_FILES) {
      truncated = true
      break
    }
    const { rel, depth } = queue.shift()!
    const dirPath = rel ? `${rootPath}/${rel}` : rootPath
    const absDir = rel ? `${absBase}/${rel}` : absBase

    let items: DirEntry[]
    try {
      items = isAbsolute
        ? await readDir(dirPath)
        : await readDir(dirPath, { baseDir: BaseDirectory.Home })
    } catch (e) {
      logger.warn(`[useProjectFiles] readDir failed for ${dirPath}:`, e)
      continue
    }

    for (const item of items) {
      if (shouldIgnore(item.name)) continue

      if (item.isDirectory) {
        if (rel === '') folders.push(item)
        if (depth < MAX_DEPTH) {
          queue.push({ rel: rel ? `${rel}/${item.name}` : item.name!, depth: depth + 1 })
        }
        continue
      }

      // `readDir` returns leaf basenames, but normalize defensively so `name` can
      // never carry a path even if a future fs backend returns a path-bearing name.
      const name = basename(item.name ?? '')
      // CLAUDE.md is the Instructions card's home, never a Docs row.
      if (name === INSTRUCTIONS_FILE) {
        if (rel === '') hasInstructions = true
        continue
      }

      if (fileCount >= MAX_FILES) {
        truncated = true
        break
      }
      const kind = classifyFile(name)
      const entry: FileEntry = { name, path: `${absDir}/${name}`, subpath: rel, kind }
      byType[kind].push(entry)
      if (rel === '') rootFiles.push(entry)
      fileCount++
    }
  }

  if (truncated) {
    logger.warn(
      `[useProjectFiles] scan truncated at ${MAX_FILES} files / depth ${MAX_DEPTH} for ${rootPath} — some files are not shown`,
    )
  }

  return { byType, folders, rootFiles, hasInstructions }
}

/**
 * Scan `projectPath` into by-type buckets, live-refreshing on filesystem changes.
 *
 * @param projectPath Absolute path or path relative to the Home directory (same
 *   contract as `useFileTree`). `null` → empty result, not loading.
 */
export function useProjectFiles(projectPath: string | null): ProjectFilesResult {
  const isAbsolute = projectPath ? isAbsoluteProjectPath(projectPath) : false
  const [byType, setByType] = useState<Record<FileKind, FileEntry[]>>(emptyByType)
  const [folders, setFolders] = useState<DirEntry[]>([])
  const [rootFiles, setRootFiles] = useState<FileEntry[]>([])
  const [hasInstructions, setHasInstructions] = useState(false)
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const mountedRef = useRef(true)
  const unwatchRef = useRef<UnwatchFn | null>(null)
  const debounceRef = useRef<NodeJS.Timeout | null>(null)

  const load = useCallback(async () => {
    if (!projectPath || !mountedRef.current) return
    try {
      // CRITICAL: check exists() before readDir() to avoid crashes (mirrors useFileTree).
      const pathExists = isAbsolute
        ? await exists(projectPath)
        : await exists(projectPath, { baseDir: BaseDirectory.Home })
      if (!mountedRef.current) return
      if (!pathExists) {
        setError('Project folder not found')
        setByType(emptyByType())
        setFolders([])
        setRootFiles([])
        setHasInstructions(false)
        return
      }

      const result = await scanProject(projectPath, resolveAbsBase(projectPath), isAbsolute)
      if (!mountedRef.current) return
      setByType(result.byType)
      setFolders(result.folders)
      setRootFiles(result.rootFiles)
      setHasInstructions(result.hasInstructions)
      setError(null)
    } catch (e) {
      logger.error('[useProjectFiles] scan failed:', e)
      if (mountedRef.current) {
        setError('Failed to read project folder')
        setByType(emptyByType())
        setFolders([])
        setRootFiles([])
        setHasInstructions(false)
      }
    }
  }, [projectPath, isAbsolute])

  // Initial load + watcher setup on path change.
  useEffect(() => {
    mountedRef.current = true

    // Tear down a previous watcher.
    if (unwatchRef.current) {
      try {
        unwatchRef.current()
      } catch (e) {
        logger.warn('[useProjectFiles] unwatch failed:', e)
      }
      unwatchRef.current = null
    }
    if (debounceRef.current) {
      clearTimeout(debounceRef.current)
      debounceRef.current = null
    }

    // Reset state for the new path.
    setByType(emptyByType())
    setFolders([])
    setRootFiles([])
    setHasInstructions(false)
    setError(null)

    if (!projectPath) {
      setIsLoading(false)
      return
    }

    setIsLoading(true)
    ;(async () => {
      await load()
      if (mountedRef.current) setIsLoading(false)
    })()

    // Live refresh — debounced recursive watcher (mirrors useFileTree:263).
    const setupWatcher = async () => {
      try {
        if (!isPathServiceReady()) return
        const fullPath = isAbsolute ? projectPath : `${getHomeDir()}/${projectPath}`
        unwatchRef.current = await watch(
          fullPath,
          (_event: WatchEvent) => {
            if (debounceRef.current) clearTimeout(debounceRef.current)
            debounceRef.current = setTimeout(() => {
              if (mountedRef.current) void load()
              debounceRef.current = null
            }, 150)
          },
          { recursive: true },
        )
      } catch (e) {
        logger.warn('[useProjectFiles] watch setup failed (non-fatal):', e)
      }
    }
    void setupWatcher()

    return () => {
      mountedRef.current = false
      if (unwatchRef.current) {
        try {
          unwatchRef.current()
        } catch (e) {
          logger.warn('[useProjectFiles] unwatch failed:', e)
        }
        unwatchRef.current = null
      }
      if (debounceRef.current) {
        clearTimeout(debounceRef.current)
        debounceRef.current = null
      }
    }
  }, [projectPath, isAbsolute, load])

  return { byType, folders, rootFiles, hasInstructions, isLoading, error }
}
