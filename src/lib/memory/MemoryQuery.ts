export type PARACategory =
  | "projects"
  | "areas"
  | "resources"
  | "archive"
  | "inbox";
export type EdgeType =
  | "belongs_to"
  | "depends_on"
  | "references"
  | "related_to"
  | "spawned_from"
  | "uses";
export type TimeWindow = "7d" | "30d" | "90d" | "all";
export type EdgeSource = "user" | "agent" | "inferred" | "yaml_sync";

export interface MemoryQuery {
  para: PARACategory[];
  edgeType: EdgeType[];
  timeWindow: TimeWindow;
  source: EdgeSource[];
  minStrength: number;
}

export const PARA_VALUES = [
  "projects",
  "areas",
  "resources",
  "archive",
  "inbox",
] as const;
export const EDGE_TYPE_VALUES = [
  "belongs_to",
  "depends_on",
  "references",
  "related_to",
  "spawned_from",
  "uses",
] as const;
export const TIME_WINDOW_VALUES = ["7d", "30d", "90d", "all"] as const;
export const SOURCE_VALUES = [
  "user",
  "agent",
  "inferred",
  "yaml_sync",
] as const;

export const PARA_LABELS: Record<PARACategory, string> = {
  projects: "Projects",
  areas: "Areas",
  resources: "Resources",
  archive: "Archive",
  inbox: "Inbox",
};

export const EDGE_TYPE_LABELS: Record<EdgeType, string> = {
  belongs_to: "belongs_to",
  depends_on: "depends_on",
  references: "references",
  related_to: "related_to",
  spawned_from: "spawned_from",
  uses: "uses",
};

export const TIME_WINDOW_LABELS: Record<TimeWindow, string> = {
  "7d": "last 7 days",
  "30d": "last 30 days",
  "90d": "last 90 days",
  all: "all time",
};

export const SOURCE_LABELS: Record<EdgeSource, string> = {
  user: "user",
  agent: "agent",
  inferred: "enrichment",
  yaml_sync: "yaml sync",
};

// ISS-20260419-023 T7: classifier + graded strength shipped, so all 6 edge
// types can now be populated by enrichment (when the user opts into the
// Settings → Background Tasks toggle). Chips activate immediately; they
// render empty results until the first enrichment pass with the classifier
// on, but never break the UI.
export const EDGE_TYPE_INACTIVE_TODAY: ReadonlyArray<EdgeType> = Object.freeze(
  [],
);

export const MIN_STRENGTH_DISABLED = false;

export const DEFAULT_MEMORY_QUERY: Readonly<MemoryQuery> = Object.freeze({
  para: [] as PARACategory[],
  edgeType: [] as EdgeType[],
  timeWindow: "all",
  source: [] as EdgeSource[],
  minStrength: 0,
});

export function defaultMemoryQuery(): MemoryQuery {
  return {
    para: [...DEFAULT_MEMORY_QUERY.para],
    edgeType: [...DEFAULT_MEMORY_QUERY.edgeType],
    timeWindow: DEFAULT_MEMORY_QUERY.timeWindow,
    source: [...DEFAULT_MEMORY_QUERY.source],
    minStrength: DEFAULT_MEMORY_QUERY.minStrength,
  };
}

type ArrayFacetKeys = {
  [K in keyof MemoryQuery]: MemoryQuery[K] extends Array<unknown> ? K : never;
}[keyof MemoryQuery];

type ScalarFacetKeys = Exclude<keyof MemoryQuery, ArrayFacetKeys>;

export function isActiveFacet<K extends ArrayFacetKeys>(
  query: MemoryQuery,
  key: K,
  value: MemoryQuery[K] extends Array<infer Item> ? Item : never,
): boolean;
export function isActiveFacet<K extends ScalarFacetKeys>(
  query: MemoryQuery,
  key: K,
  value: MemoryQuery[K],
): boolean;
export function isActiveFacet<K extends keyof MemoryQuery>(
  query: MemoryQuery,
  key: K,
  value: unknown,
): boolean {
  const current = query[key];

  if (Array.isArray(current)) {
    return current.includes(value as never);
  }

  return current === value;
}

export function serializeMemoryQuery(query: MemoryQuery): string {
  const segments: string[] = [];

  if (query.para.length > 0) {
    const para = query.para.map((value) => PARA_LABELS[value]).join(",");
    segments.push(`PARA=${para}`);
  }

  if (query.edgeType.length > 0) {
    const edgeTypes = query.edgeType
      .map((value) => EDGE_TYPE_LABELS[value])
      .join(",");
    segments.push(`edge=${edgeTypes}`);
  }

  if (query.timeWindow !== "all") {
    segments.push(`time=${TIME_WINDOW_LABELS[query.timeWindow]}`);
  }

  if (query.source.length > 0) {
    const sources = query.source.map((value) => SOURCE_LABELS[value]).join(",");
    segments.push(`source=${sources}`);
  }

  if (query.minStrength > 0) {
    segments.push(`strength>=${formatStrength(query.minStrength)}`);
  }

  return segments.length > 0 ? segments.join(" · ") : "all memory";
}

function formatStrength(value: number): string {
  return Number.isInteger(value)
    ? String(value)
    : value.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
}
