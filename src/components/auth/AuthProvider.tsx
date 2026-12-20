'use client'

import { useAuth } from '@/hooks/useAuth'

/**
 * AuthProvider — initializes Firebase auth state listener.
 * Mount once at the layout level (above AppShell).
 * Does not render any UI — just starts the onIdTokenChanged subscription.
 */
export function AuthProvider({ children }: { children: React.ReactNode }) {
  useAuth()
  return <>{children}</>
}
