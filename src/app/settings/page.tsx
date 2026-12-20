'use client';

/**
 * Settings Page — Sidebar Nav + Section-based layout
 *
 * Hash-based navigation (#appearance, #connections, etc.)
 * Editorial Luxury design language.
 */

import { useCallback } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';

import { SettingsLayout } from '@/components/settings/SettingsLayout';
import { SettingsSectionHeader } from '@/components/settings/SettingsSectionHeader';
import { SETTINGS_SECTIONS } from '@/components/settings/settings-sections';
import { useSettingsHash } from '@/hooks/useSettingsHash';
import { useLayoutStore } from '@/stores/layoutStore';
import { useLibraryStore } from '@/stores/libraryStore';
import { useProjectStore } from '@/stores/projectStore';

// Section components — loaded via next/dynamic so each section is its own
// chunk. Only one section renders per hash; eager imports made first open of
// /settings parse ALL of them (UsageDashboard, BillingPage, AiAccountsSection,
// ...). `ssr: false` is fine — client desktop app, static export (same seam
// as MemoryGraph2D.tsx). Fallback is a plain page-background div; the section
// chunk resolves in one tick locally, so no spinner.
function SectionFallback() {
  return <div className="min-h-full bg-orion-bg" />;
}

// NOTE: the options argument to next/dynamic MUST be an inline object literal
// — the compiler statically parses it; a shared const breaks `next build`.

const ConnectionsSection = dynamic(
  () => import('@/components/settings/ConnectionsSection').then((m) => m.ConnectionsSection),
  { ssr: false, loading: SectionFallback },
);
const CapabilitiesSection = dynamic(
  () => import('@/components/settings/CapabilitiesSection').then((m) => m.CapabilitiesSection),
  { ssr: false, loading: SectionFallback },
);
const AccountSection = dynamic(
  () => import('@/components/settings/AccountSection').then((m) => m.AccountSection),
  { ssr: false, loading: SectionFallback },
);
const AppearanceSection = dynamic(
  () => import('@/components/settings/AppearanceSection').then((m) => m.AppearanceSection),
  { ssr: false, loading: SectionFallback },
);
const PrivacyDataSection = dynamic(
  () => import('@/components/settings/PrivacyDataSection').then((m) => m.PrivacyDataSection),
  { ssr: false, loading: SectionFallback },
);
const AdvancedSection = dynamic(
  () => import('@/components/settings/AdvancedSection').then((m) => m.AdvancedSection),
  { ssr: false, loading: SectionFallback },
);
const DataSection = dynamic(
  () => import('@/components/settings/DataSection').then((m) => m.DataSection),
  { ssr: false, loading: SectionFallback },
);
const AboutSection = dynamic(
  () => import('@/components/settings/AboutSection').then((m) => m.AboutSection),
  { ssr: false, loading: SectionFallback },
);
const MessagingSection = dynamic(
  () => import('@/components/settings/MessagingSection').then((m) => m.MessagingSection),
  { ssr: false, loading: SectionFallback },
);
const ModelProviderSettings = dynamic(
  () => import('@/components/settings/ModelProviderSettings').then((m) => m.ModelProviderSettings),
  { ssr: false, loading: SectionFallback },
);
const LocalModelsSection = dynamic(
  () => import('@/components/settings/LocalModelsSection').then((m) => m.LocalModelsSection),
  { ssr: false, loading: SectionFallback },
);
const MemorySettingsView = dynamic(
  () => import('@/components/settings/MemorySettingsView').then((m) => m.MemorySettingsView),
  { ssr: false, loading: SectionFallback },
);
const AiAccountsSection = dynamic(
  () => import('@/components/settings/AiAccountsSection').then((m) => m.AiAccountsSection),
  { ssr: false, loading: SectionFallback },
);
const AutomationsArchiveSection = dynamic(
  () =>
    import('@/components/settings/AutomationsArchiveSection').then(
      (m) => m.AutomationsArchiveSection,
    ),
  { ssr: false, loading: SectionFallback },
);
const DesignSystemSection = dynamic(
  () => import('@/components/settings/DesignSystemSection').then((m) => m.DesignSystemSection),
  { ssr: false, loading: SectionFallback },
);

function getSectionMeta(id: string) {
  return SETTINGS_SECTIONS.find((s) => s.id === id);
}

export default function SettingsPage() {
  const {
    activeSection,
    subRoute: _subRoute,
    subRouteParam: _subRouteParam,
    setSection,
  } = useSettingsHash();
  const meta = getSectionMeta(activeSection);
  const router = useRouter();

  // FE-M1: the auto-archive section's "Review N suggestions" CTA. Settings is a
  // separate route from the main app shell, so navigating to the Archive hub is
  // a cross-page move: switch the main view to the Library, select its Archive
  // surface, then route to `/` with the `#stale-candidates` anchor so
  // `ArchiveHub` scrolls its stale list into view once candidates render.
  // (Pre-sweep this wrote to the dead v2 resourceStore — a silent no-op.)
  const handleReviewSuggestions = useCallback(() => {
    useLayoutStore.getState().setViewMode('resources');
    useProjectStore.getState().exitProjectView();
    useLibraryStore.getState().select({ kind: 'archive' });
    router.push('/#stale-candidates');
  }, [router]);

  // Same cross-page move as handleReviewSuggestions, minus the
  // stale-candidates anchor — the footer's ghost "View Archive hub" button
  // just opens the hub.
  const handleViewArchiveHub = useCallback(() => {
    useLayoutStore.getState().setViewMode('resources');
    useProjectStore.getState().exitProjectView();
    useLibraryStore.getState().select({ kind: 'archive' });
    router.push('/');
  }, [router]);

  // Redirect rows (Agents → Studio, Automations → Automations view) leave
  // Settings entirely: switch the main-app view, then route home. Everything
  // else is a normal hash-section change.
  const handleNavigate = useCallback(
    (id: string) => {
      const section = SETTINGS_SECTIONS.find((s) => s.id === id);
      if (section?.redirect) {
        useLayoutStore.getState().setViewMode(section.redirect.view);
        useProjectStore.getState().exitProjectView();
        router.push('/');
        return;
      }
      setSection(id);
    },
    [router, setSection],
  );

  return (
    <SettingsLayout activeSection={activeSection} onNavigate={handleNavigate}>
      {activeSection === 'ai-accounts' && (
        <SettingsSectionHeader
          categoryLabel={meta?.categoryLabel ?? ''}
          title="AI Accounts"
          subtitle="Connect your own API keys, subscriptions, or local models."
        >
          <AiAccountsSection />
        </SettingsSectionHeader>
      )}

      {activeSection === 'account' && <AccountSection />}

      {activeSection === 'appearance' && <AppearanceSection />}

      {activeSection === 'privacy-data' && <PrivacyDataSection />}

      {activeSection === 'connections' && <ConnectionsSection />}

      {activeSection === 'messaging' && (
        <SettingsSectionHeader
          categoryLabel={meta?.categoryLabel ?? ''}
          title="Messaging"
          subtitle="Connect Telegram and Discord bots to chat with Orion from anywhere."
        >
          <MessagingSection />
        </SettingsSectionHeader>
      )}

      {activeSection === 'models' && (
        <SettingsSectionHeader
          categoryLabel={meta?.categoryLabel ?? ''}
          title="AI Models"
          subtitle="Configure model providers and set your default AI model."
        >
          <div className="space-y-12">
            <ModelProviderSettings />
            <LocalModelsSection />
          </div>
        </SettingsSectionHeader>
      )}

      {activeSection === 'capabilities' && (
        <SettingsSectionHeader
          categoryLabel={meta?.categoryLabel ?? ''}
          title="Capabilities"
          subtitle="Control what Orion is allowed to do — web access, file edits, and code execution."
        >
          <CapabilitiesSection />
        </SettingsSectionHeader>
      )}

      {activeSection === 'archive-rules' && (
        <AutomationsArchiveSection
          onReviewSuggestions={handleReviewSuggestions}
          onViewArchiveHub={handleViewArchiveHub}
        />
      )}

      {activeSection === 'memory' && <MemorySettingsView />}

      {activeSection === 'design' && (
        <SettingsSectionHeader
          categoryLabel={meta?.categoryLabel ?? ''}
          title="Design Systems"
          subtitle="Pick a house style. Every artifact Orion generates (prototypes, pages, decks) inherits the active design system's colors, type, and components. A project can override this default."
        >
          <DesignSystemSection />
        </SettingsSectionHeader>
      )}

      {activeSection === 'data' && <DataSection />}

      {activeSection === 'advanced' && <AdvancedSection />}

      {activeSection === 'about' && <AboutSection onNavigate={handleNavigate} />}
    </SettingsLayout>
  );
}
