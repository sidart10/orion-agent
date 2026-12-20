/**
 * SkillFileTree — the left file tree for the skill workspace. Unlike agents
 * (flat folder), skills have NESTED directories (scripts/, references/, …), so
 * this is a RECURSIVE, lazily-expanded tree built on `listCapabilityTree`.
 *
 * `relative_path` passed to the IPC is relative to `prompts/skills/`, i.e.
 * `<slug>` for the root and `<slug>/<subdir>` for nested levels. The vault-first
 * resolution in capability.rs makes an edited (vault-override) skill's tree
 * resolve to the vault copy. `onSelect` reports the path RELATIVE TO THE SKILL
 * folder (e.g. 'SKILL.md', 'scripts/run.py').
 *
 * Files come from Tauri IPC, so the tree populates in the desktop app and is
 * empty in the browser/Storybook (no backend) — same as AgentFileTree.
 */

"use client";

import { useEffect, useState } from "react";
import { ChevronRight, File, FileCode, FileText, Folder, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  listCapabilityTree,
  type CapabilityTreeEntry,
} from "@/lib/ipc/capability";

const CODE_EXT = new Set(["yaml", "yml", "json", "ts", "tsx", "js", "mjs", "cjs", "py", "rs", "sh", "toml"]);

function iconFor(name: string) {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "md" || ext === "mdx") return FileText;
  if (CODE_EXT.has(ext)) return FileCode;
  return File;
}

interface TreeLevelProps {
  slug: string;
  /** Path relative to the skill folder for this level ('' = root). */
  dirRel: string;
  depth: number;
  activeFile: string | null;
  onSelect: (relWithinSkill: string) => void;
}

function TreeLevel({ slug, dirRel, depth, activeFile, onSelect }: TreeLevelProps) {
  const [entries, setEntries] = useState<CapabilityTreeEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const ipcRel = dirRel ? `${slug}/${dirRel}` : slug;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    listCapabilityTree("skill", ipcRel)
      .then((r) => {
        if (cancelled) return;
        setEntries(Array.isArray(r) ? r : []);
      })
      .catch(() => {
        if (!cancelled) setEntries([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [ipcRel]);

  if (loading) {
    return (
      <div className="flex justify-center py-2" style={{ paddingLeft: depth * 12 }}>
        <Loader2 className="h-3.5 w-3.5 animate-spin text-orion-fg-subtle" />
      </div>
    );
  }

  if (entries.length === 0 && depth === 0) {
    return (
      <p className="px-3 py-2 text-[11px] text-orion-fg-subtle">
        Open in the app to browse files.
      </p>
    );
  }

  return (
    <>
      {entries.map((e) => {
        const rel = dirRel ? `${dirRel}/${e.name}` : e.name;
        const indent = 10 + depth * 12;
        if (e.isDirectory) {
          const isOpen = expanded.has(e.name);
          return (
            <div key={rel}>
              <button
                type="button"
                onClick={() =>
                  setExpanded((prev) => {
                    const next = new Set(prev);
                    if (next.has(e.name)) next.delete(e.name);
                    else next.add(e.name);
                    return next;
                  })
                }
                className="flex w-full items-center gap-1.5 rounded-6 py-1.5 pr-2.5 text-left text-[12.5px] text-orion-fg-muted transition-colors hover:bg-orion-gold/5 hover:text-orion-fg"
                style={{ paddingLeft: indent }}
              >
                <ChevronRight
                  className={cn(
                    "h-3 w-3 shrink-0 text-orion-fg-faint transition-transform",
                    isOpen && "rotate-90",
                  )}
                  strokeWidth={2}
                />
                <Folder className="h-3.5 w-3.5 shrink-0 text-orion-fg-subtle" strokeWidth={1.5} />
                <span className="truncate">{e.name}</span>
              </button>
              {isOpen && (
                <TreeLevel
                  slug={slug}
                  dirRel={rel}
                  depth={depth + 1}
                  activeFile={activeFile}
                  onSelect={onSelect}
                />
              )}
            </div>
          );
        }
        const Icon = iconFor(e.name);
        const active = activeFile === rel;
        return (
          <button
            key={rel}
            type="button"
            onClick={() => onSelect(rel)}
            className={cn(
              "flex w-full items-center gap-2 rounded-6 py-1.5 pr-2.5 text-left text-[12.5px] transition-colors",
              active
                ? "bg-orion-gold/10 font-medium text-orion-gold"
                : "text-orion-fg-muted hover:bg-orion-gold/5 hover:text-orion-fg",
            )}
            style={{ paddingLeft: indent + 4 }}
          >
            <Icon className="h-3.5 w-3.5 shrink-0 text-orion-fg-subtle" strokeWidth={1.5} />
            <span className="truncate">{e.name}</span>
          </button>
        );
      })}
    </>
  );
}

interface SkillFileTreeProps {
  slug: string;
  activeFile: string | null;
  onSelect: (relWithinSkill: string) => void;
}

export function SkillFileTree({ slug, activeFile, onSelect }: SkillFileTreeProps) {
  return (
    <div className="py-3">
      <div className="px-3 pb-1.5 text-[9px] font-semibold uppercase tracking-[0.1em] text-orion-fg-faint">
        Files
      </div>
      <div className="px-1.5">
        {/* Remount the whole tree when the skill changes so cached levels reset. */}
        <TreeLevel
          key={slug}
          slug={slug}
          dirRel=""
          depth={0}
          activeFile={activeFile}
          onSelect={onSelect}
        />
      </div>
    </div>
  );
}
