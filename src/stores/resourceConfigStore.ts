/**
 * Resource Config Store — Manages skills, agents, and hooks enable/disable state.
 *
 * Combines static registries (SKILL_REGISTRY, AGENT_REGISTRY) with runtime
 * manifests (disabled lists from Tauri commands) and user-created items.
 * Opt-out model: everything enabled by default, manifests store only disabled items.
 */

import { create } from 'zustand'
import {
  COMMAND_REGISTRY,
  type SkillRegistryEntry,
} from '@/lib/slash-commands/generated-registry'
import {
  AGENT_REGISTRY,
  type AgentRegistryEntry,
} from '@/lib/agents/generated-agent-registry'
import {
  getSkillManifest,
  getAgentManifest,
  getHookManifest,
  toggleSkill as ipcToggleSkill,
  toggleAgent as ipcToggleAgent,
  toggleHook as ipcToggleHook,
  listUserSkills,
  listHooks,
  type HookEntry,
  type UserSkill,
} from '@/lib/ipc/skills'
import { logger } from '@/lib/logger'

// ── Types ───────────────────────────────────────────────────────────────────

export interface ManagedSkill {
  name: string
  description: string
  source: 'bundled' | 'user'
  enabled: boolean
  userInvocable?: boolean
  version?: string
}

export interface ManagedAgent {
  slug: string
  name: string
  description: string
  source: 'bundled' | 'user'
  enabled: boolean
  color?: string
}

export interface ManagedHook {
  id: string
  name: string
  eventType: string
  hookType: 'command' | 'prompt' | 'unknown'
  matcher?: string
  enabled: boolean
}

interface ResourceConfigStore {
  // Data
  skills: ManagedSkill[]
  agents: ManagedAgent[]
  hooks: ManagedHook[]

  // State
  loading: boolean
  initialized: boolean

  // Actions
  loadAll: () => Promise<void>
  toggleSkill: (name: string, enabled: boolean) => Promise<void>
  toggleAgent: (slug: string, enabled: boolean) => Promise<void>
  toggleHook: (id: string, enabled: boolean) => Promise<void>
}

// ── Store ───────────────────────────────────────────────────────────────────

export const useResourceConfigStore = create<ResourceConfigStore>((set, get) => ({
  skills: [],
  agents: [],
  hooks: [],
  loading: false,
  initialized: false,

  loadAll: async () => {
    if (get().loading) return
    set({ loading: true })

    try {
      // Load all manifests + user data in parallel
      const [disabledSkills, disabledAgents, disabledHooks, userSkills, hookEntries] =
        await Promise.all([
          getSkillManifest().catch(() => [] as string[]),
          getAgentManifest().catch(() => [] as string[]),
          getHookManifest().catch(() => [] as string[]),
          listUserSkills().catch(() => [] as UserSkill[]),
          listHooks().catch(() => [] as HookEntry[]),
        ])

      const disabledSkillSet = new Set(disabledSkills)
      const disabledAgentSet = new Set(disabledAgents)
      const disabledHookSet = new Set(disabledHooks)

      // Filter to skills only (not builtins or commands)
      const discoveredSkills = COMMAND_REGISTRY.filter(
        (s) => s.source === 'skill',
      )

      // Merge bundled skills with manifest
      const bundledSkills: ManagedSkill[] = discoveredSkills.map(
        (s: SkillRegistryEntry) => ({
          name: s.skillName || s.name.replace(/^\//, ''),
          description: s.description,
          source: 'bundled' as const,
          enabled: !disabledSkillSet.has(s.skillName || s.name.replace(/^\//, '')),
          userInvocable: s.userInvocable,
          version: s.version,
        }),
      )

      // Add user-created skills
      const userSkillEntries: ManagedSkill[] = userSkills.map((s) => ({
        name: s.name,
        description: s.description,
        source: 'user' as const,
        enabled: !disabledSkillSet.has(s.name),
        userInvocable: true,
      }))

      // Merge bundled agents with manifest
      const managedAgents: ManagedAgent[] = AGENT_REGISTRY.map(
        (a: AgentRegistryEntry) => ({
          slug: a.slug,
          name: a.name,
          description: a.description,
          source: 'bundled' as const,
          enabled: !disabledAgentSet.has(a.slug),
        }),
      )

      // Merge hooks with manifest
      const managedHooks: ManagedHook[] = hookEntries.map((h) => ({
        ...h,
        enabled: !disabledHookSet.has(h.id),
      }))

      set({
        skills: [...bundledSkills, ...userSkillEntries],
        agents: managedAgents,
        hooks: managedHooks,
        loading: false,
        initialized: true,
      })
    } catch (error) {
      logger.error('[ResourceConfig] Failed to load:', error)
      set({ loading: false })
    }
  },

  toggleSkill: async (name, enabled) => {
    // Optimistic update
    set((state) => ({
      skills: state.skills.map((s) => (s.name === name ? { ...s, enabled } : s)),
    }))
    try {
      await ipcToggleSkill(name, enabled)
    } catch (error) {
      // Revert on failure
      set((state) => ({
        skills: state.skills.map((s) => (s.name === name ? { ...s, enabled: !enabled } : s)),
      }))
      logger.error('[ResourceConfig] Failed to toggle skill:', error)
    }
  },

  toggleAgent: async (slug, enabled) => {
    set((state) => ({
      agents: state.agents.map((a) => (a.slug === slug ? { ...a, enabled } : a)),
    }))
    try {
      await ipcToggleAgent(slug, enabled)
    } catch (error) {
      set((state) => ({
        agents: state.agents.map((a) => (a.slug === slug ? { ...a, enabled: !enabled } : a)),
      }))
      logger.error('[ResourceConfig] Failed to toggle agent:', error)
    }
  },

  toggleHook: async (id, enabled) => {
    set((state) => ({
      hooks: state.hooks.map((h) => (h.id === id ? { ...h, enabled } : h)),
    }))
    try {
      await ipcToggleHook(id, enabled)
    } catch (error) {
      set((state) => ({
        hooks: state.hooks.map((h) => (h.id === id ? { ...h, enabled: !enabled } : h)),
      }))
      logger.error('[ResourceConfig] Failed to toggle hook:', error)
    }
  },
}))
