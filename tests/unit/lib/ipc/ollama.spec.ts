/**
 * Ollama IPC Command Tests
 *
 * Verifies each Tauri invoke wrapper for Ollama local model management:
 * - checkOllamaStatus calls invoke('check_ollama_status') and returns running/endpoint
 * - listOllamaModels calls invoke('list_ollama_models') and returns camelCase model list
 * - pullOllamaModel calls invoke('pull_ollama_model', { name }) and forwards name param
 * - getSystemCapabilities calls invoke('get_system_capabilities') and returns RAM/CPU/params
 *
 * Each wrapper is tested in both the connected (success) and
 * not-connected (network failure / connection refused) scenarios.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

// ─── Mock Setup ──────────────────────────────────────────────────

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn().mockResolvedValue({}),
}))

import { invoke } from '@tauri-apps/api/core'
import {
  checkOllamaStatus,
  listOllamaModels,
  pullOllamaModel,
  getSystemCapabilities,
  type OllamaStatus,
  type OllamaModelList,
  type SystemCapabilities,
} from '@/lib/ipc/ollama'

// ─── Tests ───────────────────────────────────────────────────────

describe('Ollama IPC commands', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  // ═══════════════════════════════════════════════════════════════
  // checkOllamaStatus
  // ═══════════════════════════════════════════════════════════════

  describe('checkOllamaStatus', () => {
    it('calls invoke with check_ollama_status command (no args)', async () => {
      vi.mocked(invoke).mockResolvedValueOnce({
        running: true,
        endpoint: 'http://localhost:11434',
      } satisfies OllamaStatus)
      await checkOllamaStatus()
      expect(invoke).toHaveBeenCalledWith('check_ollama_status')
      expect(invoke).toHaveBeenCalledTimes(1)
    })

    it('returns { running: true, endpoint } when Ollama is up', async () => {
      vi.mocked(invoke).mockResolvedValueOnce({
        running: true,
        endpoint: 'http://localhost:11434',
      } satisfies OllamaStatus)
      const result = await checkOllamaStatus()
      expect(result.running).toBe(true)
      expect(result.endpoint).toBe('http://localhost:11434')
    })

    it('returns { running: false, endpoint } when Ollama is down (connection refused)', async () => {
      // Rust command returns running:false for any transport failure — never rejects
      vi.mocked(invoke).mockResolvedValueOnce({
        running: false,
        endpoint: 'http://localhost:11434',
      } satisfies OllamaStatus)
      const result = await checkOllamaStatus()
      expect(result.running).toBe(false)
      expect(result.endpoint).toBe('http://localhost:11434')
    })

    it('preserves custom endpoint from response (e.g. remote host)', async () => {
      vi.mocked(invoke).mockResolvedValueOnce({
        running: true,
        endpoint: 'http://192.168.1.50:11434',
      } satisfies OllamaStatus)
      const result = await checkOllamaStatus()
      expect(result.endpoint).toBe('http://192.168.1.50:11434')
    })
  })

  // ═══════════════════════════════════════════════════════════════
  // listOllamaModels
  // ═══════════════════════════════════════════════════════════════

  describe('listOllamaModels', () => {
    it('calls invoke with list_ollama_models command (no args)', async () => {
      vi.mocked(invoke).mockResolvedValueOnce({ models: [] } satisfies OllamaModelList)
      await listOllamaModels()
      expect(invoke).toHaveBeenCalledWith('list_ollama_models')
      expect(invoke).toHaveBeenCalledTimes(1)
    })

    it('returns model list with camelCase fields when Ollama is connected', async () => {
      const payload: OllamaModelList = {
        models: [
          {
            name: 'llama3.1:8b',
            size: 4_661_224_192,
            modifiedAt: '2026-04-15T10:00:00Z',
            details: {
              format: 'gguf',
              family: 'llama',
              parameterSize: '8.0B',
              quantizationLevel: 'Q4_0',
            },
          },
          {
            name: 'qwen2.5:14b',
            size: 8_988_112_896,
            modifiedAt: '2026-04-14T09:30:00Z',
            details: {
              format: 'gguf',
              family: 'qwen2',
              parameterSize: '14.0B',
              quantizationLevel: 'Q4_K_M',
            },
          },
        ],
      }
      vi.mocked(invoke).mockResolvedValueOnce(payload)
      const result = await listOllamaModels()
      expect(result.models).toHaveLength(2)
      expect(result.models[0].name).toBe('llama3.1:8b')
      expect(result.models[0].details.parameterSize).toBe('8.0B')
      expect(result.models[0].modifiedAt).toBe('2026-04-15T10:00:00Z')
      expect(result.models[1].details.quantizationLevel).toBe('Q4_K_M')
    })

    it('returns { models: [] } when Ollama is unreachable', async () => {
      // Rust command never rejects for transport errors — returns empty list
      vi.mocked(invoke).mockResolvedValueOnce({ models: [] } satisfies OllamaModelList)
      const result = await listOllamaModels()
      expect(result.models).toEqual([])
    })

    it('propagates invoke rejection for malformed server response', async () => {
      vi.mocked(invoke).mockRejectedValueOnce(new Error('Failed to parse Ollama response'))
      await expect(listOllamaModels()).rejects.toThrow('Failed to parse Ollama response')
    })
  })

  // ═══════════════════════════════════════════════════════════════
  // pullOllamaModel
  // ═══════════════════════════════════════════════════════════════

  describe('pullOllamaModel', () => {
    it('calls invoke with pull_ollama_model and forwards model name', async () => {
      vi.mocked(invoke).mockResolvedValueOnce(undefined)
      await pullOllamaModel('llama3.1:8b')
      expect(invoke).toHaveBeenCalledWith('pull_ollama_model', { name: 'llama3.1:8b' })
    })

    it('forwards model names containing slashes and tags correctly', async () => {
      vi.mocked(invoke).mockResolvedValueOnce(undefined)
      await pullOllamaModel('hf.co/bartowski/Llama-3.2-3B-Instruct-GGUF:Q4_K_M')
      expect(invoke).toHaveBeenCalledWith('pull_ollama_model', {
        name: 'hf.co/bartowski/Llama-3.2-3B-Instruct-GGUF:Q4_K_M',
      })
    })

    it('returns void on successful pull', async () => {
      vi.mocked(invoke).mockResolvedValueOnce(undefined)
      const result = await pullOllamaModel('qwen2.5:14b')
      expect(result).toBeUndefined()
    })

    it('propagates invoke rejection when Ollama is unreachable', async () => {
      vi.mocked(invoke).mockRejectedValueOnce(
        new Error('Failed to connect to Ollama: Connection refused'),
      )
      await expect(pullOllamaModel('llama3.1:8b')).rejects.toThrow('Connection refused')
    })

    it('propagates empty-name validation error from Rust', async () => {
      vi.mocked(invoke).mockRejectedValueOnce(new Error('Model name cannot be empty'))
      await expect(pullOllamaModel('')).rejects.toThrow('Model name cannot be empty')
    })
  })

  // ═══════════════════════════════════════════════════════════════
  // getSystemCapabilities
  // ═══════════════════════════════════════════════════════════════

  describe('getSystemCapabilities', () => {
    it('calls invoke with get_system_capabilities command (no args)', async () => {
      vi.mocked(invoke).mockResolvedValueOnce({
        totalRamGb: 16,
        cpuBrand: 'Apple M2 Pro',
        isAppleSilicon: true,
        recommendedMaxParams: '14B',
      } satisfies SystemCapabilities)
      await getSystemCapabilities()
      expect(invoke).toHaveBeenCalledWith('get_system_capabilities')
      expect(invoke).toHaveBeenCalledTimes(1)
    })

    it('returns RAM, CPU brand, Apple Silicon flag, and recommended params', async () => {
      vi.mocked(invoke).mockResolvedValueOnce({
        totalRamGb: 36,
        cpuBrand: 'Apple M3 Max',
        isAppleSilicon: true,
        recommendedMaxParams: '27B',
      } satisfies SystemCapabilities)
      const result = await getSystemCapabilities()
      expect(result.totalRamGb).toBe(36)
      expect(result.cpuBrand).toBe('Apple M3 Max')
      expect(result.isAppleSilicon).toBe(true)
      expect(result.recommendedMaxParams).toBe('27B')
    })

    it('reports isAppleSilicon: false on x86_64 systems', async () => {
      vi.mocked(invoke).mockResolvedValueOnce({
        totalRamGb: 32,
        cpuBrand: 'Intel Core i9-13900K',
        isAppleSilicon: false,
        recommendedMaxParams: '27B',
      } satisfies SystemCapabilities)
      const result = await getSystemCapabilities()
      expect(result.isAppleSilicon).toBe(false)
      expect(result.cpuBrand).toContain('Intel')
    })

    it('propagates invoke rejection on sysinfo failure', async () => {
      vi.mocked(invoke).mockRejectedValueOnce(new Error('sysinfo probe failed'))
      await expect(getSystemCapabilities()).rejects.toThrow('sysinfo probe failed')
    })
  })
})
