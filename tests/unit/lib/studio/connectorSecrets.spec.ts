/**
 * Tests for connector BYO-key helpers (G1 — Phase 3b).
 *
 * The critical invariant: connectorEnvVar must match the Rust
 * `connector_env_var` transform exactly, or the sidecar's mcp-loader cannot
 * resolve the `${VAR}` ref the dialog writes into .mcp.json.
 */

import { describe, it, expect } from 'vitest'
import {
  connectorSlugFromName,
  mcpConnectorSlugFromName,
  connectorEnvVar,
  connectorVarRef,
} from '@/lib/studio/connectorSecrets'

describe('connectorSecrets', () => {
  describe('connectorSlugFromName', () => {
    it('passes through already-valid slugs', () => {
      expect(connectorSlugFromName('linear')).toBe('linear')
      expect(connectorSlugFromName('microsoft-365')).toBe('microsoft-365')
    })

    it('lowercases, hyphenates runs of non-alphanumerics, trims hyphens', () => {
      expect(connectorSlugFromName('My Server')).toBe('my-server')
      expect(connectorSlugFromName('  Exa AI!! ')).toBe('exa-ai')
      expect(connectorSlugFromName('foo___bar')).toBe('foo-bar')
    })

    it('returns empty string when the name has no alphanumerics', () => {
      expect(connectorSlugFromName('!!!')).toBe('')
      expect(connectorSlugFromName('   ')).toBe('')
    })
  })

  describe('mcpConnectorSlugFromName', () => {
    it('prefixes MCP-owned connector secrets', () => {
      expect(mcpConnectorSlugFromName('linear')).toBe('mcp-linear')
      expect(mcpConnectorSlugFromName('My Server')).toBe('mcp-my-server')
      expect(mcpConnectorSlugFromName('foo___bar')).toBe('mcp-foo-bar')
    })

    it('does not double-prefix an explicitly namespaced server', () => {
      expect(mcpConnectorSlugFromName('mcp-linear')).toBe('mcp-linear')
    })

    it('returns empty string when the name has no alphanumerics', () => {
      expect(mcpConnectorSlugFromName('!!!')).toBe('')
    })
  })

  describe('connectorEnvVar (must match Rust connector_env_var)', () => {
    it('uppercases and converts hyphens to underscores', () => {
      expect(connectorEnvVar('notion')).toBe('ORION_CONNECTOR_NOTION')
      expect(connectorEnvVar('microsoft-365')).toBe('ORION_CONNECTOR_MICROSOFT_365')
      expect(connectorEnvVar('cdata-connect-ai')).toBe('ORION_CONNECTOR_CDATA_CONNECT_AI')
      expect(connectorEnvVar('mcp-exa')).toBe('ORION_CONNECTOR_MCP_EXA')
    })
  })

  describe('connectorVarRef', () => {
    it('wraps the env var in ${...} for mcp-loader expansion', () => {
      expect(connectorVarRef('notion')).toBe('${ORION_CONNECTOR_NOTION}')
      expect(connectorVarRef('microsoft-365')).toBe('${ORION_CONNECTOR_MICROSOFT_365}')
    })
  })
})
