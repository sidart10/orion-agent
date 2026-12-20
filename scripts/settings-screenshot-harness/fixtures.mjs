/**
 * Canned Tauri-IPC responses for the settings screenshot harness.
 *
 * Keys are Tauri command names (what `invoke('<cmd>')` is called with).
 * Values are plain JSON values. Unknown commands resolve to `null` and are
 * LOGGED by the harness so the fixture map can grow deliberately — every
 * settings page is built to survive null/empty IPC results (never render an
 * unwired control).
 */

export const FIXTURES = {
  // ── MCP / Connections ─────────────────────────────────────────
  list_mcp_servers: [
    {
      name: 'linear',
      serverType: 'http',
      command: null,
      args: null,
      url: 'https://mcp.linear.app/mcp',
      disabled: false,
      chatEnabled: true,
    },
    {
      name: 'slack',
      serverType: 'http',
      command: null,
      args: null,
      url: 'https://mcp.slack.com/mcp',
      disabled: false,
      chatEnabled: true,
    },
    {
      name: 'exa',
      serverType: 'stdio',
      command: 'npx',
      args: ['-y', 'exa-mcp-server'],
      url: null,
      disabled: false,
      chatEnabled: true,
    },
    {
      name: 'paused-server',
      serverType: 'http',
      command: null,
      args: null,
      url: 'https://mcp.example.com/paused',
      disabled: true,
      chatEnabled: false,
    },
  ],
  list_oauth_status: [
    { server: 'linear', status: 'connected', expiresAt: '2026-08-01T00:00:00Z' },
    { server: 'slack', status: 'needs_auth' },
  ],

  // ── Preferences (generic k/v — most sections read these) ─────
  get_preference: null,
  get_all_preferences: {},
  set_preference: null,

  // ── Data page ─────────────────────────────────────────────────
  // Shape MUST match src/lib/ipc/vault.ts::VaultStats — DataSection guards
  // against null but a truthy object missing `buckets` crashes to the root
  // error boundary (2026-07-03: the old flat shape here did exactly that).
  get_vault_stats: {
    vaultRoot: '/Users/you/Orion/vaults/abc123',
    totalBytes: 148897792,
    totalFiles: 1204,
    buckets: [
      { name: 'Projects', bytes: 62914560, files: 512 },
      { name: 'Areas', bytes: 20971520, files: 96 },
      { name: 'Resources', bytes: 41943040, files: 340 },
      { name: 'Archive', bytes: 18874368, files: 201 },
      { name: 'Inbox', bytes: 2097152, files: 31 },
      { name: '.orion', bytes: 2097152, files: 24 },
    ],
  },

  // ── Billing / Usage (shapes: src/lib/ipc/billing.ts) ──────────
  get_subscription_status: {
    subscribed: true,
    status: 'active',
    balance: { credits: 82, included: 300 },
    period: { start: 1780531200000, end: 1783209600000 },
    tier: 'pro',
  },
  get_usage_balance: {
    creditsRemaining: 82,
    creditsIncluded: 300,
    creditsUsed: 218,
    costUsd: 2.18,
    isOverage: false,
    overageCredits: 0,
    overageCostUsd: 0,
  },
  get_usage_summary: {
    period: { start: 1780531200000, end: 1783209600000 },
    byProvider: [
      { provider: 'anthropic', total_input: 1842000, total_output: 96000, total_credits: 152, total_cost: 1.52, request_count: 214 },
      { provider: 'google', total_input: 512000, total_output: 40000, total_credits: 66, total_cost: 0.66, request_count: 58 },
    ],
    byModel: [
      { model: 'claude-sonnet-4-5', provider: 'anthropic', total_input: 1520000, total_output: 80000, total_credits: 120, total_cost: 1.2, request_count: 180 },
      { model: 'claude-haiku-4-5-20251001', provider: 'anthropic', total_input: 322000, total_output: 16000, total_credits: 32, total_cost: 0.32, request_count: 34 },
      { model: 'google/gemini-3-pro-preview', provider: 'google', total_input: 512000, total_output: 40000, total_credits: 66, total_cost: 0.66, request_count: 58 },
    ],
  },
  get_model_metadata: {
    models: [
      { id: 'claude-sonnet-4-5', displayName: 'Claude Sonnet 4.5', category: 'standard', provider: 'anthropic', billingType: 'pooled' },
      { id: 'claude-haiku-4-5-20251001', displayName: 'Claude Haiku 4.5', category: 'fast', provider: 'anthropic', billingType: 'pooled' },
      { id: 'google/gemini-3-pro-preview', displayName: 'Gemini 3 Pro', category: 'standard', provider: 'google', billingType: 'pooled' },
    ],
  },
  get_extra_usage_settings: {
    extra_usage_enabled: true,
    auto_reload_threshold: 20,
    auto_reload_amount: 25,
    monthly_spend_limit: 100,
    monthly_reload_total: 25,
    reload_failures: 0,
    has_payment_method: true,
  },
  get_credit_transactions: {
    transactions: [
      { type: 'auto_reload', credits: 90, amount_usd: 25, status: 'succeeded', error_message: null, created_at: '2026-06-12T09:15:00Z' },
      { type: 'purchase', credits: 190, amount_usd: 50, status: 'succeeded', error_message: null, created_at: '2026-05-28T17:40:00Z' },
    ],
  },
  get_billing_invoices: {
    invoices: [
      { id: 'in_1', date: '2026-06-04', description: 'Orion Pro', amount_usd: 29, status: 'paid', invoice_url: 'https://example.com', pdf_url: null },
      { id: 'in_2', date: '2026-05-04', description: 'Orion Pro', amount_usd: 29, status: 'paid', invoice_url: 'https://example.com', pdf_url: null },
    ],
  },

  // ── Design systems ────────────────────────────────────────────
  list_design_systems: [
    { slug: 'orion-house', name: 'Orion House', category: 'Editorial' },
    { slug: 'swiss-red', name: 'Swiss Red', category: 'Modernist' },
    { slug: 'terracotta', name: 'Terracotta', category: 'Warm' },
  ],
  list_pending_design_systems: [],
  get_design_system_default: 'orion-house',

  // ── Misc commands settings pages touch ────────────────────────
  list_agents: [],
  get_app_version: '0.9.0',
  clear_firebase_auth: null,

  // Read by AboutSection and by the Activity subsection of AiAccountsSection
  // through credentialsGetAuditLog (src/lib/ipc/credentials.ts), which types
  // the result as CredentialAuditEntry[]. Keep it an array.
  credentials_get_audit_log: [],
}
