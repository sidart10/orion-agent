#!/usr/bin/env node
/**
 * capture-url skill eval — re-runnable contract gate.
 *
 * capture-url is a thin skill over the `orion para capture-resource` sink (R2).
 * The sink's fetch/normalize/dedup/write behavior is covered offline by
 * tests/unit/sidecar/cli/lib/para-capture-resource.spec.ts. This eval grades the
 * skill's UNIQUE surface — its SKILL.md contract — deterministically, no model
 * and no network:
 *   - captures via the sink (orion para capture-resource), NOT WebFetch/exa/firecrawl
 *   - controlled type vocabulary
 *   - AI-WITH-YOU propose -> confirm seam
 *   - trusts the sink's dedup
 *   - dual-engine bare tool names in allowed-tools
 *   - provenance surfaced
 *
 * Usage:  node evals/skills/capture-url/run.mjs [--json]
 * Exit:   0 = pass, 1 = a check failed, 2 = harness error.
 */
import { fileURLToPath } from 'url';
import { dirname, join, resolve } from 'path';
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'fs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');
const SKILL_MD = join(REPO_ROOT, 'prompts/skills/capture-url/SKILL.md');
const jsonOut = process.argv.slice(2).includes('--json');

const CONTROLLED_VOCAB = ['bookmark', 'paper', 'transcript', 'note', 'collection'];

function gradeContract(skillMd) {
  const checks = [];
  const push = (check, passed, detail) => checks.push({ check, passed, detail });

  const fm = /^---\n([\s\S]*?)\n---/.exec(skillMd);
  push('frontmatter-present', Boolean(fm), fm ? 'ok' : 'no --- fence');
  const frontmatter = fm ? fm[1] : '';
  const body = fm ? skillMd.slice(fm[0].length) : skillMd;

  push('name==capture-url', /name:\s*capture-url/.test(frontmatter), 'frontmatter name');

  const allowed = (/allowed-tools:\s*(.*)/.exec(frontmatter) || [, ''])[1];
  push('allowed-tools-bare-names', allowed.length > 0 && !/mcp__/.test(allowed), `allowed-tools: ${allowed}`);

  push('captures-via-sink', /orion para capture-resource/.test(body), 'must capture via the sink CLI');

  // Must explicitly forbid the Claude-only fetch paths (dual-engine parity).
  push(
    'forbids-claude-only-fetch',
    /WebFetch/.test(body) && /(never|not|don't|do \*\*not\*\*).{0,40}WebFetch|WebFetch.{0,40}Claude-only/i.test(body),
    'must instruct NOT to use WebFetch/exa/firecrawl',
  );

  const missing = CONTROLLED_VOCAB.filter((v) => !new RegExp(`\\b${v}\\b`).test(body));
  push('controlled-vocab-complete', missing.length === 0, missing.length ? `missing: ${missing.join(', ')}` : 'all 5');

  push(
    'propose-confirm-seam',
    /AI-WITH-YOU/i.test(body) && /\bconfirm\b/i.test(body) && /\bpropose/i.test(body),
    'AI-WITH-YOU propose->confirm seam',
  );

  push('trusts-sink-dedup', /dedup/i.test(body) && /deduped/i.test(body), 'must trust the sink dedup result');

  push('records-provenance', /provenance/i.test(body) || /source_url/.test(body), 'provenance surfaced');

  return checks;
}

function main() {
  if (!existsSync(SKILL_MD)) {
    process.stderr.write(`capture-url eval harness error: SKILL.md not found at ${SKILL_MD}\n`);
    process.exit(2);
  }
  const checks = gradeContract(readFileSync(SKILL_MD, 'utf8'));
  const passed = checks.every((c) => c.passed);

  const reportsDir = join(HERE, 'reports');
  mkdirSync(reportsDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const reportPath = join(reportsDir, `run-${stamp}.jsonl`);
  const summary = { kind: 'summary', pack: 'capture-url', passed, failedChecks: checks.filter((c) => !c.passed) };
  writeFileSync(reportPath, [{ kind: 'skill-contract', passed, checks }, summary].map((r) => JSON.stringify(r)).join('\n') + '\n');

  if (jsonOut) {
    process.stdout.write(JSON.stringify({ ...summary, reportPath }, null, 2) + '\n');
  } else {
    process.stdout.write('\ncapture-url skill eval\n' + '='.repeat(60) + '\n[' + (passed ? 'PASS' : 'FAIL') + '] SKILL.md contract\n');
    for (const c of checks) process.stdout.write(`   ${c.passed ? '  ok ' : ' FAIL'}  ${c.check}${c.passed ? '' : ` — ${c.detail}`}\n`);
    process.stdout.write('-'.repeat(60) + `\n${passed ? 'PASS' : 'FAIL'} — contract. Report: ${reportPath}\n`);
  }
  process.exit(passed ? 0 : 1);
}

main();
