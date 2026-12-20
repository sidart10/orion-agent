/**
 * FileTreeItem Component
 * Right Sidebar Phase 3: UI Components
 *
 * Individual file/folder entry in the file tree.
 * Renders with Lucide icons, indentation, and expand/collapse chevron for folders.
 *
 * Design:
 * - Uses Lucide icons (folder-open, file-text, file-code, chevron-down)
 * - Nested items have border-l connector lines
 * - Active file has gold icon + dot indicator
 */

import { cn } from '@/lib/utils';
import {
  ChevronDown, FolderOpen, FileText, FileCode,
  Table, Braces, Image, Video, Music, Globe, FileType,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { DirEntry } from '@tauri-apps/plugin-fs';

/** File extension to icon + color mapping (6 semantic categories) */
const FILE_TYPE_ICONS: Record<string, { icon: LucideIcon; colorClass: string }> = {
  // Documents (muted)
  md:   { icon: FileText, colorClass: 'text-orion-fg-muted' },
  txt:  { icon: FileText, colorClass: 'text-orion-fg-muted' },
  // Data / Structured (success)
  csv:  { icon: Table,    colorClass: 'text-orion-success' },
  tsv:  { icon: Table,    colorClass: 'text-orion-success' },
  xlsx: { icon: Table,    colorClass: 'text-orion-success' },
  // Config (warning)
  json: { icon: Braces,   colorClass: 'text-orion-warning' },
  yaml: { icon: Braces,   colorClass: 'text-orion-warning' },
  yml:  { icon: Braces,   colorClass: 'text-orion-warning' },
  toml: { icon: Braces,   colorClass: 'text-orion-warning' },
  // Code (info)
  ts:   { icon: FileCode, colorClass: 'text-orion-info' },
  tsx:  { icon: FileCode, colorClass: 'text-orion-info' },
  js:   { icon: FileCode, colorClass: 'text-orion-info' },
  jsx:  { icon: FileCode, colorClass: 'text-orion-info' },
  py:   { icon: FileCode, colorClass: 'text-orion-info' },
  rs:   { icon: FileCode, colorClass: 'text-orion-info' },
  // Media (gold)
  png:  { icon: Image,    colorClass: 'text-orion-gold' },
  jpg:  { icon: Image,    colorClass: 'text-orion-gold' },
  jpeg: { icon: Image,    colorClass: 'text-orion-gold' },
  gif:  { icon: Image,    colorClass: 'text-orion-gold' },
  webp: { icon: Image,    colorClass: 'text-orion-gold' },
  svg:  { icon: Image,    colorClass: 'text-orion-gold' },
  mp4:  { icon: Video,    colorClass: 'text-orion-gold' },
  mov:  { icon: Video,    colorClass: 'text-orion-gold' },
  webm: { icon: Video,    colorClass: 'text-orion-gold' },
  mp3:  { icon: Music,    colorClass: 'text-orion-gold' },
  wav:  { icon: Music,    colorClass: 'text-orion-gold' },
  // Rich documents
  pdf:  { icon: FileType, colorClass: 'text-orion-error' },
  html: { icon: Globe,    colorClass: 'text-orion-info' },
};

const DEFAULT_FILE_ICON = { icon: FileText, colorClass: 'text-orion-fg-muted' };

/** Helper to pick the right file icon based on extension */
function FileIcon({ name, isActive }: { name: string; isActive: boolean }) {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  const { icon: IconComponent, colorClass } = FILE_TYPE_ICONS[ext] ?? DEFAULT_FILE_ICON;

  return (
    <IconComponent
      data-testid="file-icon"
      className={cn(
        'w-3.5 h-3.5 shrink-0',
        isActive ? 'text-orion-gold' : colorClass
      )}
      aria-hidden="true"
    />
  );
}

export interface FileTreeItemProps {
  /** Directory entry data */
  entry: DirEntry;
  /** Nesting depth for indentation (0 = root) */
  depth?: number;
  /** Whether folder is expanded (folders only) */
  isExpanded?: boolean;
  /** Whether this file is the currently active/selected file */
  isActive?: boolean;
  /** Click handler */
  onClick?: (entry: DirEntry) => void;
  /** Right-click handler for the Orion file action menu */
  onContextMenu?: (entry: DirEntry, event: React.MouseEvent) => void;
  /** Toggle expand handler for folders */
  onToggleExpand?: (entry: DirEntry) => void;
  /** Tab index for roving tabindex pattern */
  tabIndex?: number;
  /** Absolute path prefix for drag-and-drop (Story 3.6) */
  basePath?: string;
}

/**
 * File tree item component
 *
 * Features:
 * - File/folder icons with appropriate colors
 * - Chevron for folder expand/collapse
 * - Depth-based indentation
 * - Gold left border for nested items
 * - Full accessibility support
 */
export function FileTreeItem({
  entry,
  depth = 0,
  isExpanded = false,
  isActive = false,
  onClick,
  onContextMenu,
  onToggleExpand,
  tabIndex = 0,
  basePath,
}: FileTreeItemProps) {
  const name = entry.name ?? '';
  const isDirectory = entry.isDirectory;
  const isFile = !isDirectory;
  // Active indicator only shows for files, not folders
  const showActiveIndicator = isActive && isFile;
  // Nested items (depth > 0) get connector line styling
  const isNested = depth > 0;

  const handleClick = () => {
    if (isDirectory && onToggleExpand) {
      onToggleExpand(entry);
    }
    onClick?.(entry);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      handleClick();
    }
  };

  const handleDragStart = (e: React.DragEvent) => {
    if (!isFile || !basePath) return;
    const absolutePath = `${basePath}/${entry.name}`;
    e.dataTransfer.setData('application/x-orion-file', JSON.stringify({
      path: absolutePath,
      name: entry.name,
      isDirectory: false,
    }));
    e.dataTransfer.effectAllowed = 'copy';
  };

  return (
    <button
      type="button"
      role="treeitem"
      tabIndex={tabIndex}
      aria-expanded={isDirectory ? isExpanded : undefined}
      aria-selected={isActive}
      draggable={isFile}
      onDragStart={handleDragStart}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onContextMenu?.(entry, e);
      }}
      style={{ marginLeft: isNested ? `${depth * 28}px` : 0 }}
      className={cn(
        'flex items-center gap-2 h-7 select-none px-3 cursor-pointer w-full text-left',
        'hover:bg-orion-surface transition-colors',
        showActiveIndicator ? 'bg-orion-surface' : 'bg-transparent',
        // Nested items get border-l connector line (matching design)
        isNested && 'border-l border-orion-border pl-1'
      )}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
    >
      {/* Chevron for folders */}
      {isDirectory && (
        <ChevronDown
          data-testid="expand-chevron"
          className={cn(
            'w-3 h-3 text-orion-fg-muted transition-transform shrink-0',
            !isExpanded && '-rotate-90'
          )}
        />
      )}

      {/* Icon - Lucide icons for proper rendering */}
      {isDirectory ? (
        <FolderOpen
          data-testid="folder-icon"
          className="w-3.5 h-3.5 text-orion-fg-muted shrink-0"
          aria-hidden="true"
        />
      ) : (
        <FileIcon
          name={name}
          isActive={showActiveIndicator}
        />
      )}

      {/* Name - folders are medium weight, files normal */}
      <span
        className={cn(
          'truncate text-[13px] leading-[18px] text-orion-fg flex-1',
          isDirectory ? 'font-medium' : 'font-normal'
        )}
        style={{ letterSpacing: '-0.01em' }}
        title={name}
      >
        {name}
      </span>

      {/* Active indicator (gold dot) - files only */}
      {showActiveIndicator && (
        <div
          data-testid="active-indicator"
          className="w-1 h-1 bg-orion-gold rounded-full ml-auto shrink-0"
          aria-hidden="true"
        />
      )}
    </button>
  );
}
