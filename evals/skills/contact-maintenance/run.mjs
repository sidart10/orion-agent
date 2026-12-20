#!/usr/bin/env node
/**
 * contact-maintenance skill eval — re-runnable contract gate.
 *
 * The maintain loop over `orion para {list-contacts, capture-contact}`. The CLI
 * behavior (list + the merge/no-duplicate upsert) is covered offline by
 * tests/unit/sidecar/cli/lib/para-db-contacts.spec.ts. This grades the skill's
 * SKILL.md contract deterministically (no model, no network):
 *   - dedups via list-contacts; updates via capture-contact (merge)
 *   - resolves to the card's CANONICAL name (the slug-key gotcha)
 *   - AI-WITH-YOU propose-merge seam; never silently mutates a card
 *   - no-match => new contact (not a silent write); provenance; bare tool names.
 *
 * Usage:  node evals/skills/contact-maintenance/run.mjs [--json]
 * Exit:   0 = pass, 1 = a check failed, 2 = harness error.
 */
import { fileURLToPath } from 'url';
import { dirname, join, resolve } from 'path';
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'fs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');
const SKILL_MD = join(REPO_ROOT, 'prompts/skills/contact-maintenance/SKILL.md');
const jsonOut = process.argv.slice(2).includes('--json');

function grade(skillMd) {
  const checks = [];
  const push = (check, passed, detail) => checks.push({ check, passed, detail });

  const fm = /^---\n([\s\S]*?)\n---/.exec(skillMd);
  push('frontmatter-present', Boolean(fm), fm ? 'ok' : 'no --- fence');
  const frontmatter = fm ? fm[1] : '';
  const body = fm ? skillMd.slice(fm[0].length) : skillMd;

  push('name==contact-maintenance', /name:\s*contact-maintenance\b/.test(frontmatter), 'frontmatter name');

  const allowed = (/allowed-tools:\s*(.*)/.exec(frontmatter) || [, ''])[1];
  push('allowed-tools-bare-names', allowed.length > 0 && !/mcp__/.test(allowed), `allowed-tools: ${allowed}`);

  push('dedups-via-list-contacts', /orion para list-contacts/.test(body), 'must dedup via list-contacts');
  push('updates-via-capture-contact', /orion para capture-contact/.test(body), 'must update via capture-contact');
  push('merges-not-replaces', /\bmerge/i.test(body) && /preserve/i.test(body), 'must merge (preserve existing fields)');
  push('canonical-name-match', /canonical/i.test(body), 'must resolve to the card canonical name (slug-key gotcha)');

  push(
    'propose-merge-seam',
    /AI-WITH-YOU/i.test(body) && /\bpropose/i.test(body) && /\b(confirm|accept)/i.test(body),
    'AI-WITH-YOU propose->confirm seam',
  );
  push(
    'no-silent-mutation',
    /never silently|not silently|don't silently/i.test(body),
    'must forbid silent card mutation',
  );
  push('no-match-handled', /no match/i.test(body), 'must handle the no-match (new contact) case');
  push('records-provenance', /provenance/i.test(body), 'provenance surfaced');

  return checks;
}

function main() {
  if (!existsSync(SKILL_MD)) {
    process.stderr.write(`contact-maintenance eval harness error: SKILL.md not found at ${SKILL_MD}\n`);
    process.exit(2);
  }
  const checks = grade(readFileSync(SKILL_MD, 'utf8'));
  const passed = checks.every((c) => c.passed);

  const reportsDir = join(HERE, 'reports');
  mkdirSync(reportsDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const reportPath = join(reportsDir, `run-${stamp}.jsonl`);
  const summary = { kind: 'summary', pack: 'contact-maintenance', passed, failedChecks: checks.filter((c) => !c.passed) };
  writeFileSync(reportPath, [{ kind: 'skill-contract', passed, checks }, summary].map((r) => JSON.stringify(r)).join('\n') + '\n');

  if (jsonOut) {
    process.stdout.write(JSON.stringify({ ...summary, reportPath }, null, 2) + '\n');
  } else {
    process.stdout.write('\ncontact-maintenance skill eval\n' + '='.repeat(60) + `\n[${passed ? 'PASS' : 'FAIL'}] SKILL.md contract\n`);
    for (const c of checks) process.stdout.write(`   ${c.passed ? '  ok ' : ' FAIL'}  ${c.check}${c.passed ? '' : ` — ${c.detail}`}\n`);
    process.stdout.write('-'.repeat(60) + `\n${passed ? 'PASS' : 'FAIL'} — contract. Report: ${reportPath}\n`);
  }
  process.exit(passed ? 0 : 1);
}

main();
