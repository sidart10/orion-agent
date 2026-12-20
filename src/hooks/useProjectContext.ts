/**
 * useProjectContext Hook
 * Right Sidebar Phase 2: Hooks
 *
 * Loads all projects for the dropdown and refreshes when PARA entities sync.
 *
 * NOTE: Left sidebar navigation (projectStore.currentProjectId) and right sidebar
 * session assignment (activeSession.projectId) are fully independent — no sync.
 */

import { useEffect, useRef } from 'react';
import { useProjectStore } from '@/stores/projectStore';

export function useProjectContext() {
  const loadAllProjects = useProjectStore((s) => s.loadAllProjects);
  const isLoading = useProjectStore((s) => s.isLoading);
  const error = useProjectStore((s) => s.error);

  // Ref for debouncing para-entity-synced events
  const debounceRef = useRef<NodeJS.Timeout | null>(null);

  // Load all projects for dropdown on mount and listen for sync events
  useEffect(() => {
    loadAllProjects();

    // Handle para-entity-synced events with debouncing
    const handleParaSync = (event: Event) => {
      const customEvent = event as CustomEvent<{
        entityType: string;
        path: string;
        entityName?: string;
      }>;
      if (customEvent.detail?.entityType === 'project') {
        if (debounceRef.current) {
          clearTimeout(debounceRef.current);
        }
        debounceRef.current = setTimeout(() => {
          loadAllProjects();
          debounceRef.current = null;
        }, 300);
      }
    };

    window.addEventListener('para-entity-synced', handleParaSync);

    return () => {
      window.removeEventListener('para-entity-synced', handleParaSync);
      if (debounceRef.current) {
        clearTimeout(debounceRef.current);
      }
    };
  }, [loadAllProjects]);

  return { isLoading, error };
}
