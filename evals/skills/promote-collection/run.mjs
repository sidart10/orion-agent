#!/usr/bin/env node
/**
 * promote-collection skill eval — re-runnable contract gate (R7 topic spine).
 *
 * The promote skill mints a durable `collection` resource from a tag/topic by
 * reusing `orion para create-entity` (resourceType=collection) — it adds no new
 * CLI verb (the create path + the collection enum are covered offline by R1's
 * tests). This grades the skill's SKILL.md contract (no model, no network):
 *   - mints via create-entity with resourceType=collection
 *   - members referenced BY PATH; explicitly NOT via link-entities
 *   - gathers members from BOTH shapes (folder-entities + light capture files)
 *   - propose -> user accepts; no auto-promote, no silent retag
 *   - records provenance (promoted-from / promoted-at); bare tool names.
 *
 * Usage:  node evals/skills/promote-collection/run.mjs [--json]
 * Exit:   0 = pass, 1 = a check failed, 2 = harness error.
 */
import { fileURLToPath } from 'url';
import { dirname, join, resolve } from 'path';
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'fs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');
const SKILL_MD = join(REPO_ROOT, 'prompts/skills/promote-collection/SKILL.md');
const jsonOut = process.argv.slice(2).includes('--json');

function grade(skillMd) {
  const checks = [];
  const push = (check, passed, detail) => checks.push({ check, passed, detail });

  const fm = /^---\n([\s\S]*?)\n---/.exec(skillMd);
  push('frontmatter-present', Boolean(fm), fm ? 'ok' : 'no --- fence');
  const frontmatter = fm ? fm[1] : '';
  const body = fm ? skillMd.slice(fm[0].length) : skillMd;

  push('name==promote-collection', /name:\s*promote-collection\b/.test(frontmatter), 'frontmatter name');

  const allowed = (/allowed-tools:\s*(.*)/.exec(frontmatter) || [, ''])[1];
  push('allowed-tools-bare-names', allowed.length > 0 && !/mcp__/.test(allowed), `allowed-tools: ${allowed}`);

  push(
    'mints-collection-via-create-entity',
    /orion para create-entity/.test(body) && /resourceType"?\s*:?\s*"?collection/i.test(body),
    'must mint via create-entity with resourceType=collection',
  );
  push(
    'members-by-path',
    /member/i.test(body) && /\bpath\b/i.test(body),
    'members referenced by vault-relative path',
  );
  push(
    'no-link-entities-for-members',
    /not?.*link-entities|never.*link-entities|cannot.*link/i.test(body),
    'must NOT link members via link-entities (unsupported for resource<->resource + light files have no id)',
  );
  push(
    'gathers-both-shapes',
    /list-entities/.test(body) && /(light|capture).*file/i.test(body),
    'gathers folder-entities AND light capture files',
  );
  push(
    'propose-then-accept',
    /\bpropose/i.test(body) && /\baccept/i.test(body) && /(user-initiated|never .*auto-promote|no auto-promote|on the user)/i.test(body),
    'propose -> user accepts; no auto-promote',
  );
  push('provenance', /promoted-from/i.test(body) && /promoted-at/i.test(body), 'records promotion provenance');

  return checks;
}

function main() {
  if (!existsSync(SKILL_MD)) {
    process.stderr.write(`promote-collection eval harness error: SKILL.md not found at ${SKILL_MD}\n`);
    process.exit(2);
  }
  const checks = grade(readFileSync(SKILL_MD, 'utf8'));
  const passed = checks.every((c) => c.passed);

  const reportsDir = join(HERE, 'reports');
  mkdirSync(reportsDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const reportPath = join(reportsDir, `run-${stamp}.jsonl`);
  const summary = { kind: 'summary', pack: 'promote-collection', passed, failedChecks: checks.filter((c) => !c.passed) };
  writeFileSync(reportPath, [{ kind: 'skill-contract', passed, checks }, summary].map((r) => JSON.stringify(r)).join('\n') + '\n');

  if (jsonOut) {
    process.stdout.write(JSON.stringify({ ...summary, reportPath }, null, 2) + '\n');
  } else {
    process.stdout.write('\npromote-collection skill eval\n' + '='.repeat(60) + `\n[${passed ? 'PASS' : 'FAIL'}] SKILL.md contract\n`);
    for (const c of checks) process.stdout.write(`   ${c.passed ? '  ok ' : ' FAIL'}  ${c.check}${c.passed ? '' : ` — ${c.detail}`}\n`);
    process.stdout.write('-'.repeat(60) + `\n${passed ? 'PASS' : 'FAIL'} — contract. Report: ${reportPath}\n`);
  }
  process.exit(passed ? 0 : 1);
}

main();
