/**
 * FrontmatterTable — renders a document's YAML frontmatter as a clean key/value
 * table at the top of the READ view (the Claude-Desktop pattern), instead of the
 * raw `---\nname: ...\n---` block. Tool-list values (`allowed-tools`, `tools`)
 * render as pill chips; everything else as readable text.
 *
 * Orion-styled: hairline row separators (containment, not decorative strips),
 * uppercase small-caps keys, Inter throughout. Sharp corners (radius is 0).
 */

"use client";

interface FrontmatterTableProps {
  data: Record<string, unknown>;
}

/** Humanize a frontmatter key: 'allowed-tools' → 'Allowed tools'. */
function humanizeKey(key: string): string {
  const spaced = key.replace(/[-_]+/g, " ").trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

const TOOL_KEYS = new Set(["allowed-tools", "tools"]);

function toToolList(v: unknown): string[] {
  if (Array.isArray(v)) return v.filter((t): t is string => typeof t === "string");
  if (typeof v === "string")
    return v.split(",").map((t) => t.trim()).filter(Boolean);
  return [];
}

function renderValue(key: string, value: unknown) {
  if (TOOL_KEYS.has(key)) {
    const tools = toToolList(value);
    if (tools.length === 0)
      return <span className="text-orion-fg-subtle">Default set</span>;
    return (
      <span className="flex flex-wrap gap-1.5">
        {tools.map((t) => (
          <span
            key={t}
            className="inline-flex items-center bg-orion-bg-tertiary px-2 py-0.5 text-[11px] text-orion-fg-muted"
          >
            {t}
          </span>
        ))}
      </span>
    );
  }
  if (value == null) return <span className="text-orion-fg-subtle">—</span>;
  if (typeof value === "boolean")
    return <span className="text-orion-fg">{value ? "true" : "false"}</span>;
  if (Array.isArray(value))
    return <span className="text-orion-fg">{value.join(", ")}</span>;
  if (typeof value === "object")
    return (
      <span className="text-orion-fg-muted">{JSON.stringify(value)}</span>
    );
  return <span className="text-orion-fg">{String(value)}</span>;
}

export function FrontmatterTable({ data }: FrontmatterTableProps) {
  const entries = Object.entries(data).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return null;

  return (
    <div className="mb-6 border border-orion-border-subtle bg-orion-bg-secondary">
      {entries.map(([key, value], i) => (
        <div
          key={key}
          className="grid items-start gap-4 px-4 py-2.5"
          style={{
            gridTemplateColumns: "130px 1fr",
            borderTop: i === 0 ? undefined : "1px solid var(--orion-border-subtle)",
          }}
        >
          <span className="pt-0.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-orion-fg-muted">
            {humanizeKey(key)}
          </span>
          <div className="min-w-0 text-[12.5px] leading-relaxed text-orion-fg">
            {renderValue(key, value)}
          </div>
        </div>
      ))}
    </div>
  );
}
