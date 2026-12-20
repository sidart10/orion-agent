import { describe, expect, it } from 'vitest';
import {
  connectorTriggerLabel,
  connectorUxLabel,
  connectorUxReason,
  connectorUxState,
  matchesConnectorBrowseFilter,
} from '@/lib/studio/connectorUxState';
import type { ToolSource } from '@/lib/studio/toolCatalog';

type Catalog = NonNullable<ToolSource['catalog']>;

const base: Catalog = {
  endpoint: 'https://example.com/mcp',
  transport: 'http',
  auth: 'oauth',
  dcr: true,
  maturity: 'stable',
  category: 'Productivity',
  docsUrl: null,
  mutating: null,
  addable: true,
};

function cat(overrides: Partial<Catalog>): Catalog {
  return { ...base, ...overrides };
}

describe('connectorUxState', () => {
  it('labels ready connectors by their add flow', () => {
    const oauth = cat({ auth: 'oauth', dcr: true, addable: true });
    const apiKey = cat({ auth: 'apikey', addable: true });

    expect(connectorUxState(oauth)).toBe('ready');
    expect(connectorUxLabel(oauth)).toBe('Ready to connect');
    expect(connectorTriggerLabel(oauth)).toBe('OAuth');
    expect(connectorTriggerLabel(apiKey)).toBe('Your key');
    expect(matchesConnectorBrowseFilter(oauth, 'ready')).toBe(true);
    expect(matchesConnectorBrowseFilter(oauth, 'oauth')).toBe(true);
  });

  it('calls out OAuth endpoints that require a registered client', () => {
    const googleStyle = cat({ addable: false, auth: 'oauth', dcr: false });

    expect(connectorUxState(googleStyle)).toBe('registered_client');
    expect(connectorUxLabel(googleStyle)).toBe('Needs registered OAuth client');
    expect(connectorTriggerLabel(googleStyle)).toBe('Needs registered OAuth client');
    expect(connectorUxReason(googleStyle)).toMatch(/registered OAuth client/i);
    expect(matchesConnectorBrowseFilter(googleStyle, 'registered_client')).toBe(true);
    expect(matchesConnectorBrowseFilter(googleStyle, 'oauth')).toBe(true);
  });

  it('separates API-key and local-stdio setup filters', () => {
    const keyRow = cat({ addable: false, auth: 'apikey' });
    const localRow = cat({
      addable: false,
      transport: 'stdio',
      auth: 'none',
      endpoint: null,
    });

    expect(connectorUxState(keyRow)).toBe('api_key');
    expect(connectorUxLabel(keyRow)).toBe('Needs API key');
    expect(matchesConnectorBrowseFilter(keyRow, 'api_key')).toBe(true);

    expect(connectorUxState(localRow)).toBe('local_setup');
    expect(connectorUxLabel(localRow)).toBe('Local setup required');
    expect(matchesConnectorBrowseFilter(localRow, 'local')).toBe(true);
  });
});
