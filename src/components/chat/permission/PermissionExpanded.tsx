/**
 * PermissionExpanded Component
 *
 * Expanded view of the permission block with full details and actions.
 * Routes to appropriate preview component based on tool type.
 */

'use client';

import { useState, useCallback, useMemo } from 'react';
import { PermissionHeader } from './PermissionHeader';
import { PermissionActions, type AllowAlwaysItem } from './PermissionActions';
import { DangerWarning } from './DangerWarning';
import { WebSearchOptIn } from './WebSearchOptIn';
import { BashPreview } from './previews/BashPreview';
import { FilePreview } from './previews/FilePreview';
import { GrepPreview } from './previews/GrepPreview';
import { WebPreview } from './previews/WebPreview';
import { GenericToolPreview } from './previews/GenericToolPreview';
import { ResourcePreview } from './previews/ResourcePreview';
import { setWebSearchEnabled } from '@/lib/ipc/preferences';
import {
  commonDurableScopes,
  commonGrantTargets,
  isSandboxSyntheticTool,
  type PathGrantTarget,
  type PermissionRequest,
  type ResourceObligation,
} from './types';
import { logger } from '@/lib/logger';

export interface PermissionExpandedProps {
  request: PermissionRequest;
  onCollapse: () => void;
  onAllow: () => void;
  onDeny: () => void;
  /**
   * Persist the answer. Tool prompts pass a scope only (a tool rule); path
   * prompts also pass the grant `target` — `file` (exactly this resource) or
   * `directory` (its folder) — and Rust mints an operation-bound PATH grant.
   */
  onAllowAlways: (scope: 'project' | 'global', target?: PathGrantTarget) => void;
  isSubmitting?: boolean;
}

const CAPABILITY_WORD: Record<ResourceObligation['capability'], string> = {
  read: 'read',
  write: 'write',
  delete: 'delete',
};

function lastSegment(p: string): string {
  const trimmed = p.replace(/[\\/]+$/, '');
  const index = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return index >= 0 ? trimmed.slice(index + 1) : trimmed;
}

function parentDirectory(p: string): string {
  const trimmed = p.replace(/[\\/]+$/, '');
  const index = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return index > 0 ? trimmed.slice(0, index) : trimmed;
}

/**
 * #587 Phase C2 (D2): the durable choices a PATH prompt offers. Every grant
 * is bound to exactly the operation the prompt asked for (a write grant is
 * never a read grant); the project scope is the default, "everywhere" is the
 * explicit second gesture, and the runtime's offered scopes AND offered
 * targets gate every item — the caption names exactly the resource Rust
 * will grant (a folder is only ever granted as itself; a file as itself or
 * through its parent folder).
 */
export function buildPathGrantItems(
  request: PermissionRequest,
  onAllowAlways: (scope: 'project' | 'global', target?: PathGrantTarget) => void,
): AllowAlwaysItem[] {
  const obligations = request.resourceObligations ?? [];
  if (obligations.length === 0) return [];
  const scopes = commonDurableScopes(obligations);
  const targets = commonGrantTargets(obligations);
  const defaultScope: 'project' | 'global' | null =
    request.projectPath && scopes.includes('project')
      ? 'project'
      : scopes.includes('global')
        ? 'global'
        : null;
  if (!defaultScope || targets.length === 0) return [];

  const plural = obligations.length > 1;
  const allDirectories = obligations.every((o) => o.kind === 'directory');
  const operations = Array.from(new Set(obligations.map((o) => CAPABILITY_WORD[o.capability]))).join(
    ' + ',
  );
  const operationNote = `${operations.charAt(0).toUpperCase()}${operations.slice(1)} access only`;
  const scopeNote = defaultScope === 'project' ? 'in this project' : 'everywhere';
  const single = obligations[0];
  // What the `directory` target grants: the folder itself for a folder
  // obligation, the parent folder for a file obligation.
  const grantedFolder = (o: ResourceObligation) =>
    o.kind === 'directory' ? o.resolvedPath : parentDirectory(o.resolvedPath);
  const fileName = plural ? `${obligations.length} files` : lastSegment(single.resolvedPath);
  const folderName = plural
    ? allDirectories
      ? 'these folders'
      : 'their folders'
    : lastSegment(grantedFolder(single)) || 'this folder';
  const folderLabel = allDirectories
    ? plural
      ? 'Always allow these folders'
      : 'Always allow this folder'
    : plural
      ? 'Always allow their folders'
      : 'Always allow this folder';

  const items: AllowAlwaysItem[] = [];
  if (targets.includes('file')) {
    items.push({
      id: 'file',
      label: plural ? 'Always allow these files' : 'Always allow this file',
      caption: `${fileName} · ${operationNote}, ${scopeNote}`,
      onSelect: () => onAllowAlways(defaultScope, 'file'),
    });
  }
  if (targets.includes('directory')) {
    items.push({
      id: 'folder',
      label: folderLabel,
      caption: `${folderName} and everything inside · ${operationNote}, ${scopeNote}`,
      onSelect: () => onAllowAlways(defaultScope, 'directory'),
    });
    if (defaultScope === 'project' && scopes.includes('global')) {
      items.push({
        id: 'folder-global',
        label: `${folderLabel} everywhere`,
        caption: `${folderName} · ${operationNote}, across every project`,
        onSelect: () => onAllowAlways('global', 'directory'),
      });
    }
  }
  return items;
}

/**
 * Render the appropriate preview component based on tool name
 */
function renderPreview(request: PermissionRequest) {
  const { toolName, input, dangerLevel, dangerPatterns } = request;
  const isDangerous = dangerLevel === 'high';
  const inputObj = input as Record<string, unknown>;

  // #587 Phase C (D2): a local-filesystem prompt names every resource +
  // capability it covers, whatever tool raised it.
  if (request.resourceObligations && request.resourceObligations.length > 0) {
    return (
      <ResourcePreview
        obligations={request.resourceObligations}
        reason={typeof inputObj?.reason === 'string' ? inputObj.reason : undefined}
        durable={
          commonDurableScopes(request.resourceObligations).length > 0 &&
          commonGrantTargets(request.resourceObligations).length > 0
        }
      />
    );
  }

  switch (toolName) {
    case 'Bash':
      return (
        <BashPreview
          command={(inputObj?.command as string) || ''}
          workingDir={inputObj?.workingDir as string}
          isDangerous={isDangerous}
          dangerPatterns={dangerPatterns}
        />
      );

    case 'Write':
      return (
        <FilePreview
          toolName="Write"
          filePath={(inputObj?.file_path as string) || ''}
          input={{
            content: inputObj?.content as string,
          }}
          isDangerous={isDangerous}
        />
      );

    case 'Edit':
      return (
        <FilePreview
          toolName="Edit"
          filePath={(inputObj?.file_path as string) || ''}
          input={{
            old_string: inputObj?.old_string as string,
            new_string: inputObj?.new_string as string,
          }}
          isDangerous={isDangerous}
        />
      );

    case 'Read':
      return (
        <FilePreview
          toolName="Read"
          filePath={(inputObj?.file_path as string) || ''}
          input={{}}
          isDangerous={isDangerous}
        />
      );

    case 'Grep':
      return (
        <GrepPreview
          pattern={(inputObj?.pattern as string) || ''}
          path={inputObj?.path as string}
        />
      );

    case 'WebFetch':
      return (
        <WebPreview
          toolName="WebFetch"
          url={inputObj?.url as string}
        />
      );

    case 'WebSearch':
      return (
        <WebPreview
          toolName="WebSearch"
          query={inputObj?.query as string}
        />
      );

    default:
      return (
        <GenericToolPreview
          toolName={toolName}
          input={input}
          isDangerous={isDangerous}
        />
      );
  }
}

export function PermissionExpanded({
  request,
  onCollapse,
  onAllow,
  onDeny,
  onAllowAlways,
  isSubmitting = false,
}: PermissionExpandedProps) {
  const isHighDanger = request.dangerLevel === 'high';
  const isWebSearchTool = request.toolName === 'WebSearch' || request.toolName === 'WebFetch';
  // #587 Phase C (D2): what "Always allow" may persist depends on what the
  // runtime OFFERED. A native path prompt offers durable scopes + grant
  // targets and persists as an operation-bound PATH grant ("this file" /
  // "this folder"); a tool prompt (MCP / custom tool, even one that names
  // paths) persists as a tool rule; a synthetic sandbox prompt with no
  // grantable target (shell, network, the home dir itself) is Allow once only.
  const pathGrantItems = useMemo(
    () => buildPathGrantItems(request, onAllowAlways),
    [request, onAllowAlways],
  );
  const durableAllowed = pathGrantItems.length === 0 && !isSandboxSyntheticTool(request.toolName);

  const [webSearchOptIn, setWebSearchOptIn] = useState(false);
  const handleAllow = useCallback(async () => {
    // Save web search preference if opted in
    if (isWebSearchTool && webSearchOptIn) {
      try {
        await setWebSearchEnabled('enabled');
      } catch (err) {
        logger.error('Failed to save web search preference:', err);
        // Don't block the permission flow on preference save failure
      }
    }

    // Continue with the allow action
    onAllow();
  }, [isWebSearchTool, webSearchOptIn, onAllow]);

  return (
    <div data-testid="permission-expanded" className="flex flex-col">
      {/* Header */}
      <PermissionHeader
        request={request}
        onCollapse={onCollapse}
      />

      {/* Preview section */}
      <div className="px-4 pt-3 pb-2">
        {renderPreview(request)}
      </div>

      {/* Danger warning for high danger */}
      {isHighDanger && (
        <div className="px-4 pb-2" data-testid="danger-warning">
          <DangerWarning
            dangerPatterns={request.dangerPatterns}
          />
        </div>
      )}

      {/* Web search opt-in checkbox (only for WebSearch/WebFetch tools) */}
      {isWebSearchTool && (
        <div className="px-4 pb-2" data-testid="web-search-opt-in">
          <WebSearchOptIn
            isWebSearchTool={isWebSearchTool}
            onOptInChange={setWebSearchOptIn}
          />
        </div>
      )}

      {/* Actions */}
      <PermissionActions
        request={request}
        onAllow={handleAllow}
        onAllowAlways={
          durableAllowed ? () => onAllowAlways(request.projectPath ? 'project' : 'global') : undefined
        }
        onAllowAlwaysGlobal={
          durableAllowed && request.projectPath ? () => onAllowAlways('global') : undefined
        }
        allowAlwaysItems={pathGrantItems}
        onDeny={onDeny}
        isSubmitting={isSubmitting}
      />
    </div>
  );
}
