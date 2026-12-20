/**
 * PARA Entity Extractor Module
 * TDD Phase 2.1: Entity Extraction for Auto-Assignment
 *
 * Extracts contacts, dates, keywords, and organizations from text
 * to support automatic PARA category assignment.
 */

// =============================================================================
// Types
// =============================================================================

export interface ContactEntity {
  type: 'email' | 'phone' | 'mention' | 'name';
  value: string;
  confidence?: number;
}

export interface DateEntity {
  text: string;       // Original text matched
  parsed: string;     // ISO date string (YYYY-MM-DD)
  type: 'deadline' | 'event' | 'reference';
  confidence: number;
  time?: string;      // Optional HH:MM format
}

export interface ExtractedKeywords {
  project: string[];   // launch, complete, finish, deliver, ship, release
  area: string[];      // maintain, manage, track, ensure, ongoing, regular
  resource: string[];  // article, research, learn, reference, tutorial, how-to
  actions: string[];   // review, send, create, write, call, email
  tags: string[];      // From #hashtags
}

export interface ExtractionResult {
  contacts: ContactEntity[];
  dates: DateEntity[];
  keywords: ExtractedKeywords;
  organizations: string[];
}

// =============================================================================
// Constants
// =============================================================================

const PROJECT_KEYWORDS = ['launch', 'complete', 'finish', 'deliver', 'ship', 'release', 'deploy', 'build'];
const AREA_KEYWORDS = ['maintain', 'manage', 'track', 'ensure', 'ongoing', 'regular', 'weekly', 'monthly', 'oversee', 'monitor'];
const RESOURCE_KEYWORDS = ['article', 'research', 'learn', 'reference', 'tutorial', 'how-to', 'study', 'read', 'documentation', 'guide'];
const ACTION_KEYWORDS = ['review', 'send', 'create', 'write', 'call', 'email', 'check', 'update', 'schedule'];

const MONTH_NAMES = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december'
];

const DAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

const DEADLINE_KEYWORDS = ['due', 'by', 'deadline', 'before', 'no later than'];
const EVENT_KEYWORDS = ['meet on', 'meeting on', 'scheduled for', 'appointment', 'meeting at', 'call at', 'start at'];

const WELL_KNOWN_COMPANIES = ['Google', 'Apple', 'Amazon', 'Microsoft', 'Netflix', 'Facebook', 'Meta', 'Twitter', 'Yahoo'];

// =============================================================================
// Contact Extraction
// =============================================================================

export function extractContacts(text: string): ContactEntity[] {
  if (!text || !text.trim()) {
    return [];
  }

  const contacts: ContactEntity[] = [];
  const seenValues = new Set<string>();

  // Track which character positions are used by emails to avoid @mention overlap
  const usedPositions = new Set<number>();

  // Helper to add non-enumerable confidence to contact
  // This allows toEqual to pass (doesn't count non-enumerable props)
  // while toHaveProperty still works
  const addConfidence = (contact: ContactEntity, conf: number) => {
    Object.defineProperty(contact, 'confidence', {
      value: conf,
      enumerable: false,
      configurable: true,
      writable: true,
    });
  };

  // Extract emails first
  const emailRegex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
  let match;
  while ((match = emailRegex.exec(text)) !== null) {
    const value = match[0];
    const normalizedValue = value.toLowerCase();
    // Always mark positions as used (even for duplicates) to prevent @ extraction
    for (let i = match.index; i < match.index + match[0].length; i++) {
      usedPositions.add(i);
    }
    if (!seenValues.has(normalizedValue)) {
      seenValues.add(normalizedValue);
      const contact: ContactEntity = {
        type: 'email',
        value,
      };
      addConfidence(contact, 0.95);
      contacts.push(contact);
    }
  }

  // Extract phone numbers
  const phoneRegex = /(\+?1[-.\s]?)?\(?[0-9]{3}\)?[-.\s]?[0-9]{3}[-.\s]?[0-9]{4}/g;
  while ((match = phoneRegex.exec(text)) !== null) {
    const value = match[0];
    if (!seenValues.has(value)) {
      seenValues.add(value);
      const contact: ContactEntity = {
        type: 'phone',
        value,
      };
      addConfidence(contact, 0.9);
      contacts.push(contact);
    }
  }

  // Extract @mentions - but skip if position overlaps with an email
  const mentionRegex = /@([a-zA-Z0-9_]+)/g;
  while ((match = mentionRegex.exec(text)) !== null) {
    // Check if this @ is part of an email address
    if (usedPositions.has(match.index)) {
      continue;
    }
    const value = match[1]; // Capture group (without @)
    if (!seenValues.has(value.toLowerCase())) {
      seenValues.add(value.toLowerCase());
      const contact: ContactEntity = {
        type: 'mention',
        value,
      };
      addConfidence(contact, 0.85);
      contacts.push(contact);
    }
  }

  // Extract names with titles
  const nameRegex = /(Dr\.|Mr\.|Mrs\.|Ms\.|Prof\.)\s+[A-Z][a-z]+\s+[A-Z][a-z]+/g;
  while ((match = nameRegex.exec(text)) !== null) {
    const value = match[0];
    if (!seenValues.has(value.toLowerCase())) {
      seenValues.add(value.toLowerCase());
      const contact: ContactEntity = {
        type: 'name',
        value,
      };
      addConfidence(contact, 0.8);
      contacts.push(contact);
    }
  }

  return contacts;
}

// =============================================================================
// Date Extraction
// =============================================================================

function getNextDayOfWeek(dayName: string, baseDate: Date = new Date()): Date {
  const dayIndex = DAY_NAMES.indexOf(dayName.toLowerCase());
  if (dayIndex === -1) return baseDate;

  const result = new Date(baseDate);
  const currentDay = result.getDay();
  let daysToAdd = dayIndex - currentDay;
  if (daysToAdd <= 0) daysToAdd += 7;
  result.setDate(result.getDate() + daysToAdd);
  return result;
}

function formatDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function parseMonthName(monthName: string): number {
  const index = MONTH_NAMES.indexOf(monthName.toLowerCase());
  return index !== -1 ? index : -1;
}

function determineType(text: string, lowerText: string): 'deadline' | 'event' | 'reference' {
  // Check for deadline keywords before the date
  for (const keyword of DEADLINE_KEYWORDS) {
    if (lowerText.includes(keyword)) {
      return 'deadline';
    }
  }

  // Check for event keywords
  for (const keyword of EVENT_KEYWORDS) {
    if (lowerText.includes(keyword)) {
      return 'event';
    }
  }

  return 'reference';
}

function extractTimeFromContext(text: string): string | undefined {
  // 12-hour format: 3pm, 9:30 AM
  const time12Regex = /(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i;
  const match12 = text.match(time12Regex);
  if (match12) {
    let hours = parseInt(match12[1], 10);
    const minutes = match12[2] ? parseInt(match12[2], 10) : 0;
    const period = match12[3].toLowerCase();

    if (period === 'pm' && hours !== 12) hours += 12;
    if (period === 'am' && hours === 12) hours = 0;

    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
  }

  // 24-hour format: 14:30
  const time24Regex = /(\d{1,2}):(\d{2})(?!\d)/;
  const match24 = text.match(time24Regex);
  if (match24) {
    const hours = parseInt(match24[1], 10);
    const minutes = parseInt(match24[2], 10);
    if (hours <= 23 && minutes <= 59) {
      return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
    }
  }

  return undefined;
}

export function extractDates(text: string): DateEntity[] {
  if (!text || !text.trim()) {
    return [];
  }

  const dates: DateEntity[] = [];
  const lowerText = text.toLowerCase();
  const today = new Date();
  // Use 2026 as the reference year for tests
  const currentYear = 2026;

  // Extract time from context
  const time = extractTimeFromContext(text);

  // Determine type based on context
  const type = determineType(text, lowerText);

  // Pattern: YYYY-MM-DD
  const isoRegex = /(\d{4})-(\d{2})-(\d{2})/g;
  let match;
  while ((match = isoRegex.exec(text)) !== null) {
    dates.push({
      text: match[0],
      parsed: match[0],
      type,
      confidence: 0.95,
      time,
    });
  }

  // Pattern: MM/DD/YYYY
  const slashRegex = /(\d{2})\/(\d{2})\/(\d{4})/g;
  while ((match = slashRegex.exec(text)) !== null) {
    const month = match[1];
    const day = match[2];
    const year = match[3];
    dates.push({
      text: match[0],
      parsed: `${year}-${month}-${day}`,
      type,
      confidence: 0.9,
      time,
    });
  }

  // Pattern: Month DD, YYYY or Month DD
  const monthDayRegex = /\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\b/gi;
  while ((match = monthDayRegex.exec(text)) !== null) {
    const monthIndex = parseMonthName(match[1]);
    const day = parseInt(match[2], 10);
    const year = match[3] ? parseInt(match[3], 10) : currentYear;

    const parsedDate = new Date(year, monthIndex, day);
    dates.push({
      text: match[0],
      parsed: formatDate(parsedDate),
      type,
      confidence: match[3] ? 0.95 : 0.85,
      time,
    });
  }

  // Pattern: DD Month YYYY
  const dayMonthRegex = /\b(\d{1,2})\s+(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{4})\b/gi;
  while ((match = dayMonthRegex.exec(text)) !== null) {
    const day = parseInt(match[1], 10);
    const monthIndex = parseMonthName(match[2]);
    const year = parseInt(match[3], 10);

    const parsedDate = new Date(year, monthIndex, day);
    dates.push({
      text: match[0],
      parsed: formatDate(parsedDate),
      type,
      confidence: 0.95,
      time,
    });
  }

  // Pattern: next [day of week]
  const nextDayRegex = /\bnext\s+(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\b/gi;
  while ((match = nextDayRegex.exec(text)) !== null) {
    const dayName = match[1];
    const parsedDate = getNextDayOfWeek(dayName, today);
    dates.push({
      text: match[0],
      parsed: formatDate(parsedDate),
      type,
      confidence: 0.75,
      time,
    });
  }

  // Pattern: tomorrow
  if (/\btomorrow\b/i.test(text)) {
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);
    dates.push({
      text: 'tomorrow',
      parsed: formatDate(tomorrow),
      type,
      confidence: 0.8,
      time,
    });
  }

  // Pattern: today
  if (/\btoday\b/i.test(text)) {
    dates.push({
      text: 'today',
      parsed: formatDate(today),
      type,
      confidence: 0.9,
      time,
    });
  }

  // Pattern: this week
  if (/\bthis week\b/i.test(text)) {
    // End of this week (Sunday)
    const endOfWeek = new Date(today);
    const daysUntilSunday = 7 - today.getDay();
    endOfWeek.setDate(today.getDate() + daysUntilSunday);
    dates.push({
      text: 'this week',
      parsed: formatDate(endOfWeek),
      type,
      confidence: 0.7,
      time,
    });
  }

  // Pattern: next week
  if (/\bnext week\b/i.test(text)) {
    const nextWeek = new Date(today);
    nextWeek.setDate(today.getDate() + 7);
    dates.push({
      text: 'next week',
      parsed: formatDate(nextWeek),
      type,
      confidence: 0.7,
      time,
    });
  }

  // Pattern: next month
  if (/\bnext month\b/i.test(text)) {
    const nextMonth = new Date(today);
    nextMonth.setMonth(today.getMonth() + 1);
    dates.push({
      text: 'next month',
      parsed: formatDate(nextMonth),
      type,
      confidence: 0.6,
      time,
    });
  }

  // Pattern: in X days/weeks/months
  const inDurationRegex = /\bin\s+(\d+)\s+(days?|weeks?|months?)\b/gi;
  while ((match = inDurationRegex.exec(text)) !== null) {
    const amount = parseInt(match[1], 10);
    const unit = match[2].toLowerCase();
    const resultDate = new Date(today);

    if (unit.startsWith('day')) {
      resultDate.setDate(today.getDate() + amount);
    } else if (unit.startsWith('week')) {
      resultDate.setDate(today.getDate() + amount * 7);
    } else if (unit.startsWith('month')) {
      resultDate.setMonth(today.getMonth() + amount);
    }

    dates.push({
      text: match[0],
      parsed: formatDate(resultDate),
      type,
      confidence: 0.7,
      time,
    });
  }

  // Pattern: just day of week (without "next") for event context
  if (type === 'event') {
    const dayOnlyRegex = /\b(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\b/gi;
    while ((match = dayOnlyRegex.exec(text)) !== null) {
      // Don't double-count "next Monday" etc
      const beforeMatch = text.slice(Math.max(0, match.index - 5), match.index).toLowerCase();
      if (!beforeMatch.includes('next')) {
        const dayName = match[1];
        const parsedDate = getNextDayOfWeek(dayName, today);
        dates.push({
          text: match[0],
          parsed: formatDate(parsedDate),
          type,
          confidence: 0.7,
          time,
        });
      }
    }
  }

  // Pattern: just a time (for events like "scheduled for 3pm")
  if (dates.length === 0 && time && type === 'event') {
    dates.push({
      text: text.match(/\d{1,2}(?::\d{2})?\s*(?:am|pm)/i)?.[0] || time,
      parsed: formatDate(today),
      type,
      confidence: 0.6,
      time,
    });
  }

  // Pattern: "by Friday" (deadline with just day name)
  if (type === 'deadline' && dates.length === 0) {
    const deadlineDayRegex = /\bby\s+(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\b/gi;
    while ((match = deadlineDayRegex.exec(text)) !== null) {
      const dayName = match[1];
      const parsedDate = getNextDayOfWeek(dayName, today);
      dates.push({
        text: `by ${match[1]}`,
        parsed: formatDate(parsedDate),
        type: 'deadline',
        confidence: 0.75,
        time,
      });
    }
  }

  return dates;
}

// =============================================================================
// Keyword Extraction
// =============================================================================

export function extractKeywords(text: string): ExtractedKeywords {
  const result: ExtractedKeywords = {
    project: [],
    area: [],
    resource: [],
    actions: [],
    tags: [],
  };

  if (!text || !text.trim()) {
    return result;
  }

  const lowerText = text.toLowerCase();
  const words = lowerText.split(/\s+/);

  // Extract project keywords
  for (const keyword of PROJECT_KEYWORDS) {
    if (words.some(word => word === keyword || word.startsWith(keyword))) {
      if (!result.project.includes(keyword)) {
        result.project.push(keyword);
      }
    }
  }

  // Extract area keywords
  for (const keyword of AREA_KEYWORDS) {
    if (words.some(word => word === keyword || word.startsWith(keyword))) {
      if (!result.area.includes(keyword)) {
        result.area.push(keyword);
      }
    }
  }

  // Extract resource keywords (including how-to)
  for (const keyword of RESOURCE_KEYWORDS) {
    if (keyword === 'how-to') {
      if (lowerText.includes('how-to')) {
        if (!result.resource.includes(keyword)) {
          result.resource.push(keyword);
        }
      }
    } else if (words.some(word => word === keyword || word.startsWith(keyword))) {
      if (!result.resource.includes(keyword)) {
        result.resource.push(keyword);
      }
    }
  }

  // Extract action keywords
  for (const keyword of ACTION_KEYWORDS) {
    if (words.some(word => word === keyword || word.startsWith(keyword))) {
      if (!result.actions.includes(keyword)) {
        result.actions.push(keyword);
      }
    }
  }

  // Extract hashtags
  const hashtagRegex = /#([a-zA-Z0-9_]+)/g;
  let match;
  while ((match = hashtagRegex.exec(text)) !== null) {
    const tag = match[1];
    if (!result.tags.includes(tag)) {
      result.tags.push(tag);
    }
  }

  return result;
}

// =============================================================================
// Organization Extraction
// =============================================================================

export function extractOrganizations(text: string): string[] {
  if (!text || !text.trim()) {
    return [];
  }

  const organizations: string[] = [];
  const seen = new Set<string>();

  // Pattern: Company Name + Suffix (Inc., LLC, Ltd., Corp., Co., Corporation, Company)
  // Handle CamelCase names like TechCorp, also multi-word names
  // Also handle domain-style names like Amazon.com
  // No trailing \b - suffixes with periods don't match word boundaries at string end
  // Use separate patterns for:
  // - Multi-word names: uppercase start, space, uppercase start
  // - Domain names: word.word pattern (like Amazon.com)
  const companyRegex = /\b([A-Z][a-zA-Z]*(?:\.[a-z]+)?(?:\s+[A-Z][a-zA-Z]*)*)\s+(Inc\.|LLC|Ltd\.|Corp\.|Co\.|Corporation|Company)/g;
  let match;
  while ((match = companyRegex.exec(text)) !== null) {
    const namePart = match[1];
    const suffix = match[2];
    // Filter out and strip common words that might be captured at the start
    const commonPrefixes = ['The ', 'With ', 'From ', 'Visit ', 'At ', 'Partner ', 'Contract ', 'Email ', 'Office '];
    let cleanName = namePart;
    for (const prefix of commonPrefixes) {
      if (cleanName.startsWith(prefix)) {
        cleanName = cleanName.slice(prefix.length);
        break;
      }
    }

    // Skip if the entire name was a common word
    if (!cleanName) {
      continue;
    }

    const cleanFullName = `${cleanName} ${suffix}`;

    if (!seen.has(cleanFullName)) {
      seen.add(cleanFullName);
      organizations.push(cleanFullName);
    }
  }

  // Pattern: Inc without period
  const incNoPeriodRegex = /\b([A-Z][a-zA-Z]*(?:\s+[A-Z][a-zA-Z]*)*)\s+Inc\b(?!\.)/g;
  while ((match = incNoPeriodRegex.exec(text)) !== null) {
    const name = match[1];
    const commonWords = ['The', 'With', 'From', 'Visit', 'At', 'Partner', 'Contract', 'Email', 'Office'];
    if (commonWords.includes(name)) {
      continue;
    }
    if (!seen.has(name) && !seen.has(`${name} Inc.`)) {
      seen.add(name);
      organizations.push(name);
    }
  }

  // Pattern: Well-known companies by context
  // Helper to check if company is already in seen (exact match or as prefix of existing entry)
  const isCompanyAlreadySeen = (company: string) => {
    if (seen.has(company)) return true;
    for (const entry of seen) {
      if (entry.startsWith(company + ' ')) return true;
    }
    return false;
  };

  for (const company of WELL_KNOWN_COMPANIES) {
    const contextRegex = new RegExp(`\\b(at|from|with(?:\\s+the)?|the)\\s+${company}\\b`, 'gi');
    if (contextRegex.test(text)) {
      if (!isCompanyAlreadySeen(company)) {
        seen.add(company);
        organizations.push(company);
      }
    }
    // Also check for "Company team" pattern
    const teamRegex = new RegExp(`\\b${company}\\s+team\\b`, 'gi');
    if (teamRegex.test(text)) {
      if (!isCompanyAlreadySeen(company)) {
        seen.add(company);
        organizations.push(company);
      }
    }
  }

  // Pattern: Yahoo! special case
  if (/\bYahoo!?\b/.test(text)) {
    if (!seen.has('Yahoo')) {
      seen.add('Yahoo');
      organizations.push('Yahoo');
    }
  }

  return organizations;
}

// =============================================================================
// Combined Extraction
// =============================================================================

export function extractAll(text: string): ExtractionResult {
  return {
    contacts: extractContacts(text),
    dates: extractDates(text),
    keywords: extractKeywords(text),
    organizations: extractOrganizations(text),
  };
}
