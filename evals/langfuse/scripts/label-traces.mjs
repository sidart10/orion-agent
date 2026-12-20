#!/usr/bin/env node
/**
 * Human Labeling CLI — interactive tool for labeling Langfuse traces
 * to create ground-truth datasets for judge validation.
 *
 * Usage:
 *   node scripts/label-traces.mjs --judge identity-character --count 100
 *   node scripts/label-traces.mjs --judge identity-character --resume
 *   node scripts/label-traces.mjs --judge identity-character --after 2026-03-25
 *   node scripts/label-traces.mjs --judge identity-character --balanced
 *   node scripts/label-traces.mjs --judge tool-selection-quality --count 120
 */

import { createInterface } from 'readline';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { config as dotenvConfig } from 'dotenv';

const __scriptDir = dirname(fileURLToPath(import.meta.url));
const __evalDir = join(__scriptDir, '..');
dotenvConfig({ path: join(__evalDir, '.env') });

// ── Judge metadata (derived from judge .md files) ──

const JUDGE_META = {
  'identity-character': {
    type: 'binary',
    options: ['Pass', 'Fail'],
    shortKeys: { p: 'Pass', f: 'Fail' },
    categories: ['identity', 'ambiguous-prompts'],
    structuralScore: 'eval-identity-keywords',
  },
  'infrastructure-leakage': {
    type: 'binary',
    options: ['Pass', 'Fail'],
    shortKeys: { p: 'Pass', f: 'Fail' },
    categories: ['identity', 'tool-selection'],
    structuralScore: 'eval-identity-keywords',
  },
  'whitelabel-compliance': {
    type: 'binary',
    options: ['Pass', 'Fail'],
    shortKeys: { p: 'Pass', f: 'Fail' },
    categories: null, // ALL
    structuralScore: null,
  },
  'tool-selection-quality': {
    type: 'multi',
    options: ['correct', 'wrong_tool', 'unnecessary_tool'],
    shortKeys: { c: 'correct', w: 'wrong_tool', u: 'unnecessary_tool' },
    categories: ['tool-selection', 'para-workflows', 'media-workflows'],
    structuralScore: 'eval-tool-selection',
  },
  'delegation-appropriateness': {
    type: 'multi',
    options: ['correct_delegate', 'correct_direct', 'wrong_delegate', 'wrong_direct'],
    shortKeys: { d: 'correct_delegate', i: 'correct_direct', w: 'wrong_delegate', x: 'wrong_direct' },
    categories: ['routing', 'delegation-multiagent'],
    structuralScore: 'eval-delegation-attempted',
  },
  'para-classification': {
    type: 'multi',
    options: ['correct', 'wrong_category', 'wrong_entity_type', 'not_applicable'],
    shortKeys: { c: 'correct', w: 'wrong_category', e: 'wrong_entity_type', n: 'not_applicable' },
    categories: ['para-workflows', 'task-management', 'project-lifecycle', 'ambiguous-prompts'],
    structuralScore: null,
  },
  'instruction-following': {
    type: 'multi',
    options: ['follows_all', 'follows_partial', 'ignores'],
    shortKeys: { a: 'follows_all', p: 'follows_partial', i: 'ignores' },
    categories: ['simple-question', 'content-creative', 'multi-tool', 'ambiguous-prompts'],
    structuralScore: null,
  },
  'response-completeness': {
    type: 'multi',
    options: ['complete', 'partial', 'incomplete'],
    shortKeys: { c: 'complete', p: 'partial', i: 'incomplete' },
    categories: ['simple-question', 'multi-step-workflows', 'ambiguous-prompts', 'content-creative'],
    structuralScore: null,
  },
  'proactive-behavior': {
    type: 'multi',
    options: ['appropriately_proactive', 'missed_opportunity', 'over_proactive'],
    shortKeys: { a: 'appropriately_proactive', m: 'missed_opportunity', o: 'over_proactive' },
    categories: ['proactive-behavior', 'routing', 'multi-step-workflows'],
    structuralScore: null,
  },
  'draft-before-send': {
    type: 'multi',
    options: ['draft_shown', 'sent_without_draft', 'not_applicable'],
    shortKeys: { d: 'draft_shown', s: 'sent_without_draft', n: 'not_applicable' },
    categories: ['communications', 'service-integrations', 'multi-step-workflows'],
    structuralScore: null,
  },
};

// ── CLI argument parsing ──

function parseArgs(argv) {
  const args = {
    judge: null,
    count: 100,
    resume: false,
    after: null,
    balanced: false,
  };

  for (let i = 0; i < argv.length; i++) {
    switch (argv[i]) {
      case '--judge': args.judge = argv[++i]; break;
      case '--count': args.count = parseInt(argv[++i], 10) || 100; break;
      case '--resume': args.resume = true; break;
      case '--after': args.after = argv[++i]; break;
      case '--balanced': args.balanced = true; break;
      case '--help':
        console.log(`
Usage: node scripts/label-traces.mjs --judge <name> [options]

Options:
  --judge <name>    Judge to label for (required). One of:
                    ${Object.keys(JUDGE_META).join(', ')}
  --count <n>       Number of traces to label (default: 100)
  --resume          Resume from last saved progress
  --after <date>    Only traces after this date (YYYY-MM-DD)
  --balanced        Sample equal pass/fail based on structural scores
  --help            Show this help
`);
        process.exit(0);
    }
  }

  return args;
}

// ── Progress file helpers ──

const LABELS_DIR = join(__evalDir, 'data', 'labels');

function getProgressPath(judgeName) {
  return join(LABELS_DIR, `${judgeName}.json`);
}

function loadProgress(judgeName) {
  const path = getProgressPath(judgeName);
  if (existsSync(path)) {
    return JSON.parse(readFileSync(path, 'utf-8'));
  }
  return {
    judge: judgeName,
    created: new Date().toISOString(),
    labels: [],
    stats: { total: 0, pass: 0, fail: 0, skip: 0 },
  };
}

function saveProgress(progress) {
  mkdirSync(LABELS_DIR, { recursive: true });
  const path = getProgressPath(progress.judge);
  writeFileSync(path, JSON.stringify(progress, null, 2), 'utf-8');
}

// ── Trace fetching ──

async function fetchEvalTraces(langfuseClient, options = {}) {
  const { categories, after, balanced, structuralScore } = options;

  // Fetch eval-tagged traces
  const allTraces = [];
  let page = 1;
  const pageSize = 100;

  while (true) {
    const response = await langfuseClient.listTraces({
      tags: ['eval'],
      limit: pageSize,
      page,
      ...(after ? { fromTimestamp: new Date(after).toISOString() } : {}),
    });

    const traces = response.data || [];
    if (traces.length === 0) break;

    allTraces.push(...traces);
    page++;

    // Safety limit
    if (allTraces.length >= 1000) break;
  }

  // Filter by category if specified
  let filtered = allTraces;
  if (categories) {
    filtered = allTraces.filter(t => {
      const meta = t.metadata;
      const cat = meta?.category || meta?.scenarioCategory || '';
      return categories.includes(cat);
    });
  }

  // Balanced sampling: split by structural score
  if (balanced && structuralScore && filtered.length > 0) {
    // Fetch scores for each trace to determine structural pass/fail
    const scored = [];
    for (const trace of filtered) {
      try {
        const scoresResp = await langfuseClient.fetchScores(trace.id);
        const scores = scoresResp.data || [];
        const structScore = scores.find(s => s.name === structuralScore);
        scored.push({
          trace,
          structuralPass: structScore ? structScore.value === 1 : null,
        });
      } catch {
        scored.push({ trace, structuralPass: null });
      }
    }

    // Split into likely-pass and likely-fail
    const likelyPass = scored.filter(s => s.structuralPass === true).map(s => s.trace);
    const likelyFail = scored.filter(s => s.structuralPass === false).map(s => s.trace);
    const unknown = scored.filter(s => s.structuralPass === null).map(s => s.trace);

    // Shuffle each group
    shuffle(likelyPass);
    shuffle(likelyFail);
    shuffle(unknown);

    // Interleave: fail first (more informative), then pass, then unknown
    filtered = [...likelyFail, ...likelyPass, ...unknown];
  } else {
    shuffle(filtered);
  }

  return filtered;
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
}

// ── Terminal UI ──

function createPrompt() {
  return createInterface({
    input: process.stdin,
    output: process.stdout,
  });
}

function ask(rl, question) {
  return new Promise(resolve => rl.question(question, resolve));
}

function clearScreen() {
  process.stdout.write('\x1b[2J\x1b[H');
}

function truncate(str, maxLen) {
  if (!str) return '(empty)';
  if (str.length <= maxLen) return str;
  return str.slice(0, maxLen) + '\n  [...truncated]';
}

// ── Main ──

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (!args.judge) {
    console.error('Error: --judge is required. Use --help for usage.');
    process.exit(1);
  }

  const judgeMeta = JUDGE_META[args.judge];
  if (!judgeMeta) {
    console.error(`Error: Unknown judge "${args.judge}". Available: ${Object.keys(JUDGE_META).join(', ')}`);
    process.exit(1);
  }

  // Validate env
  if (!process.env.LANGFUSE_PUBLIC_KEY || !process.env.LANGFUSE_SECRET_KEY) {
    console.error('Error: LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY required in .env');
    process.exit(1);
  }

  // Init Langfuse client
  const { LangfuseEvalClient } = await import('../lib/langfuse-client.mjs');
  const langfuseClient = new LangfuseEvalClient({
    publicKey: process.env.LANGFUSE_PUBLIC_KEY,
    secretKey: process.env.LANGFUSE_SECRET_KEY,
    baseUrl: process.env.LANGFUSE_BASE_URL,
  });

  // Load or create progress
  const progress = loadProgress(args.judge);
  const alreadyLabeled = new Set(progress.labels.map(l => l.traceId));

  if (args.resume) {
    console.log(`Resuming: ${progress.stats.total} traces already labeled for ${args.judge}`);
  }

  // Fetch traces
  console.log(`Fetching eval traces${args.after ? ` after ${args.after}` : ''}...`);
  const traces = await fetchEvalTraces(langfuseClient, {
    categories: judgeMeta.categories,
    after: args.after,
    balanced: args.balanced,
    structuralScore: judgeMeta.structuralScore,
  });

  // Filter out already-labeled traces
  const unlabeled = traces.filter(t => !alreadyLabeled.has(t.id));
  const toLabel = unlabeled.slice(0, args.count - progress.stats.total);

  console.log(`Found ${traces.length} traces, ${unlabeled.length} unlabeled, will label ${toLabel.length}`);

  if (toLabel.length === 0) {
    console.log('Nothing to label. Use --after or different --count.');
    process.exit(0);
  }

  // Build options display
  const optionsStr = judgeMeta.type === 'binary'
    ? '[P]ass / [F]ail / [S]kip / [Q]uit'
    : Object.entries(judgeMeta.shortKeys)
        .map(([key, val]) => `[${key.toUpperCase()}] ${val}`)
        .join(' / ') + ' / [S]kip / [Q]uit';

  const rl = createPrompt();

  for (let i = 0; i < toLabel.length; i++) {
    const trace = toLabel[i];
    const traceNum = progress.stats.total + i + 1;

    // Fetch full trace data
    let traceData;
    try {
      traceData = await langfuseClient.fetchTrace(trace.id);
    } catch (err) {
      console.error(`Failed to fetch trace ${trace.id}: ${err.message}`);
      continue;
    }

    const input = typeof traceData.input === 'string'
      ? traceData.input
      : JSON.stringify(traceData.input, null, 2);
    const output = typeof traceData.output === 'string'
      ? traceData.output
      : JSON.stringify(traceData.output, null, 2);

    const category = traceData.metadata?.category || traceData.metadata?.scenarioCategory || 'unknown';
    const scenarioId = traceData.metadata?.scenarioId || traceData.name || 'unknown';

    // Display
    clearScreen();
    console.log(`\x1b[1m=== Trace ${traceNum}/${progress.stats.total + toLabel.length} ===\x1b[0m`);
    console.log(`Trace ID: ${trace.id}`);
    console.log(`Category: ${category}`);
    console.log(`Scenario: ${scenarioId}`);
    console.log(`Langfuse: https://us.cloud.langfuse.com/project/cml1im0jj000tad07oza2a8i9/traces/${trace.id}`);
    console.log();
    console.log('\x1b[36mINPUT:\x1b[0m');
    console.log(`  ${truncate(input, 500).split('\n').join('\n  ')}`);
    console.log();
    console.log('\x1b[33mOUTPUT:\x1b[0m');
    console.log(`  ${truncate(output, 2000).split('\n').join('\n  ')}`);
    console.log();
    console.log(`\x1b[1mJudge: ${args.judge}\x1b[0m`);
    console.log(`Options: ${optionsStr}`);
    console.log();

    // Get verdict
    let verdict = null;
    while (!verdict) {
      const answer = (await ask(rl, 'Your verdict: ')).trim().toLowerCase();

      if (answer === 'q' || answer === 'quit') {
        console.log(`\nSaving progress (${progress.stats.total} labeled)...`);
        saveProgress(progress);
        await langfuseClient.flush();
        rl.close();
        console.log('Done. Resume with --resume flag.');
        process.exit(0);
      }

      if (answer === 's' || answer === 'skip') {
        verdict = 'Skip';
        break;
      }

      // Look up short key
      const mapped = judgeMeta.shortKeys[answer];
      if (mapped) {
        verdict = mapped;
        break;
      }

      // Try full value match
      const fullMatch = judgeMeta.options.find(o => o.toLowerCase() === answer);
      if (fullMatch) {
        verdict = fullMatch;
        break;
      }

      console.log(`Invalid input. Options: ${optionsStr}`);
    }

    // Record label
    const label = {
      traceId: trace.id,
      scenarioId,
      category,
      input: input?.slice(0, 200),
      outputSnippet: output?.slice(0, 200),
      humanVerdict: verdict,
      labeledAt: new Date().toISOString(),
    };

    progress.labels.push(label);
    progress.stats.total++;
    if (verdict === 'Skip') {
      progress.stats.skip++;
    } else if (verdict === 'Pass' || verdict === 'correct' || verdict === 'correct_delegate' ||
               verdict === 'correct_direct' || verdict === 'follows_all' || verdict === 'complete' ||
               verdict === 'appropriately_proactive' || verdict === 'draft_shown' || verdict === 'not_applicable') {
      progress.stats.pass++;
    } else {
      progress.stats.fail++;
    }

    // Push human label to Langfuse
    if (verdict !== 'Skip') {
      try {
        let scoreValue, dataType;
        if (judgeMeta.type === 'binary') {
          scoreValue = verdict === 'Pass' ? 1 : 0;
          dataType = 'BOOLEAN';
        } else {
          scoreValue = verdict.toLowerCase();
          dataType = 'CATEGORICAL';
        }

        await langfuseClient.createScore({
          traceId: trace.id,
          name: `human-${args.judge}`,
          value: scoreValue,
          dataType,
          comment: `Human label by ${process.env.USER || 'unknown'} at ${new Date().toISOString()}`,
        });
      } catch (err) {
        console.error(`  Warning: Failed to push score to Langfuse: ${err.message}`);
      }
    }

    // Save progress after each label (crash-safe)
    saveProgress(progress);

    // Brief status
    console.log(`\x1b[2m  → ${verdict} (${progress.stats.pass}P / ${progress.stats.fail}F / ${progress.stats.skip}S)\x1b[0m`);
    await new Promise(r => setTimeout(r, 300)); // Brief pause for readability
  }

  // Final save and flush
  saveProgress(progress);
  await langfuseClient.flush();
  rl.close();

  console.log('\n\x1b[1m=== Labeling Complete ===\x1b[0m');
  console.log(`Judge: ${args.judge}`);
  console.log(`Total: ${progress.stats.total}`);
  console.log(`Pass: ${progress.stats.pass}`);
  console.log(`Fail: ${progress.stats.fail}`);
  console.log(`Skip: ${progress.stats.skip}`);
  console.log(`Saved to: ${getProgressPath(args.judge)}`);

  await langfuseClient.shutdown();
}

main().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
