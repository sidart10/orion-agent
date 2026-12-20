/**
 * composePiToolMiddleware — build the Pi-engine tool middleware chain.
 *
 * Extracted from query/handler.mjs lines 2327-2377 (WFS-handler-decompose
 * step 8, plan §2 helper 4 sub-helper).
 *
 * The middleware chain wraps every Pi tool invocation:
 *   1. Env isolation — strip Orion-internal env vars from Bash subprocesses
 *      AND inject ORION_CLI_CONFIG so the orion CLI works inside Pi Bash.
 *   2. Project detection — emit projectContextChange events after write/edit
 *      under <vault>/Projects/<slug>/ or an `orion para create-entity --type
 *      project` bash run.
 *   3. Access-profile checks — Sandboxed prompts when approval is required;
 *      Unrestricted auto-allows ordinary tools while retaining hard floors
 *      and explicit blocks.
 *
 * Load-bearing details preserved:
 *   - Order matters. Env isolation must run BEFORE permission checks so
 *     the unset prefix is in place by the time the tool body executes.
 *   - Permission middleware is pushed in EVERY mode (P3.1 changed the old
 *     skip-on-bypass: skipping here made the bypass block-check unreachable).
 *     The Pi sandbox auto-denies AskUserQuestion for cron sessions
 *     (sessionType === 'cron') independently — see pi-sandbox/index.mjs.
 *   - FAILS CLOSED on composition failure (2026-07-03, WFS-mcp-server-catalog
 *     Revision 2 / Open Decision 7): the chain carries env isolation AND the
 *     permission layer for EVERY Pi tool, so a factory-import/composition
 *     failure THROWS and aborts the query upstream (the call site in
 *     engine/pi-session-host.mjs sits outside any try/catch — the handler's
 *     engine-error path surfaces it to the user). The old contract (return empty array,
 *     "non-fatal, tools unprotected") let all tools run with no permission
 *     enforcement.
 *
 * @typedef {Object} ComposePiToolMiddlewareCtx
 * @property {string} cliConfigPath
 * @property {string | null} vaultRoot                Or process.env.ORION_VAULT_ROOT
 * @property {object} options                         The original handleQueryInternal options
 * @property {string} conversationId
 * @property {string} requestId
 * @property {Function} [emit]                       Stable per-session turn delegate
 * @property {() => string} [getRequestId]           Stable per-session turn delegate
 * @property {Function} [boundCanUseTool]             F-001 IMPL-004 — closure
 *                                                    threaded into
 *                                                    applyPermissionMiddleware
 *                                                    (accepted there but not
 *                                                    called; see the call
 *                                                    site below).
 *                                                    Optional for
 *                                                    backward compat with
 *                                                    callers (e.g. some
 *                                                    tests) that omit it.
 * @property {Set<string>} [internalServers]          F-001 post-review H1 —
 *                                                    auto-trusted server
 *                                                    names (BAKED_IN +
 *                                                    dynamically-registered:
 *                                                    canvas / orion-tools /
 *                                                    exa / firecrawl /
 *                                                    plugins).
 *                                                    Optional for backward
 *                                                    compat.
 * @property {Set<string>} [externallyDefinedServers] P3.2 (G19) — names DEFINED
 *                                                    in external .mcp.json
 *                                                    config; the permission
 *                                                    middleware de-trusts
 *                                                    name-colliding entries
 *                                                    (no baked-in/internal
 *                                                    short-circuit). Optional
 *                                                    for backward compat.
 *
 * @returns {Promise<Array<unknown>>}                 Middleware list (may be empty)
 */
import { emit, log } from "../protocol/emit.mjs";
import { normalizePiAccessMode } from "../engine/pi-access-profile.mjs";

/**
 * @param {ComposePiToolMiddlewareCtx} ctx
 * @returns {Promise<Array<Function>>}
 */
export async function composePiToolMiddleware(ctx) {
  const {
    cliConfigPath,
    vaultRoot,
    options,
    conversationId,
    requestId,
    emit: turnEmit = emit,
    getRequestId = () => requestId,
    boundCanUseTool,
    internalServers,
    externallyDefinedServers,
    // Spec 5 (M16): turn-binding delegate returning the CURRENT turn's
    // ORION_CLI_CONFIG temp-file path. Optional — static cliConfigPath is
    // the fallback for callers without a binding.
    getCliConfigPath,
    getMediaCredsPath,
  } = ctx;
  const toolMiddleware = [];
  try {
    const {
      createEnvIsolationMiddleware,
      createProjectDetectMiddleware,
    } = await import("../engine/pi-hooks.mjs");
    const { applyPermissionMiddleware } = await import(
      "../engine/pi-permission-middleware.mjs"
    );

    // 1. Env isolation: strip Orion internal env vars from Bash commands
    //    + inject ORION_CLI_CONFIG export so `orion` CLI works in Pi Bash
    //    subprocesses. Spec 5 (M16): when the host threads a turn-binding
    //    getter, the path is resolved per EXECUTION so cached turns export
    //    the CURRENT turn's temp file, never the creation turn's unlinked
    //    one. The static path remains the fallback.
    toolMiddleware.push(
      createEnvIsolationMiddleware({
        cliConfigPath,
        getCliConfigPath,
        getMediaCredsPath,
      }),
    );

    // 2. Project detection: detect PARA project context from file paths.
    if (vaultRoot) {
      toolMiddleware.push(
        createProjectDetectMiddleware({
          emit: turnEmit,
          getRequestId,
          vaultRoot,
          conversationId,
          // #609 FM-A: the query's own project must not re-emit — a manifest
          // edit inside the current project used to trigger a same-project
          // "switch" that archived the live Pi transcript every turn.
          projectPath: options.projectPath || null,
          log,
        }),
      );
    }

    // 3. Access checks are present in both profiles so explicit blocks and
    //    platform hard floors remain effective in Unrestricted.
    const accessMode = normalizePiAccessMode(options.accessMode);
    const userAvailable =
      options.userAvailable !== false &&
      options.sessionType !== "cron" &&
      process.env.ORION_BOT_SESSION !== "1";
    const permissionWrapper = (tools) =>
      applyPermissionMiddleware(tools, {
        emit: turnEmit,
        getRequestId,
        accessMode,
        activeRules: options.toolAccessRules || [],
        // #587 Phase C2: bound by bindRunPolicyContextOptions from the
        // trusted authority.
        pathGrants: options.pathGrants || [],
        projectPath: options.projectPath || null,
        userAvailable,
        conversationId,
        log,
        // F-001 IMPL-004: the per-query closure-bound canUseTool
        // (build-permission-context.mjs). applyPermissionMiddleware accepts
        // it but does not call it: mcp__* decisions come from the shared
        // decideMcpToolPermission() in permissions/mcp-tool-decision.mjs.
        canUseTool: boundCanUseTool,
        // F-001 H1: forward the dynamically-registered trusted-server Set so
        // Pi's classifyMcpTool() auto-approves canvas / orion-tools / exa /
        // firecrawl / plugin-registered servers in addition to the
        // BAKED_IN_TRUSTED_SERVERS. Without it Pi would prompt-or-DB-lookup
        // for those servers.
        internalServers,
        // P3.2 (G19): reserved-name de-trust set, passed by reference.
        externallyDefinedServers,
      });
    toolMiddleware.push(permissionWrapper);

    log(
      `[pi-agent] Tool middleware: ${toolMiddleware.length} layers (accessMode=${accessMode})`,
    );
  } catch (mwErr) {
    // Fail CLOSED: this chain is the ONLY carrier of env isolation and
    // per-tool permission enforcement for Pi. Degrading to an empty list
    // means every tool (Bash included) runs unprotected — abort the query
    // instead and let the engine-error path surface it.
    log(
      `[pi-agent] Middleware init FAILED — failing query closed (tools would run unprotected): ${mwErr?.message}`,
    );
    throw new Error(
      `Pi tool middleware failed to initialize: ${mwErr?.message || mwErr}`,
      { cause: mwErr },
    );
  }
  return toolMiddleware;
}
