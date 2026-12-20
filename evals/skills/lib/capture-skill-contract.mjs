/**
 * Shared contract grader for capture skills (R4 family).
 *
 * Capture skills are thin wrappers over the `orion para capture-resource` sink
 * (R2), whose fetch/normalize/dedup/write behavior is covered offline by
 * tests/unit/sidecar/cli/lib/para-capture-resource.spec.ts. So each capture
 * skill's eval grades its UNIQUE surface — the SKILL.md contract — with no model
 * and no network. This module is the common grader + a thin runner the per-skill
 * packs call.
 */
import { dirname, join, resolve } from 'path';
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'fs';

const CONTROLLED_VOCAB = ['bookmark', 'paper', 'transcript', 'note', 'collection'];

/**
 * Grade the common capture-skill contract.
 * @param {string} skillMd
 * @param {{ name: string, extra?: Array<{check:string, ok:(body:string)=>boolean, detail:string}> }} opts
 * @returns {Array<{check:string,passed:boolean,detail:string}>}
 */
export function gradeCaptureSkillContract(skillMd, { name, extra = [] }) {
  const checks = [];
  const push = (check, passed, detail) => checks.push({ check, passed, detail });

  const fm = /^---\n([\s\S]*?)\n---/.exec(skillMd);
  push('frontmatter-present', Boolean(fm), fm ? 'ok' : 'no --- fence');
  const frontmatter = fm ? fm[1] : '';
  const body = fm ? skillMd.slice(fm[0].length) : skillMd;

  push(`name==${name}`, new RegExp(`name:\\s*${name}\\b`).test(frontmatter), 'frontmatter name');

  const allowed = (/allowed-tools:\s*(.*)/.exec(frontmatter) || [, ''])[1];
  push('allowed-tools-bare-names', allowed.length > 0 && !/mcp__/.test(allowed), `allowed-tools: ${allowed}`);

  push('captures-via-sink', /orion para capture-resource/.test(body), 'must capture via the sink CLI');

  push(
    'forbids-claude-only-fetch',
    /WebFetch/.test(body) && /(never|not|don't|do \*\*not\*\*).{0,40}WebFetch|WebFetch.{0,40}Claude-only/i.test(body),
    'must instruct NOT to use WebFetch/exa/firecrawl',
  );

  const missing = CONTROLLED_VOCAB.filter((v) => !new RegExp(`\\b${v}\\b`).test(body));
  push('controlled-vocab-present', missing.length === 0, missing.length ? `missing: ${missing.join(', ')}` : 'all 5 named');

  push(
    'propose-confirm-seam',
    /AI-WITH-YOU/i.test(body) && /\bconfirm\b/i.test(body) && /\bpropose/i.test(body),
    'AI-WITH-YOU propose->confirm seam',
  );

  push('trusts-sink-dedup', /dedup/i.test(body) && /deduped/i.test(body), 'must trust the sink dedup result');

  push('records-provenance', /provenance/i.test(body) || /source_url/.test(body), 'provenance surfaced');

  for (const e of extra) {
    push(e.check, Boolean(e.ok(body)), e.detail);
  }
  return checks;
}

/**
 * Thin runner used by each capture-skill eval pack.
 * @param {{ here: string, skillPath: string, packId: string, name: string, extra?: any[] }} cfg
 *   here     = the pack dir (import.meta.url's dirname)
 *   skillPath= absolute path to the SKILL.md
 */
export function runCaptureContractEval({ here, skillPath, packId, name, extra = [] }) {
  const jsonOut = process.argv.slice(2).includes('--json');
  if (!existsSync(skillPath)) {
    process.stderr.write(`${packId} eval harness error: SKILL.md not found at ${skillPath}\n`);
    process.exit(2);
  }
  const checks = gradeCaptureSkillContract(readFileSync(skillPath, 'utf8'), { name, extra });
  const passed = checks.every((c) => c.passed);

  const reportsDir = join(here, 'reports');
  mkdirSync(reportsDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const reportPath = join(reportsDir, `run-${stamp}.jsonl`);
  const summary = { kind: 'summary', pack: packId, passed, failedChecks: checks.filter((c) => !c.passed) };
  writeFileSync(reportPath, [{ kind: 'skill-contract', passed, checks }, summary].map((r) => JSON.stringify(r)).join('\n') + '\n');

  if (jsonOut) {
    process.stdout.write(JSON.stringify({ ...summary, reportPath }, null, 2) + '\n');
  } else {
    process.stdout.write(`\n${packId} skill eval\n` + '='.repeat(60) + `\n[${passed ? 'PASS' : 'FAIL'}] SKILL.md contract\n`);
    for (const c of checks) process.stdout.write(`   ${c.passed ? '  ok ' : ' FAIL'}  ${c.check}${c.passed ? '' : ` — ${c.detail}`}\n`);
    process.stdout.write('-'.repeat(60) + `\n${passed ? 'PASS' : 'FAIL'} — contract. Report: ${reportPath}\n`);
  }
  process.exit(passed ? 0 : 1);
}

export { resolve, dirname };
