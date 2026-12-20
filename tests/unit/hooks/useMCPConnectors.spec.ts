import { renderHook, waitFor, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { useMCPConnectors } from '@/hooks/useMCPConnectors'

// Mock the IPC module
const mockListMcpServers = vi.fn()

vi.mock('@/lib/ipc/mcp', () => ({
  listMcpServers: (...args: unknown[]) => mockListMcpServers(...args),
}))

describe('useMCPConnectors', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('exports useMCPConnectors hook', () => {
    expect(typeof useMCPConnectors).toBe('function')
  })

  it('returns servers, loading, error, and refresh', () => {
    mockListMcpServers.mockResolvedValue([])
    const { result } = renderHook(() => useMCPConnectors())

    expect(result.current).toHaveProperty('servers')
    expect(result.current).toHaveProperty('loading')
    expect(result.current).toHaveProperty('error')
    expect(result.current).toHaveProperty('refresh')
  })

  it('starts in loading state', () => {
    mockListMcpServers.mockReturnValue(new Promise(() => {})) // never resolves
    const { result } = renderHook(() => useMCPConnectors())

    expect(result.current.loading).toBe(true)
    expect(result.current.servers).toEqual([])
    expect(result.current.error).toBeNull()
  })

  it('fetches MCP servers on mount', async () => {
    const mockServers = [
      { name: 'test-server', serverType: 'stdio', command: 'node', args: ['server.js'], url: null, disabled: false },
    ]
    mockListMcpServers.mockResolvedValue(mockServers)

    const { result } = renderHook(() => useMCPConnectors())

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    expect(result.current.servers).toEqual(mockServers)
    expect(result.current.error).toBeNull()
    expect(mockListMcpServers).toHaveBeenCalledTimes(1)
  })

  it('sets error on IPC failure', async () => {
    mockListMcpServers.mockRejectedValue(new Error('Vault root does not exist'))

    const { result } = renderHook(() => useMCPConnectors())

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    expect(result.current.servers).toEqual([])
    expect(result.current.error).toBe('Vault root does not exist')
  })

  it('refresh re-fetches servers', async () => {
    mockListMcpServers.mockResolvedValueOnce([])

    const { result } = renderHook(() => useMCPConnectors())

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    expect(result.current.servers).toEqual([])

    // Update mock to return a server on second call
    const updatedServers = [
      { name: 'new-server', serverType: 'sse', command: null, args: null, url: 'https://example.com', disabled: false },
    ]
    mockListMcpServers.mockResolvedValueOnce(updatedServers)

    act(() => {
      result.current.refresh()
    })

    await waitFor(() => {
      expect(result.current.loading).toBe(false)
    })

    expect(result.current.servers).toEqual(updatedServers)
    expect(mockListMcpServers).toHaveBeenCalledTimes(2)
  })
})
