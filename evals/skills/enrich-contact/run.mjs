#!/usr/bin/env node
/**
 * enrich-contact skill eval — deterministic contract gate.
 *
 * Usage: node evals/skills/enrich-contact/run.mjs [--json]
 */
import { fileURLToPath } from 'url';
import { dirname, join, resolve } from 'path';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');
const SKILL_MD = join(REPO_ROOT, 'prompts/skills/enrich-contact/SKILL.md');
const jsonOut = process.argv.slice(2).includes('--json');

function grade(skillMd) {
  const checks = [];
  const push = (check, passed, detail) => checks.push({ check, passed, detail });

  const fm = /^---\n([\s\S]*?)\n---/.exec(skillMd);
  push('frontmatter-present', Boolean(fm), fm ? 'ok' : 'no frontmatter fence');
  const frontmatter = fm ? fm[1] : '';
  const body = fm ? skillMd.slice(fm[0].length) : skillMd;

  push('name==enrich-contact', /name:\s*enrich-contact\b/.test(frontmatter), 'frontmatter name');
  const allowed = (/allowed-tools:\s*(.*)/.exec(frontmatter) || [, ''])[1];
  push('allowed-tools-bare-names', allowed.length > 0 && !/mcp__/.test(allowed), `allowed-tools: ${allowed}`);
  push('seven-step-protocol', /Seven-step protocol/i.test(body) && /Step 7/i.test(body), 'must define all steps');
  push('local-first-delta', /Delta, not rehash/i.test(body) && /knowledge_search/i.test(body), 'must search local state first');
  push('texture-sections', /What They Believe/i.test(body) && /What They're Building/i.test(body) && /Open Threads/i.test(body), 'texture sections');
  push('source-citations', /\[Source:/.test(body) && /conflict/i.test(body), 'source discipline');
  push('ai-with-you-staging', /AI-WITH-YOU/i.test(body) && /Stage the diff/i.test(body) && /Never silently/i.test(body), 'staged accept seam');
  push('writes-via-capture-contact', /orion para capture-contact/.test(body), 'canonical contact sink');
  push('reindex-after-write', /\breindex\b/.test(body) && /searchable/i.test(body), 'must reindex after write');
  push('back-links', /bidirectional/i.test(body) && /back-link/i.test(body), 'back-link rule');

  return checks;
}

function main() {
  if (!existsSync(SKILL_MD)) {
    process.stderr.write(`enrich-contact eval harness error: SKILL.md not found at ${SKILL_MD}\n`);
    process.exit(2);
  }
  const checks = grade(readFileSync(SKILL_MD, 'utf8'));
  const passed = checks.every((c) => c.passed);

  const reportsDir = join(HERE, 'reports');
  mkdirSync(reportsDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const reportPath = join(reportsDir, `run-${stamp}.jsonl`);
  const summary = { kind: 'summary', pack: 'enrich-contact', passed, failedChecks: checks.filter((c) => !c.passed) };
  writeFileSync(reportPath, [{ kind: 'skill-contract', passed, checks }, summary].map((r) => JSON.stringify(r)).join('\n') + '\n');

  if (jsonOut) {
    process.stdout.write(JSON.stringify({ ...summary, reportPath }, null, 2) + '\n');
  } else {
    process.stdout.write('\nenrich-contact skill eval\n' + '='.repeat(60) + `\n[${passed ? 'PASS' : 'FAIL'}] SKILL.md contract\n`);
    for (const c of checks) process.stdout.write(`   ${c.passed ? '  ok ' : ' FAIL'}  ${c.check}${c.passed ? '' : ` — ${c.detail}`}\n`);
    process.stdout.write('-'.repeat(60) + `\n${passed ? 'PASS' : 'FAIL'} — contract. Report: ${reportPath}\n`);
  }
  process.exit(passed ? 0 : 1);
}

main();
