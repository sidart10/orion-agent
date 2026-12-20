/**
 * HookWorkspace — the inline workspace for the selected hook (studio-hook-
 * workspace pattern). Hooks are READ-ONLY: registration lives in the
 * developer-shipped `prompts/settings.json` and the handler scripts ship with
 * the app, so this is a read pane — curated explanation + registration facts
 * + the actual script source (Shiki), never an editor.
 *
 * Grounded deviations from the mockup (same discipline as the Tools tab):
 *   - No telemetry (last fired / runs today / recent fires) — no data source;
 *     omitted, not faked.
 *   - No enable toggle — no per-user disable mechanism exists in the runtime.
 *   - No AI bar — dropped from all Studio workspaces (2026-06-08).
 *
 * Descriptions render through MarkdownView, source through ShikiCodeBlock,
 * per docs/design/reference/markdown-rendering.md.
 */

"use client";

import { useState } from "react";
import { Zap } from "lucide-react";
import { MarkdownView } from "@/components/markdown/MarkdownView";
import ShikiCodeBlock from "@/components/canvas/editors/ShikiCodeBlock";
import { StudioEmptyState } from "./StudioEmptyState";
import { StudioMetaStrip, MetaField } from "./StudioMetaStrip";
import { Segmented } from "./Segmented";
import type { HookWithEvent } from "@/lib/studio/hookCatalog";

type ViewMode = "read" | "source";

interface HookWorkspaceProps {
  item: HookWithEvent | null;
}

export function HookWorkspace({ item }: HookWorkspaceProps) {
  const [view, setView] = useState<ViewMode>("read");

  if (!item) {
    return (
      <div className="flex h-full min-h-0 flex-col bg-orion-bg">
        <StudioEmptyState
          icon={Zap}
          title="Select a hook"
          hint="Choose a hook on the left to see what it does, when it fires, and its source."
        />
      </div>
    );
  }

  const { hook, event, matcher } = item;

  return (
    <div className="flex h-full min-h-0 flex-col bg-orion-bg">
      {/* ── Identity + description ── */}
      <div className="px-8 pt-6">
        <div className="flex items-start justify-between gap-4">
          <h1 className="font-serif text-[26px] leading-none tracking-[-0.01em] text-orion-fg">
            {hook.name}
          </h1>
          <span className="pt-1 text-[11px] text-orion-success">Active</span>
        </div>
        <div className="mb-4 mt-2.5" style={{ maxWidth: 680 }}>
          <MarkdownView
            source={`${hook.detail ?? hook.description} Known in settings as \`${hook.slug}\`.`}
          />
        </div>
      </div>

      {/* ── Meta strip ── */}
      <StudioMetaStrip>
        <MetaField label="Event">{event.label}</MetaField>
        <MetaField label="Handler type">
          {hook.type === "command" ? "Command" : hook.type}
        </MetaField>
        <MetaField label="Matcher">
          {matcher ? matcher.split("|").join(" | ") : "(no filter)"}
        </MetaField>
        {hook.timeout != null && (
          <MetaField label="Timeout">{hook.timeout}s</MetaField>
        )}
        {hook.scriptFile && (
          <MetaField label="Script">{hook.scriptFile}</MetaField>
        )}
      </StudioMetaStrip>

      {/* ── Topbar: filename + view toggle ── */}
      <div className="flex items-center justify-between gap-3 border-b border-orion-border-subtle px-8 py-2">
        <span className="truncate text-[11px] font-medium text-orion-fg-muted">
          {hook.scriptFile ?? hook.slug}
          <span className="text-orion-fg-subtle"> · hooks/</span>
        </span>
        <Segmented
          size="sm"
          options={[
            { id: "read", label: "What it does" },
            { id: "source", label: "Source" },
          ]}
          value={view}
          onChange={(m) => setView(m as ViewMode)}
          ariaLabel="Hook view"
          optionTestId={(id) => `hook-view-${id}`}
          className="shrink-0"
        />
      </div>

      {/* ── Body ── */}
      <div className="min-h-0 flex-1 overflow-y-auto px-8 py-6">
        {view === "read" ? (
          <div style={{ maxWidth: 720 }}>
            <div className="mb-5 border border-orion-border-subtle bg-orion-bg-secondary px-4 py-3">
              <MarkdownView source={hook.detail ?? hook.description} />
            </div>

            <SectionH>Registration</SectionH>
            <KvRow label="File">prompts/settings.json</KvRow>
            <KvRow label="Key">{hook.registrationKey}</KvRow>
            {hook.command && <KvRow label="Command">{hook.command}</KvRow>}
            {hook.timeout != null && <KvRow label="Timeout">{hook.timeout}s</KvRow>}

            <p className="mt-6 text-[12.5px] leading-relaxed text-orion-fg-subtle">
              Hooks ship with Orion and run automatically — registration is
              part of the app&rsquo;s runtime configuration (managed by the
              developer in prompts/settings.json and the sidecar hook scripts),
              so there&rsquo;s nothing to edit here.
            </p>
          </div>
        ) : hook.source ? (
          <ShikiCodeBlock code={hook.source} language="javascript" />
        ) : (
          <p className="text-[12.5px] text-orion-fg-subtle">
            Source not available for this hook.
          </p>
        )}
      </div>
    </div>
  );
}

// ── Small primitives (mirror ToolWorkspace) ───────────────────────────────

function SectionH({ children }: { children: React.ReactNode }) {
  return (
    <div className="mb-2.5 text-[9px] font-semibold uppercase tracking-[0.1em] text-orion-fg-faint">
      {children}
    </div>
  );
}

function KvRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div
      className="py-1.5"
      style={{ display: "grid", gridTemplateColumns: "110px 1fr", columnGap: 14 }}
    >
      <span className="text-[11px] text-orion-fg-subtle">{label}</span>
      <span className="break-words text-[12.5px] text-orion-fg">{children}</span>
    </div>
  );
}
