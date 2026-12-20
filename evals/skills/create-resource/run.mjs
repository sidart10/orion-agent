#!/usr/bin/env node
/**
 * create-resource skill eval — re-runnable regression gate.
 *
 * Runs the REAL `orion para create-entity` CLI (the exact primitive the
 * create-resource skill shells out to) against an ISOLATED temp vault + temp
 * SQLite DB, for the 5 decision cases (Phase 8 handoff §4). Grades:
 *   1. write-path: each case lands a correctly-TYPED para_resources row
 *      (type/tags/source_url) + _meta.yaml frontmatter (type stays `resource`,
 *      sub-type -> resource_type). Locks the R1 wiring (DESIGN §1d-5).
 *   2. dedup (case 5): a same-source_url duplicate is detectable + the CLI
 *      refuses a same-slug re-create (no silent overwrite).
 *   3. skill-contract: SKILL.md declares the controlled vocab, the AI-WITH-YOU
 *      propose->confirm seam, dedup-before-create, bare tool names, CLI write.
 *
 * Isolation (release-gates Gate 0): temp app-data dir, isolated fixture vault,
 * explicit profile DB path, NO dependency on the developer's real vault.
 *
 * Usage:  node evals/skills/create-resource/run.mjs [--json] [--keep]
 * Exit:   0 = all checks pass, 1 = a check failed, 2 = harness error.
 */

import { fileURLToPath } from 'url';
import { dirname, join, resolve } from 'path';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { spawnSync } from 'child_process';
import { createRequire } from 'module';

import { gradeCreatedRow, gradeDuplicate, parseFlatYaml } from './graders/write-path.mjs';
import { gradeSkillContract } from './graders/skill-contract.mjs';

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite');

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');
const ORION_CLI = join(REPO_ROOT, 'src-tauri/sidecar/cli/orion-cli.mjs');
const SKILL_MD = join(REPO_ROOT, 'prompts/skills/create-resource/SKILL.md');
const CASES_PATH = join(HERE, 'fixtures/cases.json');

const argv = process.argv.slice(2);
const jsonOut = argv.includes('--json');
const keepTemp = argv.includes('--keep');

// Exact para_resources schema (mirrors the live DB; widened cols at the tail).
const CREATE_PARA_RESOURCES = `
CREATE TABLE para_resources (
  id text PRIMARY KEY NOT NULL,
  name text NOT NULL,
  status text NOT NULL,
  category text,
  path text NOT NULL,
  metadata text,
  created_at text NOT NULL,
  updated_at text NOT NULL,
  file_mtime integer,
  synced_at text,
  description TEXT,
  tags TEXT,
  type TEXT,
  source_url TEXT
)`;

function metadataFor(proposal) {
  // name is passed via --name; everything else goes in --metadata
  const { name, ...rest } = proposal;
  const meta = {};
  for (const [k, v] of Object.entries(rest)) {
    if (v !== undefined && v !== null && v !== '') meta[k] = v;
  }
  return meta;
}

function runCli({ name, metadata, env }) {
  const args = [
    ORION_CLI,
    'para',
    'create-entity',
    '--type',
    'resource',
    '--name',
    name,
    '--metadata',
    JSON.stringify(metadata),
    '--json',
  ];
  const res = spawnSync(process.execPath, args, { env, encoding: 'utf8' });
  let parsed = null;
  if (res.status === 0 && res.stdout) {
    try {
      parsed = JSON.parse(res.stdout.trim());
    } catch {
      /* leave parsed null; grader reports it */
    }
  }
  return { status: res.status, stdout: res.stdout || '', stderr: res.stderr || '', parsed };
}

function main() {
  if (!existsSync(ORION_CLI)) {
    fail(`orion CLI not found at ${ORION_CLI}`, 2);
  }
  if (!existsSync(SKILL_MD)) {
    fail(`create-resource SKILL.md not found at ${SKILL_MD}`, 2);
  }

  const { cases } = JSON.parse(readFileSync(CASES_PATH, 'utf8'));
  const skillMd = readFileSync(SKILL_MD, 'utf8');

  const tmpBase = mkdtempSync(join(tmpdir(), 'orion-eval-create-resource-'));
  const vaultRoot = join(tmpBase, 'vault');
  const appDataDir = join(tmpBase, 'app-data');
  const dbPath = join(tmpBase, 'profile.db');
  const configPath = join(tmpBase, 'cli-config.json');
  mkdirSync(vaultRoot, { recursive: true });
  mkdirSync(appDataDir, { recursive: true });

  // Build the isolated DB with just the para_resources table.
  const setupDb = new DatabaseSync(dbPath);
  setupDb.exec(CREATE_PARA_RESOURCES);
  setupDb.close();

  // CLI runtime config (what handler.mjs writes at query start).
  writeFileSync(
    configPath,
    JSON.stringify({
      dbPath,
      vaultRoot,
      firebaseUid: 'eval-fixture-uid',
      appDataDir,
      toolsDir: join(REPO_ROOT, 'tools'),
      sidecarDir: join(REPO_ROOT, 'src-tauri/sidecar'),
    }),
  );
  const env = { ...process.env, ORION_CLI_CONFIG: configPath };

  const query = new DatabaseSync(dbPath, { readOnly: false });
  const transcript = [];
  let allPassed = true;

  try {
    for (const c of cases) {
      const caseChecks = [];

      // Pre-existing setup (case 5).
      if (c.setup) {
        const setupRes = runCli({ name: c.setup.name, metadata: metadataFor(c.setup), env });
        caseChecks.push({
          check: 'setup-create-succeeds',
          passed: setupRes.status === 0,
          detail: setupRes.status === 0 ? 'ok' : `exit ${setupRes.status}: ${setupRes.stderr.trim()}`,
        });
      }

      if (c.expect.created === false) {
        // Dedup case: the skill SKIPS. Verify the duplicate is detectable by
        // source_url and the CLI refuses a same-slug re-create.
        const dupRow = query
          .prepare('SELECT COUNT(*) AS n FROM para_resources WHERE source_url = ?')
          .get(c.input.url);
        const second = runCli({ name: c.setup.name, metadata: metadataFor(c.setup), env });
        const rejected = second.status !== 0 && /already exists/i.test(second.stdout + second.stderr);
        caseChecks.push(
          ...gradeDuplicate({
            duplicateCount: dupRow.n,
            cliRejectedSameSlug: rejected,
            expect: c.expect,
          }),
        );
      } else {
        // Create cases (1-4): run the CLI, grade the typed row + frontmatter.
        const res = runCli({ name: c.skillProposal.name, metadata: metadataFor(c.skillProposal), env });
        if (res.status !== 0 || !res.parsed) {
          caseChecks.push({
            check: 'cli-create-succeeds',
            passed: false,
            detail: `exit ${res.status}: ${(res.stderr || res.stdout).trim()}`,
          });
        } else {
          const row = query
            .prepare('SELECT * FROM para_resources WHERE id = ?')
            .get(res.parsed.id);
          const metaPath = join(res.parsed.path, '_meta.yaml');
          const frontmatter = existsSync(metaPath) ? parseFlatYaml(readFileSync(metaPath, 'utf8')) : {};
          caseChecks.push(
            { check: 'cli-create-succeeds', passed: true, detail: `slug=${res.parsed.slug}` },
            { check: 'meta-yaml-written', passed: existsSync(metaPath), detail: metaPath },
            ...gradeCreatedRow({ row, frontmatter, expect: c.expect }),
          );
        }
      }

      const casePassed = caseChecks.every((x) => x.passed);
      allPassed = allPassed && casePassed;
      transcript.push({ kind: 'case', id: c.id, name: c.name, decision: c.decision, passed: casePassed, checks: caseChecks });
    }

    // Static skill contract.
    const contractChecks = gradeSkillContract(skillMd);
    const contractPassed = contractChecks.every((x) => x.passed);
    allPassed = allPassed && contractPassed;
    transcript.push({ kind: 'skill-contract', passed: contractPassed, checks: contractChecks });
  } finally {
    query.close();
  }

  // Write the JSONL transcript artifact.
  const reportsDir = join(HERE, 'reports');
  mkdirSync(reportsDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const reportPath = join(reportsDir, `run-${stamp}.jsonl`);
  const summary = {
    kind: 'summary',
    pack: 'create-resource',
    passed: allPassed,
    cases: transcript.filter((t) => t.kind === 'case').length,
    failedChecks: transcript.flatMap((t) => t.checks.filter((c) => !c.passed).map((c) => ({ scope: t.id || t.kind, check: c.check, detail: c.detail }))),
    fixtureVault: vaultRoot,
    reportPath,
  };
  writeFileSync(reportPath, transcript.concat(summary).map((r) => JSON.stringify(r)).join('\n') + '\n');

  if (!keepTemp) {
    try { rmSync(tmpBase, { recursive: true, force: true }); } catch { /* best-effort */ }
  }

  if (jsonOut) {
    process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
  } else {
    renderHuman(transcript, summary);
  }
  process.exit(allPassed ? 0 : 1);
}

function renderHuman(transcript, summary) {
  const ok = (b) => (b ? 'PASS' : 'FAIL');
  process.stdout.write('\ncreate-resource skill eval\n');
  process.stdout.write('='.repeat(60) + '\n');
  for (const entry of transcript) {
    const title = entry.kind === 'case' ? `${entry.id} — ${entry.name}` : 'SKILL.md contract';
    process.stdout.write(`\n[${ok(entry.passed)}] ${title}\n`);
    for (const c of entry.checks) {
      process.stdout.write(`   ${c.passed ? '  ok ' : ' FAIL'}  ${c.check}${c.passed ? '' : ` — ${c.detail}`}\n`);
    }
  }
  process.stdout.write('\n' + '-'.repeat(60) + '\n');
  process.stdout.write(`${summary.passed ? 'PASS' : 'FAIL'} — ${summary.cases} cases + skill contract. Report: ${summary.reportPath}\n`);
  if (!summary.passed) {
    process.stdout.write(`Failed checks: ${summary.failedChecks.length}\n`);
  }
}

function fail(message, code) {
  process.stderr.write(`create-resource eval harness error: ${message}\n`);
  process.exit(code);
}

main();
