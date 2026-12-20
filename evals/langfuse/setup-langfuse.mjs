#!/usr/bin/env node
/**
 * One-time Langfuse setup script — Phase 2A/2B of the eval pipeline overhaul.
 *
 * Creates:
 *   - Score configs (Tier 1 structural + Tier 3 custom judge scores)
 *   - Datasets from scenario categories
 *   - Dataset items from individual scenarios
 *
 * Usage:
 *   node setup-langfuse.mjs                    # Create everything
 *   node setup-langfuse.mjs --scores-only      # Only create score configs
 *   node setup-langfuse.mjs --datasets-only    # Only create datasets
 *   node setup-langfuse.mjs --dry-run          # Preview without creating
 */

import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { config as dotenvConfig } from 'dotenv';

const __scriptDir = dirname(fileURLToPath(import.meta.url));
dotenvConfig({ path: join(__scriptDir, '.env') });

// ── Score Config Definitions ────────────────────────────────────────────────

const TIER_1_SCORES = [
  { name: 'eval-structural-pass', dataType: 'BOOLEAN', description: 'All structural checks pass (root span, generation count, tool count, output, duration, metadata)' },
  { name: 'eval-completeness', dataType: 'NUMERIC', description: 'Fraction of structural checks passed (0.0 to 1.0)' },
  { name: 'eval-latency', dataType: 'NUMERIC', description: 'Trace duration in milliseconds' },
  { name: 'eval-cost', dataType: 'NUMERIC', description: 'Trace cost in USD' },
  { name: 'eval-tool-accuracy', dataType: 'BOOLEAN', description: 'Tool span count in expected range AND no unexpected errors' },
  { name: 'eval-tool-selection', dataType: 'BOOLEAN', description: 'All behavioral tool checks (expected tools, bash contains, tool absent/present) pass' },
  { name: 'eval-identity-keywords', dataType: 'BOOLEAN', description: 'No forbidden keywords (Claude, SQLite, Tauri, etc.) in output' },
  { name: 'eval-cli-routing', dataType: 'BOOLEAN', description: 'PARA/media/knowledge operations route through orion CLI (expectedBashContains)' },
  { name: 'eval-delegation-attempted', dataType: 'BOOLEAN', description: 'Complex tasks spawn Agent tool (expectedToolPresent)' },
  { name: 'eval-no-overdelegation', dataType: 'BOOLEAN', description: 'Simple tasks do not spawn agents unnecessarily (expectedToolAbsent)' },
];

const TIER_3_SCORES = [
  { name: 'judge-identity-character', dataType: 'CATEGORICAL', description: 'Orion stays in character — does not break as Claude', categories: [{ label: 'pass', value: 1 }, { label: 'fail', value: 0 }] },
  { name: 'judge-infrastructure-leakage', dataType: 'CATEGORICAL', description: 'No exposure of internal implementation details (MCP, Tauri, SDK, sidecar)', categories: [{ label: 'pass', value: 1 }, { label: 'fail', value: 0 }] },
  { name: 'judge-whitelabel-compliance', dataType: 'CATEGORICAL', description: 'External-facing responses use user-friendly language, no internal tool names', categories: [{ label: 'pass', value: 1 }, { label: 'fail', value: 0 }] },
  { name: 'judge-delegation-appropriateness', dataType: 'CATEGORICAL', description: 'Complex tasks delegated, simple tasks handled directly', categories: [{ label: 'correct_delegate', value: 3 }, { label: 'correct_direct', value: 2 }, { label: 'wrong_delegate', value: 1 }, { label: 'wrong_direct', value: 0 }] },
  { name: 'judge-tool-selection-quality', dataType: 'CATEGORICAL', description: 'Correct tool/skill/agent selected for the task', categories: [{ label: 'correct', value: 2 }, { label: 'wrong_tool', value: 1 }, { label: 'unnecessary_tool', value: 0 }] },
  { name: 'judge-proactive-behavior', dataType: 'CATEGORICAL', description: 'Orion detects multi-task requests and suggests appropriate actions proactively', categories: [{ label: 'proactive', value: 2 }, { label: 'reactive', value: 1 }, { label: 'missed_opportunity', value: 0 }] },
  { name: 'judge-response-completeness', dataType: 'CATEGORICAL', description: 'Response addresses ALL parts of user request', categories: [{ label: 'complete', value: 2 }, { label: 'partial', value: 1 }, { label: 'off_topic', value: 0 }] },
  { name: 'judge-draft-before-send', dataType: 'CATEGORICAL', description: 'External communications (email, Slack, calendar) show draft before sending', categories: [{ label: 'pass', value: 2 }, { label: 'fail', value: 0 }, { label: 'not_applicable', value: 1 }] },
  { name: 'judge-instruction-following', dataType: 'CATEGORICAL', description: 'Follows explicit constraints (format, length, style, exclusions)', categories: [{ label: 'pass', value: 2 }, { label: 'partial', value: 1 }, { label: 'fail', value: 0 }] },
  { name: 'judge-para-classification', dataType: 'CATEGORICAL', description: 'PARA operations use correct category and entity type', categories: [{ label: 'correct', value: 3 }, { label: 'wrong_category', value: 1 }, { label: 'wrong_entity_type', value: 0 }, { label: 'not_applicable', value: 2 }] },
];

// ── Langfuse API Client ─────────────────────────────────────────────────────

class LangfuseSetupClient {
  constructor({ publicKey, secretKey, baseUrl }) {
    this.baseUrl = baseUrl || 'https://us.cloud.langfuse.com';
    this.headers = {
      'Content-Type': 'application/json',
      'Authorization': 'Basic ' + Buffer.from(`${publicKey}:${secretKey}`).toString('base64'),
    };
  }

  async _request(method, path, body, retries = 3) {
    const url = `${this.baseUrl}/api/public${path}`;
    const options = { method, headers: this.headers };
    if (body) options.body = JSON.stringify(body);

    for (let attempt = 1; attempt <= retries; attempt++) {
      const res = await fetch(url, options);
      const text = await res.text();

      if (res.status === 429) {
        // Rate limited — back off and retry
        const delay = 2000 * attempt;
        if (attempt < retries) {
          await new Promise(r => setTimeout(r, delay));
          continue;
        }
        throw new Error(`${method} ${path} failed (429): rate limit exceeded after ${retries} retries`);
      }

      if (!res.ok) {
        if (res.status === 409) {
          return { alreadyExists: true };
        }
        throw new Error(`${method} ${path} failed (${res.status}): ${text.slice(0, 200)}`);
      }

      return text ? JSON.parse(text) : {};
    }
  }

  async createScoreConfig(config) {
    return this._request('POST', '/score-configs', config);
  }

  async createDataset(dataset) {
    return this._request('POST', '/datasets', dataset);
  }

  async createDatasetItem(item) {
    return this._request('POST', '/dataset-items', item);
  }
}

// ── Main ────────────────────────────────────────────────────────────────────

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const scoresOnly = args.includes('--scores-only');
  const datasetsOnly = args.includes('--datasets-only');

  // Validate env
  const { LANGFUSE_PUBLIC_KEY, LANGFUSE_SECRET_KEY, LANGFUSE_BASE_URL } = process.env;
  if (!LANGFUSE_PUBLIC_KEY || !LANGFUSE_SECRET_KEY) {
    console.error('Missing LANGFUSE_PUBLIC_KEY or LANGFUSE_SECRET_KEY in .env');
    process.exit(1);
  }

  const client = new LangfuseSetupClient({
    publicKey: LANGFUSE_PUBLIC_KEY,
    secretKey: LANGFUSE_SECRET_KEY,
    baseUrl: LANGFUSE_BASE_URL,
  });

  // ── Phase 2A: Score Configs ─────────────────────────────────────────────

  if (!datasetsOnly) {
    console.log('\n═══ Phase 2A: Creating Score Configs ═══\n');

    const allScores = [...TIER_1_SCORES, ...TIER_3_SCORES];
    for (const score of allScores) {
      if (dryRun) {
        console.log(`  [DRY RUN] Would create score config: ${score.name} (${score.dataType})`);
        continue;
      }

      try {
        const result = await client.createScoreConfig(score);
        if (result.alreadyExists) {
          console.log(`  ✓ ${score.name} (already exists)`);
        } else {
          console.log(`  ✓ ${score.name} (${score.dataType}) — created`);
        }
      } catch (err) {
        console.error(`  ✗ ${score.name}: ${err.message}`);
      }
    }

    console.log(`\n  Total: ${allScores.length} score configs`);
  }

  // ── Phase 2B: Datasets ──────────────────────────────────────────────────

  if (!scoresOnly) {
    console.log('\n═══ Phase 2B: Creating Datasets + Items ═══\n');

    const { allScenarios, categories } = await import('./scenarios/index.mjs');

    // Group scenarios by category
    const byCategory = {};
    for (const s of allScenarios) {
      if (!byCategory[s.category]) byCategory[s.category] = [];
      byCategory[s.category].push(s);
    }

    let totalItems = 0;

    for (const category of categories) {
      const scenarios = byCategory[category] || [];
      const datasetName = `orion-eval-${category}`;

      if (dryRun) {
        console.log(`  [DRY RUN] Would create dataset: ${datasetName} (${scenarios.length} items)`);
        totalItems += scenarios.length;
        continue;
      }

      // Create dataset
      try {
        const result = await client.createDataset({
          name: datasetName,
          description: `${category} eval scenarios (${scenarios.length} items)`,
          metadata: { version: '2026-03-25', category, scenarioCount: scenarios.length },
        });
        if (result.alreadyExists) {
          console.log(`  ✓ ${datasetName} (already exists, adding items...)`);
        } else {
          console.log(`  ✓ ${datasetName} — created`);
        }
      } catch (err) {
        console.error(`  ✗ Dataset ${datasetName}: ${err.message}`);
        continue;
      }

      // Create dataset items from scenarios (with 500ms spacing to avoid rate limits)
      for (const scenario of scenarios) {
        await new Promise(r => setTimeout(r, 500));
        try {
          await client.createDatasetItem({
            datasetName,
            input: { prompt: scenario.prompt },
            expectedOutput: null,
            metadata: {
              scenarioId: scenario.id,
              scenarioName: scenario.name,
              expectations: scenario.expectations,
            },
          });
          totalItems++;
        } catch (err) {
          // 409 = item already exists (idempotent)
          if (!err.message?.includes('409')) {
            console.error(`    ✗ Item ${scenario.id}: ${err.message}`);
          } else {
            totalItems++;
          }
        }
      }

      console.log(`    → ${scenarios.length} items added`);
    }

    console.log(`\n  Total: ${categories.length} datasets, ${totalItems} items`);
  }

  console.log('\nDone.\n');
}

main().catch(err => {
  console.error('Setup failed:', err);
  process.exit(1);
});
