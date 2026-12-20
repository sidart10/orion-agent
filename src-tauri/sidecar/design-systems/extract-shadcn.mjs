/**
 * shadcn registry → design-token extractor for the brand importer.
 *
 * A shadcn registry item (`registry:style` / `registry:theme`) carries a
 * `cssVars` block — `{ theme, light, dark }` — whose keys are exactly the
 * shadcn token names (`background`, `foreground`, `primary`, `border`,
 * `radius`, …). Those names map almost 1:1 onto Orion's canonical contract via
 * the existing ROLE_HINTS, so the cleanest port is: parse the registry JSON,
 * render its `cssVars` as a `:root { … }` block, and feed that through the
 * existing `extract-css.mjs` → `bindTokens` pipeline (which already wraps
 * shadcn bare-HSL triplets like `0 0% 100%` into `hsl(…)`).
 *
 * This deliberately handles ONLY the token surface. OD's full importer also
 * materializes component `files[]`, follows registry `include` chains, and
 * enforces per-file path safety — none of which Orion's token-focused
 * design-system folder needs. A hostile registry can only ever contribute
 * token strings here; nothing is written from the registry's `files`.
 */

/**
 * Parse registry text into a registry-item object that carries `cssVars`.
 * Accepts a single registry item, or a registry index `{ items: [...] }`
 * (first item with cssVars wins). Returns null if it isn't shadcn-shaped.
 * @param {string} text
 * @returns {{name?:string, cssVars:object}|null}
 */
export function parseShadcnRegistry(text) {
  let json;
  try {
    json = JSON.parse(String(text || ""));
  } catch {
    return null;
  }
  return pickRegistryItem(json);
}

/** Return the first object carrying a usable `cssVars`, or null. */
function pickRegistryItem(json) {
  if (!json || typeof json !== "object") return null;
  if (json.cssVars && typeof json.cssVars === "object") {
    return /** @type {any} */ (json);
  }
  // Registry index: { items: [ { cssVars }, ... ] }.
  if (Array.isArray(json.items)) {
    for (const item of json.items) {
      if (item && typeof item === "object" && item.cssVars && typeof item.cssVars === "object") {
        return item;
      }
    }
  }
  return null;
}

/** True when this string/url looks like a shadcn registry reference. */
export function looksLikeShadcnJson(text) {
  return parseShadcnRegistry(text) !== null;
}

/**
 * Render a registry item's `cssVars` into a `:root { … }` CSS block. The
 * shared `theme` tokens (radius, fonts) plus the `light` mode are emitted;
 * `light` wins on a key clash (it's the concrete mode). `dark` is skipped —
 * the importer captures one light-first theme, mirroring the CSS extractor's
 * first-occurrence-wins.
 * @param {{cssVars?:object}} registry
 * @returns {string}
 */
export function shadcnRegistryToCss(registry) {
  const cssVars = registry?.cssVars;
  if (!cssVars || typeof cssVars !== "object") return "";
  const merged = {
    ...(isObj(cssVars.theme) ? cssVars.theme : {}),
    ...(isObj(cssVars.light) ? cssVars.light : {}),
  };
  const decls = [];
  for (const [rawKey, rawVal] of Object.entries(merged)) {
    if (typeof rawVal !== "string" && typeof rawVal !== "number") continue;
    const val = String(rawVal).trim();
    if (!val) continue;
    const name = rawKey.startsWith("--") ? rawKey : `--${rawKey}`;
    if (!/^--[A-Za-z0-9_-]+$/.test(name)) continue; // ignore exotic keys
    decls.push(`  ${name}: ${val};`);
  }
  if (decls.length === 0) return "";
  return `:root {\n${decls.join("\n")}\n}`;
}

function isObj(v) {
  return v && typeof v === "object" && !Array.isArray(v);
}
