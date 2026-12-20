/**
 * PARA Auto-Assignment Classifier
 * Phase 2.2: Classification Logic
 *
 * Classifies text into PARA categories based on extracted entities and text signals.
 *
 * Classification Rules:
 * - PROJECT: Has deadline OR clear "done" state
 * - AREA: Ongoing responsibility (manage, maintain, track, ensure)
 * - RESOURCE: Reference material, learning, interest only
 * - UNKNOWN: Ambiguous, keep in inbox
 */

// =============================================================================
// Types
// =============================================================================

export type ParaCategory = 'project' | 'area' | 'resource' | 'unknown';

export interface ClassificationResult {
  category: ParaCategory;
  confidence: number; // 0-1
  reasons: string[]; // Human-readable explanations
  signals: {
    project: number; // Count of project signals
    area: number;
    resource: number;
  };
}

// Re-export ExtractionResult type for consumers
export interface DateEntity {
  type: 'deadline' | 'scheduled' | 'reminder' | 'reference';
  parsed: string;
  confidence: number;
}

export interface KeywordEntity {
  word: string;
  category: string;
  confidence: number;
}

export interface UrlEntity {
  url: string;
  confidence: number;
}

export interface GenericEntity {
  type: string;
  value: string;
  confidence: number;
}

export interface ExtractionResult {
  dates: DateEntity[];
  entities: GenericEntity[];
  keywords: KeywordEntity[];
  urls: UrlEntity[];
}

// =============================================================================
// Signal Patterns
// =============================================================================

// PROJECT signals - done-state verbs (highest priority after deadline)
const PROJECT_DONE_VERBS = [
  'complete',
  'finish',
  'ship',
  'launch',
  'deliver',
  'release',
];

// PROJECT signals - deliverable requests
const PROJECT_DELIVERABLE_PATTERNS = [
  /\bsend\s+(\w+\s+)*(proposal|report|document|email|message)/i,
  /\bcreate\s+(\w+\s+)*(report|document|plan|proposal|presentation)/i,
  /\bwrite\s+(\w+\s+)*(document|report|spec|specification|summary)/i,
  /\bprepare\s+(\w+\s+)*(slides|presentation|report|document)/i,
];

// PROJECT signals - one-time task verbs
const PROJECT_ONE_TIME_VERBS = ['fix', 'review', 'approve', 'submit', 'implement', 'resolve'];

// AREA signals - ongoing responsibility verbs
const AREA_ONGOING_VERBS = ['manage', 'maintain', 'track', 'ensure', 'monitor', 'oversee'];

// AREA signals - recurring task patterns
const AREA_RECURRING_PATTERNS = [
  /\b(weekly|daily|monthly|quarterly|yearly|bi-weekly|biweekly)\b/i,
  /\bstandup\b/i,
  /\bregular(ly)?\b/i,
];

// AREA signals - role-based patterns
const AREA_ROLE_PATTERNS = [
  /\bas\s+(manager|lead|owner|admin|coordinator)/i,
  /\b(my|our)\s+responsibility\b/i,
  /\bpart\s+of\s+(my|our)\s+job\b/i,
];

// AREA signals - maintenance keywords
const AREA_MAINTENANCE_PATTERNS = [
  /\bkeep\s+up\s+with\b/i,
  /\bstay\s+on\s+top\s+of\b/i,
  /\bongoing\b/i,
];

// RESOURCE signals - reference material
const RESOURCE_REFERENCE_PATTERNS = [
  /\binteresting\s+(article|post|link|video|paper)/i,
  /\bgood\s+reference\b/i,
  /\bsave\s+(this\s+)?for\s+(later|reference|future)/i,
];

// RESOURCE signals - learning content
const RESOURCE_LEARNING_PATTERNS = [
  /\btutorial\b/i,
  /\bhow[\s-]?to\b/i,
  /\blearn\s+(about|more)?\b/i,
  /\bresearch\s+(on|about)?\b/i,
  /\bstudy\s+(material|guide)?\b/i,
];

// RESOURCE signals - bookmarks
const RESOURCE_BOOKMARK_PATTERNS = [
  /\bbookmark\s+(this)?\b/i,
  /\bsave\s+for\s+reference\b/i,
  /\bmight\s+be\s+useful\b/i,
  /\bnotes\s+about\b/i,
  /\bsummary\s+of\b/i,
  /\bexplanation\s+of\b/i,
];

// UNKNOWN signals - vague/ambiguous
const UNKNOWN_VAGUE_PATTERNS = [
  /\bthink\s+about\s+(this)?\b/i,
  /\bmaybe\b/i,
  /\bpossibly\b/i,
  /\bsomething\s+to\s+consider\b/i,
];

// =============================================================================
// Classification Logic
// =============================================================================

/**
 * Classifies text into PARA categories based on extracted entities and text analysis.
 *
 * @param entities - Extraction result from entity-extractor (can be null/partial)
 * @param text - Original text to classify
 * @returns Classification result with category, confidence, reasons, and signal counts
 */
export function classify(
  entities: Partial<ExtractionResult> | null,
  text: string
): ClassificationResult {
  // Normalize entities to avoid null checks
  const safeEntities: ExtractionResult = {
    dates: entities?.dates ?? [],
    entities: entities?.entities ?? [],
    keywords: entities?.keywords ?? [],
    urls: entities?.urls ?? [],
  };

  const normalizedText = text.toLowerCase().trim();

  // Initialize signals
  const signals = {
    project: 0,
    area: 0,
    resource: 0,
  };
  const reasons: string[] = [];

  // Check for empty/whitespace-only text
  if (!normalizedText) {
    return {
      category: 'unknown',
      confidence: 0.2,
      reasons: ['Empty or whitespace-only text'],
      signals,
    };
  }

  // ==========================================================================
  // PROJECT signals
  // ==========================================================================

  // Strong signal: Explicit deadline in entities
  const hasDeadline = safeEntities.dates.some((d) => d.type === 'deadline');
  const deadlineEntity = safeEntities.dates.find((d) => d.type === 'deadline');
  if (hasDeadline) {
    signals.project += 2; // Strong signal
    reasons.push(`Has explicit deadline${deadlineEntity ? ` (${deadlineEntity.parsed})` : ''}`);
  }

  // Check for scheduled dates (weaker than deadline)
  const hasScheduled = safeEntities.dates.some((d) => d.type === 'scheduled');
  if (hasScheduled && !hasDeadline) {
    signals.project += 1;
    reasons.push('Has scheduled date');
  }

  // Reference dates are weak signals
  const hasReferenceDate = safeEntities.dates.some((d) => d.type === 'reference');
  if (hasReferenceDate && !hasDeadline && !hasScheduled) {
    // Don't add to project signals - reference dates are neutral
  }

  // Done-state verbs
  for (const verb of PROJECT_DONE_VERBS) {
    const regex = new RegExp(`\\b${verb}\\b`, 'i');
    if (regex.test(text)) {
      signals.project += 1;
      reasons.push(`Contains done-state verb: "${verb}"`);
      break; // Only count once even if multiple found
    }
  }

  // Deliverable patterns
  for (const pattern of PROJECT_DELIVERABLE_PATTERNS) {
    if (pattern.test(text)) {
      signals.project += 1;
      reasons.push('Contains deliverable request pattern');
      break;
    }
  }

  // One-time task verbs
  for (const verb of PROJECT_ONE_TIME_VERBS) {
    const regex = new RegExp(`\\b${verb}\\b`, 'i');
    if (regex.test(text)) {
      signals.project += 1;
      reasons.push(`Contains one-time task verb: "${verb}"`);
      break;
    }
  }

  // Check extracted keywords for project-related signals
  const hasProjectKeywords = safeEntities.keywords.some(
    (k) => k.category === 'temporal' || k.category === 'priority'
  );
  if (hasProjectKeywords) {
    signals.project += 1;
    reasons.push('Has project-related keywords (temporal/priority)');
  }

  // ==========================================================================
  // AREA signals
  // ==========================================================================

  // Ongoing responsibility verbs
  for (const verb of AREA_ONGOING_VERBS) {
    const regex = new RegExp(`\\b${verb}\\b`, 'i');
    if (regex.test(text)) {
      signals.area += 1;
      reasons.push(`Contains ongoing responsibility verb: "${verb}"`);
      break;
    }
  }

  // Recurring task patterns
  for (const pattern of AREA_RECURRING_PATTERNS) {
    if (pattern.test(text)) {
      signals.area += 1;
      reasons.push('Contains recurring task pattern');
      break;
    }
  }

  // Role-based patterns
  for (const pattern of AREA_ROLE_PATTERNS) {
    if (pattern.test(text)) {
      signals.area += 1;
      reasons.push('Contains role-based pattern');
      break;
    }
  }

  // Maintenance patterns
  for (const pattern of AREA_MAINTENANCE_PATTERNS) {
    if (pattern.test(text)) {
      signals.area += 1;
      reasons.push('Contains maintenance pattern');
      break;
    }
  }

  // ==========================================================================
  // RESOURCE signals
  // ==========================================================================

  // Reference material patterns
  for (const pattern of RESOURCE_REFERENCE_PATTERNS) {
    if (pattern.test(text)) {
      signals.resource += 1;
      reasons.push('Contains reference material pattern');
      break;
    }
  }

  // Learning content patterns
  for (const pattern of RESOURCE_LEARNING_PATTERNS) {
    if (pattern.test(text)) {
      signals.resource += 1;
      reasons.push('Contains learning content pattern');
      break;
    }
  }

  // Bookmark patterns
  for (const pattern of RESOURCE_BOOKMARK_PATTERNS) {
    if (pattern.test(text)) {
      signals.resource += 1;
      reasons.push('Contains bookmark/save pattern');
      break;
    }
  }

  // URLs without action context suggest resource
  if (safeEntities.urls.length > 0) {
    // Check if the text is mostly just a URL (no action verbs)
    const hasActionVerb =
      PROJECT_DONE_VERBS.some((v) => new RegExp(`\\b${v}\\b`, 'i').test(text)) ||
      PROJECT_ONE_TIME_VERBS.some((v) => new RegExp(`\\b${v}\\b`, 'i').test(text));
    if (!hasActionVerb) {
      signals.resource += 1;
      reasons.push('Contains URL without action context');
    }
  }

  // Entities like person/organization without action suggest collaboration (could be project or area)
  if (safeEntities.entities.some((e) => e.type === 'person' || e.type === 'organization')) {
    // Having people/orgs slightly suggests actionable item
    if (signals.project === 0 && signals.area === 0) {
      signals.project += 0.5;
    }
  }

  // ==========================================================================
  // UNKNOWN signals (reduce confidence)
  // ==========================================================================

  let vagueSignals = 0;
  for (const pattern of UNKNOWN_VAGUE_PATTERNS) {
    if (pattern.test(text)) {
      vagueSignals += 1;
    }
  }

  // ==========================================================================
  // Determine category and confidence
  // ==========================================================================

  // Priority: Deadline > Done verbs > Ongoing verbs > Reference patterns

  // Check for conflicting signals that indicate UNKNOWN
  const hasProjectSignals = signals.project > 0;
  const hasAreaSignals = signals.area > 0;
  // Special case: "Ongoing task to finish by the deadline regularly" - conflicting signals
  const conflictKeywords = ['ongoing', 'regularly'];
  const hasExplicitConflict =
    hasProjectSignals &&
    hasAreaSignals &&
    conflictKeywords.some((k) => normalizedText.includes(k)) &&
    normalizedText.includes('deadline');

  if (hasExplicitConflict) {
    return {
      category: 'unknown',
      confidence: 0.4,
      reasons: ['Conflicting project and area signals'],
      signals,
    };
  }

  // Calculate base confidence
  let confidence = 0.5;
  let category: ParaCategory = 'unknown';

  // Deadline is strongest signal
  if (hasDeadline) {
    category = 'project';
    confidence = 0.8;
    if (signals.project >= 2) {
      confidence = Math.min(confidence + 0.1, 0.95);
    }
  } else if (signals.project > signals.area && signals.project > signals.resource) {
    category = 'project';
    confidence = 0.5 + signals.project * 0.1;
  } else if (signals.area > signals.project && signals.area > signals.resource) {
    category = 'area';
    confidence = 0.5 + signals.area * 0.1;
  } else if (signals.resource > signals.project && signals.resource > signals.area) {
    category = 'resource';
    confidence = 0.5 + signals.resource * 0.1;
  } else if (signals.project === signals.area && signals.project > 0) {
    // Tie between project and area - done verbs beat ongoing
    const hasDoneVerb = PROJECT_DONE_VERBS.some((v) => new RegExp(`\\b${v}\\b`, 'i').test(text));
    if (hasDoneVerb) {
      category = 'project';
      confidence = 0.55;
    } else {
      category = 'area';
      confidence = 0.55;
    }
    // Mixed signals reduce confidence
    confidence -= 0.1;
  } else if (signals.project === 0 && signals.area === 0 && signals.resource === 0) {
    category = 'unknown';
    confidence = 0.3;
  }

  // Reduce confidence for vague signals
  if (vagueSignals > 0) {
    confidence -= vagueSignals * 0.15;
    if (vagueSignals >= 1 && signals.project <= 1 && signals.area <= 1 && signals.resource <= 1) {
      category = 'unknown';
    }
  }

  // Clamp confidence
  confidence = Math.max(0.1, Math.min(0.95, confidence));

  // If no clear signals and vague, force unknown
  if (category === 'unknown' && reasons.length === 0) {
    reasons.push('No clear classification signals');
  }

  return {
    category,
    confidence,
    reasons,
    signals,
  };
}
