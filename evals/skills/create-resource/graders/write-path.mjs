/**
 * Deterministic write-path graders for the create-resource skill eval.
 *
 * These grade the OUTCOME of running the real `orion para create-entity` CLI:
 * the typed `para_resources` DB row + the `_meta.yaml` frontmatter. They prove
 * the R1 wiring (DESIGN §1d-5) — that resourceType/tags/sourceUrl actually reach
 * the typed columns and that the frontmatter keeps `type: resource` with the
 * sub-type in a separate `resource_type` field.
 *
 * A grader returns { check, passed, detail }.
 */

/**
 * Parse the flat `key: value` frontmatter that buildMetaYaml emits (stringifyYaml
 * over a shallow object). Dependency-free line parser — only the flat fields this
 * eval asserts are needed (type, resource_type, source_url, tags, name).
 * @param {string} yamlText
 * @returns {Record<string,string>}
 */
export function parseFlatYaml(yamlText) {
  const out = {};
  for (const line of yamlText.split('\n')) {
    const m = /^([A-Za-z0-9_]+):\s*(.*)$/.exec(line);
    if (!m) continue;
    let value = m[2].trim();
    // strip surrounding single/double quotes yaml may add
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    out[m[1]] = value;
  }
  return out;
}

/**
 * Grade a created resource (cases 1-4): the DB row's typed columns + frontmatter.
 * @param {object} args
 * @param {object} args.row     - the para_resources row (or null if not found)
 * @param {Record<string,string>} args.frontmatter - parsed _meta.yaml
 * @param {object} args.expect  - case.expect
 * @returns {Array<{check:string,passed:boolean,detail:string}>}
 */
export function gradeCreatedRow({ row, frontmatter, expect }) {
  const checks = [];
  const push = (check, passed, detail) => checks.push({ check, passed, detail });

  push('db-row-exists', Boolean(row), row ? `id=${row.id}` : 'no para_resources row found');
  if (!row) return checks;

  // Typed columns
  push(
    'row.type==resourceType',
    row.type === expect.row.type,
    `expected type='${expect.row.type}', got '${row.type ?? 'NULL'}'`,
  );
  const sourceUrlSet = Boolean(row.source_url);
  push(
    'row.source_url',
    sourceUrlSet === expect.row.sourceUrlSet,
    `expected source_url ${expect.row.sourceUrlSet ? 'SET' : 'NULL'}, got '${row.source_url ?? 'NULL'}'`,
  );
  const tagsSet = Boolean(row.tags && row.tags.trim());
  push(
    'row.tags',
    tagsSet === expect.row.tagsSet,
    `expected tags ${expect.row.tagsSet ? 'SET' : 'empty'}, got '${row.tags ?? 'NULL'}'`,
  );

  // Frontmatter (the OKF sharp-edge: type stays 'resource', sub-type -> resource_type)
  push(
    'frontmatter.type==resource',
    frontmatter.type === expect.frontmatter.type,
    `expected frontmatter type='${expect.frontmatter.type}', got '${frontmatter.type ?? 'MISSING'}'`,
  );
  push(
    'frontmatter.resource_type==sub-type',
    frontmatter.resource_type === expect.frontmatter.resourceType,
    `expected resource_type='${expect.frontmatter.resourceType}', got '${frontmatter.resource_type ?? 'MISSING'}'`,
  );
  const fmUrlPresent = Boolean(frontmatter.source_url);
  push(
    'frontmatter.source_url',
    fmUrlPresent === expect.frontmatter.sourceUrlPresent,
    `expected frontmatter source_url ${expect.frontmatter.sourceUrlPresent ? 'present' : 'absent'}, got '${frontmatter.source_url ?? 'absent'}'`,
  );

  return checks;
}

/**
 * Grade the dedup case (case 5): the duplicate is detectable by source_url, and
 * the CLI refuses a same-slug re-create (no silent overwrite). Note: source_url
 * dedup is the SKILL's responsibility (SKILL.md Step 2) + the future R2 sink hard
 * guard; createEntity's own guard is slug/dir-based.
 * @param {object} args
 * @param {number} args.duplicateCount - rows matching the source_url
 * @param {boolean} args.cliRejectedSameSlug
 * @param {object} args.expect
 */
export function gradeDuplicate({ duplicateCount, cliRejectedSameSlug, expect }) {
  const checks = [];
  const push = (check, passed, detail) => checks.push({ check, passed, detail });

  push(
    'duplicate-detectable-by-source_url',
    (duplicateCount >= 1) === expect.duplicateDetectable,
    `source_url matched ${duplicateCount} existing row(s)`,
  );
  push(
    'cli-rejects-same-slug',
    cliRejectedSameSlug === expect.cliRejectsSameSlug,
    cliRejectedSameSlug ? 'second create rejected (Entity already exists)' : 'second create was NOT rejected',
  );
  return checks;
}
