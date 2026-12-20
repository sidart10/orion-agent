/**
 * TokenStorage — vault-scoped 0600 JSON file storage for MCP OAuth credentials.
 *
 * D1 storage decision (PLAN-mcp-http-oauth, IMPL-003):
 *   {vault}/.orion/mcp-oauth/<server>/{tokens.json, client.json, code-verifier.json}
 *   - Mode 0600 on every file (owner read/write only)
 *   - Parent dir mode 0700
 *   - Atomic writes via write-temp-then-rename
 *   - Path resolution uses requireVaultRoot() — fails loud if no vault active
 *     (docs/architecture/vault-directory-conventions.md rule)
 *
 * Why three files (instead of one):
 *   The SDK's OAuthClientProvider interface treats tokens, client info, and the
 *   PKCE code verifier as independent lifecycle units. Splitting lets us delete
 *   each granularly without touching the others. In particular,
 *   `clearCodeVerifier()` is a one-shot called after exchange (RFC 7636 §4.5),
 *   while `clear()` is the full disconnect that nukes the directory.
 *
 * Why split clear() into clear/clearTokens/clearClient/clearCodeVerifier (P0-15):
 *   The SDK's `auth.js` auto-fires `provider.invalidateCredentials(scope)` on
 *   InvalidGrantError with scope ∈ {'tokens', 'client', 'verifier', 'all'}.
 *   The provider routes each scope to the matching `clear*()` method. The
 *   manager NEVER calls these methods directly — all credential cleanup goes
 *   through `invalidateCredentials` (single source of truth, no double-fire).
 *
 * Why "undefined" not "null" on missing reads:
 *   The SDK distinguishes "no token yet" (undefined) from "explicit null". The
 *   `OAuthClientProvider` interface returns `Promise<X | undefined>`, so we
 *   match that shape.
 *
 * Why all clear*() are idempotent:
 *   The SDK may auto-invalidate AFTER user-driven disconnect, or vice versa.
 *   Idempotent clears (ENOENT swallowed) make these orderings safe.
 *
 * Why sync I/O:
 *   Matches the existing sidecar pattern (handler.mjs writes CLI config sync
 *   for predictable per-query teardown). The SDK's storage interface is async
 *   but tolerates sync internals — we just wrap in async functions.
 *
 * @module engine/mcp-oauth/token-storage
 */

import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'fs';
import { randomBytes } from 'node:crypto';
import { join } from 'path';

import { requireVaultRoot } from '../../lib/paths.mjs';
import { McpToolError } from '../mcp-bridge.mjs';

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

const TOKENS_FILE = 'tokens.json';
const CLIENT_FILE = 'client.json';
const VERIFIER_FILE = 'code-verifier.json';

/**
 * Per-server vault-scoped token store.
 *
 * @example
 *   const store = new TokenStorage({ serverName: 'linear' });
 *   await store.writeTokens({ access_token: '...', refresh_token: '...' });
 *   const tokens = await store.readTokens(); // -> { access_token: '...' }
 *   await store.clearCodeVerifier();         // idempotent
 *   await store.clear();                     // full disconnect
 */
export class TokenStorage {
  /**
   * @param {object} opts
   * @param {string} [opts.vaultRoot]  - Optional override; defaults to
   *                                     requireVaultRoot(). Tests pass an
   *                                     explicit tmp path; production code
   *                                     should let it default.
   * @param {string}   opts.serverName - MCP server identifier (sanitized for
   *                                     filesystem — caller responsibility).
   * @param {Function} [opts.log]      - Logger; ignored for sensitive content.
   *                                     Token contents are NEVER logged.
   */
  constructor({ vaultRoot, serverName, log } = {}) {
    if (!serverName || typeof serverName !== 'string') {
      throw new McpToolError('TokenStorage: serverName is required', {
        code: 'OAUTH_STORAGE_BAD_ARG',
        source: 'mcp-oauth',
        retryable: false,
      });
    }

    // Resolve vault root: explicit override (tests) > requireVaultRoot()
    // (production). vault-directory-conventions.md rule: requireVaultRoot
    // returns null when no vault is active — we throw a clear error.
    const root = vaultRoot ?? requireVaultRoot();
    if (!root) {
      throw new McpToolError(
        'TokenStorage: no active vault — sign in before using MCP OAuth',
        {
          code: 'OAUTH_STORAGE_NO_VAULT',
          source: 'mcp-oauth',
          retryable: false,
        },
      );
    }

    this.serverName = serverName;
    this.vaultRoot = root;
    this.dir = join(root, '.orion', 'mcp-oauth', serverName);
    this.tokensPath = join(this.dir, TOKENS_FILE);
    this.clientPath = join(this.dir, CLIENT_FILE);
    this.verifierPath = join(this.dir, VERIFIER_FILE);
    this._log = typeof log === 'function' ? log : () => {};
  }

  // -------------------------------------------------------------------------
  // Reads — return undefined when file is missing (matches SDK contract)
  // -------------------------------------------------------------------------

  /** @returns {Promise<object|undefined>} */
  async readTokens() {
    return readJson(this.tokensPath);
  }

  /** @returns {Promise<object|undefined>} */
  async readClient() {
    return readJson(this.clientPath);
  }

  /**
   * Read the PKCE code verifier.
   *
   * Stored as `{ verifier: '<string>' }` in JSON (rather than raw text) so
   * future fields (timestamp, attempt count) can be added without a migration.
   *
   * @returns {Promise<string|undefined>}
   */
  async readCodeVerifier() {
    const obj = readJson(this.verifierPath);
    if (obj === undefined) return undefined;
    if (typeof obj !== 'object' || obj === null || typeof obj.verifier !== 'string') {
      throw new McpToolError(
        `Corrupt OAuth code-verifier file at ${this.verifierPath}`,
        {
          code: 'OAUTH_STORAGE_CORRUPT',
          source: 'mcp-oauth',
          retryable: false,
        },
      );
    }
    return obj.verifier;
  }

  // -------------------------------------------------------------------------
  // Writes — atomic temp+rename, mode 0600
  // -------------------------------------------------------------------------

  /**
   * Persist tokens.json — stamping an absolute expiry anchor.
   *
   * OAuth token responses carry only a RELATIVE `expires_in` (seconds).
   * Without an absolute anchor, readers cannot tell when the token dies:
   * claude-header-injection.mjs would treat it as non-expiring and inject a
   * stale Bearer forever (the 2026-06-12 "Claude model sees no Notion tools
   * one hour after connect" bug). Stamp the write time as `obtained_at`;
   * never overwrite an anchor the server itself provided.
   *
   * @param {object} tokens
   */
  async writeTokens(tokens) {
    ensureDir(this.dir);
    const needsAnchor =
      tokens &&
      typeof tokens === 'object' &&
      typeof tokens.expires_in === 'number' &&
      typeof tokens.obtained_at !== 'number' &&
      typeof tokens.expires_at !== 'number';
    atomicWriteJson(
      this.tokensPath,
      needsAnchor ? { ...tokens, obtained_at: Date.now() } : tokens,
    );
  }

  /** @param {object} info */
  async writeClient(info) {
    ensureDir(this.dir);
    atomicWriteJson(this.clientPath, info);
  }

  /** @param {string} verifier */
  async writeCodeVerifier(verifier) {
    if (typeof verifier !== 'string' || verifier.length === 0) {
      throw new McpToolError(
        'TokenStorage: code verifier must be a non-empty string',
        {
          code: 'OAUTH_STORAGE_BAD_ARG',
          source: 'mcp-oauth',
          retryable: false,
        },
      );
    }
    // RFC 7636 §4.1: code_verifier = 43*128unreserved. Storage does not
    // enforce length — the SDK generates compliant verifiers and the auth
    // server will reject malformed values with invalid_grant. We do reject
    // pathologically long inputs (>4096 chars) to bound disk usage from a
    // misbehaving caller, but otherwise stay storage-layer-only.
    if (verifier.length > 4096) {
      throw new McpToolError(
        `TokenStorage: code verifier length ${verifier.length} exceeds 4096-char ceiling`,
        {
          code: 'OAUTH_STORAGE_BAD_ARG',
          source: 'mcp-oauth',
          retryable: false,
        },
      );
    }
    ensureDir(this.dir);
    atomicWriteJson(this.verifierPath, { verifier });
  }

  // -------------------------------------------------------------------------
  // Granular clears — all idempotent (no throw when file/dir absent)
  // -------------------------------------------------------------------------

  /**
   * Delete ONLY tokens.json. Backs `invalidateCredentials('tokens')` from
   * SDK auth.js:153 (auto-fired on InvalidGrantError).
   */
  async clearTokens() {
    safeUnlink(this.tokensPath);
  }

  /**
   * Delete ONLY client.json. Backs `invalidateCredentials('client')` from
   * SDK auth.js:149. Next connect will re-DCR.
   */
  async clearClient() {
    safeUnlink(this.clientPath);
  }

  /**
   * Delete ONLY code-verifier.json. Granular cleanup for one-shot RFC 7636
   * §4.5 lifecycle — called after `saveTokens` or on flow rejection.
   * Backs `invalidateCredentials('verifier')`.
   */
  async clearCodeVerifier() {
    safeUnlink(this.verifierPath);
  }

  /**
   * Delete the entire {vault}/.orion/mcp-oauth/<server>/ directory recursively.
   * Used by `disconnect_oauth` (IMPL-006) AND backs
   * `invalidateCredentials('all')` from SDK auth.js. Idempotent.
   *
   * Note: `clear()` is NOT equivalent to
   * `clearTokens() + clearClient() + clearCodeVerifier()` — it also removes
   * the server-scoped directory itself.
   */
  async clear() {
    if (!existsSync(this.dir)) return;
    rmSync(this.dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Ensure the parent directory exists with mode 0700. mkdirSync(recursive)
 * is a no-op when the path already exists.
 *
 * Defensive chmod after mkdir: mkdirSync's `mode` only applies to NEWLY
 * created directories on POSIX. If the directory pre-existed at a looser
 * mode (e.g. user manually inspected the dir, or a prior install used
 * different perms), the listing of server names would leak. chmod is
 * idempotent and tightens existing dirs to 0700; failure on platforms
 * that don't support it is non-fatal.
 */
function ensureDir(dir) {
  mkdirSync(dir, { recursive: true, mode: DIR_MODE });
  try {
    chmodSync(dir, DIR_MODE);
  } catch {
    /* non-POSIX platform or chmod not permitted — leave as-is */
  }
}

/**
 * Read + JSON.parse a file, returning undefined when the file is missing.
 * On parse failure, throw a structured McpToolError.
 */
function readJson(path) {
  let raw;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') return undefined;
    throw new McpToolError(`Failed to read OAuth file at ${path}: ${err.message}`, {
      code: 'OAUTH_STORAGE_IO',
      source: 'mcp-oauth',
      retryable: false,
      cause: err,
    });
  }

  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new McpToolError(`Corrupt OAuth token file at ${path}`, {
      code: 'OAUTH_STORAGE_CORRUPT',
      source: 'mcp-oauth',
      retryable: false,
      cause: err,
    });
  }
}

/**
 * Atomic JSON write: stringify → write to `*.tmp` with 0600 → rename.
 *
 * Why temp+rename:
 *   `rename(2)` is atomic within a filesystem on POSIX. A crash mid-write
 *   leaves either the old contents (if the rename hasn't run) or the new
 *   contents (if it has) — never a half-written file. This matters for
 *   tokens.json: a corrupt file would force the user to re-auth.
 *
 * Why a unique-per-call tmp path:
 *   Two concurrent writers (improbable but possible if the manager triggers
 *   parallel refresh + save) would collide on a fixed `tokens.json.tmp`.
 *   pid + random suffix avoids the race; rename is still the atomic step.
 *   Random (instead of a module counter) eliminates module-scoped mutable
 *   state and is safe across re-imports/test isolation.
 *
 * On error, best-effort unlink the tmp file so we don't leak `.tmp` residue
 * on disk (P0-12 — sidecar crash recovery contract).
 */
function atomicWriteJson(finalPath, value) {
  const tmpPath = `${finalPath}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`;
  const json = JSON.stringify(value);

  try {
    writeFileSync(tmpPath, json, { mode: FILE_MODE });
    renameSync(tmpPath, finalPath);
  } catch (err) {
    // Best-effort: remove the tmp residue. Swallow errors here — the original
    // write/rename error is what the caller needs to see.
    try {
      unlinkSync(tmpPath);
    } catch {
      /* ignore */
    }
    throw new McpToolError(
      `Failed to write OAuth file at ${finalPath}: ${err.message}`,
      {
        code: 'OAUTH_STORAGE_IO',
        source: 'mcp-oauth',
        retryable: false,
        cause: err,
      },
    );
  }
}

/**
 * Idempotent unlink — swallows ENOENT so callers don't have to existsSync()
 * before calling. Other errors propagate as McpToolError.
 */
function safeUnlink(path) {
  try {
    unlinkSync(path);
  } catch (err) {
    if (err && err.code === 'ENOENT') return; // already gone
    throw new McpToolError(
      `Failed to remove OAuth file at ${path}: ${err.message}`,
      {
        code: 'OAUTH_STORAGE_IO',
        source: 'mcp-oauth',
        retryable: false,
        cause: err,
      },
    );
  }
}

// Re-export for tests that want to assert file modes via stat
export { FILE_MODE as TOKEN_STORAGE_FILE_MODE, DIR_MODE as TOKEN_STORAGE_DIR_MODE };
