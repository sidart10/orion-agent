/**
 * cli-tools-section — builds the `<installed_cli_tools>` system-prompt section
 * for the top-level prompt builder (`buildOrionSystemPrompt` in
 * `engine/pi-system-prompt.mjs`).
 *
 * Why this exists: the native + custom CLI tools (remindctl, memo, imsg,
 * peekaboo, summarize, user-registered binaries) are REAL binaries the agent
 * can run via the Bash tool (they're in the sandbox excludedCommands list),
 * but nothing ever told the MODEL they exist — so it answered "no Apple Notes
 * integration is connected" while the Studio Tools tab said Connected
 * (prompt-source parity failure, observed 2026-06-09).
 *
 * Data flow: Rust `cli_tools.rs::write_catalog_snapshot()` writes
 * `{appData}/tools/catalog-snapshot.json` (at startup + on custom add/remove).
 * This module reads it, drops disabled tools (registry.json `disabledTools`),
 * checks each binary is actually present (explicit path → managed dir → PATH),
 * and emits a compact section. Missing snapshot / appDataDir → null (no-op).
 *
 * Delegation gating (2026-06-12): entries with `toolKind: "delegation"`
 * (gemini, codex, claude, qwen, opencode) render in a separate sub-list that
 * teaches `delegate_to_cli` — and ONLY when the binary is discoverable. This
 * is the single dynamic source of truth for which delegation targets exist;
 * static prompts (08-tools.md) defer to it instead of enumerating CLIs.
 *
 * Sync on purpose: Pi's buildOrionSystemPrompt is synchronous (same pattern as
 * buildAutoMemorySection). The `which` probes are spawnSync but bounded
 * (~handful of tools) and amortized by a 60s cache.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const CACHE_TTL_MS = 60_000;
let _cache = { key: null, at: 0, section: null };

/** Test hook — reset the memoized section. */
export function __resetCliToolsSectionCacheForTests() {
  _cache = { key: null, at: 0, section: null };
}

function isOnPath(binaryName) {
  try {
    const cmd = process.platform === "win32" ? "where" : "which";
    const res = spawnSync(cmd, [binaryName], { timeout: 1500 });
    return res.status === 0;
  } catch {
    return false;
  }
}

/**
 * @param {{ appDataDir?: string }} [opts]
 * @returns {string | null} The prompt section, or null when nothing to inject.
 */
export function buildCliToolsSection({
  appDataDir = process.env.ORION_APP_DATA_DIR,
} = {}) {
  if (!appDataDir) return null;
  const now = Date.now();
  if (_cache.key === appDataDir && now - _cache.at < CACHE_TTL_MS) {
    return _cache.section;
  }

  let section = null;
  try {
    const toolsDir = join(appDataDir, "tools");
    const snapshot = JSON.parse(
      readFileSync(join(toolsDir, "catalog-snapshot.json"), "utf8"),
    );

    let disabled = new Set();
    try {
      const reg = JSON.parse(
        readFileSync(join(toolsDir, "registry.json"), "utf8"),
      );
      if (Array.isArray(reg.disabledTools)) disabled = new Set(reg.disabledTools);
    } catch {
      // registry.json may not exist yet — nothing disabled
    }

    // Two sub-lists, split by `toolKind` (snapshot field added 2026-06-12):
    //   - "native"     — utility binaries (remindctl, memo, ...) run via Bash.
    //   - "delegation" — third-party AI coding CLIs (gemini, codex, claude,
    //     qwen, opencode) targeted by `delegate_to_cli`. Advertised ONLY when
    //     the binary is actually discoverable — delegation entries ship no
    //     binaryPath/managed install, so the PATH probe below is the gate.
    // DEFENSIVE: entries missing `toolKind` (pre-field snapshots) are native —
    // a native-only snapshot must produce EXACTLY the pre-split output.
    const native = [];
    const delegation = [];
    for (const t of snapshot.tools ?? []) {
      if (!t?.slug || !t?.binaryName || disabled.has(t.slug)) continue;
      // Resolve the invocation the agent should actually type. Order matters:
      // explicit user path → Orion-managed install (full path; the managed dir
      // is NOT on the Bash PATH) → bare name on PATH.
      let invocation = null;
      const managedPath = join(toolsDir, t.binaryName);
      if (t.binaryPath && existsSync(t.binaryPath)) {
        invocation = t.binaryPath;
      } else if (existsSync(managedPath)) {
        invocation = managedPath;
      } else if (isOnPath(t.binaryName)) {
        invocation = t.binaryName;
      }
      if (!invocation) continue;
      (t.toolKind === "delegation" ? delegation : native).push({ ...t, invocation });
    }

    const formatLine = (t) => {
      const caps = (t.capabilities ?? []).filter(Boolean).join("; ");
      const desc = /[.!?]$/.test(t.description) ? t.description : `${t.description}.`;
      // Surface the pinned/resolved version so the model knows which version it
      // drives (T1-drift): under a floating policy the snapshot is the only
      // artifact the prompt reads, so a silent bump would otherwise be invisible.
      const ver = t.version ? ` (pinned v${t.version})` : "";
      return `- ${t.displayName} (\`${t.invocation}\`) — ${desc}${caps ? ` Can: ${caps}.` : ""}${ver}`;
    };

    if (native.length > 0 || delegation.length > 0) {
      const body = [];
      if (native.length > 0) {
        body.push(
          "These command-line tools are INSTALLED on this machine and pre-approved — run them with the Bash tool:",
          "",
          ...native.map(formatLine),
          "",
        );
      }
      if (delegation.length > 0) {
        body.push(
          "AI coding CLIs installed on this machine — delegate heavy or background coding work to them with the `delegate_to_cli` tool (preferred) or run them directly via Bash. ONLY the CLIs listed here are installed; never delegate to one that is not listed:",
          "",
          ...delegation.map(formatLine),
          "",
        );
      }
      section = [
        "<installed_cli_tools>",
        ...body,
        "If the user asks whether any of these capabilities are connected or available: they ARE — use the binary via Bash instead of claiming no integration exists. Run the binary with `--help` before first use if its flags are unclear.",
        "</installed_cli_tools>",
      ].join("\n");
    }
  } catch {
    // Snapshot missing (first boot before Rust writes it) — inject nothing.
    section = null;
  }

  _cache = { key: appDataDir, at: now, section };
  return section;
}
