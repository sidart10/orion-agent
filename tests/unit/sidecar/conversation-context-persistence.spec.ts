/**
 * Conversation Context Persistence Tests
 *
 * Tests disk persistence for conversation context so it survives sidecar restarts.
 *
 * Strategy:
 * - Uses DI injection (_configure) to provide a mock filesystem adapter
 * - Tests debounced writes, lazy loading from disk, cleanup, and error resilience
 * - Uses vi.useFakeTimers() for debounce testing
 *
 * IMPL-004: buildContextSummary is async; calls now use `await`. No structured
 * continuity is configured in this spec, so the legacy fallback path runs and
 * the assertions are unchanged byte-for-byte.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

import {
  recordUserMessage,
  recordAssistantMessage,
  buildContextSummary,
  clearContext,
  hasContext,
  flushAll,
  cleanupStaleFiles,
  _configure,
  _reset,
} from '../../../src-tauri/sidecar/query/conversation-context.mjs'

// =============================================================================
// Mock filesystem adapter
// =============================================================================

function createMockFs() {
  const files = new Map<string, string>()
  const mtimes = new Map<string, number>()
  const dirCreated = new Set<string>()

  return {
    files,
    mtimes,
    dirCreated,

    readFileSync(path: string, _encoding?: string): string {
      if (!files.has(path)) {
        const err = new Error(`ENOENT: no such file or directory, open '${path}'`) as NodeJS.ErrnoException
        err.code = 'ENOENT'
        throw err
      }
      return files.get(path)!
    },
    writeFileSync(path: string, data: string): void {
      files.set(path, data)
      mtimes.set(path, Date.now())
    },
    existsSync(path: string): boolean {
      return files.has(path) || dirCreated.has(path)
    },
    unlinkSync(path: string): void {
      files.delete(path)
      mtimes.delete(path)
    },
    mkdirSync(path: string, _opts?: { recursive?: boolean }): void {
      dirCreated.add(path)
    },
    readdirSync(path: string): string[] {
      const result: string[] = []
      for (const key of files.keys()) {
        if (key.startsWith(path + '/')) {
          const relative = key.slice(path.length + 1)
          if (!relative.includes('/')) {
            result.push(relative)
          }
        }
      }
      return result
    },
    statSync(path: string): { mtimeMs: number } {
      if (!mtimes.has(path)) {
        const err = new Error(`ENOENT: no such file or directory, stat '${path}'`) as NodeJS.ErrnoException
        err.code = 'ENOENT'
        throw err
      }
      return { mtimeMs: mtimes.get(path)! }
    },
  }
}

// =============================================================================
// Tests
// =============================================================================

describe('conversation-context persistence', () => {
  const CONV_ID = 'persist-conv-001'
  const CONV_ID_2 = 'persist-conv-002'
  const CONTEXT_DIR = '/mock/prompts/context'

  let mockFs: ReturnType<typeof createMockFs>

  beforeEach(() => {
    vi.useFakeTimers()
    mockFs = createMockFs()
    _reset()
    _configure({
      contextDir: CONTEXT_DIR,
      fs: mockFs,
      debounceMs: 2000,
    })
  })

  afterEach(() => {
    _reset()
    vi.useRealTimers()
  })

  // ===========================================================================
  // Debounced disk writes
  // ===========================================================================

  describe('debounced disk writes', () => {
    it('does not write to disk immediately on recordUserMessage', () => {
      recordUserMessage(CONV_ID, 'Hello')
      expect(mockFs.files.has(`${CONTEXT_DIR}/${CONV_ID}.json`)).toBe(false)
    })

    it('writes to disk after debounce timer expires', () => {
      recordUserMessage(CONV_ID, 'Hello')
      vi.advanceTimersByTime(2000)
      expect(mockFs.files.has(`${CONTEXT_DIR}/${CONV_ID}.json`)).toBe(true)
      const data = JSON.parse(mockFs.files.get(`${CONTEXT_DIR}/${CONV_ID}.json`)!)
      expect(data.turns).toHaveLength(1)
      expect(data.turns[0].role).toBe('user')
      expect(data.turns[0].content).toBe('Hello')
    })

    it('resets debounce timer on subsequent mutations', () => {
      recordUserMessage(CONV_ID, 'First')
      vi.advanceTimersByTime(1500) // 1.5s -- not yet
      expect(mockFs.files.has(`${CONTEXT_DIR}/${CONV_ID}.json`)).toBe(false)

      recordAssistantMessage(CONV_ID, 'Reply')
      vi.advanceTimersByTime(1500) // 1.5s from last mutation -- still not 2s
      expect(mockFs.files.has(`${CONTEXT_DIR}/${CONV_ID}.json`)).toBe(false)

      vi.advanceTimersByTime(500) // Now 2s from last mutation
      expect(mockFs.files.has(`${CONTEXT_DIR}/${CONV_ID}.json`)).toBe(true)
      const data = JSON.parse(mockFs.files.get(`${CONTEXT_DIR}/${CONV_ID}.json`)!)
      expect(data.turns).toHaveLength(2)
    })

    it('creates context directory on first write if it does not exist', () => {
      recordUserMessage(CONV_ID, 'Hello')
      vi.advanceTimersByTime(2000)
      expect(mockFs.dirCreated.has(CONTEXT_DIR)).toBe(true)
    })

    it('writes separate files per conversationId', () => {
      recordUserMessage(CONV_ID, 'Msg 1')
      recordUserMessage(CONV_ID_2, 'Msg 2')
      vi.advanceTimersByTime(2000)
      expect(mockFs.files.has(`${CONTEXT_DIR}/${CONV_ID}.json`)).toBe(true)
      expect(mockFs.files.has(`${CONTEXT_DIR}/${CONV_ID_2}.json`)).toBe(true)
    })
  })

  // ===========================================================================
  // Lazy load from disk (simulating sidecar restart)
  // ===========================================================================

  describe('lazy load from disk (restart recovery)', () => {
    it('restores context from disk when not in memory', async () => {
      // Simulate: context was written to disk by a previous sidecar process
      const diskData = {
        turns: [
          { role: 'user', content: 'Before restart', timestamp: Date.now() - 60000 },
          { role: 'assistant', content: 'I was helping', timestamp: Date.now() - 59000 },
        ],
      }
      mockFs.files.set(`${CONTEXT_DIR}/${CONV_ID}.json`, JSON.stringify(diskData))

      // After reset (simulating fresh sidecar), context should be loaded from disk
      _reset()
      _configure({ contextDir: CONTEXT_DIR, fs: mockFs, debounceMs: 2000 })

      expect(hasContext(CONV_ID)).toBe(true)
      const summary = await buildContextSummary(CONV_ID)
      expect(summary).toContain('[User]: Before restart')
      expect(summary).toContain('[Assistant]: I was helping')
    })

    it('returns false for hasContext when no disk file exists', () => {
      _reset()
      _configure({ contextDir: CONTEXT_DIR, fs: mockFs, debounceMs: 2000 })
      expect(hasContext('nonexistent-conv')).toBe(false)
    })

    it('continues accumulating after loading from disk', async () => {
      const diskData = {
        turns: [
          { role: 'user', content: 'Pre-restart msg', timestamp: Date.now() - 60000 },
        ],
      }
      mockFs.files.set(`${CONTEXT_DIR}/${CONV_ID}.json`, JSON.stringify(diskData))
      _reset()
      _configure({ contextDir: CONTEXT_DIR, fs: mockFs, debounceMs: 2000 })

      // Load from disk via hasContext
      expect(hasContext(CONV_ID)).toBe(true)

      // Add new messages
      recordAssistantMessage(CONV_ID, 'Welcome back!')
      recordUserMessage(CONV_ID, 'Thanks')

      const summary = await buildContextSummary(CONV_ID)
      expect(summary).toContain('[User]: Pre-restart msg')
      expect(summary).toContain('[Assistant]: Welcome back!')
      expect(summary).toContain('[User]: Thanks')
      expect(summary).toContain('3 messages recovered')
    })

    it('handles corrupt JSON on disk gracefully', () => {
      mockFs.files.set(`${CONTEXT_DIR}/${CONV_ID}.json`, '{ invalid json !!!!')

      _reset()
      _configure({ contextDir: CONTEXT_DIR, fs: mockFs, debounceMs: 2000 })

      // Should not throw, should treat as no context
      expect(hasContext(CONV_ID)).toBe(false)
    })
  })

  // ===========================================================================
  // clearContext deletes disk file
  // ===========================================================================

  describe('clearContext disk cleanup', () => {
    it('deletes the disk file when clearContext is called', () => {
      recordUserMessage(CONV_ID, 'Hello')
      vi.advanceTimersByTime(2000) // Flush to disk
      expect(mockFs.files.has(`${CONTEXT_DIR}/${CONV_ID}.json`)).toBe(true)

      clearContext(CONV_ID)
      expect(mockFs.files.has(`${CONTEXT_DIR}/${CONV_ID}.json`)).toBe(false)
    })

    it('does not throw when clearing context with no disk file', () => {
      // No file on disk, should not throw
      expect(() => clearContext('nonexistent')).not.toThrow()
    })

    it('cancels pending debounce timer on clear', () => {
      recordUserMessage(CONV_ID, 'Hello')
      // Don't advance timer -- pending write
      clearContext(CONV_ID)
      vi.advanceTimersByTime(5000) // Let timers run
      // Should NOT have written to disk after clear
      expect(mockFs.files.has(`${CONTEXT_DIR}/${CONV_ID}.json`)).toBe(false)
    })
  })

  // ===========================================================================
  // flushAll
  // ===========================================================================

  describe('flushAll', () => {
    it('writes all dirty contexts to disk immediately', () => {
      recordUserMessage(CONV_ID, 'Msg 1')
      recordUserMessage(CONV_ID_2, 'Msg 2')
      // No timer advance -- still pending

      flushAll()

      expect(mockFs.files.has(`${CONTEXT_DIR}/${CONV_ID}.json`)).toBe(true)
      expect(mockFs.files.has(`${CONTEXT_DIR}/${CONV_ID_2}.json`)).toBe(true)
    })

    it('does not write contexts that are not dirty', () => {
      recordUserMessage(CONV_ID, 'Msg 1')
      vi.advanceTimersByTime(2000) // Already flushed
      mockFs.files.delete(`${CONTEXT_DIR}/${CONV_ID}.json`) // Remove to detect if re-written

      flushAll()
      // Should NOT re-write since it was already flushed (not dirty)
      expect(mockFs.files.has(`${CONTEXT_DIR}/${CONV_ID}.json`)).toBe(false)
    })

    it('cancels pending debounce timers after flush', () => {
      recordUserMessage(CONV_ID, 'Msg')
      flushAll()
      // File written by flushAll
      const firstWrite = mockFs.files.get(`${CONTEXT_DIR}/${CONV_ID}.json`)

      // Modify the file on disk to detect if timer still fires
      mockFs.files.set(`${CONTEXT_DIR}/${CONV_ID}.json`, 'MARKER')
      vi.advanceTimersByTime(5000)
      // Should still be MARKER, not overwritten by debounce timer
      expect(mockFs.files.get(`${CONTEXT_DIR}/${CONV_ID}.json`)).toBe('MARKER')
    })
  })

  // ===========================================================================
  // cleanupStaleFiles
  // ===========================================================================

  describe('cleanupStaleFiles', () => {
    it('removes context files older than 7 days', () => {
      const sevenDaysAgo = Date.now() - 8 * 24 * 60 * 60 * 1000
      mockFs.dirCreated.add(CONTEXT_DIR) // Directory must exist for cleanup to run
      mockFs.files.set(`${CONTEXT_DIR}/old-conv.json`, '{"turns":[]}')
      mockFs.mtimes.set(`${CONTEXT_DIR}/old-conv.json`, sevenDaysAgo)

      cleanupStaleFiles()

      expect(mockFs.files.has(`${CONTEXT_DIR}/old-conv.json`)).toBe(false)
    })

    it('keeps context files newer than 7 days', () => {
      const twoDaysAgo = Date.now() - 2 * 24 * 60 * 60 * 1000
      mockFs.dirCreated.add(CONTEXT_DIR) // Directory must exist for cleanup to run
      mockFs.files.set(`${CONTEXT_DIR}/recent-conv.json`, '{"turns":[]}')
      mockFs.mtimes.set(`${CONTEXT_DIR}/recent-conv.json`, twoDaysAgo)

      cleanupStaleFiles()

      expect(mockFs.files.has(`${CONTEXT_DIR}/recent-conv.json`)).toBe(true)
    })

    it('ignores non-json files in context directory', () => {
      mockFs.dirCreated.add(CONTEXT_DIR) // Directory must exist for cleanup to run
      mockFs.files.set(`${CONTEXT_DIR}/.gitkeep`, '')
      mockFs.mtimes.set(`${CONTEXT_DIR}/.gitkeep`, Date.now() - 30 * 24 * 60 * 60 * 1000)

      cleanupStaleFiles()

      // .gitkeep should be untouched (not a .json file)
      expect(mockFs.files.has(`${CONTEXT_DIR}/.gitkeep`)).toBe(true)
    })

    it('does not throw when context directory does not exist', () => {
      // Configure with a dir that doesn't exist in mockFs
      _reset()
      _configure({ contextDir: '/nonexistent/dir', fs: mockFs, debounceMs: 2000 })

      expect(() => cleanupStaleFiles()).not.toThrow()
    })
  })

  // ===========================================================================
  // Error resilience
  // ===========================================================================

  describe('error resilience', () => {
    it('does not crash when disk write fails', async () => {
      const failingFs = {
        ...createMockFs(),
        writeFileSync() {
          throw new Error('Disk full')
        },
        mkdirSync() {
          // allow dir creation
        },
      }
      _reset()
      _configure({ contextDir: CONTEXT_DIR, fs: failingFs, debounceMs: 2000 })

      recordUserMessage(CONV_ID, 'Hello')
      // Should not throw
      expect(() => vi.advanceTimersByTime(2000)).not.toThrow()

      // In-memory context should still work
      expect(hasContext(CONV_ID)).toBe(true)
      expect(await buildContextSummary(CONV_ID)).toContain('[User]: Hello')
    })

    it('does not crash when disk read fails with non-ENOENT error', () => {
      const failingFs = {
        ...createMockFs(),
        readFileSync() {
          throw new Error('Permission denied')
        },
        existsSync(path: string) {
          // Pretend the file exists to trigger the read
          return path.endsWith('.json')
        },
      }
      _reset()
      _configure({ contextDir: CONTEXT_DIR, fs: failingFs, debounceMs: 2000 })

      // Should not throw, should fall back to empty context
      expect(hasContext(CONV_ID)).toBe(false)
    })

    it('does not crash when unlinkSync fails during clearContext', () => {
      const failingFs = {
        ...createMockFs(),
        unlinkSync() {
          throw new Error('Permission denied')
        },
      }
      _reset()
      _configure({ contextDir: CONTEXT_DIR, fs: failingFs, debounceMs: 2000 })

      recordUserMessage(CONV_ID, 'Hello')
      expect(() => clearContext(CONV_ID)).not.toThrow()
      // In-memory should still be cleared
      expect(hasContext(CONV_ID)).toBe(false)
    })

    it('flushAll does not throw when individual writes fail', () => {
      let writeCount = 0
      const partialFailFs = {
        ...createMockFs(),
        writeFileSync(path: string, data: string) {
          writeCount++
          if (writeCount === 1) throw new Error('Disk full')
          // Second write succeeds
          createMockFs().writeFileSync.call({ files: mockFs.files, mtimes: mockFs.mtimes } as any, path, data)
        },
        mkdirSync() {},
        existsSync() { return true },
      }
      _reset()
      _configure({ contextDir: CONTEXT_DIR, fs: partialFailFs, debounceMs: 2000 })

      recordUserMessage(CONV_ID, 'Msg 1')
      recordUserMessage(CONV_ID_2, 'Msg 2')

      expect(() => flushAll()).not.toThrow()
    })
  })

  // ===========================================================================
  // Public API backwards compatibility
  // ===========================================================================

  describe('backwards compatibility', () => {
    it('all original exports still work without _configure', async () => {
      // Reset to unconfigured state (no disk persistence)
      _reset()

      recordUserMessage(CONV_ID, 'Hello')
      expect(hasContext(CONV_ID)).toBe(true)
      expect(await buildContextSummary(CONV_ID)).toContain('[User]: Hello')
      clearContext(CONV_ID)
      expect(hasContext(CONV_ID)).toBe(false)
    })

    it('flushAll is safe to call when not configured', () => {
      _reset()
      recordUserMessage(CONV_ID, 'Hello')
      expect(() => flushAll()).not.toThrow()
    })

    it('cleanupStaleFiles is safe to call when not configured', () => {
      _reset()
      expect(() => cleanupStaleFiles()).not.toThrow()
    })
  })
})
