#!/usr/bin/env node
/**
 * Langfuse Eval Pipeline — CLI Runner
 *
 * Runs eval scenarios against the Orion sidecar, verifies traces in Langfuse,
 * and generates reports.
 *
 * Usage:
 *   node run.mjs                              # Run all scenarios
 *   node run.mjs --category simple-question   # Filter by category
 *   node run.mjs --scenario simple-greeting   # Run a single scenario
 *   node run.mjs --dry-run                    # List scenarios without executing
 *   node run.mjs --max-total-cost 2.50        # Abort if cost exceeds $2.50
 *   node run.mjs --no-score                   # Skip scoring
 *   node run.mjs --no-verify                  # Skip verification
 *   node run.mjs --no-judge                   # Skip LLM-as-judge scoring
 */

import { fileURLToPath } from 'url';
import { dirname, join, resolve } from 'path';
import { existsSync } from 'fs';
import { config as dotenvConfig } from 'dotenv';

// Load .env from the script's own directory (not cwd)
const __scriptDir = dirname(fileURLToPath(import.meta.url));
dotenvConfig({ path: join(__scriptDir, '.env') });

// --------------- Exported helpers (for testing) ---------------

/**
 * Parse CLI arguments from an argv-style array.
 * @param {string[]} argv - Array of argument strings (without node/script prefix)
 * @returns {Object} Parsed arguments
 */
export function parseArgs(argv) {
  const args = {
    category: null,
    scenario: null,
    dryRun: false,
    maxTotalCost: 150.00,
    noScore: false,
    noVerify: false,
    noJudge: false,
    skipVault: false,
    skipComposio: false,
    restartEvery: 0,
    delay: 0,
  };

  for (let i = 0; i < argv.length; i++) {
    switch (argv[i]) {
      case '--category':
        args.category = argv[++i] || null;
        break;
      case '--scenario':
        args.scenario = argv[++i] || null;
        break;
      case '--dry-run':
        args.dryRun = true;
        break;
      case '--max-total-cost':
        args.maxTotalCost = parseFloat(argv[++i]) || 5.00;
        break;
      case '--no-score':
        args.noScore = true;
        break;
      case '--no-verify':
        args.noVerify = true;
        break;
      case '--skip-vault':
        args.skipVault = true;
        break;
      case '--skip-composio':
        args.skipComposio = true;
        break;
      case '--no-judge':
        args.noJudge = true;
        break;
      case '--restart-every':
        args.restartEvery = parseInt(argv[++i]) || 0;
        break;
      case '--delay':
        args.delay = parseInt(argv[++i]) || 0;
        break;
    }
  }

  return args;
}

/**
 * Filter scenarios based on parsed args.
 * @param {Array} scenarios - All available scenarios
 * @param {Object} filters - { category?, scenario? }
 * @returns {Array} Filtered scenarios
 */
export function filterScenarios(scenarios, filters) {
  let filtered = scenarios;

  if (filters.category) {
    filtered = filtered.filter(s => s.category === filters.category);
  }

  if (filters.scenario) {
    filtered = filtered.filter(s => s.id === filters.scenario);
  }

  if (filters.skipVault) {
    filtered = filtered.filter(s => !s.requiresVault);
  }

  if (filters.skipComposio) {
    filtered = filtered.filter(s => !s.requiresComposio);
  }

  return filtered;
}

/**
 * Validate required environment variables.
 * @param {Object} env - Environment object to check
 * @returns {{ valid: boolean, missing: string[] }}
 */
export function validateEnv(env) {
  const required = ['ANTHROPIC_API_KEY', 'LANGFUSE_PUBLIC_KEY', 'LANGFUSE_SECRET_KEY'];
  const missing = required.filter(key => !env[key]);
  return {
    valid: missing.length === 0,
    missing,
  };
}

/**
 * Resolve the project directory from env or by walking up from the script dir.
 * @param {Object} env - Environment object
 * @param {string} scriptDir - Directory of the run.mjs script
 * @returns {string}
 */
export function resolveProjectDir(env, scriptDir) {
  if (env.CLAUDE_PROJECT_DIR) {
    return env.CLAUDE_PROJECT_DIR;
  }

  // Walk up 2 levels from evals/langfuse/ to project root
  return resolve(scriptDir, '..', '..');
}

/**
 * Format dry-run output listing scenarios.
 * @param {Array} scenarios
 * @returns {string}
 */
export function formatDryRunOutput(scenarios) {
  const lines = [];
  lines.push('');
  lines.push(`Dry run: ${scenarios.length} scenario(s) would be executed:`);
  lines.push('');

  const byCategory = {};
  for (const s of scenarios) {
    if (!byCategory[s.category]) byCategory[s.category] = [];
    byCategory[s.category].push(s);
  }

  for (const [category, catScenarios] of Object.entries(byCategory)) {
    lines.push(`  [${category}]`);
    for (const s of catScenarios) {
      const flags = [];
      if (s.requiresVault) flags.push('vault');
      if (s.requiresComposio) flags.push('composio');
      if (s.flaky_ok) flags.push('flaky');
      const suffix = flags.length > 0 ? ` (${flags.join(', ')})` : '';
      lines.push(`    - ${s.id.padEnd(30)} ${s.name}${suffix}`);
    }
  }

  lines.push('');
  lines.push(`Total: ${scenarios.length} scenario(s)`);
  lines.push('');

  return lines.join('\n');
}

// --------------- Main runner (only runs when executed directly) ---------------

/**
 * Main entry point.
 * @param {Object} [_deps] - Dependency injection for testing
 */
export async function main(_deps = {}) {
  // Load env vars from evals/langfuse/.env
  // dotenv/config is imported at the top level when run as CLI
  const __filename = _deps.__filename || fileURLToPath(import.meta.url);
  const __dirname = _deps.__dirname || dirname(__filename);

  // 1. Parse CLI args (skip node + script path)
  const cliArgs = parseArgs(_deps.argv || process.argv.slice(2));

  // 2. Validate env
  const envCheck = validateEnv(process.env);
  if (!envCheck.valid) {
    console.error(`Missing required env vars: ${envCheck.missing.join(', ')}`);
    console.error('Copy .env.example to .env and fill in the values.');
    process.exit(1);
  }

  // 3. Resolve paths
  const projectDir = resolveProjectDir(process.env, __dirname);
  const sidecarDir = process.env.ORION_SIDECAR_DIR || join(projectDir, 'src-tauri', 'sidecar');

  // 4. Load and filter scenarios
  const { allScenarios } = await import('./scenarios/index.mjs');
  const scenarios = filterScenarios(allScenarios, cliArgs);

  if (scenarios.length === 0) {
    console.log('No scenarios matched the given filters.');
    process.exit(0);
  }

  // 5. Dry run
  if (cliArgs.dryRun) {
    console.log(formatDryRunOutput(scenarios));
    process.exit(0);
  }

  // 6. Pre-flight check: verify sidecar node_modules exist
  const langfuseClientPath = join(sidecarDir, 'node_modules', '@langfuse', 'client');
  if (!existsSync(langfuseClientPath)) {
    console.error('Sidecar node_modules not found. Run: npm install --prefix src-tauri/sidecar');
    process.exit(1);
  }

  // 7. Start sidecar
  const { SidecarSpawner } = await import('./lib/sidecar-spawner.mjs');
  const spawner = new SidecarSpawner({
    sidecarDir,
    projectDir,
    anthropicApiKey: process.env.ANTHROPIC_API_KEY,
    langfusePublicKey: process.env.LANGFUSE_PUBLIC_KEY,
    langfuseSecretKey: process.env.LANGFUSE_SECRET_KEY,
    langfuseBaseUrl: process.env.LANGFUSE_BASE_URL,
  });

  const results = [];
  let cumulativeCost = 0;

  try {
    console.log('Starting sidecar...');
    await spawner.start();
    console.log('Sidecar ready.\n');

    // 8. Run scenarios sequentially
    for (const [index, scenario] of scenarios.entries()) {
      console.log(`[${index + 1}/${scenarios.length}] Running "${scenario.name}"...`);

      try {
        const queryResult = await spawner.sendQuery(scenario.prompt, {
          ...scenario.options,
          tags: [...(scenario.options?.tags ?? []), 'eval', `category:${scenario.category}`, `scenario:${scenario.id}`],
        });
        cumulativeCost += queryResult.costUsd || 0;

        const costStr = (queryResult.costUsd || 0).toFixed(4);
        const line = `  Done (${queryResult.durationMs}ms, $${costStr})`;
        if (queryResult.costUsd === 0 && queryResult.error) {
          console.log(`${line} — ERROR: ${queryResult.error.slice(0, 150)}`);
        } else {
          console.log(line);
        }

        results.push({
          scenario,
          status: 'pending',
          queryResult,
          verification: null,
          scores: null,
          error: queryResult.error || null,
        });

        // Periodic sidecar restart to prevent cumulative state issues
        if (cliArgs.restartEvery > 0 && (index + 1) % cliArgs.restartEvery === 0 && index + 1 < scenarios.length) {
          console.log(`\n  [Restarting sidecar after ${index + 1} queries (--restart-every ${cliArgs.restartEvery})]`);
          await spawner.close();
          await new Promise(r => setTimeout(r, 3000)); // cooldown
          await spawner.start();
          console.log('  Sidecar restarted.\n');
        }

        // Inter-query delay
        if (cliArgs.delay > 0) {
          await new Promise(r => setTimeout(r, cliArgs.delay));
        }

        // Cost guard
        if (cumulativeCost > cliArgs.maxTotalCost) {
          console.log(
            `\nCost limit exceeded ($${cumulativeCost.toFixed(2)} > $${cliArgs.maxTotalCost}). ` +
            `Aborting remaining scenarios.`,
          );
          break;
        }
      } catch (err) {
        console.error(`  Error: ${err.message}`);
        results.push({
          scenario,
          status: 'error',
          queryResult: null,
          verification: null,
          scores: null,
          error: err.message,
        });
      }
    }
  } catch (startError) {
    console.error(`Failed to start sidecar: ${startError.message}`);
    results.push({
      scenario: { id: 'sidecar-startup', name: 'Sidecar Startup', category: 'infrastructure' },
      status: 'error',
      queryResult: null,
      verification: null,
      scores: null,
      error: startError.message,
    });
  }

  // 9. Close sidecar (always attempt, even if queries failed)
  console.log('\nClosing sidecar (flushing Langfuse traces)...');
  try {
    await spawner.close();
  } catch (closeErr) {
    console.error(`Warning: sidecar close error: ${closeErr.message}`);
  }

  // 10. Wait for Langfuse ingestion
  if (!cliArgs.noVerify) {
    console.log('Waiting 45s for Langfuse ingestion...');
    await new Promise(r => setTimeout(r, 45000));
  }

  // 11. Verify and score traces
  if (!cliArgs.noVerify) {
    let langfuseClient;
    let verifier;
    let scorer;
    let judgeScorer;

    try {
      const { LangfuseEvalClient } = await import('./lib/langfuse-client.mjs');
      const { TraceVerifier } = await import('./lib/trace-verifier.mjs');
      const { TraceScorer } = await import('./lib/trace-scorer.mjs');

      langfuseClient = new LangfuseEvalClient({
        publicKey: process.env.LANGFUSE_PUBLIC_KEY,
        secretKey: process.env.LANGFUSE_SECRET_KEY,
        baseUrl: process.env.LANGFUSE_BASE_URL,
      });
      verifier = new TraceVerifier(langfuseClient);
      scorer = cliArgs.noScore ? null : new TraceScorer(langfuseClient);

      // Initialize JudgeScorer (LLM-as-judge evaluation)
      if (!cliArgs.noJudge && process.env.ANTHROPIC_API_KEY) {
        const { JudgeScorer } = await import('./lib/judge-scorer.mjs');
        const judgeDir = join(__scriptDir, 'judges');
        judgeScorer = new JudgeScorer(langfuseClient, process.env.ANTHROPIC_API_KEY, {
          judgeDir,
        });
      }
    } catch (importErr) {
      console.error(`Failed to initialize Langfuse client: ${importErr.message}`);
      console.error('Skipping verification. Results will be marked as skipped.');
      for (const result of results) {
        if (result.status === 'pending') {
          result.status = 'skipped';
          result.error = `Langfuse client init failed: ${importErr.message}`;
        }
      }
    }

    if (verifier) {
      for (const result of results) {
        if (result.status === 'error' || !result.queryResult?.traceId) {
          if (result.status !== 'error') {
            result.status = 'skipped';
            result.error = result.error || 'No traceId available';
          }
          continue;
        }

        try {
          console.log(`Verifying "${result.scenario.name}"...`);
          result.verification = await verifier.verify(
            result.queryResult.traceId,
            result.scenario.expectations,
          );
          result.status = result.verification.passed ? 'passed' : 'failed';

          if (scorer) {
            result.scores = await scorer.scoreTrace(
              result.queryResult.traceId,
              result.verification,
            );
          }

          // LLM-as-judge scoring
          if (judgeScorer) {
            try {
              result.judgeScores = await judgeScorer.scoreTrace(
                result.queryResult.traceId,
                result.scenario,
              );
            } catch (judgeErr) {
              console.error(`  Judge scoring error: ${judgeErr.message}`);
            }
          }
        } catch (err) {
          result.status = 'skipped';
          result.error = err.message;
        }
      }

      try {
        await langfuseClient.shutdown();
      } catch {
        // Non-fatal
      }
    }
  } else {
    // No verification — mark pending results as passed (query-only mode)
    for (const result of results) {
      if (result.status === 'pending') {
        result.status = result.error ? 'error' : 'passed';
      }
    }
  }

  // 12. Generate report
  const { EvalReporter } = await import('./lib/reporter.mjs');
  const reporter = new EvalReporter();

  console.log(reporter.formatConsole(results));

  try {
    await reporter.writeReport(results, join(__dirname, 'reports'));
    console.log(`Report written to ${join(__dirname, 'reports', 'latest.md')}`);
  } catch (writeErr) {
    console.error(`Failed to write report: ${writeErr.message}`);
  }

  // 13. Exit with appropriate code
  const hasFailures = results.some(r => r.status === 'failed' || r.status === 'error');
  process.exit(hasFailures ? 1 : 0);
}

// Run main() only when executed directly (not imported for testing)
// Compare resolved paths to handle symlinks and relative paths
const _thisFile = fileURLToPath(import.meta.url);
const _entryFile = process.argv[1] ? resolve(process.argv[1]) : '';
const isMainModule = _thisFile === _entryFile;

if (isMainModule) {
  // Load dotenv before running
  try {
    await import('dotenv/config');
  } catch {
    // dotenv not available — rely on env vars being set externally
  }
  main().catch(err => {
    console.error(`Fatal error: ${err.message}`);
    process.exit(1);
  });
}
