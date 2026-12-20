/**
 * Design-system registry loader (engine-agnostic).
 *
 * A "design system" is a folder (the brand-style layer adopted from Open
 * Design): `DESIGN.md` (authoritative prose) + `tokens.css` (the binding
 * token contract) + optional `USAGE.md` / `components.manifest.json` /
 * `manifest.json`. Two layers, mirroring the skills/agents model:
 *
 *   - BUNDLED: `{appRoot}/prompts/design-systems/<slug>/`  (read-only, ships)
 *   - USER:    `{vaultRoot}/.orion/design-systems/<slug>/`  (writable)
 *
 * A user entry OVERRIDES a bundled entry of the same slug (vault-over-bundle).
 * A folder is only a valid design system if it contains `DESIGN.md`.
 *
 * Resolution at query time: project-active → user-default → none.
 * Consumed by the prompt-injection layer on BOTH engines
 * (engine/pi-system-prompt.mjs).
 */
import { readFileSync, readdirSync, existsSync } from "fs";
import { join } from "path";
import { bundledDesignSystemsDir, userDesignSystemsDirFor } from "../lib/paths.mjs";

function safeRead(p) {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return null;
  }
}

function safeJson(p) {
  const t = safeRead(p);
  if (!t) return null;
  try {
    return JSON.parse(t);
  } catch {
    return null;
  }
}

/** A folder is a design system iff it has DESIGN.md. */
function isDesignSystemDir(dir) {
  return existsSync(join(dir, "DESIGN.md"));
}

function scanLayer(dir, source) {
  if (!dir || !existsSync(dir)) return [];
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    if (e.name.startsWith(".") || e.name.startsWith("_")) continue; // skip _schema, dotfiles
    const sysDir = join(dir, e.name);
    if (!isDesignSystemDir(sysDir)) continue;
    const manifest = safeJson(join(sysDir, "manifest.json")) || {};
    out.push({
      slug: e.name,
      id: manifest.id || e.name,
      name: manifest.name || e.name,
      category: manifest.category || null,
      source, // 'bundled' | 'user'
      dir: sysDir,
    });
  }
  return out;
}

/**
 * List all available design systems (bundled + user), vault-over-bundle.
 * @param {{ vaultRoot?: string }} [opts]
 * @returns {Array<{slug,id,name,category,source,dir}>}
 */
export function listDesignSystems({ vaultRoot } = {}) {
  const bundled = scanLayer(bundledDesignSystemsDir(), "bundled");
  const user = vaultRoot ? scanLayer(userDesignSystemsDirFor(vaultRoot), "user") : [];
  const bySlug = new Map();
  for (const s of bundled) bySlug.set(s.slug, s);
  for (const s of user) bySlug.set(s.slug, s); // user overrides bundled
  return [...bySlug.values()].sort((a, b) => a.slug.localeCompare(b.slug));
}

/**
 * Load one design system's full contents by slug (vault-over-bundle).
 * Returns null if the slug resolves to no DESIGN.md-bearing folder.
 * @param {string} slug
 * @param {{ vaultRoot?: string }} [opts]
 * @returns {null | {slug,id,name,category,source,dir,manifest,design,usage,tokensCss,componentsManifest,componentsHtml}}
 */
export function getDesignSystem(slug, { vaultRoot } = {}) {
  if (!slug || typeof slug !== "string") return null;
  const candidates = [];
  if (vaultRoot) candidates.push({ dir: join(userDesignSystemsDirFor(vaultRoot), slug), source: "user" });
  candidates.push({ dir: join(bundledDesignSystemsDir(), slug), source: "bundled" });

  for (const { dir, source } of candidates) {
    if (!isDesignSystemDir(dir)) continue;
    const manifest = safeJson(join(dir, "manifest.json")) || {};
    return {
      slug,
      id: manifest.id || slug,
      name: manifest.name || slug,
      category: manifest.category || null,
      source,
      dir,
      manifest,
      design: safeRead(join(dir, "DESIGN.md")),
      usage: safeRead(join(dir, "USAGE.md")),
      tokensCss: safeRead(join(dir, "tokens.css")),
      componentsManifest: safeRead(join(dir, "components.manifest.json")),
      componentsHtml: safeRead(join(dir, "components.html")),
    };
  }
  return null;
}

/**
 * Resolve the ACTIVE design system for a query.
 * Precedence (more-specific wins): project-active → user-default → none.
 * @param {{ projectActiveId?: string|null, userDefaultId?: string|null, vaultRoot?: string }} [opts]
 * @returns {null | ReturnType<typeof getDesignSystem>}
 */
export function resolveActiveDesignSystem({ projectActiveId, userDefaultId, vaultRoot } = {}) {
  const load = (id) => (id ? getDesignSystem(id, { vaultRoot }) : null);
  return load(projectActiveId) || load(userDefaultId) || null;
}
