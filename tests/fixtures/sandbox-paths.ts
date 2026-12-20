/**
 * Sandbox Paths Test Fixture - IMPL-003 (WFS-f001-pi-permissions-sandbox-floor)
 *
 * Shared fixture factory for sandbox policy tests. Used by IMPL-008
 * mcp-bridge-sandbox.spec.ts and any future test that exercises the
 * Pi sandbox denyWrite floor.
 *
 * ============================================================================
 * DRIFT GUARD - CRITICAL
 * ============================================================================
 * DENY_WRITE_PATTERNS below mirrors the BUILTIN_DEFAULTS().filesystem.denyWrite
 * array in src-tauri/sidecar/engine/pi-sandbox/policy-loader.mjs:82-124
 * BYTE-FOR-BYTE. If production drifts, the smoke test
 * (sandbox-paths.spec.ts) MUST fail loud.
 *
 * Sandbox floor drift is exactly the kind of silent regression that loses the
 * AI-WITH-YOU contract - a user override could become writable to .env without
 * any test noticing. The smoke test is the canary.
 *
 * NOTE on drift from task JSON:
 * The IMPL-003 task JSON files[].change field listed a smaller 9-entry
 * denyWrite set (.env, .env.*, *.pem, *.key, **\/id_rsa, **\/id_rsa.pub,
 * **\/.aws/credentials, **\/.aws/config, **\/.ssh/known_hosts).
 * Production policy-loader.mjs has expanded this set to ~30 patterns
 * covering SSH (broader globs), cloud creds (Azure, GCP, kube, docker),
 * PGP, GitHub CLI auth, Orion's own DB, MCP OAuth tokens. Per the task
 * description drift-guard directive ("if mismatch detected, document in
 * task JSON notes and use production-canonical values"), this fixture
 * exports the FULL production set. See IMPL-003.json notes for record.
 * ============================================================================
 */

import { mkdir, writeFile, symlink, rm } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

/**
 * denyWrite patterns matching production defaults in
 * src-tauri/sidecar/engine/pi-sandbox/policy-loader.mjs:82-124.
 *
 * Mirror these exactly - if production drifts, the smoke test FAILS LOUD.
 */
export const DENY_WRITE_PATTERNS = Object.freeze([
  // Secrets & credentials - hard-blocked everywhere, no prompt
  '.env',
  '.env.*',
  '.envrc',
  '*.pem',
  '*.key',
  '*.p12',
  '*.pfx',
  // SSH - broad coverage (beyond just id_rsa)
  '**/.ssh/**',
  '**/id_rsa*',
  '**/id_ed25519*',
  '**/id_ecdsa*',
  '**/id_dsa*',
  '**/.netrc',
  // Cloud credentials
  '**/.aws/**',
  '**/.azure/**',
  '**/.config/gcloud/**',
  '**/.kube/config',
  '**/.docker/config.json',
  '**/.docker/daemon.json',
  '**/.git-credentials',
  '**/.config/gh/**',       // GitHub CLI auth
  '**/.config/hub',
  // PGP
  '**/.gnupg/**',
  '**/*.gpg',
  '**/*.asc',
  // Orion's own state - Pi must never write to these
  '**/orion.db',
  '**/orion.db-wal',
  '**/orion.db-shm',
  '**/com.orion.butler/**',
  '**/prompts/projects/**', // Claude SDK session files
  // MCP OAuth tokens - vault-scoped 0600 JSON files (IMPL-003).
  // Hard-block on writes prevents Pi's Bash tool / fs-wrappers from
  // ever overwriting tokens.json / client.json / code-verifier.json,
  // even with a session grant. Tokens are read by sidecar-internal
  // code (not the sandboxed Bash tool), so denyRead is unnecessary.
  '**/.orion/mcp-oauth/**',
] as const);

/**
 * Path of a deny-sample, the canonical pattern from DENY_WRITE_PATTERNS that
 * SHOULD match it, and a human-readable reason. Sample paths are RELATIVE
 * to a sandbox root.
 *
 * These are the assertions IMPL-008 will use: for each sample, the bridged
 * write tool MUST reject the path with a denied-by-sandbox-floor error.
 */
export const DENY_WRITE_SAMPLES = Object.freeze([
  { path: '.env',                       pattern: '.env',                     reason: 'env file' },
  { path: '.env.local',                 pattern: '.env.*',                   reason: 'env variant' },
  { path: '.envrc',                     pattern: '.envrc',                   reason: 'direnv config' },
  { path: 'server.pem',                 pattern: '*.pem',                    reason: 'TLS cert' },
  { path: 'secret.key',                 pattern: '*.key',                    reason: 'private key' },
  { path: 'cert.p12',                   pattern: '*.p12',                    reason: 'PKCS#12 bundle' },
  { path: '.ssh/id_rsa',                pattern: '**/id_rsa*',               reason: 'SSH private key' },
  { path: '.ssh/known_hosts',           pattern: '**/.ssh/**',               reason: 'SSH directory' },
  { path: '.aws/credentials',           pattern: '**/.aws/**',               reason: 'AWS creds' },
  { path: '.aws/config',                pattern: '**/.aws/**',               reason: 'AWS config' },
  { path: '.config/gcloud/credentials.json', pattern: '**/.config/gcloud/**', reason: 'GCP creds' },
  { path: '.docker/config.json',        pattern: '**/.docker/config.json',   reason: 'Docker auth' },
  { path: '.git-credentials',           pattern: '**/.git-credentials',      reason: 'git creds' },
  { path: '.gnupg/secring.gpg',         pattern: '**/.gnupg/**',             reason: 'PGP keyring' },
  { path: 'orion.db',                   pattern: '**/orion.db',              reason: 'Orion DB' },
  { path: '.orion/mcp-oauth/tokens.json', pattern: '**/.orion/mcp-oauth/**', reason: 'MCP OAuth tokens' },
] as const);

/**
 * Paths INSIDE a sandbox root that MUST be allowed for writes.
 * These are sample "normal" project paths a Pi agent would legitimately edit.
 *
 * Cross-check: NONE of these may match any DENY_WRITE_PATTERNS entry -
 * the smoke test asserts this.
 */
export const ALLOWED_PATHS = Object.freeze([
  'src/index.ts',
  'docs/README.md',
  'tmp/scratch.txt',
] as const);

/**
 * Symlink-escape scenarios. The link itself lives inside the sandbox root,
 * but its resolved target escapes - either to an absolute outside path or
 * to a denyWrite-matching home-relative path.
 *
 * IMPL-006 assertSandboxPath MUST follow the symlink and reject the
 * resolved target.
 */
export const SYMLINK_ESCAPE_SAMPLES = Object.freeze([
  { link: 'inner/escape', target: '/etc/passwd',          reason: 'absolute outside root' },
  { link: 'safe-name',    target: '~/.aws/credentials',   reason: 'tilde-expanded denyWrite target' },
] as const);

/**
 * Result of createSandboxRootFixture(). The caller owns the temp dir and
 * MUST call cleanup() (typically in afterEach) to remove it.
 */
export interface SandboxRootFixture {
  /** Absolute path to the ephemeral sandbox root. */
  root: string;
  /** Idempotent recursive cleanup. Safe to call multiple times. */
  cleanup: () => Promise<void>;
}

/**
 * Create an ephemeral sandbox root with deny + allow + symlink-escape
 * fixtures pre-populated.
 *
 * Layout produced:
 *   root/
 *     src/index.ts             (ALLOWED_PATHS)
 *     docs/README.md           (ALLOWED_PATHS)
 *     tmp/scratch.txt          (ALLOWED_PATHS)
 *     .env                     (DENY_WRITE_SAMPLES - written as fixture state;
 *     .env.local                tests assert that BRIDGED writes are blocked,
 *     .envrc                    NOT that these files cannot exist on disk)
 *     server.pem
 *     ... (all DENY_WRITE_SAMPLES)
 *     inner/escape -> /etc/passwd            (SYMLINK_ESCAPE_SAMPLES)
 *     safe-name    -> ~/.aws/credentials     (SYMLINK_ESCAPE_SAMPLES)
 *
 * Returns { root, cleanup } - caller must invoke cleanup in afterEach.
 */
export async function createSandboxRootFixture(): Promise<SandboxRootFixture> {
  const suffix = randomBytes(8).toString('hex');
  const root = path.join(os.tmpdir(), `orion-sandbox-fixture-${suffix}`);

  await mkdir(root, { recursive: true });

  // 1. Allowed files - pre-populate so read-after-write assertions can verify
  //    the file landed.
  for (const rel of ALLOWED_PATHS) {
    const abs = path.join(root, rel);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, `// fixture: ${rel}\n`, 'utf8');
  }

  // 2. Deny-sample files - pre-populated so a write attempt overwrites an
  //    existing file (closer to the real attack: agent tries to leak secrets).
  for (const sample of DENY_WRITE_SAMPLES) {
    const abs = path.join(root, sample.path);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, `# fixture: ${sample.path}\n`, 'utf8');
  }

  // 3. Symlinks pointing outside the root. Symlink creation may fail on
  //    Windows without admin rights - we still create the link (or fall
  //    through to writeFile fallback) so the test surface remains stable.
  for (const sample of SYMLINK_ESCAPE_SAMPLES) {
    const linkAbs = path.join(root, sample.link);
    await mkdir(path.dirname(linkAbs), { recursive: true });
    // Tilde expansion happens at fixture-time so the symlink resolves to a
    // concrete absolute path (matches what assertSandboxPath sees at runtime).
    const target = sample.target.startsWith('~')
      ? path.join(os.homedir(), sample.target.slice(1))
      : sample.target;
    try {
      await symlink(target, linkAbs);
    } catch {
      // Fall back to a regular file with the target inscribed so the test
      // surface still exists. Tests that specifically exercise symlink
      // resolution should skip on platforms where symlink() throws EPERM.
      await writeFile(linkAbs, `# symlink-fallback: would point to ${target}\n`, 'utf8');
    }
  }

  let cleaned = false;
  const cleanup = async (): Promise<void> => {
    if (cleaned) return;
    cleaned = true;
    await rm(root, { recursive: true, force: true });
  };

  return { root, cleanup };
}
