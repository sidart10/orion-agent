/**
 * Pi Hooks - Engine-agnostic middleware for Pi agent tool execution
 *
 * Ports 3 hooks from the former Claude SDK hook system (removed, ADR-008) to
 * Pi-compatible middleware:
 * 1. Env isolation — Strip Orion internal env vars from Bash commands
 * 2. Project detect — Detect PARA project context changes from tool paths
 * 3. Lifecycle — Track turn count, emit session start/end events
 *
 * Architecture: Each middleware function takes an array of ToolDefinitions
 * and returns a modified array with wrapped execute() functions. Middleware
 * is composable via applyMiddleware().
 *
 * @module engine/pi-hooks
 */

import { ORION_INTERNAL_ENV_VARS } from '../query/handler.mjs';
import { basename, join } from 'path';
import { existsSync, readFileSync, realpathSync } from 'fs';
import { normalizePath } from '../lib/paths.mjs';
import { readManifest } from '../para/manifest-frontmatter.mjs';
import {
  isCreateEntityProjectCommand,
  extractResultText,
  parseCreateEntityOutput,
} from '../lib/para-project-detect.mjs';

// ─── 1. Env Isolation Middleware ─────────────────────────────────────────────

/**
 * Create env isolation middleware for Pi Bash tool.
 *
 * Wraps the Bash tool's execute() to prepend `unset <ORION_VARS>` to every
 * command. This prevents API keys, proxy URLs, and other internal env vars
 * from leaking into user-initiated Bash commands.
 *
 * When `cliConfigPath` is provided, appends an `export ORION_CLI_CONFIG=...`
 * line after the unset prefix so the `orion` CLI can locate its runtime
 * config from within Pi Bash subprocesses (Pi sessions have no child env
 * that sets this var).
 *
 * Pi replacement for query/handler.mjs createEnvIsolationHook() (legacy, from
 * the removed Claude Agent SDK runtime, ADR-008; no production caller).
 *
 * @param {object} [deps]
 * @param {string} [deps.cliConfigPath] - Absolute path to the ORION_CLI_CONFIG temp file
 * @param {string} [deps.mediaCredsPath] - Absolute path to the ORION_MEDIA_CREDS temp file
 * @returns {function(Array): Array} Middleware that transforms ToolDefinition[]
 */
export function createEnvIsolationMiddleware({
  cliConfigPath,
  getCliConfigPath,
  mediaCredsPath,
  getMediaCredsPath,
} = {}) {
  const unsetPrefix = `unset ${ORION_INTERNAL_ENV_VARS.join(' ')} 2>/dev/null || true\n`;
  // Spec 5 (M16): the path is resolved at EXECUTION time when a getter is
  // provided (host wires turnBinding.getCliConfigPath) — the factory runs
  // only on the creation turn, but the handler unlinks that turn's
  // orion-cli-<id>.json in its finally, so a factory-captured string would
  // make every CACHED turn's bash export a path to a deleted file
  // (shadowing the fresh env the child would inherit). The static
  // `cliConfigPath` remains for callers without a turn binding.
  const resolveCliConfigPath = () =>
    typeof getCliConfigPath === 'function' ? getCliConfigPath() : (cliConfigPath ?? null);
  const resolveMediaCredsPath = () =>
    typeof getMediaCredsPath === 'function'
      ? getMediaCredsPath()
      : (mediaCredsPath ?? null);

  return function envIsolationMiddleware(tools) {
    return tools.map(tool => {
      if (tool.name.toLowerCase() !== 'bash') return tool;

      const originalExecute = tool.execute;
      return {
        ...tool,
        async execute(toolCallId, params, signal, onUpdate, ctx) {
          // Prepend unset + optional export to the command parameter
          const modifiedParams = { ...params };
          if (modifiedParams.command) {
            const activeCliConfigPath = resolveCliConfigPath();
            const activeMediaCredsPath = resolveMediaCredsPath();
            const exportPrefix = activeCliConfigPath
              ? `export ORION_CLI_CONFIG=${JSON.stringify(activeCliConfigPath)}\n`
              : '';
            const mediaExportPrefix = activeMediaCredsPath
              ? `export ORION_MEDIA_CREDS=${JSON.stringify(activeMediaCredsPath)}\n`
              : '';
            modifiedParams.command =
              unsetPrefix +
              exportPrefix +
              mediaExportPrefix +
              modifiedParams.command;
            // IMPL-016-diag: trace that middleware ran and whether cliConfigPath
            // was present at factory-time. Visible via sidecar stderr / tauri:dev.
            try {
              // eslint-disable-next-line no-console
              console.error(`[pi-env-mw] bash command wrapped | cliConfigPath=${activeCliConfigPath ? 'SET:' + activeCliConfigPath : 'UNDEFINED'}`);
              // eslint-disable-next-line no-console
              console.error(`[pi-env-mw] final command prefix (first 280 chars): ${JSON.stringify(modifiedParams.command.slice(0, 280))}`);
            } catch { /* non-fatal */ }
          }
          return originalExecute.call(this, toolCallId, modifiedParams, signal, onUpdate, ctx);
        },
      };
    });
  };
}

// ─── 2. Project Detect Middleware ────────────────────────────────────────────

/**
 * Create project detection middleware for Pi tools.
 *
 * Two detection paths:
 *   1. Write/Edit tool calls touching a file under `<vault>/Projects/{slug}/`
 *   2. Bash tool calls running `orion para create-entity --type project`
 *      (CLI path — no file tool ever touches the manifest, so path 1 misses it)
 *
 * When detected, emits a projectContextChange event so the frontend can
 * auto-select the project.
 *
 * WIRE CONTRACT — the emitted object MUST carry the FLAT fields declared by
 * `SidecarEvent::ProjectContextChange` in src-tauri/src/sidecar/events.rs
 * (`id`, `projectPath`, `projectSlug`, `action`; all non-optional). A
 * mismatched shape does not throw anywhere — the registry reader
 * (`registry/routing.rs`) fails `serde_json::from_str`, logs
 * `event=parse_error`, and drops the line, so
 * the UI silently stops auto-switching. This producer previously emitted a
 * nested `{ project: { slug, name, path } }` and was dropped for exactly that
 * reason. `projectName`/`conversationId` are extra (the Rust variant has no
 * `deny_unknown_fields`, so serde ignores them) and match the field set of the
 * legacy hooks/project-detect-hook.mjs and hooks/project-auto-detect-hook.mjs
 * (removed Claude Agent SDK runtime, ADR-008; no production caller). Locked by
 * tests/unit/sidecar/engine/project-context-change-shape.spec.ts.
 *
 * @param {object} deps
 * @param {function} deps.emit - IPC emit function
 * @param {function} deps.getRequestId - Returns current request ID
 * @param {string|null} [deps.vaultRoot] - Vault root path (e.g., ~/Orion/vaults/{uid}/)
 * @param {string} [deps.conversationId] - Conversation ID carried on the emitted event
 * @param {function} [deps.log] - Logging function
 * @returns {function(Array): Array} Middleware that transforms ToolDefinition[]
 */
export function createProjectDetectMiddleware({
  emit,
  getRequestId,
  vaultRoot,
  conversationId = '',
  projectPath = null,
  log,
}) {
  // Track last detected project to avoid duplicate events
  let lastDetectedProject = null;

  // #609 FM-A: the query's OWN project never re-emits. Editing a manifest
  // inside the project a chat already belongs to used to fire
  // projectContextChange every turn, and the resulting same-project "switch"
  // archived the live Pi transcript. (The Rust command is also a no-op for
  // same-project switches now; this guard stops the churn at the source.)
  //
  // #613 review: `options.projectPath` arrives Rust-CANONICALIZED (symlinks
  // resolved, e.g. /var → /private/var) while the detect path is built from
  // the raw ORION_VAULT_ROOT env — a naive string compare was silently inert
  // under any symlinked vault, case variance, or Windows separators. Both
  // sides are therefore realpath'd, separator-normalized, and case-folded on
  // the case-insensitive-FS platforms before comparing; the project SLUG is
  // compared as a secondary signal when the own path has the vault
  // `Projects/<slug>` shape. Known limitation: a project bound via
  // `externalPath` presents its external dir here while manifest edits are
  // detected under the vault, so this source layer cannot match it — the
  // frontend no-dispatch and the in-transaction Rust no-op remain the
  // authoritative backstops for that class.
  const foldCase = (s) =>
    process.platform === 'win32' || process.platform === 'darwin'
      ? s.toLowerCase()
      : s;
  const canonicalPathKey = (p) => {
    if (typeof p !== 'string' || p.length === 0) return null;
    let resolved = p;
    try {
      resolved = realpathSync.native(p);
    } catch {
      // Path may not exist (or realpath may fail) — compare the raw string.
    }
    return foldCase(normalizePath(resolved).replace(/\/+$/, ''));
  };
  const ownProjectKey = canonicalPathKey(projectPath);
  const ownProjectSlugKey = (() => {
    if (!ownProjectKey) return null;
    const match = ownProjectKey.match(/\/projects\/([^/]+)$/i);
    return match ? match[1] : null;
  })();
  const isOwnProject = (detectedPath, detectedSlug) => {
    if (!ownProjectKey) return false;
    if (canonicalPathKey(detectedPath) === ownProjectKey) return true;
    return (
      ownProjectSlugKey !== null &&
      typeof detectedSlug === 'string' &&
      foldCase(detectedSlug) === ownProjectSlugKey
    );
  };

  /**
   * Resolve the PARA project a path belongs to.
   * Looks for /Projects/{slug}/ pattern in the path. Accepts either a file
   * inside the project or the project directory itself.
   *
   * @param {string} filePath
   * @returns {{ slug: string, path: string } | null}
   */
  function resolveProject(filePath) {
    if (!filePath || !vaultRoot) return null;

    // Match /Projects/{slug}/ in the path
    const projectsDir = join(vaultRoot, 'Projects');
    if (!filePath.startsWith(projectsDir)) return null;

    // Extract the project slug (first path segment after Projects/)
    const relative = filePath.slice(projectsDir.length + 1);
    const slug = relative.split(/[\\/]/)[0];
    if (!slug) return null;

    return { slug, path: join(projectsDir, slug) };
  }

  /**
   * Read a project's display name from its manifest (prefer new index.md over
   * legacy _meta.yaml): the `.name` field returned by readManifest.
   *
   * @param {string} entityDir
   * @returns {string|null}
   */
  function readProjectName(entityDir) {
    const indexMd = join(entityDir, 'index.md');
    const metaPath = existsSync(indexMd) ? indexMd : join(entityDir, '_meta.yaml');
    try {
      if (existsSync(metaPath)) {
        const content = readFileSync(metaPath, 'utf-8');
        const rawName = readManifest(content).data?.name;
        if (rawName !== undefined && rawName !== null) {
          return typeof rawName === 'string' ? rawName : String(rawName);
        }
      }
    } catch {
      // non-fatal
    }
    return null;
  }

  /**
   * Emit the flat projectContextChange event, deduped on slug.
   *
   * @param {{ slug: string, path: string, action: string }} project
   */
  function emitProjectContextChange({ slug, path, action }) {
    if (!slug || slug === lastDetectedProject) return;
    if (isOwnProject(path, slug)) {
      lastDetectedProject = slug;
      log?.(
        `[pi-hooks:project-detect] Skipped own-project ${action}: ${slug} (already assigned)`,
      );
      return;
    }
    lastDetectedProject = slug;
    emit({
      type: 'projectContextChange',
      id: getRequestId(),
      conversationId,
      projectPath: path,
      projectSlug: slug,
      projectName: readProjectName(path),
      action,
    });
    log?.(`[pi-hooks:project-detect] Project ${action}: ${slug} at ${path}`);
  }

  return function projectDetectMiddleware(tools) {
    const targetTools = new Set(['write', 'edit', 'bash']);

    return tools.map(tool => {
      if (!targetTools.has(tool.name.toLowerCase())) return tool;

      const originalExecute = tool.execute;
      return {
        ...tool,
        async execute(toolCallId, params, signal, onUpdate, ctx) {
          // Resolve the target BEFORE executing so `action` can distinguish a
          // brand-new project from a write into an existing one. Post-execute
          // the directory always exists, so this cannot be derived later.
          let preTarget = null;
          let preExisted = false;
          try {
            const filePath = params?.file_path || params?.path || null;
            preTarget = filePath ? resolveProject(filePath) : null;
            preExisted = preTarget ? existsSync(preTarget.path) : false;
          } catch {
            // non-fatal — fall through to the post-execute detection
          }

          // Execute the tool
          const result = await originalExecute.call(this, toolCallId, params, signal, onUpdate, ctx);

          // After execution, check for project context
          try {
            if (preTarget) {
              // Path 1: a file tool touched something inside a PARA project.
              emitProjectContextChange({
                ...preTarget,
                action: preExisted ? 'updated' : 'created',
              });
            } else if (isCreateEntityProjectCommand(params?.command)) {
              // Path 2: the orion CLI created the project — parse its stdout.
              // A failed command never prints the "(slug) → path" line, so a
              // successful parse doubles as the success guard.
              const info = parseCreateEntityOutput(extractResultText(result));
              if (info) {
                emitProjectContextChange({
                  slug: info.slug,
                  path: info.path,
                  action: 'created',
                });
              }
            }
          } catch (err) {
            log?.(`[pi-hooks:project-detect] Error (non-fatal): ${err?.message}`);
          }

          return result;
        },
      };
    });
  };
}

// ─── 3. Lifecycle Middleware ─────────────────────────────────────────────────

/**
 * Create lifecycle tracking middleware for Pi sessions.
 *
 * Tracks per-conversation turn counts and emits lifecycle events.
 * Pi has no native hook point like the removed Claude SDK's Stop hook,
 * so this middleware tracks tool calls as a proxy for turn activity.
 *
 * Pi replacement for the turn counting in hooks/lifecycle-hooks.mjs
 * createStopHook() (legacy, removed Claude SDK runtime, ADR-008; no production caller).
 *
 * @param {object} deps
 * @param {function} deps.emit - IPC emit function
 * @param {function} deps.getRequestId - Returns current request ID
 * @param {string|null} [deps.conversationId] - Conversation ID
 * @param {function} [deps.log] - Logging function
 * @returns {{ middleware: function(Array): Array, getTurnCount: () => number }}
 */
export function createLifecycleMiddleware({ emit, getRequestId, conversationId, log }) {
  let toolCallCount = 0;

  const middleware = function lifecycleMiddleware(tools) {
    return tools.map(tool => {
      const originalExecute = tool.execute;
      return {
        ...tool,
        async execute(toolCallId, params, signal, onUpdate, ctx) {
          toolCallCount++;
          return originalExecute.call(this, toolCallId, params, signal, onUpdate, ctx);
        },
      };
    });
  };

  return {
    middleware,
    getToolCallCount: () => toolCallCount,
  };
}

// ─── Middleware Composition ──────────────────────────────────────────────────

/**
 * Apply an array of middleware functions to a set of tools.
 *
 * Each middleware function takes ToolDefinition[] and returns ToolDefinition[].
 * Middlewares are applied in order (first middleware wraps innermost).
 *
 * @param {Array<import('@earendil-works/pi-coding-agent').ToolDefinition>} tools
 * @param {Array<function(Array): Array>} middlewares - Middleware functions
 * @returns {Array<import('@earendil-works/pi-coding-agent').ToolDefinition>}
 */
export function applyMiddleware(tools, middlewares) {
  let result = tools;
  for (const mw of middlewares) {
    if (typeof mw === 'function') {
      result = mw(result);
    }
  }
  return result;
}
