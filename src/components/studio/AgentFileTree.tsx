/**
 * AgentFileTree — the left file tree for the agent workspace (studio-skill-
 * workspace pattern: tree on the LEFT). Agents have a flat folder
 * (AGENTS.md, config.yaml, SOUL.md, MEMORY.md), so this is a simple, robust
 * file list — not the recursive shared CapabilityFileTree (which is hardcoded
 * to the right side and crashes on a null IPC response). Files come from Tauri
 * IPC, so the list populates in the desktop app (empty in browser/Storybook).
 */

"use client";

import { useEffect, useState } from "react";
import { File, FileCode, FileText, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  listCapabilityTree,
  type CapabilityTreeEntry,
} from "@/lib/ipc/capability";

const CODE_EXT = new Set(["yaml", "yml", "json", "ts", "js", "mjs", "py", "rs"]);

function iconFor(name: string) {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "md" || ext === "mdx") return FileText;
  if (CODE_EXT.has(ext)) return FileCode;
  return File;
}

interface AgentFileTreeProps {
  slug: string;
  activeFile: string | null;
  onSelect: (name: string) => void;
}

export function AgentFileTree({ slug, activeFile, onSelect }: AgentFileTreeProps) {
  const [files, setFiles] = useState<CapabilityTreeEntry[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    listCapabilityTree("agent", slug)
      .then((r) => {
        if (cancelled) return;
        setFiles(Array.isArray(r) ? r.filter((e) => !e.isDirectory) : []);
      })
      .catch(() => {
        if (!cancelled) setFiles([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [slug]);

  return (
    <div className="py-3">
      <div className="px-3 pb-1.5 text-[9px] font-semibold uppercase tracking-[0.1em] text-orion-fg-faint">
        Files
      </div>

      {loading ? (
        <div className="flex justify-center py-4">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-orion-fg-subtle" />
        </div>
      ) : files.length === 0 ? (
        <p className="px-3 py-2 text-[11px] text-orion-fg-subtle">
          Open in the app to browse files.
        </p>
      ) : (
        <div className="px-1.5">
          {files.map((f) => {
            const Icon = iconFor(f.name);
            const active = activeFile === f.name;
            return (
              <button
                key={f.name}
                type="button"
                onClick={() => onSelect(f.name)}
                className={cn(
                  "flex w-full items-center gap-2 rounded-6 px-2.5 py-1.5 text-left text-[12.5px] transition-colors",
                  active
                    ? "bg-orion-gold/10 font-medium text-orion-gold"
                    : "text-orion-fg-muted hover:bg-orion-gold/5 hover:text-orion-fg",
                )}
              >
                <Icon
                  className="h-3.5 w-3.5 shrink-0 text-orion-fg-subtle"
                  strokeWidth={1.5}
                />
                <span className="truncate">{f.name}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
