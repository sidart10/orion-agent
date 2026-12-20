#!/usr/bin/env node

import { fileURLToPath } from 'url';
import { dirname, join, resolve } from 'path';
import {
  VALID_MODES,
  discoverPacks,
  formatDryRun,
  formatPackList,
  selectPacks,
  selectScenarios,
} from './lib/pack-loader.mjs';
import { buildFixtureEnvironment } from './lib/fixture-environment.mjs';
import { JsonlReportWriter, serializeError } from './lib/report-writer.mjs';

export class CliUsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CliUsageError';
    this.code = 'CLI_USAGE_ERROR';
  }
}

function readFlagValue(argv, index, flag) {
  const value = argv[index + 1];
  if (!value || value.startsWith('--')) {
    throw new CliUsageError(`${flag} requires a value`);
  }
  return value;
}

export function parseArgs(argv = []) {
  const args = {
    listPacks: false,
    dryRun: false,
    pack: null,
    mode: 'ci',
    scenario: null,
    help: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    switch (arg) {
      case '--list-packs':
        args.listPacks = true;
        break;
      case '--dry-run':
        args.dryRun = true;
        break;
      case '--pack':
        args.pack = readFlagValue(argv, index, arg);
        index += 1;
        break;
      case '--mode':
        args.mode = readFlagValue(argv, index, arg);
        index += 1;
        break;
      case '--scenario':
        args.scenario = readFlagValue(argv, index, arg);
        index += 1;
        break;
      case '--help':
      case '-h':
        args.help = true;
        break;
      default:
        throw new CliUsageError(`Unknown argument: ${arg}`);
    }
  }

  if (!VALID_MODES.includes(args.mode)) {
    throw new CliUsageError(`--mode must be one of ${VALID_MODES.join(', ')}`);
  }

  return args;
}

export function formatHelp() {
  return [
    '',
    'Usage: node evals/release-gates/run.mjs [options]',
    '',
    'Options:',
    '  --list-packs                         List available eval packs',
    '  --dry-run                            Resolve packs/scenarios without model calls',
    '  --pack <id>                          Select one pack',
    `  --mode <${VALID_MODES.join('|')}>      Select run mode (default: ci)`,
    '  --scenario <id>                      Select one scenario from selected packs',
    '  --help                               Show this help',
    '',
  ].join('\n');
}

function write(stream, text) {
  if (stream && typeof stream.write === 'function') {
    stream.write(text);
  }
}

async function createFixturePlans({ packs, writer, baseTempDir }) {
  const fixturePlans = [];

  for (const pack of packs) {
    if (!pack.requires.fixtureVault) {
      continue;
    }

    const fixture = await buildFixtureEnvironment({
      baseDir: baseTempDir,
      runId: writer.runId,
      packId: pack.id,
    });

    fixturePlans.push({
      packId: pack.id,
      fixtureIdentity: fixture.fixtureIdentity,
    });

    await writer.writeRecord('fixtureEnvironment', {
      status: 'created',
      packId: pack.id,
      fixtureIdentity: fixture.fixtureIdentity,
    });

    await fixture.cleanup();
  }

  return fixturePlans;
}

export async function runDryRun({ mode, packs, scenarios, writer, baseTempDir }) {
  await writer.writeRecord('runStart', {
    status: 'dry-run',
    mode,
    packIds: packs.map((pack) => pack.id),
    scenarioIds: scenarios.map((scenario) => scenario.id),
  });

  const fixturePlans = await createFixturePlans({ packs, writer, baseTempDir });

  for (const scenario of scenarios) {
    await writer.writeRecord('scenarioResult', {
      status: 'skipped',
      reason: 'dry-run',
      mode,
      packId: scenario.packId,
      scenarioId: scenario.id,
      scenarioName: scenario.name,
    });
  }

  await writer.writeSummary({
    status: 'dry-run',
    mode,
    packs: packs.length,
    scenarios: scenarios.length,
    fixtureEnvironments: fixturePlans.length,
  });

  return formatDryRun({ mode, packs, scenarios });
}

function formatError(error) {
  const serialized = serializeError(error);
  return serialized?.message || String(error);
}

export async function main(_deps = {}) {
  const filename = _deps.__filename || fileURLToPath(import.meta.url);
  const scriptDir = _deps.scriptDir || dirname(filename);
  const stdout = _deps.stdout || process.stdout;
  const stderr = _deps.stderr || process.stderr;
  const argv = _deps.argv || process.argv.slice(2);
  const reportsDir = _deps.reportsDir || join(scriptDir, 'reports');
  const packsDir = _deps.packsDir || join(scriptDir, 'packs');
  const writer = _deps.writer || new JsonlReportWriter({
    reportsDir,
    runId: _deps.runId,
    now: _deps.now,
  });

  let args = null;

  try {
    args = parseArgs(argv);

    if (args.help) {
      write(stdout, formatHelp());
      return 0;
    }

    const packs = await discoverPacks({ packsDir });

    if (args.listPacks) {
      write(stdout, formatPackList(packs));
      await writer.writeRecord('packList', {
        status: 'listed',
        packIds: packs.map((pack) => pack.id),
      });
      return 0;
    }

    const selectedPacks = selectPacks(packs, { pack: args.pack, mode: args.mode });
    const selectedScenarios = selectScenarios(selectedPacks, {
      scenario: args.scenario,
      mode: args.mode,
    });

    if (args.dryRun) {
      const output = await runDryRun({
        mode: args.mode,
        packs: selectedPacks,
        scenarios: selectedScenarios,
        writer,
        baseTempDir: _deps.baseTempDir,
      });
      write(stdout, output);
      return 0;
    }

    throw new CliUsageError('Phase 1 supports --list-packs and --dry-run only; live runtime/model execution is not implemented yet.');
  } catch (error) {
    try {
      await writer.writeFailure(error, {
        args,
        argv,
        packsDir: resolve(packsDir),
      });
    } catch (reportError) {
      write(stderr, `Failed to write release-gates failure report: ${formatError(reportError)}\n`);
    }

    write(stderr, `${formatError(error)}\n`);
    return 1;
  }
}

const executedPath = process.argv[1] ? resolve(process.argv[1]) : null;
if (executedPath && fileURLToPath(import.meta.url) === executedPath) {
  const exitCode = await main();
  process.exitCode = exitCode;
}
