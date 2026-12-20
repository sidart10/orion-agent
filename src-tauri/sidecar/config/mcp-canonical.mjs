/**
 * Shared MCP config classifiers and validators.
 *
 * This is the sidecar/read-model half of the Wave 2 canonical MCP backend:
 * it normalizes persisted `.mcp.json` shapes without mutating them. Rust
 * remains the write-enforcement boundary for safe add/install paths.
 */

export const ENV_REF_RE = /^\$\{?[A-Za-z_][A-Za-z0-9_]*\}?$/;
const BEARER_ENV_REF_RE = /^Bearer\s+\$\{?[A-Za-z_][A-Za-z0-9_]*\}?$/i;

const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const OAUTH_SECRET_REF_RE = /^keychain:mcp-oauth-client:[a-z0-9][a-z0-9_-]{0,63}$/;

/**
 * Redact a single persisted server entry. Values in `headers`/`env` are
 * replaced: env-var references stay visible (they are pointers, not
 * secrets); anything else becomes `<redacted>` and is flagged.
 * Returns { entry, flags } — never mutates the input.
 */
export function redactServerEntry(raw) {
  const flags = [];
  const entry = { ...raw };
  for (const field of ["headers", "env"]) {
    if (raw[field] && typeof raw[field] === "object") {
      const redacted = {};
      for (const [k, v] of Object.entries(raw[field])) {
        if (typeof v === "string" && isSecretReference(v, field)) {
          redacted[k] = v;
        } else {
          redacted[k] = "<redacted>";
          if (!flags.includes("plaintext-secret")) flags.push("plaintext-secret");
        }
      }
      entry[field] = redacted;
    }
  }
  if (raw.alwaysAllow !== undefined && !flags.includes("legacy-unsafe")) {
    flags.push("legacy-unsafe");
  }
  return { entry, flags };
}

/** Classify transport from the persisted entry (Decision 10: no silent default). */
export function classifyTransport(raw) {
  if (raw.command) return { transport: "stdio", implicit: false };
  const declared = raw.type || raw.transport;
  if (declared === "http" || declared === "sse" || declared === "stdio") {
    return { transport: declared, implicit: false };
  }
  if (raw.url) {
    return { transport: "unprobed", implicit: true };
  }
  return { transport: "unknown", implicit: false };
}

/** Classify auth from the persisted entry shape. */
export function classifyAuth(raw) {
  if (raw.auth === "oauth" && raw.oauthClient) return "oauth-registered";
  if (raw.auth === "oauth") return "oauth-dcr";
  if (raw.headers && Object.keys(raw.headers).length > 0) return "apikey-header";
  if (raw.command && raw.env && Object.keys(raw.env).length > 0) return "apikey-env";
  if (raw.url || raw.command) return "none";
  return "unknown";
}

export function extractEnvRefs(raw) {
  const refs = [];
  const text = JSON.stringify(raw || {});
  for (const match of text.matchAll(/\$\{[A-Za-z_][A-Za-z0-9_]*\}/g)) refs.push(match[0]);
  for (const match of text.matchAll(/(^|[^A-Za-z0-9_])\$[A-Z_][A-Z0-9_]*/g)) {
    refs.push(match[0].trim().replace(/^[^$]*/, ""));
  }
  return [...new Set(refs)];
}

export function envNameFromRef(ref) {
  return ref.replace(/^\$\{?|\}?$/g, "");
}

export function normalizeServerEntry(name, raw, source = "unknown") {
  const { transport } = classifyTransport(raw);
  const authClass = classifyAuth(raw);
  const { entry, flags } = redactServerEntry(raw);
  const record = {
    slug: name,
    source,
    transport,
    authClass,
    flags,
    disabled: raw.disabled === true,
    chatEnabled: raw.chatEnabled !== false,
    enabledTools: raw.enabledTools,
    disabledTools: raw.disabledTools,
    headers: entry.headers,
    env: entry.env,
    secretRefs: collectSecretRefs(raw),
    health: {
      lastProbeAt: null,
      status: null,
      reason: null,
    },
    exposure: {
      claude: { exposed: false, reason: "not-evaluated" },
      pi: { mode: "excluded", reason: "not-evaluated" },
    },
    provenance: raw.provenance || null,
  };

  if (raw.url) record.endpoint = raw.url;
  if (raw.command) {
    record.installRecipe = {
      command: raw.command,
      args: Array.isArray(raw.args) ? raw.args : [],
    };
  }
  if (raw.oauthClient) record.oauthClient = raw.oauthClient;
  return record;
}

export function validateServerEntry(name, raw) {
  const errors = [];
  if (!SLUG_RE.test(name)) {
    errors.push({
      field: "name",
      code: "invalid-slug",
      message: "MCP server name must match ^[a-z0-9][a-z0-9_-]{0,63}$.",
    });
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    errors.push({ field: "entry", code: "invalid-entry", message: "MCP server entry must be an object." });
    return { ok: false, errors };
  }

  const hasUrl = typeof raw.url === "string" && raw.url.trim().length > 0;
  const hasCommand = typeof raw.command === "string" && raw.command.trim().length > 0;
  if (hasUrl && hasCommand) {
    errors.push({
      field: "entry",
      code: "ambiguous-transport",
      message: "MCP server entry cannot define both url and command.",
    });
  }
  if (!hasUrl && !hasCommand) {
    errors.push({
      field: "entry",
      code: "missing-endpoint-or-command",
      message: "MCP server entry must define either url for remote transport or command for stdio.",
    });
  }

  if (hasUrl) validateRemote(raw, errors);
  if (raw.command !== undefined && !hasCommand) {
    errors.push({ field: "command", code: "missing-command", message: "stdio MCP servers require a non-empty command." });
  }
  validateSecretFields(raw, errors);
  validateOAuthClient(raw, errors);

  return errors.length === 0 ? { ok: true } : { ok: false, errors };
}

function validateRemote(raw, errors) {
  const type = raw.type || raw.transport;
  if (type !== "http" && type !== "sse") {
    errors.push({
      field: "type",
      code: "missing-explicit-transport",
      message: "Remote MCP servers must explicitly set type to 'http' or 'sse'.",
    });
  }
  try {
    const url = new URL(raw.url);
    const isLocalhost = ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && isLocalhost)) {
      errors.push({
        field: "url",
        code: "insecure-url",
        message: "Remote MCP URLs must use https, except http localhost development endpoints.",
      });
    }
  } catch {
    errors.push({ field: "url", code: "invalid-url", message: "Remote MCP url must be a valid URL." });
  }
}

function validateSecretFields(raw, errors) {
  for (const field of ["headers", "env"]) {
    const values = raw[field];
    if (!values || typeof values !== "object") continue;
    for (const [key, value] of Object.entries(values)) {
      if (typeof value === "string" && isSecretReference(value, field)) continue;
      errors.push({
        field: `${field}.${key}`,
        code: "plaintext-secret",
        message: "Secrets must be stored through the keychain-backed connector credential flow and referenced by env var.",
      });
    }
  }
}

function isSecretReference(value, field) {
  const trimmed = value.trim();
  if (ENV_REF_RE.test(trimmed)) return true;
  return field === "headers" && BEARER_ENV_REF_RE.test(trimmed);
}

function validateOAuthClient(raw, errors) {
  if (raw.oauthClient === undefined) return;
  const client = raw.oauthClient;
  if (!client || typeof client !== "object" || Array.isArray(client)) {
    errors.push({ field: "oauthClient", code: "invalid-oauth-client", message: "oauthClient must be an object." });
    return;
  }
  if (typeof client.clientId !== "string" || client.clientId.trim().length === 0) {
    errors.push({ field: "oauthClient.clientId", code: "missing-client-id", message: "oauthClient.clientId is required." });
  }
  if (client.scopes !== undefined && (!Array.isArray(client.scopes) || client.scopes.some((s) => typeof s !== "string"))) {
    errors.push({ field: "oauthClient.scopes", code: "invalid-scopes", message: "oauthClient.scopes must be an array of strings." });
  }
  if (client.redirect !== undefined && client.redirect !== "loopback") {
    errors.push({ field: "oauthClient.redirect", code: "invalid-redirect", message: "oauthClient.redirect must be 'loopback'." });
  }
  if (typeof client.secretRef !== "string" || !OAUTH_SECRET_REF_RE.test(client.secretRef)) {
    errors.push({
      field: "oauthClient.secretRef",
      code: "invalid-secret-ref",
      message: "oauthClient.secretRef must be keychain:mcp-oauth-client:<slug>.",
    });
  }
}

function collectSecretRefs(raw) {
  const refs = [];
  if (raw.oauthClient?.secretRef) refs.push(raw.oauthClient.secretRef);
  for (const ref of extractEnvRefs(raw)) {
    const name = envNameFromRef(ref);
    if (name.startsWith("ORION_CONNECTOR_MCP_")) refs.push(`env:${name}`);
  }
  return [...new Set(refs)];
}
