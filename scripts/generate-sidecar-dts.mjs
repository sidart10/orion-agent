#!/usr/bin/env node
// Sidecar .d.mts Type-Shim Generator
//
// WHY THIS EXISTS
// ---------------
// `src-tauri/` is `exclude`d from the root tsconfig, but test files under
// `tests/` import named members from `src-tauri/sidecar/**/*.mjs`. To give
// those imports types WITHOUT pulling the real `.mjs` sources (and their loose
// JSDoc-derived `object` types) into the test type-check program, every shimmed
// sidecar module gets a co-located `<name>.d.mts` declaring each export as
// `any`. A real `.d.mts` beats TypeScript's ambient `declare module '*/...'`
// resolution, so the co-located shim is the surface tests actually see.
//
// Those `.d.mts` files were originally generated once (WFS-test-debt-shim,
// 2026-04-30 / S5) and then drifted silently as the `.mjs` sources evolved —
// when a `.mjs` adds or renames an export and a test imports the new name,
// TypeScript emits TS2305 / TS2614 / TS2724. This script is the missing
// regeneration tool + CI drift guard.
//
// WHAT IT DOES
// ------------
// Discovers every existing co-located `.d.mts` under `src-tauri/sidecar/`
// (skipping `node_modules/`), parses the named exports of its sibling `.mjs`
// via the TypeScript compiler API, and rewrites the `.d.mts` with one
// `export const <name>: any;` per export.
//
// Discovery is "regenerate the shims that already exist" — it does NOT create a
// shim for every `.mjs`. To bring a NEW module under the shim, create an empty
// `<name>.d.mts` beside its `.mjs` and re-run `npm run generate:sidecar-dts`.
//
// EXPORT FORMS HANDLED (via the TS AST — not regex)
// -------------------------------------------------
//   export function f / export async function f / export function* f
//   export class C
//   export const A / export let B / export var C  (incl. `const a = 1, b = 2`
//                                                   and destructuring patterns)
//   export { a, b as c }            (named export block)
//   export { a, b as c } from './x.mjs'  (named re-export — re-exported name used)
//   export * as ns from './x.mjs'   (namespace re-export — `ns` is the export)
//
// `export default` is intentionally NOT emitted: the sidecar `.mjs` modules
// have no real default export, nothing default-imports them, and
// `esModuleInterop` synthesizes a default for any future default-import anyway.
//
// `export * from './x.mjs'` cannot be enumerated statically and is a hard
// error (no sidecar module currently uses it). Replace it with an explicit
// `export { ... } from` block, or extend this generator to resolve it.
//
// USAGE
// -----
//   node scripts/generate-sidecar-dts.mjs          # Regenerate all shims
//   node scripts/generate-sidecar-dts.mjs --check  # CI: fail if any shim stale

import { readdirSync, readFileSync, writeFileSync, existsSync } from 'fs'
import { join, resolve, dirname, relative } from 'path'
import { fileURLToPath } from 'url'
import ts from 'typescript'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')
const SIDECAR_DIR = join(ROOT, 'src-tauri', 'sidecar')

// ---------------------------------------------------------------------------
// Discovery — every co-located .d.mts under src-tauri/sidecar/ (no node_modules)
// ---------------------------------------------------------------------------

/**
 * Recursively collect absolute paths of every `*.d.mts` file under `dir`,
 * skipping any `node_modules/` directory.
 *
 * @param {string} dir
 * @param {string[]} acc
 * @returns {string[]}
 */
function findShimFiles(dir, acc = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue
      findShimFiles(join(dir, entry.name), acc)
    } else if (entry.isFile() && entry.name.endsWith('.d.mts')) {
      acc.push(join(dir, entry.name))
    }
  }
  return acc
}

// ---------------------------------------------------------------------------
// Export parsing (TypeScript compiler API)
// ---------------------------------------------------------------------------

/**
 * Collect identifier names from a binding name, descending into object/array
 * destructuring patterns (`export const { a, b } = ...`).
 *
 * @param {ts.BindingName} name
 * @param {string[]} out
 */
function collectBindingNames(name, out) {
  if (ts.isIdentifier(name)) {
    out.push(name.text)
  } else if (ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name)) {
    for (const el of name.elements) {
      if (ts.isBindingElement(el)) collectBindingNames(el.name, out)
    }
  }
}

/**
 * Parse the named exports of a `.mjs` module.
 *
 * @param {string} mjsPath absolute path to the `.mjs` source
 * @returns {{ names: string[], starReexports: string[] }}
 *   `names` — named exports in source order, de-duplicated, `default` excluded.
 *   `starReexports` — module specifiers of any `export * from` (unsupported).
 */
function parseNamedExports(mjsPath) {
  const src = readFileSync(mjsPath, 'utf-8')
  const sf = ts.createSourceFile(mjsPath, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)

  /** @type {string[]} */
  const names = []
  const seen = new Set()
  /** @type {string[]} */
  const starReexports = []

  const push = (name) => {
    if (!name || name === 'default' || seen.has(name)) return
    seen.add(name)
    names.push(name)
  }

  for (const stmt of sf.statements) {
    const modifiers = stmt.modifiers ?? []
    const isExported = modifiers.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    const isDefault = modifiers.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)

    if ((ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) && isExported) {
      // export function / async function / function* / class
      if (!isDefault && stmt.name) push(stmt.name.text)
    } else if (ts.isVariableStatement(stmt) && isExported) {
      // export const / let / var  (incl. multi-declarator + destructuring)
      for (const decl of stmt.declarationList.declarations) {
        const collected = []
        collectBindingNames(decl.name, collected)
        collected.forEach(push)
      }
    } else if (ts.isExportDeclaration(stmt)) {
      const clause = stmt.exportClause
      if (clause && ts.isNamedExports(clause)) {
        // export { a, b as c }   |   export { a } from './x.mjs'
        // el.name is the EXPORTED name (the `c` in `b as c`).
        for (const el of clause.elements) push(el.name.text)
      } else if (clause && ts.isNamespaceExport(clause)) {
        // export * as ns from './x.mjs'  — `ns` is a named export
        push(clause.name.text)
      } else if (!clause && stmt.moduleSpecifier) {
        // export * from './x.mjs'  — names cannot be enumerated statically
        starReexports.push(
          ts.isStringLiteral(stmt.moduleSpecifier)
            ? stmt.moduleSpecifier.text
            : '<non-literal specifier>',
        )
      }
    }
    // ts.isExportAssignment (`export default ...` / `export = ...`) is
    // intentionally ignored — see the header note on `export default`.
  }

  return { names, starReexports }
}

// ---------------------------------------------------------------------------
// Code generation
// ---------------------------------------------------------------------------

// Fixed, deterministic header — no timestamps or per-file notes, so `--check`
// is stable. Keep this in sync with HEADER_LINE_COUNT below if it changes.
const HEADER = [
  '// Test-only TypeScript type shim for the sibling .mjs module.',
  '// AUTO-GENERATED by scripts/generate-sidecar-dts.mjs — DO NOT EDIT.',
  '// Regenerate after changing the .mjs exports: npm run generate:sidecar-dts',
  '// Per the root-cause-clustering rule in AGENTS.md: structural fix that',
  '// gives test imports of the sibling .mjs an `any`-typed surface, without',
  '// pulling the real (loose JSDoc-typed) source into the test type-check',
  '// program. Runtime is the .mjs file; this declaration is type-only.',
]

/**
 * Render the full `.d.mts` content for a set of export names.
 *
 * @param {string[]} names
 * @returns {string}
 */
function renderShim(names) {
  const body =
    names.length > 0
      ? names.map((n) => `export const ${n}: any;`)
      : ['export {};'] // keep an exports-less module a valid ES module
  return [...HEADER, '', ...body].join('\n') + '\n'
}

/**
 * Extract the export names declared in an existing generated shim. Used only to
 * show an actionable added/removed diff in `--check` failures.
 *
 * @param {string} content
 * @returns {string[]}
 */
function extractDeclaredNames(content) {
  return [...content.matchAll(/^export const (\S+): any;$/gm)].map((m) => m[1])
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function main() {
  const isCheck = process.argv.includes('--check')

  const shimFiles = findShimFiles(SIDECAR_DIR).sort()
  if (shimFiles.length === 0) {
    console.error(`ERROR: no .d.mts shim files found under ${relative(ROOT, SIDECAR_DIR)}/`)
    process.exit(1)
  }

  /** @type {{file: string, added: string[], removed: string[]}[]} */
  const stale = []
  /** @type {string[]} */
  const missingSibling = []
  /** @type {{file: string, specifiers: string[]}[]} */
  const starErrors = []
  let written = 0

  for (const shimPath of shimFiles) {
    const mjsPath = shimPath.replace(/\.d\.mts$/, '.mjs')
    const shimRel = relative(ROOT, shimPath)

    if (!existsSync(mjsPath)) {
      missingSibling.push(shimRel)
      continue
    }

    const { names, starReexports } = parseNamedExports(mjsPath)
    if (starReexports.length > 0) {
      starErrors.push({ file: relative(ROOT, mjsPath), specifiers: starReexports })
    }

    const next = renderShim(names)
    const current = readFileSync(shimPath, 'utf-8')
    if (current === next) continue

    if (isCheck) {
      const before = new Set(extractDeclaredNames(current))
      const after = new Set(names)
      stale.push({
        file: shimRel,
        added: names.filter((n) => !before.has(n)),
        removed: [...before].filter((n) => !after.has(n)),
      })
    } else {
      writeFileSync(shimPath, next)
      written++
    }
  }

  // `export * from` cannot be shimmed correctly — fail loudly in either mode.
  if (starErrors.length > 0) {
    console.error('ERROR: `export * from` is not supported by the sidecar shim generator.')
    console.error('These modules re-export with `export *`, whose names cannot be')
    console.error('enumerated statically:')
    for (const e of starErrors) {
      console.error(`  ${e.file}  ->  export * from ${e.specifiers.join(', ')}`)
    }
    console.error('Fix: replace `export * from` with an explicit `export { ... } from`')
    console.error('block, or extend scripts/generate-sidecar-dts.mjs to resolve it.')
    process.exit(1)
  }

  // A shim whose sibling .mjs was deleted is stale debris — warn, never crash.
  if (missingSibling.length > 0) {
    console.warn(
      `WARN: ${missingSibling.length} .d.mts shim(s) have no sibling .mjs (delete them):`,
    )
    missingSibling.forEach((f) => console.warn(`  ${f}`))
  }

  if (isCheck) {
    if (stale.length > 0) {
      console.error(
        `ERROR: ${stale.length} sidecar .d.mts shim(s) are out of sync with their .mjs source:`,
      )
      for (const s of stale) {
        console.error(`  ${s.file}`)
        s.added.forEach((n) => console.error(`    + export present in .mjs but missing from shim: ${n}`))
        s.removed.forEach((n) => console.error(`    - shim declares an export the .mjs no longer has: ${n}`))
      }
      console.error('')
      console.error('Run `npm run generate:sidecar-dts` and commit the regenerated files.')
      process.exit(1)
    }
    console.log(`OK: all ${shimFiles.length} sidecar .d.mts shims are up to date.`)
    return
  }

  console.log(
    `Regenerated ${written} of ${shimFiles.length} sidecar .d.mts shim(s) ` +
      `(${shimFiles.length - written} already current).`,
  )
}

main()
