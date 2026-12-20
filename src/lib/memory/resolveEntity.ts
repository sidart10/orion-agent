/**
 * Entity resolver for memory-graph edge display (ISS-20260419-017).
 *
 * A `MemoryEdgeRow.toId` is an opaque entity key of the form
 * `<paraType>:<slugOrId>` (e.g. `project:acme-q3`, `area:client-work`,
 * `resource:uuid-v4`, `contact:priya-sharma`). Callers need the human-readable
 * name + PARA type + a navigation route to render a row in
 * <ConnectionsRail>.
 *
 * `resolveEntity()` parses the prefix, dispatches to the matching
 * `getXxxById()` PARA query, and returns a compact `ResolvedEntity` or `null`
 * if the prefix is unknown OR the entity is missing from the DB.
 *
 * Results are memoized in a per-session Map to avoid repeated SQLite
 * round-trips when rendering N rows for the same rail. The cache is cleared
 * by `clearEntityCache()` and by a global `orion:para-mutation` event.
 */

import { getProjectById } from "@/lib/para/queries/projects";
import { getAreaById } from "@/lib/para/queries/areas";
import { getResourceById } from "@/lib/para/queries/resources";
import { getContactById } from "@/lib/para/queries/contacts";

/** PARA category discriminator. */
export type ParaKind =
  | "project"
  | "area"
  | "resource"
  | "contact"
  | "archive"
  | "unknown";

/**
 * Resolved display metadata for an entity referenced by a memory edge.
 *
 * `route` is an opaque `<paraType>://<id>` string — consumers dispatch their
 * own navigation via `window.dispatchEvent(new CustomEvent('orion:navigate-entity', { detail: { paraType, id } }))`.
 */
export interface ResolvedEntity {
  id: string;
  name: string;
  paraType: ParaKind;
  route: string;
}

// ----------------------------------------------------------------------------
// Cache
// ----------------------------------------------------------------------------

const cache = new Map<string, ResolvedEntity | null>();

let mutationListenerInstalled = false;
function ensureMutationListener(): void {
  if (mutationListenerInstalled) return;
  if (typeof window === "undefined") return;
  window.addEventListener("orion:para-mutation", () => {
    cache.clear();
  });
  mutationListenerInstalled = true;
}

/**
 * Clear all memoized resolutions. Primarily for tests and manual invalidation.
 *
 * Also fires automatically on a global `orion:para-mutation` event.
 */
export function clearEntityCache(): void {
  cache.clear();
}

// ----------------------------------------------------------------------------
// Resolver
// ----------------------------------------------------------------------------

/**
 * Resolve an entity key of the form `<paraType>:<id>` to display metadata.
 *
 * Returns `null` when:
 * - the prefix is unknown (not one of `project|area|resource|contact|archive`)
 * - the entity is not found in the database
 * - the underlying query throws
 *
 * Note on `archive`: the PARA schema does not have a dedicated archive
 * entity table today — archived projects/areas live in their origin tables
 * with `status='archived'`. `archive:*` IDs therefore resolve through the
 * project lookup first, then area; if both miss, we return `null`.
 *
 * @param entityId - e.g. `project:acme-q3`
 * @returns the resolved entity or `null`
 */
export async function resolveEntity(
  entityId: string,
): Promise<ResolvedEntity | null> {
  ensureMutationListener();

  if (cache.has(entityId)) {
    return cache.get(entityId) ?? null;
  }

  const sepIdx = entityId.indexOf(":");
  if (sepIdx <= 0) {
    cache.set(entityId, null);
    return null;
  }

  const prefix = entityId.slice(0, sepIdx);
  const suffix = entityId.slice(sepIdx + 1);

  let resolved: ResolvedEntity | null = null;

  try {
    if (prefix === "project") {
      const p = await getProjectById(suffix);
      if (p) {
        resolved = {
          id: entityId,
          name: p.name,
          paraType: "project",
          route: `project://${suffix}`,
        };
      }
    } else if (prefix === "area") {
      const a = await getAreaById(suffix);
      if (a) {
        resolved = {
          id: entityId,
          name: a.name,
          paraType: "area",
          route: `area://${suffix}`,
        };
      }
    } else if (prefix === "resource") {
      const r = await getResourceById(suffix);
      if (r) {
        resolved = {
          id: entityId,
          name: r.name,
          paraType: "resource",
          route: `resource://${suffix}`,
        };
      }
    } else if (prefix === "contact") {
      const c = await getContactById(suffix);
      if (c) {
        resolved = {
          id: entityId,
          name: c.name,
          paraType: "contact",
          route: `contact://${suffix}`,
        };
      }
    } else if (prefix === "archive") {
      // No dedicated archive table — try project, then area.
      const p = await getProjectById(suffix);
      if (p) {
        resolved = {
          id: entityId,
          name: p.name,
          paraType: "archive",
          route: `archive://${suffix}`,
        };
      } else {
        const a = await getAreaById(suffix);
        if (a) {
          resolved = {
            id: entityId,
            name: a.name,
            paraType: "archive",
            route: `archive://${suffix}`,
          };
        }
      }
    }
  } catch {
    // Swallow DB errors — the rail will show the unresolved row as skipped.
    resolved = null;
  }

  cache.set(entityId, resolved);
  return resolved;
}
