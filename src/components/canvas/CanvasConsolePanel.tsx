/**
 * CanvasConsolePanel — DevTools console relay viewer (IMPL-024).
 *
 * Renders the `console.*` output and uncaught errors forwarded from
 * agent-generated canvas iframes. The producer is the console-override script in
 * `html-artifact-template.ts`; the transport is `window.orion.events.emit(
 * 'console', entry)` → the IMPL-019b parent-endpoint `events.emit` handler →
 * `canvasStore.appendConsoleEntry` (wired in HtmlPreview's buildBridgeDeps). This
 * panel is the CONSUMER UI: it subscribes to `canvasStore.consoleBuffer` and
 * renders each entry with a level color, a timestamp, and an expandable stack.
 *
 * Dev-only: the panel mounts nothing in production builds and is toggled with
 * Cmd+Shift+J (the standard DevTools console shortcut). When an agent canvas
 * script throws, its stack shows here so debugging takes seconds.
 *
 * STYLE CONTRACT (docs/design/reference/orion-design-tokens.md +
 * orion-component-standards.md): orion-* tokens only (no raw Tailwind colors),
 * border-radius is globally 0 (no rounded-*), no dark: variants, no italics,
 * timestamps in Inter. Buttons use the <Button> design-system component.
 */

"use client";

import { useCallback, useMemo, useState } from "react";
import { Terminal, Trash2, X, ChevronRight, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui";
import { cn } from "@/lib/utils";
import { useCanvasStore, type ConsoleEntry } from "@/stores/canvasStore";
import {
  useKeyboardShortcuts,
  type ShortcutConfig,
} from "@/hooks/useKeyboardShortcuts";

/**
 * Whether the panel may mount. It is a DEV-ONLY tool: stripped entirely from
 * production builds. `!== 'production'` (rather than `=== 'development'`) so the
 * panel is also mountable under the test runner (NODE_ENV='test').
 */
const PANEL_ENABLED = process.env.NODE_ENV !== "production";

/**
 * Level → Orion token mapping for the relay's 12 console levels + error hooks.
 * Background = token at /10–/20 opacity; text = full strength (the canonical
 * status pattern). Errors/warnings get their semantic token; everything else
 * is muted foreground so genuine problems stand out.
 */
const LEVEL_STYLES: Record<
  ConsoleEntry["level"],
  { text: string; label: string }
> = {
  log: { text: "text-orion-fg-muted", label: "log" },
  info: { text: "text-orion-fg-muted", label: "info" },
  debug: { text: "text-orion-fg-subtle", label: "debug" },
  dir: { text: "text-orion-fg-muted", label: "dir" },
  table: { text: "text-orion-fg-muted", label: "table" },
  group: { text: "text-orion-fg-muted", label: "group" },
  groupEnd: { text: "text-orion-fg-muted", label: "groupEnd" },
  trace: { text: "text-orion-fg-muted", label: "trace" },
  time: { text: "text-orion-fg-muted", label: "time" },
  timeEnd: { text: "text-orion-fg-muted", label: "timeEnd" },
  warn: { text: "text-orion-warning", label: "warn" },
  error: { text: "text-orion-error", label: "error" },
};

/** Render a single pre-serialized console argument as a readable string. */
function formatArg(arg: unknown): string {
  if (arg === null) return "null";
  if (arg === undefined) return "undefined";
  if (typeof arg === "string") return arg;
  if (typeof arg === "number" || typeof arg === "boolean") return String(arg);
  try {
    return JSON.stringify(arg, null, 2);
  } catch {
    return String(arg);
  }
}

/** Format an epoch-ms timestamp as HH:MM:SS.mmm (Inter, no italic). */
function formatTimestamp(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number, len = 2) => String(n).padStart(len, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(
    d.getSeconds(),
  )}.${pad(d.getMilliseconds(), 3)}`;
}

/** A single relayed console row with an optional expandable stack. */
function ConsoleRow({ entry, index }: { entry: ConsoleEntry; index: number }) {
  const [expanded, setExpanded] = useState(false);
  const style = LEVEL_STYLES[entry.level] ?? LEVEL_STYLES.log;
  const hasStack = typeof entry.stack === "string" && entry.stack.length > 0;
  const message = entry.args.map(formatArg).join(" ");

  return (
    <div className="border-b border-orion-border-subtle px-3 py-1.5 font-sans text-[12px] leading-relaxed">
      <div className="flex items-start gap-2">
        {/* Expand affordance only when a stack is present */}
        {hasStack ? (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="mt-0.5 shrink-0 text-orion-fg-subtle hover:text-orion-fg-muted transition-colors"
            aria-label={expanded ? "Collapse stack" : "Expand stack"}
            aria-expanded={expanded}
          >
            {expanded ? (
              <ChevronDown className="w-3 h-3" />
            ) : (
              <ChevronRight className="w-3 h-3" />
            )}
          </button>
        ) : (
          <span className="mt-0.5 w-3 shrink-0" aria-hidden="true" />
        )}

        {/* Timestamp — Inter, no italic */}
        <span className="shrink-0 text-orion-fg-faint tabular-nums">
          {formatTimestamp(entry.ts)}
        </span>

        {/* Level badge */}
        <span
          className={cn("shrink-0 uppercase tracking-wide text-[10px] mt-0.5", style.text)}
        >
          {style.label}
        </span>

        {/* Message */}
        <span className={cn("whitespace-pre-wrap break-words", style.text)}>
          {message || " "}
        </span>
      </div>

      {hasStack && expanded ? (
        <pre
          className="mt-1 ml-5 whitespace-pre-wrap break-words border-l border-orion-border-muted pl-3 text-[11px] text-orion-fg-muted"
          data-testid={`console-stack-${index}`}
        >
          {entry.stack}
        </pre>
      ) : null}
    </div>
  );
}

export interface CanvasConsolePanelProps {
  /**
   * Force the panel open regardless of the internal toggle (used by tests so the
   * rendered list can be asserted without dispatching the keyboard shortcut).
   */
  forceOpen?: boolean;
}

/**
 * Dev-only console relay panel. Renders nothing in production. Toggled with
 * Cmd+Shift+J via the shared keyboard-shortcut hook.
 */
export function CanvasConsolePanel({ forceOpen = false }: CanvasConsolePanelProps) {
  const [open, setOpen] = useState(false);
  const consoleBuffer = useCanvasStore((s) => s.consoleBuffer);
  const clearConsoleBuffer = useCanvasStore((s) => s.clearConsoleBuffer);

  const toggle = useCallback(() => setOpen((v) => !v), []);

  // Cmd+Shift+J — standard DevTools console shortcut. Registered through the
  // shared hook (never a hand-rolled keydown listener).
  const shortcuts: ShortcutConfig[] = useMemo(
    () => [
      {
        key: "j",
        modifiers: { meta: true, shift: true },
        action: toggle,
        description: "Toggle canvas console",
        category: "global",
        allowInInput: true,
      },
    ],
    [toggle],
  );
  useKeyboardShortcuts(shortcuts);

  // Stripped from production builds entirely.
  if (!PANEL_ENABLED) return null;

  const isOpen = forceOpen || open;
  if (!isOpen) return null;

  return (
    <div
      className="flex flex-col border-t border-orion-border bg-orion-surface"
      data-testid="canvas-console-panel"
    >
      {/* Header */}
      <div className="flex items-center justify-between px-3 py-2 border-b border-orion-border shrink-0">
        <div className="flex items-center gap-2">
          <Terminal className="w-3.5 h-3.5 text-orion-gold" />
          <span className="text-[12px] font-medium text-orion-fg">Console</span>
          <span className="text-[11px] text-orion-fg-muted tabular-nums">
            {consoleBuffer.length}
          </span>
        </div>
        <div className="flex items-center gap-1">
          <Button
            size="icon"
            variant="tertiary"
            onClick={clearConsoleBuffer}
            aria-label="Clear console"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </Button>
          <Button
            size="icon"
            variant="tertiary"
            onClick={() => setOpen(false)}
            aria-label="Close console"
          >
            <X className="w-4 h-4" />
          </Button>
        </div>
      </div>

      {/* Entries */}
      <div className="flex-1 overflow-y-auto max-h-64">
        {consoleBuffer.length === 0 ? (
          <div className="px-3 py-4 text-[12px] text-orion-fg-muted">
            No console output yet. Logs from the canvas iframe appear here.
          </div>
        ) : (
          consoleBuffer.map((entry, i) => (
            <ConsoleRow key={`${entry.ts}-${i}`} entry={entry} index={i} />
          ))
        )}
      </div>
    </div>
  );
}
