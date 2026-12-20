// @vitest-environment node

import { createHash } from 'node:crypto'
import {
  closeSync,
  existsSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  _configure,
  _getContext,
  _reset,
  clearContext,
  cleanupStaleFiles,
  flushAll,
  hasContext,
  recordAssistantMessage,
  recordPiCompletedTurn,
  recordToolResult,
  recordUserMessage,
  persistConversationSeed,
  snapshotPiConversationContext,
} from '../../../src-tauri/sidecar/query/conversation-context.mjs'
import { buildCrossEngineContext } from '../../../src-tauri/sidecar/engine/pi-session-manager.mjs'

const CONVERSATION_ID = 'pi_context_001'
const RUNTIME_ID = 'pi_runtime_001'

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

function contextPath(contextDir: string, conversationId = CONVERSATION_ID): string {
  return join(contextDir, `${conversationId}.json`)
}

function legacyPair(label = 'legacy') {
  return [
    { role: 'user', content: `${label} user`, timestamp: 1 },
    { role: 'assistant', content: `${label} assistant`, timestamp: 2 },
  ]
}

function productionLineageReceipt(
  turns: Array<{ role: string, content: string }>,
  conversationId = CONVERSATION_ID,
) {
  return {
    schema: 'orion.pi-lineage.seed-receipt',
    version: 2,
    claimId: '11111111-1111-4111-8111-111111111111',
    inputDigest: 'a'.repeat(64),
    executionOwnerConversationId: 'source_conversation',
    processGeneration: '17',
    targetConversationId: conversationId,
    prefixTurnCount: turns.length,
    prefixSha256: sha256(JSON.stringify(turns)),
  }
}

function projectSwitchOperationKey(
  conversationId: string,
  expectedRuntimeSessionId: string,
): string {
  return sha256(JSON.stringify({
    schema: 'orion.pi-project-switch.operation-key',
    version: 1,
    conversationId,
    expectedRuntimeSessionId,
  }))
}

function pairDigest(userContent: string, assistantContent: string): string {
  return sha256(JSON.stringify([
    { role: 'user', content: userContent },
    { role: 'assistant', content: assistantContent },
  ]))
}

function projectSwitchProofHash(proof: Record<string, unknown>): string {
  const { receiptSha256: _ignored, ...rest } = proof
  return sha256(JSON.stringify(rest))
}

function transitionInput(
  expectedRuntimeSessionId: string,
  adoptedRuntimeSessionId: string,
  snapshot: {
    turnCount: number
    turnsSha256: string
    seedPayloadSha256: string
  },
  conversationId = CONVERSATION_ID,
) {
  return {
    schema: 'orion.pi-project-switch.canonical-transition-input',
    version: 1,
    operationKey: projectSwitchOperationKey(conversationId, expectedRuntimeSessionId),
    expectedRuntimeSessionId,
    adoptedRuntimeSessionId,
    turnCount: snapshot.turnCount,
    turnsSha256: snapshot.turnsSha256,
    seedPayloadSha256: snapshot.seedPayloadSha256,
  }
}

function mutateStoredContext(
  contextDir: string,
  mutate: (stored: any) => void,
  conversationId = CONVERSATION_ID,
): void {
  const stored = JSON.parse(readFileSync(contextPath(contextDir, conversationId), 'utf8'))
  mutate(stored)
  writeFileSync(contextPath(contextDir, conversationId), JSON.stringify(stored))
}

describe('canonical Pi conversation context mirror', () => {
  let root: string
  let contextDir: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orion-pi-context-'))
    contextDir = join(root, 'context')
    mkdirSync(contextDir)
    _reset()
    _configure({ contextDir, debounceMs: 60_000 })
  })

  afterEach(() => {
    _reset()
    rmSync(root, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it.each(['initial existing target', 'EEXIST adoption race'])(
    'strictly rejects a multiply-linked lineage seed during %s without touching either reference',
    async (branch) => {
      const turns = [
        { role: 'user', content: 'seed user' },
        { role: 'assistant', content: 'seed assistant' },
      ]
      const lineageReceipt = productionLineageReceipt(turns)
      const expectedBytes = `${JSON.stringify({ turns, lineageReceipt })}\n`
      const external = join(root, 'external-seed.json')
      writeFileSync(external, expectedBytes)
      const finalPath = contextPath(contextDir)
      if (branch === 'initial existing target') linkSync(external, finalPath)

      await expect(persistConversationSeed(CONVERSATION_ID, turns, {
        attemptId: `linked-${branch.replaceAll(' ', '-')}`,
        allowExisting: true,
        lineageReceipt,
        onStage(stage: string) {
          if (branch === 'EEXIST adoption race' && stage === 'seedStaged') {
            linkSync(external, finalPath)
          }
        },
      })).rejects.toThrow(/corrupt|unsafe|regular|linked/i)

      expect(readFileSync(finalPath, 'utf8')).toBe(expectedBytes)
      expect(readFileSync(external, 'utf8')).toBe(expectedBytes)
      expect(lstatSync(finalPath).ino).toBe(lstatSync(external).ino)
      expect(lstatSync(finalPath).nlink).toBe(2)
    },
  )

  it('makes the first rolling lineage mutation strict and refuses a later hard-link change before mutation', async () => {
    const turns = [
      { role: 'user', content: 'seed user' },
      { role: 'assistant', content: 'seed assistant' },
    ]
    const lineageReceipt = productionLineageReceipt(turns)
    await persistConversationSeed(CONVERSATION_ID, turns, {
      attemptId: 'strict-rolling-lineage',
      lineageReceipt,
    })
    const finalPath = contextPath(contextDir)
    const before = readFileSync(finalPath)
    const external = join(root, 'lineage-hardlink.json')
    linkSync(finalPath, external)

    expect(() => recordUserMessage(CONVERSATION_ID, 'blocked child user')).toThrow(
      /unsafe|regular|linked|race/i,
    )
    expect(readFileSync(finalPath)).toEqual(before)
    expect(readFileSync(external)).toEqual(before)
    expect(_getContext(CONVERSATION_ID)?.turns).toEqual(turns)

    unlinkSync(external)
    _reset()
    _configure({ contextDir, debounceMs: 60_000 })
    await expect(persistConversationSeed(CONVERSATION_ID, turns, {
      attemptId: 'strict-rolling-lineage-repair',
      allowExisting: true,
      allowMutableExisting: true,
      lineageReceipt,
    })).resolves.toBe('existing')
    recordUserMessage(CONVERSATION_ID, 'child user')
    recordAssistantMessage(CONVERSATION_ID, 'child assistant')
    flushAll()
    const rolling = JSON.parse(readFileSync(finalPath, 'utf8'))
    expect(rolling.piTransition).toEqual({
      schemaVersion: 2,
      fromOwner: 'lineage',
      baseTurnCount: 2,
      committedRequests: [],
      retainedLineageTurnCount: 2,
    })
    expect(rolling.turns.map((turn: any) => turn.content)).toEqual([
      'seed user',
      'seed assistant',
      'child user',
      'child assistant',
    ])
  })

  it('attaches tool evidence only to the unreceipted lineage legacy tail', async () => {
    const turns = [
      { role: 'user', content: 'seed user' },
      { role: 'assistant', content: 'seed assistant' },
    ]
    const lineageReceipt = productionLineageReceipt(turns)
    await persistConversationSeed(CONVERSATION_ID, turns, {
      attemptId: 'lineage-tool-tail',
      lineageReceipt,
    })
    const seedBytes = readFileSync(contextPath(contextDir))

    recordToolResult(CONVERSATION_ID, 'Read', 'must not touch seed', false)
    expect(readFileSync(contextPath(contextDir))).toEqual(seedBytes)
    expect(_getContext(CONVERSATION_ID)?.turns).toEqual(turns)

    recordUserMessage(CONVERSATION_ID, 'tail user')
    recordAssistantMessage(CONVERSATION_ID, 'tail assistant')
    recordToolResult(CONVERSATION_ID, 'Read', 'tail result', false)
    flushAll()
    const rolling = JSON.parse(readFileSync(contextPath(contextDir), 'utf8'))
    expect(rolling.turns[1].tools).toBeUndefined()
    expect(rolling.turns.at(-1).tools).toEqual([
      { name: 'Read', result: 'tail result', isError: false },
    ])

    recordPiCompletedTurn({
      conversationId: CONVERSATION_ID,
      requestId: 'lineage-tool-pi',
      runtimeSessionId: RUNTIME_ID,
      userContent: 'Pi user',
      assistantContent: 'Pi assistant',
    })
    flushAll()
    recordToolResult(CONVERSATION_ID, 'Read', 'must not touch Pi pair', false)
    const mirror = _getContext(CONVERSATION_ID)
    expect(mirror.piMirror.owner).toBe('pi')
    expect(mirror.turns.at(-1).tools).toBeUndefined()
  })

  it('fails closed when a cached lineage seed gains another link before clear', async () => {
    const turns = [
      { role: 'user', content: 'seed user' },
      { role: 'assistant', content: 'seed assistant' },
    ]
    const lineageReceipt = productionLineageReceipt(turns)
    await persistConversationSeed(CONVERSATION_ID, turns, {
      attemptId: 'lineage-clear-link',
      lineageReceipt,
    })
    const finalPath = contextPath(contextDir)
    const external = join(root, 'lineage-clear-external.json')
    const before = readFileSync(finalPath)
    linkSync(finalPath, external)

    expect(() => clearContext(CONVERSATION_ID)).toThrow(/unsafe|regular|linked/i)
    expect(readFileSync(finalPath)).toEqual(before)
    expect(readFileSync(external)).toEqual(before)
    expect(_getContext(CONVERSATION_ID)?.turns).toEqual(turns)

    unlinkSync(external)
    _reset()
    _configure({ contextDir, debounceMs: 60_000 })
    await expect(persistConversationSeed(CONVERSATION_ID, turns, {
      attemptId: 'lineage-clear-link-repair',
      allowExisting: true,
      allowMutableExisting: true,
      lineageReceipt,
    })).resolves.toBe('existing')
    clearContext(CONVERSATION_ID)
    expect(() => lstatSync(finalPath)).toThrow()
  })

  it('converges strict clear after post-unlink directory fsync failure', async () => {
    const turns = [
      { role: 'user', content: 'clear durability user' },
      { role: 'assistant', content: 'clear durability assistant' },
    ]
    const lineageReceipt = productionLineageReceipt(turns)
    await persistConversationSeed(CONVERSATION_ID, turns, {
      attemptId: 'clear-durability-seed',
      lineageReceipt,
    })
    const finalPath = contextPath(contextDir)
    _configure({
      strictDeleteFsync() {
        throw new Error('injected strict delete fsync failure')
      },
    })

    expect(() => clearContext(CONVERSATION_ID)).toThrow(
      /injected strict delete fsync failure/i,
    )
    expect(() => lstatSync(finalPath)).toThrow()
    expect(_getContext(CONVERSATION_ID)).toBeNull()
    expect(() => clearContext(CONVERSATION_ID)).not.toThrow()
  })

  it('forgets strict ownership only after stale cleanup unlinks the exact adopted inode', async () => {
    const turns = [
      { role: 'user', content: 'stale cleanup user' },
      { role: 'assistant', content: 'stale cleanup assistant' },
    ]
    const lineageReceipt = productionLineageReceipt(turns)
    await persistConversationSeed(CONVERSATION_ID, turns, {
      attemptId: 'stale-cleanup-exact-seed',
      lineageReceipt,
    })
    const finalPath = contextPath(contextDir)
    const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000)
    utimesSync(finalPath, old, old)

    cleanupStaleFiles()

    expect(existsSync(finalPath)).toBe(false)
    expect(_getContext(CONVERSATION_ID)).toBeNull()
    await expect(persistConversationSeed(CONVERSATION_ID, turns, {
      attemptId: 'stale-cleanup-exact-recreate',
      lineageReceipt,
    })).resolves.toBe('published')
    expect(readFileSync(finalPath, 'utf8')).toBe(`${JSON.stringify({ turns, lineageReceipt })}\n`)
  })

  it('does not forget strict ownership or unlink a stale target replaced during cleanup', async () => {
    const turns = [
      { role: 'user', content: 'stale race user' },
      { role: 'assistant', content: 'stale race assistant' },
    ]
    const lineageReceipt = productionLineageReceipt(turns)
    await persistConversationSeed(CONVERSATION_ID, turns, {
      attemptId: 'stale-cleanup-race-seed',
      lineageReceipt,
    })
    const finalPath = contextPath(contextDir)
    const originalBytes = readFileSync(finalPath)
    const originalIdentity = lstatSync(finalPath)
    const displacedPath = join(root, 'stale-cleanup-displaced.json')
    const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000)
    utimesSync(finalPath, old, old)
    let replaced = false
    _configure({
      fs: {
        existsSync,
        lstatSync,
        mkdirSync,
        readFileSync,
        readdirSync,
        statSync(path: string) {
          const observed = statSync(path)
          if (!replaced && path === finalPath) {
            replaced = true
            renameSync(finalPath, displacedPath)
            writeFileSync(finalPath, originalBytes)
          }
          return observed
        },
        unlinkSync,
        writeFileSync,
      },
    })
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})

    cleanupStaleFiles()

    expect(replaced).toBe(true)
    expect(warning).toHaveBeenCalledWith(expect.stringMatching(/changed|race/i))
    expect(readFileSync(finalPath)).toEqual(originalBytes)
    expect(lstatSync(finalPath).ino).not.toBe(originalIdentity.ino)
    expect(_getContext(CONVERSATION_ID)?.turns).toEqual(turns)
    expect(() => recordUserMessage(CONVERSATION_ID, 'must not rebaseline')).toThrow(
      /changed|race/i,
    )
  })

  it.each([
    ['new publication', 'semantic-equal raw rewrite'],
    ['new publication', 'identical-byte inode swap'],
    ['initial existing adoption', 'semantic-equal raw rewrite'],
    ['initial existing adoption', 'identical-byte inode swap'],
    ['EEXIST adoption race', 'semantic-equal raw rewrite'],
    ['EEXIST adoption race', 'identical-byte inode swap'],
  ])('retains exact seed proof after %s and rejects a later %s', async (branch, mutation) => {
    const turns = [
      { role: 'user', content: 'seed user' },
      { role: 'assistant', content: 'seed assistant' },
    ]
    const lineageReceipt = productionLineageReceipt(turns)
    const expectedBytes = `${JSON.stringify({ turns, lineageReceipt })}\n`
    const finalPath = contextPath(contextDir)
    if (branch === 'initial existing adoption') writeFileSync(finalPath, expectedBytes)

    await persistConversationSeed(CONVERSATION_ID, turns, {
      attemptId: `proof-${branch.replaceAll(' ', '-')}-${mutation.replaceAll(' ', '-')}`,
      allowExisting: branch !== 'new publication',
      lineageReceipt,
      onStage(stage: string) {
        if (branch === 'EEXIST adoption race' && stage === 'seedStaged') {
          writeFileSync(finalPath, expectedBytes)
        }
      },
    })

    if (mutation === 'semantic-equal raw rewrite') {
      writeFileSync(finalPath, JSON.stringify(JSON.parse(expectedBytes), null, 2))
    } else {
      renameSync(finalPath, join(root, `displaced-${branch.replaceAll(' ', '-')}.json`))
      writeFileSync(finalPath, expectedBytes)
    }
    const changedBytes = readFileSync(finalPath)
    const changedIdentity = lstatSync(finalPath)

    expect(() => recordUserMessage(CONVERSATION_ID, 'must not rebaseline')).toThrow(
      /changed|race/i,
    )
    expect(readFileSync(finalPath)).toEqual(changedBytes)
    expect(lstatSync(finalPath).ino).toBe(changedIdentity.ino)
    expect(_getContext(CONVERSATION_ID)?.turns).toEqual(turns)
  })

  it.each(['semantic-equal raw rewrite', 'identical-byte inode swap'])(
    'retains strict seed proof across restart and rejects a later %s',
    async (mutation) => {
      const turns = [
        { role: 'user', content: 'restart seed user' },
        { role: 'assistant', content: 'restart seed assistant' },
      ]
      const lineageReceipt = productionLineageReceipt(turns)
      await persistConversationSeed(CONVERSATION_ID, turns, {
        attemptId: `restart-proof-${mutation.replaceAll(' ', '-')}`,
        lineageReceipt,
      })
      const finalPath = contextPath(contextDir)
      const expectedBytes = readFileSync(finalPath)
      _reset()
      _configure({ contextDir, debounceMs: 60_000 })
      expect(_getContext(CONVERSATION_ID)?.turns).toEqual(turns)

      if (mutation === 'semantic-equal raw rewrite') {
        writeFileSync(finalPath, JSON.stringify(JSON.parse(expectedBytes.toString()), null, 2))
      } else {
        renameSync(finalPath, join(root, 'restart-displaced-seed.json'))
        writeFileSync(finalPath, expectedBytes)
      }
      const changedBytes = readFileSync(finalPath)
      const changedIdentity = lstatSync(finalPath)

      expect(() => recordUserMessage(CONVERSATION_ID, 'must not restart-rebaseline')).toThrow(
        /changed|race/i,
      )
      expect(readFileSync(finalPath)).toEqual(changedBytes)
      expect(lstatSync(finalPath).ino).toBe(changedIdentity.ino)
      expect(_getContext(CONVERSATION_ID)?.turns).toEqual(turns)
    },
  )

  it.each([
    ['same process', 'semantic-equal raw rewrite'],
    ['same process', 'identical-byte inode swap'],
    ['restart load', 'semantic-equal raw rewrite'],
    ['restart load', 'identical-byte inode swap'],
  ])('does not let a completed %s retry launder a %s', async (lifecycle, mutation) => {
    const turns = [
      { role: 'user', content: 'retry seed user' },
      { role: 'assistant', content: 'retry seed assistant' },
    ]
    const lineageReceipt = productionLineageReceipt(turns)
    await persistConversationSeed(CONVERSATION_ID, turns, {
      attemptId: `retry-proof-${lifecycle.replaceAll(' ', '-')}-${mutation.replaceAll(' ', '-')}`,
      lineageReceipt,
    })
    const finalPath = contextPath(contextDir)
    const expectedBytes = readFileSync(finalPath)
    if (lifecycle === 'restart load') {
      _reset()
      _configure({ contextDir, debounceMs: 60_000 })
      expect(_getContext(CONVERSATION_ID)?.turns).toEqual(turns)
    }
    if (mutation === 'semantic-equal raw rewrite') {
      writeFileSync(finalPath, JSON.stringify(JSON.parse(expectedBytes.toString()), null, 2))
    } else {
      renameSync(finalPath, join(root, `retry-displaced-${lifecycle.replaceAll(' ', '-')}.json`))
      writeFileSync(finalPath, expectedBytes)
    }
    const changedBytes = readFileSync(finalPath)
    const changedIdentity = lstatSync(finalPath)

    await expect(persistConversationSeed(CONVERSATION_ID, turns, {
      attemptId: `completed-retry-${lifecycle.replaceAll(' ', '-')}-${mutation.replaceAll(' ', '-')}`,
      allowExisting: true,
      allowMutableExisting: true,
      lineageReceipt,
    })).rejects.toThrow(/changed|race|corrupt/i)
    expect(() => recordUserMessage(CONVERSATION_ID, 'must not retry-rebaseline')).toThrow(
      /changed|race/i,
    )
    expect(readFileSync(finalPath)).toEqual(changedBytes)
    expect(lstatSync(finalPath).ino).toBe(changedIdentity.ino)
    expect(_getContext(CONVERSATION_ID)?.turns).toEqual(turns)
  })

  it('rejects completed retry while strict rolling turns are dirty without losing them', async () => {
    const turns = [
      { role: 'user', content: 'dirty retry seed user' },
      { role: 'assistant', content: 'dirty retry seed assistant' },
    ]
    const lineageReceipt = productionLineageReceipt(turns)
    await persistConversationSeed(CONVERSATION_ID, turns, {
      attemptId: 'dirty-retry-seed',
      lineageReceipt,
    })
    recordUserMessage(CONVERSATION_ID, 'pending child user')
    recordAssistantMessage(CONVERSATION_ID, 'pending child assistant')
    const pending = JSON.parse(JSON.stringify(_getContext(CONVERSATION_ID)))

    await expect(persistConversationSeed(CONVERSATION_ID, turns, {
      attemptId: 'dirty-completed-retry',
      allowExisting: true,
      allowMutableExisting: true,
      lineageReceipt,
    })).rejects.toThrow(/pending strict mutation/i)
    expect(_getContext(CONVERSATION_ID)).toEqual(pending)

    flushAll()
    const stored = JSON.parse(readFileSync(contextPath(contextDir), 'utf8'))
    expect(stored).toEqual(pending)
    expect(stored.turns.map((turn: any) => turn.content)).toEqual([
      'dirty retry seed user',
      'dirty retry seed assistant',
      'pending child user',
      'pending child assistant',
    ])
  })

  it.each(['semantic-equal raw rewrite', 'identical-byte inode swap'])(
    'retains exact clean rolling proof after flush and rejects a later %s',
    async (mutation) => {
      const turns = [
        { role: 'user', content: 'clean rolling seed user' },
        { role: 'assistant', content: 'clean rolling seed assistant' },
      ]
      const lineageReceipt = productionLineageReceipt(turns)
      await persistConversationSeed(CONVERSATION_ID, turns, {
        attemptId: `clean-rolling-${mutation.replaceAll(' ', '-')}`,
        lineageReceipt,
      })
      recordUserMessage(CONVERSATION_ID, 'persisted child user')
      recordAssistantMessage(CONVERSATION_ID, 'persisted child assistant')
      flushAll()
      const finalPath = contextPath(contextDir)
      const cleanBytes = readFileSync(finalPath)
      if (mutation === 'semantic-equal raw rewrite') {
        writeFileSync(finalPath, JSON.stringify(JSON.parse(cleanBytes.toString()), null, 2))
      } else {
        renameSync(finalPath, join(root, 'clean-rolling-displaced.json'))
        writeFileSync(finalPath, cleanBytes)
      }
      const changedBytes = readFileSync(finalPath)
      const changedIdentity = lstatSync(finalPath)

      expect(() => recordUserMessage(CONVERSATION_ID, 'must not clean-rebaseline')).toThrow(
        /changed|race/i,
      )
      expect(() => clearContext(CONVERSATION_ID)).toThrow(/changed|race/i)
      expect(readFileSync(finalPath)).toEqual(changedBytes)
      expect(lstatSync(finalPath).ino).toBe(changedIdentity.ino)
    },
  )

  it('records one bounded user/assistant pair with Pi provenance and bounded tool summaries', () => {
    const result = recordPiCompletedTurn({
      conversationId: CONVERSATION_ID,
      requestId: 'req_001',
      runtimeSessionId: RUNTIME_ID,
      userContent: 'u'.repeat(2_050),
      assistantContent: 'a'.repeat(2_050),
      toolUses: [
        { name: 'Read', result: 'r'.repeat(1_050), isError: false },
        { name: 'Bash', result: 'failed', isError: true },
      ],
    })

    expect(result).toBe('recorded')
    const context = _getContext(CONVERSATION_ID)
    expect(context).toMatchObject({
      piMirror: {
        schemaVersion: 1,
        owner: 'pi',
        runtimeSessionId: RUNTIME_ID,
        committedRequests: [
          { requestId: 'req_001', pairSha256: expect.stringMatching(/^[a-f0-9]{64}$/) },
        ],
      },
    })
    expect(context.turns).toHaveLength(2)
    expect(context.turns[0]).toMatchObject({ role: 'user' })
    expect(context.turns[0].content).toHaveLength(2_015)
    expect(context.turns[1]).toMatchObject({
      role: 'assistant',
      tools: [
        { name: 'Read', result: expect.stringMatching(/\[truncated\]$/), isError: false },
        { name: 'Bash', result: 'failed', isError: true },
      ],
    })
    expect(context.turns[1].content).toHaveLength(2_015)
    expect(Number.isFinite(context.turns[0].timestamp)).toBe(true)
    expect(Number.isFinite(context.turns[1].timestamp)).toBe(true)
  })

  it('preserves fixed-key filesTouched evidence in the pair receipt and snapshot hash', async () => {
    recordPiCompletedTurn({
      conversationId: CONVERSATION_ID,
      requestId: 'req_files',
      runtimeSessionId: RUNTIME_ID,
      userContent: 'inspect',
      assistantContent: 'done',
      filesTouched: [{ tool: 'Read', path: '/tmp/a.ts', ignored: true }],
    })
    const stored = _getContext(CONVERSATION_ID)
    expect(stored.turns[1].filesTouched).toEqual([{ path: '/tmp/a.ts', tool: 'Read' }])
    const expectedPairHash = sha256(JSON.stringify([
      { role: 'user', content: 'inspect' },
      {
        role: 'assistant',
        content: 'done',
        filesTouched: [{ path: '/tmp/a.ts', tool: 'Read' }],
      },
    ]))
    expect(stored.piMirror.committedRequests[0].pairSha256).toBe(expectedPairHash)

    const snapshot = await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })
    expect(snapshot.turns[1].filesTouched).toEqual([{ path: '/tmp/a.ts', tool: 'Read' }])
    expect(snapshot.turnsSha256).toBe(sha256(JSON.stringify(snapshot.turns)))
  })

  it('deduplicates an exact request after reload and rejects a conflicting replay', () => {
    const input = {
      conversationId: CONVERSATION_ID,
      requestId: 'req_reload',
      runtimeSessionId: RUNTIME_ID,
      userContent: 'hello',
      assistantContent: 'world',
      toolUses: [{ name: 'Read', result: 'ok', isError: false }],
    }
    expect(recordPiCompletedTurn(input)).toBe('recorded')
    flushAll()

    _reset()
    _configure({ contextDir, debounceMs: 60_000 })
    expect(recordPiCompletedTurn(input)).toBe('duplicate')
    expect(_getContext(CONVERSATION_ID).turns).toHaveLength(2)

    expect(() =>
      recordPiCompletedTurn({ ...input, assistantContent: 'different' }),
    ).toThrow(/conflicting duplicate/i)
    expect(_getContext(CONVERSATION_ID).turns).toHaveLength(2)
  })

  it('requires one stable real runtime binding without mutating state on failure', () => {
    expect(() =>
      recordPiCompletedTurn({
        conversationId: CONVERSATION_ID,
        requestId: 'req_null',
        runtimeSessionId: null,
        userContent: 'hello',
        assistantContent: 'world',
      }),
    ).toThrow(/runtime session id/i)
    expect(_getContext(CONVERSATION_ID)).toBeNull()

    recordPiCompletedTurn({
      conversationId: CONVERSATION_ID,
      requestId: 'req_bound',
      runtimeSessionId: RUNTIME_ID,
      userContent: 'hello',
      assistantContent: 'world',
    })
    expect(() =>
      recordPiCompletedTurn({
        conversationId: CONVERSATION_ID,
        requestId: 'req_conflict',
        runtimeSessionId: 'pi_runtime_other',
        userContent: 'next',
        assistantContent: 'reply',
      }),
    ).toThrow(/runtime session id/i)
    expect(_getContext(CONVERSATION_ID).turns).toHaveLength(2)
  })

  it('upgrades only a well-formed legacy transcript and preserves lineage evidence', () => {
    const lineageReceipt = { schemaVersion: 1, digest: 'receipt-bytes-stay' }
    writeFileSync(
      contextPath(contextDir),
      JSON.stringify({ turns: legacyPair(), lineageReceipt }),
    )

    expect(
      recordPiCompletedTurn({
        conversationId: CONVERSATION_ID,
        requestId: 'req_upgrade',
        runtimeSessionId: RUNTIME_ID,
        userContent: 'new user',
        assistantContent: 'new assistant',
      }),
    ).toBe('recorded')
    const context = _getContext(CONVERSATION_ID)
    expect(context.turns.slice(0, 2)).toEqual(legacyPair())
    expect(context.lineageReceipt).toEqual(lineageReceipt)
    expect(context.turns).toHaveLength(4)
    expect(context.piMirror.owner).toBe('pi')
  })

  it('preserves an arbitrary production true-merge prefix and receipts only the trailing Pi suffix', async () => {
    const lineageTurns = [
      { role: 'assistant', content: 'leading assistant' },
      { role: 'assistant', content: 'adjacent assistant' },
      { role: 'user', content: 'first user' },
      { role: 'user', content: 'adjacent user' },
      { role: 'assistant', content: 'later assistant' },
      { role: 'user', content: 'trailing user' },
    ]
    const lineageReceipt = { schemaVersion: 1, source: 'true-merge' }
    writeFileSync(
      contextPath(contextDir),
      JSON.stringify({ turns: lineageTurns, lineageReceipt }),
    )

    recordPiCompletedTurn({
      conversationId: CONVERSATION_ID,
      requestId: 'req_lineage_1',
      runtimeSessionId: RUNTIME_ID,
      userContent: 'new Pi user',
      assistantContent: 'new Pi assistant',
    })
    recordPiCompletedTurn({
      conversationId: CONVERSATION_ID,
      requestId: 'req_lineage_2',
      runtimeSessionId: RUNTIME_ID,
      userContent: 'second Pi user',
      assistantContent: 'second Pi assistant',
    })

    const stored = _getContext(CONVERSATION_ID)
    expect(stored.turns.slice(0, lineageTurns.length)).toEqual(lineageTurns)
    expect(stored.lineageReceipt).toEqual(lineageReceipt)
    expect(stored.piMirror.committedRequests.map((entry: any) => entry.requestId)).toEqual([
      'req_lineage_1',
      'req_lineage_2',
    ])
    expect(stored.piMirror.committedRequests[0].pairSha256).toBe(sha256(JSON.stringify([
      { role: 'user', content: 'new Pi user' },
      { role: 'assistant', content: 'new Pi assistant' },
    ])))

    const snapshot = await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })
    expect(snapshot.turns.slice(0, lineageTurns.length)).toEqual(lineageTurns)
    expect(snapshot.turns.slice(-4)).toEqual([
      { role: 'user', content: 'new Pi user' },
      { role: 'assistant', content: 'new Pi assistant' },
      { role: 'user', content: 'second Pi user' },
      { role: 'assistant', content: 'second Pi assistant' },
    ])
  })

  it.each([39, 40])('retains the exact ordered suffix of a %i-message lineage prefix within the 40-message cap', async (lineageCount) => {
    const lineageTurns = Array.from({ length: lineageCount }, (_, index) => ({
      role: index === lineageCount - 1 ? 'user' : index % 3 === 0 ? 'assistant' : 'user',
      content: `lineage ${index}`,
    }))
    writeFileSync(contextPath(contextDir), JSON.stringify({
      turns: lineageTurns,
      lineageReceipt: { schemaVersion: 1, source: 'bounded-merge' },
    }))

    recordPiCompletedTurn({
      conversationId: CONVERSATION_ID,
      requestId: 'req_lineage_bound',
      runtimeSessionId: RUNTIME_ID,
      userContent: 'Pi user after 40',
      assistantContent: 'Pi assistant after 40',
    })
    const snapshot = await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })

    const evictedPrefixTurns = Math.max(0, lineageTurns.length + 2 - 40)
    expect(snapshot.turnCount).toBe(40)
    expect(snapshot.turns).toHaveLength(40)
    expect(snapshot.turns.slice(0, -2)).toEqual(lineageTurns.slice(evictedPrefixTurns))
    expect(snapshot.turns.slice(-2)).toEqual([
      { role: 'user', content: 'Pi user after 40' },
      { role: 'assistant', content: 'Pi assistant after 40' },
    ])
  })

  it('validates a lineage transition base and keeps its ordered legacy tail on the next Pi completion', async () => {
    const lineageTurns = [
      { role: 'assistant', content: 'merge assistant' },
      { role: 'user', content: 'merge user one' },
      { role: 'user', content: 'merge trailing user' },
    ]
    writeFileSync(contextPath(contextDir), JSON.stringify({
      turns: lineageTurns,
      lineageReceipt: { schemaVersion: 1, source: 'transition-merge' },
    }))
    recordPiCompletedTurn({
      conversationId: CONVERSATION_ID,
      requestId: 'req_before_transition',
      runtimeSessionId: RUNTIME_ID,
      userContent: 'first Pi user',
      assistantContent: 'first Pi assistant',
    })
    await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })
    recordUserMessage(CONVERSATION_ID, 'legacy user')
    recordAssistantMessage(CONVERSATION_ID, 'legacy assistant', [])
    flushAll()

    const transitioned = JSON.parse(readFileSync(contextPath(contextDir), 'utf8'))
    expect(transitioned.piTransition).toMatchObject({
      schemaVersion: 2,
      fromOwner: 'pi',
      baseTurnCount: 5,
      committedRequests: [expect.objectContaining({ requestId: 'req_before_transition' })],
    })

    _reset()
    _configure({ contextDir, debounceMs: 60_000 })
    recordPiCompletedTurn({
      conversationId: CONVERSATION_ID,
      requestId: 'req_after_transition',
      runtimeSessionId: RUNTIME_ID,
      userContent: 'second Pi user',
      assistantContent: 'second Pi assistant',
    })
    const snapshot = await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })

    expect(snapshot.turns.map((turn: any) => ({ role: turn.role, content: turn.content }))).toEqual([
      ...lineageTurns,
      { role: 'user', content: 'first Pi user' },
      { role: 'assistant', content: 'first Pi assistant' },
      { role: 'user', content: 'legacy user' },
      { role: 'assistant', content: 'legacy assistant' },
      { role: 'user', content: 'second Pi user' },
      { role: 'assistant', content: 'second Pi assistant' },
    ])
    const stored = JSON.parse(readFileSync(contextPath(contextDir), 'utf8'))
    expect(stored.piMirror.committedRequests).toEqual([
      expect.objectContaining({ requestId: 'req_after_transition' }),
    ])
  })

  it('starts a legacy tail with user from an odd-total lineage mirror and closes an orphan before Pi recanonicalization', async () => {
    const lineageTurns = [{ role: 'assistant', content: 'odd lineage prefix' }]
    writeFileSync(contextPath(contextDir), JSON.stringify({
      turns: lineageTurns,
      lineageReceipt: { schemaVersion: 1, source: 'odd-transition' },
    }))
    recordPiCompletedTurn({
      conversationId: CONVERSATION_ID,
      requestId: 'req_odd_before',
      runtimeSessionId: RUNTIME_ID,
      userContent: 'first Pi user',
      assistantContent: 'first Pi assistant',
    })
    await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })
    expect(_getContext(CONVERSATION_ID).turns).toHaveLength(3)

    expect(() => recordAssistantMessage(CONVERSATION_ID, 'invalid assistant', [])).toThrow(/expected user/i)
    expect(_getContext(CONVERSATION_ID).turns).toHaveLength(3)
    recordUserMessage(CONVERSATION_ID, 'orphan legacy user')
    flushAll()

    _reset()
    _configure({ contextDir, debounceMs: 60_000 })
    recordPiCompletedTurn({
      conversationId: CONVERSATION_ID,
      requestId: 'req_odd_after',
      runtimeSessionId: RUNTIME_ID,
      userContent: 'second Pi user',
      assistantContent: 'second Pi assistant',
    })
    const snapshot = await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })

    expect(snapshot.turns.map((turn: any) => ({ role: turn.role, content: turn.content }))).toEqual([
      ...lineageTurns,
      { role: 'user', content: 'first Pi user' },
      { role: 'assistant', content: 'first Pi assistant' },
      { role: 'user', content: 'orphan legacy user' },
      { role: 'assistant', content: '' },
      { role: 'user', content: 'second Pi user' },
      { role: 'assistant', content: 'second Pi assistant' },
    ])
    expect(JSON.parse(readFileSync(contextPath(contextDir), 'utf8')).piMirror.committedRequests).toEqual([
      expect.objectContaining({ requestId: 'req_odd_after' }),
    ])
  })

  it('keeps a full lineage transition at 40 messages by trimming arbitrary prefix evidence first', async () => {
    const lineageTurns = Array.from({ length: 40 }, (_, index) => ({
      role: index === 39 ? 'user' : index % 3 === 0 ? 'assistant' : 'user',
      content: `transition lineage ${index}`,
    }))
    writeFileSync(contextPath(contextDir), JSON.stringify({
      turns: lineageTurns,
      lineageReceipt: { schemaVersion: 1, source: 'transition-bound' },
    }))
    recordPiCompletedTurn({
      conversationId: CONVERSATION_ID,
      requestId: 'req_transition_bound',
      runtimeSessionId: RUNTIME_ID,
      userContent: 'Pi at bound',
      assistantContent: 'Pi reply at bound',
    })
    await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })

    recordUserMessage(CONVERSATION_ID, 'legacy bound user')
    recordAssistantMessage(CONVERSATION_ID, 'legacy bound assistant', [])
    const transitioned = _getContext(CONVERSATION_ID)

    expect(transitioned.turns).toHaveLength(40)
    expect(transitioned.turns.slice(0, 36)).toEqual(lineageTurns.slice(4))
    expect(transitioned.turns.slice(-4).map((turn: any) => turn.content)).toEqual([
      'Pi at bound',
      'Pi reply at bound',
      'legacy bound user',
      'legacy bound assistant',
    ])
    expect(transitioned.piTransition).toMatchObject({
      schemaVersion: 2,
      baseTurnCount: 38,
      committedRequests: [expect.objectContaining({ requestId: 'req_transition_bound' })],
    })
    flushAll()
    expect(JSON.parse(readFileSync(contextPath(contextDir), 'utf8')).turns).toHaveLength(40)
  })

  it('trims an oldest receipt-backed pair only after the arbitrary lineage prefix is exhausted', () => {
    writeFileSync(contextPath(contextDir), JSON.stringify({
      turns: [{ role: 'assistant', content: 'only arbitrary prefix' }],
      lineageReceipt: { schemaVersion: 1, source: 'receipt-trim' },
    }))
    for (let index = 0; index < 20; index += 1) {
      recordPiCompletedTurn({
        conversationId: CONVERSATION_ID,
        requestId: `req_receipt_${index}`,
        runtimeSessionId: RUNTIME_ID,
        userContent: `Pi user ${index}`,
        assistantContent: `Pi assistant ${index}`,
      })
    }
    expect(_getContext(CONVERSATION_ID).turns).toHaveLength(40)
    expect(_getContext(CONVERSATION_ID).piMirror.committedRequests).toHaveLength(20)

    recordUserMessage(CONVERSATION_ID, 'legacy after receipts')
    const transitioned = _getContext(CONVERSATION_ID)
    expect(transitioned.turns).toHaveLength(39)
    expect(transitioned.turns.at(-1)).toMatchObject({
      role: 'user',
      content: 'legacy after receipts',
    })
    expect(transitioned.piTransition).toMatchObject({
      schemaVersion: 2,
      baseTurnCount: 38,
    })
    expect(transitioned.piTransition.committedRequests).toHaveLength(19)
    expect(transitioned.piTransition.committedRequests[0].requestId).toBe('req_receipt_1')

    recordAssistantMessage(CONVERSATION_ID, 'legacy tail remains paired', [])
    expect(_getContext(CONVERSATION_ID).turns).toHaveLength(40)
    expect(_getContext(CONVERSATION_ID).turns.slice(-2).map((turn: any) => turn.content)).toEqual([
      'legacy after receipts',
      'legacy tail remains paired',
    ])
  })

  it.each([
    ['incomplete pair', { turns: [legacyPair()[0]] }],
    ['wrong ordering', { turns: [...legacyPair()].reverse() }],
    ['unknown top-level key', { turns: legacyPair(), foreign: true }],
    [
      'out-of-bound legacy content',
      { turns: [{ ...legacyPair()[0], content: 'x'.repeat(2_016) }, legacyPair()[1]] },
    ],
  ])('refuses malformed legacy input: %s', (_label, value) => {
    const bytes = JSON.stringify(value)
    writeFileSync(contextPath(contextDir), bytes)

    expect(() =>
      recordPiCompletedTurn({
        conversationId: CONVERSATION_ID,
        requestId: 'req_bad_legacy',
        runtimeSessionId: RUNTIME_ID,
        userContent: 'new user',
        assistantContent: 'new assistant',
      }),
    ).toThrow(/conversation context/i)
    expect(readFileSync(contextPath(contextDir), 'utf8')).toBe(bytes)
  })

  it('rejects an oversized true-merge seed without changing its bytes', () => {
    const bytes = JSON.stringify({
      turns: Array.from({ length: 41 }, (_, index) => ({
        role: index % 2 === 0 ? 'user' : 'assistant',
        content: `lineage ${index}`,
      })),
      lineageReceipt: { schemaVersion: 1, source: 'oversized' },
    })
    writeFileSync(contextPath(contextDir), bytes)

    expect(() => recordPiCompletedTurn({
      conversationId: CONVERSATION_ID,
      requestId: 'req_oversized_lineage',
      runtimeSessionId: RUNTIME_ID,
      userContent: 'new user',
      assistantContent: 'new assistant',
    })).toThrow(/lineage|conversation context/i)
    expect(readFileSync(contextPath(contextDir), 'utf8')).toBe(bytes)
  })

  it('retains exactly 20 complete pairs and their matching request receipts', () => {
    for (let index = 0; index < 25; index += 1) {
      recordPiCompletedTurn({
        conversationId: CONVERSATION_ID,
        requestId: `req_${index}`,
        runtimeSessionId: RUNTIME_ID,
        userContent: `user ${index}`,
        assistantContent: `assistant ${index}`,
      })
    }
    const context = _getContext(CONVERSATION_ID)
    expect(context.turns).toHaveLength(40)
    expect(context.turns[0].content).toBe('user 5')
    expect(context.piMirror.committedRequests).toHaveLength(20)
    expect(context.piMirror.committedRequests[0].requestId).toBe('req_5')
  })

  it('unions Pi into existing continuity engines without erasing prior owners', async () => {
    let mirrored: any = null
    _configure({
      continuityRoot: join(root, 'continuity'),
      continuityStore: {
        async updateContinuity(_root: string, _id: string, mutate: Function) {
          mirrored = mutate({ engines: ['claude', 'legacy'] })
        },
      },
    })

    recordPiCompletedTurn({
      conversationId: CONVERSATION_ID,
      requestId: 'req_union',
      runtimeSessionId: RUNTIME_ID,
      userContent: 'hello',
      assistantContent: 'world',
    })

    await vi.waitFor(() => expect(mirrored).not.toBeNull())
    expect(mirrored.engines).toEqual(['claude', 'legacy', 'pi'])
  })

  it('invalidates Pi ownership for a legacy turn, then re-canonicalizes the full history on the next Pi turn', async () => {
    recordPiCompletedTurn({
      conversationId: CONVERSATION_ID,
      requestId: 'req_pi_1',
      runtimeSessionId: RUNTIME_ID,
      userContent: 'pi user',
      assistantContent: 'pi assistant',
    })
    await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })

    recordUserMessage(CONVERSATION_ID, 'claude user')
    await expect(snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })).rejects.toThrow(/pi mirror|pi/i)
    recordAssistantMessage(CONVERSATION_ID, 'claude assistant', [])
    recordPiCompletedTurn({
      conversationId: CONVERSATION_ID,
      requestId: 'req_pi_2',
      runtimeSessionId: RUNTIME_ID,
      userContent: 'pi again',
      assistantContent: 'pi reply',
    })

    const snapshot = await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })
    expect(snapshot.turns.map((turn: any) => turn.content)).toEqual([
      'pi user', 'pi assistant', 'claude user', 'claude assistant', 'pi again', 'pi reply',
    ])
  })
})

describe('strict Pi conversation context snapshot', () => {
  let root: string
  let contextDir: string
  const originalPlatform = process.platform

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orion-pi-snapshot-'))
    contextDir = join(root, 'context')
    mkdirSync(contextDir)
    _reset()
    _configure({ contextDir, debounceMs: 60_000 })
  })

  afterEach(() => {
    _reset()
    Object.defineProperty(process, 'platform', { value: originalPlatform })
    rmSync(root, { recursive: true, force: true })
  })

  function recordPair(index: number): void {
    recordPiCompletedTurn({
      conversationId: CONVERSATION_ID,
      requestId: `req_${index}`,
      runtimeSessionId: RUNTIME_ID,
      userContent: `user ${index} ${'u'.repeat(200)}`,
      assistantContent: `assistant ${index} ${'a'.repeat(200)}`,
      toolUses: [{ name: 'Read', result: `result ${index}`, isError: false }],
    })
  }

  it('atomically flushes dirty state and returns immutable evidence plus the exact existing seed', async () => {
    for (let index = 0; index < 20; index += 1) recordPair(index)
    expect(() => lstatSync(contextPath(contextDir))).toThrow()

    const snapshot = await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })

    expect(snapshot).toMatchObject({
      schemaVersion: 1,
      owner: 'pi',
      runtimeSessionId: RUNTIME_ID,
      turnCount: 40,
      turnsSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      seedPayloadSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    })
    expect(snapshot.turns).toHaveLength(40)
    expect(snapshot.turns[0]).toEqual({ role: 'user', content: expect.any(String) })
    expect(snapshot.turns[1]).toEqual({
      role: 'assistant',
      content: expect.any(String),
      tools: [{ name: 'Read', result: 'result 0', isError: false }],
    })
    expect(snapshot.turnsSha256).toBe(sha256(JSON.stringify(snapshot.turns)))
    expect(snapshot.seedPayload).toBe(buildCrossEngineContext(snapshot.turns))
    expect(snapshot.seedPayloadSha256).toBe(sha256(snapshot.seedPayload))
    expect(snapshot.seedPayload).not.toContain('user 0 ')
    expect(snapshot.seedPayload).toContain('user 10 ')
    expect(Object.isFrozen(snapshot)).toBe(true)
    expect(Object.isFrozen(snapshot.turns)).toBe(true)
    expect(Object.isFrozen(snapshot.turns[1].tools)).toBe(true)
    expect(() => {
      ;(snapshot.turns[0] as { content: string }).content = 'mutated'
    }).toThrow()
  })

  it('persists the latest project-switch transition proof across a 40-message truncating adopted turn and reload', async () => {
    for (let index = 0; index < 20; index += 1) recordPair(index)
    await flushAll()

    const preparedSnapshot = await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })
    const adoptedRuntimeId = 'pi_runtime_adopted_001'
    recordPiCompletedTurn({
      conversationId: CONVERSATION_ID,
      requestId: 'req_adopted_first',
      runtimeSessionId: adoptedRuntimeId,
      userContent: 'adopted user',
      assistantContent: 'adopted assistant',
      projectSwitchCanonicalTransition: transitionInput(
        RUNTIME_ID,
        adoptedRuntimeId,
        preparedSnapshot,
      ),
    })
    await flushAll()

    _reset()
    _configure({ contextDir, debounceMs: 60_000 })

    const adoptedSnapshot = await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: adoptedRuntimeId,
    })
    expect(adoptedSnapshot.turnCount).toBe(40)
    expect(adoptedSnapshot.turns[0]).toEqual({
      role: 'user',
      content: 'user 1 u'.concat('u'.repeat(199)),
    })
    expect(adoptedSnapshot.turns.at(-2)).toEqual({
      role: 'user',
      content: 'adopted user',
    })
    expect(adoptedSnapshot.turns.at(-1)).toEqual({
      role: 'assistant',
      content: 'adopted assistant',
    })
    expect(adoptedSnapshot.latestProjectSwitchTransition).toEqual({
      schema: 'orion.pi-project-switch.canonical-transition-receipt',
      version: 1,
      operationKey: projectSwitchOperationKey(CONVERSATION_ID, RUNTIME_ID),
      expectedRuntimeSessionId: RUNTIME_ID,
      adoptedRuntimeSessionId: adoptedRuntimeId,
      preparedTurnCount: 40,
      preparedTurnsSha256: preparedSnapshot.turnsSha256,
      preparedSeedPayloadSha256: preparedSnapshot.seedPayloadSha256,
      transitionRequestId: 'req_adopted_first',
      transitionPairSha256: pairDigest('adopted user', 'adopted assistant'),
      resultingRuntimeSessionId: adoptedRuntimeId,
      resultingCommittedRequest: {
        requestId: 'req_adopted_first',
        pairSha256: pairDigest('adopted user', 'adopted assistant'),
      },
      receiptSha256: expect.any(String),
    })
    expect(adoptedSnapshot.latestProjectSwitchTransition?.receiptSha256).toBe(
      projectSwitchProofHash(adoptedSnapshot.latestProjectSwitchTransition as Record<string, unknown>),
    )
  })

  it.each([
    ['extra proof key', (stored: any) => {
      stored.piMirror.latestProjectSwitchTransition.extra = true
    }],
    ['missing proof key', (stored: any) => {
      delete stored.piMirror.latestProjectSwitchTransition.preparedTurnsSha256
    }],
    ['bad proof hash', (stored: any) => {
      stored.piMirror.latestProjectSwitchTransition.receiptSha256 = '0'.repeat(64)
    }],
    ['wrong transition request identity', (stored: any) => {
      stored.piMirror.latestProjectSwitchTransition.transitionRequestId = 'req_other'
      stored.piMirror.latestProjectSwitchTransition.receiptSha256 = projectSwitchProofHash(
        stored.piMirror.latestProjectSwitchTransition,
      )
    }],
    ['wrong transition pair identity', (stored: any) => {
      stored.piMirror.latestProjectSwitchTransition.transitionPairSha256 = '1'.repeat(64)
      stored.piMirror.latestProjectSwitchTransition.receiptSha256 = projectSwitchProofHash(
        stored.piMirror.latestProjectSwitchTransition,
      )
    }],
    ['wrong resulting committed request id', (stored: any) => {
      stored.piMirror.latestProjectSwitchTransition.resultingCommittedRequest.requestId = 'req_other'
      stored.piMirror.latestProjectSwitchTransition.receiptSha256 = projectSwitchProofHash(
        stored.piMirror.latestProjectSwitchTransition,
      )
    }],
    ['wrong resulting committed request pair', (stored: any) => {
      stored.piMirror.latestProjectSwitchTransition.resultingCommittedRequest.pairSha256 = '2'.repeat(64)
      stored.piMirror.latestProjectSwitchTransition.receiptSha256 = projectSwitchProofHash(
        stored.piMirror.latestProjectSwitchTransition,
      )
    }],
    ['wrong adopted id in proof topology', (stored: any) => {
      stored.piMirror.latestProjectSwitchTransition.adoptedRuntimeSessionId = 'pi_runtime_other'
      stored.piMirror.latestProjectSwitchTransition.receiptSha256 = projectSwitchProofHash(
        stored.piMirror.latestProjectSwitchTransition,
      )
    }],
  ])('fails closed on persisted reload when the latest project-switch proof has %s', async (_label, mutate) => {
    recordPair(1)
    const preparedSnapshot = await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })
    const adoptedRuntimeId = 'pi_runtime_adopted_invalid_001'
    recordPiCompletedTurn({
      conversationId: CONVERSATION_ID,
      requestId: 'req_transition_invalid',
      runtimeSessionId: adoptedRuntimeId,
      userContent: 'adopted user',
      assistantContent: 'adopted assistant',
      projectSwitchCanonicalTransition: transitionInput(
        RUNTIME_ID,
        adoptedRuntimeId,
        preparedSnapshot,
      ),
    })
    await flushAll()

    mutateStoredContext(contextDir, mutate)
    _reset()
    _configure({ contextDir, debounceMs: 60_000 })

    await expect(snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: adoptedRuntimeId,
    })).rejects.toThrow(/project-switch|receipt|pi|context/i)
  })

  it('preserves the latest project-switch transition proof across later normal adopted turns', async () => {
    recordPair(1)
    const preparedSnapshot = await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })
    const adoptedRuntimeId = 'pi_runtime_adopted_preserve_001'
    recordPiCompletedTurn({
      conversationId: CONVERSATION_ID,
      requestId: 'req_transition_preserve',
      runtimeSessionId: adoptedRuntimeId,
      userContent: 'adopted user',
      assistantContent: 'adopted assistant',
      projectSwitchCanonicalTransition: transitionInput(
        RUNTIME_ID,
        adoptedRuntimeId,
        preparedSnapshot,
      ),
    })
    await flushAll()
    const firstAdopted = await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: adoptedRuntimeId,
    })

    recordPiCompletedTurn({
      conversationId: CONVERSATION_ID,
      requestId: 'req_transition_preserve_later',
      runtimeSessionId: adoptedRuntimeId,
      userContent: 'later user',
      assistantContent: 'later assistant',
    })
    await flushAll()
    _reset()
    _configure({ contextDir, debounceMs: 60_000 })

    const reloaded = await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: adoptedRuntimeId,
    })
    expect(reloaded.latestProjectSwitchTransition).toEqual(
      firstAdopted.latestProjectSwitchTransition,
    )
  })

  it('replaces the latest project-switch transition proof only on a later authenticated project switch', async () => {
    recordPair(1)
    const firstPrepared = await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })
    const firstAdoptedRuntimeId = 'pi_runtime_adopted_replace_001'
    recordPiCompletedTurn({
      conversationId: CONVERSATION_ID,
      requestId: 'req_transition_first',
      runtimeSessionId: firstAdoptedRuntimeId,
      userContent: 'adopted user one',
      assistantContent: 'adopted assistant one',
      projectSwitchCanonicalTransition: transitionInput(
        RUNTIME_ID,
        firstAdoptedRuntimeId,
        firstPrepared,
      ),
    })
    await flushAll()

    recordPiCompletedTurn({
      conversationId: CONVERSATION_ID,
      requestId: 'req_transition_middle',
      runtimeSessionId: firstAdoptedRuntimeId,
      userContent: 'middle user',
      assistantContent: 'middle assistant',
    })
    await flushAll()

    const secondPrepared = await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: firstAdoptedRuntimeId,
    })
    const secondAdoptedRuntimeId = 'pi_runtime_adopted_replace_002'
    recordPiCompletedTurn({
      conversationId: CONVERSATION_ID,
      requestId: 'req_transition_second',
      runtimeSessionId: secondAdoptedRuntimeId,
      userContent: 'adopted user two',
      assistantContent: 'adopted assistant two',
      projectSwitchCanonicalTransition: transitionInput(
        firstAdoptedRuntimeId,
        secondAdoptedRuntimeId,
        secondPrepared,
      ),
    })
    await flushAll()
    _reset()
    _configure({ contextDir, debounceMs: 60_000 })

    const reloaded = await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: secondAdoptedRuntimeId,
    })
    expect(reloaded.latestProjectSwitchTransition).toMatchObject({
      expectedRuntimeSessionId: firstAdoptedRuntimeId,
      adoptedRuntimeSessionId: secondAdoptedRuntimeId,
      transitionRequestId: 'req_transition_second',
    })
    expect(reloaded.latestProjectSwitchTransition).not.toMatchObject({
      transitionRequestId: 'req_transition_first',
    })
  })

  it('keeps hashes stable across storage timestamps/key order and changes them with canonical content', async () => {
    recordPair(1)
    const first = await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })
    const stored = JSON.parse(readFileSync(contextPath(contextDir), 'utf8'))
    stored.turns[0] = {
      timestamp: stored.turns[0].timestamp + 10_000,
      content: stored.turns[0].content,
      role: stored.turns[0].role,
    }
    writeFileSync(contextPath(contextDir), JSON.stringify(stored))
    _reset()
    _configure({ contextDir, debounceMs: 60_000 })

    const reordered = await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })
    expect(reordered.turnsSha256).toBe(first.turnsSha256)
    expect(reordered.seedPayloadSha256).toBe(first.seedPayloadSha256)

    stored.turns[0].content = 'canonical change'
    stored.piMirror.committedRequests[0].pairSha256 = sha256(JSON.stringify([
      { role: stored.turns[0].role, content: stored.turns[0].content },
      {
        role: stored.turns[1].role,
        content: stored.turns[1].content,
        tools: stored.turns[1].tools,
      },
    ]))
    writeFileSync(contextPath(contextDir), JSON.stringify(stored))
    _reset()
    _configure({ contextDir, debounceMs: 60_000 })
    const changed = await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })
    expect(changed.turnsSha256).not.toBe(first.turnsSha256)
    expect(changed.seedPayloadSha256).not.toBe(first.seedPayloadSha256)
  })

  it('publishes through a flushed temp without exposing partial final bytes', async () => {
    recordPair(1)
    const first = await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })
    const priorBytes = readFileSync(contextPath(contextDir), 'utf8')
    recordPair(2)
    const stages: string[] = []

    const second = await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
      onStage(stage: string) {
        stages.push(stage)
        if (stage === 'snapshotTempFlushed') {
          expect(readFileSync(contextPath(contextDir), 'utf8')).toBe(priorBytes)
        }
      },
    })

    expect(stages).toEqual(expect.arrayContaining(['snapshotTempFlushed', 'snapshotPublished']))
    expect(second.turnCount).toBe(4)
    expect(second.turnsSha256).not.toBe(first.turnsSha256)
    expect(readdirSync(contextDir).filter((name) => name.endsWith('.snapshot.tmp'))).toEqual([])
  })

  it('atomically publishes a validated legacy upgrade before its debounce fires', async () => {
    writeFileSync(contextPath(contextDir), JSON.stringify({
      turns: legacyPair('upgrade-now'),
      lineageReceipt: { receipt: 'preserve-me' },
    }))
    recordPiCompletedTurn({
      conversationId: CONVERSATION_ID,
      requestId: 'req_upgrade_now',
      runtimeSessionId: RUNTIME_ID,
      userContent: 'new user',
      assistantContent: 'new assistant',
    })

    const snapshot = await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })

    expect(snapshot.turnCount).toBe(4)
    expect(snapshot.turns[0]).toEqual({ role: 'user', content: 'upgrade-now user' })
    const stored = JSON.parse(readFileSync(contextPath(contextDir), 'utf8'))
    expect(stored.lineageReceipt).toEqual({ receipt: 'preserve-me' })
    expect(stored.piMirror.owner).toBe('pi')
  })

  it('durably recovers a debounced Pi-to-legacy trailing user after restart', async () => {
    recordPair(1)
    await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })
    _configure({ debounceMs: 10 })
    const legacyUser = `legacy crash window ${'l'.repeat(2_050)}`
    recordUserMessage(CONVERSATION_ID, legacyUser)
    await new Promise((resolve) => setTimeout(resolve, 30))

    const transitioned = JSON.parse(readFileSync(contextPath(contextDir), 'utf8'))
    expect(transitioned.piMirror).toBeUndefined()
    expect(transitioned.piTransition).toEqual({ schemaVersion: 1, fromOwner: 'pi' })
    expect(transitioned.turns).toHaveLength(3)
    expect(transitioned.turns[2]).toMatchObject({ role: 'user' })

    _reset()
    _configure({ contextDir, debounceMs: 60_000 })
    expect(hasContext(CONVERSATION_ID)).toBe(true)
    await expect(snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })).rejects.toThrow(/mirror|pi/i)

    recordPiCompletedTurn({
      conversationId: CONVERSATION_ID,
      requestId: 'req_restart_recovery',
      runtimeSessionId: RUNTIME_ID,
      userContent: 'pi after restart',
      assistantContent: 'recovered',
    })
    const snapshot = await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })

    expect(snapshot.turns.slice(-4)).toEqual([
      { role: 'user', content: expect.stringMatching(/^legacy crash window/) },
      { role: 'assistant', content: '' },
      { role: 'user', content: 'pi after restart' },
      { role: 'assistant', content: 'recovered' },
    ])
    expect(snapshot.turnsSha256).toBe(sha256(JSON.stringify(snapshot.turns)))
    expect(snapshot.seedPayload).toBe(buildCrossEngineContext(snapshot.turns))
    const stored = JSON.parse(readFileSync(contextPath(contextDir), 'utf8'))
    expect(stored.piTransition).toBeUndefined()
    expect(stored.piMirror.committedRequests).toHaveLength(1)
    expect(stored.turns.at(-3)).toEqual(expect.objectContaining({
      role: 'assistant',
      content: '',
    }))
    expect(stored.turns.at(-3).tools).toBeUndefined()
    expect(stored.turns.at(-3).filesTouched).toBeUndefined()
  })

  it('trims a 40-message transition by the oldest complete pair', async () => {
    for (let index = 0; index < 20; index += 1) recordPair(index)
    await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })

    recordUserMessage(CONVERSATION_ID, 'legacy boundary user')
    expect(_getContext(CONVERSATION_ID).turns).toHaveLength(39)
    expect(_getContext(CONVERSATION_ID).turns[0].content).toContain('user 1 ')
    expect(_getContext(CONVERSATION_ID).turns.at(-1)).toMatchObject({
      role: 'user',
      content: 'legacy boundary user',
    })
    recordAssistantMessage(CONVERSATION_ID, 'legacy boundary assistant', [])

    const transitioned = _getContext(CONVERSATION_ID)
    expect(transitioned.turns).toHaveLength(40)
    expect(transitioned.turns[0].role).toBe('user')
    expect(transitioned.turns.at(-1)).toMatchObject({
      role: 'assistant',
      content: 'legacy boundary assistant',
    })
    flushAll()
    expect(JSON.parse(readFileSync(contextPath(contextDir), 'utf8')).piTransition).toBeTruthy()
  })

  it('normalizes a 39-message marked suffix before a new Pi pair without claiming old receipts', async () => {
    for (let index = 0; index < 20; index += 1) recordPair(index)
    await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })
    recordUserMessage(CONVERSATION_ID, 'legacy orphan at bound')
    expect(_getContext(CONVERSATION_ID).turns).toHaveLength(39)

    recordPiCompletedTurn({
      conversationId: CONVERSATION_ID,
      requestId: 'req_bound_recanonicalize',
      runtimeSessionId: RUNTIME_ID,
      userContent: 'new pi bound user',
      assistantContent: 'new pi bound assistant',
    })
    const snapshot = await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })

    expect(snapshot.turns).toHaveLength(40)
    expect(snapshot.turns[0]).toMatchObject({ role: 'user' })
    expect(snapshot.turns[0].content).toContain('user 2 ')
    expect(snapshot.turns.slice(-4)).toEqual([
      { role: 'user', content: 'legacy orphan at bound' },
      { role: 'assistant', content: '' },
      { role: 'user', content: 'new pi bound user' },
      { role: 'assistant', content: 'new pi bound assistant' },
    ])
    const stored = JSON.parse(readFileSync(contextPath(contextDir), 'utf8'))
    expect(stored.piMirror.committedRequests).toEqual([
      expect.objectContaining({ requestId: 'req_bound_recanonicalize' }),
    ])
  })

  it('rejects a second orphan user candidate and retains the clean exact proof', async () => {
    recordPair(1)
    await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })
    recordUserMessage(CONVERSATION_ID, 'first orphan')
    flushAll()
    const beforeMemory = JSON.stringify(_getContext(CONVERSATION_ID))
    const finalPath = contextPath(contextDir)
    const beforeDisk = readFileSync(finalPath, 'utf8')

    expect(() => recordUserMessage(CONVERSATION_ID, 'second orphan')).toThrow(/expected assistant/i)
    expect(JSON.stringify(_getContext(CONVERSATION_ID))).toBe(beforeMemory)
    expect(readFileSync(finalPath, 'utf8')).toBe(beforeDisk)

    renameSync(finalPath, `${finalPath}.old-inode`)
    writeFileSync(finalPath, beforeDisk)
    expect(() => recordAssistantMessage(
      CONVERSATION_ID,
      'must not rebaseline replacement',
      [],
    )).toThrow(/changed|race/i)
    expect(JSON.stringify(_getContext(CONVERSATION_ID))).toBe(beforeMemory)
    expect(readFileSync(finalPath, 'utf8')).toBe(beforeDisk)
  })

  it('retains the original proof across multiple marker mutations and preserves a valid replacement', async () => {
    recordPair(1)
    await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })
    const finalPath = contextPath(contextDir)
    const replacementBytes = readFileSync(finalPath, 'utf8')
    recordUserMessage(CONVERSATION_ID, 'legacy dirty user')
    renameSync(finalPath, `${finalPath}.superseded`)
    writeFileSync(finalPath, replacementBytes)
    recordAssistantMessage(CONVERSATION_ID, 'legacy dirty assistant', [])

    flushAll()

    expect(readFileSync(finalPath, 'utf8')).toBe(replacementBytes)
    expect(JSON.parse(readFileSync(finalPath, 'utf8')).piMirror.owner).toBe('pi')
    expect(_getContext(CONVERSATION_ID).piTransition).toBeTruthy()
  })

  it.each(['symlink', 'hardlink', 'parent replacement'])(
    'never downgrades a formerly-Pi %s target into the legacy writer',
    async (raceKind) => {
      recordPair(1)
      await snapshotPiConversationContext(CONVERSATION_ID, {
        expectedRuntimeSessionId: RUNTIME_ID,
      })
      recordUserMessage(CONVERSATION_ID, 'strict transition user')
      const legacyWrite = vi.fn(() => { throw new Error('legacy writer must not run') })
      _configure({ fs: { writeFileSync: legacyWrite } })
      const finalPath = contextPath(contextDir)
      const preservedPath = join(root, `preserved-${raceKind.replaceAll(' ', '-')}.json`)
      const foreignPath = join(root, `foreign-${raceKind.replaceAll(' ', '-')}.json`)
      const foreignBytes = '{"foreign":true}'
      if (raceKind === 'parent replacement') {
        renameSync(contextDir, join(root, 'moved-context'))
        mkdirSync(contextDir)
        writeFileSync(foreignPath, foreignBytes)
      } else {
        renameSync(finalPath, preservedPath)
        writeFileSync(foreignPath, foreignBytes)
        if (raceKind === 'symlink') symlinkSync(foreignPath, finalPath)
        else linkSync(foreignPath, finalPath)
      }

      flushAll()

      expect(legacyWrite).not.toHaveBeenCalled()
      expect(readFileSync(foreignPath, 'utf8')).toBe(foreignBytes)
      if (raceKind !== 'parent replacement') {
        expect(readFileSync(preservedPath, 'utf8')).toContain('"piMirror"')
      }
    },
  )

  it('keeps a version advanced during an async publisher dirty and retryable', async () => {
    recordPair(1)
    let releaseStage!: () => void
    let stageEntered!: () => void
    const entered = new Promise<void>((resolve) => { stageEntered = resolve })
    const release = new Promise<void>((resolve) => { releaseStage = resolve })
    const first = snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
      async onStage(stage: string) {
        if (stage !== 'snapshotTempFlushed') return
        stageEntered()
        await release
      },
    })
    await entered
    recordPair(2)
    releaseStage()

    expect((await first).turnCount).toBe(2)
    expect((await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })).turnCount).toBe(4)
  })

  it.each([
    '',
    '../escape',
    'slash/name',
    'dot.name',
    'a'.repeat(129),
    '💥',
  ])('rejects unsafe conversation ids without touching foreign paths: %j', async (conversationId) => {
    await expect(
      snapshotPiConversationContext(conversationId, { expectedRuntimeSessionId: RUNTIME_ID }),
    ).rejects.toThrow(/conversation id/i)
  })

  it('rejects absent, legacy-only, empty, corrupt, oversized, and mismatched state', async () => {
    await expect(
      snapshotPiConversationContext(CONVERSATION_ID, { expectedRuntimeSessionId: RUNTIME_ID }),
    ).rejects.toThrow(/context/i)

    writeFileSync(contextPath(contextDir), JSON.stringify({ turns: legacyPair() }))
    await expect(
      snapshotPiConversationContext(CONVERSATION_ID, { expectedRuntimeSessionId: RUNTIME_ID }),
    ).rejects.toThrow(/pi/i)

    writeFileSync(contextPath(contextDir), '{bad json')
    _reset()
    _configure({ contextDir, debounceMs: 60_000 })
    await expect(
      snapshotPiConversationContext(CONVERSATION_ID, { expectedRuntimeSessionId: RUNTIME_ID }),
    ).rejects.toThrow(/corrupt|invalid/i)

    writeFileSync(contextPath(contextDir), 'x'.repeat(1_048_577))
    await expect(
      snapshotPiConversationContext(CONVERSATION_ID, { expectedRuntimeSessionId: RUNTIME_ID }),
    ).rejects.toThrow(/large|size/i)

    rmSync(contextPath(contextDir))
    recordPair(1)
    await expect(
      snapshotPiConversationContext(CONVERSATION_ID, {
        expectedRuntimeSessionId: 'pi_runtime_stale',
      }),
    ).rejects.toThrow(/runtime session id/i)
  })

  it('requires the expected runtime id and cancels the pending debounce on mismatch', async () => {
    _reset()
    _configure({ contextDir, debounceMs: 10 })
    recordPair(1)
    await expect(
      snapshotPiConversationContext(CONVERSATION_ID),
    ).rejects.toThrow(/expected runtime session id/i)
    await expect(
      snapshotPiConversationContext(CONVERSATION_ID, {
        expectedRuntimeSessionId: 'pi_runtime_wrong',
      }),
    ).rejects.toThrow(/runtime session id/i)
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(() => lstatSync(contextPath(contextDir))).toThrow()
  })

  it.each([
    ['wrong owner', (stored: any) => { stored.piMirror.owner = 'claude' }],
    ['unknown mirror key', (stored: any) => { stored.piMirror.foreign = true }],
    ['duplicate request ids', (stored: any) => {
      stored.piMirror.committedRequests.push({ ...stored.piMirror.committedRequests[0] })
    }],
    ['empty forged provenance', (stored: any) => {
      stored.piMirror.committedRequests = []
    }],
    ['odd unreceipted legacy prefix', (stored: any) => {
      stored.turns.unshift({ role: 'user', content: 'unreceipted orphan' })
    }],
    ['mismatched pair digest', (stored: any) => {
      stored.piMirror.committedRequests[0].pairSha256 = '0'.repeat(64)
    }],
  ])('rejects malformed canonical Pi schema: %s', async (_label, mutate) => {
    recordPair(1)
    await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })
    const stored = JSON.parse(readFileSync(contextPath(contextDir), 'utf8'))
    mutate(stored)
    writeFileSync(contextPath(contextDir), JSON.stringify(stored))
    _reset()
    _configure({ contextDir, debounceMs: 60_000 })

    await expect(
      snapshotPiConversationContext(CONVERSATION_ID, {
        expectedRuntimeSessionId: RUNTIME_ID,
      }),
    ).rejects.toThrow(/pi|provenance|context/i)
  })

  it('rejects symlink and hard-link targets without mutating the external bytes', async () => {
    const external = join(root, 'external.json')
    const externalBytes = JSON.stringify({ foreign: true })
    writeFileSync(external, externalBytes)
    symlinkSync(external, contextPath(contextDir))
    await expect(
      snapshotPiConversationContext(CONVERSATION_ID, { expectedRuntimeSessionId: RUNTIME_ID }),
    ).rejects.toThrow(/regular|link|unsafe/i)
    expect(readFileSync(external, 'utf8')).toBe(externalBytes)

    rmSync(contextPath(contextDir))
    linkSync(external, contextPath(contextDir))
    expect(lstatSync(contextPath(contextDir)).nlink).toBeGreaterThan(1)
    await expect(
      snapshotPiConversationContext(CONVERSATION_ID, { expectedRuntimeSessionId: RUNTIME_ID }),
    ).rejects.toThrow(/link|regular|unsafe/i)
    expect(readFileSync(external, 'utf8')).toBe(externalBytes)
  })

  it('fails closed when restart loading a transition marker through a symlink', async () => {
    recordPair(1)
    await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })
    recordUserMessage(CONVERSATION_ID, 'persist marker')
    flushAll()
    const finalPath = contextPath(contextDir)
    const markerBytes = readFileSync(finalPath, 'utf8')
    const external = join(root, 'external-marker.json')
    writeFileSync(external, markerBytes)
    renameSync(finalPath, `${finalPath}.owned`)
    symlinkSync(external, finalPath)
    _reset()
    _configure({ contextDir, debounceMs: 60_000 })

    expect(hasContext(CONVERSATION_ID)).toBe(false)
    expect(_getContext(CONVERSATION_ID)).toBeNull()
    expect(readFileSync(external, 'utf8')).toBe(markerBytes)
  })

  it.each([
    'symlink',
    'hardlink',
    'malformed canonical',
    'stale schema',
    'null mirror',
    'false mirror',
    'null transition',
    'false transition',
  ])('blocks every restart mutation for a rejected present target: %s', async (kind) => {
    const finalPath = contextPath(contextDir)
    const externalPath = join(root, `blocked-${kind.replaceAll(' ', '-')}.json`)
    const bytesByKind: Record<string, string> = {
      symlink: '{"external":"symlink-bytes"}',
      hardlink: '{"external":"hardlink-bytes"}',
      'malformed canonical': JSON.stringify({ turns: 'not-an-array', piMirror: null }),
      'stale schema': JSON.stringify({
        turns: legacyPair('stale'),
        piMirror: {
          schemaVersion: 0,
          owner: 'pi',
          runtimeSessionId: RUNTIME_ID,
          committedRequests: [],
        },
      }),
      'null mirror': JSON.stringify({ turns: legacyPair('null'), piMirror: null }),
      'false mirror': JSON.stringify({ turns: legacyPair('false-mirror'), piMirror: false }),
      'null transition': JSON.stringify({ turns: legacyPair('null-transition'), piTransition: null }),
      'false transition': JSON.stringify({ turns: legacyPair('false'), piTransition: false }),
    }
    const originalBytes = bytesByKind[kind]
    if (kind === 'symlink' || kind === 'hardlink') {
      writeFileSync(externalPath, originalBytes)
      if (kind === 'symlink') symlinkSync(externalPath, finalPath)
      else linkSync(externalPath, finalPath)
    } else {
      writeFileSync(finalPath, originalBytes)
    }
    const beforeIdentity = lstatSync(finalPath)

    _reset()
    _configure({ contextDir, debounceMs: 10 })
    expect(hasContext(CONVERSATION_ID)).toBe(false)
    expect(_getContext(CONVERSATION_ID)).toBeNull()
    expect(() => recordUserMessage(CONVERSATION_ID, 'must not append')).toThrow(/load blocked/i)
    expect(() => recordAssistantMessage(CONVERSATION_ID, 'must not append', [])).toThrow(/load blocked/i)
    expect(() => recordToolResult(CONVERSATION_ID, 'Read', 'must not append', false)).toThrow(/load blocked/i)
    expect(() => clearContext(CONVERSATION_ID)).toThrow(/load blocked/i)
    expect(() => recordPiCompletedTurn({
      conversationId: CONVERSATION_ID,
      requestId: `req_blocked_${kind.replaceAll(' ', '_')}`,
      runtimeSessionId: RUNTIME_ID,
      userContent: 'must not append',
      assistantContent: 'must not append',
    })).toThrow(/context|link|regular|corrupt/i)
    expect(() => flushAll()).not.toThrow()
    await new Promise((resolve) => setTimeout(resolve, 30))

    const afterIdentity = lstatSync(finalPath)
    expect({
      dev: afterIdentity.dev,
      ino: afterIdentity.ino,
      nlink: afterIdentity.nlink,
      symbolic: afterIdentity.isSymbolicLink(),
    }).toEqual({
      dev: beforeIdentity.dev,
      ino: beforeIdentity.ino,
      nlink: beforeIdentity.nlink,
      symbolic: beforeIdentity.isSymbolicLink(),
    })
    expect(readFileSync(finalPath, 'utf8')).toBe(originalBytes)
    if (kind === 'symlink' || kind === 'hardlink') {
      expect(readFileSync(externalPath, 'utf8')).toBe(originalBytes)
    }
    expect(readdirSync(contextDir).filter((name) => name.endsWith('.snapshot.tmp'))).toEqual([])
  })

  it('retries a blocked load after an in-place repair instead of caching poison', () => {
    const finalPath = contextPath(contextDir)
    const rejectedBytes = JSON.stringify({ turns: legacyPair('blocked'), piMirror: false })
    writeFileSync(finalPath, rejectedBytes)
    _reset()
    _configure({ contextDir, debounceMs: 60_000 })

    expect(() => recordUserMessage(CONVERSATION_ID, 'first attempt')).toThrow(/load blocked/i)
    expect(readFileSync(finalPath, 'utf8')).toBe(rejectedBytes)

    writeFileSync(finalPath, JSON.stringify({ turns: [] }))
    expect(() => recordUserMessage(CONVERSATION_ID, 'after repair')).not.toThrow()
    flushAll()
    expect(JSON.parse(readFileSync(finalPath, 'utf8')).turns).toEqual([
      expect.objectContaining({ role: 'user', content: 'after repair' }),
    ])
  })

  it.each(['write', 'fsync', 'fstat', 'close'])(
    'cleans the owned snapshot temp after an injected staging %s failure',
    async (failureKind) => {
      let fstatCalls = 0
      _configure({
        snapshotFs: {
          writeFileSync(fd: number, bytes: string, encoding: BufferEncoding) {
            if (failureKind === 'write') throw new Error('injected write failure')
            writeFileSync(fd, bytes, encoding)
          },
          fsyncSync(fd: number) {
            if (failureKind === 'fsync') throw new Error('injected fsync failure')
            fsyncSync(fd)
          },
          fstatSync(fd: number) {
            fstatCalls += 1
            if (failureKind === 'fstat' && fstatCalls === 2) {
              throw new Error('injected fstat failure')
            }
            return fstatSync(fd)
          },
          closeSync(fd: number) {
            if (failureKind === 'close') throw new Error('injected close failure')
            closeSync(fd)
          },
        },
      })
      recordPair(1)

      await expect(snapshotPiConversationContext(CONVERSATION_ID, {
        expectedRuntimeSessionId: RUNTIME_ID,
      })).rejects.toThrow(new RegExp(`injected ${failureKind} failure`))
      expect(readdirSync(contextDir).filter((name) => name.endsWith('.snapshot.tmp'))).toEqual([])
      expect(() => lstatSync(contextPath(contextDir))).toThrow()

      _configure({ snapshotFs: {} })
      expect((await snapshotPiConversationContext(CONVERSATION_ID, {
        expectedRuntimeSessionId: RUNTIME_ID,
      })).turnCount).toBe(2)
    },
  )

  it('tolerates unsupported Windows directory fsync after publishing a canonical snapshot', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    let fsyncCalls = 0
    _configure({
      snapshotFs: {
        fsyncSync(fd: number) {
          fsyncCalls += 1
          if (fsyncCalls === 2) {
            expect(fstatSync(fd).isDirectory()).toBe(true)
            throw Object.assign(new Error('unsupported Windows directory fsync'), {
              code: 'EPERM',
            })
          }
          fsyncSync(fd)
        },
      },
    })
    recordPair(1)

    await expect(snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })).resolves.toMatchObject({ turnCount: 2 })
    expect(fsyncCalls).toBe(2)
    expect(JSON.parse(readFileSync(contextPath(contextDir), 'utf8')).turns).toHaveLength(2)
  })

  it('still fails closed on Windows when directory fsync returns a non-EPERM error', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    let fsyncCalls = 0
    _configure({
      snapshotFs: {
        fsyncSync(fd: number) {
          fsyncCalls += 1
          if (fsyncCalls === 2) {
            expect(fstatSync(fd).isDirectory()).toBe(true)
            throw Object.assign(new Error('Windows directory fsync failed'), { code: 'EIO' })
          }
          fsyncSync(fd)
        },
      },
    })
    recordPair(1)

    await expect(snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })).rejects.toThrow(/Windows directory fsync failed/i)
    expect(fsyncCalls).toBe(2)
  })

  it('rejects a non-directory descriptor before applying the Windows EPERM exception', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    let fstatCalls = 0
    let fsyncCalls = 0
    _configure({
      snapshotFs: {
        fstatSync(fd: number) {
          fstatCalls += 1
          if (fstatCalls === 3) {
            return lstatSync(contextPath(contextDir))
          }
          return fstatSync(fd)
        },
        fsyncSync(fd: number) {
          fsyncCalls += 1
          if (fsyncCalls === 2) {
            throw Object.assign(new Error('must not suppress file fsync'), { code: 'EPERM' })
          }
          fsyncSync(fd)
        },
      },
    })
    recordPair(1)

    await expect(snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })).rejects.toThrow(/opened context parent must remain the same directory/i)
    expect(fstatCalls).toBe(3)
    expect(fsyncCalls).toBe(1)
  })

  it('still fails closed on Windows when the canonical snapshot file fsync returns EPERM', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    _configure({
      snapshotFs: {
        fsyncSync() {
          throw Object.assign(new Error('snapshot file fsync failed'), { code: 'EPERM' })
        },
      },
    })
    recordPair(1)

    await expect(snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })).rejects.toThrow(/snapshot file fsync failed/i)
    expect(() => lstatSync(contextPath(contextDir))).toThrow()
  })

  it('still fails closed when directory fsync returns EPERM outside Windows', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux' })
    let fsyncCalls = 0
    _configure({
      snapshotFs: {
        fsyncSync(fd: number) {
          fsyncCalls += 1
          if (fsyncCalls === 2) {
            throw Object.assign(new Error('directory fsync failed'), { code: 'EPERM' })
          }
          fsyncSync(fd)
        },
      },
    })
    recordPair(1)

    await expect(snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })).rejects.toThrow(/directory fsync failed/i)
    expect(fsyncCalls).toBe(2)
  })

  it('rejects a linked parent directory', async () => {
    const realContext = join(root, 'real-context')
    const linkedContext = join(root, 'linked-context')
    mkdirSync(realContext)
    symlinkSync(realContext, linkedContext, 'dir')
    _reset()
    _configure({ contextDir: linkedContext, debounceMs: 60_000 })

    await expect(
      snapshotPiConversationContext(CONVERSATION_ID, { expectedRuntimeSessionId: RUNTIME_ID }),
    ).rejects.toThrow(/directory|link|unsafe/i)
  })

  it('rejects an unconfigured or non-directory parent', async () => {
    _reset()
    await expect(
      snapshotPiConversationContext(CONVERSATION_ID, {
        expectedRuntimeSessionId: RUNTIME_ID,
      }),
    ).rejects.toThrow(/configured|unavailable/i)

    const notDirectory = join(root, 'not-a-directory')
    writeFileSync(notDirectory, 'foreign')
    _configure({ contextDir: notDirectory, debounceMs: 60_000 })
    await expect(
      snapshotPiConversationContext(CONVERSATION_ID, {
        expectedRuntimeSessionId: RUNTIME_ID,
      }),
    ).rejects.toThrow(/directory|unsafe/i)
    expect(readFileSync(notDirectory, 'utf8')).toBe('foreign')
  })

  it.each(['afterSnapshotPathStat', 'afterSnapshotOpen', 'afterSnapshotRead'])(
    'fails closed on an observed %s identity race',
    async (raceStage) => {
      recordPair(1)
      await snapshotPiConversationContext(CONVERSATION_ID, {
        expectedRuntimeSessionId: RUNTIME_ID,
      })
      const finalPath = contextPath(contextDir)
      const validBytes = readFileSync(finalPath, 'utf8')
      let swapped = false

      await expect(
        snapshotPiConversationContext(CONVERSATION_ID, {
          expectedRuntimeSessionId: RUNTIME_ID,
          onStage(stage: string) {
            if (stage !== raceStage || swapped) return
            swapped = true
            renameSync(finalPath, join(contextDir, `original-${raceStage}.json`))
            writeFileSync(finalPath, validBytes)
          },
        }),
      ).rejects.toThrow(/changed|race|identity/i)
      expect(swapped).toBe(true)
    },
  )

  it.each([
    ['semantic-equal raw rewrite', (finalPath: string, bytes: string) => {
      writeFileSync(finalPath, JSON.stringify(JSON.parse(bytes), null, 2))
    }],
    ['identical-byte inode swap', (finalPath: string, bytes: string) => {
      renameSync(finalPath, `${finalPath}.old`)
      writeFileSync(finalPath, bytes)
    }],
  ])('rejects an exact-preimage %s before publication', async (_label, mutate) => {
    recordPair(1)
    await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })
    recordPair(2)
    const finalPath = contextPath(contextDir)
    const bytes = readFileSync(finalPath, 'utf8')

    await expect(snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
      onStage(stage: string) {
        if (stage === 'snapshotTempFlushed') mutate(finalPath, bytes)
      },
    })).rejects.toThrow(/changed|race/i)
  })

  it('rejects parent replacement while a canonical publisher is staged', async () => {
    recordPair(1)
    const movedContextDir = join(root, 'moved-context')

    await expect(snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
      onStage(stage: string) {
        if (stage !== 'snapshotTempFlushed') return
        renameSync(contextDir, movedContextDir)
        mkdirSync(contextDir)
      },
    })).rejects.toThrow(/changed|race|ENOENT/i)
  })

  it('never clobbers a target that appears after an absent dirty-base proof', async () => {
    recordPair(1)
    const finalPath = contextPath(contextDir)
    const foreignBytes = '{"foreign":true}'

    await expect(snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
      onStage(stage: string) {
        if (stage === 'snapshotTempFlushed') writeFileSync(finalPath, foreignBytes)
      },
    })).rejects.toThrow(/appeared|exist|race/i)
    expect(readFileSync(finalPath, 'utf8')).toBe(foreignBytes)
  })

  it('retains dirty proof and cleans temps across pre- and post-publication failures', async () => {
    recordPair(1)
    await expect(snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
      onStage(stage: string) {
        if (stage === 'snapshotTempFlushed') throw new Error('pre-publication failure')
      },
    })).rejects.toThrow(/pre-publication/)
    expect(readdirSync(contextDir).filter((name) => name.endsWith('.snapshot.tmp'))).toEqual([])
    expect((await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })).turnCount).toBe(2)

    recordPair(2)
    await expect(snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
      onStage(stage: string) {
        if (stage === 'snapshotRenamed') throw new Error('post-rename durability failure')
      },
    })).rejects.toThrow(/post-rename/)
    expect(readdirSync(contextDir).filter((name) => name.endsWith('.snapshot.tmp'))).toEqual([])
    expect((await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })).turnCount).toBe(4)
  })

  it('coordinates a second strict snapshot with an in-flight canonical publisher', async () => {
    recordPair(1)
    let releaseStage!: () => void
    let stageEntered!: () => void
    const entered = new Promise<void>((resolve) => { stageEntered = resolve })
    const release = new Promise<void>((resolve) => { releaseStage = resolve })
    const first = snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
      async onStage(stage: string) {
        if (stage !== 'snapshotTempFlushed') return
        stageEntered()
        await release
      },
    })
    await entered
    const second = snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })
    releaseStage()

    expect((await first).turnCount).toBe(2)
    expect((await second).turnCount).toBe(2)
  })

  it('recovers an owned same-inode snapshot link left between link and unlink', async () => {
    recordPair(1)
    await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })
    const finalPath = contextPath(contextDir)
    const tempPath = join(
      contextDir,
      `.${CONVERSATION_ID}.${process.pid}.crash-recovery.snapshot.tmp`,
    )
    linkSync(finalPath, tempPath)
    expect(lstatSync(finalPath).nlink).toBe(2)
    _reset()
    _configure({ contextDir, debounceMs: 60_000 })

    const snapshot = await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })

    expect(snapshot.turnCount).toBe(2)
    expect(lstatSync(finalPath).nlink).toBe(1)
    expect(readdirSync(contextDir)).not.toContain(basename(tempPath))
  })

  it('adopts an exact same-process publication after temp and rollback unlink both fail', async () => {
    let unlinkCalls = 0
    _configure({
      snapshotFs: {
        unlinkSync(path: string) {
          unlinkCalls += 1
          if (unlinkCalls <= 2) {
            const error = Object.assign(new Error(`injected unlink failure ${unlinkCalls}`), {
              code: 'EACCES',
            })
            throw error
          }
          unlinkSync(path)
        },
      },
    })
    recordPair(1)

    await expect(snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })).rejects.toThrow(/injected unlink failure/)

    const finalPath = contextPath(contextDir)
    const linkedTemps = readdirSync(contextDir).filter((name) => name.endsWith('.snapshot.tmp'))
    expect(linkedTemps).toHaveLength(1)
    expect(lstatSync(finalPath).nlink).toBe(2)
    expect(lstatSync(join(contextDir, linkedTemps[0])).ino).toBe(lstatSync(finalPath).ino)

    const snapshot = await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })

    expect(snapshot.turnCount).toBe(2)
    expect(unlinkCalls).toBe(3)
    expect(lstatSync(finalPath).nlink).toBe(1)
    expect(readdirSync(contextDir).filter((name) => name.endsWith('.snapshot.tmp'))).toEqual([])
  })

  it('detects an actual short read after the no-follow descriptor opens', async () => {
    recordPair(1)
    await snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })
    await expect(snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
      onStage(stage: string) {
        if (stage === 'afterSnapshotOpen') truncateSync(contextPath(contextDir), 0)
      },
    })).rejects.toThrow(/short read|changed|race/i)
  })

  it('keeps unsafe symlink state dirty through flushAll and a later debounce', async () => {
    _reset()
    _configure({ contextDir, debounceMs: 10 })
    recordPair(1)
    const external = join(root, 'foreign.json')
    const foreignBytes = '{"foreign":true}'
    writeFileSync(external, foreignBytes)
    symlinkSync(external, contextPath(contextDir))

    flushAll()
    expect(readFileSync(external, 'utf8')).toBe(foreignBytes)
    recordPair(2)
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(readFileSync(external, 'utf8')).toBe(foreignBytes)
    await expect(snapshotPiConversationContext(CONVERSATION_ID, {
      expectedRuntimeSessionId: RUNTIME_ID,
    })).rejects.toThrow(/unsafe|link|regular|appeared/i)
  })

  it('continues flushAll after one canonical publication fails and never calls the legacy writer', async () => {
    const legacyWrite = vi.fn(() => { throw new Error('legacy writer must not run') })
    _configure({ fs: { writeFileSync: legacyWrite }, debounceMs: 10 })
    recordPiCompletedTurn({
      conversationId: 'pi_context_debounce',
      requestId: 'req_debounce',
      runtimeSessionId: 'pi_runtime_debounce',
      userContent: 'debounce user',
      assistantContent: 'debounce assistant',
    })
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(JSON.parse(readFileSync(contextPath(contextDir, 'pi_context_debounce'), 'utf8')).piMirror.owner).toBe('pi')
    expect(legacyWrite).not.toHaveBeenCalled()

    recordPair(1)
    recordPiCompletedTurn({
      conversationId: 'pi_context_healthy',
      requestId: 'req_healthy',
      runtimeSessionId: 'pi_runtime_healthy',
      userContent: 'healthy user',
      assistantContent: 'healthy assistant',
    })
    const external = join(root, 'flush-foreign.json')
    writeFileSync(external, 'foreign')
    symlinkSync(external, contextPath(contextDir))

    expect(() => flushAll()).not.toThrow()

    expect(legacyWrite).not.toHaveBeenCalled()
    expect(readFileSync(external, 'utf8')).toBe('foreign')
    expect(JSON.parse(readFileSync(contextPath(contextDir, 'pi_context_healthy'), 'utf8')).piMirror.owner).toBe('pi')
    rmSync(contextPath(contextDir))
    flushAll()
    expect(JSON.parse(readFileSync(contextPath(contextDir), 'utf8')).piMirror.owner).toBe('pi')
  })
})
