/**
 * Vitest Test Setup
 *
 * This file configures the testing environment for React component tests.
 * Story 1.11: Added matchMedia mock for responsive breakpoint hooks
 */

import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, beforeAll, vi } from 'vitest';
import Module from 'node:module';
import nodePath from 'node:path';

// =============================================================================
// Browser API polyfills (jsdom gaps)
//
// jsdom doesn't implement ResizeObserver, IntersectionObserver, or several
// other browser APIs that charting/layout libraries depend on.
// =============================================================================
// ProseMirror/Tiptap layout API polyfills (getClientRects, getBoundingClientRect)
// ProseMirror calls getClientRects() when scrolling to selection after typing.
// JSDOM doesn't implement these layout APIs, causing "target.getClientRects is not a function".
const emptyDOMRect = {
  top: 0,
  left: 0,
  right: 0,
  bottom: 0,
  width: 0,
  height: 0,
  x: 0,
  y: 0,
  toJSON: () => ({}),
};
const emptyDOMRectList = Object.assign([], { item: () => null });

// Guard: DOM globals are absent for tests running in node environment
// (@vitest-environment node — e.g., sidecar specs that mock node:sqlite).
if (typeof Range !== 'undefined') {
  if (!Range.prototype.getClientRects) {
    Range.prototype.getClientRects = () => emptyDOMRectList as unknown as DOMRectList;
  }
  if (!Range.prototype.getBoundingClientRect) {
    Range.prototype.getBoundingClientRect = () => emptyDOMRect as DOMRect;
  }
}
if (typeof Element !== 'undefined' && !Element.prototype.getClientRects) {
  Element.prototype.getClientRects = () => emptyDOMRectList as unknown as DOMRectList;
}
if (typeof document !== 'undefined') {
  if (!document.elementFromPoint) {
    document.elementFromPoint = () => null;
  }
  if (!document.caretPositionFromPoint) {
    document.caretPositionFromPoint = () => null;
  }
}

if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof globalThis.ResizeObserver;
}

// =============================================================================
// localStorage polyfill (MUST run before any Zustand persist store is created)
//
// Node 25+ exposes a native globalThis.localStorage when --localstorage-file
// is passed, but vitest passes it without a valid path, leaving setItem/getItem
// as undefined.  Zustand persist captures a reference to localStorage at store-
// creation time (module import), so the mock MUST be in place before any import
// of a persist-wrapped store.
// =============================================================================
const _localStorageStore: Record<string, string> = {};
const localStorageMock = {
  getItem: (key: string) => _localStorageStore[key] ?? null,
  setItem: (key: string, value: string) => {
    _localStorageStore[key] = value;
  },
  removeItem: (key: string) => {
    delete _localStorageStore[key];
  },
  clear: () => {
    Object.keys(_localStorageStore).forEach((k) => delete _localStorageStore[k]);
  },
  get length() {
    return Object.keys(_localStorageStore).length;
  },
  key: (index: number) => Object.keys(_localStorageStore)[index] ?? null,
};
Object.defineProperty(globalThis, 'localStorage', {
  writable: true,
  configurable: true,
  value: localStorageMock,
});
if (typeof window !== 'undefined') {
  Object.defineProperty(window, 'localStorage', {
    writable: true,
    configurable: true,
    value: localStorageMock,
  });
}

// =============================================================================
// Global Tauri API Mocks (crash prevention for non-Tauri test environment)
//
// The Tauri runtime is not available in Vitest. Without these mocks, any
// component that transitively imports @tauri-apps/* crashes with:
//   "Cannot read properties of undefined (reading 'invoke')"
// Individual test files can still override with their own vi.mock() calls.
// =============================================================================

// Command-aware invoke defaults: returns safe types to prevent runtime crashes.
// Commands that return arrays get [] (not null) to avoid "is not iterable" and
// "Cannot read properties of null (reading 'length')" errors.
const INVOKE_ARRAY_COMMANDS = new Set([
  // Slash commands (Cluster 1: allCommands is not iterable)
  'get_enabled_commands',
  'get_all_commands',
  'upsert_commands',
  // Sessions (Cluster 3: Cannot read properties of null)
  'get_project_session_counts',
  'get_sessions_by_project',
  'get_recent_sessions',
  // Preferences
  'get_all_preferences',
  // Folder permissions
  'get_folder_permissions',
  // Connected services
  'get_toolkit_connections',
  'list_connected_accounts',
  // PARA
  'para_search',
]);

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi
    .fn()
    .mockImplementation((cmd: string) =>
      Promise.resolve(INVOKE_ARRAY_COMMANDS.has(cmd) ? [] : null),
    ),
  convertFileSrc: vi.fn((path: string) => `asset://localhost/${path}`),
  transformCallback: vi.fn(),
  isTauri: vi.fn(() => false),
  addPluginListener: vi.fn().mockResolvedValue({ unregister: vi.fn() }),
  checkPermissions: vi.fn().mockResolvedValue('granted'),
  requestPermissions: vi.fn().mockResolvedValue('granted'),
}));

vi.mock('@tauri-apps/plugin-fs', () => ({
  readTextFile: vi.fn().mockResolvedValue(''),
  writeTextFile: vi.fn().mockResolvedValue(undefined),
  readFile: vi.fn().mockResolvedValue(new Uint8Array()),
  writeFile: vi.fn().mockResolvedValue(undefined),
  exists: vi.fn().mockResolvedValue(false),
  readDir: vi.fn().mockResolvedValue([]),
  mkdir: vi.fn().mockResolvedValue(undefined),
  remove: vi.fn().mockResolvedValue(undefined),
  rename: vi.fn().mockResolvedValue(undefined),
  copyFile: vi.fn().mockResolvedValue(undefined),
  stat: vi.fn().mockResolvedValue({ size: 0, isFile: true, isDirectory: false }),
  lstat: vi.fn().mockResolvedValue({ size: 0, isFile: true, isDirectory: false }),
  truncate: vi.fn().mockResolvedValue(undefined),
  create: vi.fn().mockResolvedValue({ close: vi.fn(), write: vi.fn(), read: vi.fn() }),
  open: vi.fn().mockResolvedValue({ close: vi.fn(), write: vi.fn(), read: vi.fn() }),
  watch: vi.fn().mockResolvedValue(vi.fn()),
  watchImmediate: vi.fn().mockResolvedValue(vi.fn()),
  size: vi.fn().mockResolvedValue(0),
  readTextFileLines: vi.fn().mockResolvedValue({ next: vi.fn().mockResolvedValue({ done: true }) }),
  BaseDirectory: { AppData: 0, Home: 1, Document: 2, Desktop: 3, Resource: 4 },
  SeekMode: { Start: 0, Current: 1, End: 2 },
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn().mockResolvedValue(vi.fn()),
  emit: vi.fn().mockResolvedValue(undefined),
  once: vi.fn().mockResolvedValue(vi.fn()),
  TauriEvent: {
    WINDOW_RESIZED: 'tauri://resize',
    WINDOW_MOVED: 'tauri://move',
    WINDOW_CLOSE_REQUESTED: 'tauri://close-requested',
    WINDOW_FOCUS: 'tauri://focus',
    WINDOW_BLUR: 'tauri://blur',
  },
}));

vi.mock('@tauri-apps/plugin-opener', () => ({
  openUrl: vi.fn().mockResolvedValue(undefined),
  openPath: vi.fn().mockResolvedValue(undefined),
  revealItemInDir: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@tauri-apps/api/path', () => ({
  homeDir: vi.fn().mockResolvedValue('/mock/home'),
  appDataDir: vi.fn().mockResolvedValue('/mock/app-data'),
  appLocalDataDir: vi.fn().mockResolvedValue('/mock/app-local-data'),
  appConfigDir: vi.fn().mockResolvedValue('/mock/app-config'),
  resolveResource: vi.fn().mockResolvedValue('/mock/resource'),
  join: vi.fn(async (...parts: string[]) => parts.join('/')),
  resolve: vi.fn(async (...parts: string[]) => parts.join('/')),
  basename: vi.fn(async (path: string) => path.split('/').pop() || ''),
  dirname: vi.fn(async (path: string) => path.split('/').slice(0, -1).join('/')),
  extname: vi.fn(async (path: string) => {
    const parts = path.split('.');
    return parts.length > 1 ? `.${parts.pop()}` : '';
  }),
  BaseDirectory: { AppData: 0, Home: 1, Document: 2, Desktop: 3, Resource: 4 },
}));

// =============================================================================
// react-tweet stub
//
// react-tweet ships pre-built .module.css files that vitest's transform pipeline
// can't resolve. Any test that transitively imports it (via the canvas widget
// registry's social-components.tsx → ChatColumn → AgentMessage chain) fails to
// LOAD before any assertion runs. We stub the components to no-op renderers so
// tests that don't care about tweet rendering can execute. Tests that DO need
// tweet behavior should override this with their own vi.mock() at the top of
// the file.
// =============================================================================
vi.mock('react-tweet', () => ({
  Tweet: ({ id }: { id?: string }) => null,
  EmbeddedTweet: ({ tweet }: { tweet?: unknown }) => null,
  TweetSkeleton: () => null,
  TweetNotFound: () => null,
}));

// =============================================================================
// @earendil-works/pi-tui stub
//
// Cron tests transitively import @earendil-works/pi-coding-agent, which imports
// @earendil-works/pi-tui/dist/stdin-buffer.js. That module does
// `class StdinBuffer extends EventEmitter` against Node's built-in `events`
// module. Under Vite's TS transform on Ubuntu CI, the EventEmitter import
// resolves to `undefined`, producing
// "TypeError: Class extends value undefined is not a constructor or null"
// at module LOAD time - before any cron assertion runs. Locally on macOS the
// import resolves correctly, masking the failure.
//
// Cron tests don't exercise any TUI behavior (pi-tui is a headless-irrelevant
// dependency dragged in transitively for stdin/keyboard handling). We stub the
// entire pi-tui surface here: StdinBuffer extends a real EventEmitter so any
// .on/.emit calls work, and the remaining top-level exports are no-op class
// shells / function stubs. Export list mirrors
// src-tauri/sidecar/node_modules/@earendil-works/pi-tui/dist/index.js - keep in
// sync if pi-tui adds top-level exports.
// =============================================================================
const { piTuiStubFactory } = vi.hoisted(() => {
  const factory = async () => {
    const { EventEmitter } = await import('events');
    class StdinBuffer extends EventEmitter {
      process() {}
      reset() {}
      start() {}
      stop() {}
      clearTimeout() {}
    }
    // Generic no-op class shell for component/manager exports.
    class TuiStub extends EventEmitter {}
    const noop = () => undefined;
    return {
      StdinBuffer,
      EventEmitter,
      // Components
      Box: TuiStub,
      CancellableLoader: TuiStub,
      Editor: TuiStub,
      Image: TuiStub,
      Input: TuiStub,
      Loader: TuiStub,
      Markdown: TuiStub,
      SelectList: TuiStub,
      SettingsList: TuiStub,
      Spacer: TuiStub,
      Text: TuiStub,
      TruncatedText: TuiStub,
      // TUI core
      TUI: TuiStub,
      Container: TuiStub,
      ProcessTerminal: TuiStub,
      isFocusable: () => false,
      CURSOR_MARKER: '',
      // Autocomplete
      CombinedAutocompleteProvider: TuiStub,
      // Fuzzy
      fuzzyFilter: (items: unknown[]) => items,
      fuzzyMatch: () => null,
      // Keybindings
      getKeybindings: () => ({}),
      setKeybindings: noop,
      KeybindingsManager: TuiStub,
      TUI_KEYBINDINGS: {},
      // Keys
      decodeKittyPrintable: noop,
      isKeyRelease: () => false,
      isKeyRepeat: () => false,
      isKittyProtocolActive: () => false,
      Key: {},
      matchesKey: () => false,
      parseKey: () => null,
      setKittyProtocolActive: noop,
      // Terminal image
      allocateImageId: () => 0,
      calculateImageRows: () => 0,
      deleteAllKittyImages: noop,
      deleteKittyImage: noop,
      detectCapabilities: () => ({}),
      encodeITerm2: () => '',
      encodeKitty: () => '',
      getCapabilities: () => ({}),
      getCellDimensions: () => ({ width: 0, height: 0 }),
      getGifDimensions: () => ({ width: 0, height: 0 }),
      getImageDimensions: () => ({ width: 0, height: 0 }),
      getJpegDimensions: () => ({ width: 0, height: 0 }),
      getPngDimensions: () => ({ width: 0, height: 0 }),
      getWebpDimensions: () => ({ width: 0, height: 0 }),
      imageFallback: () => '',
      renderImage: () => '',
      resetCapabilitiesCache: noop,
      setCellDimensions: noop,
      // Utils
      truncateToWidth: (s: string) => s,
      visibleWidth: (s: string) => (typeof s === 'string' ? s.length : 0),
      wrapTextWithAnsi: (s: string) => s,
    };
  };
  return { piTuiStubFactory: factory };
});
// pi-tui is NOT installed at the repo-root node_modules - it only exists under
// src-tauri/sidecar/node_modules. @earendil-works/pi-coding-agent (dragged in
// transitively by the cron Pi path) imports it via the bare specifier, which
// can resolve to either the sidecar copy or pi-coding-agent's nested copy.
// Vitest matches vi.mock() by resolved module id, so register the stub under
// the bare specifier plus both resolved package locations.
vi.mock('@earendil-works/pi-tui', piTuiStubFactory);
vi.mock('../src-tauri/sidecar/node_modules/@earendil-works/pi-tui/dist/index.js', piTuiStubFactory);
vi.mock(
  '../src-tauri/sidecar/node_modules/@earendil-works/pi-coding-agent/node_modules/@earendil-works/pi-tui/dist/index.js',
  piTuiStubFactory,
);

// =============================================================================
// Global Auto-Mocks (safe defaults for transitive imports)
//
// These prevent "No X export is defined" crashes when a test mocks a module
// but omits exports that OTHER modules in the component tree need.
// Individual test files can still override with their own vi.mock() calls.
// =============================================================================

// Global mock: StreamingProvider — prevents "useStreamingContext must be used
// within <StreamingProvider>" errors when tests render AppShell or components
// that transitively need the streaming machine.
vi.mock('@/components/providers/StreamingProvider', () => ({
  StreamingProvider: ({ children }: { children: unknown }) => children,
  useStreamingContext: () => ({
    stateValue: 'idle',
    messages: [],
    isStreaming: false,
    isSending: false,
    error: null,
    toolUses: [],
    session: null,
    isSessionReady: false,
    saveError: null,
    clearSaveError: vi.fn(),
    currentThinking: '',
    retryAttempt: 0,
    send: vi.fn(),
    cancel: vi.fn(),
    retry: vi.fn(),
    reset: vi.fn(),
    loadMessages: vi.fn(),
    pendingPermissions: [],
    respondToPermission: vi.fn(),
    activityStream: [],
    subAgents: [],
    lastAgentId: null,
    streamingOutputTokens: 0,
    contextInputTokens: 0,
    contextTokenBreakdown: null,
    activeQuestion: null,
    respondToQuestion: vi.fn(),
    pendingMessages: [],
    queueSize: 0,
    isQueueFull: false,
    queueOverflow: false,
    clearQueue: vi.fn(),
    removeFromQueue: vi.fn(),
    queuePreservedOnError: false,
    lastCompactBoundary: null,
    lastTraceId: null,
    setPendingClear: vi.fn(),
    pendingClearCommand: false,
  }),
}));

// Global mock: @/lib/path-service — prevents 72+ ORION_ROOT missing errors
vi.mock('@/lib/path-service', () => ({
  // Constants (re-exported from @/lib/para/paths)
  ORION_ROOT: 'Orion',
  PROJECTS_DIR: 'Projects',
  AREAS_DIR: 'Areas',
  RESOURCES_DIR: 'Resources',
  ARCHIVE_DIR: 'Archive',
  INBOX_DIR: 'Inbox',
  ORION_SYSTEM_DIR: '.orion',
  // Well-known file names
  META_YAML: '_meta.yaml',
  CLAUDE_MD: 'CLAUDE.md',
  CONFIG_YAML: 'config.yaml',
  // Functions
  buildOrionPath: vi.fn((...segs: string[]) => `Orion/${segs.join('/')}`),
  initPathService: vi.fn().mockResolvedValue(undefined),
  isPathServiceReady: vi.fn(() => true),
  getHomeDir: vi.fn(() => '/mock/home'),
  getOrionRoot: vi.fn(() => '/mock/home/Orion'),
  getProjectsDir: vi.fn(() => '/mock/home/Orion/Projects'),
  getAreasDir: vi.fn(() => '/mock/home/Orion/Areas'),
  getResourcesDir: vi.fn(() => '/mock/home/Orion/Resources'),
  getArchiveDir: vi.fn(() => '/mock/home/Orion/Archive'),
  getInboxDir: vi.fn(() => '/mock/home/Orion/Inbox'),
  resolve: vi.fn((...segments: string[]) => `/mock/home/Orion/${segments.join('/')}`),
  resolveTilde: vi.fn((p: string) => (p.startsWith('~/') ? `/mock/home/${p.slice(2)}` : p)),
  isAbsolutePath: vi.fn((p: string) => {
    if (!p) return false;
    if (p.startsWith('/')) return true;
    return /^[A-Za-z]:[\\/]/.test(p);
  }),
  resolveVaultPath: vi.fn((p: string) => {
    if (!p) return p;
    if (p.startsWith('/')) return p;
    if (/^[A-Za-z]:[\\/]/.test(p)) return p;
    return `/mock/home/Orion/${p}`;
  }),
  setVaultRoot: vi.fn(),
  isVaultActive: vi.fn(() => true),
  clearVaultRoot: vi.fn(),
  _resetPathService: vi.fn(),
  _setHomeDir: vi.fn(),
}));

// Global mock: @/db — prevents 42+ missing `db` export errors
vi.mock('@/db', () => {
  const mockDb = {
    init: vi.fn().mockResolvedValue(undefined),
    execute: vi.fn().mockResolvedValue(undefined),
    select: vi.fn().mockResolvedValue([]),
    close: vi.fn().mockResolvedValue(undefined),
    getState: vi.fn(() => 'connected'),
    getConfig: vi.fn(() => null),
    healthCheck: vi.fn().mockResolvedValue({
      initialized: true,
      journalMode: 'wal',
      foreignKeysEnabled: true,
      dbPath: ':memory:',
      dbSizeBytes: 0,
    }),
  };
  return {
    // Client singleton
    db: mockDb,
    OrionDatabase: vi.fn(() => mockDb),
    // Connection utilities
    getDatabase: vi.fn().mockResolvedValue({
      execute: vi.fn().mockResolvedValue(undefined),
      select: vi.fn().mockResolvedValue([]),
    }),
    resetDatabase: vi.fn(),
    setDatabase: vi.fn(),
    // Initialization
    initializeDatabase: vi.fn().mockResolvedValue({
      walEnabled: true,
      foreignKeysEnabled: true,
      journalMode: 'wal',
      tablesCreated: ['conversations', 'messages', 'session_index'],
    }),
    initializeDatabaseWithConnection: vi.fn().mockResolvedValue({
      walEnabled: true,
      foreignKeysEnabled: true,
      journalMode: 'wal',
      tablesCreated: ['conversations', 'messages', 'session_index'],
    }),
    verifyConfig: vi.fn(() => ({ valid: true, errors: [] })),
    // Schema table references (drizzle table objects — return empty objects)
    conversations: {},
    messages: {},
    sessionIndex: {},
    paraProjects: {},
    paraAreas: {},
    paraContacts: {},
    paraInboxItems: {},
    paraResources: {},
    toolPermissionMemory: {},
    mcpServerPermissions: {},
    slashCommands: {},
    userPreferences: {},
    folderPermissions: {},
    cronJobs: {},
    cronRuns: {},
    canvasState: {},
    paraTasks: {},
    serviceCatalog: {},
    connectionCache: {},
    accountCache: {},
    // Schema utilities
    generateId: vi.fn((prefix: string) => `${prefix}_mock_${Date.now()}`),
    validateId: vi.fn(() => true),
    getIdPrefix: vi.fn((id: string) => id.split('_')[0]),
    ID_PREFIXES: {},
    PREFERENCE_KEYS: {},
    FILE_TOOLS: [],
    // Serialization helpers
    serializeToolCalls: vi.fn(() => '[]'),
    deserializeToolCalls: vi.fn(() => []),
    serializeToolResults: vi.fn(() => '[]'),
    deserializeToolResults: vi.fn(() => []),
  };
});

// Global mock: @/lib/ipc/conversation — prevents 24+ missing onCompactBoundary errors
vi.mock('@/lib/ipc/conversation', () => ({
  saveConversationTurn: vi.fn().mockResolvedValue(undefined),
  getOrCreateConversation: vi.fn().mockResolvedValue('conv_mock_global'),
  isTauriEnvironment: vi.fn(() => false),
  formatTimestamp: vi.fn((ts: number) => new Date(ts).toISOString()),
  getTodaysDailySession: vi.fn().mockResolvedValue(null),
  createSession: vi.fn().mockResolvedValue({ sessionId: 'ses_mock', conversationId: 'conv_mock' }),
  // Spec 9 cleanup: updateSdkSessionId / clearSdkSessionId are intentionally
  // ABSENT — the module no longer exports them (nothing updates sdk_session_id;
  // switches go through switchConversationProject). A test that still needs them
  // is testing a removed write path.
  //
  // Task 8D surface: applyPendingProjectAssignment (tauri-event-handlers)
  // dynamically imports BOTH of these, so the global mock must carry them or any
  // test reaching a deferred project switch throws "No export is defined".
  switchConversationProject: vi.fn().mockResolvedValue(undefined),
  ProjectSwitchError: class ProjectSwitchError extends Error {
    retryable = false
  },
  // #613: both resolve the PERSISTED identity, or null when no stamp landed.
  maybeStampRuntimeIdentityFromComplete: vi.fn().mockResolvedValue(null),
  updateRuntimeIdentity: vi.fn().mockResolvedValue(null),
  updateConversationTitle: vi.fn().mockResolvedValue(undefined),
  onCompactBoundary: vi.fn().mockResolvedValue(() => {}),
  updateConversationProjectId: vi.fn().mockResolvedValue(undefined),
  renameSession: vi.fn().mockResolvedValue(undefined),
  deleteSession: vi.fn().mockResolvedValue(undefined),
}));

// =============================================================================

// Patch require() to resolve @/ path aliases through vitest's module system
// Vitest transforms ESM `import` with Vite aliases but not CJS `require()`.
// We cache pre-imported modules and return them from require() calls.
const aliasRequireCache = new Map<string, unknown>();

const originalLoad = (Module as unknown as { _load: Function })._load;
(Module as unknown as { _load: Function })._load = function (
  request: string,
  parent: unknown,
  isMain: boolean,
) {
  if (request.startsWith('@/') && aliasRequireCache.has(request)) {
    return aliasRequireCache.get(request);
  }
  return originalLoad.call(this, request, parent, isMain);
};

// Pre-load modules that tests require() with @/ aliases.
// These must be imported via ESM to get vitest's mock resolution.
// The beforeAll ensures they're cached before any test runs.
beforeAll(async () => {
  // Dynamically discover and cache @/ modules that may be required.
  // Each import is race-guarded to prevent blocking the entire test suite
  // if module resolution is slow.
  const safeImport = async (specifier: string): Promise<void> => {
    try {
      const mod = await Promise.race([
        import(/* @vite-ignore */ specifier),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
      ]);
      aliasRequireCache.set(specifier, mod);
    } catch {
      // Module may not exist or timed out — ignore
    }
  };

  await Promise.all([
    safeImport('@/components/canvas/editors/HtmlPreview'),
    safeImport('@/lib/canvas/file-router'),
  ]);
}, 15000);

// Polyfill DragEvent for jsdom (jsdom does not implement DragEvent)
// This enables testing-library's fireEvent.dragOver/drop/etc. to properly
// propagate init properties (e.g., preventDefault spy, dataTransfer) onto the event.
if (typeof globalThis.DragEvent === 'undefined') {
  class DragEventPolyfill extends Event {
    public dataTransfer: DataTransfer | null;

    constructor(
      type: string,
      init?: EventInit & { dataTransfer?: DataTransfer | null; [key: string]: unknown },
    ) {
      super(type, init);
      this.dataTransfer = init?.dataTransfer ?? null;
      // Apply any extra init properties (e.g., preventDefault spy) as own properties
      if (init) {
        for (const key of Object.keys(init)) {
          if (
            key !== 'bubbles' &&
            key !== 'cancelable' &&
            key !== 'composed' &&
            key !== 'dataTransfer'
          ) {
            Object.defineProperty(this, key, {
              value: (init as Record<string, unknown>)[key],
              writable: true,
              configurable: true,
            });
          }
        }
      }
    }
  }
  (globalThis as unknown as Record<string, unknown>).DragEvent = DragEventPolyfill;
  // Guard window access for tests running in node environment (@vitest-environment node)
  if (typeof window !== 'undefined') {
    (window as unknown as Record<string, unknown>).DragEvent = DragEventPolyfill;
  }
}

// Mock window.matchMedia for responsive hooks
// Default: desktop breakpoint (>=1280px) - sidebar expanded, canvas in-flow
// Guard: skip when running in node environment (e.g., pdf-export tests)
if (typeof window !== 'undefined') {
  beforeAll(() => {
    // Setup matchMedia mock
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false, // Default to desktop (not laptop/tablet/mobile)
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
  });
}

// Cleanup after each test
afterEach(async () => {
  cleanup();

  // Clear para-triage module state between tests
  // This prevents state leakage when tests use the same mock data
  try {
    const { _clearPendingWrites } = await import('@/lib/para/skills/para-triage');
    _clearPendingWrites();
  } catch {
    // Module may not be loaded in all tests - ignore
  }
});
