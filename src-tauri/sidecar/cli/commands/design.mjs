/**
 * CLI Design Commands — `orion design <import|list>`.
 *
 * The agent-facing hands of the Wave-C brand importer. `import` is the
 * deterministic "make it match OUR brand" path: point it at a brand's website,
 * a local CSS file/folder, or a GitHub repo; it extracts the brand's CSS custom
 * properties + fonts, maps them onto Orion's canonical token contract
 * (sidecar/design-systems/{extract-css,token-contract,import}.mjs), and STAGES a
 * candidate under `<vault>/.orion/design-systems/.pending/<slug>/` for the user
 * to accept (D.4 review seam). `crystallize` is the same pipeline pointed at a
 * GENERATED artifact's HTML — "save how this turned out as a brand" (D.5).
 * `author` is the same pipeline pointed at a MODEL-AUTHORED candidate `:root` —
 * "describe a brand in words → a candidate design system" (D.6).
 *
 * Runs inside the orion CLI, which is excluded from the sandbox (`orion:*`), so
 * `fetch` has real network + DNS — the same reason `orion media` reaches the
 * proxy. Deterministic: no model call in this path.
 */
import { readFileSync, readdirSync, statSync } from "fs";
import { join, extname, basename, resolve as resolvePath } from "path";
import { getConfig } from "../config.mjs";
import { output } from "../output.mjs";
import { exitWithError, exitWithUsage } from "../errors.mjs";
import {
  extractSourceTokens,
  extractStyleBlocksFromHtml,
  extractStylesheetLinks,
} from "../../design-systems/extract-css.mjs";
import {
  extractTailwindTokens,
  TAILWIND_CONFIG_NAMES,
} from "../../design-systems/extract-tailwind.mjs";
import {
  parseShadcnRegistry,
  shadcnRegistryToCss,
} from "../../design-systems/extract-shadcn.mjs";
import { slugify } from "../../design-systems/import.mjs";
import { stageDesignSystemPending } from "../../design-systems/pending.mjs";
import { listDesignSystems } from "../../design-systems/loader.mjs";

const FETCH_TIMEOUT_MS = 12000;
const MAX_STYLESHEETS = 8;
const MAX_BYTES = 2_000_000;

export async function run(command, positional, flags, jsonMode = false) {
  switch (command) {
    case "import":
      return handleImport(flags, jsonMode);
    case "crystallize":
      return handleCrystallize(flags, jsonMode);
    case "author":
      return handleAuthor(flags, jsonMode);
    case "list":
      return handleList(jsonMode);
    default:
      exitWithUsage(
        "orion design <import|crystallize|author|list>\n" +
          "  import --from <url|file|dir|github:owner/repo> [--slug <slug>] [--name <name>] [--category <cat>]\n" +
          "    (file = .css, tailwind.config.{js,ts,mjs,cjs}, or a shadcn registry-item .json;\n" +
          "     dir/repo auto-detects a tailwind.config; a .json url/file is read as a shadcn registry)\n" +
          "  crystallize --from <artifact.html> --name <name> [--slug <slug>] [--category <cat>]\n" +
          "    (save a GENERATED artifact's style as a design system; reads the artifact's :root.\n" +
          "     --from a file, or pipe the artifact HTML on stdin)\n" +
          "  author --from <:root.css> --name <name> [--description <brief>] [--slug <slug>] [--category <cat>]\n" +
          "    (save a MODEL-AUTHORED candidate :root block as a design system; D.6 'words → system'.\n" +
          "     --from a file, or pipe the :root CSS on stdin; --description carries the brief as provenance)\n" +
          "  list",
        jsonMode,
      );
  }
}

async function handleImport(flags, jsonMode) {
  const from = typeof flags.from === "string" ? flags.from.trim() : "";
  if (!from) {
    exitWithError("Missing --from <url|file|dir|github:owner/repo>", jsonMode);
    return;
  }

  let resolved;
  try {
    resolved = await resolveSourceCss(from);
  } catch (err) {
    exitWithError(`Could not read brand source: ${err.message}`, jsonMode);
    return;
  }
  const cssTokens =
    resolved.cssText && resolved.cssText.trim()
      ? extractSourceTokens(resolved.cssText, resolved.sourceLabel)
      : [];
  // Tailwind-config tokens fill what raw CSS doesn't declare — most modern
  // brands define palette/type/radius in tailwind.config, not :root. CSS wins
  // on a name clash (a real :root var is more authoritative than a config key).
  const haveNames = new Set(cssTokens.map((t) => t.name));
  const twTokens = resolved.tailwindConfigText
    ? extractTailwindTokens(
        resolved.tailwindConfigText,
        `${resolved.sourceLabel} (tailwind.config)`,
      ).filter((t) => !haveNames.has(t.name))
    : [];
  const sourceTokens = [...cssTokens, ...twTokens];

  if (sourceTokens.length === 0) {
    exitWithError(
      `No CSS or tailwind.config tokens found at ${from}. Point --from at a stylesheet, a brand homepage, a folder of .css files (or one with a tailwind.config), or github:owner/repo.`,
      jsonMode,
    );
    return;
  }
  const name =
    (typeof flags.name === "string" && flags.name.trim()) || resolved.defaultName || "Imported Brand";
  const slug = slugify(typeof flags.slug === "string" && flags.slug.trim() ? flags.slug : name);
  const category = typeof flags.category === "string" ? flags.category.trim() : undefined;

  const { vaultRoot } = getConfig();
  if (!vaultRoot) {
    exitWithError("No active vault — cannot stage design system.", jsonMode);
    return;
  }

  // D.4 review-gated authoring seam: import PROPOSES a candidate (staged under
  // `.pending/`, hidden from the picker + prompt injection); the user PROMOTES
  // it in Settings → Design Systems. The self-check runs at staging time and
  // travels in the candidate's manifest for the review UI.
  let result;
  try {
    result = stageDesignSystemPending({
      slug,
      name,
      category,
      sourceTokens,
      source: { type: resolved.sourceType, origin: resolved.sourceLabel },
      vaultRoot,
    });
  } catch (err) {
    exitWithError(`Import failed: ${err.message}`, jsonMode);
    return;
  }

  emitStagedReview({
    result,
    name,
    sourceLabel: resolved.sourceLabel,
    sourceTokenCount: sourceTokens.length,
    source: { type: resolved.sourceType, origin: resolved.sourceLabel },
    jsonMode,
  });
}

/**
 * Crystallize a GENERATED artifact's style into a staged design system (D.5).
 * Reads the artifact HTML (`--from <file>` or stdin), pulls its `:root`/`<style>`
 * tokens, binds them onto the canonical contract, and STAGES the candidate
 * (D.4 review seam) with `crystallized` provenance — "save how this turned out
 * as a brand". Same pipeline as `import`, pointed at the agent's own output.
 */
async function handleCrystallize(flags, jsonMode) {
  let html;
  const fromFlag = typeof flags.from === "string" ? flags.from.trim() : "";
  if (fromFlag) {
    try {
      html = readFileSync(resolvePath(fromFlag), "utf8");
    } catch (err) {
      exitWithError(`Could not read artifact: ${err.message}`, jsonMode);
      return;
    }
  } else {
    html = await readStdin();
  }
  if (!html || !html.trim()) {
    exitWithError(
      "No artifact — pass --from <artifact.html> or pipe the artifact HTML on stdin.",
      jsonMode,
    );
    return;
  }

  // An artifact is HTML; pull its <style>/:root blocks. Fall back to treating
  // the input as raw CSS (a bare :root block also crystallizes).
  const cssText = extractStyleBlocksFromHtml(html) || html;
  const sourceTokens = extractSourceTokens(cssText, "crystallized artifact");
  if (sourceTokens.length === 0) {
    exitWithError(
      "No :root design tokens found in the artifact. Crystallize needs a brand-styled artifact (one with a :root token block).",
      jsonMode,
    );
    return;
  }

  const name =
    (typeof flags.name === "string" && flags.name.trim()) || "Crystallized Brand";
  const slug = slugify(typeof flags.slug === "string" && flags.slug.trim() ? flags.slug : name);
  const category = typeof flags.category === "string" ? flags.category.trim() : undefined;

  const { vaultRoot } = getConfig();
  if (!vaultRoot) {
    exitWithError("No active vault — cannot stage design system.", jsonMode);
    return;
  }

  const source = { type: "crystallized", origin: `${name} (generated artifact)` };
  let result;
  try {
    result = stageDesignSystemPending({ slug, name, category, sourceTokens, source, vaultRoot });
  } catch (err) {
    exitWithError(`Crystallize failed: ${err.message}`, jsonMode);
    return;
  }

  emitStagedReview({
    result,
    name,
    sourceLabel: source.origin,
    sourceTokenCount: sourceTokens.length,
    source,
    jsonMode,
  });
}

/**
 * Author a design system from a MODEL-AUTHORED candidate :root block (D.6 —
 * "words → system"). The `create-design-system` skill drives the model to write
 * a candidate `:root {}` (canonical token names + OKLch core palette + font
 * stacks) for a brand the user described in words; this verb binds it onto the
 * canonical contract + self-checks it + STAGES it (D.4 review seam) with
 * `authored` provenance — "made from your description". Same deterministic
 * pipeline as `import`/`crystallize`, pointed at the model's authored candidate.
 *
 * The model never freehands the live tokens: its candidate flows through
 * `extractSourceTokens` → `bindTokens` (B.1 type-validated exact-name match) →
 * `validateTokens` self-check before staging. Honest provenance (vs reusing
 * `crystallize`, which would mislabel the candidate as artifact-derived).
 */
async function handleAuthor(flags, jsonMode) {
  let css;
  const fromFlag = typeof flags.from === "string" ? flags.from.trim() : "";
  if (fromFlag) {
    try {
      css = readFileSync(resolvePath(fromFlag), "utf8");
    } catch (err) {
      exitWithError(`Could not read candidate tokens: ${err.message}`, jsonMode);
      return;
    }
  } else {
    css = await readStdin();
  }
  if (!css || !css.trim()) {
    exitWithError(
      "No candidate tokens — pass --from <:root.css> or pipe the authored :root CSS on stdin.",
      jsonMode,
    );
    return;
  }

  // The candidate is a `:root {}` block (the model authored it). Accept a bare
  // CSS block, or pull <style> blocks if it was wrapped in HTML.
  const cssText = extractStyleBlocksFromHtml(css) || css;
  const sourceTokens = extractSourceTokens(cssText, "authored candidate");
  if (sourceTokens.length === 0) {
    exitWithError(
      "No :root design tokens found in the candidate. Author needs a :root block of canonical Orion tokens (--bg, --fg, --accent, --font-display, …).",
      jsonMode,
    );
    return;
  }

  const name =
    (typeof flags.name === "string" && flags.name.trim()) || "Authored Brand";
  const slug = slugify(typeof flags.slug === "string" && flags.slug.trim() ? flags.slug : name);
  const category = typeof flags.category === "string" ? flags.category.trim() : undefined;
  const description =
    typeof flags.description === "string" && flags.description.trim()
      ? flags.description.trim()
      : null;

  const { vaultRoot } = getConfig();
  if (!vaultRoot) {
    exitWithError("No active vault — cannot stage design system.", jsonMode);
    return;
  }

  const source = {
    type: "authored",
    origin: description || `${name} (authored from a description)`,
  };
  let result;
  try {
    result = stageDesignSystemPending({ slug, name, category, sourceTokens, source, vaultRoot });
  } catch (err) {
    exitWithError(`Author failed: ${err.message}`, jsonMode);
    return;
  }

  emitStagedReview({
    result,
    name,
    sourceLabel: source.origin,
    sourceTokenCount: sourceTokens.length,
    source,
    jsonMode,
  });
}

/** Read piped stdin to a string (empty when interactive / nothing piped). */
function readStdin() {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) {
      resolve("");
      return;
    }
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
      data += chunk;
      if (data.length > MAX_BYTES) data = data.slice(0, MAX_BYTES);
    });
    process.stdin.on("end", () => resolve(data));
    process.stdin.on("error", () => resolve(data));
  });
}

/**
 * Shared "staged for review" output for `import` + `crystallize` (D.4/D.5):
 * the JSON payload (jsonMode) or the human capture summary + the
 * "review + accept in Settings" hand-off.
 */
function emitStagedReview({ result, name, sourceLabel, sourceTokenCount, source, jsonMode }) {
  const { report, bindings, selfCheck: validation } = result;
  const coreLines = bindings
    .filter((b) => b.core)
    .map((b) => ({
      token: b.name,
      value: b.value,
      from:
        b.confidence === "high" || b.confidence === "medium"
          ? b.sourceName || "source"
          : "default",
    }));

  if (jsonMode) {
    output(
      {
        ok: true,
        staged: true,
        slug: result.slug,
        name,
        dir: result.dir,
        written: result.written,
        source,
        report,
        core: coreLines,
        validation,
      },
      true,
    );
    return;
  }

  const lines = [
    `✓ Staged "${name}" for review → ${result.dir}`,
    `  Source: ${sourceLabel} (${sourceTokenCount} source tokens)`,
    `  Token capture: ${report.grade} — score ${report.score}, ${report.coreSourceBacked}/${report.coreTokens} brand tokens extracted`,
    "",
    "  Brand tokens:",
    ...coreLines.map(
      (c) =>
        `    ${c.token.padEnd(16)} ${c.value}  ${c.from === "default" ? "(default — set by hand if known)" : `← ${c.from}`}`,
    ),
    "",
    ...(validation.issues.length
      ? [
          `  Self-check: ${validation.errorCount} error(s), ${validation.warnCount} warning(s)`,
          ...validation.issues
            .slice(0, 8)
            .map((i) => `    ${i.severity === "error" ? "✗" : "⚠"} ${i.message}`),
          "",
        ]
      : ["  Self-check: ✓ all tokens valid", ""]),
    "  Review + accept:",
    "    Settings → Design Systems → Pending → Accept (applies it) or Reject.",
    "    Nothing is applied to your artifacts until you accept.",
  ];
  process.stdout.write(lines.join("\n") + "\n");
}

function handleList(jsonMode) {
  const { vaultRoot } = getConfig();
  const systems = listDesignSystems({ vaultRoot });
  if (jsonMode) {
    output({ systems }, true);
    return;
  }
  if (systems.length === 0) {
    process.stdout.write("No design systems found.\n");
    return;
  }
  const lines = systems.map((s) => `  ${s.slug.padEnd(22)} ${s.source.padEnd(8)} ${s.name}`);
  process.stdout.write(`Design systems (${systems.length}):\n${lines.join("\n")}\n`);
}

// ── source resolution ───────────────────────────────────────────────────────

/**
 * Resolve a `--from` argument to a blob of CSS (+ optional tailwind config) +
 * provenance. Exported for integration tests.
 * @returns {Promise<{cssText:string, tailwindConfigText?:string|null, sourceLabel:string, sourceType:string, defaultName?:string}>}
 */
export async function resolveSourceCss(from) {
  if (/^https?:\/\//i.test(from)) {
    if (/\.json(\?|#|$)/i.test(from)) return resolveShadcnUrl(from);
    return resolveUrlCss(from);
  }
  if (/^github:/i.test(from)) return resolveGithubCss(from.slice("github:".length));
  return resolveLocalCss(from);
}

/** Build a resolved-source object from a shadcn registry item. */
function shadcnResolved(registry, sourceLabel, defaultName) {
  const cssText = shadcnRegistryToCss(registry);
  const name = (typeof registry?.name === "string" && registry.name.trim()) || defaultName;
  return { cssText, sourceLabel, sourceType: "shadcn", defaultName: titleize(name) };
}

/** Fetch + parse a shadcn registry item from a `.json` URL. */
async function resolveShadcnUrl(url) {
  const text = await fetchText(url);
  const registry = parseShadcnRegistry(text);
  if (!registry) {
    throw new Error(`${url} is not a shadcn registry item (no cssVars). Point --from at a registry-item .json, a CSS file, or a dir.`);
  }
  let host = url;
  try {
    host = new URL(url).hostname.replace(/^www\./, "");
  } catch {
    /* keep raw */
  }
  return shadcnResolved(registry, `shadcn:${host}`, host.split(".")[0]);
}

function resolveLocalCss(p) {
  const abs = resolvePath(p);
  const st = statSync(abs); // throws ENOENT → caught upstream
  if (st.isDirectory()) {
    const cssFiles = collectCssFiles(abs);
    const tailwindConfigText = readTailwindConfig(abs);
    if (cssFiles.length === 0 && !tailwindConfigText) {
      throw new Error(`no .css/.html files or tailwind.config under ${abs}`);
    }
    const cssText = cssFiles.map((f) => cssFromFile(f)).join("\n\n");
    return { cssText, tailwindConfigText, sourceLabel: basename(abs), sourceType: "local", defaultName: titleize(basename(abs)) };
  }
  // A tailwind.config passed directly is a config, not CSS.
  if (TAILWIND_CONFIG_NAMES.includes(basename(abs))) {
    return {
      cssText: "",
      tailwindConfigText: readFileSync(abs, "utf8"),
      sourceLabel: basename(abs),
      sourceType: "local",
      defaultName: titleize(basename(abs, extname(abs))),
    };
  }
  // A .json file → a shadcn registry item.
  if (/\.json$/i.test(abs)) {
    const registry = parseShadcnRegistry(readFileSync(abs, "utf8"));
    if (!registry) {
      throw new Error(`${basename(abs)} is not a shadcn registry item (no cssVars).`);
    }
    return shadcnResolved(registry, basename(abs), basename(abs, extname(abs)));
  }
  const cssText = cssFromFile(abs);
  return { cssText, sourceLabel: basename(abs), sourceType: "local", defaultName: titleize(basename(abs, extname(abs))) };
}

/** Find + read a tailwind.config.{ts,js,mjs,cjs} under `dir` (root-first, shallow). */
function readTailwindConfig(dir) {
  const found = findTailwindConfig(dir);
  try {
    return found ? readFileSync(found, "utf8") : null;
  } catch {
    return null;
  }
}

function findTailwindConfig(dir, depth = 0) {
  if (depth > 3) return null;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  // Prefer a config at the current level (tailwind config lives at repo root).
  for (const name of TAILWIND_CONFIG_NAMES) {
    if (entries.some((e) => e.isFile() && e.name === name)) return join(dir, name);
  }
  for (const e of entries) {
    if (e.name.startsWith(".") || e.name === "node_modules" || e.name === "dist" || e.name === "build") continue;
    if (e.isDirectory()) {
      const found = findTailwindConfig(join(dir, e.name), depth + 1);
      if (found) return found;
    }
  }
  return null;
}

/** Read a file as CSS — extract <style> blocks if it is HTML. */
function cssFromFile(file) {
  const raw = readFileSync(file, "utf8");
  if (/\.html?$/i.test(file)) return extractStyleBlocksFromHtml(raw);
  return raw;
}

/** Shallow-ish scan (depth ≤ 3) for .css and .html files, skipping noise dirs. */
function collectCssFiles(dir, depth = 0, acc = []) {
  if (depth > 3 || acc.length > 40) return acc;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return acc;
  }
  for (const e of entries) {
    if (e.name.startsWith(".") || e.name === "node_modules" || e.name === "dist" || e.name === "build") continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) collectCssFiles(full, depth + 1, acc);
    else if (/\.(css|html?)$/i.test(e.name)) acc.push(full);
  }
  return acc;
}

async function resolveUrlCss(url) {
  const html = await fetchText(url);
  // A registry endpoint may serve shadcn JSON without a `.json` suffix.
  const maybeShadcn = parseShadcnRegistry(html);
  if (maybeShadcn) {
    let h = url;
    try {
      h = new URL(url).hostname.replace(/^www\./, "");
    } catch {
      /* keep raw */
    }
    return shadcnResolved(maybeShadcn, `shadcn:${h}`, h.split(".")[0]);
  }
  const inline = extractStyleBlocksFromHtml(html);
  const links = extractStylesheetLinks(html).slice(0, MAX_STYLESHEETS);
  const sheets = [];
  for (const href of links) {
    let abs;
    try {
      abs = new URL(href, url).toString();
    } catch {
      continue;
    }
    try {
      sheets.push(await fetchText(abs));
    } catch {
      /* one stylesheet failing is non-fatal */
    }
  }
  const cssText = [inline, ...sheets].filter(Boolean).join("\n\n");
  let host = url;
  try {
    host = new URL(url).hostname.replace(/^www\./, "");
  } catch {
    /* keep raw */
  }
  return { cssText, sourceLabel: host, sourceType: "url", defaultName: titleize(host.split(".")[0]) };
}

/**
 * github:owner/repo[@branch] — list the tree via the public GitHub API, fetch
 * the .css files (capped), concat. Best-effort: unauthenticated, so large/rate-
 * limited repos may fail — the error guides the user to clone + `--from <dir>`.
 */
async function resolveGithubCss(spec) {
  const m = spec.match(/^([^/]+)\/([^@/]+)(?:@(.+))?$/);
  if (!m) throw new Error(`bad github spec "${spec}" — expected github:owner/repo[@branch]`);
  const [, owner, repo, branchArg] = m;
  const branch = branchArg || (await defaultBranch(owner, repo));
  const treeUrl = `https://api.github.com/repos/${owner}/${repo}/git/trees/${branch}?recursive=1`;
  const tree = JSON.parse(await fetchText(treeUrl, { json: true }));
  const blobs = (tree.tree || []).filter(
    (n) => n.type === "blob" && !/node_modules|dist\/|build\//i.test(n.path),
  );
  const cssPaths = blobs
    .filter((n) => /\.css$/i.test(n.path))
    .slice(0, MAX_STYLESHEETS)
    .map((n) => n.path);
  // Shallowest tailwind.config wins (the repo-root one, not a nested example).
  const twPath = blobs
    .filter((n) => TAILWIND_CONFIG_NAMES.includes(n.path.split("/").pop()))
    .map((n) => n.path)
    .sort((a, b) => a.split("/").length - b.split("/").length)[0];
  if (cssPaths.length === 0 && !twPath) {
    throw new Error(`no .css files or tailwind.config found in ${owner}/${repo}@${branch}`);
  }
  const sheets = [];
  for (const p of cssPaths) {
    try {
      sheets.push(await fetchText(`https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${p}`));
    } catch {
      /* skip */
    }
  }
  let tailwindConfigText = null;
  if (twPath) {
    try {
      tailwindConfigText = await fetchText(
        `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${twPath}`,
      );
    } catch {
      /* config fetch failing is non-fatal — fall back to CSS tokens */
    }
  }
  return {
    cssText: sheets.filter(Boolean).join("\n\n"),
    tailwindConfigText,
    sourceLabel: `github:${owner}/${repo}`,
    sourceType: "github",
    defaultName: titleize(repo),
  };
}

async function defaultBranch(owner, repo) {
  try {
    const meta = JSON.parse(await fetchText(`https://api.github.com/repos/${owner}/${repo}`, { json: true }));
    return meta.default_branch || "main";
  } catch {
    return "main";
  }
}

async function fetchText(url, { json = false } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: {
        "user-agent": "orion-design-import",
        accept: json ? "application/vnd.github+json" : "text/css,text/html,*/*",
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    const text = await res.text();
    if (text.length > MAX_BYTES) return text.slice(0, MAX_BYTES);
    return text;
  } finally {
    clearTimeout(timer);
  }
}

function titleize(s) {
  return String(s || "")
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}
