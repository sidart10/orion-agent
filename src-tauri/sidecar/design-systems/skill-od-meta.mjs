/**
 * Reader for the Open-Design `od:` frontmatter block in a skill's SKILL.md.
 *
 * Orion vendors Open Design skills VERBATIM. Orion reads the `od:` block ONLY
 * to drive the design-system + craft prompt-injection layer (which
 * design-system sections and craft references the active skill wants). This
 * reader is the single source of that parse — consumed by
 * `design-systems/inject.mjs`.
 *
 * It does NOT modify or rewrite any skill; it is a pure metadata reader.
 */
import { readFileSync } from "fs";
import { parse as parseYaml } from "yaml";

const FRONTMATTER_RE = /^﻿?---\r?\n([\s\S]*?)\r?\n---/;

/**
 * Extract + parse YAML frontmatter from a markdown string. Returns null when
 * there is no frontmatter or it is malformed (never throws).
 * @param {string} text
 * @returns {Record<string, unknown> | null}
 */
export function parseSkillFrontmatter(text) {
  if (!text || typeof text !== "string") return null;
  const m = text.match(FRONTMATTER_RE);
  if (!m) return null;
  try {
    const parsed = parseYaml(m[1]);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Normalize the `od:` block of a parsed frontmatter object.
 * @param {Record<string, unknown> | null} fm
 * @returns {null | {mode,category,designSystem:{requires,generates,sections},craft:{requires},inputs,preview,raw}}
 */
export function normalizeOdMeta(fm) {
  const od = fm && typeof fm === "object" ? fm.od : null;
  if (!od || typeof od !== "object") return null;
  const ds = od.design_system && typeof od.design_system === "object" ? od.design_system : {};
  const craft = od.craft && typeof od.craft === "object" ? od.craft : {};
  return {
    mode: typeof od.mode === "string" ? od.mode : null,
    category: typeof od.category === "string" ? od.category : null,
    designSystem: {
      requires: ds.requires === true,
      generates: ds.generates === true,
      sections: Array.isArray(ds.sections) ? ds.sections : [],
    },
    craft: {
      requires: Array.isArray(craft.requires) ? craft.requires : [],
    },
    inputs: Array.isArray(od.inputs) ? od.inputs : [],
    preview: od.preview && typeof od.preview === "object" ? od.preview : null,
    raw: od,
  };
}

/**
 * Read + normalize the `od:` metadata from a skill's SKILL.md path.
 * Returns null if the file is unreadable or has no `od:` block (never throws).
 * @param {string} skillMdPath - absolute path to a SKILL.md
 */
export function readSkillOdMeta(skillMdPath) {
  let text;
  try {
    text = readFileSync(skillMdPath, "utf8");
  } catch {
    return null;
  }
  return normalizeOdMeta(parseSkillFrontmatter(text));
}
