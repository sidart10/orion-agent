/**
 * Both-format-tolerant PARA manifest reader.
 *
 * Migration window primitive for `_meta.yaml` -> `index.md`:
 *
 *  - NEW format (`index.md`): a markdown document with a leading `---` YAML
 *    frontmatter fence + a markdown body. Parsed via the EXISTING block-aware
 *    {@link splitFrontmatter} — so a body line that merely *looks* like
 *    frontmatter (e.g. `id: not-this`) is NEVER mis-parsed; only the fence
 *    block is fed to the YAML parser.
 *  - LEGACY format (`_meta.yaml`): whole-file YAML with NO `---` fences. Parsed
 *    as a complete document; there is no markdown body.
 *
 * This is a LEAF module: Node-safe, no React, so both UI and any future
 * Node/sidecar-adjacent caller can use it. It reuses the same `yaml` parser as
 * `frontmatter.ts` and is fully tolerant — malformed input yields
 * `{ data: null, ... }` and never throws.
 *
 * ADDITIVE ONLY: nothing routes through this yet. It ships the primitive +
 * tests; existing PARA readers are untouched.
 */

import { parse as parseYaml } from "yaml";
import { splitFrontmatter } from "@/components/markdown/frontmatter";

/** Which on-disk manifest format `readManifest` resolved the input as. */
export type ManifestFormat = "index.md" | "_meta.yaml" | "none";

export interface ManifestRead {
  /** Parsed manifest metadata object, or null when the input is not a manifest. */
  data: Record<string, unknown> | null;
  /**
   * Markdown body. For `index.md` this is the content after the closing `---`.
   * For `_meta.yaml` (no body) and `none` (data null), this falls back to
   * the original text for `none` and `""` for `_meta.yaml`.
   */
  body: string;
  /** Resolved format. */
  format: ManifestFormat;
}

/** True when a leading `---` frontmatter fence is present. */
function hasFrontmatterFence(text: string): boolean {
  return /^---\r?\n/.test(text);
}

/**
 * Read a PARA manifest from either the new `index.md` (frontmatter + body)
 * format or the legacy whole-file `_meta.yaml` format.
 *
 * Resolution order:
 *  1. Leading `---` fence -> {@link splitFrontmatter} (block-aware) -> "index.md"
 *  2. Else whole-file YAML that parses to an object -> "_meta.yaml" (body "")
 *  3. Else -> { data: null, body: <original text>, format: "none" }
 *
 * Tolerant: malformed YAML / frontmatter never throws — it degrades to "none".
 *
 * @example
 * readManifest("---\nid: x\n---\n## Body").data;  // { id: "x" }, format "index.md"
 * readManifest("id: x\nname: y").data;            // { id: "x", name: "y" }, format "_meta.yaml"
 * readManifest("# plain markdown").data;          // null, format "none"
 */
export function readManifest(text: string): ManifestRead {
  // 1. New format: index.md with a leading frontmatter fence.
  if (hasFrontmatterFence(text)) {
    const { frontmatter, body } = splitFrontmatter(text);
    if (frontmatter) {
      return { data: frontmatter, body, format: "index.md" };
    }
    // Malformed fence — splitFrontmatter already fell through. Treat as "none".
    return { data: null, body: text, format: "none" };
  }

  // 2. Legacy format: whole-file _meta.yaml (no fences).
  try {
    const parsed = parseYaml(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return {
        data: parsed as Record<string, unknown>,
        body: "",
        format: "_meta.yaml",
      };
    }
  } catch {
    /* fall through — malformed YAML is not a manifest */
  }

  // 3. Neither format.
  return { data: null, body: text, format: "none" };
}
