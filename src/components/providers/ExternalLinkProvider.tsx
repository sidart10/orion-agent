'use client';

import { useEffect } from 'react';
import { openUrl } from '@tauri-apps/plugin-opener';

/**
 * Intercepts clicks on external links (<a href="https://...">) and opens them
 * in the user's default system browser instead of navigating the Tauri webview.
 *
 * Without this, clicking any link navigates the entire app away with no back button.
 */
export function ExternalLinkProvider({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      const anchor = (e.target as HTMLElement).closest('a');
      if (!anchor) return;

      const href = anchor.getAttribute('href');
      if (!href) return;

      // Only intercept external URLs — let internal navigation pass through
      if (href.startsWith('http://') || href.startsWith('https://') || href.startsWith('mailto:')) {
        e.preventDefault();
        e.stopPropagation();
        openUrl(href).catch(() => {
          // Fallback: if Tauri opener fails (e.g. in dev browser), try native
          window.open(href, '_blank');
        });
      }
    };

    document.addEventListener('click', handler, { capture: true });
    return () => document.removeEventListener('click', handler, { capture: true });
  }, []);

  return <>{children}</>;
}
