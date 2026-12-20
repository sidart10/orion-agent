/**
 * ToolTree — the left tree for a tool SOURCE's workspace: the source's tools
 * grouped by category (Files / Delegation / Messaging / …), each selectable to
 * open the tool detail on the right. The tool analog of SkillFileTree, but flat
 * (one level of category folders → tools), driven by the static catalog rather
 * than the filesystem.
 */

"use client";

import { cn } from "@/lib/utils";
import {
  groupToolsByCategory,
  type CatalogTool,
} from "@/lib/studio/toolCatalog";

interface ToolTreeProps {
  tools: CatalogTool[];
  activeTool: string | null;
  onSelect: (name: string) => void;
}

export function ToolTree({ tools, activeTool, onSelect }: ToolTreeProps) {
  const groups = groupToolsByCategory(tools);

  return (
    <div className="py-3.5">
      <div className="px-3 pb-1.5 text-[10.5px] text-orion-fg-subtle">
        {tools.length} {tools.length === 1 ? "tool" : "tools"}
      </div>
      <div className="px-1.5">
        {groups.map(({ category, tools: catTools }) => (
          <div key={category}>
            <div className="px-2.5 pb-1 pt-2.5 text-[9px] font-semibold uppercase tracking-[0.1em] text-orion-fg-faint">
              {category}
            </div>
            {catTools.map((t) => {
              const active = activeTool === t.name;
              return (
                <button
                  key={t.name}
                  type="button"
                  data-testid={`tool-tree-item-${t.name}`}
                  onClick={() => onSelect(t.name)}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-6 px-2.5 py-1.5 text-left text-[12.5px] transition-colors",
                    active
                      ? "bg-orion-gold/10 font-medium text-orion-gold"
                      : "text-orion-fg-muted hover:bg-orion-gold/5 hover:text-orion-fg",
                  )}
                >
                  <span className="truncate">{t.name}</span>
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
