/**
 * Shared helpers for the v3 Library Media surface (chunk 3).
 *
 * Media lives in vault `Resources/media/{images,videos,audio}`. Generated
 * items carry a JSON sidecar (same basename, `.json` ext) with REAL
 * metadata: `{ prompt, model, aspect_ratio, size, timestamp }` — written by
 * the orion media CLI. Sidecars load lazily (only for on-screen cards).
 */

import { readTextFile } from "@tauri-apps/plugin-fs";
import type { ResourceFileEntry } from "@/hooks/useResourceFiles";

export type MediaKind = "image" | "video" | "audio";

export interface MediaItem extends ResourceFileEntry {
  kind: MediaKind;
}

export interface MediaSidecar {
  prompt?: string;
  model?: string;
  model_alias?: string;
  aspect_ratio?: string;
  size?: string;
  timestamp?: string;
  [key: string]: unknown;
}

/** Vault-relative pin path (`Resources/media/images/<file>`). */
export function mediaPinPath(absPath: string): string {
  const normalized = absPath.replace(/\\/g, "/");
  const m = normalized.match(/(Resources|Archive)\/.*$/);
  return m ? m[0] : normalized;
}

/** `…/foo-1ab6.png` → `…/foo-1ab6.json` (the generation sidecar). */
export function sidecarPath(mediaPath: string): string {
  return mediaPath.replace(/\.[^.]+$/, ".json");
}

const sidecarCache = new Map<string, MediaSidecar | null>();

/** Load + cache a media file's JSON sidecar. Null when absent/invalid. */
export async function loadSidecar(
  mediaPath: string,
): Promise<MediaSidecar | null> {
  if (sidecarCache.has(mediaPath)) return sidecarCache.get(mediaPath) ?? null;
  let result: MediaSidecar | null = null;
  try {
    const raw = await readTextFile(sidecarPath(mediaPath));
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") result = parsed as MediaSidecar;
  } catch {
    result = null; // no sidecar — uploaded/captured file
  }
  sidecarCache.set(mediaPath, result);
  return result;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Time buckets for the grid's section headings (all computable). */
export function bucketLabel(modifiedAt: Date): "This week" | "This month" | "Earlier" {
  const age = Date.now() - modifiedAt.getTime();
  if (age < 7 * 24 * 60 * 60 * 1000) return "This week";
  if (age < 30 * 24 * 60 * 60 * 1000) return "This month";
  return "Earlier";
}

export const BUCKET_ORDER = ["This week", "This month", "Earlier"] as const;
