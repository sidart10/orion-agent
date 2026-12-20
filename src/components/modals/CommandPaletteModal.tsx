'use client';

/**
 * CommandPaletteModal - Command Palette with Quick Prompt
 * Story 1.15: Global Keyboard Shortcuts
 * Story 1.16: Focus States
 * F-006: Quick AI Access (Option B — Command Center Enhancement)
 *
 * Cmd+K opens a command palette with:
 * - Searchable list of keyboard-accessible commands
 * - "Ask AI" fallback when input doesn't match any command
 * - Enter on "Ask AI" creates a new chat session with the prompt text
 *
 * Story 1.15:
 * AC#3: Focus moves to the palette input when opened
 * - Modal appears with input focused
 * - Press Esc or Cmd+K to close
 *
 * Story 1.16:
 * AC#5: Focus is trapped within the modal until closed (Radix handles this)
 * AC#5: Esc key closes the modal and returns focus to trigger element
 */

import { useState, useCallback, useRef, useEffect, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { useKeyboardShortcutContext } from '@/components/providers/KeyboardShortcutProvider';
import { useCommandCenterStore } from '@/stores/commandCenterStore';
import { QuickPromptInput } from '@/components/command-center/QuickPromptInput';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import {
  Command,
  X,
  MessageSquarePlus,
  PanelLeft,
  PanelRight,
  Settings,
  Bug,
  SquareTerminal,
} from 'lucide-react';
import { useLayoutStore } from '@/stores/layoutStore';
import { useCanvasStore } from '@/stores/canvasStore';

// ---------------------------------------------------------------------------
// Command definitions
// ---------------------------------------------------------------------------

interface PaletteCommand {
  id: string;
  label: string;
  description?: string;
  icon: React.ReactNode;
  action: () => void;
  /** Searchable keywords beyond the label */
  keywords?: string[];
}

function usePaletteCommands(closeModal: () => void): PaletteCommand[] {
  const router = useRouter();

  return useMemo(
    () => [
      {
        id: 'new-chat',
        label: 'New chat',
        icon: <MessageSquarePlus className="w-4 h-4" />,
        action: () => {
          window.dispatchEvent(new CustomEvent('orion:new-session'));
          closeModal();
        },
        keywords: ['session', 'conversation'],
      },
      {
        id: 'toggle-sidebar',
        label: 'Toggle sidebar',
        icon: <PanelLeft className="w-4 h-4" />,
        action: () => {
          useLayoutStore.getState().toggleSidebar();
          closeModal();
        },
        keywords: ['panel', 'navigation', 'hide', 'show'],
      },
      {
        id: 'toggle-canvas',
        label: 'Toggle canvas',
        icon: <PanelRight className="w-4 h-4" />,
        action: () => {
          useCanvasStore.getState().toggleCanvas();
          closeModal();
        },
        keywords: ['panel', 'right', 'editor'],
      },
      // Command-center toggle removed per WFS-ui-revert-2026-04-23 PLAN-04.
      // Surface is gated off in MissionControlShell; palette entry would dead-end.
      {
        id: 'settings',
        label: 'Open settings',
        icon: <Settings className="w-4 h-4" />,
        action: () => {
          router.push('/settings');
          closeModal();
        },
        keywords: ['preferences', 'config'],
      },
      {
        id: 'terminal',
        label: 'Toggle terminal',
        icon: <SquareTerminal className="w-4 h-4" />,
        action: () => {
          useLayoutStore.getState().toggleTerminal();
          closeModal();
        },
        keywords: ['console', 'shell'],
      },
      {
        id: 'bug-report',
        label: 'Report a bug',
        icon: <Bug className="w-4 h-4" />,
        action: () => {
          closeModal();
          // Small delay so palette closes first, then bug modal opens
          requestAnimationFrame(() => {
            const ctx = document.querySelector('[data-testid="app-shell"]');
            if (ctx) {
              window.dispatchEvent(new CustomEvent('orion:open-bug-report'));
            }
          });
        },
        keywords: ['issue', 'feedback', 'problem'],
      },
    ],
    [closeModal, router],
  );
}

// ---------------------------------------------------------------------------
// CommandPaletteModal
// ---------------------------------------------------------------------------

export function CommandPaletteModal() {
  const { isCommandPaletteOpen, closeCommandPalette } = useKeyboardShortcutContext();
  const clearQuickPrompt = useCommandCenterStore((s) => s.clearQuickPrompt);

  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const handleClose = useCallback(() => {
    setQuery('');
    setSelectedIndex(0);
    clearQuickPrompt();
    closeCommandPalette();
  }, [closeCommandPalette, clearQuickPrompt]);

  const commands = usePaletteCommands(handleClose);

  // Filter commands by query
  const filteredCommands = useMemo(() => {
    if (!query.trim()) return commands;
    const lower = query.toLowerCase();
    return commands.filter((cmd) => {
      if (cmd.label.toLowerCase().includes(lower)) return true;
      if (cmd.description?.toLowerCase().includes(lower)) return true;
      if (cmd.keywords?.some((kw) => kw.includes(lower))) return true;
      return false;
    });
  }, [commands, query]);

  // Show "Ask AI" when there's text and no exact command match
  const showQuickPrompt = query.trim().length > 0;

  // Total selectable items: quick prompt (if shown) + filtered commands
  const totalItems = filteredCommands.length + (showQuickPrompt ? 1 : 0);

  // Clamp selected index when items change
  useEffect(() => {
    if (selectedIndex >= totalItems) {
      setSelectedIndex(Math.max(0, totalItems - 1));
    }
  }, [totalItems, selectedIndex]);

  // Reset state when palette opens
  useEffect(() => {
    if (isCommandPaletteOpen) {
      setQuery('');
      setSelectedIndex(0);
    }
  }, [isCommandPaletteOpen]);

  // Keyboard navigation
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex((prev) => (prev + 1) % totalItems);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex((prev) => (prev - 1 + totalItems) % totalItems);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (totalItems === 0) return;

        if (showQuickPrompt && selectedIndex === 0) {
          // "Ask AI" is selected — handled by QuickPromptInput's onClick
          const askAiBtn = document.querySelector(
            '[data-testid="quick-prompt-ask-ai"]',
          ) as HTMLButtonElement;
          askAiBtn?.click();
        } else {
          // Command item
          const cmdIndex = showQuickPrompt ? selectedIndex - 1 : selectedIndex;
          filteredCommands[cmdIndex]?.action();
        }
      }
    },
    [totalItems, selectedIndex, showQuickPrompt, filteredCommands],
  );

  return (
    <Dialog
      open={isCommandPaletteOpen}
      onOpenChange={(open) => {
        if (!open) handleClose();
      }}
    >
      <DialogContent
        className="top-[15%] translate-y-0 data-[state=open]:slide-in-from-top-[12%] data-[state=closed]:slide-out-to-top-[12%] p-0 max-w-[520px]"
        data-testid="command-palette-modal"
        showCloseButton={false}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          // Use requestAnimationFrame to ensure input is mounted
          requestAnimationFrame(() => inputRef.current?.focus());
        }}
      >
        {/* Header with search input */}
        <div className="flex items-center px-4 py-3 border-b border-orion-border gap-3">
          <Command className="w-4 h-4 text-orion-fg-muted shrink-0" />
          <DialogTitle className="sr-only">Command Palette</DialogTitle>
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
            onKeyDown={handleKeyDown}
            placeholder="Ask anything..."
            className="flex-1 bg-transparent text-orion-fg placeholder:text-orion-fg-subtle text-sm focus:outline-hidden"
            data-testid="command-palette-input"
          />
          <button
            onClick={handleClose}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center text-orion-fg-muted hover:text-orion-fg transition-colors focus:outline-hidden focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orion-gold"
            aria-label="Close command palette"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Results */}
        <div className="max-h-[320px] overflow-y-auto custom-scrollbar">
          {/* Quick Prompt — "Ask AI" entry, shown at top when text is present */}
          {showQuickPrompt && (
            <QuickPromptInput
              promptText={query.trim()}
              onDismiss={handleClose}
              isSelected={selectedIndex === 0}
            />
          )}

          {/* Command items */}
          {filteredCommands.length > 0 && (
            <div>
              {showQuickPrompt && filteredCommands.length > 0 && (
                <div className="px-4 pt-2 pb-1">
                  <span className="text-2xs uppercase tracking-wider font-semibold text-orion-fg-faint">
                    Commands
                  </span>
                </div>
              )}
              {filteredCommands.map((cmd, idx) => {
                const itemIndex = showQuickPrompt ? idx + 1 : idx;
                const isActive = selectedIndex === itemIndex;
                return (
                  <button
                    key={cmd.id}
                    type="button"
                    className={[
                      'flex items-center gap-3 w-full px-4 py-2.5 text-left transition-colors duration-100',
                      'focus:outline-hidden focus-visible:ring-2 focus-visible:ring-orion-gold focus-visible:ring-offset-2 focus-visible:ring-offset-orion-surface',
                      isActive
                        ? 'bg-orion-gold/[0.08] text-orion-fg'
                        : 'text-orion-fg-muted hover:bg-orion-gold/[0.04] hover:text-orion-fg',
                    ].join(' ')}
                    onClick={cmd.action}
                    onMouseEnter={() => setSelectedIndex(itemIndex)}
                    data-testid={`command-palette-item-${cmd.id}`}
                  >
                    <span className={isActive ? 'text-orion-gold' : 'text-orion-fg-muted'}>
                      {cmd.icon}
                    </span>
                    <span className="text-sm flex-1">{cmd.label}</span>
                    {cmd.description && (
                      <span className="text-2xs text-orion-fg-subtle">{cmd.description}</span>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          {/* Empty state — only when no query and no commands (shouldn't happen) */}
          {!showQuickPrompt && filteredCommands.length === 0 && (
            <div className="p-6 text-center">
              <p className="text-xs text-orion-fg-muted">No commands found</p>
            </div>
          )}
        </div>

        {/* Footer hint */}
        <div className="flex items-center justify-between px-4 py-2 border-t border-orion-border-subtle">
          <span className="text-2xs text-orion-fg-subtle">Type to search or ask a question</span>
          <div className="flex items-center gap-2">
            <kbd className="px-1.5 py-0.5 text-2xs bg-orion-bg-tertiary border border-orion-border-subtle font-mono text-orion-fg-subtle">
              Enter
            </kbd>
            <span className="text-2xs text-orion-fg-subtle">to select</span>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
