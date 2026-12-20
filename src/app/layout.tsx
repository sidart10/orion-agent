import type { Metadata } from 'next';
import { Inter } from 'next/font/google';
import './globals.css';
import { ThemeProvider } from '@/components/providers/ThemeProvider';
import { KeyboardShortcutProvider } from '@/components/providers/KeyboardShortcutProvider';
import { StreamingProvider } from '@/components/providers/StreamingProvider';
import { CommandPaletteModal } from '@/components/modals/CommandPaletteModal';
import { Toaster } from 'sonner';
import { ExternalLinkProvider } from '@/components/providers/ExternalLinkProvider';
import { AuthProvider } from '@/components/auth/AuthProvider';
import { SentryProvider } from '@/components/providers/SentryProvider';
import { UpdateProvider } from '@/components/providers/UpdateProvider';

/**
 * Inter font configuration
 * - Variable font with full weight range (100-900) by default
 * - Used for body text, H2/H3, UI elements
 * - display: 'swap' for FOUT prevention
 */
const inter = Inter({
  variable: '--font-inter',
  subsets: ['latin'],
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'Orion Agent',
  description: 'Your local-first AI Second Brain for personal productivity',
};

/**
 * Flash prevention script for theme
 * Story 1.14 AC#5: No flash of wrong theme on load
 *
 * This script runs before React hydration to apply the correct theme class
 * AND data-orion-theme attribute, preventing FOUC (Flash of Unstyled Content).
 *
 * Theme lookup table maps theme names to their type (light/dark).
 */
const themeFlashPreventionScript = `
(function() {
  try {
    var THEME_TYPES = {
      parchment: 'light',
      obsidian: 'dark'
    };
    var themeName = localStorage.getItem('orion-theme');
    if (themeName && THEME_TYPES[themeName]) {
      document.documentElement.setAttribute('data-orion-theme', themeName);
      document.documentElement.classList.add(THEME_TYPES[themeName]);
    } else {
      // Legacy migration: check old key
      var pref = localStorage.getItem('theme-preference');
      if (pref === 'dark') {
        document.documentElement.setAttribute('data-orion-theme', 'obsidian');
        document.documentElement.classList.add('dark');
      } else {
        document.documentElement.setAttribute('data-orion-theme', 'parchment');
        document.documentElement.classList.add('light');
      }
    }
  } catch (e) {
    document.documentElement.setAttribute('data-orion-theme', 'parchment');
    document.documentElement.classList.add('light');
  }
})();
`;

/**
 * Root Layout
 * Story 1.13: Dark Mode System Detection
 * Story 1.14: Dark Mode - Manual Toggle
 *
 * Features:
 * - suppressHydrationWarning: Prevents React hydration warning when theme differs between server/client
 * - color-scheme meta tag: Ensures proper browser behavior for scrollbars, form controls, etc.
 * - bg-orion-bg text-orion-fg: Uses design system tokens that switch with theme
 * - Flash prevention script: Applies theme class before React hydration
 * - ThemeProvider: Initializes theme state and listens for system changes
 *
 * Provider nesting (Vault System v1 Phase 3):
 *   layout.tsx: AuthProvider > ThemeProvider > ExternalLinkProvider > KeyboardShortcutProvider > UpdateProvider > StreamingProvider
 *   AppShell:   VaultProvider > DatabaseProvider > ParaProvider > three-column layout
 *
 * CRITICAL: StreamingProvider STAYS in layout.tsx — AppShell calls useStreamingContext()
 * before the auth gate, and moving it inside VaultProvider would break the app.
 */
export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={inter.variable}
      data-orion-theme="parchment"
      suppressHydrationWarning
    >
      <head>
        {/* Story 1.13 AC#1: Color scheme meta tag for proper browser behavior */}
        <meta name="color-scheme" content="light dark" />
        {/* Story 1.14 AC#5: Blocking script to prevent theme flash */}
        <script dangerouslySetInnerHTML={{ __html: themeFlashPreventionScript }} />
      </head>
      <body className="font-sans antialiased bg-orion-bg text-orion-fg">
        <SentryProvider>
          <AuthProvider>
            <ThemeProvider>
              <ExternalLinkProvider>
                <KeyboardShortcutProvider>
                  <UpdateProvider>
                    <StreamingProvider>
                      {children}
                      {/* Story 1.15: Global modals rendered at root level */}
                      <CommandPaletteModal />
                      <Toaster position="bottom-right" />
                    </StreamingProvider>
                  </UpdateProvider>
                </KeyboardShortcutProvider>
              </ExternalLinkProvider>
            </ThemeProvider>
          </AuthProvider>
        </SentryProvider>
      </body>
    </html>
  );
}
