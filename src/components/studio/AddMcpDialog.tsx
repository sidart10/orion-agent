/**
 * AddMcpDialog — the Studio Tools "+ Add" → "MCP server" dialog. Reuses the
 * existing data layer (`addMcpServerEntry`) but supports BOTH server kinds the
 * runtime accepts:
 *
 *   Remote (http/sse) — a URL + optional OAuth client id/secret → headers.
 *     Transport defaults to `http` (Streamable HTTP) — the modern MCP remote
 *     transport. `sse` is a legacy opt-in for older servers; as of P1a both
 *     transports carry the OAuth authProvider (external-mcp-manager + the
 *     OAuthSingleton transport factory).
 *   Local  (stdio)    — a command + args (+ optional env), the common npx form.
 *
 * The Settings → Connected Services AddMcpServerDialog is remote-only; this is
 * the Studio-native, two-mode equivalent (round-2 F1=B: build new Studio
 * components that reuse the DATA LAYER, leave the Settings managers intact).
 * On success it writes the entry into the vault's .mcp.json and calls onAdded()
 * so the Tools tab refreshes and the server appears in the External MCP section.
 */

"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { addMcpServerEntry, listMcpServers } from "@/lib/ipc/mcp";
import { checkBinaryOnPath } from "@/lib/ipc/cli-tools";
import { connectorCredentialsSet } from "@/lib/ipc/credentials";
import {
  connectorSlugFromName,
  mcpConnectorSlugFromName,
  connectorVarRef,
} from "@/lib/studio/connectorSecrets";
import { CONNECTOR_CATALOG } from "@/lib/studio/connectorCatalog";

type Mode = "remote" | "local";
type Transport = "http" | "sse";
/** Remote-server authentication method. */
type AuthMethod = "oauth" | "apikey" | "pat";
/** PATH pre-check state for the local (stdio) command. */
type PathStatus = "idle" | "checking" | "found" | "missing";

/** A one-click fill for the local (stdio) Command + Arguments fields. */
interface StdioTemplate {
  label: string;
  command: string;
  args: string[];
}

/**
 * stdio templates for the local-mode picker: the catalog's verified one-click
 * stdio servers (command + args ready to add) followed by two generic starters
 * (command only — the user fills in the package). Derived from CONNECTOR_CATALOG
 * so the verified set never drifts from the Browse gallery (Phase 3a-1).
 */
const STDIO_TEMPLATES: StdioTemplate[] = [
  ...CONNECTOR_CATALOG.filter(
    (c) =>
      c.transport === "stdio" &&
      typeof c.command === "string" &&
      c.command.trim().length > 0,
  ).map((c) => ({
    label: c.name,
    command: c.command as string,
    args: c.args ?? [],
  })),
  { label: "npx package", command: "npx", args: [] },
  { label: "uvx package", command: "uvx", args: [] },
];

/**
 * Seed values for opening the dialog pre-filled on the API-key path (Increment B —
 * gallery "Add" for an apikey connector like exa). The user only pastes the key.
 */
export interface AddMcpPrefill {
  /** Server key (the connector slug) — also drives the keychain slug. */
  name: string;
  // ── Remote apikey path (Increment B, e.g. exa) ──
  /** Remote endpoint URL. */
  url?: string;
  /** Custom header the key is injected into (e.g. "x-api-key"). */
  apiKeyHeader?: string;
  /** Remote transport (default "http"). */
  transport?: "http" | "sse";
  // ── Stdio apikey path (Increment C, e.g. posteverywhere/autoposting) ──
  /** Launch command for a stdio server (presence selects the stdio-key path). */
  command?: string;
  /** Launch args for the stdio command. */
  args?: string[];
  /** Env var the key is written into (e.g. "POSTEVERYWHERE_API_KEY"). */
  apiKeyEnvVar?: string;
}

interface AddMcpDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAdded: () => void;
  /**
   * When set and the dialog opens, seed the remote API-key form from this
   * connector (Increment B). Cleared by the caller when opening the blank
   * "+ Add" flow. The dialog's own `reset()` on close clears the seeded state.
   */
  prefill?: AddMcpPrefill | null;
}

const FIELD =
  "w-full rounded-6 border border-orion-border-subtle bg-orion-bg-secondary px-3 py-2 text-[13px] text-orion-fg outline-none placeholder:text-orion-fg-faint focus:border-orion-gold";
const LABEL = "text-[11px] font-semibold uppercase tracking-[0.06em] text-orion-fg-muted";
const KEYCHAIN_NOTE =
  "Stored in your OS keychain — never written to disk. Orion reconnects to apply it.";

/** Split a textarea of "KEY=VALUE" lines into an env object (skips blanks). */
function parseEnv(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    const eq = t.indexOf("=");
    if (eq <= 0) continue;
    env[t.slice(0, eq).trim()] = t.slice(eq + 1).trim();
  }
  return env;
}

export function AddMcpDialog({ open, onOpenChange, onAdded, prefill }: AddMcpDialogProps) {
  const [mode, setMode] = useState<Mode>("local");
  const [transport, setTransport] = useState<Transport>("http");
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [command, setCommand] = useState("");
  const [argsText, setArgsText] = useState("");
  const [envText, setEnvText] = useState("");
  // Remote auth: OAuth (DCR sign-in, default) | API key (custom header) | PAT.
  const [authMethod, setAuthMethod] = useState<AuthMethod>("oauth");
  const [secretValue, setSecretValue] = useState(""); // API-key value or PAT token
  const [apiKeyHeader, setApiKeyHeader] = useState("Authorization"); // API-key mode
  const [apiKeyBearer, setApiKeyBearer] = useState(false); // prefix value with "Bearer "
  // Increment C: stdio apikey path — env var the key is written into (seeded from
  // a gallery prefill). Non-empty ⇒ show the key field in local mode + keychain it.
  const [apiKeyEnvVar, setApiKeyEnvVar] = useState("");
  const [showOauthAdvanced, setShowOauthAdvanced] = useState(false);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dupWarning, setDupWarning] = useState<string | null>(null);
  const [pathStatus, setPathStatus] = useState<PathStatus>("idle"); // stdio command PATH check

  const nameValid = name.trim().length > 0;
  const urlValid = /^https?:\/\/.+/.test(url.trim());
  const commandValid = command.trim().length > 0;
  // A key-based remote needs a secret AND a name that yields a valid connector
  // slug (the keychain key + ${ORION_CONNECTOR_<SLUG>} ref derive from it).
  // Increment C: a stdio connector seeded with an env-var key needs the keychain
  // path too (the key goes into the server's env block as ${ORION_CONNECTOR_<SLUG>}).
  const stdioKeyAuth = mode === "local" && apiKeyEnvVar.trim().length > 0;
  const keyAuth = (mode === "remote" && authMethod !== "oauth") || stdioKeyAuth;
  const connectorSlug = mcpConnectorSlugFromName(name);
  const oauthClientSlug = connectorSlugFromName(name);
  const oauthRegisteredClient =
    mode === "remote" &&
    authMethod === "oauth" &&
    (clientId.trim().length > 0 || clientSecret.trim().length > 0);
  const keyAuthValid =
    !keyAuth || (secretValue.trim().length > 0 && connectorSlug.length > 0);
  const oauthClientValid =
    !oauthRegisteredClient ||
    (clientId.trim().length > 0 &&
      clientSecret.trim().length > 0 &&
      oauthClientSlug.length > 0);
  const canSubmit =
    nameValid &&
    !saving &&
    keyAuthValid &&
    oauthClientValid &&
    (mode === "remote" ? urlValid : commandValid);

  const reset = useCallback(() => {
    setMode("local");
    setTransport("http");
    setName("");
    setUrl("");
    setCommand("");
    setArgsText("");
    setEnvText("");
    setAuthMethod("oauth");
    setSecretValue("");
    setApiKeyHeader("Authorization");
    setApiKeyBearer(false);
    setApiKeyEnvVar("");
    setShowOauthAdvanced(false);
    setClientId("");
    setClientSecret("");
    setError(null);
    setDupWarning(null);
    setPathStatus("idle");
  }, []);

  // Increment B (T3): when opened with a prefill, seed the remote API-key form so
  // the user only pastes the key. State initializers run once on mount, so this
  // effect re-seeds each time the dialog opens with a (new) prefill. The blank
  // "+ Add" flow passes prefill=null → no-op (defaults stand). reset() on close
  // clears it. Keyed on `open` so reopening with the same prefill re-seeds.
  useEffect(() => {
    if (!open || !prefill) return;
    setName(prefill.name);
    if (prefill.command) {
      // Stdio apikey path (Increment C): seed local mode + command/args + the env
      // var; the user only pastes the key (shown via stdioKeyAuth).
      setMode("local");
      setCommand(prefill.command);
      setArgsText((prefill.args ?? []).join("\n"));
      setApiKeyEnvVar(prefill.apiKeyEnvVar ?? "");
    } else {
      // Remote apikey path (Increment B): seed remote + apikey form.
      setMode("remote");
      setTransport(prefill.transport ?? "http");
      setUrl(prefill.url ?? "");
      setAuthMethod("apikey");
      setApiKeyHeader(prefill.apiKeyHeader || "Authorization");
      setApiKeyBearer(false);
    }
  }, [open, prefill]);

  /** Fill the local Command + Arguments fields from a stdio template. */
  const applyTemplate = useCallback((tpl: StdioTemplate) => {
    setCommand(tpl.command);
    setArgsText(tpl.args.join("\n"));
  }, []);

  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (!next) reset();
      onOpenChange(next);
    },
    [onOpenChange, reset],
  );

  const handleNameChange = useCallback(async (next: string) => {
    setName(next);
    const trimmed = next.trim();
    if (!trimmed) return setDupWarning(null);
    try {
      const servers = await listMcpServers();
      setDupWarning(
        servers.some((s) => s.name === trimmed)
          ? `A server named “${trimmed}” already exists — adding will overwrite it.`
          : null,
      );
    } catch {
      setDupWarning(null);
    }
  }, []);

  // stdio PATH pre-check — when a local command is a bare name, confirm it
  // resolves on PATH (debounced) so the user learns up front that e.g. `uvx`
  // isn't installed. Non-blocking: a "missing" result warns but never disables
  // Add (the user owns the choice; the entry just won't connect until the
  // command is installed). An explicit path / empty value is left unverified.
  useEffect(() => {
    if (mode !== "local") {
      setPathStatus("idle");
      return;
    }
    const cmd = command.trim();
    if (!cmd || /[\s/\\]/.test(cmd)) {
      setPathStatus("idle");
      return;
    }
    let cancelled = false;
    setPathStatus("checking");
    const timer = setTimeout(() => {
      checkBinaryOnPath(cmd)
        .then((found) => {
          if (!cancelled) setPathStatus(found ? "found" : "missing");
        })
        .catch(() => {
          if (!cancelled) setPathStatus("idle"); // check failed → no hint
        });
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [command, mode]);

  const handleSubmit = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      if (!canSubmit) return;
      setSaving(true);
      setError(null);
      try {
        const entry: Record<string, unknown> = {};
        if (mode === "remote") {
          entry.url = url.trim();
          entry.type = transport;
          if (authMethod === "oauth") {
            // OAuth eligibility is STRICT (lib/mcp-oauth-eligibility.mjs, D1):
            // without an explicit `auth: "oauth"` marker the sidecar never wires
            // an authProvider and an OAuth-protected remote server 401s forever.
            // Safe default for open servers too — the provider only engages on
            // an auth challenge; absent tokens it adds no header.
            //
            // P1a (2026-06-14): the marker is stamped for HTTP AND SSE. The
            // sidecar's SSE transport now carries the OAuth authProvider
            // (external-mcp-manager.mjs + the OAuthSingleton transport factory),
            // so an sse+oauth entry authenticates like http (e.g. make).
            if (transport === "http" || transport === "sse") {
              entry.auth = "oauth";
            }
            // Pre-registered-client support is still runtime-pending, but Wave 2
            // keeps the persisted shape secret-safe: public client metadata in
            // `.mcp.json`, client secret in the keychain-backed connector flow.
            const id = clientId.trim();
            const secret = clientSecret.trim();
            if (id || secret) {
              if (!id || !secret || !oauthClientSlug) {
                throw new Error("OAuth client ID and secret are both required.");
              }
              entry.oauthClient = {
                clientId: id,
                secretRef: `keychain:mcp-oauth-client:${oauthClientSlug}`,
                redirect: "loopback",
              };
            }
          } else {
            // API key / PAT (G1): the raw secret goes to the OS keychain (below);
            // the entry carries only a `${ORION_CONNECTOR_<SLUG>}` reference —
            // never the key — and NO `auth: "oauth"` (these are ALTERNATIVE auth
            // modes, so the sidecar injects the static header instead of driving
            // the OAuth/DCR flow). `mcp-loader.mjs` expands the ref at connect
            // time. PAT = the Authorization+Bearer preset of the API-key path.
            const ref = connectorVarRef(connectorSlug);
            const headerName =
              authMethod === "pat"
                ? "Authorization"
                : apiKeyHeader.trim() || "Authorization";
            const withBearer = authMethod === "pat" || apiKeyBearer;
            entry.headers = { [headerName]: withBearer ? `Bearer ${ref}` : ref };
          }
        } else {
          entry.command = command.trim();
          const args = argsText
            .split("\n")
            .map((s) => s.trim())
            .filter(Boolean);
          if (args.length > 0) entry.args = args;
          if (stdioKeyAuth) {
            // Increment C: keychain-backed stdio key — write the env block with a
            // ${ORION_CONNECTOR_<SLUG>} ref (never the raw key); the key is stored
            // in the OS keychain below. mcp-loader expands the ref at connect time.
            const ref = connectorVarRef(connectorSlug);
            entry.env = { [apiKeyEnvVar.trim()]: ref };
          } else {
            const env = parseEnv(envText);
            if (Object.keys(env).length > 0) entry.env = env;
          }
        }
        await addMcpServerEntry(name.trim(), entry);
        // For key auth, store the secret in the OS keychain AFTER the entry
        // exists — the cold-restart it triggers respawns the sidecar with both
        // the entry (referencing ${ORION_CONNECTOR_<SLUG>}) and the forwarded
        // key. A failure here surfaces below; the entry harmlessly no-connects
        // until a key is set (the loader skips servers with an unset ${VAR}).
        if (keyAuth) {
          await connectorCredentialsSet(connectorSlug, secretValue.trim());
        }
        if (oauthRegisteredClient) {
          await connectorCredentialsSet(
            `mcp-oauth-client-${oauthClientSlug}`,
            clientSecret.trim(),
          );
        }
        onAdded();
        handleOpenChange(false);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setSaving(false);
      }
    },
    [
      canSubmit,
      mode,
      transport,
      url,
      command,
      argsText,
      envText,
      authMethod,
      secretValue,
      apiKeyHeader,
      apiKeyBearer,
      apiKeyEnvVar,
      stdioKeyAuth,
      connectorSlug,
      oauthClientSlug,
      oauthRegisteredClient,
      keyAuth,
      clientId,
      clientSecret,
      name,
      onAdded,
      handleOpenChange,
    ],
  );

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Add MCP server</DialogTitle>
          <DialogDescription>
            Connect an MCP server to extend Orion with its tools. Local servers run
            a command (e.g. an npx package); remote servers connect to a URL.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          {/* mode toggle */}
          <div className="flex items-center gap-0.5 self-start bg-orion-bg-tertiary p-0.5">
            {(["local", "remote"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMode(m)}
                className={cn(
                  "px-3 py-1 text-[11.5px] font-medium capitalize transition-colors",
                  mode === m
                    ? "bg-orion-surface text-orion-fg"
                    : "text-orion-fg-subtle hover:text-orion-fg-muted",
                )}
              >
                {m}
              </button>
            ))}
          </div>

          {/* name */}
          <div className="flex flex-col gap-1.5">
            <label htmlFor="mcp-name" className={LABEL}>
              Name
            </label>
            <input
              id="mcp-name"
              type="text"
              value={name}
              onChange={(e) => void handleNameChange(e.target.value)}
              placeholder="e.g. linear, playwright, postgres"
              className={FIELD}
              autoFocus
            />
            {dupWarning && (
              <p className="text-[11px] text-orion-warning">{dupWarning}</p>
            )}
          </div>

          {mode === "remote" ? (
            <>
              <div className="flex flex-col gap-1.5">
                <label htmlFor="mcp-url" className={LABEL}>
                  Server URL
                </label>
                <input
                  id="mcp-url"
                  type="text"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://mcp.example.com/sse"
                  className={FIELD}
                />
                {url.length > 0 && !urlValid && (
                  <p className="text-[11px] text-orion-error">
                    Enter a valid http(s) URL.
                  </p>
                )}
              </div>

              {/* Transport — http (Streamable HTTP) is the modern default; sse is
                  a legacy opt-in for older servers. Both carry OAuth (P1a). */}
              <div className="flex flex-col gap-1.5">
                <span className={LABEL}>Transport</span>
                <div className="flex items-center gap-0.5 self-start bg-orion-bg-tertiary p-0.5">
                  {(["http", "sse"] as const).map((t) => (
                    <button
                      key={t}
                      type="button"
                      data-testid={`mcp-transport-${t}`}
                      onClick={() => setTransport(t)}
                      className={cn(
                        "px-3 py-1 text-[11.5px] font-medium transition-colors",
                        transport === t
                          ? "bg-orion-surface text-orion-fg"
                          : "text-orion-fg-subtle hover:text-orion-fg-muted",
                      )}
                    >
                      {t === "http" ? "HTTP" : "SSE (legacy)"}
                    </button>
                  ))}
                </div>
                {transport === "sse" && (
                  <p className="text-[11px] text-orion-fg-subtle">
                    SSE is a legacy transport for older servers (OAuth sign-in is
                    supported). Most remote servers want HTTP.
                  </p>
                )}
              </div>

              {/* Authentication method — OAuth (DCR sign-in) by default; API
                  key (custom header) or PAT for servers that refuse anonymous
                  DCR. Key/PAT secrets route through the OS keychain (G1). */}
              <div className="flex flex-col gap-1.5">
                <span className={LABEL}>Authentication</span>
                <div className="flex items-center gap-0.5 self-start bg-orion-bg-tertiary p-0.5">
                  {(
                    [
                      ["oauth", "OAuth"],
                      ["apikey", "API key"],
                      ["pat", "PAT"],
                    ] as const
                  ).map(([m, lbl]) => (
                    <button
                      key={m}
                      type="button"
                      data-testid={`mcp-auth-${m}`}
                      onClick={() => setAuthMethod(m)}
                      className={cn(
                        "px-3 py-1 text-[11.5px] font-medium transition-colors",
                        authMethod === m
                          ? "bg-orion-surface text-orion-fg"
                          : "text-orion-fg-subtle hover:text-orion-fg-muted",
                      )}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>

              {authMethod === "oauth" && (
                <>
                  <p className="text-[11px] text-orion-fg-subtle">
                    Orion signs in to the server on first use (dynamic client
                    registration). No key needed.
                  </p>
                  <button
                    type="button"
                    onClick={() => setShowOauthAdvanced((v) => !v)}
                    className="self-start text-[11.5px] text-orion-fg-subtle transition-colors hover:text-orion-fg-muted"
                  >
                    {showOauthAdvanced ? "− Hide" : "+ Add"} pre-registered client
                    (advanced)
                  </button>
                  {showOauthAdvanced && (
                    <div className="flex flex-col gap-3">
                      <div className="flex flex-col gap-1.5">
                        <label htmlFor="mcp-cid" className={LABEL}>
                          OAuth client ID
                        </label>
                        <input
                          id="mcp-cid"
                          type="text"
                          value={clientId}
                          onChange={(e) => setClientId(e.target.value)}
                          className={FIELD}
                        />
                      </div>
                      <div className="flex flex-col gap-1.5">
                        <label htmlFor="mcp-csec" className={LABEL}>
                          OAuth client secret
                        </label>
                        <input
                          id="mcp-csec"
                          type="password"
                          value={clientSecret}
                          onChange={(e) => setClientSecret(e.target.value)}
                          className={FIELD}
                        />
                      </div>
                    </div>
                  )}
                </>
              )}

              {authMethod === "apikey" && (
                <div className="flex flex-col gap-3">
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="mcp-header" className={LABEL}>
                      Header name
                    </label>
                    <input
                      id="mcp-header"
                      type="text"
                      value={apiKeyHeader}
                      onChange={(e) => setApiKeyHeader(e.target.value)}
                      placeholder="e.g. x-api-key, Authorization"
                      className={FIELD}
                    />
                  </div>
                  <label className="flex items-center gap-2 text-[12px] text-orion-fg-muted">
                    <input
                      type="checkbox"
                      checked={apiKeyBearer}
                      onChange={(e) => setApiKeyBearer(e.target.checked)}
                      className="accent-orion-gold"
                    />
                    Send the value as a Bearer token
                  </label>
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="mcp-key" className={LABEL}>
                      API key
                    </label>
                    <input
                      id="mcp-key"
                      type="password"
                      value={secretValue}
                      onChange={(e) => setSecretValue(e.target.value)}
                      placeholder="paste your key"
                      className={FIELD}
                    />
                    <p className="text-[11px] text-orion-fg-subtle">{KEYCHAIN_NOTE}</p>
                  </div>
                </div>
              )}

              {authMethod === "pat" && (
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="mcp-pat" className={LABEL}>
                    Token
                  </label>
                  <input
                    id="mcp-pat"
                    type="password"
                    value={secretValue}
                    onChange={(e) => setSecretValue(e.target.value)}
                    placeholder="e.g. a GitHub personal access token"
                    className={FIELD}
                  />
                  <p className="text-[11px] text-orion-fg-subtle">
                    Sent as an Authorization: Bearer header. {KEYCHAIN_NOTE}
                  </p>
                </div>
              )}
            </>
          ) : (
            <>
              {/* template picker — fills Command + Arguments from a verified
                  one-click stdio server, or a generic npx/uvx starter */}
              <div className="flex flex-col gap-1.5">
                <span className={LABEL}>Templates</span>
                <div className="flex flex-wrap gap-1.5">
                  {STDIO_TEMPLATES.map((tpl) => (
                    <button
                      key={tpl.label}
                      type="button"
                      data-testid={`mcp-template-${tpl.label}`}
                      onClick={() => applyTemplate(tpl)}
                      className="rounded-pill border border-orion-border-subtle bg-orion-bg-tertiary px-2.5 py-1 text-[11.5px] text-orion-fg-muted transition-colors hover:border-orion-gold/40 hover:text-orion-fg"
                    >
                      {tpl.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex flex-col gap-1.5">
                <label htmlFor="mcp-cmd" className={LABEL}>
                  Command
                </label>
                <input
                  id="mcp-cmd"
                  type="text"
                  value={command}
                  onChange={(e) => setCommand(e.target.value)}
                  placeholder="npx"
                  className={FIELD}
                />
                {command.trim().length > 0 && pathStatus === "missing" && (
                  <p className="text-[11px] text-orion-warning">
                    “{command.trim()}” isn&rsquo;t on your PATH — install it first,
                    or Orion can&rsquo;t run this server.
                  </p>
                )}
                {command.trim().length > 0 && pathStatus === "found" && (
                  <p className="text-[11px] text-orion-success">
                    ✓ “{command.trim()}” found on your PATH.
                  </p>
                )}
              </div>
              <div className="flex flex-col gap-1.5">
                <label htmlFor="mcp-args" className={LABEL}>
                  Arguments <span className="text-orion-fg-faint">(one per line)</span>
                </label>
                <textarea
                  id="mcp-args"
                  value={argsText}
                  onChange={(e) => setArgsText(e.target.value)}
                  placeholder={"-y\n@modelcontextprotocol/server-everything"}
                  rows={3}
                  className={cn(FIELD, "resize-none font-mono text-[12px]")}
                />
              </div>
              {stdioKeyAuth ? (
                /* Increment C: keychain-backed stdio key. The user pastes the key;
                   it's stored in the OS keychain and injected into the server's
                   env block as ${ORION_CONNECTOR_<SLUG>} — never written to disk. */
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="mcp-stdio-key" className={LABEL}>
                    API key
                  </label>
                  <input
                    id="mcp-stdio-key"
                    type="password"
                    value={secretValue}
                    onChange={(e) => setSecretValue(e.target.value)}
                    placeholder="paste your key"
                    className={FIELD}
                  />
                  <p className="text-[11px] text-orion-fg-subtle">
                    Stored as <code className="text-orion-fg-muted">{apiKeyEnvVar}</code> for this
                    server. {KEYCHAIN_NOTE}
                  </p>
                </div>
              ) : (
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="mcp-env" className={LABEL}>
                    Environment <span className="text-orion-fg-faint">(KEY=VALUE per line, optional)</span>
                  </label>
                  <textarea
                    id="mcp-env"
                    value={envText}
                    onChange={(e) => setEnvText(e.target.value)}
                    placeholder={"API_KEY=sk-..."}
                    rows={2}
                    className={cn(FIELD, "resize-none font-mono text-[12px]")}
                  />
                </div>
              )}
            </>
          )}

          {error && (
            <div className="border border-orion-error/30 bg-orion-error/10 px-3 py-2">
              <p className="text-[12px] text-orion-error">{error}</p>
            </div>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="tertiary"
              onClick={() => handleOpenChange(false)}
            >
              Cancel
            </Button>
            <Button type="submit" variant="default" disabled={!canSubmit}>
              {saving ? "Adding…" : "Add server"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
