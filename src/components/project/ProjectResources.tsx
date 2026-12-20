/**
 * ProjectResources
 *
 * The body of the RESOURCES card in the project right-rail. Lists the resources
 * LINKED to a project (`getResourcesForProject` — the same junction-table query
 * that drives the PROJECT-vitals "Resources" count, so the count and this list
 * never disagree) and provides a "+ Link a resource" dropdown to attach more
 * (`getActiveResources` → `linkResourceToProject`) plus a hover unlink on each
 * row (`unlinkResourceFromProject`).
 *
 * AI-WITH-YOU: linking is a user-owned action (explicit pick + click), written
 * with `source: 'user'` so it survives sync and is unlinkable from the UI.
 *
 * Clicking a local-dir resource expands an inline FileTree of its directory.
 * URL-only resources open externally. After any link/unlink the parent is
 * notified via `onResourcesChanged` so the vitals count refreshes in lockstep.
 */

'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { Link2, FileText, User, Plus, X } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { openUrl, openPath } from '@tauri-apps/plugin-opener';
import type { ParaResource } from '@/lib/para/queries/resources';
import { getActiveResources } from '@/lib/para/queries/resources';
import {
  getResourcesForProject,
  linkResourceToProject,
  unlinkResourceFromProject,
} from '@/lib/para/queries/relations';
import { toDirectoryPath } from '@/lib/para/utils';
import { FileTree } from '@/components/context/FileTree';
import { FileActionMenu, type FileActionTarget } from '@/components/context/FileActionMenu';
import { DropdownMenu } from '@/components/ui/dropdown-menu';
import { logger } from '@/lib/logger';

interface ProjectResourcesProps {
  projectId: string;
  /** Fired after a link/unlink mutation so the parent can refresh the vitals count. */
  onResourcesChanged?: () => void;
}

/**
 * Auto-scaffolded `Resources/<slug>/` subdirectories (created at vault creation,
 * per vault-directory-conventions). They get indexed as resources but are PARA
 * structure, not user reference material — so they're hidden from the "+ Link"
 * dropdown to keep it to real, linkable resources.
 */
const STRUCTURAL_RESOURCE_SLUGS = new Set([
  'contacts',
  'decisions',
  'media',
  'notes',
  'session-logs',
  'templates',
  'preferences',
]);

/** True when a resource is one of the scaffolded structural Resources/ folders. */
function isStructuralResource(resource: ParaResource): boolean {
  const slug = resource.path?.match(/\/Resources\/([^/]+)\/_meta\.yaml$/i)?.[1]?.toLowerCase();
  return slug ? STRUCTURAL_RESOURCE_SLUGS.has(slug) : false;
}

/** Resolve the icon + short type tag for a resource by its kind. */
function resourceKind(resource: ParaResource): { Icon: LucideIcon; tag: string } {
  const raw = (resource.type ?? resource.category ?? '').toLowerCase();
  const isUrlOnly = !resource.path && !!resource.sourceUrl;

  if (raw.includes('contact') || raw.includes('person')) {
    return { Icon: User, tag: 'contact' };
  }
  if (isUrlOnly || raw.includes('link') || raw.includes('url') || raw.includes('web')) {
    return { Icon: Link2, tag: 'link' };
  }
  return { Icon: FileText, tag: raw || 'doc' };
}

export function ProjectResources({ projectId, onResourcesChanged }: ProjectResourcesProps) {
  const [resources, setResources] = useState<ParaResource[]>([]);
  const [available, setAvailable] = useState<ParaResource[]>([]);
  const [loading, setLoading] = useState(true);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [resourceMenu, setResourceMenu] = useState<{
    position: { x: number; y: number };
    target: FileActionTarget;
    resourceId: string;
  } | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const reload = useCallback(async () => {
    try {
      const [linked, all] = await Promise.all([
        getResourcesForProject(projectId),
        getActiveResources(),
      ]);
      if (!mounted.current) return;
      const linkedIds = new Set(linked.map((r) => r.id));
      setResources(linked);
      // Offer only real, unlinked reference material — drop already-linked and
      // the scaffolded structural Resources/ folders.
      setAvailable(all.filter((r) => !linkedIds.has(r.id) && !isStructuralResource(r)));
    } catch (err) {
      // Don't fail silently — a fetch error is otherwise indistinguishable
      // from a genuinely-empty project.
      logger.error('[ProjectResources] Failed to load resources', err);
      if (mounted.current) {
        setResources([]);
        setAvailable([]);
      }
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    setLoading(true);
    void reload();
  }, [reload]);

  const handleLink = useCallback(
    async (resourceId: string) => {
      try {
        await linkResourceToProject(resourceId, projectId, 'user');
        await reload();
        onResourcesChanged?.();
      } catch (err) {
        logger.error('[ProjectResources] Failed to link resource', err);
      }
    },
    [projectId, reload, onResourcesChanged],
  );

  const handleUnlink = useCallback(
    async (resourceId: string) => {
      try {
        await unlinkResourceFromProject(resourceId, projectId);
        await reload();
        onResourcesChanged?.();
      } catch (err) {
        logger.error('[ProjectResources] Failed to unlink resource', err);
      }
    },
    [projectId, reload, onResourcesChanged],
  );

  // "+ Link a resource" dropdown — lists active resources not already linked.
  const linkControl = (
    <DropdownMenu
      align="left"
      trigger={
        <button
          type="button"
          aria-label="Link a resource"
          className="flex items-center gap-1.5 w-full px-3 py-[5px] text-[10.5px] text-left cursor-pointer text-orion-fg-muted hover:text-orion-fg hover:bg-orion-gold/[0.06] transition-colors"
        >
          <Plus className="w-[12px] h-[12px] shrink-0" />
          <span>Link a resource</span>
        </button>
      }
      items={
        available.length > 0
          ? available.map((r) => {
              const { Icon } = resourceKind(r);
              return { label: r.name, icon: Icon, onClick: () => handleLink(r.id) };
            })
          : [{ label: 'No resources available to link', onClick: () => {} }]
      }
    />
  );

  if (loading) {
    return <p className="px-3 py-[5px] text-[10.5px] text-orion-fg-muted">Loading…</p>;
  }

  return (
    <div>
      {resources.map((resource) => {
        const hasLocalDir = !!resource.path;
        const isUrlOnly = !resource.path && !!resource.sourceUrl;
        const isExpanded = expandedId === resource.id;
        const { Icon, tag } = resourceKind(resource);
        const resourceDir = hasLocalDir ? toDirectoryPath(resource.path!) : null;

        return (
          <div key={resource.id}>
            {/* .res row — main click target + hover unlink (no button-in-button) */}
            <div
              className="group/res flex select-none items-center px-3 py-[5px] hover:bg-orion-gold/[0.06]"
              onContextMenu={(e) => {
                const actionPath = resourceDir ?? resource.sourceUrl;
                if (!actionPath) return;
                e.preventDefault();
                e.stopPropagation();
                setResourceMenu({
                  position: { x: e.clientX, y: e.clientY },
                  target: {
                    name: resource.name,
                    path: actionPath,
                    kind: isUrlOnly ? 'link' : 'resource',
                  },
                  resourceId: resource.id,
                });
              }}
            >
              <button
                type="button"
                className="flex items-center gap-2 flex-1 min-w-0 text-[10.5px] text-left cursor-pointer"
                onClick={() => {
                  if (hasLocalDir) {
                    setExpandedId(isExpanded ? null : resource.id);
                  } else if (isUrlOnly) {
                    openUrl(resource.sourceUrl!);
                  }
                }}
              >
                <Icon className="w-[13px] h-[13px] text-orion-fg-faint shrink-0" />
                <span className="flex-1 text-orion-fg-muted truncate">{resource.name}</span>
                <span className="text-[8px] px-[5px] py-px rounded-pill bg-orion-bg-tertiary text-orion-fg-subtle shrink-0">
                  {tag}
                </span>
              </button>
              <button
                type="button"
                aria-label={`Unlink ${resource.name}`}
                onClick={() => handleUnlink(resource.id)}
                className="ml-1 shrink-0 p-[2px] text-orion-fg-faint opacity-0 group-hover/res:opacity-100 hover:text-orion-error transition-opacity cursor-pointer"
              >
                <X className="w-[11px] h-[11px]" />
              </button>
            </div>
            {isExpanded && hasLocalDir && (
              <div className="pb-1 pl-1">
                <FileTree projectPath={resourceDir!} />
              </div>
            )}
          </div>
        );
      })}

      {resources.length === 0 && (
        <p className="px-3 py-[5px] text-[10.5px] text-orion-fg-faint">No resources linked yet</p>
      )}

      {/* Link affordance always present so resources can be attached from here. */}
      {linkControl}
      <FileActionMenu
        target={resourceMenu?.target ?? null}
        position={resourceMenu?.position ?? null}
        onClose={() => setResourceMenu(null)}
        onOpen={async (target) => {
          if (target.kind === 'link') {
            await openPath(target.path);
            return;
          }
          if (resourceMenu?.resourceId) {
            setExpandedId(resourceMenu.resourceId);
          }
        }}
      />
    </div>
  );
}
