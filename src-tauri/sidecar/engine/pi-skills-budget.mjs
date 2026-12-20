/**
 * Pi Skills Budget Filter
 *
 * Caps the total raw character size of skills injected into Pi agent sessions.
 * Pi's DefaultResourceLoader loads ALL skills from additionalSkillPaths with
 * no limit. This filter, passed as `skillsOverride`, trims the list to fit
 * within a budget.
 *
 * The budget is expressed in raw chars (name + description + filePath per skill).
 * Pi's `formatSkillsForPrompt()` wraps each skill in XML tags (~70-80 chars
 * overhead per skill plus ~250 chars for the wrapper), so 12K raw chars maps
 * to roughly 18K formatted chars — matching OpenClaw's effective budget.
 *
 * Algorithm:
 *   1. Sort: project-local skills first (path contains cwd or vault root),
 *      then alphabetical by name.
 *   2. Accumulate raw chars (name.length + description.length + filePath.length).
 *   3. Include skills while cumulative total <= maxChars.
 *   4. If even the first skill exceeds the budget in full format, fall back to
 *      compact format: name + first line of description only.
 *
 * @module engine/pi-skills-budget
 */

/** Default raw char budget. 12K raw ~ 18K formatted (with XML overhead). */
export const MAX_SKILLS_RAW_CHARS = 12_000;

/**
 * Measure the raw character cost of a single skill.
 * This mirrors the fields that end up in the formatted prompt:
 *   <name>NAME</name><description>DESC</description><location>PATH</location>
 */
function rawChars(skill) {
  return (skill.name || '').length
    + (skill.description || '').length
    + (skill.filePath || '').length;
}

/**
 * Measure the compact cost: name + first line of description.
 * Used as a fallback when full descriptions blow the budget.
 */
function compactChars(skill) {
  const firstLine = (skill.description || '').split('\n')[0] || '';
  return (skill.name || '').length
    + firstLine.length
    + (skill.filePath || '').length;
}

/**
 * Create a compact version of a skill (name + first line of description).
 */
function compactSkill(skill) {
  const firstLine = (skill.description || '').split('\n')[0] || '';
  return { ...skill, description: firstLine };
}

/**
 * Sort comparator: project-local skills first, then alphabetical.
 *
 * @param {string[]} localPrefixes - path prefixes that identify project-local skills
 */
function makeSkillComparator(localPrefixes) {
  return (a, b) => {
    const aLocal = localPrefixes.some(p => (a.filePath || '').startsWith(p));
    const bLocal = localPrefixes.some(p => (b.filePath || '').startsWith(p));
    if (aLocal !== bLocal) return aLocal ? -1 : 1;
    return (a.name || '').localeCompare(b.name || '');
  };
}

/**
 * Factory: returns a `skillsOverride` callback for DefaultResourceLoader.
 *
 * @param {number} [maxChars=12000] - raw char budget
 * @param {object} [opts]
 * @param {string} [opts.cwd] - project working directory (skills under this path sort first)
 * @param {string} [opts.vaultRoot] - vault root (skills under this path sort first)
 * @returns {function} callback with signature `({ skills, diagnostics }) => { skills, diagnostics }`
 */
export function createSkillsBudgetFilter(maxChars = MAX_SKILLS_RAW_CHARS, opts = {}) {
  const { cwd, vaultRoot } = opts;

  return function skillsBudgetFilter(skillsResult) {
    const { skills, diagnostics } = skillsResult;

    if (!skills || skills.length === 0) {
      return { skills: skills || [], diagnostics: diagnostics || [] };
    }

    // Build local-prefix list for sorting priority.
    const localPrefixes = [];
    if (cwd) localPrefixes.push(cwd.endsWith('/') ? cwd : cwd + '/');
    if (vaultRoot && vaultRoot !== cwd) {
      localPrefixes.push(vaultRoot.endsWith('/') ? vaultRoot : vaultRoot + '/');
    }

    // Sort: project-local first, then alphabetical.
    const sorted = [...skills].sort(makeSkillComparator(localPrefixes));

    // --- Pass 1: full format (name + full description + path) ---
    let cumulative = 0;
    let fullFitCount = 0;
    for (let i = 0; i < sorted.length; i++) {
      const cost = rawChars(sorted[i]);
      if (cumulative + cost > maxChars) break;
      cumulative += cost;
      fullFitCount = i + 1;
    }

    // All skills fit in full format.
    if (fullFitCount === sorted.length) {
      return { skills: sorted, diagnostics: diagnostics || [] };
    }

    // Some skills fit in full format — return those.
    if (fullFitCount > 0) {
      return { skills: sorted.slice(0, fullFitCount), diagnostics: diagnostics || [] };
    }

    // --- Pass 2: compact format (name + first line of description + path) ---
    // Even the first skill in full format blows the budget. Try compact.
    cumulative = 0;
    let compactFitCount = 0;
    for (let i = 0; i < sorted.length; i++) {
      const cost = compactChars(sorted[i]);
      if (cumulative + cost > maxChars) break;
      cumulative += cost;
      compactFitCount = i + 1;
    }

    if (compactFitCount > 0) {
      return {
        skills: sorted.slice(0, compactFitCount).map(compactSkill),
        diagnostics: diagnostics || [],
      };
    }

    // Nothing fits at all — return empty.
    return { skills: [], diagnostics: diagnostics || [] };
  };
}
