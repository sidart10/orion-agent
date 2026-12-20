#!/usr/bin/env node
/**
 * distill-resource skill eval — re-runnable contract gate.
 *
 * The distill skill over `orion para distill-resource`. The verb's merge/idempotency
 * is covered offline by tests/unit/sidecar/cli/lib/para-distill-resource.spec.ts.
 * This grades the skill's SKILL.md contract (no model, no network):
 *   - writes via the distill-resource verb
 *   - MINIMUM-AI: propose candidates; user accepts/edits/IGNORES; no silent write
 *   - reads the content (distill the body, not the title)
 *   - idempotent re-distill; tags merged; bare tool names.
 *
 * Usage:  node evals/skills/distill-resource/run.mjs [--json]
 * Exit:   0 = pass, 1 = a check failed, 2 = harness error.
 */
import { fileURLToPath } from 'url';
import { dirname, join, resolve } from 'path';
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'fs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');
const SKILL_MD = join(REPO_ROOT, 'prompts/skills/distill-resource/SKILL.md');
const jsonOut = process.argv.slice(2).includes('--json');

function grade(skillMd) {
  const checks = [];
  const push = (check, passed, detail) => checks.push({ check, passed, detail });

  const fm = /^---\n([\s\S]*?)\n---/.exec(skillMd);
  push('frontmatter-present', Boolean(fm), fm ? 'ok' : 'no --- fence');
  const frontmatter = fm ? fm[1] : '';
  const body = fm ? skillMd.slice(fm[0].length) : skillMd;

  push('name==distill-resource', /name:\s*distill-resource\b/.test(frontmatter), 'frontmatter name');

  const allowed = (/allowed-tools:\s*(.*)/.exec(frontmatter) || [, ''])[1];
  push('allowed-tools-bare-names', allowed.length > 0 && !/mcp__/.test(allowed), `allowed-tools: ${allowed}`);

  push('writes-via-distill-verb', /orion para distill-resource/.test(body), 'must write via the distill-resource verb');

  push(
    'minimum-ai-propose-accept-edit-ignore',
    /\bpropose/i.test(body) && /\baccept/i.test(body) && /\bedit/i.test(body) && /\bignore/i.test(body),
    'MINIMUM-AI: propose candidates; user accepts/edits/ignores',
  );
  push(
    'no-silent-write',
    /write(s)? nothing|only after|never .*silent|not .*silent/i.test(body),
    'must not write the distillation without acceptance',
  );
  push('reads-content', /read the (resource|content|body)/i.test(body) || /distill the (actual )?content/i.test(body), 'must distill the content, not the title');
  push('idempotent', /idempotent/i.test(body) && /replace/i.test(body), 'idempotent re-distill (replace, not stack)');
  push('merges-tags', /merge/i.test(body) && /tag/i.test(body), 'tags merged with existing');

  return checks;
}

function main() {
  if (!existsSync(SKILL_MD)) {
    process.stderr.write(`distill-resource eval harness error: SKILL.md not found at ${SKILL_MD}\n`);
    process.exit(2);
  }
  const checks = grade(readFileSync(SKILL_MD, 'utf8'));
  const passed = checks.every((c) => c.passed);

  const reportsDir = join(HERE, 'reports');
  mkdirSync(reportsDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const reportPath = join(reportsDir, `run-${stamp}.jsonl`);
  const summary = { kind: 'summary', pack: 'distill-resource', passed, failedChecks: checks.filter((c) => !c.passed) };
  writeFileSync(reportPath, [{ kind: 'skill-contract', passed, checks }, summary].map((r) => JSON.stringify(r)).join('\n') + '\n');

  if (jsonOut) {
    process.stdout.write(JSON.stringify({ ...summary, reportPath }, null, 2) + '\n');
  } else {
    process.stdout.write('\ndistill-resource skill eval\n' + '='.repeat(60) + `\n[${passed ? 'PASS' : 'FAIL'}] SKILL.md contract\n`);
    for (const c of checks) process.stdout.write(`   ${c.passed ? '  ok ' : ' FAIL'}  ${c.check}${c.passed ? '' : ` — ${c.detail}`}\n`);
    process.stdout.write('-'.repeat(60) + `\n${passed ? 'PASS' : 'FAIL'} — contract. Report: ${reportPath}\n`);
  }
  process.exit(passed ? 0 : 1);
}

main();
