#!/usr/bin/env node
/* global console, process */
/**
 * Blocking offered-model runtime and structured-tool capability gate.
 *
 * This deliberately parses only the MODEL_REGISTRY TypeScript initializer.
 * Regex-scanning every `id:` in chatSettingsStore previously counted examples
 * and unrelated objects, reporting models Orion does not actually offer.
 */
import { existsSync, readFileSync, realpathSync} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { URL, fileURLToPath, pathToFileURL } from 'node:url'
import ts from 'typescript'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '..')

// Spec 9: the inventory and runtime router are unconditionally Pi. The legacy
// `--pi-only` CLI spelling remains accepted below as a compatibility no-op.
const EXPECTED_PI_API_BY_GROUP = Object.freeze({
  anthropicOAuth: 'anthropic-messages',
  google: 'google-generative-ai',
  openai: 'openai-responses',
  openaiCodex: 'openai-codex-responses',
  xai: 'openai-completions',
  zai: 'openai-completions',
  qwen: 'openai-completions',
  meta: 'openai-completions',
  groq: 'openai-completions',
  mistral: 'mistral-conversations',
})
const OFFICIAL_SOURCE_DOMAINS = Object.freeze({
  'openai-codex': ['openai.com'],
  openai: ['openai.com'],
  xai: ['x.ai'],
  google: ['ai.google.dev', 'cloud.google.com'],
  anthropic: ['anthropic.com'],
  mistral: ['mistral.ai'],
  groq: ['groq.com'],
  openrouter: ['openrouter.ai'],
})
const RUNTIME_MODEL_CONSTANTS = new Set([
  'DEFAULT_MODEL',
  'BACKGROUND_MODEL_DEFAULTS',
  'BACKGROUND_MODEL_FALLBACKS',
])

function parseArgs(argv) {
  const args = {
    json: false,
    registry: join(repoRoot, 'src', 'stores', 'chatSettingsStore.ts'),
    catalog: join(repoRoot, 'src', 'lib', 'generated', 'models-catalog.json'),
    toolOverrides: join(repoRoot, 'scripts', 'model-tool-call-overrides.mjs'),
    sidecarRoot: join(repoRoot, 'src-tauri', 'sidecar'),
    // Worker billing rate registry (zero-bill guard): every offered claude-*
    // id must normalize onto a MODEL_REGISTRY entry here, in BOTH modes.
    workerCredits: join(repoRoot, 'orion-worker', 'src', 'credits.ts'),
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--json') args.json = true
    else if (arg === '--pi-only') continue
    else if (arg === '--registry') args.registry = resolve(argv[++index] ?? '')
    else if (arg === '--worker-credits') args.workerCredits = resolve(argv[++index] ?? '')
    else if (arg === '--catalog') args.catalog = resolve(argv[++index] ?? '')
    else if (arg === '--tool-overrides') args.toolOverrides = resolve(argv[++index] ?? '')
    else if (arg === '--sidecar-root') args.sidecarRoot = resolve(argv[++index] ?? '')
    else if (arg === '--expected-sdk' || arg === '--expected-pi') index += 1
    else throw new Error(`unknown argument: ${arg}`)
  }
  return args
}

function propertyNameText(name) {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text
  }
  throw new Error('MODEL_REGISTRY may not contain computed property names')
}

function unwrapExpression(expression) {
  let current = expression
  while (
    ts.isAsExpression(current)
    || ts.isSatisfiesExpression(current)
    || ts.isParenthesizedExpression(current)
  ) {
    current = current.expression
  }
  return current
}

function objectProperty(object, name) {
  const property = object.properties.find(
    (candidate) => ts.isPropertyAssignment(candidate) && propertyNameText(candidate.name) === name,
  )
  if (!property || !ts.isPropertyAssignment(property)) {
    throw new Error(`MODEL_REGISTRY entry is missing ${name}`)
  }
  return unwrapExpression(property.initializer)
}

function stringValue(expression, context) {
  if (!ts.isStringLiteralLike(expression)) throw new Error(`${context} must be a string literal`)
  return expression.text
}

export function parseModelRegistry(filePath) {
  const sourceText = readFileSync(filePath, 'utf8')
  const source = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  let registryInitializer

  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.name.text === 'MODEL_REGISTRY') {
        registryInitializer = declaration.initializer
      }
    }
  }
  if (!registryInitializer) throw new Error('MODEL_REGISTRY initializer not found')

  const registryObject = unwrapExpression(registryInitializer)
  if (!ts.isObjectLiteralExpression(registryObject)) {
    throw new Error('MODEL_REGISTRY must be an object literal')
  }

  const models = []
  for (const groupProperty of registryObject.properties) {
    if (!ts.isPropertyAssignment(groupProperty)) {
      throw new Error('MODEL_REGISTRY groups must be property assignments')
    }
    const group = propertyNameText(groupProperty.name)
    const groupObject = unwrapExpression(groupProperty.initializer)
    if (!ts.isObjectLiteralExpression(groupObject)) {
      throw new Error(`MODEL_REGISTRY.${group} must be an object literal`)
    }
    const engine = stringValue(objectProperty(groupObject, 'engine'), `${group}.engine`)
    if (engine !== 'sdk' && engine !== 'pi') throw new Error(`${group}.engine must be sdk or pi`)
    const modelArray = objectProperty(groupObject, 'models')
    if (!ts.isArrayLiteralExpression(modelArray)) throw new Error(`${group}.models must be an array literal`)

    for (const element of modelArray.elements) {
      const modelObject = unwrapExpression(element)
      if (!ts.isObjectLiteralExpression(modelObject)) {
        throw new Error(`${group}.models entries must be object literals`)
      }
      const id = stringValue(objectProperty(modelObject, 'id'), `${group}.model.id`)
      models.push({ id, engine, group })
    }
  }
  return models
}

function addRuntimeModel(inventory, id, source) {
  if (typeof id !== 'string' || (!id.startsWith('claude-') && !id.includes('/'))) return
  const existing = inventory.get(id)
  if (existing) {
    if (!existing.runtimeSources.includes(source)) existing.runtimeSources.push(source)
    return
  }
  inventory.set(id, { id, runtimeSources: [source] })
}

function parseRuntimeModelInventory(sidecarRoot) {
  const inventory = new Map()
  const constantsPath = join(sidecarRoot, 'config', 'constants.mjs')
  const constantsSource = ts.createSourceFile(
    constantsPath,
    readFileSync(constantsPath, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  )
  for (const statement of constantsSource.statements) {
    if (!ts.isVariableStatement(statement)) continue
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || !RUNTIME_MODEL_CONSTANTS.has(declaration.name.text)) {
        continue
      }
      const initializer = declaration.initializer && unwrapExpression(declaration.initializer)
      if (!initializer) continue
      if (ts.isStringLiteralLike(initializer)) {
        addRuntimeModel(inventory, initializer.text, declaration.name.text)
        continue
      }
      if (!ts.isObjectLiteralExpression(initializer)) continue
      for (const property of initializer.properties) {
        if (!ts.isPropertyAssignment(property)) continue
        const value = unwrapExpression(property.initializer)
        if (!ts.isStringLiteralLike(value)) continue
        addRuntimeModel(
          inventory,
          value.text,
          `${declaration.name.text}.${propertyNameText(property.name)}`,
        )
      }
    }
  }

  const cronPath = join(sidecarRoot, 'cron', 'cron-service.mjs')
  const cronSource = ts.createSourceFile(
    cronPath,
    readFileSync(cronPath, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  )
  const visit = (node) => {
    if (
      ts.isPropertyAssignment(node)
      && propertyNameText(node.name) === 'model'
    ) {
      const value = unwrapExpression(node.initializer)
      if (ts.isStringLiteralLike(value)) {
        addRuntimeModel(inventory, value.text, 'cron/cron-service.mjs:model')
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(cronSource)
  return [...inventory.values()]
}

function splitRoute(id) {
  const slash = id.indexOf('/')
  if (slash <= 0 || slash === id.length - 1) return null
  return { provider: id.slice(0, slash), modelId: id.slice(slash + 1) }
}

function validateCitedOverride(id, override, expectedApiFamily, provider) {
  const hasBaseEvidence = Boolean(
    override
    && override.toolCall === true
    && typeof override.source === 'string'
    && override.source.trim().length > 0
    && typeof override.runtimeSource === 'string'
    && override.runtimeSource.trim().length > 0
    && typeof override.evidence === 'string'
    && override.evidence.trim().length > 0
    && /^\d{4}-\d{2}-\d{2}$/.test(override.reviewedAt ?? ''),
  )
  if (!hasBaseEvidence) {
    return `model ${id} is absent from models.dev and lacks a typed cited tool-call override`
  }
  if (override.apiFamily !== expectedApiFamily) {
    return `${id}: cited override must declare API family ${String(expectedApiFamily)}`
  }

  const officialDomains = OFFICIAL_SOURCE_DOMAINS[provider]
  let sourceUrl
  try {
    sourceUrl = new URL(override.source)
  } catch {
    sourceUrl = null
  }
  const official = sourceUrl?.protocol === 'https:'
    && Array.isArray(officialDomains)
    && officialDomains.some(
      (domain) => sourceUrl.hostname === domain || sourceUrl.hostname.endsWith(`.${domain}`),
    )
  if (!official) {
    return `${id}: cited override source must use an official ${officialDomains?.join(' or ') ?? provider} domain`
  }
  return true
}

function stripContext1mSuffix(id) {
  return id.endsWith('[1m]') ? id.slice(0, -'[1m]'.length) : id
}

/**
 * Parse the top-level model-id keys of the Worker billing MODEL_REGISTRY
 * (orion-worker/src/credits.ts). AST-parsed like the offered registry so a
 * rename/move fails loudly instead of silently matching nothing.
 */
function parseWorkerRateIds(filePath) {
  const sourceText = readFileSync(filePath, 'utf8')
  const source = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  let registryInitializer
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.name.text === 'MODEL_REGISTRY') {
        registryInitializer = declaration.initializer
      }
    }
  }
  if (!registryInitializer) throw new Error(`Worker MODEL_REGISTRY initializer not found in ${filePath}`)
  const registryObject = unwrapExpression(registryInitializer)
  if (!ts.isObjectLiteralExpression(registryObject)) {
    throw new Error('Worker MODEL_REGISTRY must be an object literal')
  }
  const ids = new Set()
  for (const property of registryObject.properties) {
    if (ts.isPropertyAssignment(property)) ids.add(propertyNameText(property.name))
  }
  if (ids.size === 0) throw new Error('Worker MODEL_REGISTRY parsed to zero entries')
  return ids
}

/**
 * Normalize an offered claude id the way the Worker's rate lookup does:
 * strip the [1m] context suffix, then a trailing Anthropic -YYYYMMDD date
 * suffix (credits.ts: "claude-opus-4-6-20250514" -> "claude-opus-4-6").
 */
function normalizeClaudeRateId(id) {
  return stripContext1mSuffix(id).replace(/-\d{8}$/, '')
}

async function evaluate(args) {
  const errors = []
  const offered = parseModelRegistry(args.registry)
  const sdkCount = offered.filter((model) => model.engine === 'sdk').length
  const piCount = offered.filter((model) => model.engine === 'pi').length

  if (sdkCount !== 0 || piCount !== offered.length) {
    errors.push(
      `offered-model inventory drift: expected 0 SDK / ${offered.length} Pi, received ${sdkCount} SDK / ${piCount} Pi`,
    )
  }
  const duplicateIds = [...new Set(offered.map((model) => model.id).filter(
    (id, index, ids) => ids.indexOf(id) !== index,
  ))]
  if (duplicateIds.length > 0) errors.push(`duplicate offered model ids: ${duplicateIds.join(', ')}`)

  const catalog = JSON.parse(readFileSync(args.catalog, 'utf8'))
  const overrideModule = await import(`${pathToFileURL(args.toolOverrides).href}?gate=${Date.now()}`)
  const toolOverrides = overrideModule.TOOL_CALL_CAPABILITY_OVERRIDES
  if (!toolOverrides || typeof toolOverrides !== 'object') {
    throw new Error('tool override module must export TOOL_CALL_CAPABILITY_OVERRIDES')
  }

  const piAiEntry = join(
    args.sidecarRoot,
    'node_modules',
    '@earendil-works',
    'pi-ai',
    'dist',
    'compat.js',
  )
  const routerEntry = join(args.sidecarRoot, 'engine', 'model-router.mjs')
  const extraModelsEntry = join(args.sidecarRoot, 'engine', 'pi-extra-models.mjs')
  for (const required of [piAiEntry, routerEntry, extraModelsEntry]) {
    if (!existsSync(required)) throw new Error(`required runtime module missing: ${required}`)
  }
  const [{ getModel }, { routeModel, isOpenAiResponsesModel }, { resolveExtraPiModel }] = await Promise.all([
    import(pathToFileURL(piAiEntry).href),
    import(pathToFileURL(routerEntry).href),
    import(pathToFileURL(extraModelsEntry).href),
  ])

  const offeredIds = new Set(offered.map((model) => model.id))
  const runtimeOnly = parseRuntimeModelInventory(args.sidecarRoot)
    .filter((model) => !offeredIds.has(model.id))
    .map((model) => {
      const route = routeModel(model.id)
      return {
        ...model,
        engine: route.engine,
        group: null,
        inventory: 'runtime-only',
      }
    })
  const auditedModels = [
    ...offered.map((model) => ({ ...model, inventory: 'registry' })),
    ...runtimeOnly,
  ]
  const models = []
  const runtimeOnlyModels = []
  const recordModel = (model) => {
    if (model.inventory === 'runtime-only') runtimeOnlyModels.push(model)
    else models.push(model)
  }
  // Zero-bill guard (Spec 3 verify finding 1): every offered/runtime claude-*
  // id must normalize onto a Worker MODEL_REGISTRY rate entry. For unknown
  // ids calculateCredits falls back to costUsd=0 and the Worker skips the D1
  // write on credits===0 && costUsd===0 — and Invariant 4c makes server
  // metering the SOLE write path for orion-anthropic Credits traffic, so a
  // missing rate entry means NO billing row anywhere. Checked in BOTH modes.
  const workerRateIds = parseWorkerRateIds(args.workerCredits)
  for (const audited of auditedModels) {
    if (!audited.id.startsWith('claude-')) continue
    const normalized = normalizeClaudeRateId(audited.id)
    if (!workerRateIds.has(normalized)) {
      errors.push(
        `${audited.id}: normalized claude id ${normalized} has no Worker MODEL_REGISTRY rate entry ` +
          `(orion-worker/src/credits.ts) — Credits traffic would zero-bill`,
      )
    }
  }

  let routedSdkCount = 0
  let routedPiCount = 0
  for (const offeredModel of auditedModels) {
    const route = routeModel(offeredModel.id)
    if (offeredModel.inventory === 'registry') {
      if (route.engine === 'sdk') routedSdkCount += 1
      else if (route.engine === 'pi') routedPiCount += 1
    }

    if (route.engine !== 'pi') {
      errors.push(`${offeredModel.id}: routed engine=${route.engine}; expected pi`)
      continue
    }
    if (route.provider === 'orion-anthropic') {
      // Bare-claude rewrite contract: suffix-free wire modelId, wants1M
      // mirrors the [1m] suffix, flatten tool surface, and the id must
      // resolve in the pinned pi-ai anthropic catalog (orion-anthropic
      // registration clones bundled descriptors — no hand-typed facts).
      const expectedModelId = stripContext1mSuffix(offeredModel.id)
      const expectedWants1M = offeredModel.id.endsWith('[1m]')
      if (route.modelId !== expectedModelId) {
        errors.push(
          `${offeredModel.id}: orion-anthropic wire modelId must be ${expectedModelId}, received ${route.modelId}`,
        )
      }
      if (route.wants1M !== expectedWants1M) {
        errors.push(
          `${offeredModel.id}: wants1M must be ${expectedWants1M}, received ${String(route.wants1M)}`,
        )
      }
      const orionAnthropicSurface = isOpenAiResponsesModel(route) ? 'proxy' : 'flatten'
      if (orionAnthropicSurface !== 'flatten') {
        errors.push(`${offeredModel.id}: orion-anthropic tool surface must stay flatten`)
      }
      let anthropicRuntimeModel
      try {
        anthropicRuntimeModel = getModel('anthropic', route.modelId)
      } catch {
        anthropicRuntimeModel = undefined
      }
      if (!anthropicRuntimeModel) {
        errors.push(
          `${offeredModel.id}: ${route.modelId} unresolved in the pinned pi-ai anthropic catalog`,
        )
      }
      recordModel({
        ...offeredModel,
        routeEngine: route.engine,
        provider: route.provider,
        modelId: route.modelId,
        wants1M: route.wants1M,
        apiFamily: anthropicRuntimeModel?.api ?? 'anthropic-messages',
        toolSurface: orionAnthropicSurface,
        toolCapabilitySource: 'orion-anthropic-transport',
        availability: 'enabled',
      })
      continue
    }

    if (offeredModel.inventory === 'registry' && route.engine !== offeredModel.engine) {
      errors.push(
        `${offeredModel.id}: MODEL_REGISTRY engine=${offeredModel.engine}, routeModel engine=${route.engine}`,
      )
    }

    const parsed = splitRoute(offeredModel.id)
    if (!parsed) {
      errors.push(`${offeredModel.id}: Pi model id must be provider/model`)
      continue
    }
    if (route.provider !== parsed.provider || route.modelId !== parsed.modelId) {
      errors.push(`${offeredModel.id}: routeModel changed provider/model identity`)
    }

    let runtimeModel
    try {
      runtimeModel = getModel(parsed.provider, parsed.modelId)
    } catch {
      runtimeModel = undefined
    }
    if (!runtimeModel) runtimeModel = resolveExtraPiModel(parsed.provider, parsed.modelId)
    if (!runtimeModel) errors.push(`${offeredModel.id}: unresolved in the pinned Pi runtime catalog and extras`)
    const apiFamily = runtimeModel?.api ?? null
    const expectedApiFamily = offeredModel.inventory === 'runtime-only'
      ? apiFamily
      : EXPECTED_PI_API_BY_GROUP[offeredModel.group]
    if (offeredModel.inventory === 'registry' && !expectedApiFamily) {
      errors.push(`${offeredModel.id}: no API family contract for MODEL_REGISTRY group ${offeredModel.group}`)
    } else if (offeredModel.inventory === 'registry' && apiFamily !== expectedApiFamily) {
      errors.push(
        `${offeredModel.id}: expected API family ${expectedApiFamily} for group ${offeredModel.group}, received ${String(apiFamily)}`,
      )
    }
    const toolSurface = isOpenAiResponsesModel(route) ? 'proxy' : 'flatten'
    const expectedToolSurface = expectedApiFamily === 'openai-responses'
      || expectedApiFamily === 'openai-codex-responses'
      ? 'proxy'
      : 'flatten'
    if (expectedApiFamily && toolSurface !== expectedToolSurface) {
      errors.push(
        `${offeredModel.id}: expected ${expectedToolSurface} tool surface for API family ${expectedApiFamily}, received ${toolSurface}`,
      )
    }

    const catalogModel = catalog[parsed.provider]?.models?.[parsed.modelId]
    let toolCapabilitySource
    if (catalogModel) {
      toolCapabilitySource = 'models.dev'
      if (catalogModel.tool_call !== true) {
        errors.push(
          `${offeredModel.id}: models.dev tool_call=${String(catalogModel.tool_call)}; offered Pi models must explicitly support structured tools`,
        )
      }
    } else {
      toolCapabilitySource = 'cited-override'
      const overrideError = validateCitedOverride(
        offeredModel.id,
        toolOverrides[offeredModel.id],
        apiFamily,
        parsed.provider,
      )
      if (overrideError !== true) errors.push(overrideError)
    }

    recordModel({
      ...offeredModel,
      routeEngine: route.engine,
      provider: parsed.provider,
      modelId: parsed.modelId,
      apiFamily,
      toolSurface,
      toolCapabilitySource,
      availability: 'enabled',
    })
  }

  if (routedSdkCount !== 0) {
    errors.push(`offered-model gate: expected 0 SDK routes, received ${routedSdkCount}`)
  }
  if (routedPiCount !== offered.length) {
    errors.push(
      `offered-model gate: expected all ${offered.length} offered models to route Pi, received ${routedPiCount}`,
    )
  }

  return {
    ok: errors.length === 0,
    sdkCount,
    piCount,
    routedSdkCount,
    routedPiCount,
    totalCount: offered.length,
    runtimeOnlyCount: runtimeOnly.length,
    auditedModelCount: auditedModels.length,
    models,
    runtimeOnlyModels,
    errors,
  }
}

const isMain = process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
if (isMain) {
  let args
  try {
    args = parseArgs(process.argv.slice(2))
    const report = await evaluate(args)
    if (args.json) console.log(JSON.stringify(report))
    else if (report.ok) {
      console.log(
        `Offered-model gate passed: ${report.routedSdkCount} SDK routes / ${report.routedPiCount} Pi routes; every offered model resolves Pi and supports structured tools.`,
      )
    } else {
      console.error(`Offered-model gate failed:\n- ${report.errors.join('\n- ')}`)
    }
    if (!report.ok) process.exitCode = 1
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const report = {
      ok: false,
      sdkCount: 0,
      piCount: 0,
      routedSdkCount: 0,
      routedPiCount: 0,
      totalCount: 0,
      runtimeOnlyCount: 0,
      auditedModelCount: 0,
      models: [],
      runtimeOnlyModels: [],
      errors: [message],
    }
    if (args?.json ?? process.argv.includes('--json')) console.log(JSON.stringify(report))
    console.error(message)
    process.exitCode = 1
  }
}

export { evaluate }
