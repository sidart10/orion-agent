import type { ToolSource } from './toolCatalog';

type CatalogState = NonNullable<ToolSource['catalog']>;

export type ConnectorUxState =
  'ready' | 'registered_client' | 'api_key' | 'local_setup' | 'endpoint_pending' | 'coming_soon';

export type ConnectorBrowseFilterKey =
  'all' | 'ready' | 'oauth' | 'api_key' | 'local' | 'registered_client';

export const CONNECTOR_BROWSE_FILTERS: {
  key: ConnectorBrowseFilterKey;
  label: string;
}[] = [
  { key: 'all', label: 'All' },
  { key: 'ready', label: 'Ready' },
  { key: 'oauth', label: 'OAuth' },
  { key: 'api_key', label: 'API key' },
  { key: 'local', label: 'Local' },
  { key: 'registered_client', label: 'Needs client' },
];

export function connectorUxState(cat: CatalogState): ConnectorUxState {
  if (cat.addable) return 'ready';
  if (cat.maturity === 'needs-endpoint') return 'endpoint_pending';
  if (cat.transport === 'stdio') return 'local_setup';
  if (cat.auth === 'apikey') return 'api_key';
  if (cat.auth === 'oauth' && !cat.dcr) return 'registered_client';
  return 'coming_soon';
}

export function connectorUxLabel(cat: CatalogState): string {
  switch (connectorUxState(cat)) {
    case 'ready':
      return 'Ready to connect';
    case 'registered_client':
      return 'Needs registered OAuth client';
    case 'api_key':
      return 'Needs API key';
    case 'local_setup':
      return 'Local setup required';
    case 'endpoint_pending':
      return 'Endpoint pending';
    case 'coming_soon':
    default:
      return 'Coming soon';
  }
}

export function connectorUxReason(cat: CatalogState): string {
  switch (connectorUxState(cat)) {
    case 'ready':
      return 'This connector can be added from the catalog.';
    case 'registered_client':
      return 'This service needs a registered OAuth client before Orion can sign in; anonymous auto-registration is not available yet.';
    case 'api_key':
      return 'This connector needs your own API key before Orion can add it.';
    case 'local_setup':
      return 'This local MCP server needs a command and risk review before Orion can add it from Browse.';
    case 'endpoint_pending':
      return "Orion will resolve this connector's endpoint before it becomes addable.";
    case 'coming_soon':
    default:
      return 'This connector is not available to add yet.';
  }
}

export function connectorTriggerLabel(cat: CatalogState): string {
  if (!cat.addable) return connectorUxLabel(cat);
  switch (cat.auth) {
    case 'oauth':
      return 'OAuth';
    case 'apikey':
      return 'Your key';
    default:
      return 'Connect';
  }
}

export function matchesConnectorBrowseFilter(
  cat: CatalogState,
  filter: ConnectorBrowseFilterKey,
): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'ready':
      return cat.addable;
    case 'oauth':
      return cat.auth === 'oauth';
    case 'api_key':
      return cat.auth === 'apikey';
    case 'local':
      return cat.transport === 'stdio';
    case 'registered_client':
      return connectorUxState(cat) === 'registered_client';
  }
}
