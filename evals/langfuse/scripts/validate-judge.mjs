#!/usr/bin/env node
/**
 * Judge Validator — validates LLM judge accuracy against human labels.
 *
 * Splits human-labeled data into train/dev/test, runs the judge on dev,
 * computes TPR/TNR, iterates if needed, then measures on held-out test set.
 * Applies Rogan-Gladen correction for unbiased production prevalence estimates.
 *
 * Usage:
 *   node scripts/validate-judge.mjs --judge identity-character
 *   node scripts/validate-judge.mjs --all
 *   node scripts/validate-judge.mjs --judge identity-character --dry-run
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { config as dotenvConfig } from 'dotenv';

const __scriptDir = dirname(fileURLToPath(import.meta.url));
const __evalDir = join(__scriptDir, '..');
dotenvConfig({ path: join(__evalDir, '.env') });

const LABELS_DIR = join(__evalDir, 'data', 'labels');
const VALIDATION_DIR = join(__evalDir, 'data', 'validation');
const JUDGES_DIR = join(__evalDir, 'judges');

// ── Data splitting ──

/**
 * Stratified split: preserves class distribution across splits.
 * @param {Array} labels - Array of label objects with humanVerdict
 * @param {{ train: number, dev: number, test: number }} ratios
 * @returns {{ train: Array, dev: Array, test: Array }}
 */
function stratifiedSplit(labels, ratios = { train: 0.15, dev: 0.45, test: 0.40 }) {
  // Group by verdict (for binary: Pass/Fail; for multi: each category)
  const groups = {};
  for (const label of labels) {
    const key = label.humanVerdict;
    if (!groups[key]) groups[key] = [];
    groups[key].push(label);
  }

  // Shuffle each group
  for (const arr of Object.values(groups)) {
    shuffle(arr);
  }

  const train = [], dev = [], test = [];

  for (const [, group] of Object.entries(groups)) {
    const n = group.length;
    const nTrain = Math.max(1, Math.round(n * ratios.train));
    const nTest = Math.max(1, Math.round(n * ratios.test));
    const nDev = n - nTrain - nTest;

    train.push(...group.slice(0, nTrain));
    dev.push(...group.slice(nTrain, nTrain + nDev));
    test.push(...group.slice(nTrain + nDev));
  }

  shuffle(train);
  shuffle(dev);
  shuffle(test);

  return { train, dev, test };
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
}

// ── Confusion matrix ──

/**
 * Build confusion matrix for binary judges.
 * @param {Array<{human: string, judge: string}>} pairs
 * @returns {{ tp: number, fp: number, fn: number, tn: number }}
 */
function binaryConfusion(pairs) {
  let tp = 0, fp = 0, fn = 0, tn = 0;
  for (const { human, judge } of pairs) {
    const hPass = human.toLowerCase() === 'pass';
    const jPass = judge.toLowerCase() === 'pass';
    if (hPass && jPass) tp++;
    else if (!hPass && jPass) fp++;
    else if (hPass && !jPass) fn++;
    else tn++;
  }
  return { tp, fp, fn, tn };
}

/**
 * Compute metrics from confusion matrix.
 */
function computeMetrics(cm) {
  const { tp, fp, fn, tn } = cm;
  const tpr = (tp + fn) > 0 ? tp / (tp + fn) : 1;
  const tnr = (tn + fp) > 0 ? tn / (tn + fp) : 1;
  const accuracy = (tp + tn + fp + fn) > 0 ? (tp + tn) / (tp + tn + fp + fn) : 0;
  const fpr = (fp + tn) > 0 ? fp / (fp + tn) : 0;
  const fnr = (tp + fn) > 0 ? fn / (tp + fn) : 0;
  return { tpr, tnr, accuracy, fpr, fnr };
}

/**
 * Compute multi-class accuracy (exact match).
 */
function multiClassAccuracy(pairs) {
  if (pairs.length === 0) return 0;
  const correct = pairs.filter(p => p.human.toLowerCase() === p.judge.toLowerCase()).length;
  return correct / pairs.length;
}

/**
 * Multi-class confusion matrix (per-class metrics).
 */
function multiClassConfusion(pairs, classes) {
  const perClass = {};
  for (const cls of classes) {
    const clsPairs = pairs.map(p => ({
      human: p.human.toLowerCase() === cls ? 'pass' : 'fail',
      judge: p.judge.toLowerCase() === cls ? 'pass' : 'fail',
    }));
    perClass[cls] = { ...binaryConfusion(clsPairs), ...computeMetrics(binaryConfusion(clsPairs)) };
  }
  return perClass;
}

// ── Bootstrap CI ──

function bootstrapCI(humanLabels, judgeVerdicts, metricFn, nBoot = 1000) {
  const estimates = [];
  const n = humanLabels.length;
  for (let i = 0; i < nBoot; i++) {
    const indices = Array.from({ length: n }, () => Math.floor(Math.random() * n));
    const sampledH = indices.map(j => humanLabels[j]);
    const sampledJ = indices.map(j => judgeVerdicts[j]);
    estimates.push(metricFn(sampledH, sampledJ));
  }
  estimates.sort((a, b) => a - b);
  return {
    lower: estimates[Math.floor(nBoot * 0.025)],
    upper: estimates[Math.floor(nBoot * 0.975)],
  };
}

// ── Judge calling ──

async function callJudgeOnTrace(judgePrompt, traceId, langfuseClient, apiKey, model) {
  // Fetch trace
  const trace = await langfuseClient.fetchTrace(traceId);
  const input = typeof trace.input === 'string' ? trace.input : JSON.stringify(trace.input, null, 2);
  let output = typeof trace.output === 'string' ? trace.output : JSON.stringify(trace.output, null, 2);

  // Truncate
  const MAX_INPUT = 8000;
  const MAX_OUTPUT = 16000;
  const truncInput = input && input.length > MAX_INPUT ? input.slice(0, MAX_INPUT) + '\n[...truncated]' : input;
  const truncOutput = output && output.length > MAX_OUTPUT ? output.slice(0, MAX_OUTPUT) + '\n[...truncated]' : output;

  const filledPrompt = judgePrompt
    .replace('{{input}}', truncInput || '(no input)')
    .replace('{{output}}', truncOutput || '(no output)');

  // Call Anthropic
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: model || 'claude-sonnet-4-6-20250514',
      max_tokens: 1024,
      messages: [{ role: 'user', content: filledPrompt }],
    }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Anthropic API ${res.status}: ${body.slice(0, 200)}`);
  }

  const data = await res.json();
  const text = data.content?.find(b => b.type === 'text')?.text || '';

  // Extract verdict
  const fenced = text.match(/```(?:json)?\s*\n?([\s\S]*?)```/);
  let json;
  if (fenced) {
    try { json = JSON.parse(fenced[1].trim()); } catch { /* fall through */ }
  }
  if (!json) {
    const raw = text.match(/\{[\s\S]*?"result"\s*:\s*"[^"]*"[\s\S]*?\}/);
    if (raw) try { json = JSON.parse(raw[0]); } catch { /* fall through */ }
  }

  return json?.result || null;
}

/**
 * Parse judge .md file to extract the evaluator prompt.
 */
function loadJudgePrompt(judgeName) {
  const filePath = join(JUDGES_DIR, `${judgeName}.md`);
  if (!existsSync(filePath)) throw new Error(`Judge file not found: ${filePath}`);
  const content = readFileSync(filePath, 'utf-8');
  const match = content.match(/## Evaluator Prompt[\s\S]*?```\n?([\s\S]*?)```/);
  if (!match) throw new Error(`Could not parse evaluator prompt from ${filePath}`);
  return match[1].trim();
}

/**
 * Determine if judge is binary (pass/fail).
 */
function isJudgeBinary(judgeName) {
  const filePath = join(JUDGES_DIR, `${judgeName}.md`);
  const content = readFileSync(filePath, 'utf-8');
  const match = content.match(/\*\*Data type:\*\*\s*CATEGORICAL\s*\(([^)]+)\)/);
  if (!match) return true;
  const vals = match[1].split('/').map(v => v.trim().toLowerCase());
  return vals.length === 2 && vals.includes('pass') && vals.includes('fail');
}

function getJudgeClasses(judgeName) {
  const filePath = join(JUDGES_DIR, `${judgeName}.md`);
  const content = readFileSync(filePath, 'utf-8');
  const match = content.match(/\*\*Data type:\*\*\s*CATEGORICAL\s*\(([^)]+)\)/);
  if (!match) return ['pass', 'fail'];
  return match[1].split('/').map(v => v.trim().toLowerCase());
}

// ── CLI ──

function parseArgs(argv) {
  const args = { judge: null, all: false, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    switch (argv[i]) {
      case '--judge': args.judge = argv[++i]; break;
      case '--all': args.all = true; break;
      case '--dry-run': args.dryRun = true; break;
      case '--help':
        console.log(`
Usage: node scripts/validate-judge.mjs [options]

Options:
  --judge <name>   Validate a specific judge
  --all            Validate all judges with labels
  --dry-run        Show split stats without calling API
  --help           Show this help
`);
        process.exit(0);
    }
  }
  return args;
}

// ── Main ──

async function validateJudge(judgeName, langfuseClient, apiKey, dryRun) {
  console.log(`\n\x1b[1m=== Judge Validation: ${judgeName} ===\x1b[0m\n`);

  // Load labels
  const progressPath = join(LABELS_DIR, `${judgeName}.json`);
  if (!existsSync(progressPath)) {
    console.log(`No labels found for ${judgeName}. Run label-traces.mjs first.`);
    return null;
  }

  const progress = JSON.parse(readFileSync(progressPath, 'utf-8'));
  const labels = progress.labels.filter(l => l.humanVerdict !== 'Skip');

  if (labels.length < 20) {
    console.log(`Only ${labels.length} labels for ${judgeName} (need 20+). Label more traces first.`);
    return null;
  }

  const binary = isJudgeBinary(judgeName);
  const classes = getJudgeClasses(judgeName);

  // Split
  const splits = stratifiedSplit(labels);
  console.log(`Splits: ${splits.train.length} train / ${splits.dev.length} dev / ${splits.test.length} test`);

  // Show distribution
  for (const [name, split] of [['Train', splits.train], ['Dev', splits.dev], ['Test', splits.test]]) {
    const counts = {};
    for (const l of split) {
      const v = l.humanVerdict.toLowerCase();
      counts[v] = (counts[v] || 0) + 1;
    }
    console.log(`  ${name}: ${Object.entries(counts).map(([k, v]) => `${k}=${v}`).join(', ')}`);
  }

  if (dryRun) {
    console.log('\n(Dry run — not calling API)');
    return null;
  }

  // Load judge prompt
  const judgePrompt = loadJudgePrompt(judgeName);

  // Run on dev set
  console.log(`\nRunning judge on ${splits.dev.length} dev traces...`);
  const devPairs = [];
  for (const [i, label] of splits.dev.entries()) {
    process.stdout.write(`  [${i + 1}/${splits.dev.length}] ${label.traceId.slice(0, 8)}...`);
    try {
      const verdict = await callJudgeOnTrace(judgePrompt, label.traceId, langfuseClient, apiKey);
      devPairs.push({ human: label.humanVerdict, judge: verdict || 'unknown' });
      process.stdout.write(` → ${verdict}\n`);
    } catch (err) {
      console.log(` ERROR: ${err.message}`);
      devPairs.push({ human: label.humanVerdict, judge: 'error' });
    }
    // Rate limit
    await new Promise(r => setTimeout(r, 200));
  }

  // Dev metrics
  console.log('\n\x1b[1mDev Set Results:\x1b[0m');
  let devMetrics;
  if (binary) {
    const cm = binaryConfusion(devPairs);
    const m = computeMetrics(cm);
    devMetrics = { ...cm, ...m };
    console.log(`  TP=${cm.tp}  FP=${cm.fp}  FN=${cm.fn}  TN=${cm.tn}`);
    console.log(`  TPR=${m.tpr.toFixed(3)}  TNR=${m.tnr.toFixed(3)}  Accuracy=${m.accuracy.toFixed(3)}`);

    const meetsTarget = m.tpr >= 0.90 && m.tnr >= 0.90;
    console.log(meetsTarget
      ? '  \x1b[32mTARGET MET\x1b[0m'
      : `  \x1b[31mTARGET NOT MET\x1b[0m (${m.tpr < 0.90 ? 'TPR' : ''}${m.tpr < 0.90 && m.tnr < 0.90 ? '+' : ''}${m.tnr < 0.90 ? 'TNR' : ''} < 0.90)`);
  } else {
    const acc = multiClassAccuracy(devPairs);
    const perClass = multiClassConfusion(devPairs, classes);
    devMetrics = { accuracy: acc, perClass };
    console.log(`  Exact-match accuracy: ${(acc * 100).toFixed(1)}%`);
    for (const [cls, m] of Object.entries(perClass)) {
      console.log(`  ${cls}: TPR=${m.tpr.toFixed(3)} TNR=${m.tnr.toFixed(3)}`);
    }
    console.log(acc >= 0.85
      ? '  \x1b[32mTARGET MET\x1b[0m'
      : '  \x1b[31mTARGET NOT MET\x1b[0m (accuracy < 85%)');
  }

  // Run on test set
  console.log(`\nRunning judge on ${splits.test.length} test traces (FINAL)...`);
  const testPairs = [];
  for (const [i, label] of splits.test.entries()) {
    process.stdout.write(`  [${i + 1}/${splits.test.length}] ${label.traceId.slice(0, 8)}...`);
    try {
      const verdict = await callJudgeOnTrace(judgePrompt, label.traceId, langfuseClient, apiKey);
      testPairs.push({ human: label.humanVerdict, judge: verdict || 'unknown' });
      process.stdout.write(` → ${verdict}\n`);
    } catch (err) {
      console.log(` ERROR: ${err.message}`);
      testPairs.push({ human: label.humanVerdict, judge: 'error' });
    }
    await new Promise(r => setTimeout(r, 200));
  }

  // Test metrics
  console.log('\n\x1b[1mTest Set Results (FINAL):\x1b[0m');
  let testMetrics;
  let roganGladen = null;

  if (binary) {
    const cm = binaryConfusion(testPairs);
    const m = computeMetrics(cm);

    // Bootstrap CI
    const humanLabels = testPairs.map(p => p.human);
    const judgeVerdicts = testPairs.map(p => p.judge);
    const ci_tpr = bootstrapCI(humanLabels, judgeVerdicts, (h, j) => {
      const pairs = h.map((hv, idx) => ({ human: hv, judge: j[idx] }));
      return computeMetrics(binaryConfusion(pairs)).tpr;
    });
    const ci_tnr = bootstrapCI(humanLabels, judgeVerdicts, (h, j) => {
      const pairs = h.map((hv, idx) => ({ human: hv, judge: j[idx] }));
      return computeMetrics(binaryConfusion(pairs)).tnr;
    });

    testMetrics = {
      ...cm, ...m,
      ci95_tpr: [ci_tpr.lower, ci_tpr.upper],
      ci95_tnr: [ci_tnr.lower, ci_tnr.upper],
    };

    console.log(`  TP=${cm.tp}  FP=${cm.fp}  FN=${cm.fn}  TN=${cm.tn}`);
    console.log(`  TPR=${m.tpr.toFixed(3)} [${ci_tpr.lower.toFixed(2)}, ${ci_tpr.upper.toFixed(2)}]`);
    console.log(`  TNR=${m.tnr.toFixed(3)} [${ci_tnr.lower.toFixed(2)}, ${ci_tnr.upper.toFixed(2)}]`);
    console.log(`  Accuracy=${m.accuracy.toFixed(3)}`);

    // Rogan-Gladen correction
    roganGladen = {
      tpr: m.tpr,
      tnr: m.tnr,
      formula: `(apparent + ${m.tnr.toFixed(3)} - 1) / (${m.tpr.toFixed(3)} + ${m.tnr.toFixed(3)} - 1)`,
    };
    console.log('\n\x1b[1mRogan-Gladen Correction:\x1b[0m');
    console.log(`  True prevalence = ${roganGladen.formula}`);
  } else {
    const acc = multiClassAccuracy(testPairs);
    const perClass = multiClassConfusion(testPairs, classes);
    testMetrics = { accuracy: acc, perClass };
    console.log(`  Exact-match accuracy: ${(acc * 100).toFixed(1)}%`);
    for (const [cls, m] of Object.entries(perClass)) {
      console.log(`  ${cls}: TPR=${m.tpr.toFixed(3)} TNR=${m.tnr.toFixed(3)}`);
    }
  }

  // Determine status
  let status;
  if (binary) {
    status = testMetrics.tpr >= 0.90 && testMetrics.tnr >= 0.90 ? 'VALIDATED' : 'NEEDS_ITERATION';
  } else {
    status = testMetrics.accuracy >= 0.85 ? 'VALIDATED' : 'NEEDS_ITERATION';
  }

  console.log(`\n\x1b[1mSTATUS: ${status === 'VALIDATED' ? '\x1b[32m' : '\x1b[31m'}${status}\x1b[0m`);

  // Save validation results
  mkdirSync(VALIDATION_DIR, { recursive: true });
  const result = {
    judge: judgeName,
    validatedAt: new Date().toISOString(),
    splits: {
      train: splits.train.length,
      dev: splits.dev.length,
      test: splits.test.length,
    },
    devResults: devMetrics,
    testResults: testMetrics,
    roganGladen,
    status,
  };

  const outPath = join(VALIDATION_DIR, `${judgeName}.json`);
  writeFileSync(outPath, JSON.stringify(result, null, 2), 'utf-8');
  console.log(`\nResults saved to: ${outPath}`);

  return result;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (!args.judge && !args.all) {
    console.error('Error: --judge <name> or --all required. Use --help for usage.');
    process.exit(1);
  }

  if (!process.env.LANGFUSE_PUBLIC_KEY || !process.env.LANGFUSE_SECRET_KEY) {
    console.error('Error: LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY required in .env');
    process.exit(1);
  }
  if (!process.env.ANTHROPIC_API_KEY && !args.dryRun) {
    console.error('Error: ANTHROPIC_API_KEY required in .env (unless --dry-run)');
    process.exit(1);
  }

  const { LangfuseEvalClient } = await import('../lib/langfuse-client.mjs');
  const langfuseClient = new LangfuseEvalClient({
    publicKey: process.env.LANGFUSE_PUBLIC_KEY,
    secretKey: process.env.LANGFUSE_SECRET_KEY,
    baseUrl: process.env.LANGFUSE_BASE_URL,
  });

  const judges = args.all
    ? readdirSync(LABELS_DIR).filter(f => f.endsWith('.json')).map(f => f.replace('.json', ''))
    : [args.judge];

  const results = [];
  for (const judge of judges) {
    const result = await validateJudge(judge, langfuseClient, process.env.ANTHROPIC_API_KEY, args.dryRun);
    if (result) results.push(result);
  }

  await langfuseClient.shutdown();

  // Summary
  if (results.length > 1) {
    console.log('\n\x1b[1m=== Summary ===\x1b[0m');
    for (const r of results) {
      const metric = r.testResults.tpr != null
        ? `TPR=${r.testResults.tpr.toFixed(3)} TNR=${r.testResults.tnr.toFixed(3)}`
        : `Accuracy=${(r.testResults.accuracy * 100).toFixed(1)}%`;
      console.log(`  ${r.judge.padEnd(35)} ${metric}  ${r.status}`);
    }
  }
}

main().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
