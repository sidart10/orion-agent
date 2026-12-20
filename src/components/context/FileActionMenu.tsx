/**
 * FileActionMenu — Orion-owned context menu for right-sidebar files/resources.
 *
 * WebKit falls back to the native text menu when rows are just selectable text.
 * This menu is rendered at the pointer position and every caller prevents the
 * native context menu before opening it.
 */

'use client';

import { useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Copy, ExternalLink, FileText, FolderOpen, type LucideIcon } from 'lucide-react';
import { openPath as openExternal } from '@tauri-apps/plugin-opener';
import { cn } from '@/lib/utils';
import { basename } from '@/lib/canvas/file-path';
import { revealInFinder } from '@/lib/ipc/filesystem';
import { copyToClipboard } from '@/lib/utils/clipboard';
import { logger } from '@/lib/logger';

export type FileActionTargetKind = 'file' | 'folder' | 'resource' | 'link';

export interface FileActionTarget {
  name: string;
  path: string;
  relativePath?: string;
  kind?: FileActionTargetKind;
}

export interface FileActionMenuProps {
  target: FileActionTarget | null;
  position: { x: number; y: number } | null;
  onClose: () => void;
  onOpen?: (target: FileActionTarget) => void | Promise<void>;
}

interface MenuItem {
  label: string;
  icon: LucideIcon;
  onSelect: () => void | Promise<void>;
  separator?: boolean;
}

function isExternalLink(target: FileActionTarget): boolean {
  return target.kind === 'link' || /^https?:\/\//i.test(target.path);
}

function parentPath(path: string): string {
  const trimmed = path.replace(/[/\\]+$/, '');
  const slash = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  if (slash <= 0) return trimmed;
  return trimmed.slice(0, slash);
}

function folderToShow(target: FileActionTarget): string {
  if (target.kind === 'folder' || target.kind === 'resource') return target.path;
  return parentPath(target.path);
}

async function defaultOpen(target: FileActionTarget): Promise<void> {
  if (isExternalLink(target)) {
    await openExternal(target.path);
  } else {
    await revealInFinder(target.path);
  }
}

export function FileActionMenu({ target, position, onClose, onOpen }: FileActionMenuProps) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!target || !position) return;

    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    function onPointerDown(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    }

    window.addEventListener('keydown', onKey);
    const timer = window.setTimeout(() => window.addEventListener('mousedown', onPointerDown), 0);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.clearTimeout(timer);
      window.removeEventListener('mousedown', onPointerDown);
    };
  }, [target, position, onClose]);

  const items = useMemo<MenuItem[]>(() => {
    if (!target) return [];
    const isLink = isExternalLink(target);
    const fileName = basename(target.name || target.path);
    const openLabel =
      target.kind === 'folder' || target.kind === 'resource'
        ? 'Open folder'
        : isLink
          ? 'Open link'
          : 'Open';

    const run = (fn: () => void | Promise<void>) => async () => {
      try {
        await fn();
      } catch (err) {
        logger.error('[FileActionMenu] action failed:', err);
      } finally {
        onClose();
      }
    };

    const next: MenuItem[] = [
      {
        label: openLabel,
        icon: isLink ? ExternalLink : FileText,
        onSelect: run(() => (onOpen ? onOpen(target) : defaultOpen(target))),
      },
    ];

    if (!isLink) {
      next.push({
        label: 'Show in Finder',
        icon: FolderOpen,
        onSelect: run(() => revealInFinder(folderToShow(target))),
      });
    }

    next.push({
      label: isLink ? 'Copy URL' : 'Copy path',
      icon: Copy,
      separator: true,
      onSelect: run(() => copyToClipboard(target.path)),
    });

    if (target.relativePath && target.relativePath !== target.path) {
      next.push({
        label: 'Copy relative path',
        icon: Copy,
        onSelect: run(() => copyToClipboard(target.relativePath!)),
      });
    }

    if (fileName) {
      next.push({
        label: 'Copy filename',
        icon: Copy,
        onSelect: run(() => copyToClipboard(fileName)),
      });
    }

    return next;
  }, [target, onClose, onOpen]);

  if (!target || !position || typeof document === 'undefined') return null;

  const menuWidth = 220;
  const menuHeightEstimate = Math.max(116, items.length * 34 + 12);
  const clampedX =
    typeof window !== 'undefined'
      ? Math.max(8, Math.min(position.x, window.innerWidth - menuWidth - 8))
      : position.x;
  const clampedY =
    typeof window !== 'undefined'
      ? Math.max(8, Math.min(position.y, window.innerHeight - menuHeightEstimate - 8))
      : position.y;

  return createPortal(
    <div
      ref={ref}
      role="menu"
      data-testid="file-action-menu"
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      className={cn(
        'fixed z-50 min-w-[220px] max-w-[280px] py-1.5 overflow-hidden text-[13px]',
        'rounded-card bg-orion-bg-tertiary border border-orion-border shadow-lg',
      )}
      style={{ left: clampedX, top: clampedY }}
    >
      {items.map((item) => (
        <div key={item.label}>
          {item.separator && <div className="my-1 border-t border-orion-border" />}
          <button
            type="button"
            role="menuitem"
            onClick={item.onSelect}
            className="flex w-full items-center gap-3 px-3.5 py-2 text-left text-[13px] text-orion-fg outline-hidden transition-colors hover:bg-orion-gold/[0.1] focus-visible:bg-orion-gold/[0.1]"
          >
            <item.icon className="h-3.5 w-3.5 shrink-0 text-orion-fg-muted" strokeWidth={1.8} />
            <span className="truncate">{item.label}</span>
          </button>
        </div>
      ))}
    </div>,
    document.body,
  );
}
