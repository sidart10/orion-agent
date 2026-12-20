import {
  isSecretLikePath,
  isSessionLogLikePath,
  isVaultIndexLogPath,
  normalizeRelativePath,
} from './ignore-rules.mjs';
import {
  collectEvidenceIds,
  collectEvidencePaths,
} from './evidence-packet.mjs';
import { validateProposalShape } from './proposal-schema.mjs';

const SESSION_REFERENCE_RE = /(\.orion\/logs|session-logs?|chat[-_\s]?history|transcripts?|lifecycle[-_\s]?cache)/i;

function normalizeProposalPath(path, evidencePacket) {
  const clean = normalizeRelativePath(String(path || '').replace(/^\.\//, ''));
  if (clean && !clean.startsWith(`${evidencePacket.bundle.path}/`) && evidencePacket.bundle.path !== '.') {
    return normalizeRelativePath(`${evidencePacket.bundle.path}/${clean}`);
  }
  return clean || '.';
}

function textContainsForbiddenSource(value) {
  return typeof value === 'string' && SESSION_REFERENCE_RE.test(value);
}

export function validateVaultIndexProposal(rawProposal, evidencePacket, options = {}) {
  const errors = [];
  const warnings = [];
  const shape = validateProposalShape(rawProposal);
  const proposal = shape.proposal;
  errors.push(...shape.errors);

  const evidenceIds = collectEvidenceIds(evidencePacket);
  const evidencePaths = collectEvidencePaths(evidencePacket);
  const includeLog = Boolean(options.includeLog);

  if (textContainsForbiddenSource(proposal.index.summary)) {
    errors.push('index.summary references a forbidden session-log/transcript source');
  }

  for (const [sectionIndex, section] of proposal.index.sections.entries()) {
    if (textContainsForbiddenSource(section.heading)) {
      errors.push(`index.sections[${sectionIndex}].heading references a forbidden source`);
    }
    for (const [itemIndex, item] of (section.items || []).entries()) {
      const path = normalizeProposalPath(item.path, evidencePacket);
      const loc = `index.sections[${sectionIndex}].items[${itemIndex}]`;
      if (!evidencePaths.has(path)) {
        errors.push(`${loc}.path is not present in evidence: ${item.path}`);
      }
      if (isSecretLikePath(path)) {
        errors.push(`${loc}.path is secret-like and cannot be listed`);
      }
      if (isSessionLogLikePath(path)) {
        errors.push(`${loc}.path is a session-log/transcript source`);
      }
      if (isVaultIndexLogPath(path)) {
        errors.push(`${loc}.path is a generated vault-index log and cannot be listed`);
      }
      if (textContainsForbiddenSource(item.title) || textContainsForbiddenSource(item.description)) {
        errors.push(`${loc} references a forbidden source`);
      }
      for (const evidenceId of item.evidenceIds || []) {
        if (!evidenceIds.has(evidenceId)) {
          errors.push(`${loc}.evidenceIds contains unknown evidence id: ${evidenceId}`);
        }
      }
    }
  }

  if (options.enforceIncludeLog === true && !includeLog && proposal.log.events.length > 0) {
    errors.push('log.events were proposed but includeLog is false');
  }

  for (const [eventIndex, event] of proposal.log.events.entries()) {
    const loc = `log.events[${eventIndex}]`;
    if (typeof event.eventId !== 'string' || !event.eventId.trim()) {
      errors.push(`${loc}.eventId is required`);
    }
    if (!Array.isArray(event.evidenceIds) || event.evidenceIds.length === 0) {
      errors.push(`${loc}.evidenceIds is required`);
    }
    for (const evidenceId of event.evidenceIds || []) {
      if (!evidenceIds.has(evidenceId)) {
        errors.push(`${loc}.evidenceIds contains unknown evidence id: ${evidenceId}`);
      }
    }
    for (const path of event.affectedPaths || []) {
      const normalized = normalizeProposalPath(path, evidencePacket);
      if (!evidencePaths.has(normalized)) {
        errors.push(`${loc}.affectedPaths contains unknown path: ${path}`);
      }
      if (isSecretLikePath(normalized) || isSessionLogLikePath(normalized)) {
        errors.push(`${loc}.affectedPaths contains denied path: ${path}`);
      }
      if (isVaultIndexLogPath(normalized)) {
        errors.push(`${loc}.affectedPaths contains generated vault-index log path: ${path}`);
      }
    }
    if (textContainsForbiddenSource(event.text)) {
      errors.push(`${loc}.text references a forbidden source`);
    }
  }

  if (proposal.index.sections.length === 0) {
    warnings.push('proposal has no index sections');
  }

  const structuredErrors = errors.map((error) => {
    if (typeof error !== 'string') return error;
    let code = 'VALIDATION_ERROR';
    if (/not present in evidence|unknown path|affectedPaths contains unknown path/i.test(error)) code = 'UNKNOWN_PATH';
    if (/unknown evidence|contains unknown evidence id/i.test(error)) code = 'UNKNOWN_EVIDENCE_ID';
    if (/session-log|transcript|forbidden source|chat/i.test(error)) code = 'SESSION_LOG_REFERENCE';
    if (/secret-like|denied path/i.test(error)) code = 'DENIED_REFERENCE';
    if (/vault-index log/i.test(error)) code = 'GENERATED_LOG_REFERENCE';
    if (/evidenceIds is required/i.test(error)) code = 'MISSING_EVIDENCE_ID';
    if (/summary is required|heading is required|title is required|path is required/i.test(error)) code = 'MALFORMED_PROPOSAL';
    return { code, message: error };
  });

  return {
    valid: structuredErrors.length === 0,
    errors: structuredErrors,
    warnings,
    proposal,
  };
}
