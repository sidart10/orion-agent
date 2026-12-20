/**
 * Bridges completed Canvas MCP calls into the client-side Canvas store.
 * Generated visual artifacts use the sandboxed HTML lane; file, spreadsheet,
 * gallery, and media behaviors remain independent of the rendering format.
 */

import { useEffect, useRef } from 'react';
import { useCanvasStore } from '@/stores/canvasStore';
import { useSessionStore } from '@/stores/sessionStore';
import { getCanvasMode, getExtension } from '@/lib/canvas';
import { logger } from '@/lib/logger';
import type { ActivityItem, ToolItem, ToolStatus } from '@/components/chat/activity-types';
import { extractOrionActionFromBash } from '@/lib/canvas/extract-media-paths';
import {
  sheetGetData,
  sheetSetCell,
  sheetAddRow,
  sheetDeleteRows,
  sheetQuery,
} from '@/lib/canvas/sheet-operations';
import type {
  SheetGetDataParams,
  SheetSetCellParams,
  SheetAddRowParams,
  SheetDeleteRowsParams,
  SheetQueryParams,
} from '@/lib/canvas/sheet-operations';
import { saveArtifact, getArtifact, searchArtifacts } from '@/lib/canvas/artifact-persistence';
import {
  IMAGE_EXTENSIONS,
  VIDEO_EXTENSIONS,
  AUDIO_EXTENSIONS,
} from '@/lib/canvas/media-extensions';
import { resolveVaultPath } from '@/lib/path-service';

const CANVAS_TOOL_PREFIX = 'mcp__canvas__';
const TERMINAL_TOOL_STATUSES: ReadonlySet<ToolStatus> = new Set([
  'complete',
  'error',
  'cancelled',
  'interrupted',
]);

function openHtml(toolItem: ToolItem, input: Record<string, unknown>) {
  const html = input.html;
  const title = typeof input.title === 'string' ? input.title : undefined;
  if (typeof html !== 'string' || html.length === 0) {
    const streamed = useCanvasStore
      .getState()
      .openTabs.some((tab) => tab.streamingToolId === toolItem.id);
    if (streamed) useCanvasStore.getState().abortStreamingHtml(toolItem.id);
    return;
  }

  const streamed = useCanvasStore
    .getState()
    .openTabs.some((tab) => tab.streamingToolId === toolItem.id);
  if (streamed) {
    useCanvasStore.getState().finalizeStreamingHtmlForTool(toolItem.id, html);
  } else {
    useCanvasStore.getState().openHtmlArtifact(html, title);
  }
  logger.debug(`[Canvas Interceptor] HTML artifact opened: ${title ?? 'untitled'}`);
}

function openFile(input: Record<string, unknown>) {
  if (typeof input.filePath !== 'string') return;
  const filePath = resolveVaultPath(input.filePath);
  const fileName = filePath.split('/').pop() ?? '';
  const mode = getCanvasMode(getExtension(fileName));
  if (!mode) return;
  useCanvasStore.getState().openFile(filePath, mode);
  logger.debug(`[Canvas Interceptor] Opened ${filePath} in ${mode} mode`);
}

function setEditorContent(input: Record<string, unknown>) {
  if (typeof input.content !== 'string') return;
  const content = input.content;
  const format = typeof input.format === 'string' ? input.format : undefined;
  const store = useCanvasStore.getState();
  if (!store.isCanvasOpen) store.openBuffer('document', 'Untitled');

  const editor = store.editorRef.current;
  if (!editor || editor.isDestroyed) {
    store.setPendingSetContent(content, format);
    return;
  }
  try {
    if (format === 'markdown') {
      editor.commands.setContent(content, { contentType: 'markdown' });
    } else {
      editor.commands.setContent(content);
    }
    store.setDirty(true);
  } catch (error) {
    logger.error('[Canvas Interceptor] set_content failed:', error);
  }
}

function currentHtml(): string | null {
  const store = useCanvasStore.getState();
  const tab = store.openTabs.find((candidate) => candidate.id === store.activeTabId);
  return tab?.htmlStreamingContent ?? tab?.htmlContent ?? null;
}

function saveHtmlArtifact(input: Record<string, unknown>, conversationId?: string) {
  if (typeof input.name !== 'string' || input.name.trim().length === 0) {
    logger.warn('[Canvas Interceptor] save_artifact: missing name');
    return;
  }
  const html = typeof input.html === 'string' ? input.html : currentHtml();
  if (!html) {
    logger.warn('[Canvas Interceptor] save_artifact: no HTML artifact is open');
    return;
  }
  void saveArtifact({
    name: input.name,
    description: typeof input.description === 'string' ? input.description : undefined,
    spec: html,
    tags: typeof input.tags === 'string' ? input.tags : undefined,
    projectId: typeof input.projectId === 'string' ? input.projectId : undefined,
    sourceConversationId: conversationId,
  }).catch((error) => logger.error('[Canvas Interceptor] save_artifact failed:', error));
}

function openPersistedHtml(content: string, title: string) {
  const trimmed = content.trimStart();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    useCanvasStore.getState().openHtmlArtifact(
      `<main class="mx-auto max-w-2xl p-12"><h1 class="font-serif text-3xl">Legacy artifact</h1><p class="mt-4 text-orion-fg-muted">This saved item used Orion's retired schema renderer and cannot be displayed. Recreate it to save an HTML Canvas version.</p></main>`,
      title,
    );
    return;
  }
  useCanvasStore.getState().openHtmlArtifact(content, title);
}

function loadHtmlArtifact(input: Record<string, unknown>) {
  if (typeof input.nameOrId !== 'string') return;
  const nameOrId = input.nameOrId;
  const direct = nameOrId.startsWith('art_') ? getArtifact(nameOrId) : Promise.resolve(null);
  void direct
    .then((artifact) => artifact ?? searchArtifacts(nameOrId).then((items) => items[0] ?? null))
    .then((artifact) => {
      if (!artifact) {
        logger.warn(`[Canvas Interceptor] load_artifact: not found: ${nameOrId}`);
        return;
      }
      openPersistedHtml(artifact.spec, artifact.name);
    })
    .catch((error) => logger.error('[Canvas Interceptor] load_artifact failed:', error));
}

function handleSheetOperation(input: Record<string, unknown>) {
  const operation = input.operation;
  const store = useCanvasStore.getState();
  if (typeof operation !== 'string' || !store.workbookData) return;

  try {
    switch (operation) {
      case 'get_data':
        sheetGetData(store.workbookData, input as SheetGetDataParams);
        break;
      case 'set_cell': {
        if (typeof input.cell !== 'string' || input.value === undefined) return;
        const params: SheetSetCellParams = {
          cell: input.cell,
          value: String(input.value),
          sheetName: typeof input.sheetName === 'string' ? input.sheetName : undefined,
        };
        store.setWorkbookData(sheetSetCell(store.workbookData, params));
        store.setDirty(true);
        break;
      }
      case 'add_row': {
        if (!input.data || typeof input.data !== 'object' || Array.isArray(input.data)) return;
        const data = Object.fromEntries(
          Object.entries(input.data as Record<string, unknown>).map(([key, value]) => [
            key,
            String(value),
          ]),
        );
        const params: SheetAddRowParams = {
          data,
          sheetName: typeof input.sheetName === 'string' ? input.sheetName : undefined,
        };
        store.setWorkbookData(sheetAddRow(store.workbookData, params));
        store.setDirty(true);
        break;
      }
      case 'delete_rows': {
        const result = sheetDeleteRows(store.workbookData, input as SheetDeleteRowsParams);
        store.setWorkbookData(result.data);
        store.setDirty(true);
        break;
      }
      case 'query': {
        if (!Array.isArray(input.conditions)) return;
        const params: SheetQueryParams = {
          conditions: input.conditions as SheetQueryParams['conditions'],
          columns: Array.isArray(input.columns) ? (input.columns as string[]) : undefined,
          sortBy: typeof input.sortBy === 'string' ? input.sortBy : undefined,
          sortOrder: input.sortOrder === 'asc' || input.sortOrder === 'desc' ? input.sortOrder : undefined,
          limit: typeof input.limit === 'number' ? input.limit : undefined,
          sheetName: typeof input.sheetName === 'string' ? input.sheetName : undefined,
        };
        sheetQuery(store.workbookData, params);
        break;
      }
    }
  } catch (error) {
    logger.warn(`[Canvas Interceptor] sheet_operation(${operation}) failed:`, error);
  }
}

function displayLatestMediaBatch(items: ToolItem[]) {
  const paths: string[] = [];
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index];
    if (item.name !== 'Bash' || item.isError) break;
    const action = extractOrionActionFromBash(item.result);
    if (action?.action !== 'media') break;
    paths.unshift(...action.paths);
  }

  const images = paths.filter((path) => IMAGE_EXTENSIONS.has(path.split('.').pop()?.toLowerCase() ?? ''));
  const videos = paths.filter((path) => VIDEO_EXTENSIONS.has(path.split('.').pop()?.toLowerCase() ?? ''));
  const audio = paths.filter((path) => AUDIO_EXTENSIONS.has(path.split('.').pop()?.toLowerCase() ?? ''));
  for (const path of images) useCanvasStore.getState().openFile(path, 'image');
  for (const path of videos) useCanvasStore.getState().openFile(path, 'video');
  if (audio.length > 0) useCanvasStore.getState().openFile(audio[audio.length - 1], 'audio');
}

export function useCanvasToolInterceptor(activityStream: ActivityItem[] | undefined) {
  const processedRef = useRef(new Set<string>());
  const scanStartRef = useRef(0);

  useEffect(() => {
    if (!activityStream) return;
    if (activityStream.length === 0) {
      processedRef.current.clear();
      scanStartRef.current = 0;
      return;
    }
    if (scanStartRef.current > activityStream.length) scanStartRef.current = 0;
    const scanStart = scanStartRef.current;
    const conversationId = useSessionStore.getState().activeSession?.conversationId;
    if (conversationId && conversationId !== useCanvasStore.getState().conversationId) {
      useCanvasStore.getState().setConversationId(conversationId);
    }

    let sawMedia = false;
    for (let index = scanStart; index < activityStream.length; index++) {
      const item = activityStream[index];
      if (item.type !== 'tool') continue;
      const toolItem = item as ToolItem;
      if (toolItem.status !== 'complete') continue;

      if (toolItem.name === 'Bash' && !toolItem.isError) {
        if (!toolItem.id || processedRef.current.has(`media-${toolItem.id}`)) continue;
        processedRef.current.add(`media-${toolItem.id}`);
        sawMedia = extractOrionActionFromBash(toolItem.result)?.action === 'media' || sawMedia;
        continue;
      }
      if (toolItem.isError) {
        if (toolItem.id) useCanvasStore.getState().abortStreamingHtml(toolItem.id);
        continue;
      }
      if (!toolItem.name.startsWith(CANVAS_TOOL_PREFIX)) continue;
      if (!toolItem.id || processedRef.current.has(toolItem.id)) continue;
      processedRef.current.add(toolItem.id);

      const toolName = toolItem.name.slice(CANVAS_TOOL_PREFIX.length);
      const input = (toolItem.rawInput as Record<string, unknown>) ?? {};
      if (toolName === 'canvas') {
        switch (input.action) {
          case 'html':
            openHtml(toolItem, input);
            break;
          case 'open_file':
            openFile(input);
            break;
          case 'close':
            useCanvasStore.getState().closeFile();
            break;
          case 'save_artifact':
            saveHtmlArtifact(input, conversationId ?? undefined);
            break;
          case 'load_artifact':
            loadHtmlArtifact(input);
            break;
        }
        continue;
      }

      // Non-`canvas` tools: the live `sheet_operation` tool, plus pre-unification
      // names from older sessions (html_artifact, open_file, close_canvas, set_content).
      switch (toolName) {
        case 'html_artifact':
          openHtml(toolItem, input);
          break;
        case 'open_file':
          openFile(input);
          break;
        case 'close_canvas':
          useCanvasStore.getState().closeFile();
          break;
        case 'set_content':
          setEditorContent(input);
          break;
        case 'sheet_operation':
          handleSheetOperation(input);
          break;
      }
    }

    if (sawMedia) {
      const completed = activityStream
        .slice(scanStart)
        .filter((item): item is ToolItem => item.type === 'tool' && item.status === 'complete');
      displayLatestMediaBatch(completed);
    }

    let nextStart = scanStart;
    while (nextStart < activityStream.length) {
      const item = activityStream[nextStart];
      if (item.type === 'tool' && !TERMINAL_TOOL_STATUSES.has(item.status)) break;
      nextStart++;
    }
    scanStartRef.current = nextStart;
  }, [activityStream]);
}
