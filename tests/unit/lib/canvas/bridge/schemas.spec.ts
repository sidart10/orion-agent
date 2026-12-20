/**
 * OrionBridge schema validation tests (P7a / IMPL-017)
 *
 * Covers every InputSchema + OutputSchema with at least one VALID and one
 * INVALID case per direction per method (9 methods x 2 directions = 18 base
 * cases), plus adversarial security cases (path traversal, oversized strings,
 * bad state keys, scheme injection) per the NomShub Cursor sandbox-breakout
 * CVE lesson: every iframe message is treated as untrusted.
 *
 * @see src/lib/canvas/bridge/schemas.ts
 */

import { describe, it, expect } from 'vitest';
import {
  ResolveMediaInputSchema,
  ResolveMediaOutputSchema,
  VaultListInputSchema,
  VaultListOutputSchema,
  VaultReadMediaInputSchema,
  VaultReadMediaOutputSchema,
  ToolsInvokeInputSchema,
  ToolsInvokeOutputSchema,
  StateSaveInputSchema,
  StateSaveOutputSchema,
  StateLoadInputSchema,
  StateLoadOutputSchema,
  EventsEmitInputSchema,
  EventsEmitOutputSchema,
  EventsOnInputSchema,
  EventsOnOutputSchema,
  SelectionSelectInputSchema,
  SelectionSelectOutputSchema,
  BridgeErrorSchema,
} from '@/lib/canvas/bridge/schemas';
import { createParentEndpoint } from '@/lib/canvas/bridge';

const errorOutput = {
  ok: false as const,
  error: { code: 'internal' as const, message: 'boom' },
};

// ============================================================================
// 1. resolveMedia
// ============================================================================
describe('resolveMedia schemas', () => {
  it('accepts a valid vault-relative path (input)', () => {
    expect(
      ResolveMediaInputSchema.safeParse({ path: 'Resources/media/images/cat.png' }).success,
    ).toBe(true);
  });

  it('rejects path traversal (input)', () => {
    expect(
      ResolveMediaInputSchema.safeParse({ path: '../../../etc/passwd' }).success,
    ).toBe(false);
  });

  it('rejects embedded traversal mid-path (input)', () => {
    expect(ResolveMediaInputSchema.safeParse({ path: 'a/b/../../c' }).success).toBe(false);
  });

  it('rejects absolute paths (input)', () => {
    expect(ResolveMediaInputSchema.safeParse({ path: '/etc/passwd' }).success).toBe(false);
  });

  it('rejects URL-scheme injection (input)', () => {
    expect(
      ResolveMediaInputSchema.safeParse({ path: 'file:///etc/passwd' }).success,
    ).toBe(false);
  });

  it('rejects an oversized path (input)', () => {
    expect(ResolveMediaInputSchema.safeParse({ path: 'a'.repeat(3000) }).success).toBe(false);
  });

  it('accepts a valid resolved asset URL (output)', () => {
    expect(
      ResolveMediaOutputSchema.safeParse({ ok: true, assetUrl: 'asset://localhost/cat.png' })
        .success,
    ).toBe(true);
  });

  it('accepts an error output', () => {
    expect(ResolveMediaOutputSchema.safeParse(errorOutput).success).toBe(true);
  });

  it('rejects a non-URL assetUrl (output)', () => {
    expect(
      ResolveMediaOutputSchema.safeParse({ ok: true, assetUrl: 'not a url' }).success,
    ).toBe(false);
  });
});

// ============================================================================
// 2. vault.list
// ============================================================================
describe('vault.list schemas', () => {
  it('accepts a valid category + optional fields (input)', () => {
    expect(
      VaultListInputSchema.safeParse({ category: 'images', query: 'cat', limit: 50 }).success,
    ).toBe(true);
  });

  it('rejects an unknown category (input)', () => {
    expect(VaultListInputSchema.safeParse({ category: 'spreadsheets' }).success).toBe(false);
  });

  it('rejects an out-of-range limit (input)', () => {
    expect(
      VaultListInputSchema.safeParse({ category: 'images', limit: 9999 }).success,
    ).toBe(false);
  });

  it('accepts a valid items list (output)', () => {
    expect(
      VaultListOutputSchema.safeParse({
        ok: true,
        items: [{ path: 'Resources/media/images/a.png', name: 'a.png', category: 'images' }],
      }).success,
    ).toBe(true);
  });

  it('rejects items with a bad category (output)', () => {
    expect(
      VaultListOutputSchema.safeParse({
        ok: true,
        items: [{ path: 'x', name: 'x', category: 'spreadsheets' }],
      }).success,
    ).toBe(false);
  });
});

// ============================================================================
// 3. vault.readMedia
// ============================================================================
describe('vault.readMedia schemas', () => {
  it('accepts a valid path (input)', () => {
    expect(
      VaultReadMediaInputSchema.safeParse({ path: 'Resources/media/videos/clip.mp4' }).success,
    ).toBe(true);
  });

  it('rejects traversal (input)', () => {
    expect(VaultReadMediaInputSchema.safeParse({ path: '../secret' }).success).toBe(false);
  });

  it('accepts a valid read result (output)', () => {
    expect(
      VaultReadMediaOutputSchema.safeParse({
        ok: true,
        assetUrl: 'asset://localhost/clip.mp4',
        mimeType: 'video/mp4',
      }).success,
    ).toBe(true);
  });

  it('rejects a missing assetUrl (output)', () => {
    expect(
      VaultReadMediaOutputSchema.safeParse({ ok: true, mimeType: 'video/mp4' }).success,
    ).toBe(false);
  });
});

// ============================================================================
// 4. tools.invoke
// ============================================================================
describe('tools.invoke schemas', () => {
  it('accepts a valid tool name + args (input)', () => {
    expect(
      ToolsInvokeInputSchema.safeParse({
        name: 'mcp__canvas__canvas',
        args: { action: 'html', content: '<p>hi</p>' },
      }).success,
    ).toBe(true);
  });

  it('rejects a missing tool name (input)', () => {
    expect(ToolsInvokeInputSchema.safeParse({ args: {} }).success).toBe(false);
  });

  it('rejects a tool name with shell metacharacters (input)', () => {
    expect(
      ToolsInvokeInputSchema.safeParse({ name: 'tool; rm -rf /' }).success,
    ).toBe(false);
  });

  it('accepts a valid result (output)', () => {
    expect(
      ToolsInvokeOutputSchema.safeParse({ ok: true, result: { rendered: true } }).success,
    ).toBe(true);
  });

  it('rejects a success output missing result (output)', () => {
    expect(ToolsInvokeOutputSchema.safeParse({ ok: true }).success).toBe(false);
  });
});

// ============================================================================
// 5. state.save
// ============================================================================
describe('state.save schemas', () => {
  it('accepts a valid key + serializable value (input)', () => {
    expect(
      StateSaveInputSchema.safeParse({ key: 'form.draft', value: { name: 'Sid' } }).success,
    ).toBe(true);
  });

  it('rejects a key with a path separator (input)', () => {
    expect(
      StateSaveInputSchema.safeParse({ key: 'a/b/c', value: 1 }).success,
    ).toBe(false);
  });

  it('rejects a key with traversal (input)', () => {
    expect(StateSaveInputSchema.safeParse({ key: '..evil', value: 1 }).success).toBe(false);
  });

  it('accepts a valid saved acknowledgement (output)', () => {
    expect(StateSaveOutputSchema.safeParse({ ok: true, saved: true }).success).toBe(true);
  });

  it('rejects saved:false (output)', () => {
    expect(StateSaveOutputSchema.safeParse({ ok: true, saved: false }).success).toBe(false);
  });
});

// ============================================================================
// 6. state.load
// ============================================================================
describe('state.load schemas', () => {
  it('accepts a valid key (input)', () => {
    expect(StateLoadInputSchema.safeParse({ key: 'theme' }).success).toBe(true);
  });

  it('rejects an empty key (input)', () => {
    expect(StateLoadInputSchema.safeParse({ key: '' }).success).toBe(false);
  });

  it('accepts a found value (output)', () => {
    expect(
      StateLoadOutputSchema.safeParse({ ok: true, found: true, value: { x: 1 } }).success,
    ).toBe(true);
  });

  it('accepts a not-found result (output)', () => {
    expect(StateLoadOutputSchema.safeParse({ ok: true, found: false }).success).toBe(true);
  });

  it('rejects a success output missing the found flag (output)', () => {
    expect(StateLoadOutputSchema.safeParse({ ok: true, value: 1 }).success).toBe(false);
  });
});

// ============================================================================
// 7. events.emit
// ============================================================================
describe('events.emit schemas', () => {
  it('accepts a valid event name + payload (input)', () => {
    expect(
      EventsEmitInputSchema.safeParse({ name: 'form.submit', payload: { id: 1 } }).success,
    ).toBe(true);
  });

  it('rejects an event name starting with a non-letter (input)', () => {
    expect(EventsEmitInputSchema.safeParse({ name: '123bad' }).success).toBe(false);
  });

  it('accepts an emitted acknowledgement (output)', () => {
    expect(EventsEmitOutputSchema.safeParse({ ok: true, emitted: true }).success).toBe(true);
  });

  it('rejects emitted:false (output)', () => {
    expect(EventsEmitOutputSchema.safeParse({ ok: true, emitted: false }).success).toBe(false);
  });
});

// ============================================================================
// 8. events.on
// ============================================================================
describe('events.on schemas', () => {
  it('accepts a valid event name (input)', () => {
    expect(EventsOnInputSchema.safeParse({ name: 'theme.changed' }).success).toBe(true);
  });

  it('rejects an event name with whitespace (input)', () => {
    expect(EventsOnInputSchema.safeParse({ name: 'bad name' }).success).toBe(false);
  });

  it('accepts a subscription id (output)', () => {
    expect(
      EventsOnOutputSchema.safeParse({ ok: true, subscriptionId: 'sub_1' }).success,
    ).toBe(true);
  });

  it('rejects an empty subscription id (output)', () => {
    expect(
      EventsOnOutputSchema.safeParse({ ok: true, subscriptionId: '' }).success,
    ).toBe(false);
  });
});

// ============================================================================
// 9. selection.select
// ============================================================================
describe('selection.select schemas', () => {
  it('accepts a valid DOM selection payload (input)', () => {
    expect(
      SelectionSelectInputSchema.safeParse({
        selector: '#hero > h1',
        computedStyle: { color: 'rgb(0,0,0)' },
        dataAttrs: { 'data-id': '42' },
        sourceFile: 'Projects/site/index.html',
        textContent: 'Welcome',
      }).success,
    ).toBe(true);
  });

  it('rejects a missing selector (input)', () => {
    expect(SelectionSelectInputSchema.safeParse({ textContent: 'x' }).success).toBe(false);
  });

  it('rejects a sourceFile with traversal (input)', () => {
    expect(
      SelectionSelectInputSchema.safeParse({
        selector: '#x',
        sourceFile: '../../etc/passwd',
      }).success,
    ).toBe(false);
  });

  it('accepts an accepted acknowledgement (output)', () => {
    expect(
      SelectionSelectOutputSchema.safeParse({ ok: true, accepted: true }).success,
    ).toBe(true);
  });

  it('rejects accepted:false (output)', () => {
    expect(
      SelectionSelectOutputSchema.safeParse({ ok: true, accepted: false }).success,
    ).toBe(false);
  });
});

// ============================================================================
// Shared error schema
// ============================================================================
describe('BridgeErrorSchema', () => {
  it('accepts a well-formed error', () => {
    expect(
      BridgeErrorSchema.safeParse({
        ok: false,
        error: { code: 'notImplemented', message: 'nope' },
      }).success,
    ).toBe(true);
  });

  it('rejects an unknown error code', () => {
    expect(
      BridgeErrorSchema.safeParse({ ok: false, error: { code: 'kaboom', message: 'x' } }).success,
    ).toBe(false);
  });
});

// ============================================================================
// createParentEndpoint stub — every method returns notImplemented (DARK)
// ============================================================================
describe('createParentEndpoint placeholder', () => {
  it('returns an endpoint whose every method resolves to notImplemented', async () => {
    const bridge = createParentEndpoint();

    const results = await Promise.all([
      bridge.resolveMedia({ path: 'Resources/media/images/a.png' }),
      bridge.vault.list({ category: 'images' }),
      bridge.vault.readMedia({ path: 'Resources/media/images/a.png' }),
      bridge.tools.invoke({ name: 'mcp__canvas__canvas' }),
      bridge.state.save({ key: 'k', value: 1 }),
      bridge.state.load({ key: 'k' }),
      bridge.events.emit({ name: 'e' }),
      bridge.events.on({ name: 'e' }, () => {}),
      bridge.selection.select({ selector: '#x' }),
    ]);

    expect(results).toHaveLength(9);
    for (const r of results) {
      expect(r.ok).toBe(false);
      if (r.ok === false) {
        expect(r.error.code).toBe('notImplemented');
      }
    }
  });
});
