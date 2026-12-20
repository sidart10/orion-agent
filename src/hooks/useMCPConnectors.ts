import { useState, useEffect, useCallback } from 'react'
import { listMcpServers, type McpServerInfo } from '@/lib/ipc/mcp'

/**
 * useMCPConnectors Hook
 * Fetches MCP servers from the vault's .mcp.json via Tauri IPC.
 */

export interface UseMCPConnectorsReturn {
  servers: McpServerInfo[]
  loading: boolean
  error: string | null
  refresh: () => void
}

export function useMCPConnectors(): UseMCPConnectorsReturn {
  const [servers, setServers] = useState<McpServerInfo[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(() => {
    setLoading(true)
    setError(null)
    listMcpServers()
      .then((result) => {
        setServers(result)
        setError(null)
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        setLoading(false)
      })
  }, [])

  useEffect(() => {
    refresh()
  }, [refresh])

  return { servers, loading, error, refresh }
}
