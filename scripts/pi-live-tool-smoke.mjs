#!/usr/bin/env node

/**
 * Explicit, authenticated live smoke for one Pi provider/model route.
 *
 * This is intentionally excluded from normal CI: it performs one real model
 * request using locally configured credentials. It prints only a sanitized
 * contract result and never prints credential material or provider payloads.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { getModel, Type } from '../src-tauri/sidecar/node_modules/@earendil-works/pi-coding-agent/node_modules/@earendil-works/pi-ai/dist/compat.js'
import { getOrCreateModelRegistry } from '../src-tauri/sidecar/engine/pi-model-registry.mjs'
import { resolveExtraPiModel } from '../src-tauri/sidecar/engine/pi-extra-models.mjs'
import { assertPiProviderAllowed } from '../src-tauri/sidecar/engine/pi-provider-containment.mjs'
import { runPiAgentQuery } from '../src-tauri/sidecar/engine/pi-query-lifecycle.mjs'

const TOOL_NAME = 'orion_live_canary'
const NONCE = 'orion-live-tool-smoke'
const FINAL_MARKER = 'LIVE_OK'
const DEFAULT_TIMEOUT_MS = 120_000

function parseArgs(argv) {
  const result = { model: null, json: false, confirmNetwork: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--model') result.model = argv[++index] ?? null
    else if (arg === '--json') result.json = true
    else if (arg === '--confirm-network') result.confirmNetwork = true
    else throw new Error(`Unknown argument: ${arg}`)
  }
  return result
}

function parseModelRoute(value) {
  if (typeof value !== 'string' || !value.includes('/')) {
    throw new Error('--model must use provider/modelId format')
  }
  const slashIndex = value.indexOf('/')
  const provider = value.slice(0, slashIndex)
  const modelId = value.slice(slashIndex + 1)
  if (!provider || !modelId) throw new Error('--model must use provider/modelId format')
  return { provider, modelId }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (!args.confirmNetwork || process.env.ORION_PI_LIVE_SMOKE !== '1') {
    throw new Error(
      'Live provider smoke requires --confirm-network and ORION_PI_LIVE_SMOKE=1',
    )
  }

  const { provider, modelId } = parseModelRoute(args.model)
  assertPiProviderAllowed(provider, { contextLabel: 'pi-live-tool-smoke' })

  const workDir = mkdtempSync(join(tmpdir(), 'orion-pi-live-tool-smoke-'))
  // The production Rust parent always forwards this. The standalone smoke
  // supplies an isolated equivalent so it exercises the same lifecycle rather
  // than failing on intentionally absent desktop-process configuration.
  process.env.ORION_APP_DATA_DIR ||= workDir
  try {
    const { modelRegistry, authStorage } = getOrCreateModelRegistry()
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
    const tool = {
      name: TOOL_NAME,
      label: 'Orion Live Canary',
      description: 'Return the supplied nonce exactly.',
      parameters: Type.Object({ nonce: Type.String() }),
      async execute(_toolCallId, toolArgs) {
        toolExecutions += 1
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
        reject(new Error(`Live provider smoke timed out after ${DEFAULT_TIMEOUT_MS}ms`))
      }, DEFAULT_TIMEOUT_MS)
      handle.unref?.()
    })
    const result = await Promise.race([
      runPiAgentQuery({
        route: { engine: 'pi', provider, modelId },
        prompt:
          `Call ${TOOL_NAME} exactly once with nonce ${NONCE}. ` +
          `After receiving the tool result, reply exactly ${FINAL_MARKER}.`,
        orionSystemPrompt:
          'You are a production transport canary. Follow the user request exactly.',
        customTools: [tool],
        emit: (event) => events.push(event),
        id: 'orion-pi-live-tool-smoke',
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
    const toolStarts = events.filter(
      (event) => event?.type === 'toolStart' && event?.name === TOOL_NAME,
    ).length
    if (errors.length > 0 || result?.errorCode) {
      throw new Error('The Orion lifecycle returned a provider or runtime error')
    }
    if (toolExecutions !== 1 || toolStarts !== 1) {
      throw new Error(
        `Tool-call contract failed (executions=${toolExecutions}, starts=${toolStarts})`,
      )
    }
    if (completes.length !== 1) {
      throw new Error(`Expected one terminal complete event, received ${completes.length}`)
    }
    if (!result?.responseText?.includes(FINAL_MARKER)) {
      throw new Error('The provider completed the tool call but did not return the final marker')
    }

    const report = {
      ok: true,
      provider,
      modelId,
      toolExecutions,
      toolStarts,
      errorEvents: errors.length,
      completeEvents: completes.length,
      finalMarker: true,
    }
    process.stdout.write(`${JSON.stringify(report)}\n`)
  } finally {
    rmSync(resolve(workDir), { recursive: true, force: true })
  }
}

main().catch((error) => {
  process.stderr.write(`Pi live tool smoke failed: ${error?.message ?? String(error)}\n`)
  process.exitCode = 1
})
