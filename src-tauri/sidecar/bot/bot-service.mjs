#!/usr/bin/env node
/**
 * Bot Service — Main Entry Point
 *
 * Standalone Node.js process managing Telegram and Discord bot integrations.
 * Communicates with Rust via stdin/stdout JSON-line protocol.
 *
 * Protocol (stdin commands from Rust, handled in processCommand):
 *   { type: "confirmPairing", pairingCode }
 *   { type: "revokePairing", pairingId }
 *   { type: "getPairings" }
 *   { type: "status" }
 *   { type: "credentialsApply", ... }   (handled, but no Rust code sends it)
 *   { type: "shutdown" }
 *
 * Protocol (stdout events to Rust → frontend; the platform bots emit
 * pairingRequest, messageReceived and queryComplete through the same emit):
 *   { type: "botStatus", platform, status, ... }
 *   { type: "pairingRequest", ... }
 *   { type: "messageReceived", ... }
 *   { type: "queryComplete", ... }
 *   { type: "pairingConfirmed", pairing }
 *   { type: "pairings", pairings: [...] }
 *   { type: "botServiceStatus", running, ... }
 *   { type: "error", message }
 */

import { spawn } from 'child_process';
import { createInterface } from 'readline';
import { existsSync, readFileSync, writeFileSync, unlinkSync, mkdirSync } from 'fs';
import { isAbsolute, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import os from 'os';
import { getOrionHome, requireVaultRoot } from '../lib/paths.mjs';
import { onShutdown, gracefulKill } from '../lib/process-utils.mjs';
import {
  emitHostHello,
  emitHostReady,
  readHostBirthAttestation,
} from '../protocol/host-birth.mjs';
import { createHostActivationGate } from '../protocol/host-activation-gate.mjs';
import { DEFAULT_MODEL } from '../config/constants.mjs';
import {
  loadBackgroundPathGrantSnapshot,
  loadBackgroundRuleSnapshot,
} from '../permissions/rule-snapshot-store.mjs';
// Spec 7 (C2/M14): Rust-attested process generation (env-threaded).
import { resolveAttestedProcessGeneration } from '../permissions/background-policy.mjs';
// Spec 6 (B7 — Task 10): ingress authority composition + local brand proof.
import { realpathSync } from 'fs';
import {
  createRunPolicyContext,
  computeRuleGeneration,
  RUN_POLICY_CONTEXT_SCHEMA_VERSION,
  RULE_SNAPSHOT_REVISION,
} from '../permissions/run-policy-context.mjs';
import { ACCESS_POLICY_REVISION } from '../permissions/access-policy-rollout.mjs';
import { TokenStore } from './token-store.mjs';
import { PairingManager } from './pairing.mjs';
import { SessionManager } from './session-manager.mjs';
import { MessageQueue } from './message-queue.mjs';
import { splitMessage } from './message-splitter.mjs';
import { TelegramBot } from './telegram-bot.mjs';
import { DiscordBot } from './discord-bot.mjs';

// ─── Helpers ─────────────────────────────────────────────────────

const HOST_VERSIONS = Object.freeze({
  sdkVersion: 'bot-service',
  sidecarVersion: '1.0.0',
});

function writeProtocolEvent(event) {
  try { process.stdout.write(JSON.stringify(event) + '\n'); } catch { /* stdout closed */ }
}

function writeBotLog(message) {
  try { process.stderr.write(`[bot-service] ${message}\n`); } catch { /* stderr closed */ }
}

let emitSink = writeProtocolEvent;
let logSink = writeBotLog;

/** Write a JSON event to stdout (Rust reads this). */
function emit(event) {
  emitSink(event);
}

/** Write a log line to stderr. */
function log(msg) {
  logSink(msg);
}

// ─── Advisory Lock ───────────────────────────────────────────────

const LOCK_STALE_MS = 5 * 60 * 1000; // 5 minutes

/**
 * Acquire an advisory lock file.
 * Tiger-3: if a different host holds the lock within 5 min, skip.
 * @returns {boolean} True if lock acquired
 */
function acquireLock() {
  const vaultRoot = requireVaultRoot();
  if (!vaultRoot) return true; // no vault → skip locking

  const lockPath = join(vaultRoot, '.orion', 'bot-service.lock');

  if (existsSync(lockPath)) {
    try {
      const lockData = JSON.parse(readFileSync(lockPath, 'utf-8'));
      const age = Date.now() - (lockData.timestamp || 0);

      // Different host holds a fresh lock → bail
      if (lockData.hostname !== os.hostname() && age < LOCK_STALE_MS) {
        log(`Lock held by ${lockData.hostname} (${Math.round(age / 1000)}s ago), skipping`);
        return false;
      }

      // Same host: check if the PID that holds the lock is still alive
      if (lockData.hostname === os.hostname() && lockData.pid && age < LOCK_STALE_MS) {
        try {
          process.kill(lockData.pid, 0); // signal 0 = liveness probe, no actual signal sent
          // PID is alive — another instance is running
          log(`Lock held by PID ${lockData.pid} on this host (alive), skipping`);
          return false;
        } catch {
          // PID is dead (ESRCH) or different user (EPERM treated as dead for safety)
          log(`Lock held by dead PID ${lockData.pid}, claiming stale lock`);
        }
      }
    } catch {
      // Corrupt lock file — overwrite it
    }
  }

  try {
    const dir = join(vaultRoot, '.orion');
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }
    writeFileSync(lockPath, JSON.stringify({
      hostname: os.hostname(),
      pid: process.pid,
      timestamp: Date.now(),
    }), 'utf-8');
    return true;
  } catch (err) {
    log(`Failed to write lock: ${err.message}`);
    return false;
  }
}

let lockAcquired = false;
let shutdownPromise = null;

/** Remove the advisory lock file. */
function releaseLock() {
  if (!lockAcquired) return;
  lockAcquired = false;
  const vaultRoot = requireVaultRoot();
  if (!vaultRoot) return;

  const lockPath = join(vaultRoot, '.orion', 'bot-service.lock');
  try { unlinkSync(lockPath); } catch { /* ignore */ }
}

// ─── Child Sidecar Query ─────────────────────────────────────────

/**
 * Resolve the sdk-runner.mjs path (same logic as cron executor).
 * @returns {string}
 */
function findSidecarPath() {
  const projectDir = process.env.CLAUDE_PROJECT_DIR || process.cwd();

  const candidates = [
    join(projectDir, 'sidecar', 'sdk-runner.mjs'),
    join(projectDir, 'src-tauri', 'sidecar', 'sdk-runner.mjs'),
  ];

  for (const p of candidates) {
    if (existsSync(p)) return p;
  }

  throw new Error('sdk-runner.mjs not found');
}

/** System prompt for bot-originated queries — concise messaging style. */
const BOT_SYSTEM_PROMPT = `You are Orion, responding via a messaging bot (Telegram/Discord).
Keep responses concise and conversational — these are chat messages, not documents.
Use short paragraphs. Avoid markdown headers unless specifically helpful.
You have full access to memory, web search, connected services, and media generation.

CRITICAL — How media works in messaging mode:
You CAN generate images and videos using the \`orion media\` CLI tool. This works exactly the same as on desktop.
After generation, you MUST include the FULL ABSOLUTE file path in your response (starting with /).
The bot framework will AUTOMATICALLY detect the path and send the file as a Telegram/Discord attachment.
You do NOT need the bot token. You do NOT need to call any Telegram or Discord API.
Just mention the absolute path and the user will receive the image/video directly in their chat.

DO NOT say "I can't send images" or "check the canvas" — you are NOT on desktop, there is no canvas.
DO NOT use relative paths like "Resources/media/..." — always use the full absolute path.

Desktop-only capabilities (canvas panel, file editing, UI widgets) are NOT available via messaging.
For those, suggest the user open Orion on their desktop.`;

/**
 * Spec 6 (B7 — Task 10): compose the EXACT raw authority the bot ingress
 * serializes to the child sidecar — the same RunPolicyAuthority field
 * shape Rust emits for interactive queries (camelCase serde). Fields
 * derive ONLY from trusted sidecar state (vault root + the Rust-persisted
 * background rule store); processGeneration stays the sidecar-local
 * generation until the Spec 7 Rust attestation (OQ2 posture — same as
 * permissions/background-policy.mjs). Contract 3: RAW fields cross the
 * process boundary (the sanctioned Rust-ingress pattern); the BRANDED
 * object never does — the child re-brands via bindRunPolicyContextOptions.
 *
 * Fail-closed: the composed object is brand-PROVEN locally
 * (createRunPolicyContext) before any child spawns; un-brandable state
 * (missing/relative vault root, junk rules) throws HERE.
 *
 * @param {{ vaultRoot?: string, toolAccessRules?: Array<object>, pathGrants?: Array<object> }} [options]
 * @returns {object} raw RunPolicyAuthority-shaped fields
 */
export function composeBotRunPolicyAuthority({ vaultRoot, toolAccessRules, pathGrants } = {}) {
  const root = realpathSync(vaultRoot ?? getOrionHome());
  const activeRules = Array.isArray(toolAccessRules) ? toolAccessRules : [];
  // #587 Phase C2: Rust-persisted path grants ride with the rules.
  // buildBotQueryCommand loads the global snapshot (as cron/autopilot do);
  // the bot itself can never mint a grant (no user to prompt).
  const grants = Array.isArray(pathGrants) ? pathGrants : [];
  const raw = {
    schemaVersion: RUN_POLICY_CONTEXT_SCHEMA_VERSION,
    processGeneration: resolveAttestedProcessGeneration(),
    accessMode: 'sandboxed',
    workspaceRoot: root,
    containmentRoot: root,
    projectPath: root,
    ruleRevision: RULE_SNAPSHOT_REVISION,
    ruleGeneration: computeRuleGeneration(activeRules, root, grants),
    securityRevision: ACCESS_POLICY_REVISION,
    activeRules,
    pathGrants: grants,
    userAvailable: false,
  };
  // Brand proof — arrive with exact trusted authority or REJECT before the
  // child ever spawns. The branded object is discarded; only RAW crosses.
  createRunPolicyContext(raw);
  return raw;
}

/**
 * Spec 6 (B7): the bot query command, extracted for ingress tests.
 * `sessionId` is the SERIALIZED wire field for the child's resume logic —
 * deliberately KEPT under this name (Spec 7 M7: renaming the wire field is
 * outside the plan's file list); in-memory the session manager tracks it as
 * `runtimeSessionId` (the compat alias was removed in Spec 7 B4).
 *
 * @param {object} params
 * @param {string} params.prompt
 * @param {string} params.conversationId
 * @param {string|null} [params.sessionId]
 * @param {'pi'|'legacy'} [params.runtimeKind]
 * @param {string|null} [params.legacySdkSessionId]
 * @param {string} [params.databasePath]
 * @param {'telegram'|'discord'} params.platform
 * @param {string} [params.vaultRoot]
 */
export function buildBotQueryCommand({
  prompt,
  conversationId,
  sessionId,
  runtimeKind = 'pi',
  legacySdkSessionId = null,
  databasePath = process.env.ORION_DB_PATH,
  platform,
  vaultRoot,
}) {
  // Same scope for rules and grants (global only — the bot has no project),
  // exactly like cron/autopilot: the user's "everywhere" path grants apply.
  const toolAccessRules = loadBackgroundRuleSnapshot({ projectPath: null });
  const pathGrants = loadBackgroundPathGrantSnapshot({ projectPath: null });
  const runPolicyContext = composeBotRunPolicyAuthority({ vaultRoot, toolAccessRules, pathGrants });
  // Telegram/Discord historically supplied `conversationId` before the
  // first complete event. That is not a runtime identity: Pi's terminal
  // event keeps `sessionId` as the conversation-id compatibility field and
  // exposes the durable JSONL identity separately as `runtimeSessionId`.
  if (runtimeKind !== 'pi' && runtimeKind !== 'legacy') {
    throw new TypeError(`Unsupported bot runtime kind: ${runtimeKind}`);
  }
  const normalizedSessionId =
    typeof sessionId === 'string' && sessionId.length > 0 && sessionId !== conversationId
      ? sessionId
      : null;
  if (runtimeKind === 'legacy') {
    if (
      typeof legacySdkSessionId !== 'string' ||
      legacySdkSessionId.length === 0 ||
      !isAbsolute(databasePath ?? '')
    ) {
      throw new TypeError('Historical bot migration requires exact legacy and database identity');
    }
  }
  const runtimeSessionId =
    runtimeKind === 'legacy' && normalizedSessionId === legacySdkSessionId
      ? null
      : normalizedSessionId;
  const wireSessionId =
    runtimeSessionId ?? (runtimeKind === 'legacy' ? legacySdkSessionId : null);
  const legacyHistoryFallback =
    runtimeKind === 'legacy'
      ? {
          identityStatus: 'authoritative',
          conversationId,
          runtimeKind,
          sdkSessionId: legacySdkSessionId,
          sessionId: wireSessionId,
          runtimeSessionId,
          legacySdkSessionId,
          databasePath,
          databaseStatus: 'unavailable',
          turns: [],
        }
      : null;

  // P2.1 bot posture decision (PLAN-mcp-dual-engine-alignment-2026-06-12):
  // bot sessions stay UNFILTERED — no `sessionType: 'cron'` here, so
  // buildNeutralMcpCatalog does NOT apply filterCronUnsafeServers. A human is
  // present on the messaging surface (unlike cron/autopilot), and while they
  // can complete nothing browser-side, OAuth servers carry injected headers
  // (P1.2) so already-authorized servers work. If the team ever prefers
  // symmetry with cron, flipping the bot to filtered is a one-line
  // `sessionType` addition below.
  return {
    type: 'query',
    id: `bot_${platform}_${Date.now()}`,
    prompt,
    options: {
      model: DEFAULT_MODEL,
      maxTurns: 25,
      maxBudgetUsd: 0.50,
      systemPrompt: BOT_SYSTEM_PROMPT,
      conversationId,
      // The trusted bot parent recovers provenance from durable Pi headers or
      // the exact historical per-conversation Claude directory. Prefixes do
      // not select this path, and conversationId is never a runtime fallback.
      sessionId: wireSessionId,
      runtimeKind,
      runtimeSessionId,
      ...(runtimeKind === 'legacy'
        ? { legacySdkSessionId, legacyHistoryFallback }
        : {}),
      settingSources: ['user'],
      accessMode: 'sandboxed',
      userAvailable: false,
      toolAccessRules,
      // Spec 6 (B7 — Task 10): exact trusted authority or the compose above
      // already threw. The child brands these RAW fields in-process.
      runPolicyContext,
      sandbox: {
        enabled: true,
        autoAllowBashIfSandboxed: true,
        allowUnsandboxedCommands: false,
      },
    },
  };
}

/**
 * Execute a query via a child sidecar process.
 * Passes full env to child sidecar (unlike cron executor which strips sensitive vars).
 *
 * @param {object} params
 * @param {string} params.prompt - User message
 * @param {string} params.conversationId - Orion conversation ID from SessionManager
 * @param {string|null} params.sessionId - Exact Pi or historical runtime identity
 * @param {'pi'|'legacy'} params.runtimeKind - Session provenance from SessionManager
 * @param {string|null} params.legacySdkSessionId - Exact historical Claude SDK identity
 * @param {string} params.platform - 'telegram' | 'discord'
 * @param {Function} [params.onTextChunk] - Optional streaming callback (chunk: string) => void
 * @returns {Promise<{ text: string, sessionId: string|null, costUsd: number }>}
 */
export async function executeQuery({
  prompt,
  conversationId,
  sessionId,
  runtimeKind,
  legacySdkSessionId,
  platform,
  onTextChunk,
}) {
  const sidecarPath = findSidecarPath();
  const projectDir = process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const queryCommand = buildBotQueryCommand({
    prompt,
    conversationId,
    sessionId,
    runtimeKind,
    legacySdkSessionId,
    platform,
  });

  return new Promise((resolve, reject) => {
    // Keep ALL env vars — bot users may invoke connected services (calendar, email, etc.)
    const childEnv = {
      ...process.env,
      CLAUDE_PROJECT_DIR: projectDir,
      ORION_BOT_SESSION: '1',
      ORION_BOT_PLATFORM: platform,
      ORION_BOT_CHAT_ID: conversationId || '',
    };

    // Identity verified at startup — no per-query logging (B1: avoids leaking IDs to stderr)

    const child = spawn('node', [sidecarPath], {
      env: childEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let responseText = '';
    let resultData = null;
    let settled = false;
    let stdoutBuf = '';

    const settle = (fn) => {
      if (settled) return;
      settled = true;
      fn();
    };

    // 120s timeout — child needs time for: Node startup (~3s) + runtime init (~5s) +
    // MCP server init (~10s first time) + Claude API call (~10-60s)
    const timeout = setTimeout(() => {
      gracefulKill(child);
      settle(() => resolve({
        text: responseText || 'Request timed out. Please try again.',
        sessionId: null,
        costUsd: 0,
      }));
    }, 120_000);

    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString();
      const lines = stdoutBuf.split('\n');
      stdoutBuf = lines.pop(); // keep incomplete last line

      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const event = JSON.parse(line);
          if (event.type === 'text') {
            const chunk = event.content || '';
            responseText += chunk;
            if (chunk && onTextChunk) {
              try { onTextChunk(chunk); } catch { /* caller error — don't crash sidecar */ }
            }
          } else if (event.type === 'complete') {
            resultData = {
              text: responseText,
              // `sessionId` is the conversation-id compatibility field on a
              // Pi complete event; only runtimeSessionId can resume JSONL.
              sessionId: event.runtimeSessionId || null,
              costUsd: event.costUsd || 0,
            };
            try { child.stdin.end(); } catch { /* already closed */ }
          } else if (event.type === 'error') {
            log(`[query] Error: ${event.message}`);
          }
        } catch {
          // Non-JSON line
        }
      }
    });

    child.stderr.on('data', (chunk) => {
      // Log child stderr for debugging but don't treat as errors
      const text = chunk.toString().trim();
      if (text) log(`[child] ${text}`);
    });

    child.on('close', (code) => {
      clearTimeout(timeout);
      if (code !== 0 && !resultData) {
        log(`[query] Child exited with code ${code}, no result data. responseText length: ${responseText.length}`);
      }
      settle(() => {
        if (resultData) {
          resolve(resultData);
        } else {
          resolve({
            text: responseText || (code !== 0 ? `Query failed (exit code ${code}). Please try again.` : 'Something went wrong. Please try again.'),
            sessionId: null,
            costUsd: 0,
          });
        }
      });
    });

    child.on('error', (err) => {
      clearTimeout(timeout);
      settle(() => reject(err));
    });

    // Send query command
    child.stdin.write(JSON.stringify(queryCommand) + '\n');
  });
}

// ─── Bot Instance Management ─────────────────────────────────────

/** @type {Map<string, object>} platform -> active bot instance (TelegramBot | DiscordBot) */
const _bots = new Map();
/** Partially-started bots whose stop failed; retained solely for shutdown retry. */
const _cleanupBots = new Set();

// Core service instances are constructed only after Rust activates this exact
// process generation. PairingManager performs a disk read in its constructor,
// so even apparently harmless eager construction violates Prepared isolation.
export let tokenStore = null;
export let pairingManager = null;
export let sessionManager = null;
export let messageQueue = null;

function initializeServiceInstances() {
  if (tokenStore || pairingManager || sessionManager || messageQueue) {
    throw new Error('Bot service instances are already initialized');
  }
  tokenStore = new TokenStore();
  pairingManager = new PairingManager();
  sessionManager = new SessionManager({
    getPairingFn: (platform, userId) => pairingManager.getPairing(platform, userId),
  });
  messageQueue = new MessageQueue();
}

/**
 * Create a bot instance for the given platform.
 * @param {string} platform - 'telegram' | 'discord'
 * @param {string} token - Bot token
 * @returns {TelegramBot|DiscordBot|null}
 */
function _createBot(platform, token) {
  const deps = {
    token,
    pairingManager,
    sessionManager,
    messageQueue,
    executeQuery,
    emit,
    log,
  };

  switch (platform) {
    case 'telegram':
      return new TelegramBot(deps);
    case 'discord':
      return new DiscordBot(deps);
    default:
      log(`Unknown platform: ${platform}`);
      return null;
  }
}

// ─── Command Router ──────────────────────────────────────────────

/**
 * Process a command received from Rust via stdin.
 * @param {object} cmd
 */
async function processCommand(cmd) {
  switch (cmd.type) {
    // NOTE: there is deliberately no 'configure' arm. Rust is the sole durable
    // owner of bot-tokens.json (bot_configure_platform: atomic write +
    // compensation + host restart); a host-side writer would silently
    // reintroduce dual ownership of a credentials file.

    case 'confirmPairing': {
      const { pairingCode } = cmd;
      const result = pairingManager.confirmCode(pairingCode);
      if (result) {
        log(`Pairing confirmed: ${result.id} (${result.platform}:${result.platformUsername})`);
        emit({ type: 'pairingConfirmed', pairing: result });
      } else {
        log('Pairing failed: invalid or expired code');
        emit({ type: 'error', message: 'Invalid or expired pairing code' });
      }
      break;
    }

    case 'revokePairing': {
      const { pairingId } = cmd;
      const revoked = pairingManager.revoke(pairingId);
      log(`Revoke pairing ${pairingId}: ${revoked ? 'success' : 'not found'}`);
      emit({ type: 'pairings', pairings: pairingManager.getAllPairings() });
      break;
    }

    case 'getPairings': {
      emit({ type: 'pairings', pairings: pairingManager.getAllPairings() });
      break;
    }

    case 'status': {
      emit({
        type: 'botServiceStatus',
        running: true,
        platforms: Object.fromEntries(
          [..._bots.entries()].map(([k, v]) => [k, { running: true }])
        ),
        queue: messageQueue.getStats(),
        pairings: pairingManager.getAllPairings().length,
      });
      // Re-emit per-platform botStatus so late-joining listeners get current state
      for (const [platform, bot] of _bots.entries()) {
        emit({ type: 'botStatus', platform, status: 'connected' });
      }
      // Also emit disconnected for configured-but-not-running platforms
      const tokens = tokenStore.read();
      for (const [platform, config] of Object.entries(tokens)) {
        if (config.enabled && config.token && !_bots.has(platform)) {
          emit({ type: 'botStatus', platform, status: 'disconnected' });
        }
      }
      break;
    }

    // VAL-013 — Pi credential HOT-SWAP handler. No Rust code sends
    // credentialsApply (src-tauri/tests/credential_hotswap_disabled.rs asserts
    // the producer is absent); credential changes restart the hosts, so this
    // handler is unreachable from the desktop app. When the command arrives,
    // the bot service mutates its OWN process.env for the Pi-provider env var,
    // updates ORION_PI_BYOK (VAL-014 billing skip), and resets the cached Pi
    // model registry so the next bot-driven Pi query re-reads env. The shared
    // helper NEVER logs the raw key.
    case 'credentialsApply': {
      try {
        // Dynamic import: keeps `@earendil-works/pi-coding-agent` (a transitive
        // dep of pi-model-registry.mjs) out of bot-service.mjs's static module
        // graph — it is only needed when a hot-swap actually fires.
        const { applyCredentialHotswap } = await import(
          '../engine/pi-model-registry.mjs'
        );
        applyCredentialHotswap(cmd);
      } catch (err) {
        log(`credentialsApply error: ${err?.message || err}`);
      }
      break;
    }

    case 'shutdown': {
      log('Shutdown requested');
      await shutdown();
      break;
    }

    default:
      log(`Unknown command type: ${cmd.type}`);
      emit({ type: 'error', message: `Unknown command: ${cmd.type}` });
  }
}

// ─── Lifecycle ───────────────────────────────────────────────────

async function startup() {
  log('Starting bot service...');
  log(`Identity: uid=${(process.env.FIREBASE_UID || '').slice(0, 8) || '(unset)'}..., vault=${process.env.ORION_VAULT_ROOT ? 'set' : '(unset)'}`);

  if (!tokenStore || !pairingManager || !sessionManager || !messageQueue) {
    throw new Error('Bot service instances are not initialized');
  }

  // Acquire advisory lock
  if (!acquireLock()) {
    throw new Error('Bot service advisory lock is unavailable');
  }
  lockAcquired = true;

  // Preserve per-platform availability: one stale token must not prevent a
  // separately configured platform from starting. A partially-started bot is
  // stopped before continuing; if that cleanup itself fails, activation fails
  // closed and retains the handle for the controller's shutdown retry.
  const tokens = tokenStore.read();
  for (const [platform, config] of Object.entries(tokens)) {
    if (!config.enabled || !config.token) continue;
    const bot = _createBot(platform, config.token);
    if (!bot) continue;
    try {
      await bot.start();
      _bots.set(platform, bot);
      log(`Started ${platform} bot`);
    } catch {
      try {
        await bot.stop();
      } catch (cleanupError) {
        _cleanupBots.add(bot);
        throw new Error(`Failed to clean up partially-started ${platform} bot`, {
          cause: cleanupError,
        });
      }
      log(`Failed to start ${platform} bot on startup`);
      emit({
        type: 'botStatus',
        platform,
        status: 'error',
        error: 'Configured bot failed to start',
      });
    }
  }

  emit({ type: 'botServiceStatus', running: true });
  log('Bot service ready');
}

function shutdown() {
  if (shutdownPromise) return shutdownPromise;
  shutdownPromise = (async () => {
    log('Shutting down...');

    let failedStops = 0;
    for (const [platform, bot] of [..._bots]) {
      try {
        log(`Stopping ${platform} bot`);
        await bot.stop();
        _bots.delete(platform);
      } catch {
        failedStops += 1;
        log(`Failed to stop ${platform} bot; shutdown will retry`);
      }
    }

    for (const bot of [..._cleanupBots]) {
      try {
        await bot.stop();
        _cleanupBots.delete(bot);
      } catch {
        failedStops += 1;
        log('Failed to stop a partially-started bot; shutdown will retry');
      }
    }

    if (failedStops > 0) {
      throw new Error(`Failed to stop ${failedStops} bot runtime(s)`);
    }

    releaseLock();
    emit({ type: 'botServiceStatus', running: false });
  })().catch((error) => {
    shutdownPromise = null;
    throw error;
  });
  return shutdownPromise;
}

function markTerminalHostFailure(error) {
  const terminalError = error instanceof Error
    ? error
    : new Error('Terminal bot host failure');
  terminalError.terminalHostFailure = true;
  return terminalError;
}

// ─── Main Loop ───────────────────────────────────────────────────

function createDefaultBotRuntime({ emit: emitRuntimeEvent, log: logRuntimeEvent }) {
  emitSink = emitRuntimeEvent;
  logSink = logRuntimeEvent;
  initializeServiceInstances();
  return Object.freeze({
    start: startup,
    processCommand,
    shutdown,
  });
}

/**
 * Build the protocol-3 Prepared -> Activated boundary around the bot runtime.
 * Construction, persisted token/pairing reads, lock acquisition, connections,
 * and status events all remain behind the generation-bound activation command.
 */
export function createBotHostController({
  env = process.env,
  emitEvent = writeProtocolEvent,
  logEvent = writeBotLog,
  createRuntime = createDefaultBotRuntime,
  cleanupTimeoutMs = 1_000,
} = {}) {
  const hostBirth = readHostBirthAttestation(env);
  if (hostBirth.hostRole !== 'bot') {
    throw new Error('Bot host birth role mismatch');
  }

  let runtime = null;
  let activationPublished = false;
  let shutdownRequested = false;
  let bufferedEvents = [];
  let cleanupTarget = null;
  let cleanupPromise = null;

  if (!Number.isFinite(cleanupTimeoutMs) || cleanupTimeoutMs <= 0) {
    throw new TypeError('Bot cleanup timeout must be positive');
  }

  const emitRuntimeEvent = (event) => {
    if (activationPublished) {
      emitEvent(event);
    } else {
      bufferedEvents.push(event);
    }
  };

  async function cleanupRuntime(target) {
    if (!target) return;
    if (cleanupTarget === target && cleanupPromise) return cleanupPromise;
    cleanupTarget = target;
    cleanupPromise = Promise.resolve().then(() => target.shutdown());
    try {
      await cleanupPromise;
      if (runtime === target) runtime = null;
    } catch (error) {
      if (cleanupTarget === target) {
        cleanupTarget = null;
        cleanupPromise = null;
      }
      throw error;
    }
  }

  async function cleanupRuntimeBounded(target) {
    if (!target) return;
    let timeout;
    const timeoutPromise = new Promise((_, reject) => {
      timeout = setTimeout(() => {
        const error = new Error('Bot runtime cleanup timed out');
        error.code = 'HOST_RUNTIME_CLEANUP_TIMEOUT';
        reject(error);
      }, cleanupTimeoutMs);
      timeout.unref?.();
    });
    try {
      await Promise.race([cleanupRuntime(target), timeoutPromise]);
    } finally {
      clearTimeout(timeout);
    }
  }

  async function failClosedRuntime() {
    activationPublished = false;
    bufferedEvents = [];
    try {
      await cleanupRuntimeBounded(runtime);
    } catch (error) {
      logEvent('Runtime cleanup failed after activation rejection');
      throw error;
    } finally {
      bufferedEvents = [];
    }
  }

  const activationGate = createHostActivationGate({
    processGeneration: env.ORION_PROCESS_GENERATION,
    async onActivate() {
      const candidate = createRuntime({
        emit: emitRuntimeEvent,
        log: logEvent,
      });
      if (
        !candidate ||
        typeof candidate.start !== 'function' ||
        typeof candidate.processCommand !== 'function' ||
        typeof candidate.shutdown !== 'function'
      ) {
        throw new Error('Bot runtime factory returned an invalid runtime');
      }
      runtime = candidate;
      await candidate.start();
      if (shutdownRequested) {
        throw new Error('Bot activation was interrupted by shutdown');
      }
    },
    async onShutdown() {
      shutdownRequested = true;
      bufferedEvents = [];
      await cleanupRuntime(runtime);
    },
  });

  return Object.freeze({
    emitHello() {
      return emitHostHello(emitEvent, hostBirth, HOST_VERSIONS);
    },
    emitReady() {
      return emitHostReady(emitEvent, hostBirth);
    },
    async handleCommand(command) {
      let gateResult;
      try {
        gateResult = await activationGate.handleCommand(command);
      } catch (error) {
        if (!activationGate.isActivated()) {
          try {
            await failClosedRuntime();
          } catch (cleanupError) {
            error.cleanupFailure = cleanupError;
          }
        }
        throw markTerminalHostFailure(error);
      }
      if (gateResult.handled) {
        if (gateResult.response) emitEvent(gateResult.response);
        if (
          command?.type === 'activate' &&
          gateResult.response?.ok === true &&
          !activationPublished
        ) {
          activationPublished = true;
          const pendingEvents = bufferedEvents;
          bufferedEvents = [];
          for (const event of pendingEvents) emitEvent(event);
        } else if (command?.type === 'activate' && gateResult.response?.ok === false) {
          try {
            await failClosedRuntime();
          } catch (error) {
            throw markTerminalHostFailure(error);
          }
          return Object.freeze({ ...gateResult, terminal: true });
        }
        return gateResult;
      }

      if (!runtime) throw new Error('Bot runtime is unavailable');
      const response = await runtime.processCommand(command);
      if (response) emitRuntimeEvent(response);
      return Object.freeze({ handled: false, response });
    },
    phase: activationGate.phase,
    isActivated: activationGate.isActivated,
  });
}

// Realpath both sides so inherited test-runner flags cannot suppress a real
// direct launch and symlinked entry paths still compare by identity.
export function isDirectExecution(moduleUrl, entryPath = process.argv[1]) {
  if (!entryPath) return false;
  const selfPath = fileURLToPath(moduleUrl);
  try {
    return realpathSync(entryPath) === realpathSync(selfPath);
  } catch {
    return resolve(entryPath) === selfPath;
  }
}

function main() {
  let controller;
  try {
    controller = createBotHostController();
  } catch (error) {
    writeBotLog(`FATAL: ${error?.message || error}`);
    process.exit(1);
  }

  controller.emitHello();
  const rl = createInterface({ input: process.stdin, terminal: false });
  let shuttingDown = false;
  let commandChain = Promise.resolve();
  let exitScheduled = false;
  let exitCode = 0;
  let forceExitTimer = null;

  const exitCleanly = (requestedExitCode = exitCode) => {
    if (exitScheduled) return;
    exitScheduled = true;
    exitCode = requestedExitCode;
    if (forceExitTimer) clearTimeout(forceExitTimer);
    rl.close();
    setImmediate(() => process.exit(exitCode));
  };

  const requestShutdown = (
    reason,
    command = { type: 'shutdown' },
    requestedExitCode = 0,
  ) => {
    if (shuttingDown) return;
    shuttingDown = true;
    exitCode = requestedExitCode;
    writeBotLog(reason);
    forceExitTimer = setTimeout(() => exitCleanly(requestedExitCode), 1_000);
    forceExitTimer.unref?.();
    Promise.resolve(controller.handleCommand(command))
      .catch(() => {
        writeBotLog('Shutdown cleanup failed; forcing exit');
      })
      .finally(() => exitCleanly(requestedExitCode));
  };

  rl.on('line', (line) => {
    if (!line.trim() || shuttingDown) return;
    let command;
    try {
      command = JSON.parse(line);
    } catch {
      requestShutdown('Malformed command input; shutting down', { type: 'shutdown' }, 1);
      return;
    }
    if (command.type === 'shutdown') {
      requestShutdown('Shutdown requested', command);
      return;
    }
    commandChain = commandChain
      .then(async () => {
        const result = await controller.handleCommand(command);
        if (result?.terminal === true) {
          requestShutdown(
            'Terminal host command failure; shutting down',
            { type: 'shutdown' },
            1,
          );
        }
      })
      .catch((error) => {
        if (error?.terminalHostFailure === true) {
          requestShutdown(
            'Terminal host command failure; shutting down',
            { type: 'shutdown' },
            1,
          );
        } else {
          writeBotLog('Command failed');
        }
      });
  });

  rl.on('close', () => {
    if (!shuttingDown) requestShutdown('stdin closed, shutting down');
  });
  onShutdown(() => requestShutdown('Signal received, shutting down'));

  // Ready means stdin dispatch is live, but the bot runtime remains inert.
  controller.emitReady();
}

if (isDirectExecution(import.meta.url, process.argv[1])) {
  main();
}

// Export for testing
export { splitMessage, emit, log };
