import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { getConfig } from '../config.mjs';
import { exitWithError, exitWithUsage } from '../errors.mjs';
import { output } from '../output.mjs';
import { buildVaultIndexEvidencePacket } from '../../vault-index/evidence-packet.mjs';
import { buildLogEventsFromSnapshotDiff } from '../../vault-index/log-events.mjs';
import { proposeVaultIndexMaintenance } from '../../vault-index/proposal-runner.mjs';
import { applyVaultIndexRepair, planVaultIndexRepair } from '../../vault-index/reconcile.mjs';
import { scanVault, scanVaultBundle } from '../../vault-index/scanner.mjs';
import { buildSnapshotFromScan, diffSnapshots, loadSnapshot, saveSnapshot } from '../../vault-index/snapshot-store.mjs';
import { validateVaultIndexProposal } from '../../vault-index/proposal-validator.mjs';

const USAGE = `orion para index <doctor|propose|repair> [--path <bundle>] [--include-log] [--json]

Commands:
  doctor   Read-only deterministic bundle diagnosis.
  propose  Build a no-write proposal from bounded evidence. Add --tool <gemini|codex|claude> to call a model.
  repair   Apply a validated proposal with --dry-run or --write. Defaults to dry-run refusal unless one is explicit.

Repair options:
  --proposal-file <path>  Use an existing proposal JSON instead of calling the proposal runner.
  --dry-run              Report changes without writing.
  --write                Write managed regions after validation and backup.`;

function vaultRootFromConfig() {
  const config = getConfig();
  if (!config.vaultRoot) throw new Error('CLI config does not include vaultRoot');
  return config.vaultRoot;
}

function reportForScan(scan, evidencePacket) {
  return {
    bundle: {
      id: scan.bundle.id,
      path: scan.bundle.path,
      name: scan.bundle.name,
      entityType: scan.bundle.entityType,
      manifestPath: scan.bundle.manifest.path,
    },
    status: {
      missingManifest: scan.bundle.manifest.parseIssues.some((issue) => issue.issue === 'missing-manifest'),
      hasManagedContents: scan.bundle.manifest.hasManagedContents,
      hasLog: scan.bundle.log.exists,
      parseIssues: scan.bundle.manifest.parseIssues,
      staleManagedContents: !scan.bundle.manifest.hasManagedContents,
      sessionLogExclusion: evidencePacket.sessionLogExclusion,
    },
    counts: {
      entries: scan.entries.length,
      snippets: scan.snippets.length,
      denied: scan.denied.length,
      omittedFolders: scan.omittedFolders.length,
    },
    denied: evidencePacket.denied,
    omittedFolders: evidencePacket.omittedFolders,
    evidenceHash: evidencePacket.evidenceHash,
  };
}

async function buildScanAndEvidence(vaultRoot, flags) {
  const scan = scanVaultBundle(vaultRoot, { path: typeof flags.path === 'string' ? flags.path : undefined });
  const previous = loadSnapshot(vaultRoot, scan.bundle.id);
  const current = buildSnapshotFromScan(scan);
  const events = previous
    ? buildLogEventsFromSnapshotDiff(diffSnapshots(previous, current))
    : [];
  const evidencePacket = buildVaultIndexEvidencePacket(scan, { events });
  return { scan, evidencePacket };
}

async function handleDoctor(flags, jsonMode) {
  const vaultRoot = vaultRootFromConfig();
  if (flags.path) {
    const { scan, evidencePacket } = await buildScanAndEvidence(vaultRoot, flags);
    output({ command: 'doctor', readOnly: true, reports: [reportForScan(scan, evidencePacket)] }, jsonMode);
    return;
  }
  const reports = scanVault(vaultRoot).map((scan) => {
    const evidencePacket = buildVaultIndexEvidencePacket(scan);
    return reportForScan(scan, evidencePacket);
  });
  output({ command: 'doctor', readOnly: true, reports }, jsonMode);
}

async function handlePropose(flags, jsonMode) {
  const vaultRoot = vaultRootFromConfig();
  const { scan, evidencePacket } = await buildScanAndEvidence(vaultRoot, flags);
  const proposal = await proposeVaultIndexMaintenance({
    evidencePacket,
    tool: typeof flags.tool === 'string' ? flags.tool : undefined,
    cwd: scan.bundle.absPath,
  });
  const validation = validateVaultIndexProposal(proposal, evidencePacket, {
    includeLog: Boolean(flags['include-log']),
  });
  output({
    command: 'propose',
    readOnly: true,
    bundle: scan.bundle.path,
    evidenceHash: evidencePacket.evidenceHash,
    proposal,
    validation,
    wouldChange: validation.valid ? planVaultIndexRepair({
      scan,
      evidencePacket,
      proposal: validation.proposal,
      includeLog: Boolean(flags['include-log']),
    }).changes.map((change) => ({ path: change.path, kind: change.kind })) : [],
  }, jsonMode);
}

function readProposalFile(path) {
  return JSON.parse(readFileSync(resolve(path), 'utf-8'));
}

async function handleRepair(flags, jsonMode) {
  const dryRun = Boolean(flags['dry-run']);
  const write = Boolean(flags.write);
  if (!dryRun && !write) {
    exitWithUsage('para index repair', `${USAGE}\n\nrepair requires --dry-run or --write`, jsonMode);
  }
  const vaultRoot = vaultRootFromConfig();
  const { scan, evidencePacket } = await buildScanAndEvidence(vaultRoot, flags);
  const proposal = typeof flags['proposal-file'] === 'string'
    ? readProposalFile(flags['proposal-file'])
    : await proposeVaultIndexMaintenance({
        evidencePacket,
        tool: typeof flags.tool === 'string' ? flags.tool : undefined,
        cwd: scan.bundle.absPath,
      });
  const result = applyVaultIndexRepair({
    vaultRoot,
    scan,
    evidencePacket,
    proposal,
    includeLog: Boolean(flags['include-log']),
    dryRun: !write,
  });
  let snapshotPath = null;
  if (write && result.valid) {
    const finalScan = scanVaultBundle(vaultRoot, { path: scan.bundle.path });
    snapshotPath = saveSnapshot(vaultRoot, finalScan.bundle.id, buildSnapshotFromScan(finalScan));
  }
  output({
    command: 'repair',
    bundle: scan.bundle.path,
    evidenceHash: evidencePacket.evidenceHash,
    ...result,
    snapshotPath,
    changes: result.changes.map((change) => ({ path: change.path, kind: change.kind })),
  }, jsonMode);
}

export async function handleIndexCommand(positional, flags, jsonMode) {
  const subcommand = positional[0];
  if (!subcommand || flags.help) {
    exitWithUsage('para index', USAGE, jsonMode);
  }
  try {
    switch (subcommand) {
      case 'doctor':
        return await handleDoctor(flags, jsonMode);
      case 'propose':
        return await handlePropose(flags, jsonMode);
      case 'repair':
        return await handleRepair(flags, jsonMode);
      default:
        exitWithError(`Unknown para index command: ${subcommand}`, jsonMode);
    }
  } catch (err) {
    exitWithError(err.message || String(err), jsonMode);
  }
}
