// src/types/window.d.ts
// Augment Window interface with dev-only globals used for E2E testing

interface OrionDevGlobals {
  __CANVAS_STORE__?: typeof import('@/stores/canvasStore').useCanvasStore
  __SESSION_STORE__?: typeof import('@/stores/sessionStore').useSessionStore
  __THEME_STORE__?: typeof import('@/stores/themeStore').useThemeStore
  __LAYOUT_STORE__?: typeof import('@/stores/layoutStore').useLayoutStore
  __ENV__?: Record<string, string>
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  interface Window extends OrionDevGlobals {}

  // Vite HMR type augmentation
  interface ImportMeta {
    hot?: {
      dispose: (cb: () => void) => void
      accept: () => void
    }
  }
}

export {}
