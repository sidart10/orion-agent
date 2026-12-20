/**
 * Static SKILL.md contract graders for create-resource.
 *
 * These lock the skill's load-bearing invariants WITHOUT needing the model:
 *  - the controlled resourceType vocabulary (the 5 decision cases' types),
 *  - the AI-WITH-YOU propose -> you-confirm seam,
 *  - dedup-before-create,
 *  - dual-engine BARE tool names in `allowed-tools` (Pi drops mcp__orion__-prefixed),
 *  - the write goes through the `orion para create-entity` CLI (not an MCP tool).
 *
 * A grader returns { check, passed, detail }.
 */

const CONTROLLED_VOCAB = ['bookmark', 'paper', 'transcript', 'note', 'collection'];

/**
 * @param {string} skillMd - the full SKILL.md text
 * @returns {Array<{check:string,passed:boolean,detail:string}>}
 */
export function gradeSkillContract(skillMd) {
  const checks = [];
  const push = (check, passed, detail) => checks.push({ check, passed, detail });

  const fmMatch = /^---\n([\s\S]*?)\n---/.exec(skillMd);
  push('frontmatter-present', Boolean(fmMatch), fmMatch ? 'ok' : 'no leading --- frontmatter fence');
  const frontmatter = fmMatch ? fmMatch[1] : '';
  const body = fmMatch ? skillMd.slice(fmMatch[0].length) : skillMd;

  // name
  push('name==create-resource', /name:\s*create-resource/.test(frontmatter), 'frontmatter name field');

  // allowed-tools declares only BARE names (no mcp__ prefix). This is the
  // load-bearing dual-engine check — the engine parses allowed-tools; a prefixed
  // mcp__orion__ name silently disappears on Pi (skill-authoring.md bare-name rule).
  const allowedToolsLine = /allowed-tools:\s*(.*)/.exec(frontmatter);
  const allowedTools = allowedToolsLine ? allowedToolsLine[1] : '';
  push(
    'allowed-tools-bare-names',
    allowedTools.length > 0 && !/mcp__/.test(allowedTools),
    allowedTools ? `allowed-tools: ${allowedTools}` : 'no allowed-tools field',
  );

  // controlled vocabulary — every one of the 5 sub-types must be named in the body
  const missingVocab = CONTROLLED_VOCAB.filter((v) => !new RegExp(`\\b${v}\\b`).test(body));
  push(
    'controlled-vocab-complete',
    missingVocab.length === 0,
    missingVocab.length ? `missing sub-types: ${missingVocab.join(', ')}` : `all 5: ${CONTROLLED_VOCAB.join(', ')}`,
  );

  // AI-WITH-YOU propose -> confirm seam
  push(
    'propose-confirm-seam',
    /AI-WITH-YOU/i.test(body) && /\bconfirm\b/i.test(body) && /\bpropose/i.test(body),
    'body must instruct propose-then-confirm (AI-WITH-YOU)',
  );

  // dedup BEFORE create
  push(
    'dedup-before-create',
    /dedup/i.test(body) && (/before crea/i.test(body) || /duplicate/i.test(body)),
    'body must instruct a dedup check before creating',
  );

  // write via the CLI sink, not an MCP tool
  push(
    'writes-via-cli',
    /orion para create-entity/.test(body),
    'body must create via `orion para create-entity`',
  );

  // provenance recorded
  push(
    'records-provenance',
    /provenance/i.test(body) || /sourceUrl/.test(body),
    'body must record sourceUrl provenance',
  );

  return checks;
}
