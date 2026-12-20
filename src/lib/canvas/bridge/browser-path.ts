/**
 * OrionBridge — browser-safe path primitives
 *
 * WHY THIS EXISTS (build-fix 2026-05-31): `handlers.ts` is statically reachable
 * from the client bundle (HtmlPreview → CanvasPanel → AppShell). Importing
 * `node:path` there makes the bundler resolve a Node builtin for the browser,
 * which fails the production build with `UnhandledSchemeError: Reading from
 * "node:path" is not handled by plugins`. These pure functions mirror the SMALL
 * subset of `node:path` the bridge handlers use (`resolve`, `join`, `sep`,
 * `extname`) WITHOUT importing any Node builtin, so the module is safe in the
 * renderer bundle.
 *
 * SEMANTICS: POSIX forward-slash. This is correct here because every renderer
 * path flows through `lib/path-service` / `lib/para/paths`, which build vault
 * paths with `/` exclusively (`getOrionRoot()` etc.). The bridge's vault-relative
 * inputs are additionally validated by `SafePathSchema` (rejects `\\`, absolute,
 * drive, UNC, URL schemes, NUL) before reaching these helpers. Output matches
 * `node:path.posix` byte-for-byte for the call patterns the handlers use — the
 * `assertWithinRoot` containment guard in `handlers.ts` and the FIND-012
 * byte-identity contract depend on that parity.
 *
 * @see ./handlers — the sole consumer (resolveMedia / vault.list / vault.readMedia)
 */

/** POSIX path separator. Mirrors `node:path.posix.sep`. */
export const sep = '/';

/**
 * Normalize a slash-joined path: collapse `.`/`..` and empty segments.
 * Mirrors the normalization step inside `node:path.posix.resolve`/`.normalize`.
 *
 * @param input - a `/`-joined path string.
 * @param isAbsolute - whether `input` is rooted at `/`.
 */
function normalizeSegments(input: string, isAbsolute: boolean): string {
  const out: string[] = [];
  for (const part of input.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (out.length > 0 && out[out.length - 1] !== '..') {
        out.pop();
      } else if (!isAbsolute) {
        out.push('..'); // a relative `..` that can't pop is preserved
      }
      // an absolute `..` that can't pop is discarded (cannot escape `/`)
      continue;
    }
    out.push(part);
  }
  const joined = out.join('/');
  if (isAbsolute) return '/' + joined;
  return joined === '' ? '.' : joined;
}

/**
 * Resolve a sequence of path segments into a normalized absolute path.
 * Mirrors `node:path.posix.resolve` for the bridge's call patterns, where the
 * FIRST segment is always an absolute vault path — so we never need a CWD.
 * (If no segment is absolute, the result is normalized but stays relative;
 * the bridge never exercises that branch.)
 */
export function resolve(...segments: string[]): string {
  let resolved = '';
  let isAbsolute = false;
  for (let i = segments.length - 1; i >= 0 && !isAbsolute; i--) {
    const seg = segments[i];
    if (!seg) continue;
    resolved = resolved ? `${seg}/${resolved}` : seg;
    isAbsolute = seg.startsWith('/');
  }
  return normalizeSegments(resolved, isAbsolute);
}

/**
 * Join path segments with `/` and normalize. Mirrors `node:path.posix.join`.
 */
export function join(...segments: string[]): string {
  const filtered = segments.filter((s) => s.length > 0);
  if (filtered.length === 0) return '.';
  const joined = filtered.join('/');
  return normalizeSegments(joined, joined.startsWith('/'));
}

/**
 * Return the extension of the path's basename, including the leading dot, or
 * `''` when there is none. Mirrors `node:path.posix.extname` (a leading-dot
 * dotfile like `.gitignore` has no extension).
 */
export function extname(p: string): string {
  const base = p.slice(p.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return '';
  return base.slice(dot);
}
