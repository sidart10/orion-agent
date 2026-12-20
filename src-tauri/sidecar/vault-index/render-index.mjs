import { createHash } from 'node:crypto';

export const CONTENTS_START_RE = /<!--\s*orion:contents:start\b[\s\S]*?-->/m;
export const CONTENTS_END_RE = /<!--\s*orion:contents:end\s*-->/m;

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

function cleanLine(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function renderItem(item) {
  const title = cleanLine(item.title);
  const path = cleanLine(item.path);
  const description = cleanLine(item.description);
  return `- [${title}](${path})${description ? ` - ${description}` : ''}`;
}

export function renderIndexManagedRegion(proposal, evidencePacket, options = {}) {
  const model = options.model || proposal.meta?.model || 'unknown';
  const body = [
    '## Contents',
    '',
    cleanLine(proposal.index.summary),
    '',
    ...proposal.index.sections.flatMap((section) => [
      `### ${cleanLine(section.heading)}`,
      '',
      ...(section.items || []).map(renderItem),
      '',
    ]),
  ].join('\n').replace(/\n{3,}/g, '\n\n').trim();

  const hash = `sha256:${sha256(body)}`;
  const evidence = evidencePacket.evidenceHash || 'unknown';
  return [
    `<!-- orion:contents:start hash="${hash}" model="${model}" evidence="${evidence}" -->`,
    body,
    '<!-- orion:contents:end -->',
    '',
  ].join('\n');
}

export function upsertIndexManagedRegion(existing, managedRegion) {
  const text = String(existing || '');
  const start = text.search(CONTENTS_START_RE);
  const end = text.search(CONTENTS_END_RE);
  if (start >= 0 && end >= start) {
    const endMatch = text.slice(end).match(CONTENTS_END_RE);
    const closeEnd = end + endMatch.index + endMatch[0].length;
    const suffix = text.slice(closeEnd);
    return `${text.slice(0, start).replace(/\s*$/, '\n\n')}${managedRegion}${suffix.trim() ? suffix.replace(/^\s*/, '\n') : ''}`;
  }
  return `${text.replace(/\s*$/, '\n\n')}${managedRegion}`;
}
