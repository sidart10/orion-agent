#!/usr/bin/env node
/**
 * VAL-006a — Node sidecar extraction helper (PDF + HTML).
 *
 * Purely-local body extraction for the knowledge-substrate live index (AD3/AD5):
 *   - PDF  -> plain text via `unpdf` (a serverless pdf.js build; pure-JS, no JVM,
 *            no native/node-gyp deps).
 *   - HTML -> markdown via `readdown` (pure-JS: cmd-ts + linkedom).
 *
 * Invoked by the Rust queue worker as a SUBPROCESS, batched (N file paths per
 * call) to amortize node cold-start over a bulk migration:
 *
 *     node extract.mjs /vault/a.pdf /vault/b.html # absolute paths via argv only
 *
 * STDOUT CONTRACT (load-bearing — the Rust side parses this; see VAL-006b):
 *   A single JSON array, one entry per input path, in input order:
 *     [{ "path": "<abs path>", "text": "<extracted text|null>", "error": "<msg|null>" }]
 *   - On per-file success: text is a string, error is null.
 *   - On per-file failure: text is null, error is the message. Processing of the
 *     remaining files CONTINUES — one bad file never kills the batch.
 *   - Exit code 0 even when some entries carry errors.
 *   - Non-zero exit ONLY on a usage/IO catastrophe (bad stdin JSON, no paths).
 *   - Nothing but the JSON array is written to stdout; all logs go to stderr.
 *
 * No network, no proxy, no auth env — extraction is entirely local.
 */
import { readFile } from 'node:fs/promises';
import { extname, isAbsolute } from 'node:path';

const PDF_EXTS = new Set(['.pdf']);
const HTML_EXTS = new Set(['.html', '.htm', '.xhtml']);
const MAX_PATHS = 64;
const MAX_ARGV_BYTES = 128 * 1024;
const MAX_EXTRACTED_TEXT_BYTES = 16 * 1024 * 1024;

/** Log to stderr only — stdout is reserved for the JSON contract. */
function logErr(...args) {
  process.stderr.write(`[extract] ${args.join(' ')}\n`);
}

/** Extract plain text from a PDF file via unpdf (lazy-imported). */
async function extractPdf(path) {
  const { extractText, getDocumentProxy } = await import('unpdf');
  const bytes = await readFile(path);
  // unpdf wants a Uint8Array; Buffer is a Uint8Array subclass but pdf.js can
  // mutate/transfer the underlying buffer, so hand it a fresh standalone copy.
  const data = new Uint8Array(bytes);
  const pdf = await getDocumentProxy(data);
  const { text } = await extractText(pdf, { mergePages: true });
  return typeof text === 'string' ? text : String(text ?? '');
}

/** Convert an HTML file to markdown via readdown (lazy-imported). */
async function extractHtml(path) {
  const { readdown } = await import('readdown');
  const html = await readFile(path, 'utf8');
  const { markdown } = readdown(html);
  return markdown ?? '';
}

/** Extract one file; returns the stdout-contract entry (never throws). */
async function extractOne(path) {
  try {
    const ext = extname(path).toLowerCase();
    let text;
    if (PDF_EXTS.has(ext)) {
      text = await extractPdf(path);
    } else if (HTML_EXTS.has(ext)) {
      text = await extractHtml(path);
    } else {
      throw new Error(`unsupported extension: ${ext || '(none)'}`);
    }
    if (Buffer.byteLength(text, 'utf8') > MAX_EXTRACTED_TEXT_BYTES) {
      throw new Error(`extracted output exceeds ${MAX_EXTRACTED_TEXT_BYTES} bytes`);
    }
    return { path, text, error: null };
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    logErr(`failed ${path}: ${msg}`);
    return { path, text: null, error: msg };
  }
}

/** Resolve the bounded canonical-argv surface. Stdin path injection is forbidden. */
async function resolvePaths() {
  const argvPaths = process.argv.slice(2);
  if (argvPaths.length > MAX_PATHS) throw new Error(`too many input paths (max ${MAX_PATHS})`);
  const argvBytes = argvPaths.reduce((total, path) => total + Buffer.byteLength(path, 'utf8'), 0);
  if (argvBytes > MAX_ARGV_BYTES) throw new Error(`argv exceeds ${MAX_ARGV_BYTES} bytes`);
  if (!argvPaths.every((path) => typeof path === 'string' && isAbsolute(path))) {
    throw new Error('every input path must be absolute');
  }
  return argvPaths;
}

async function main() {
  let paths;
  try {
    paths = await resolvePaths();
  } catch (err) {
    // Usage / IO catastrophe — fail loud with non-zero exit.
    logErr(err.message);
    process.exit(2);
  }

  if (paths.length === 0) {
    logErr('no input paths (pass via argv or a JSON array on stdin)');
    process.exit(2);
  }

  const results = [];
  for (const path of paths) {
    // Sequential: extraction is CPU-bound (pdf.js) and the bulk job is already
    // batched at the Rust layer; sequential keeps memory flat over a 14k rebuild.
    results.push(await extractOne(path));
  }

  process.stdout.write(JSON.stringify(results));
}

main().catch((err) => {
  logErr(`fatal: ${err && err.stack ? err.stack : err}`);
  process.exit(1);
});
