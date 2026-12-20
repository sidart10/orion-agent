#!/usr/bin/env node

/**
 * Blocking, network-free contract canary for the exact packaged Pi runtime.
 *
 * The caller supplies the sidecar root explicitly so release CI can run this
 * script with the Node binary and package tree embedded in an app bundle. The
 * test deliberately uses Pi's real AgentSession + Faux provider; it never mocks
 * createAgentSession or falls back to packages from the current working tree.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync, realpathSync} from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const TOOL_NAME = 'wrapped_canary'
const TOOL_CALL_ID = 'orion-pi-tool-call-1'
const NONCE = 'orion-pi-runtime-contract'

function parseArgs(argv) {
  const args = { json: false, sidecarRoot: null, requireAttested: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--json') args.json = true
    else if (arg === '--sidecar-root') args.sidecarRoot = argv[++index] ?? null
    else if (arg === '--require-attested') args.requireAttested = true
    else throw new Error(`unknown argument: ${arg}`)
  }
  return args
}

function assertContract(condition, message) {
  if (!condition) throw new Error(`Pi runtime contract failed: ${message}`)
}

function exactDependencyVersion(manifest, packageName) {
  const spec = manifest.dependencies?.[packageName]
  assertContract(
    typeof spec === 'string' && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(spec),
    `${packageName} must use one exact sidecar package version, received ${JSON.stringify(spec)}`,
  )
  return spec
}

function sameNames(actual, expected) {
  return actual.length === expected.length && actual.every((name, index) => name === expected[index])
}

const sha256Hex = (bytes) => createHash('sha256').update(bytes).digest('hex')

/** Posix-relative file inventory of a directory tree (sorted). */
function walkFiles(dir, base = dir, acc = []) {
  for (const name of readdirSync(dir).sort()) {
    const abs = join(dir, name)
    if (statSync(abs).isDirectory()) walkFiles(abs, base, acc)
    else acc.push(relative(base, abs).split(sep).join('/'))
  }
  return acc
}

/**
 * Validate the staged @orion/pi-runtime package (Spec 4 / Task 6 Step 5):
 * schema version, locked Pi versions, every manifest entry, the detached
 * manifest.sha256 (Contract 7), absence of unlisted payloads, build
 * provenance (attested in production), prompt-type separation, and a REAL
 * extension load with the runtime context bound — all resolved from the
 * explicit installed sidecar root.
 */
async function validatePackagedRuntime(sidecarRoot, {
  requireAttested = false,
  expectedPiAiVersion,
  expectedPiCodingAgentVersion,
} = {}) {
  const packageRoot = join(sidecarRoot, 'orion-pi-runtime')
  const manifestPath = join(packageRoot, 'package.json')
  assertContract(
    existsSync(manifestPath),
    `missing @orion/pi-runtime package under explicit sidecar root: ${packageRoot}`,
  )
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'))
  assertContract(pkg.name === '@orion/pi-runtime', `unexpected package name ${pkg.name}`)
  assertContract(pkg.private === true, 'package must be private')
  assertContract(
    Array.isArray(pkg.keywords) && pkg.keywords.includes('pi-package'),
    'package must carry the pi-package keyword',
  )
  assertContract(
    JSON.stringify(pkg.pi?.extensions) === JSON.stringify(['./extensions/orion-runtime.mjs']),
    `unexpected pi.extensions: ${JSON.stringify(pkg.pi?.extensions)}`,
  )
  assertContract(
    JSON.stringify(pkg.pi?.skills) === JSON.stringify(['./generated/skills']),
    `unexpected pi.skills: ${JSON.stringify(pkg.pi?.skills)}`,
  )
  assertContract(
    pkg.pi?.prompts === undefined,
    'production package must not declare pi.prompts (Contract 2)',
  )
  assertContract(pkg.orionRuntime?.schemaVersion === 1, 'unexpected orionRuntime.schemaVersion')
  assertContract(
    pkg.orionRuntime?.piAiVersion === expectedPiAiVersion,
    `package pins pi-ai ${pkg.orionRuntime?.piAiVersion}, sidecar locks ${expectedPiAiVersion}`,
  )
  assertContract(
    pkg.orionRuntime?.piCodingAgentVersion === expectedPiCodingAgentVersion,
    `package pins pi-coding-agent ${pkg.orionRuntime?.piCodingAgentVersion}, sidecar locks ${expectedPiCodingAgentVersion}`,
  )

  // Staged payload authenticity (Contract 7).
  const generatedDir = join(packageRoot, 'generated')
  assertContract(
    existsSync(generatedDir),
    'missing staged generated/ — run npm run stage:pi-runtime before this canary',
  )
  const manifestBytes = readFileSync(join(generatedDir, 'manifest.json'))
  const shaFile = readFileSync(join(generatedDir, 'manifest.sha256'), 'utf8')
  assertContract(
    shaFile === `${sha256Hex(manifestBytes)}\n`,
    'detached manifest.sha256 does not authenticate the exact manifest.json bytes',
  )
  const stagedManifest = JSON.parse(manifestBytes.toString('utf8'))
  assertContract(stagedManifest.schemaVersion === 1, 'unexpected staged manifest schemaVersion')
  const entries = stagedManifest.entries
  const entryPaths = entries.map((entry) => entry.path)
  assertContract(
    !entryPaths.includes('manifest.json') && !entryPaths.includes('manifest.sha256'),
    'manifest must exclude itself and its detached hash (Contract 7)',
  )
  for (const entry of entries) {
    const abs = join(generatedDir, ...entry.path.split('/'))
    assertContract(existsSync(abs), `manifest entry missing on disk: ${entry.path}`)
    const bytes = readFileSync(abs)
    assertContract(bytes.length === entry.bytes, `byte-length mismatch for ${entry.path}`)
    assertContract(sha256Hex(bytes) === entry.sha256, `sha256 mismatch for ${entry.path}`)
    if (process.platform !== 'win32') {
      // mode is an authenticated Contract 7 field: exec-bit tampering in an
      // installed bundle must fail. Skipped on Windows (NTFS modes are
      // synthetic and would false-fail the installed canary).
      const actualMode = (statSync(abs).mode & 0o777).toString(8)
      assertContract(
        actualMode === entry.mode,
        `mode mismatch for ${entry.path}: staged ${actualMode}, manifest ${entry.mode}`,
      )
    }
  }
  const actualPaths = walkFiles(generatedDir).filter(
    (p) => p !== 'manifest.json' && p !== 'manifest.sha256',
  )
  const listed = new Set(entryPaths)
  const unlisted = actualPaths.filter((p) => !listed.has(p))
  assertContract(
    unlisted.length === 0,
    `unlisted payload(s) under generated/: ${unlisted.join(', ')}`,
  )

  // Prompt-type separation (Contract 2): no staged template dir, and the
  // adjacent canonical source is absent/empty while the package omits
  // pi.prompts. The canonical prompts dir lives at <sidecarRoot>/../prompts
  // in a bundle (Resources/prompts) but <sidecarRoot>/../../prompts in the
  // repo — probe BOTH so the assertion never passes vacuously against a
  // never-existing path.
  assertContract(
    !existsSync(join(generatedDir, 'prompt-templates')),
    'production package must not stage prompt-templates',
  )
  const canonicalPromptsRoot =
    [join(sidecarRoot, '..', 'prompts'), join(sidecarRoot, '..', '..', 'prompts')].find(
      (dir) => existsSync(dir),
    ) ?? null
  if (canonicalPromptsRoot) {
    const canonicalTemplateSource = join(canonicalPromptsRoot, 'prompt-templates')
    assertContract(
      !existsSync(canonicalTemplateSource) || readdirSync(canonicalTemplateSource).length === 0,
      `canonical prompt-template source must be absent/empty while pi.prompts is omitted: ${canonicalTemplateSource}`,
    )
  }

  // Build provenance.
  const provenance = JSON.parse(
    readFileSync(join(generatedDir, 'build-provenance.json'), 'utf8'),
  )
  assertContract(
    typeof provenance.sourceCommit === 'string' && provenance.sourceCommit.length > 0,
    'missing build provenance sourceCommit',
  )
  if (requireAttested) {
    assertContract(
      provenance.sourceCommit !== 'development-unattested',
      'production bundle staged development-unattested provenance',
    )
    assertContract(
      /^[0-9a-f]{7,40}$/i.test(provenance.sourceCommit),
      `attested sourceCommit must be a commit sha, received ${JSON.stringify(provenance.sourceCommit)}`,
    )
  }

  // Real extension load with the runtime context bound, via the hermetic
  // construction module resolved from the SAME sidecar root.
  const enginePath = join(sidecarRoot, 'engine', 'orion-runtime-package.mjs')
  assertContract(
    existsSync(enginePath),
    `missing hermetic loader module under explicit sidecar root: ${enginePath}`,
  )
  const engine = await import(pathToFileURL(enginePath).href)
  const workDir = mkdtempSync(join(tmpdir(), 'orion-pi-package-canary-'))
  try {
    const cwd = join(workDir, 'cwd')
    const agentDir = join(workDir, 'agent')
    mkdirSync(cwd, { recursive: true })
    mkdirSync(agentDir, { recursive: true })
    const defsByServer = {
      orion: [{ name: 'query_para', description: 'Query PARA' }],
      canvas: [{ name: 'canvas', description: 'Canvas' }],
    }
    const services = {
      mcp: {
        listServers: async () => Object.keys(defsByServer),
        listTools: async (server) => defsByServer[server] ?? [],
        callTool: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
        surfaceDigest: () => 'canary-digest',
      },
      permissions: { authorize: async (_name, input) => ({ behavior: 'allow', updatedInput: input }) },
      usage: { report: async () => {} },
      models: { requestSwitch: async () => {} },
      questions: { request: async () => ({ answered: false }) },
      agents: { list: async () => [{ name: 'general', description: 'General' }] },
      subagents: { spawn: async () => ({ text: 'ok' }) },
      ipc: { emit: () => {} },
      lifecycle: { onTerminal: () => () => {} },
    }
    const registrationReceipt = []
    // Identity budget filter: the canary must observe the FULL staged skill
    // inventory — the default budget trim would mask a stager regression
    // that drops skill directories.
    const { loader } = engine.buildOrionRuntimeLoader({
      cwd,
      agentDir,
      packageRoot,
      skillsBudgetFilter: (skillsResult) => skillsResult,
    })
    await engine.loadOrionRuntimePackage(loader, {
      hooksConfig: {},
      hookOptions: {},
      services,
      registrationReceipt,
    })
    const extensionsResult = loader.getExtensions()
    assertContract(
      extensionsResult.errors.length === 0,
      `package extension load errors: ${JSON.stringify(extensionsResult.errors)}`,
    )
    assertContract(
      extensionsResult.extensions.length === 1,
      `expected exactly the package extension, received ${extensionsResult.extensions.length}`,
    )
    assertContract(
      registrationReceipt.length === 8 &&
        registrationReceipt.every((entry) => entry.sourcePackage === '@orion/pi-runtime'),
      'registration receipt incomplete — the runtime context did not reach the extension',
    )
    const promptsResult = loader.getPrompts()
    const promptList = promptsResult?.prompts ?? promptsResult ?? []
    assertContract(
      Array.isArray(promptList) && promptList.length === 0,
      `production Pi prompt-template inventory must be empty, received ${promptList.length}`,
    )
    const skills = loader.getSkills()?.skills ?? []
    assertContract(skills.length > 0, 'package skills failed to load from generated/skills')
    const resolvedPackageRoot = resolve(packageRoot)
    const outsideSkill = skills.find((skill) => {
      const skillPath = resolve(skill.filePath ?? skill.path ?? '')
      return skillPath !== resolvedPackageRoot && !skillPath.startsWith(resolvedPackageRoot + sep)
    })
    assertContract(
      outsideSkill === undefined,
      `skill loaded from outside the package root: ${outsideSkill?.filePath ?? outsideSkill?.name}`,
    )
    // Exact inventory: every staged skill dir loads, nothing more. The
    // manifest is produced by the same stager, so ALSO cross-check against
    // the canonical source when it is locatable (bundle ships prompts/;
    // repo has it two levels up) — a stager regression that drops half the
    // dirs cannot be self-consistently green.
    const manifestSkillDirs = new Set(
      entryPaths
        .filter((p) => /^skills\/[^/]+\/SKILL\.md$/.test(p))
        .map((p) => p.split('/')[1]),
    )
    assertContract(
      skills.length === manifestSkillDirs.size,
      `loaded ${skills.length} package skills, manifest stages ${manifestSkillDirs.size} skill dirs`,
    )
    let skillsMatchCanonical = null
    if (canonicalPromptsRoot) {
      const canonicalSkillsDir = join(canonicalPromptsRoot, 'skills')
      if (existsSync(canonicalSkillsDir)) {
        const canonicalDirs = readdirSync(canonicalSkillsDir, { withFileTypes: true })
          .filter(
            (dirent) =>
              dirent.isDirectory() &&
              dirent.name !== 'node_modules' &&
              dirent.name !== '.venv' &&
              existsSync(join(canonicalSkillsDir, dirent.name, 'SKILL.md')),
          )
          .map((dirent) => dirent.name)
        const missing = canonicalDirs.filter((name) => !manifestSkillDirs.has(name))
        const extra = [...manifestSkillDirs].filter((name) => !canonicalDirs.includes(name))
        assertContract(
          missing.length === 0 && extra.length === 0,
          `staged skill set diverges from the canonical source: missing=[${missing.join(',')}] extra=[${extra.join(',')}]`,
        )
        skillsMatchCanonical = true
      }
    }
    return {
      packageRoot,
      packageVersion: pkg.version,
      schemaVersion: pkg.orionRuntime.schemaVersion,
      manifestEntries: entries.length,
      sourceCommit: provenance.sourceCommit,
      attested: provenance.sourceCommit !== 'development-unattested',
      packageSkills: skills.length,
      skillsMatchCanonical,
      canonicalPromptsRoot,
      receiptAdapters: registrationReceipt.map((entry) => entry.adapter),
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
}

function resolvePiAiCompat(codingAgentRoot, sidecarRoot) {
  // pi-coding-agent may ship a nested shrinkwrapped pi-ai copy. Registering
  // Faux against a hoisted sibling would mutate a different API registry and
  // produce a false "No API provider registered" failure.
  const candidates = [
    join(codingAgentRoot, 'node_modules', '@earendil-works', 'pi-ai', 'dist', 'compat.js'),
    join(sidecarRoot, 'node_modules', '@earendil-works', 'pi-ai', 'dist', 'compat.js'),
  ]
  const entry = candidates.find((candidate) => existsSync(candidate))
  if (!entry) throw new Error(`missing Pi AI package under explicit sidecar root: ${sidecarRoot}`)
  return entry
}

async function runCanary(sidecarRoot, { requireAttested = false } = {}) {
  const sidecarManifestPath = join(sidecarRoot, 'package.json')
  const codingAgentRoot = join(
    sidecarRoot,
    'node_modules',
    '@earendil-works',
    'pi-coding-agent',
  )
  const codingAgentEntry = join(codingAgentRoot, 'dist', 'index.js')
  const codingAgentPackage = join(codingAgentRoot, 'package.json')
  const registrationEntry = join(sidecarRoot, 'engine', 'pi-tool-registration.mjs')
  if (
    !existsSync(sidecarManifestPath)
    || !existsSync(codingAgentEntry)
    || !existsSync(codingAgentPackage)
  ) {
    throw new Error(`missing Pi coding-agent package under explicit sidecar root: ${sidecarRoot}`)
  }
  if (!existsSync(registrationEntry)) {
    throw new Error(`missing Orion Pi registration adapter under explicit sidecar root: ${sidecarRoot}`)
  }

  const sidecarManifest = JSON.parse(readFileSync(sidecarManifestPath, 'utf8'))
  const expectedPiCodingAgentVersion = exactDependencyVersion(
    sidecarManifest,
    '@earendil-works/pi-coding-agent',
  )
  const expectedPiAiVersion = exactDependencyVersion(
    sidecarManifest,
    '@earendil-works/pi-ai',
  )
  const packageVersion = JSON.parse(readFileSync(codingAgentPackage, 'utf8')).version
  assertContract(
    packageVersion === expectedPiCodingAgentVersion,
    `expected pi-coding-agent ${expectedPiCodingAgentVersion}, received ${packageVersion}`,
  )

  const piAiCompatEntry = resolvePiAiCompat(codingAgentRoot, sidecarRoot)
  const piAiPackage = resolve(dirname(piAiCompatEntry), '..', 'package.json')
  const piAiVersion = JSON.parse(readFileSync(piAiPackage, 'utf8')).version
  assertContract(
    piAiVersion === expectedPiAiVersion,
    `expected pi-ai ${expectedPiAiVersion}, received ${piAiVersion}`,
  )

  // Spec 4: validate the staged @orion/pi-runtime package + a real
  // context-bound extension load from this exact sidecar root.
  const packagedRuntime = await validatePackagedRuntime(sidecarRoot, {
    requireAttested,
    expectedPiAiVersion,
    expectedPiCodingAgentVersion,
  })

  const [codingAgent, piAi, registration] = await Promise.all([
    import(pathToFileURL(codingAgentEntry).href),
    import(pathToFileURL(piAiCompatEntry).href),
    import(pathToFileURL(registrationEntry).href),
  ])

  const workDir = mkdtempSync(join(tmpdir(), 'orion-pi-runtime-canary-'))
  let faux
  let session
  let unsubscribe
  let wrapperExecutions = 0
  let toolExecutions = 0
  let providerToolNames = []
  let providerSawToolResult = false
  const events = []

  try {
    faux = piAi.registerFauxProvider({
      provider: 'faux-orion-runtime-contract',
      models: [{ id: 'faux-orion-runtime-contract-model' }],
      tokensPerSecond: 0,
    })

    const baseTool = {
      name: TOOL_NAME,
      label: 'Wrapped Canary',
      description: 'Returns the supplied runtime-contract nonce.',
      parameters: piAi.Type.Object({ nonce: piAi.Type.String() }),
      async execute(_toolCallId, args) {
        toolExecutions += 1
        return {
          content: [{ type: 'text', text: `CANARY:${args.nonce}` }],
          details: { nonce: args.nonce },
        }
      },
    }
    const wrapperMiddleware = (tools) => tools.map((tool) => {
      const originalExecute = tool.execute
      return {
        ...tool,
        async execute(...executeArgs) {
          wrapperExecutions += 1
          return originalExecute.apply(this, executeArgs)
        },
      }
    })
    // Match Orion's ToolDefinition middleware contract without importing the
    // full sidecar hook graph: middleware receives definitions and returns
    // wrapped definitions. The canary's purpose is to prove Pi activates and
    // executes the wrapped definition supplied in customTools.
    const [wrappedTool] = wrapperMiddleware([baseTool])
    const preparedRegistration = registration.preparePiToolRegistration({
      baseTools: [wrappedTool],
      contextLabel: 'packaged-runtime-canary:success',
    })
    const expectedToolNames = preparedRegistration.expectedActiveToolNames

    faux.setResponses([
      (context) => {
        providerToolNames = (context.tools ?? []).map((tool) => tool.name)
        assertContract(
          sameNames(providerToolNames, expectedToolNames),
          `provider saw tools ${JSON.stringify(providerToolNames)}, expected ${JSON.stringify(expectedToolNames)}`,
        )
        return piAi.fauxAssistantMessage(
          piAi.fauxToolCall(TOOL_NAME, { nonce: NONCE }, { id: TOOL_CALL_ID }),
          { stopReason: 'toolUse' },
        )
      },
      (context) => {
        const toolResult = context.messages.find(
          (message) => message.role === 'toolResult' && message.toolCallId === TOOL_CALL_ID,
        )
        providerSawToolResult = Boolean(toolResult)
        assertContract(providerSawToolResult, 'provider did not receive the structured tool result')
        assertContract(
          JSON.stringify(toolResult.content).includes(`CANARY:${NONCE}`),
          'provider received the wrong tool result payload',
        )
        return piAi.fauxAssistantMessage(`FINAL:${NONCE}`, { stopReason: 'stop' })
      },
    ])

    const authStorage = codingAgent.AuthStorage.inMemory({
      'faux-orion-runtime-contract': { type: 'api_key', key: 'faux-runtime-contract-key' },
    })
    const modelRegistry = codingAgent.ModelRegistry.inMemory(authStorage)
    // The Faux SESSION keeps a quarantined loader (noExtensions: true): its
    // contract is the exact wrapped-tool surface prepared below, and loading
    // the package extension here would add adapter tools outside
    // preparedRegistration.expectedActiveToolNames. The package itself is
    // validated by validatePackagedRuntime() above through the hermetic
    // Step-4 construction (engine/orion-runtime-package.mjs). Both loaders
    // use the 2-arg in-memory SettingsManager with projectTrusted: false.
    const resourceLoader = new codingAgent.DefaultResourceLoader({
      cwd: workDir,
      agentDir: join(workDir, '.pi-agent'),
      noExtensions: true,
      noThemes: true,
      noPromptTemplates: true,
      settingsManager: codingAgent.SettingsManager.inMemory(
        {},
        { projectTrusted: false },
      ),
    })
    await resourceLoader.reload()

    const created = await codingAgent.createAgentSession({
      model: faux.getModel(),
      tools: preparedRegistration.tools,
      customTools: preparedRegistration.customTools,
      authStorage,
      modelRegistry,
      resourceLoader,
      cwd: workDir,
      sessionManager: codingAgent.SessionManager.inMemory(workDir),
      settingsManager: codingAgent.SettingsManager.inMemory(
        {
          compaction: { enabled: false },
          retry: { enabled: false },
        },
        { projectTrusted: false },
      ),
    })
    session = created.session
    const registrationDiagnostic = registration.assertPiToolRegistration(
      session,
      preparedRegistration,
      { contextLabel: 'packaged-runtime-canary:success' },
    )

    const activeToolNames = session.getActiveToolNames()
    const allToolNames = session.getAllTools().map((tool) => tool.name)
    assertContract(
      sameNames(activeToolNames, expectedToolNames),
      `active tools ${JSON.stringify(activeToolNames)}, expected ${JSON.stringify(expectedToolNames)}`,
    )
    assertContract(
      sameNames(allToolNames, expectedToolNames),
      `all tools ${JSON.stringify(allToolNames)}, expected ${JSON.stringify(expectedToolNames)}`,
    )

    unsubscribe = session.subscribe((event) => events.push(event))
    await session.prompt('Run the wrapped runtime-contract canary exactly once.')

    const toolStart = events.find(
      (event) => event.type === 'tool_execution_start' && event.toolCallId === TOOL_CALL_ID,
    )
    const toolEnd = events.find(
      (event) => event.type === 'tool_execution_end' && event.toolCallId === TOOL_CALL_ID,
    )
    const toolResult = session.messages.find(
      (message) => message.role === 'toolResult' && message.toolCallId === TOOL_CALL_ID,
    )
    const finalAssistant = [...session.messages].reverse().find(
      (message) => message.role === 'assistant' && message.stopReason === 'stop',
    )
    const finalText = finalAssistant?.content
      ?.filter((block) => block.type === 'text')
      .map((block) => block.text)
      .join('') ?? ''

    assertContract(wrapperExecutions === 1, `wrapper executed ${wrapperExecutions} times`)
    assertContract(toolExecutions === 1, `tool body executed ${toolExecutions} times`)
    assertContract(Boolean(toolStart), 'missing structured tool_execution_start')
    assertContract(Boolean(toolEnd), 'missing structured tool_execution_end')
    assertContract(toolEnd?.isError === false, 'tool_execution_end reported an error')
    assertContract(Boolean(toolResult), 'missing structured ToolResultMessage')
    assertContract(providerSawToolResult, 'Faux provider did not observe the ToolResultMessage')
    assertContract(finalText === `FINAL:${NONCE}`, `unexpected final text: ${JSON.stringify(finalText)}`)

    // Packaged negative canary: prove Orion's shipped adapter preserves the
    // dedicated fail-closed code when the SDK surface is incomplete. This is
    // deliberately synthetic and runs after the successful loop so it cannot
    // mask a tool-execution regression.
    const missingTool = {
      name: 'missing_packaged_canary',
      label: 'Missing packaged canary',
      description: 'Exists only in Orion intent, not in the active Pi session.',
      parameters: piAi.Type.Object({}),
      async execute() {
        throw new Error('missing packaged canary must never execute')
      },
    }
    const mismatchPrepared = registration.preparePiToolRegistration({
      baseTools: [wrappedTool],
      customTools: [missingTool],
      contextLabel: 'packaged-runtime-canary',
    })
    let mismatchError
    try {
      registration.assertPiToolRegistration(session, mismatchPrepared, {
        contextLabel: 'packaged-runtime-canary',
      })
    } catch (error) {
      mismatchError = error
    }
    assertContract(
      mismatchError?.code === 'PI_TOOL_SURFACE_MISMATCH',
      `synthetic mismatch returned ${String(mismatchError?.code)}`,
    )

    return {
      ok: true,
      sidecarRoot,
      packagedRuntime,
      packageVersion,
      expectedPiCodingAgentVersion,
      expectedPiAiVersion,
      piAiVersion,
      piAiCompatEntry,
      nodeVersion: process.version.replace(/^v/, ''),
      expectedToolNames,
      activeToolNames,
      allToolNames,
      providerToolNames,
      wrapperExecutions,
      toolExecutions,
      registrationContractVersion: preparedRegistration.contractVersion,
      registrationFingerprint: preparedRegistration.fingerprint,
      registrationDiagnostic,
      toolStart,
      toolEnd,
      toolResult,
      finalText,
      mismatchCode: mismatchError.code,
      mismatchDiagnostic: mismatchError.diagnostic,
    }
  } finally {
    try { unsubscribe?.() } catch { /* best effort */ }
    try { session?.dispose() } catch { /* best effort */ }
    try { faux?.unregister() } catch { /* best effort */ }
    rmSync(workDir, { recursive: true, force: true })
  }
}

const isMain = process.argv[1]
  && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))

if (isMain) {
  const args = parseArgs(process.argv.slice(2))
  const defaultRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const sidecarRoot = resolve(args.sidecarRoot ?? defaultRoot)
  try {
    const report = await runCanary(sidecarRoot, { requireAttested: args.requireAttested })
    if (args.json) console.log(JSON.stringify(report))
    else console.log(`Pi runtime contract passed (${report.packageVersion}; tools=${report.activeToolNames.join(',')})`)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (args.json) console.log(JSON.stringify({ ok: false, sidecarRoot, error: message }))
    console.error(message)
    process.exitCode = 1
  }
}

export { runCanary }
