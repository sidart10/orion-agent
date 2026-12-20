/**
 * /memory/near — 2-hop local graph for a single entity (static route shell).
 *
 * The entity is selected via the `?entityId=` query param, NOT a path segment.
 * A `[entityId]` dynamic route is incompatible with `output: 'export'` (static
 * SSG; see next.config.ts): export forces `dynamicParams = false`, so a path
 * route could only ever serve build-time-known ids — but entityId is a runtime
 * PARA-entity id (e.g. `project:slug`) the user reaches via client-side
 * `router.push` from <ConnectionsRail>. A static route + query param exports
 * cleanly and works for every id.
 *
 * The client renderer reads the param via `useSearchParams()`, which Next
 * requires to be wrapped in a <Suspense> boundary under static export.
 */

import { Suspense } from "react";

import { MemoryNearClient } from "./MemoryNearClient";

export default function MemoryNearPage() {
  return (
    <Suspense fallback={null}>
      <MemoryNearClient />
    </Suspense>
  );
}
