'use client';

import { useState, useEffect, useCallback } from 'react';
import {
  SECTION_IDS,
  DEFAULT_SECTION,
  HASH_ALIASES,
} from '@/components/settings/settings-sections';

export interface SettingsHashState {
  activeSection: string;
  subRoute?: string; // e.g., 'settings'
  subRouteParam?: string; // e.g., job ID
}

function parseHash(): SettingsHashState {
  if (typeof window === 'undefined') return { activeSection: DEFAULT_SECTION };
  const raw = window.location.hash.replace('#', '');

  // Support parameterized routes: section/subroute/param
  const parts = raw.split('/');
  const section = HASH_ALIASES[parts[0]] ?? parts[0];

  if (SECTION_IDS.has(section)) {
    return {
      activeSection: section,
      subRoute: parts[1] || undefined,
      subRouteParam: parts[2] || undefined,
    };
  }

  return { activeSection: DEFAULT_SECTION };
}

export function useSettingsHash() {
  // Initialize with the SSR-stable default and adopt the real hash in a mount
  // effect. Reading window.location.hash in the useState initializer produces
  // a React 19 hydration mismatch on cold deep-links (`/settings#section`)
  // because the server-rendered HTML was built with DEFAULT_SECTION.
  const [state, setState] = useState<SettingsHashState>({
    activeSection: DEFAULT_SECTION,
  });

  useEffect(() => {
    const onHashChange = () => setState(parseHash());
    window.addEventListener('hashchange', onHashChange);
    // Adopt the actual hash post-hydration (same-tick deep links).
    setState((prev) => {
      const next = parseHash();
      return next.activeSection === prev.activeSection &&
        next.subRoute === prev.subRoute &&
        next.subRouteParam === prev.subRouteParam
        ? prev
        : next;
    });
    // Cross-page deep links (e.g. Link/router.push to `/settings#models` from
    // chat) do NOT fire hashchange, and Next's App Router applies the new URL
    // in a ROOT-level effect that runs AFTER this page-level effect — so the
    // mount-time parseHash above reads the PREVIOUS page's URL and falls back
    // to DEFAULT_SECTION. Re-parse on the next macrotask, once the router has
    // committed the URL.
    const settleTimer = window.setTimeout(() => {
      setState((prev) => {
        const next = parseHash();
        return next.activeSection === prev.activeSection &&
          next.subRoute === prev.subRoute &&
          next.subRouteParam === prev.subRouteParam
          ? prev
          : next;
      });
    }, 0);
    return () => {
      window.clearTimeout(settleTimer);
      window.removeEventListener('hashchange', onHashChange);
    };
  }, []);

  const setSection = useCallback((id: string) => {
    // Aliases must apply here too, not just in parseHash — callers that
    // hardcode retired ids (e.g. AboutSection's jump grid) would otherwise
    // become silent dead buttons after a section rename.
    const resolved = HASH_ALIASES[id] ?? id;
    if (!SECTION_IDS.has(resolved)) return;
    window.history.replaceState(null, '', `#${resolved}`);
    setState({ activeSection: resolved });
  }, []);

  return {
    activeSection: state.activeSection,
    subRoute: state.subRoute,
    subRouteParam: state.subRouteParam,
    setSection,
  };
}
