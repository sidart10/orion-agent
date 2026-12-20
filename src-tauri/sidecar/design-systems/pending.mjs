/**
 * D.4 — review-gated authoring seam (the AI-WITH-YOU authoring gate).
 *
 * `orion design import` no longer writes a live design system silently. It
 * STAGES a candidate under `<vault>/.orion/design-systems/.pending/<slug>/`
 * (auto-hidden from the loader — `scanLayer` skips `.`/`_` dirs), stamped with
 * provenance + the token-contract self-check. The user then PROMOTES it via the
 * Settings "Pending" section (accept → move into the live layer) or discards it
 * (reject → delete). The import PROPOSES; the user OWNS the promotion.
 *
 * Live write stays in import.mjs (`importDesignSystem`); this module is the
 * staging + accept/reject lifecycle on top of the same pure builders.
 */
import {
  mkdirSync,
  writeFileSync,
  readdirSync,
  readFileSync,
  existsSync,
  rmSync,
  renameSync,
} from "fs";
import { join } from "path";
import {
  userDesignSystemsDirFor,
  pendingDesignSystemsDirFor,
} from "../lib/paths.mjs";
import { buildDesignSystemFiles, slugify } from "./import.mjs";
import { validateTokens } from "./token-contract.mjs";

export { pendingDesignSystemsDirFor };

function requireVault(vaultRoot) {
  if (!vaultRoot || typeof vaultRoot !== "string") {
    throw new Error(
      "design-system staging: vaultRoot is required (no active vault).",
    );
  }
  return vaultRoot;
}

function safeJson(p) {
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

/** Compact, UI-friendly summary of the token-contract self-check. */
function summarizeSelfCheck(validation) {
  return {
    ok: !!validation.ok,
    errorCount: validation.errorCount || 0,
    warnCount: validation.warnCount || 0,
    issues: (validation.issues || [])
      .slice(0, 8)
      .map((i) => ({ token: i.token, severity: i.severity, message: i.message })),
  };
}

/**
 * Stage an imported brand as a PENDING candidate (not live). Writes the four
 * design-system files to `.pending/<slug>/`, with the manifest stamped
 * `importMode:'pending'` plus a `staged` block (source + capture report +
 * self-check + stagedAt) so the review UI shows provenance without re-running
 * the importer. Re-staging the same slug replaces the prior candidate.
 *
 * @param {{ slug?:string, name?:string, category?:string, sourceTokens:Array,
 *           source?:object, vaultRoot:string, stagedAt?:string }} opts
 * @returns {{ dir, slug, written:string[], report, bindings, selfCheck, manifest }}
 */
export function stageDesignSystemPending(opts = {}) {
  const vaultRoot = requireVault(opts.vaultRoot);
  const name = opts.name || "Imported Brand";
  const slug = opts.slug ? slugify(opts.slug) : slugify(name);
  const stagedAt = opts.stagedAt || new Date().toISOString();

  const built = buildDesignSystemFiles({
    slug,
    name,
    category: opts.category,
    sourceTokens: opts.sourceTokens,
    source: opts.source,
    importedAt: stagedAt,
  });

  const selfCheck = summarizeSelfCheck(
    validateTokens(Object.fromEntries(built.bindings.map((b) => [b.name, b.value]))),
  );

  const manifest = {
    ...built.manifest,
    importMode: "pending",
    staged: {
      source: opts.source || null,
      report: {
        grade: built.report.grade,
        score: built.report.score,
        coreSourceBacked: built.report.coreSourceBacked,
        coreTokens: built.report.coreTokens,
      },
      selfCheck,
      stagedAt,
    },
  };

  const files = {
    ...built.files,
    "manifest.json": JSON.stringify(manifest, null, 2) + "\n",
  };

  const dir = join(pendingDesignSystemsDirFor(vaultRoot), slug);
  // Re-importing the same slug replaces the prior candidate (no duplicates).
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const written = [];
  for (const [filename, content] of Object.entries(files)) {
    writeFileSync(join(dir, filename), content, "utf8");
    written.push(filename);
  }

  return {
    dir,
    slug,
    written,
    report: built.report,
    bindings: built.bindings,
    selfCheck,
    manifest,
  };
}

/**
 * List pending (staged) candidates with the provenance + self-check the review
 * UI renders. A candidate is valid only if it has DESIGN.md (same gate the
 * loader uses for live systems).
 * @param {string} vaultRoot
 * @returns {Array<{slug,id,name,category,source,report,selfCheck,stagedAt,dir}>}
 */
export function listPendingDesignSystems(vaultRoot) {
  const dir = pendingDesignSystemsDirFor(requireVault(vaultRoot));
  if (!existsSync(dir)) return [];
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const sysDir = join(dir, e.name);
    if (!existsSync(join(sysDir, "DESIGN.md"))) continue;
    const manifest = safeJson(join(sysDir, "manifest.json")) || {};
    const staged = manifest.staged || {};
    out.push({
      slug: e.name,
      id: manifest.id || e.name,
      name: manifest.name || e.name,
      category: manifest.category || null,
      source: staged.source || manifest.source || null,
      report: staged.report || null,
      selfCheck: staged.selfCheck || null,
      stagedAt: staged.stagedAt || null,
      dir: sysDir,
    });
  }
  return out.sort((a, b) => a.slug.localeCompare(b.slug));
}

/**
 * Promote a pending candidate to the live design-system layer. Moves
 * `.pending/<slug>/` → `<slug>/` and flips `importMode` pending→imported.
 * Refuses to clobber an existing live system of the same slug unless `force`.
 * @returns {{ slug:string, dir:string }}
 */
export function acceptPendingDesignSystem(vaultRoot, slug, { force = false } = {}) {
  const root = requireVault(vaultRoot);
  const cleanSlug = slugify(slug);
  const from = join(pendingDesignSystemsDirFor(root), cleanSlug);
  if (!existsSync(join(from, "DESIGN.md"))) {
    throw new Error(`No pending design system "${cleanSlug}".`);
  }
  const to = join(userDesignSystemsDirFor(root), cleanSlug);
  if (existsSync(to)) {
    if (!force) {
      throw new Error(
        `A design system "${cleanSlug}" already exists. Accept with force to replace it.`,
      );
    }
    rmSync(to, { recursive: true, force: true });
  }
  renameSync(from, to);

  // The promoted system is a normal imported system now.
  const manifestPath = join(to, "manifest.json");
  const manifest = safeJson(manifestPath);
  if (manifest) {
    manifest.importMode = "imported";
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
  }
  return { slug: cleanSlug, dir: to };
}

/**
 * Discard a pending candidate. Idempotent.
 * @returns {{ slug:string, removed:boolean }}
 */
export function rejectPendingDesignSystem(vaultRoot, slug) {
  const root = requireVault(vaultRoot);
  const cleanSlug = slugify(slug);
  const dir = join(pendingDesignSystemsDirFor(root), cleanSlug);
  if (!existsSync(dir)) return { slug: cleanSlug, removed: false };
  rmSync(dir, { recursive: true, force: true });
  return { slug: cleanSlug, removed: true };
}
