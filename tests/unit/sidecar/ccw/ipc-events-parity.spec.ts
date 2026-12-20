/**
 * CCW IPC Events Parity Test
 *
 * CRITICAL: Validates all 4 coordination points for CCW events.
 * Missing ANY one causes either a Rust compile error or silent data loss.
 *
 * 1. Every CHAT_EVENT_NAMES.CCW_* constant has a matching case in deliverEventToHandler
 * 2. Every CCW variant in StreamingEvent union has a matching CHAT_EVENT_NAMES entry
 * 3. CCW SidecarEvent variant names (camelCase) match the emit() type in sidecar JS
 * 4. ChatEventHandlers type has a handler for every CCW event
 *
 * History: during the F-003b 30-day alias window this table carried 3 extra
 * legacy rows (ccw*Update JSON tags via serde alias + onCcw*Update handler
 * keys). The aliases and legacy handlers were removed 2026-06-11 (F-003b R3
 * cleanup) — the table is back to the 3 canonical Orion rows.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const PROJECT_ROOT = join(__dirname, '..', '..', '..', '..');

// ── Helper: Read file content ──────────────────────────────────────────

function readSource(relativePath: string): string {
  return readFileSync(join(PROJECT_ROOT, relativePath), 'utf-8');
}

// ── CCW Event Names (single source of truth) ──────────────────────────
//
// The Tauri channels `orion://ccw/{flow,queue,loop}-update` are UNCHANGED
// per F-003b clarification #4 — the rename was on the Rust variant name +
// JSON wire tag only.

const CCW_EVENTS = [
  {
    name: 'ORION_FLOW_UPDATE',
    chatEventName: 'orion://ccw/flow-update',
    sidecarVariant: 'OrionFlowUpdate',
    sidecarJsonType: 'orionFlowUpdate',
    streamingEventType: 'CCW_FLOW_UPDATE',
    handlerName: 'onOrionFlowUpdate',
  },
  {
    name: 'ORION_QUEUE_UPDATE',
    chatEventName: 'orion://ccw/queue-update',
    sidecarVariant: 'OrionQueueUpdate',
    sidecarJsonType: 'orionQueueUpdate',
    streamingEventType: 'CCW_QUEUE_UPDATE',
    handlerName: 'onOrionQueueUpdate',
  },
  {
    name: 'ORION_LOOP_UPDATE',
    chatEventName: 'orion://ccw/loop-update',
    sidecarVariant: 'OrionLoopUpdate',
    sidecarJsonType: 'orionLoopUpdate',
    streamingEventType: 'CCW_LOOP_UPDATE',
    handlerName: 'onOrionLoopUpdate',
  },
];

describe('CCW IPC Events Parity', () => {
  // ── Point 1: CHAT_EVENT_NAMES constants ────────────────────────────

  describe('Point 1: CHAT_EVENT_NAMES constants', () => {
    const chatSubscription = readSource('src/lib/ipc/chat-subscription.ts');

    for (const event of CCW_EVENTS) {
      it(`has CHAT_EVENT_NAMES.${event.name} constant`, () => {
        // The channel constants keep their historical CCW_* keys (channel
        // names preserved per clarification #4) — match by VALUE.
        expect(chatSubscription).toMatch(
          new RegExp(`CCW_(?:FLOW|QUEUE|LOOP)_UPDATE:\\s*['"]${event.chatEventName}['"]`),
        );
      });
    }
  });

  // ── Point 2: deliverEventToHandler switch cases ────────────────────

  describe('Point 2: deliverEventToHandler switch cases', () => {
    const chatSubscription = readSource('src/lib/ipc/chat-subscription.ts');

    for (const event of CCW_EVENTS) {
      it(`has case for '${event.chatEventName}' in deliverEventToHandler`, () => {
        expect(chatSubscription).toContain(`case '${event.chatEventName}':`);
      });

      it(`calls handlers.${event.handlerName}`, () => {
        expect(chatSubscription).toContain(`handlers.${event.handlerName}?.(`);
      });
    }
  });

  // ── Point 3: StreamingEvent union types ────────────────────────────

  describe('Point 3: StreamingEvent union types', () => {
    const streamingEvents = readSource('src/machines/streaming/events.ts');

    for (const event of CCW_EVENTS) {
      it(`has type '${event.streamingEventType}' in StreamingEvent union`, () => {
        // Quote-agnostic regex — source uses double-quoted string literals.
        expect(streamingEvents).toMatch(
          new RegExp(`type:\\s*['"]${event.streamingEventType}['"]`),
        );
      });
    }
  });

  // ── Point 4: ChatEventHandlers interface ───────────────────────────

  describe('Point 4: ChatEventHandlers interface', () => {
    const chatTypes = readSource('src/lib/ipc/chat-types.ts');

    for (const event of CCW_EVENTS) {
      it(`has ${event.handlerName} in ChatEventHandlers`, () => {
        expect(chatTypes).toContain(`${event.handlerName}?:`);
      });
    }
  });

  // ── Point 5: Rust SidecarEvent variants (grep-based) ──────────────

  describe('Point 5: Rust SidecarEvent variants', () => {
    const eventsRs = readSource('src-tauri/src/sidecar/events.rs');

    for (const event of CCW_EVENTS) {
      it(`has ${event.sidecarVariant} variant in SidecarEvent`, () => {
        expect(eventsRs).toContain(event.sidecarVariant);
      });

      it(`has serde rename "${event.sidecarJsonType}" for ${event.sidecarVariant}`, () => {
        expect(eventsRs).toContain(`rename = "${event.sidecarJsonType}"`);
      });
    }
  });

  // ── Point 6: Rust routing.rs match coverage ────────────────────────

  describe('Point 6: Rust routing.rs match coverage', () => {
    const routingRs = readSource('src-tauri/src/sidecar/registry/routing.rs');

    for (const event of CCW_EVENTS) {
      it(`routes ${event.sidecarVariant} in routing.rs (request_id extraction)`, () => {
        expect(routingRs).toContain(`SidecarEvent::${event.sidecarVariant}`);
      });

      it(`emits "${event.chatEventName}" from routing.rs`, () => {
        expect(routingRs).toContain(`"${event.chatEventName}"`);
      });
    }
  });

  // ── Point 7: Streaming machine handlers ────────────────────────────

  describe('Point 7: Streaming machine handlers', () => {
    const machine = readSource('src/machines/streaming/machine.ts');

    for (const event of CCW_EVENTS) {
      it(`handles ${event.streamingEventType} in streaming machine`, () => {
        expect(machine).toContain(`${event.streamingEventType}:`);
      });
    }
  });

  // ── Completeness: No CCW events missing from any coordination point

  it('all CCW events are covered (sanity check)', () => {
    expect(CCW_EVENTS.length).toBe(3);
    expect(CCW_EVENTS.map(e => e.name)).toEqual([
      'ORION_FLOW_UPDATE',
      'ORION_QUEUE_UPDATE',
      'ORION_LOOP_UPDATE',
    ]);
  });
});
