import { createHash } from 'node:crypto';

const LOG_EVENT_RE = /<!--\s*orion:log-event\b[^>]*id="([^"]+)"[^>]*-->/g;

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

export function extractExistingLogEventIds(text) {
  return new Set([...String(text || '').matchAll(LOG_EVENT_RE)].map((match) => match[1]));
}

function cleanLine(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

export function renderLogDocument(bundleName, proposal, evidencePacket, existing = '') {
  const existingIds = extractExistingLogEventIds(existing);
  const events = (proposal.log?.events || [])
    .filter((event) => !existingIds.has(event.eventId))
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));

  if (events.length === 0) return existing || '';

  const byDate = new Map();
  for (const event of events) {
    const date = event.date || new Date().toISOString().slice(0, 10);
    if (!byDate.has(date)) byDate.set(date, []);
    byDate.get(date).push(event);
  }

  const rendered = [`# ${bundleName} Log`, ''];
  for (const [date, dateEvents] of byDate) {
    rendered.push(`## ${date}`, '');
    for (const event of dateEvents) {
      const evidence = evidencePacket.evidenceHash || sha256(JSON.stringify(event));
      rendered.push(`<!-- orion:log-event id="${event.eventId}" evidence="${evidence}" -->`);
      rendered.push(`- **${cleanLine(event.kind)}**: ${cleanLine(event.text)}`);
    }
    rendered.push('');
  }

  if (!existing.trim()) return rendered.join('\n').replace(/\n{3,}/g, '\n\n');
  return `${rendered.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n\n${existing.trim()}\n`;
}
