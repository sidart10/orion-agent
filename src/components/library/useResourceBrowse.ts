/**
 * useResourceBrowse — the data behind the Library's faceted resource browse
 * (Phase 8 / R6). Merges the two places resources live so the Library stops
 * ignoring the DB:
 *
 *   1. `para_resources` rows        — folder-entities, rich typed columns
 *   2. light capture files          — Resources/<type>/<slug>.md (R2 sink),
 *                                     metadata in frontmatter, NO DB row
 *
 * plus the needs-review queue (`para_inbox_items` processed = 0) the user has
 * yet to accept — surfaced as its own list behind the Needs-review toggle so
 * the queue never pollutes the filed-resource facet counts.
 */

"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { readDir, readTextFile, exists } from "@tauri-apps/plugin-fs";
import { splitFrontmatter } from "@/components/markdown/frontmatter";
import { getResourcesDir, isPathServiceReady } from "@/lib/path-service";
import {
  getActiveResources,
  getNeedsReviewItems,
  entityToFacetItem,
  computeResourceFacets,
  parseResourceTags,
  resourceHost,
  RESOURCE_TYPES,
  type ResourceFacetItem,
  type ResourceFacets,
} from "@/lib/para/queries/resources";

/** Read one capture file's frontmatter into a faceted item (or null on read error). */
async function captureFileToItem(
  resourcesDir: string,
  type: string,
  name: string,
): Promise<ResourceFacetItem | null> {
  const path = `${resourcesDir}/${type}/${name}`;
  try {
    const text = await readTextFile(path);
    const { frontmatter } = splitFrontmatter(text);
    const fm = (frontmatter ?? {}) as Record<string, unknown>;
    const sourceUrl = typeof fm.source_url === "string" ? fm.source_url : null;
    const title =
      typeof fm.title === "string" && fm.title.trim()
        ? fm.title
        : name.replace(/\.md$/i, "");
    const fmType =
      typeof fm.resource_type === "string" ? fm.resource_type : type;
    const date = typeof fm.captured_at === "string" ? fm.captured_at : null;
    const tagsRaw =
      typeof fm.tags === "string"
        ? fm.tags
        : Array.isArray(fm.tags)
          ? fm.tags.join(",")
          : null;
    return {
      id: path,
      title,
      resourceType: fmType,
      tags: parseResourceTags(tagsRaw),
      sourceUrl,
      sourceHost: resourceHost(sourceUrl),
      date,
      rel: `Resources/${type}/${name}`,
      path,
      origin: "capture",
    };
  } catch {
    return null;
  }
}

/** Walk the controlled-vocab type subdirs for R2 capture files. */
async function loadCaptureItems(resourcesDir: string): Promise<ResourceFacetItem[]> {
  const out: ResourceFacetItem[] = [];
  for (const type of RESOURCE_TYPES) {
    const dir = `${resourcesDir}/${type}`;
    try {
      if (!(await exists(dir))) continue;
      const entries = await readDir(dir);
      const files = entries.filter(
        (e) => !e.isDirectory && /\.md$/i.test(e.name ?? ""),
      );
      const items = await Promise.all(
        files.map((e) => captureFileToItem(resourcesDir, type, e.name ?? "")),
      );
      for (const item of items) if (item) out.push(item);
    } catch {
      /* a missing/unreadable type dir is fine — skip it */
    }
  }
  return out;
}

/** Map a needs-review inbox row onto the shared item shape (origin 'review'). */
function reviewRowToItem(row: {
  id: string;
  type?: string | null;
  source?: string | null;
  path?: string | null;
  metadata?: string | null;
  createdAt?: string | null;
  created_at?: string | null;
}): ResourceFacetItem {
  const path = row.path ?? null;
  const base = path ? (path.split("/").pop() ?? path) : row.id;
  const date = row.createdAt ?? row.created_at ?? null;
  return {
    id: row.id,
    title: base.replace(/\.[a-z0-9]+$/i, ""),
    resourceType: row.type ?? null,
    tags: [],
    sourceUrl: null,
    sourceHost: row.source ?? null,
    date,
    rel: null,
    path,
    origin: "review",
  };
}

export interface ResourceBrowseData {
  /** Filed resources (entity rows + capture files) — feeds the facets. */
  items: ResourceFacetItem[];
  /** Capture queue awaiting the user's accept decision. */
  reviewItems: ResourceFacetItem[];
  facets: ResourceFacets;
  isLoading: boolean;
  refresh: () => void;
}

export function useResourceBrowse(): ResourceBrowseData {
  const [items, setItems] = useState<ResourceFacetItem[]>([]);
  const [reviewItems, setReviewItems] = useState<ResourceFacetItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setIsLoading(true);
      const resourcesDir = isPathServiceReady() ? getResourcesDir() : null;
      const [rows, review, captures] = await Promise.all([
        getActiveResources(),
        getNeedsReviewItems(),
        resourcesDir ? loadCaptureItems(resourcesDir) : Promise.resolve([]),
      ]);
      if (cancelled) return;
      setItems([...rows.map(entityToFacetItem), ...captures]);
      setReviewItems(review.map(reviewRowToItem));
      setIsLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  const facets = useMemo(() => computeResourceFacets(items), [items]);
  const refresh = useCallback(() => setReloadKey((k) => k + 1), []);

  return { items, reviewItems, facets, isLoading, refresh };
}
