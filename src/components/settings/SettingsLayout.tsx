'use client'

import { SettingsNav } from './SettingsNav'

interface SettingsLayoutProps {
  activeSection: string
  onNavigate: (id: string) => void
  children: React.ReactNode
}

export function SettingsLayout({
  activeSection,
  onNavigate,
  children,
}: SettingsLayoutProps) {
  return (
    <div className="flex h-screen overflow-hidden bg-orion-bg text-orion-fg" data-testid="settings-page">
      <SettingsNav activeSection={activeSection} onNavigate={onNavigate} />
      <main className="flex-1 overflow-y-auto">
        {children}
      </main>
    </div>
  )
}
