/**
 * useContactDetail Hook
 *
 * Fetches a single contact from the database, reads its YAML file,
 * and fetches linked projects.
 */

import { useState, useEffect } from 'react'
import { getContactById } from '@/lib/para/queries/contacts'
import { getProjectsForResource } from '@/lib/para/queries/relations'
import type { ParaContact, ParaProject } from '@/db/schema'
import { invoke } from '@tauri-apps/api/core'
import { logger } from '@/lib/logger'

export interface UseContactDetailReturn {
  contact: ParaContact | null
  yamlData: Record<string, unknown> | null
  linkedProjects: ParaProject[]
  loading: boolean
  error: string | null
}

export function useContactDetail(contactId: string | null): UseContactDetailReturn {
  const [contact, setContact] = useState<ParaContact | null>(null)
  const [yamlData, setYamlData] = useState<Record<string, unknown> | null>(null)
  const [linkedProjects, setLinkedProjects] = useState<ParaProject[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!contactId) {
      setContact(null)
      setYamlData(null)
      setLinkedProjects([])
      setError(null)
      return
    }

    let cancelled = false

    async function fetchDetail() {
      setLoading(true)
      setError(null)

      try {
        // Fetch contact from DB
        const contactData = await getContactById(contactId!)
        if (cancelled) return

        setContact(contactData)

        if (!contactData) {
          setLoading(false)
          return
        }

        // Fetch YAML data and linked projects in parallel
        const [yaml, projects] = await Promise.all([
          contactData.path
            ? invoke<Record<string, unknown>>('read_yaml_file', { path: contactData.path }).catch((err) => {
                logger.error('[useContactDetail] Failed to read YAML:', err)
                return null
              })
            : Promise.resolve(null),
          getProjectsForResource(contactId!).catch((err) => {
            logger.error('[useContactDetail] Failed to fetch linked projects:', err)
            return [] as ParaProject[]
          }),
        ])

        if (!cancelled) {
          setYamlData(yaml)
          setLinkedProjects(projects)
        }
      } catch (err) {
        if (!cancelled) {
          const message = err instanceof Error ? err.message : 'Failed to fetch contact detail'
          setError(message)
          logger.error('[useContactDetail] Error:', err)
        }
      } finally {
        if (!cancelled) {
          setLoading(false)
        }
      }
    }

    fetchDetail()

    return () => {
      cancelled = true
    }
  }, [contactId])

  return { contact, yamlData, linkedProjects, loading, error }
}
