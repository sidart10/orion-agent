export function normalizeVaultIndexProposal(raw) {
  const proposal = raw && typeof raw === 'object' ? raw : {};
  return {
    index: {
      summary: typeof proposal.index?.summary === 'string' ? proposal.index.summary : '',
      sections: Array.isArray(proposal.index?.sections) ? proposal.index.sections : [],
    },
    log: {
      events: Array.isArray(proposal.log?.events) ? proposal.log.events : [],
    },
    meta: proposal.meta && typeof proposal.meta === 'object' ? proposal.meta : {},
  };
}

export const normalizeProposal = normalizeVaultIndexProposal;

export function validateProposalShape(raw) {
  const errors = [];
  const proposal = normalizeVaultIndexProposal(raw);

  if (!proposal.index.summary.trim()) {
    errors.push('index.summary is required');
  }
  if (!Array.isArray(proposal.index.sections)) {
    errors.push('index.sections must be an array');
  }

  for (const [sectionIndex, section] of proposal.index.sections.entries()) {
    if (!section || typeof section !== 'object') {
      errors.push(`index.sections[${sectionIndex}] must be an object`);
      continue;
    }
    if (typeof section.heading !== 'string' || !section.heading.trim()) {
      errors.push(`index.sections[${sectionIndex}].heading is required`);
    }
    if (!Array.isArray(section.items)) {
      errors.push(`index.sections[${sectionIndex}].items must be an array`);
      continue;
    }
    for (const [itemIndex, item] of section.items.entries()) {
      if (typeof item?.title !== 'string' || !item.title.trim()) {
        errors.push(`index.sections[${sectionIndex}].items[${itemIndex}].title is required`);
      }
      if (typeof item?.path !== 'string' || !item.path.trim()) {
        errors.push(`index.sections[${sectionIndex}].items[${itemIndex}].path is required`);
      }
      if (!Array.isArray(item?.evidenceIds) || item.evidenceIds.length === 0) {
        errors.push(`index.sections[${sectionIndex}].items[${itemIndex}].evidenceIds is required`);
      }
    }
  }

  if (!Array.isArray(proposal.log.events)) {
    errors.push('log.events must be an array');
  }

  return { valid: errors.length === 0, errors, proposal };
}
