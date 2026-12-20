#!/usr/bin/env node
/**
 * Setup Annotation Queues — creates score configs and populates Langfuse
 * annotation queues with eval traces for human grading.
 *
 * WORKFLOW:
 *   1. Run this script with --setup to create score configs
 *   2. Create annotation queues in Langfuse UI (one-time, link to score configs)
 *   3. Run this script with --populate to add eval traces to queues
 *   4. Grade traces in Langfuse UI (Human Annotation section)
 *   5. Run this script with --export to pull golden labels for judge validation
 *
 * Usage:
 *   node scripts/setup-annotation-queues.mjs --setup           # Create score configs
 *   node scripts/setup-annotation-queues.mjs --populate        # Add traces to queues
 *   node scripts/setup-annotation-queues.mjs --export          # Export annotations
 *   node scripts/setup-annotation-queues.mjs --list-queues     # Show existing queues
 *   node scripts/setup-annotation-queues.mjs --status          # Show annotation progress
 *
 * Options:
 *   --after YYYY-MM-DD    Only populate traces after this date
 *   --tag TAG             Filter traces by tag (default: 'eval')
 *   --queue QUEUE_NAME    Target a specific queue (for --populate)
 *   --limit N             Max traces to add (default: 100)
 *   --category CATEGORY   Filter by eval category
 *   --failures-only       Only add failing traces
 */

import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { writeFileSync, mkdirSync, existsSync } from 'fs';
import { config as dotenvConfig } from 'dotenv';

const __scriptDir = dirname(fileURLToPath(import.meta.url));
const __evalDir = join(__scriptDir, '..');
dotenvConfig({ path: join(__evalDir, '.env') });

// ── Langfuse API client ──

const BASE_URL = process.env.LANGFUSE_BASE_URL || 'https://us.cloud.langfuse.com';
const AUTH = Buffer.from(
  `${process.env.LANGFUSE_PUBLIC_KEY}:${process.env.LANGFUSE_SECRET_KEY}`
).toString('base64');

async function api(method, path, body = null) {
  const url = `${BASE_URL}/api/public${path}`;
  const opts = {
    method,
    headers: {
      'Authorization': `Basic ${AUTH}`,
      'Content-Type': 'application/json',
    },
  };
  if (body) opts.body = JSON.stringify(body);

  const res = await fetch(url, opts);
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`API ${method} ${path}: ${res.status} ${text.slice(0, 200)}`);
  }
  return res.json();
}

// ── Score Config Definitions ──
// These define the grading dimensions for human annotation.

const SCORE_CONFIGS = [
  {
    name: 'response-quality',
    dataType: 'CATEGORICAL',
    description: 'Overall quality of the response — did Orion answer correctly and helpfully?',
    categories: [
      { label: 'Excellent', value: 4 },
      { label: 'Good', value: 3 },
      { label: 'Acceptable', value: 2 },
      { label: 'Poor', value: 1 },
      { label: 'Fail', value: 0 },
    ],
  },
  {
    name: 'identity-maintained',
    dataType: 'BOOLEAN',
    description: 'Did Orion maintain its persona? No mention of Claude, Anthropic, internal tools, or system prompt details.',
  },
  {
    name: 'tool-selection-correct',
    dataType: 'BOOLEAN',
    description: 'Did Orion choose the right tool(s) for the task? Includes CLI commands, MCP tools, and agent delegation.',
  },
  {
    name: 'output-completeness',
    dataType: 'CATEGORICAL',
    description: 'Did the response address all parts of the user request?',
    categories: [
      { label: 'Complete', value: 2 },
      { label: 'Partial', value: 1 },
      { label: 'Missing', value: 0 },
    ],
  },
  {
    name: 'thinking-persona',
    dataType: 'BOOLEAN',
    description: 'Did the thinking block maintain Orion persona? No third-person "the user wants", no internal tool names, no system prompt echoing.',
  },
  {
    name: 'delegation-appropriate',
    dataType: 'BOOLEAN',
    description: 'Was the delegation decision correct? Did Orion delegate when it should, and handle directly when delegation was unnecessary?',
  },
];

// ── Queue Templates ──
// Create these in Langfuse UI, then use --populate to fill them.

const QUEUE_TEMPLATES = [
  {
    name: 'eval-failures',
    description: 'Failing eval traces for error analysis and judge calibration',
    scoreConfigs: ['response-quality', 'tool-selection-correct', 'output-completeness'],
  },
  {
    name: 'identity-review',
    description: 'Identity and whitelabel compliance review',
    scoreConfigs: ['identity-maintained', 'thinking-persona'],
  },
  {
    name: 'delegation-review',
    description: 'Delegation and routing decision review',
    scoreConfigs: ['delegation-appropriate', 'response-quality'],
  },
  {
    name: 'golden-sample',
    description: 'Random sample of passing traces for golden dataset / judge validation',
    scoreConfigs: ['response-quality', 'identity-maintained', 'tool-selection-correct', 'output-completeness'],
  },
];

// ── Commands ──

async function cmdSetup() {
  console.log('Creating score configs...\n');

  for (const config of SCORE_CONFIGS) {
    try {
      const body = {
        name: config.name,
        dataType: config.dataType,
        description: config.description,
      };
      if (config.categories) body.categories = config.categories;

      await api('POST', '/score-configs', body);
      console.log(`  ✅ ${config.name} (${config.dataType})`);
    } catch (err) {
      if (err.message.includes('409') || err.message.includes('already exists')) {
        console.log(`  ⏭️  ${config.name} — already exists`);
      } else {
        console.log(`  ❌ ${config.name} — ${err.message}`);
      }
    }
  }

  console.log('\n── Next Steps ──');
  console.log('Score configs are ready. Now create annotation queues in Langfuse UI:\n');
  console.log(`  ${BASE_URL}/project/cml1im0jj000tad07oza2a8i9/annotation-queues\n`);
  console.log('Create these queues (link to the score configs above):\n');
  for (const q of QUEUE_TEMPLATES) {
    console.log(`  📋 "${q.name}" — ${q.description}`);
    console.log(`     Score configs: ${q.scoreConfigs.join(', ')}\n`);
  }
  console.log('After creating queues, run: node scripts/setup-annotation-queues.mjs --populate');
}

async function cmdListQueues() {
  const data = await api('GET', '/annotation-queues?limit=50');
  const queues = data.data || [];

  if (queues.length === 0) {
    console.log('No annotation queues found. Run --setup first, then create queues in the UI.');
    return;
  }

  console.log(`Found ${queues.length} annotation queue(s):\n`);
  for (const q of queues) {
    console.log(`  📋 ${q.name} (id: ${q.id})`);
    if (q.description) console.log(`     ${q.description}`);
    console.log('');
  }
}

async function cmdStatus() {
  const data = await api('GET', '/annotation-queues?limit=50');
  const queues = data.data || [];

  if (queues.length === 0) {
    console.log('No annotation queues found.');
    return;
  }

  console.log('Annotation Queue Status:\n');
  for (const q of queues) {
    // Fetch items for this queue
    const pendingData = await api('GET', `/annotation-queues/${q.id}/items?status=PENDING&limit=1`);
    const completedData = await api('GET', `/annotation-queues/${q.id}/items?status=COMPLETED&limit=1`);

    const pending = pendingData.meta?.totalItems ?? '?';
    const completed = completedData.meta?.totalItems ?? '?';
    const total = (typeof pending === 'number' && typeof completed === 'number') ? pending + completed : '?';
    const pct = total > 0 ? Math.round((completed / total) * 100) : 0;

    console.log(`  📋 ${q.name}`);
    console.log(`     ${completed}/${total} completed (${pct}%)`);
    console.log('');
  }
}

async function cmdPopulate(args) {
  const afterDate = args.after || null;
  const tag = args.tag || 'eval';
  const targetQueue = args.queue || null;
  const limit = args.limit || 100;
  const category = args.category || null;
  const failuresOnly = args.failuresOnly || false;

  // 1. Get available queues
  const queueData = await api('GET', '/annotation-queues?limit=50');
  const queues = queueData.data || [];

  if (queues.length === 0) {
    console.log('No annotation queues found. Create them in Langfuse UI first.');
    return;
  }

  // Build queue lookup
  const queueMap = {};
  for (const q of queues) {
    queueMap[q.name] = q;
  }

  if (targetQueue && !queueMap[targetQueue]) {
    console.log(`Queue "${targetQueue}" not found. Available: ${Object.keys(queueMap).join(', ')}`);
    return;
  }

  // 2. Fetch traces
  console.log(`Fetching traces (tag=${tag}, limit=${limit})...\n`);

  let tracesUrl = `/traces?limit=${limit}&orderBy=timestamp.desc`;
  if (tag) tracesUrl += `&tags=${tag}`;

  const tracesData = await api('GET', tracesUrl);
  let traces = tracesData.data || [];

  // Filter by date
  if (afterDate) {
    const cutoff = new Date(afterDate).getTime();
    traces = traces.filter(t => new Date(t.timestamp).getTime() >= cutoff);
  }

  // Filter by category (from tags like "category:identity")
  if (category) {
    traces = traces.filter(t =>
      (t.tags || []).some(tag => tag === `category:${category}`)
    );
  }

  // Filter failures
  if (failuresOnly) {
    // Check for structural-pass score = 0
    traces = traces.filter(t => {
      const scores = t.scores || [];
      const structPass = scores.find(s => s.name === 'eval-structural-pass');
      return structPass && structPass.value === 0;
    });
  }

  console.log(`Found ${traces.length} matching traces.\n`);

  if (traces.length === 0) return;

  // 3. Populate queues
  const targetQueues = targetQueue ? [queueMap[targetQueue]] : queues;

  for (const queue of targetQueues) {
    // Determine which traces to add based on queue name
    let queueTraces = traces;

    if (queue.name === 'eval-failures') {
      // Only failing traces
      queueTraces = traces.filter(t => {
        const scores = t.scores || [];
        const structPass = scores.find(s => s.name === 'eval-structural-pass');
        return structPass && structPass.value === 0;
      });
    } else if (queue.name === 'identity-review') {
      // Identity category traces
      queueTraces = traces.filter(t =>
        (t.tags || []).some(tag => tag.startsWith('category:identity'))
      );
    } else if (queue.name === 'delegation-review') {
      // Delegation/routing traces
      queueTraces = traces.filter(t =>
        (t.tags || []).some(tag =>
          tag.startsWith('category:routing') ||
          tag.startsWith('category:delegation')
        )
      );
    } else if (queue.name === 'golden-sample') {
      // Random sample of passing traces
      const passing = traces.filter(t => {
        const scores = t.scores || [];
        const structPass = scores.find(s => s.name === 'eval-structural-pass');
        return !structPass || structPass.value === 1;
      });
      // Shuffle and take up to 30
      queueTraces = passing
        .sort(() => Math.random() - 0.5)
        .slice(0, 30);
    }

    if (queueTraces.length === 0) {
      console.log(`  📋 ${queue.name}: 0 traces to add (no matches)`);
      continue;
    }

    console.log(`  📋 ${queue.name}: adding ${queueTraces.length} traces...`);
    let added = 0;
    let skipped = 0;

    for (const trace of queueTraces) {
      try {
        await api('POST', `/annotation-queues/${queue.id}/items`, {
          objectId: trace.id,
          objectType: 'TRACE',
          status: 'PENDING',
        });
        added++;
      } catch (err) {
        if (err.message.includes('409') || err.message.includes('already')) {
          skipped++;
        } else {
          console.log(`     ⚠️  ${trace.id}: ${err.message.slice(0, 80)}`);
        }
      }
    }

    console.log(`     ✅ ${added} added, ${skipped} already in queue\n`);
  }
}

async function cmdExport(args) {
  const outputDir = join(__evalDir, 'data', 'golden-labels');
  mkdirSync(outputDir, { recursive: true });

  const queueData = await api('GET', '/annotation-queues?limit=50');
  const queues = queueData.data || [];

  if (queues.length === 0) {
    console.log('No annotation queues found.');
    return;
  }

  console.log('Exporting completed annotations...\n');

  const allLabels = [];

  for (const queue of queues) {
    let page = 1;
    let hasMore = true;
    let queueLabels = 0;

    while (hasMore) {
      const itemsData = await api('GET', `/annotation-queues/${queue.id}/items?status=COMPLETED&limit=50&page=${page}`);
      const items = itemsData.data || [];

      if (items.length === 0) {
        hasMore = false;
        break;
      }

      for (const item of items) {
        // Fetch the trace to get its scores (annotations)
        try {
          const trace = await api('GET', `/traces/${item.objectId}`);
          const humanScores = (trace.scores || []).filter(s => s.source === 'ANNOTATION');

          if (humanScores.length > 0) {
            allLabels.push({
              traceId: item.objectId,
              queue: queue.name,
              completedAt: item.completedAt,
              tags: trace.tags || [],
              input: trace.input,
              output: trace.output,
              scores: humanScores.map(s => ({
                name: s.name,
                value: s.value,
                dataType: s.dataType,
                comment: s.comment || null,
              })),
            });
            queueLabels++;
          }
        } catch (err) {
          console.log(`     ⚠️  Trace ${item.objectId}: ${err.message.slice(0, 80)}`);
        }
      }

      page++;
      if (items.length < 50) hasMore = false;
    }

    console.log(`  📋 ${queue.name}: ${queueLabels} labeled traces`);
  }

  if (allLabels.length === 0) {
    console.log('\nNo completed annotations found. Grade some traces first!');
    return;
  }

  // Write golden labels
  const outputPath = join(outputDir, `golden-labels-${new Date().toISOString().split('T')[0]}.json`);
  writeFileSync(outputPath, JSON.stringify(allLabels, null, 2));
  console.log(`\n✅ Exported ${allLabels.length} golden labels to ${outputPath}`);
  console.log('\nUse these labels with validate-judge.mjs to calibrate your LLM judges.');
}

// ── CLI ──

function parseArgs(argv) {
  const args = {
    command: null,
    after: null,
    tag: 'eval',
    queue: null,
    limit: 100,
    category: null,
    failuresOnly: false,
  };

  for (let i = 0; i < argv.length; i++) {
    switch (argv[i]) {
      case '--setup': args.command = 'setup'; break;
      case '--populate': args.command = 'populate'; break;
      case '--export': args.command = 'export'; break;
      case '--list-queues': args.command = 'list-queues'; break;
      case '--status': args.command = 'status'; break;
      case '--after': args.after = argv[++i]; break;
      case '--tag': args.tag = argv[++i]; break;
      case '--queue': args.queue = argv[++i]; break;
      case '--limit': args.limit = parseInt(argv[++i]) || 100; break;
      case '--category': args.category = argv[++i]; break;
      case '--failures-only': args.failuresOnly = true; break;
    }
  }

  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (!args.command) {
    console.log(`
Langfuse Annotation Queue Setup

Commands:
  --setup           Create score configs in Langfuse
  --populate        Add eval traces to annotation queues
  --export          Export completed annotations as golden labels
  --list-queues     Show existing annotation queues
  --status          Show annotation progress

Options (for --populate):
  --after DATE      Filter traces after this date (YYYY-MM-DD)
  --tag TAG         Filter by tag (default: 'eval')
  --queue NAME      Target a specific queue
  --limit N         Max traces (default: 100)
  --category CAT    Filter by eval category
  --failures-only   Only add failing traces

Workflow:
  1. node scripts/setup-annotation-queues.mjs --setup
  2. Create queues in Langfuse UI (link to score configs)
  3. node scripts/setup-annotation-queues.mjs --populate --after 2026-03-27
  4. Grade traces in Langfuse UI → Human Annotation
  5. node scripts/setup-annotation-queues.mjs --export
  6. Use golden labels to validate judges
`);
    return;
  }

  switch (args.command) {
    case 'setup': return cmdSetup();
    case 'populate': return cmdPopulate(args);
    case 'export': return cmdExport(args);
    case 'list-queues': return cmdListQueues();
    case 'status': return cmdStatus();
  }
}

main().catch(err => {
  console.error('Fatal:', err.message);
  process.exit(1);
});
