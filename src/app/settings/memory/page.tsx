"use client";

/**
 * /settings/memory — Redirects to the hash-based settings router.
 *
 * The Orion settings page is a single Next.js route (`/settings`) with
 * hash-based section navigation (`#memory`, `#privacy`, ...). This file
 * exists so external links like `/settings/memory` resolve to the Memory
 * section instead of 404-ing. Must run in the browser (not SSR) because
 * we rewrite `location.hash`.
 */

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { MemorySettingsView } from "@/components/settings/MemorySettingsView";

export default function MemorySettingsRoute() {
  const router = useRouter();
  useEffect(() => {
    router.replace("/settings#memory");
  }, [router]);

  // Render the view inline so the deep link shows something useful during
  // the (single tick) redirect. The SettingsLayout chrome will appear once
  // the replace() lands.
  return <MemorySettingsView />;
}
