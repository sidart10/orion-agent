/**
 * pi-system-prompt SWAP semantics (VAL-009).
 *
 * Asserts that buildOrionSystemPrompt SWAPS the Orion personality/identity for
 * a selected agent's body instead of LAYERING it:
 *
 *   - agentBody present (non-empty post-trim) → agent body REPLACES the Orion
 *     identity sections. The hardcoded "You are Orion Butler" identity line and
 *     the injected `personality` prose are DROPPED. Operational sections
 *     (auto-memory, vault path, mcp proxy) survive.
 *   - agentBody absent → FULL Orion personality (unchanged safety-rail fallback).
 *   - agentBody whitespace-only → FALLS BACK to full Orion personality (§4.4a:
 *     never ship an identity-less prompt).
 *   - Auto-memory (operational) survives in BOTH the agent-selected and default
 *     branches.
 *
 * Sentinels chosen from the live builder:
 *   - ORION_IDENTITY_SENTINEL: the hardcoded identity line emitted in section 1.
 *   - PERSONALITY_SENTINEL: the caller-supplied personality prose (17 system files).
 *   - MEMORY_SENTINEL / MEMORY_DIRECTIVE: the auto-memory section heading +
 *     persistence directive emitted by buildAutoMemorySection.
 */
import { describe, it, expect } from 'vitest';
import { buildOrionSystemPrompt } from '../../../../src-tauri/sidecar/engine/pi-system-prompt.mjs';

// Sentinel unique to the Orion personality/identity section (section 1 of the
// builder — the hardcoded "You are Orion Butler" identity prose).
const ORION_IDENTITY_SENTINEL = 'You are Orion Butler, a personal AI assistant';
// Sentinel for the caller-supplied personality prose (the 17 system files).
const PERSONALITY_SENTINEL = 'ORION_PERSONALITY_SENTINEL_VAL_009';
// Sentinels unique to the auto-memory (OPERATIONAL) section.
const MEMORY_HEADING = '# Memory';
const MEMORY_DIRECTIVE = 'This directory already exists';

const AGENT_BODY = 'You are the Architect agent. AGENT_BODY_SENTINEL_VAL_009 — speak with structure.';
const FAKE_MEMORY_DIR = '/tmp/orion-val009-nonexistent/.orion/memory';

describe('VAL-009: Pi system prompt swaps identity for the selected agent', () => {
  // ── 7.4c: SWAP when agentBody is present ────────────────────────────────
  it('agentBody present → contains the agent body and DROPS the Orion identity', () => {
    const prompt = buildOrionSystemPrompt({
      personality: PERSONALITY_SENTINEL,
      webServers: [],
      agentBody: AGENT_BODY,
    });
    // Agent identity is present
    expect(prompt).toContain('AGENT_BODY_SENTINEL_VAL_009');
    expect(prompt).toContain(AGENT_BODY);
    // Orion personality/identity is DROPPED (swap, not layer)
    expect(prompt).not.toContain(ORION_IDENTITY_SENTINEL);
    expect(prompt).not.toContain(PERSONALITY_SENTINEL);
    // No "Active Agent Identity" wrapper — the agent IS the identity now
    expect(prompt).not.toContain('## Active Agent Identity');
  });

  // ── 7.4c: default (no agent) keeps full Orion personality ───────────────
  it('agentBody absent → contains the full Orion personality + identity', () => {
    const prompt = buildOrionSystemPrompt({
      personality: PERSONALITY_SENTINEL,
      webServers: [],
    });
    expect(prompt).toContain(ORION_IDENTITY_SENTINEL);
    expect(prompt).toContain(PERSONALITY_SENTINEL);
  });

  // ── 7.4d-a: whitespace agentBody falls back to full personality ─────────
  it('agentBody whitespace-only → FALLS BACK to full Orion personality (safety rail 4.4a)', () => {
    const prompt = buildOrionSystemPrompt({
      personality: PERSONALITY_SENTINEL,
      webServers: [],
      agentBody: '   \n\t  ',
    });
    // Safety rail: never ship an identity-less prompt
    expect(prompt).toContain(ORION_IDENTITY_SENTINEL);
    expect(prompt).toContain(PERSONALITY_SENTINEL);
    // Whitespace body must not leak in
    expect(prompt).not.toContain('## Active Agent Identity');
  });

  it('agentBody empty-string → FALLS BACK to full Orion personality', () => {
    const prompt = buildOrionSystemPrompt({
      personality: PERSONALITY_SENTINEL,
      webServers: [],
      agentBody: '',
    });
    expect(prompt).toContain(ORION_IDENTITY_SENTINEL);
    expect(prompt).toContain(PERSONALITY_SENTINEL);
  });

  // ── Operational section (auto-memory) survives in BOTH branches ─────────
  it('auto-memory section survives when an agent is selected (operational, not identity)', () => {
    const prompt = buildOrionSystemPrompt({
      personality: PERSONALITY_SENTINEL,
      webServers: [],
      agentBody: AGENT_BODY,
      memoryDir: FAKE_MEMORY_DIR,
    });
    // Agent swap happened
    expect(prompt).toContain('AGENT_BODY_SENTINEL_VAL_009');
    expect(prompt).not.toContain(PERSONALITY_SENTINEL);
    // Auto-memory (operational) still present
    expect(prompt).toContain(MEMORY_HEADING);
    expect(prompt).toContain(MEMORY_DIRECTIVE);
  });

  it('auto-memory section survives in the default (no agent) branch', () => {
    const prompt = buildOrionSystemPrompt({
      personality: PERSONALITY_SENTINEL,
      webServers: [],
      memoryDir: FAKE_MEMORY_DIR,
    });
    expect(prompt).toContain(PERSONALITY_SENTINEL);
    expect(prompt).toContain(MEMORY_HEADING);
    expect(prompt).toContain(MEMORY_DIRECTIVE);
  });

  // ── Other operational sections survive the swap ─────────────────────────
  it('vault-path + mcp-proxy operational sections survive the swap', () => {
    const prompt = buildOrionSystemPrompt({
      personality: PERSONALITY_SENTINEL,
      webServers: ['exa'],
      agentBody: AGENT_BODY,
      vaultRoot: '/tmp/orion-val009-vault',
    });
    expect(prompt).toContain('AGENT_BODY_SENTINEL_VAL_009');
    expect(prompt).not.toContain(PERSONALITY_SENTINEL);
    // Operational: PARA workspace path + mcp proxy section
    expect(prompt).toContain('## PARA Workspace Root');
    expect(prompt).toContain('## Available Tools via the `mcp` proxy');
  });

  // ── agentCatalog stays null/unused permanently ──────────────────────────
  it('does not require agentCatalog (stays null) — no agent-name catalog injected', () => {
    const prompt = buildOrionSystemPrompt({
      personality: PERSONALITY_SENTINEL,
      webServers: [],
      agentBody: AGENT_BODY,
      agentCatalog: null,
    });
    expect(prompt).toContain('AGENT_BODY_SENTINEL_VAL_009');
    expect(typeof prompt).toBe('string');
  });
});

// ── 5.1: systemToolsProse (harness/tools layer) survives the agent-bind swap ──
// LIVE BUG: before 5.1, a bound Pi agent dropped `personality` wholesale, taking
// the white-label/anti-leak guardrails with it. The harness layer now rides in
// `systemToolsProse`, pushed ONLY when an agent is bound (it is the complement
// of the dropped `personality`; the unbound full `personality` already carries
// it, so it must NOT be double-injected). Mirrors the Claude split exactly.
describe('5.1: systemToolsProse survives the agent-bind swap', () => {
  const TOOLS_SENTINEL = 'SYSTEM_TOOLS_PROSE_SENTINEL_5_1 — anti-leak guardrails';

  it('agentBody present → systemToolsProse IS injected (anti-leak survives)', () => {
    const prompt = buildOrionSystemPrompt({
      personality: PERSONALITY_SENTINEL,
      systemToolsProse: TOOLS_SENTINEL,
      webServers: [],
      agentBody: AGENT_BODY,
    });
    expect(prompt).toContain('AGENT_BODY_SENTINEL_VAL_009');
    expect(prompt).not.toContain(PERSONALITY_SENTINEL); // identity swapped out
    expect(prompt).toContain(TOOLS_SENTINEL); // harness/anti-leak survives
  });

  it('agentBody absent → systemToolsProse NOT double-injected (full personality carries it)', () => {
    const prompt = buildOrionSystemPrompt({
      personality: PERSONALITY_SENTINEL,
      systemToolsProse: TOOLS_SENTINEL,
      webServers: [],
    });
    expect(prompt).toContain(PERSONALITY_SENTINEL); // full identity present
    expect(prompt).not.toContain(TOOLS_SENTINEL); // not separately pushed
  });
});
