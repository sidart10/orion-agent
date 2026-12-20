/**
 * file-classifier — buckets a file name into a `FileKind` for the chat-rail's
 * "By type" Files view (Docs / Artifacts / Images / Videos / Data / …).
 *
 * REUSES the canonical extension Sets from `media-extensions.ts` (no duplicated
 * lists) + `getExtension` from `file-router.ts`. Pure, unit-tested.
 *
 * See the Canvas runtime guidance for the routing rules these mirror.
 * `FILE_KIND_ORDER` and `FILE_KIND_LABELS` below are the kind→section map.
 */

import { IMAGE_EXTENSIONS, VIDEO_EXTENSIONS, AUDIO_EXTENSIONS } from './media-extensions'
import { getExtension } from './file-router'

/** The kind buckets a project file can fall into (one section per kind). */
export type FileKind = 'artifact' | 'image' | 'video' | 'audio' | 'doc' | 'data' | 'other'

/** All kinds, in section render order (Docs first, Other last). */
export const FILE_KIND_ORDER: FileKind[] = [
  'doc',
  'artifact',
  'image',
  'video',
  'audio',
  'data',
  'other',
]

/** Human section labels per kind (uppercased at render time). */
export const FILE_KIND_LABELS: Record<FileKind, string> = {
  doc: 'Docs',
  artifact: 'Artifacts',
  image: 'Images',
  video: 'Videos',
  audio: 'Audio',
  data: 'Data',
  other: 'Other',
}

/** Document extensions (text/print docs, NOT data files). */
const DOC_EXTENSIONS = new Set(['md', 'txt', 'rtf', 'pdf'])

/** Structured-data extensions. `.yaml`/`.yml` never reach here (ignored upstream). */
const DATA_EXTENSIONS = new Set(['csv', 'tsv', 'json', 'xlsx', 'xls'])

/**
 * Classify a file by name into a `FileKind`.
 *
 * `html`/`htm` → `artifact`; image/video/audio sets → their kind; doc/data sets
 * → `doc`/`data`; everything else (code, unknown) → `other`.
 *
 * Note: `CLAUDE.md` classifies as `doc` here — excluding it from the Docs
 * section is the scan hook's job (it lives in the Instructions card instead).
 */
export function classifyFile(fileName: string): FileKind {
  const ext = getExtension(fileName)
  if (ext === 'html' || ext === 'htm') return 'artifact'
  if (IMAGE_EXTENSIONS.has(ext)) return 'image'
  if (VIDEO_EXTENSIONS.has(ext)) return 'video'
  if (AUDIO_EXTENSIONS.has(ext)) return 'audio'
  if (DOC_EXTENSIONS.has(ext)) return 'doc'
  if (DATA_EXTENSIONS.has(ext)) return 'data'
  return 'other'
}
