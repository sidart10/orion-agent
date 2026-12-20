import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { validateVaultIndexProposal } from './proposal-validator.mjs';
import { renderIndexManagedRegion, upsertIndexManagedRegion } from './render-index.mjs';
import { renderLogDocument } from './render-log.mjs';
import { scanBundle } from './scanner.mjs';
import { buildVaultIndexEvidencePacket } from './evidence-packet.mjs';

function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function atomicWrite(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, content, 'utf-8');
  renameSync(tmp, path);
}

function backupFile(vaultRoot, filePath) {
  if (!existsSync(filePath)) return null;
  const backupRoot = join(vaultRoot, '.orion', 'backups', 'vault-index-maintenance', timestamp());
  mkdirSync(backupRoot, { recursive: true });
  const backupPath = join(backupRoot, filePath.split('/').at(-1));
  writeFileSync(backupPath, readFileSync(filePath));
  return backupPath;
}

export function planVaultIndexRepair({ scan, evidencePacket, proposal, includeLog = false }) {
  const validation = validateVaultIndexProposal(proposal, evidencePacket, { includeLog });
  if (!validation.valid) {
    return { valid: false, errors: validation.errors, changes: [] };
  }

  const indexPath = join(scan.bundle.absPath, 'index.md');
  const currentIndex = existsSync(indexPath) ? readFileSync(indexPath, 'utf-8') : '';
  const managed = renderIndexManagedRegion(validation.proposal, evidencePacket);
  const nextIndex = upsertIndexManagedRegion(currentIndex, managed);
  const changes = [];
  if (nextIndex !== currentIndex) {
    changes.push({ path: indexPath, kind: existsSync(indexPath) ? 'update' : 'create', content: nextIndex });
  }

  if (includeLog && validation.proposal.log.events.length > 0) {
    const logPath = join(scan.bundle.absPath, 'log.md');
    const currentLog = existsSync(logPath) ? readFileSync(logPath, 'utf-8') : '';
    const nextLog = renderLogDocument(scan.bundle.name, validation.proposal, evidencePacket, currentLog);
    if (nextLog !== currentLog) {
      changes.push({ path: logPath, kind: existsSync(logPath) ? 'update' : 'create', content: nextLog });
    }
  }

  return { valid: true, errors: [], changes, validation };
}

export function applyVaultIndexRepair({ vaultRoot, scan, evidencePacket, proposal, includeLog = false, dryRun = true }) {
  const plan = planVaultIndexRepair({ scan, evidencePacket, proposal, includeLog });
  if (!plan.valid || dryRun) return { ...plan, dryRun, written: [] };

  const written = [];
  for (const change of plan.changes) {
    const backupPath = backupFile(vaultRoot, change.path);
    atomicWrite(change.path, change.content);
    written.push({ path: change.path, kind: change.kind, backupPath });
  }
  return { ...plan, dryRun: false, written };
}

export function reconcileVaultIndex(options) {
  const result = applyVaultIndexRepair({
    vaultRoot: options.scan?.vaultRoot,
    scan: options.scan,
    evidencePacket: options.evidencePacket,
    proposal: options.proposal,
    includeLog: options.includeLog,
    dryRun: options.dryRun || !options.write,
  });
  return {
    ok: result.valid,
    changed: (result.changes || []).length > 0,
    ...result,
  };
}

export async function repairVaultIndexBundle(bundlePath, options = {}) {
  const vaultRoot = options.vaultRoot || bundlePath;
  const scan = await scanBundle(bundlePath, { vaultRoot });
  const evidencePacket = options.evidence || buildVaultIndexEvidencePacket(scan, { events: options.eventFacts || [] });
  const proposal = options.proposal;
  if (!proposal) throw new Error('repairVaultIndexBundle requires a proposal');

  const validation = options.validate === false
    ? { valid: true, errors: [], proposal }
    : validateVaultIndexProposal(proposal, evidencePacket, { includeLog: options.includeLog });
  if (!validation.valid) {
    return { changed: false, valid: false, validation, writes: [] };
  }

  const result = applyVaultIndexRepair({
    vaultRoot,
    scan,
    evidencePacket,
    proposal: validation.proposal || proposal,
    includeLog: options.includeLog,
    dryRun: options.dryRun || !options.write,
  });
  return {
    changed: (result.changes || []).length > 0,
    valid: true,
    dryRun: result.dryRun,
    writes: result.dryRun ? result.changes || [] : result.written || [],
  };
}
