/**
 * /explore route — bird's-eye memory graph (ISS-20260419-018 / S-7 T7).
 *
 * Renders the Explore view at the top level. The viewMode switch in
 * AppShell is the canonical entry; this route is kept so deep-links like
 * `/explore?focus=...` survive as a future enhancement and so the page
 * can be exercised outside the main shell in dev.
 */

"use client";

import { ExploreView } from "@/components/explore";

export default function ExplorePage() {
  return <ExploreView />;
}
