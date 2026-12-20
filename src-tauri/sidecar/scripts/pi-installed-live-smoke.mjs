#!/usr/bin/env node

/**
 * Spec 8 (Phase C, C2) — explicit, authenticated live smoke against an
 * INSTALLED sidecar tree.
 *
 * Sibling of scripts/pi-live-tool-smoke.mjs, with one structural change:
 * every engine module resolves from the GIVEN --sidecar-root instead of a
 * relative source-tree path, so release verification can run this script
 * with the bundled Node binary against the .app's installed resources:
 *
 *   "$RES/node/bin/node" "$RES/sidecar/scripts/pi-installed-live-smoke.mjs" \
 *     --sidecar-root "$RES/sidecar" --model <provider/modelId> --confirm-network
 *
 * Deliberately excluded from normal CI: it performs one real tool canary
 * (normally two provider turns: tool request + final response)
 * using locally configured credentials (double gate: --confirm-network AND
 * ORION_PI_LIVE_SMOKE=1). It prints only a sanitized contract result and
 * never prints credential material or provider payloads.
 *
 * Transport ownership (Spec 8): the smoke enters through the SAME
 * allowlisted lifecycle path as production Pi queries — runPiAgentQuery
 * (engine/pi-query-lifecycle.mjs) — never a raw simple-completion transport
 * (the pi-transport-ownership source scan gates this file by name).
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const TOOL_NAME = 'orion_installed_canary'
const NONCE = 'orion-pi-installed-live-smoke'
const FINAL_MARKER = 'LIVE_OK'
const DEFAULT_TIMEOUT_MS = 120_000
const BLOCKED_CREDENTIALS_EXIT = 78

function isCredentialBlock(error) {
  const code = String(error?.code ?? '')
  const text = `${code}\n${error?.message ?? error}`
  return (
    code === 'ORION_ANTHROPIC_NO_TRANSPORT' ||
    /authentication required|not authenticated|unauthori[sz]ed|invalid api key|no (?:configured )?(?:api key|credential)|missing (?:api key|credential)|oauth[^\n]*(?:expired|missing|invalid)|credential[^\n]*(?:expired|missing|invalid)|\b401\b/i.test(
      text,
    )
  )
}

function parseArgs(argv) {
  const result = { model: null, sidecarRoot: null, json: false, confirmNetwork: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--model') result.model = argv[++index] ?? null
    else if (arg === '--sidecar-root') result.sidecarRoot = argv[++index] ?? null
    else if (arg === '--json') result.json = true
    else if (arg === '--confirm-network') result.confirmNetwork = true
    else throw new Error(`Unknown argument: ${arg}`)
  }
  return result
}

/**
 * Resolve pi-ai's compat entry from the INSTALLED sidecar root — nested
 * shrinkwrapped copy first (the copy pi-coding-agent actually loads),
 * hoisted sibling second. Mirrors pi-runtime-contract-canary.mjs.
 */
function resolveCompatEntry(sidecarRoot) {
  const candidates = [
    join(
      sidecarRoot,
      'node_modules',
      '@earendil-works',
      'pi-coding-agent',
      'node_modules',
      '@earendil-works',
      'pi-ai',
      'dist',
      'compat.js',
    ),
    join(sidecarRoot, 'node_modules', '@earendil-works', 'pi-ai', 'dist', 'compat.js'),
  ]
  const entry = candidates.find((candidate) => existsSync(candidate))
  if (!entry) {
    throw new Error(`Missing Pi AI package under the explicit sidecar root: ${sidecarRoot}`)
  }
  return entry
}

async function importFromSidecarRoot(sidecarRoot, relPath) {
  const abs = join(sidecarRoot, ...relPath.split('/'))
  if (!existsSync(abs)) {
    throw new Error(`Missing engine module under the explicit sidecar root: ${abs}`)
  }
  return import(pathToFileURL(abs).href)
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (!args.confirmNetwork || process.env.ORION_PI_LIVE_SMOKE !== '1') {
    throw new Error(
      'Installed live smoke requires --confirm-network and ORION_PI_LIVE_SMOKE=1',
    )
  }
  if (!args.sidecarRoot) {
    throw new Error('--sidecar-root <path to installed sidecar> is required')
  }
  const sidecarRoot = resolve(args.sidecarRoot)

  // Every module resolves from the INSTALLED sidecar — never the source
  // checkout of whoever launched this script.
  const [
    compat,
    modelRegistryModule,
    extraModelsModule,
    containmentModule,
    modelRouterModule,
  ] =
    await Promise.all([
      import(pathToFileURL(resolveCompatEntry(sidecarRoot)).href),
      importFromSidecarRoot(sidecarRoot, 'engine/pi-model-registry.mjs'),
      importFromSidecarRoot(sidecarRoot, 'engine/pi-extra-models.mjs'),
      importFromSidecarRoot(sidecarRoot, 'engine/pi-provider-containment.mjs'),
      importFromSidecarRoot(sidecarRoot, 'engine/model-router.mjs'),
    ])
  const { getModel, Type } = compat
  const { getOrCreateModelRegistry, classifyOrionAnthropicTransport } = modelRegistryModule
  const { resolveExtraPiModel } = extraModelsModule
  const { assertPiProviderAllowed } = containmentModule
  const { routeModel } = modelRouterModule
  // Deliberately shaped so the pi-transport-ownership scan (b) SEES this
  // import — this file is an allowlisted lifecycle consumer (Spec 8 C2), not
  // a covert transport.
  const lifecycleEntry = join(sidecarRoot, 'engine', 'pi-query-lifecycle.mjs')
  if (!existsSync(lifecycleEntry)) {
    throw new Error(`Missing engine module under the explicit sidecar root: ${lifecycleEntry}`)
  }
  const { runPiAgentQuery } = await import(pathToFileURL(lifecycleEntry).href)

  const route = routeModel(args.model)
  if (route?.engine !== 'pi' || !route.provider || !route.modelId) {
    throw new Error(
      `Installed model-router did not resolve ${JSON.stringify(args.model)} to a Pi route`,
    )
  }
  const { provider, modelId } = route
  assertPiProviderAllowed(provider, { contextLabel: 'pi-installed-live-smoke' })

  const workDir = mkdtempSync(join(tmpdir(), 'orion-pi-installed-live-smoke-'))
  // The production Rust parent always forwards this. The standalone smoke
  // supplies an isolated equivalent so it exercises the same lifecycle rather
  // than failing on intentionally absent desktop-process configuration.
  process.env.ORION_APP_DATA_DIR ||= workDir
  try {
    const { modelRegistry, authStorage } = getOrCreateModelRegistry()
    // Spec 9 Task 16: ask the registry's own classifier BEFORE the lookup, so
    // an owner with no credentials staged gets BLOCKED_CREDENTIALS (exit 78)
    // rather than a bare FAIL. Until Spec 9 the ORION_PI_ONLY flag forced
    // orion-anthropic registration, so an unstaged transport surfaced as the
    // typed ORION_ANTHROPIC_NO_TRANSPORT that isCredentialBlock() recognises.
    // With the flag gone, registration is skipped instead and the failure fell
    // through to the generic "Model is not available" miss below — which reads
    // as a broken runtime. A receipt that cannot tell "no credentials staged"
    // from "runtime broken" is not a proof.
    if (provider === 'orion-anthropic' && typeof classifyOrionAnthropicTransport === 'function') {
      const transport = classifyOrionAnthropicTransport(process.env)
      if (transport.code) {
        const blocked = new Error(transport.message)
        blocked.code = transport.code
        throw blocked
      }
    }
    const model =
      modelRegistry.find(provider, modelId) ||
      getModel(provider, modelId) ||
      resolveExtraPiModel(provider, modelId)
    if (!model) throw new Error(`Model is not available in the pinned Pi runtime: ${args.model}`)

    const configuredCredential = authStorage.get(provider)
    if (!modelRegistry.hasConfiguredAuth(model) && !configuredCredential) {
      throw new Error(`No configured credential is available for provider: ${provider}`)
    }

    let toolExecutions = 0
    let nonceMatched = false
    const tool = {
      name: TOOL_NAME,
      label: 'Orion Installed Canary',
      description: 'Return the supplied nonce exactly.',
      parameters: Type.Object({ nonce: Type.String() }),
      async execute(_toolCallId, toolArgs) {
        toolExecutions += 1
        nonceMatched = toolArgs.nonce === NONCE
        return {
          content: [{ type: 'text', text: `CANARY:${toolArgs.nonce}` }],
          details: { nonceMatched: toolArgs.nonce === NONCE },
        }
      },
    }
    const events = []
    let closeActiveQuery = null
    const timeout = new Promise((_, reject) => {
      const handle = setTimeout(() => {
        closeActiveQuery?.()
        reject(new Error(`Installed live smoke timed out after ${DEFAULT_TIMEOUT_MS}ms`))
      }, DEFAULT_TIMEOUT_MS)
      handle.unref?.()
    })
    const result = await Promise.race([
      runPiAgentQuery({
        route,
        prompt:
          `Call ${TOOL_NAME} exactly once with nonce ${NONCE}. ` +
          `After receiving the tool result, reply exactly ${FINAL_MARKER}.`,
        orionSystemPrompt:
          'You are a production transport canary. Follow the user request exactly.',
        // This proof canary must have exactly one effect-capable surface: the
        // nonce tool above. An explicit empty override prevents Pi from
        // constructing the normal read/write/edit/bash base tools when the
        // smoke runs outside the desktop sandbox.
        baseToolsOverride: [],
        customTools: [tool],
        emit: (event) => events.push(event),
        id: 'orion-pi-installed-live-smoke',
        options: { effort: 'low' },
        startTime: performance.now(),
        setActiveQuery(_id, query) {
          closeActiveQuery = typeof query?.close === 'function' ? () => query.close() : null
        },
        deleteActiveQuery() {
          closeActiveQuery = null
        },
        generateTitle: async () => {},
        checkBalanceWarning: () => {},
        getTurnCount: () => 0,
        getAndIncrementTurn: () => 1,
        langfuseDeps: { enabled: false, startObservation: null },
        cwd: workDir,
        skillsPaths: [],
        vaultRoot: null,
        conversationId: null,
        isContinue: false,
        canUseTool: async () => ({ behavior: 'allow' }),
        sessionType: 'chat',
        sandboxEnabled: false,
      }),
      timeout,
    ])

    const errors = events.filter((event) => event?.type === 'error')
    const completes = events.filter((event) => event?.type === 'complete')
    const toolStartEvents = events.filter((event) => event?.type === 'toolStart')
    const canaryToolStarts = toolStartEvents.filter((event) => event?.name === TOOL_NAME).length
    const unexpectedToolStarts = toolStartEvents.length - canaryToolStarts
    // `toolStarts` is deliberately the TOTAL number of tool starts. Keeping
    // that meaning in the sanitized report makes the outer orchestrator's
    // exact-one assertion also prove that no non-canary tool ran.
    const toolStarts = toolStartEvents.length
    if (errors.length > 0 || result?.errorCode) {
      const first = errors[0]
      const lifecycleError = new Error(
        `${first?.code ?? result?.errorCode ?? 'PI_AGENT_ERROR'}: ` +
          `${first?.message ?? 'The Orion lifecycle returned a provider or runtime error'}`,
      )
      lifecycleError.code = first?.code ?? result?.errorCode ?? 'PI_AGENT_ERROR'
      throw lifecycleError
    }
    if (
      toolExecutions !== 1 ||
      toolStarts !== 1 ||
      canaryToolStarts !== 1 ||
      unexpectedToolStarts !== 0 ||
      !nonceMatched
    ) {
      throw new Error(
        `Tool-call contract failed (executions=${toolExecutions}, starts=${toolStarts}, ` +
          `canaryStarts=${canaryToolStarts}, unexpectedStarts=${unexpectedToolStarts}, ` +
          `nonceMatched=${nonceMatched})`,
      )
    }
    if (completes.length !== 1) {
      throw new Error(`Expected one terminal complete event, received ${completes.length}`)
    }
    if (result?.responseText?.trim() !== FINAL_MARKER) {
      throw new Error('The provider completed the tool call but did not return the final marker')
    }

    const report = {
      schemaVersion: 1,
      ok: true,
      // Spec 9 Task 16: was `piOnly: process.env.ORION_PI_ONLY === '1'` — a flag
      // Task 10 removed, so it reported `false` on every run and proved
      // nothing. `engine` comes from the resolved route, so the receipt now
      // records WHICH runtime actually served the turn.
      engine: route.engine,
      sidecarRoot,
      selectedModel: args.model,
      provider,
      modelId,
      toolExecutions,
      toolStarts,
      errorEvents: errors.length,
      completeEvents: completes.length,
      finalMarker: true,
    }
    await new Promise((resolveWrite) => {
      process.stdout.write(`${JSON.stringify(report)}\n`, resolveWrite)
    })
  } finally {
    rmSync(resolve(workDir), { recursive: true, force: true })
  }
}

main().then(
  () => process.exit(0),
  (error) => {
    const credentialBlocked = isCredentialBlock(error)
    process.stderr.write(
      credentialBlocked
        ? 'Pi installed live smoke blocked: configured provider credentials are unavailable\n'
        : `Pi installed live smoke failed: ${error?.message ?? String(error)}\n`,
      () => process.exit(credentialBlocked ? BLOCKED_CREDENTIALS_EXIT : 1),
    )
  },
)
