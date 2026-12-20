'use client';

/**
 * KeyboardShortcutProvider
 * Story 1.15: Global Keyboard Shortcuts
 *
 * Provider component that registers all global keyboard shortcuts and provides
 * context for child components to control modals/palettes.
 *
 * Shortcuts registered:
 * - Cmd+[       : Toggle sidebar (AC#2)
 * - Cmd+]       : Toggle canvas panel
 * - Cmd+N       : New chat
 * - Cmd+K       : Toggle command palette (AC#3)
 * - Cmd+,       : Open settings
 * - Cmd+Shift+B : Report a bug
 * - Cmd+Shift+C : Toggle canvas element-pick mode (IMPL-025)
 * - Cmd+`       : Toggle terminal
 * - Esc         : Close modals/canvas (AC#5)
 *
 * All modifier-based shortcuts have allowInInput: true so they work while typing.
 */

import { createContext, useContext, useState, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { useKeyboardShortcuts, type ShortcutConfig } from '@/hooks/useKeyboardShortcuts';
import { useLayoutStore } from '@/stores/layoutStore';
import { useCanvasStore } from '@/stores/canvasStore';
import { BugReportModal } from '@/components/modals/BugReportModal';

/**
 * Context value for keyboard shortcuts
 */
export interface KeyboardShortcutContextValue {
  /** Opens the command palette */
  openCommandPalette: () => void;
  /** Closes the command palette */
  closeCommandPalette: () => void;
  /** Whether the command palette is currently open */
  isCommandPaletteOpen: boolean;
  /** Opens the bug report modal */
  openBugReport: () => void;
  /** Closes the bug report modal */
  closeBugReport: () => void;
  /** Whether the bug report modal is currently open */
  isBugReportOpen: boolean;
}

const KeyboardShortcutContext = createContext<KeyboardShortcutContextValue | null>(null);

/**
 * Hook to access keyboard shortcut context
 * Must be used within KeyboardShortcutProvider
 */
export function useKeyboardShortcutContext() {
  const context = useContext(KeyboardShortcutContext);
  if (!context) {
    throw new Error('useKeyboardShortcutContext must be used within KeyboardShortcutProvider');
  }
  return context;
}

export interface KeyboardShortcutProviderProps {
  children: React.ReactNode;
}

/**
 * Provider component for global keyboard shortcuts
 *
 * Registers all shortcuts on mount and provides context for controlling
 * modals and palettes opened by shortcuts.
 */
export function KeyboardShortcutProvider({ children }: KeyboardShortcutProviderProps) {
  const router = useRouter();
  const [isCommandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [isBugReportOpen, setBugReportOpen] = useState(false);

  // Layout store for sidebar toggle
  const toggleSidebar = useLayoutStore((state) => state.toggleSidebar);

  // Canvas store for Esc to close canvas
  const closeCanvas = useCanvasStore((state) => state.closeCanvas);
  const isCanvasOpen = useCanvasStore((state) => state.isCanvasOpen);

  // Context actions
  const openCommandPalette = useCallback(() => setCommandPaletteOpen(true), []);
  const closeCommandPalette = useCallback(() => setCommandPaletteOpen(false), []);
  const openBugReport = useCallback(() => setBugReportOpen(true), []);
  const closeBugReport = useCallback(() => setBugReportOpen(false), []);

  // Build shortcuts array
  // Note: These are defined inside the component to access state setters
  const shortcuts: ShortcutConfig[] = [
    // AC#2: Cmd+[ toggles sidebar collapse/expand
    {
      key: '[',
      modifiers: { meta: true },
      action: toggleSidebar,
      description: 'Toggle sidebar',
      category: 'navigation',
      allowInInput: true,
    },
    // Cmd+N creates new chat (dispatches event handled by AppShell)
    {
      key: 'n',
      modifiers: { meta: true },
      action: () => window.dispatchEvent(new CustomEvent('orion:new-session')),
      description: 'New chat',
      category: 'chat',
      allowInInput: true,
    },
    // AC#3: Cmd+K opens command palette placeholder
    {
      key: 'k',
      modifiers: { meta: true },
      action: () => setCommandPaletteOpen((prev) => !prev),
      description: 'Command palette',
      category: 'global',
      allowInInput: true,
    },
    // Cmd+, opens settings (per Story 7.2/PRD)
    {
      key: ',',
      modifiers: { meta: true },
      action: () => router.push('/settings'),
      description: 'Open Settings',
      category: 'navigation',
      allowInInput: true,
    },
    // Cmd+Shift+B opens bug report (B for Bug)
    {
      key: 'b',
      modifiers: { meta: true, shift: true },
      action: openBugReport,
      description: 'Report a Bug',
      category: 'global',
      allowInInput: true,
    },
    // Cmd+Shift+C toggles canvas element-pick mode (IMPL-025, browser-devtools
    // standard "inspect element" chord). Toggles the same canvasStore action the
    // CanvasToolbar pick button uses; HtmlPreview pushes the flag into the iframe.
    {
      key: 'c',
      modifiers: { meta: true, shift: true },
      action: () => useCanvasStore.getState().togglePickMode(),
      description: 'Pick canvas element',
      category: 'navigation',
      allowInInput: true,
    },
    // Cmd+Shift+M — Toggle Command Center shortcut removed per
    // WFS-ui-revert-2026-04-23 PLAN-04. Surface is gated off; shortcut
    // would dead-end. Re-enable when replacement UI lands.
    // Cmd+] toggles canvas panel
    {
      key: ']',
      modifiers: { meta: true },
      action: () => useCanvasStore.getState().toggleCanvas(),
      description: 'Toggle canvas',
      category: 'navigation',
      allowInInput: true,
    },
    // Cmd+` toggles terminal overlay
    {
      key: '`',
      modifiers: { meta: true },
      action: () => useLayoutStore.getState().toggleTerminal(),
      description: 'Toggle terminal',
      category: 'global',
      allowInInput: true,
    },
    // AC#5: Esc closes canvas/modal/palette/terminal (priority order)
    {
      key: 'Escape',
      modifiers: {},
      action: () => {
        // Priority: command palette > bug report > terminal > canvas
        if (isCommandPaletteOpen) {
          setCommandPaletteOpen(false);
        } else if (isBugReportOpen) {
          setBugReportOpen(false);
        } else if (useLayoutStore.getState().isTerminalOpen) {
          useLayoutStore.getState().closeTerminal();
        } else if (isCanvasOpen) {
          closeCanvas();
        }
      },
      description: 'Close / Dismiss',
      category: 'global',
      // AC#8: Esc should work even in inputs
      allowInInput: true,
    },
  ];

  // Register all shortcuts
  useKeyboardShortcuts(shortcuts);

  const contextValue: KeyboardShortcutContextValue = {
    openCommandPalette,
    closeCommandPalette,
    isCommandPaletteOpen,
    openBugReport,
    closeBugReport,
    isBugReportOpen,
  };

  return (
    <KeyboardShortcutContext.Provider value={contextValue}>
      {children}
      <BugReportModal open={isBugReportOpen} onOpenChange={setBugReportOpen} />
    </KeyboardShortcutContext.Provider>
  );
}
