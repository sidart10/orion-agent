/**
 * CapabilityFileViewer — the content pane for a capability file (agent/skill
 * workspace). Renders BEAUTIFULLY in READ mode and editably in RAW mode:
 *
 *   READ  · markdown (.md)  → FrontmatterTable (if any) + MarkdownView(body)
 *         · code/config     → Shiki syntax-highlighted source
 *   RAW   · editable file   → source textarea (debounced save via onChange)
 *         · read-only file  → Shiki-highlighted source
 *
 * Replaces the old raw `<pre>`/`<textarea>` dump in both AgentWorkspace and
 * SkillWorkspace. Owns its own header (filename + Read/Raw toggle + a caller
 * rightSlot for the Edit/Save affordance). Default mode is READ — the user sees
 * the rendered document first and clicks Raw to view/edit source.
 */

"use client";

import { useEffect, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import ShikiCodeBlock from "@/components/canvas/editors/ShikiCodeBlock";
import { MarkdownView } from "./MarkdownView";
import { FrontmatterTable } from "./FrontmatterTable";
import { splitFrontmatter } from "./frontmatter";

const EXT_LANG: Record<string, string> = {
  yaml: "yaml", yml: "yaml", json: "json", toml: "toml",
  ts: "typescript", tsx: "tsx", js: "javascript", jsx: "jsx",
  mjs: "javascript", cjs: "javascript", py: "python", rs: "rust",
  sh: "bash", bash: "bash", css: "css", html: "html", htm: "html",
  sql: "sql", go: "go", xml: "xml",
};

function extOf(name: string): string {
  return name.split(".").pop()?.toLowerCase() ?? "";
}
function isMarkdown(name: string): boolean {
  const e = extOf(name);
  return e === "md" || e === "mdx";
}
function langFor(name: string): string {
  return EXT_LANG[extOf(name)] ?? "text";
}

type Mode = "read" | "raw";

interface CapabilityFileViewerProps {
  fileName: string;
  /** Current source text (read render input + raw editor value). */
  content: string;
  /** True when the user may edit this file (vault). */
  editable: boolean;
  /** Raw-mode textarea change handler (debounced save lives in the caller). */
  onChange?: (next: string) => void;
  loading?: boolean;
  /** Right-aligned header affordance — Edit button (built-in) or SaveIndicator. */
  rightSlot?: ReactNode;
  /** Hint when content is empty (e.g. browser/Storybook with no backend). */
  emptyHint?: string;
  /** Force a starting mode (defaults to "read"). */
  initialMode?: Mode;
}

export function CapabilityFileViewer({
  fileName,
  content,
  editable,
  onChange,
  loading = false,
  rightSlot,
  emptyHint = "Open this in the desktop app to view its files.",
  initialMode = "read",
}: CapabilityFileViewerProps) {
  const [mode, setMode] = useState<Mode>(initialMode);

  // Reset to the default mode when switching files.
  useEffect(() => {
    setMode(initialMode);
  }, [fileName, initialMode]);

  const md = isMarkdown(fileName);
  const lang = langFor(fileName);

  let body: ReactNode;
  if (loading) {
    body = (
      <div className="flex justify-center pt-10">
        <div className="h-5 w-5 animate-spin rounded-dot border-2 border-orion-gold border-t-transparent" />
      </div>
    );
  } else if (!content && !(mode === "raw" && editable)) {
    body = (
      <p className="pt-10 text-center text-[12px] text-orion-fg-subtle">{emptyHint}</p>
    );
  } else if (mode === "raw" && editable) {
    body = (
      <textarea
        key={fileName}
        value={content}
        onChange={(e) => onChange?.(e.target.value)}
        spellCheck={false}
        placeholder={`Write ${fileName}…`}
        className="h-full w-full resize-none bg-transparent font-mono text-[12.5px] leading-relaxed text-orion-fg outline-none placeholder:text-orion-fg-faint"
        style={{ maxWidth: 820 }}
      />
    );
  } else if (mode === "raw") {
    // read-only source view
    body = (
      <ShikiCodeBlock
        code={content}
        language={md ? "markdown" : lang}
        className="overflow-x-auto border border-orion-border-subtle text-[12.5px] [&_pre]:m-0 [&_pre]:px-4 [&_pre]:py-3"
      />
    );
  } else if (md) {
    // READ mode, markdown → frontmatter table + rendered body
    const { frontmatter, body: mdBody } = splitFrontmatter(content);
    body = (
      <div style={{ maxWidth: 760 }}>
        {frontmatter && <FrontmatterTable data={frontmatter} />}
        <MarkdownView source={mdBody} />
      </div>
    );
  } else {
    // READ mode, code/config → Shiki
    body = (
      <ShikiCodeBlock
        code={content}
        language={lang}
        className="overflow-x-auto border border-orion-border-subtle text-[12.5px] [&_pre]:m-0 [&_pre]:px-4 [&_pre]:py-3"
      />
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Header: filename · Read/Raw toggle · rightSlot */}
      <div className="flex items-center justify-between gap-3 border-b border-orion-border-subtle px-8 py-2">
        <span className="truncate text-[11px] font-medium text-orion-fg-muted">
          {fileName}
        </span>
        <div className="flex shrink-0 items-center gap-3">
          <div className="flex items-center gap-0.5 bg-orion-bg-tertiary p-0.5">
            {(["read", "raw"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMode(m)}
                className={cn(
                  "px-2.5 py-0.5 text-[10.5px] font-medium capitalize transition-colors",
                  mode === m
                    ? "bg-orion-surface text-orion-fg"
                    : "text-orion-fg-subtle hover:text-orion-fg-muted",
                )}
              >
                {m === "raw" && editable ? "Edit" : m}
              </button>
            ))}
          </div>
          {rightSlot}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-8 py-6">{body}</div>
    </div>
  );
}
