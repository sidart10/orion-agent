#!/usr/bin/env node
/**
 * Extract failing traces from Langfuse and export to JSON for the review interface.
 *
 * Usage:
 *   node scripts/extract-traces.mjs                    # all failures from latest report
 *   node scripts/extract-traces.mjs --filter delegation # only delegation failures
 *   node scripts/extract-traces.mjs --trace-ids id1,id2 # specific trace IDs
 *   node scripts/extract-traces.mjs --all               # ALL traces (pass + fail)
 */

import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { LangfuseEvalClient } from '../lib/langfuse-client.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const EVALS_DIR = join(__dirname, '..');

// Parse CLI args
const args = process.argv.slice(2);
const filterArg = args.find(a => a.startsWith('--filter='))?.split('=')[1]
  || (args.includes('--filter') ? args[args.indexOf('--filter') + 1] : null);
const traceIdsArg = args.find(a => a.startsWith('--trace-ids='))?.split('=')[1]
  || (args.includes('--trace-ids') ? args[args.indexOf('--trace-ids') + 1] : null);
const allTraces = args.includes('--all');

// Load env
const envPath = join(EVALS_DIR, '.env');
try {
  const envContent = readFileSync(envPath, 'utf-8');
  for (const line of envContent.split('\n')) {
    const match = line.match(/^([^#=]+)=(.*)$/);
    if (match) process.env[match[1].trim()] = match[2].trim();
  }
} catch { /* no .env */ }

async function main() {
  const client = new LangfuseEvalClient({
    publicKey: process.env.LANGFUSE_PUBLIC_KEY,
    secretKey: process.env.LANGFUSE_SECRET_KEY,
    baseUrl: process.env.LANGFUSE_BASE_URL || 'https://us.cloud.langfuse.com',
  });

  // Determine which trace IDs to fetch
  let traceEntries = [];

  if (traceIdsArg) {
    // Explicit trace IDs
    traceEntries = traceIdsArg.split(',').map(id => ({
      traceId: id.trim(),
      scenarioId: 'unknown',
      failureReason: 'manual',
    }));
  } else {
    // Parse from latest eval run output
    const runOutput = readFileSync(
      join(EVALS_DIR, 'reports', 'latest.md'), 'utf-8'
    );

    // Extract trace rows from the report table
    if (allTraces) {
      // Match ALL rows: PASS, FAIL, SKIP, ERROR
      const allRegex = /\| (✅ PASS|❌ FAIL|⏭️ SKIP|❌ ERROR) \| (\S+) .*?traces\/([a-f0-9]+)/g;
      let match;
      while ((match = allRegex.exec(runOutput)) !== null) {
        traceEntries.push({
          scenarioId: match[2],
          traceId: match[3],
          status: match[1].includes('PASS') ? 'PASS' : match[1].includes('SKIP') ? 'SKIP' : 'FAIL',
        });
      }
    } else {
      // Only FAIL rows
      const failRegex = /\| ❌ FAIL \| (\S+) .*?traces\/([a-f0-9]+)/g;
      let match;
      while ((match = failRegex.exec(runOutput)) !== null) {
        traceEntries.push({
          scenarioId: match[1],
          traceId: match[2],
          status: 'FAIL',
        });
      }
    }

    // Also parse failure reasons from the raw output log
    const rawLog = (() => {
      try {
        // Try the background task output
        const files = [
          '/private/tmp/claude-501/-Users-sid-Desktop-orion-butler/7575c8c8-1418-4d8f-9769-dfc078d52da5/tasks/bijsa1esq.output',
        ];
        for (const f of files) {
          try { return readFileSync(f, 'utf-8'); } catch { continue; }
        }
      } catch { /* */ }
      return '';
    })();

    // Enrich with failure reasons from raw output
    if (rawLog) {
      const failBlocks = rawLog.split(/\n(?=\s+FAIL\s)/).filter(b => b.includes('FAIL'));
      for (const block of failBlocks) {
        const idMatch = block.match(/FAIL\s+(\S+)/);
        const reasons = [...block.matchAll(/✗ (\S+): (.+)/g)].map(m => `${m[1]}: ${m[2]}`);
        if (idMatch) {
          const entry = traceEntries.find(e => e.scenarioId === idMatch[1]);
          if (entry) entry.failureReasons = reasons;
        }
      }
    }
  }

  // Apply filter
  if (filterArg) {
    const f = filterArg.toLowerCase();
    traceEntries = traceEntries.filter(e => {
      const id = e.scenarioId.toLowerCase();
      if (f === 'delegation') {
        return id.includes('delegate') || id.includes('route-delegate')
          || id.includes('team-') || id.includes('parallel')
          || id.includes('research-') || id.includes('expansion');
      }
      return id.includes(f);
    });
  }

  console.log(`Fetching ${traceEntries.length} traces from Langfuse...`);

  const traces = [];
  for (let i = 0; i < traceEntries.length; i++) {
    const entry = traceEntries[i];
    process.stdout.write(`  [${i + 1}/${traceEntries.length}] ${entry.scenarioId}...`);
    try {
      const trace = await client.fetchTrace(entry.traceId);
      const obsResult = await client.fetchObservations(entry.traceId);
      const observations = obsResult?.data || [];

      // Sort observations by startTime
      observations.sort((a, b) => new Date(a.startTime) - new Date(b.startTime));

      traces.push({
        scenarioId: entry.scenarioId,
        traceId: entry.traceId,
        status: entry.status || 'FAIL',
        failureReasons: entry.failureReasons || [],
        input: trace.input,
        output: trace.output,
        metadata: trace.metadata,
        tags: trace.tags,
        latency: trace.latency,
        totalCost: trace.totalCost,
        observations: observations.map(obs => ({
          id: obs.id,
          name: obs.name,
          type: obs.type,
          startTime: obs.startTime,
          endTime: obs.endTime,
          input: obs.input,
          output: obs.output,
          metadata: obs.metadata,
          model: obs.model,
          usage: obs.usage,
          level: obs.level,
          statusMessage: obs.statusMessage,
        })),
        langfuseUrl: `https://us.cloud.langfuse.com/project/cml1im0jj000tad07oza2a8i9/traces/${entry.traceId}`,
      });
      console.log(' OK');
    } catch (err) {
      console.log(` ERROR: ${err.message}`);
    }

    // Rate limit
    if (i < traceEntries.length - 1) {
      await new Promise(r => setTimeout(r, 200));
    }
  }

  // Write output
  const outDir = join(EVALS_DIR, 'data', 'review');
  mkdirSync(outDir, { recursive: true });
  const outFile = join(outDir, 'traces.json');
  writeFileSync(outFile, JSON.stringify(traces, null, 2));
  console.log(`\nWrote ${traces.length} traces to ${outFile}`);

  await client.shutdown();
}

main().catch(err => {
  console.error('Fatal:', err);
  process.exit(1);
});
