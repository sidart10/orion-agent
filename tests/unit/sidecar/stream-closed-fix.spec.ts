// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest'

/**
 * Tests for the stream-closed crash fix (Phase 1).
 *
 * safeCloseQuery is a helper that closes a query generator to terminate the
 * underlying cli.js subprocess. It must be resilient — never throw.
 */

// Import the function under test.
// TypeScript resolves the .mjs file directly (allowJs: true) but can't infer
// all exports from the large handler. Cast via namespace import.
import * as handlerModule from '../../../src-tauri/sidecar/query/handler.mjs'
const safeCloseQuery = (handlerModule as unknown as Record<string, Function>).safeCloseQuery as (
  query: unknown,
  requestId: string,
) => void

describe('safeCloseQuery', () => {
  let logSpy: ReturnType<typeof vi.fn>

  beforeEach(() => {
    // safeCloseQuery calls log() internally; we don't need to mock it for these tests
    // but we verify it doesn't throw regardless
  })

  it('calls close() on a query object that has a close method', () => {
    const mockQuery = { close: vi.fn() }
    safeCloseQuery(mockQuery, 'req_001')
    expect(mockQuery.close).toHaveBeenCalledTimes(1)
  })

  it('does not throw when query is null', () => {
    expect(() => safeCloseQuery(null, 'req_002')).not.toThrow()
  })

  it('does not throw when query is undefined', () => {
    expect(() => safeCloseQuery(undefined, 'req_003')).not.toThrow()
  })

  it('does not throw when query has no close method', () => {
    const mockQuery = { next: vi.fn(), return: vi.fn() }
    expect(() => safeCloseQuery(mockQuery, 'req_004')).not.toThrow()
  })

  it('does not throw when close() throws an error', () => {
    const mockQuery = {
      close: vi.fn(() => {
        throw new Error('subprocess already exited')
      }),
    }
    expect(() => safeCloseQuery(mockQuery, 'req_005')).not.toThrow()
  })

  it('does not call close() when query lacks a close function', () => {
    const mockQuery = { close: 'not a function' }
    // Should silently skip — close is not a function
    expect(() => safeCloseQuery(mockQuery as any, 'req_006')).not.toThrow()
  })

  it('handles query with close that returns a promise (async close)', async () => {
    const mockQuery = {
      close: vi.fn(() => Promise.resolve()),
    }
    // safeCloseQuery is synchronous — it calls close() but doesn't await.
    // This test verifies it doesn't crash on async close.
    expect(() => safeCloseQuery(mockQuery, 'req_007')).not.toThrow()
    expect(mockQuery.close).toHaveBeenCalledTimes(1)
  })
})
