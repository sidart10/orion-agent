import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as registration from '../../../../src-tauri/sidecar/engine/pi-tool-registration.mjs';

const modulePath = resolve(
  process.cwd(),
  'src-tauri/sidecar/engine/pi-tool-registration.mjs',
);

describe('pi-tool-registration', () => {
  it('provides a dedicated Pi 0.80 tool registration boundary', () => {
    expect(existsSync(modulePath)).toBe(true);
    expect(typeof registration.preparePiToolRegistration).toBe('function');
    expect(typeof registration.assertPiToolRegistration).toBe('function');
  });

  const definition = (name: string, overrides: Record<string, unknown> = {}) => ({
    name,
    label: name,
    description: `${name} tool`,
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    execute: async () => ({ content: [{ type: 'text', text: name }], details: {} }),
    ...overrides,
  });

  it('maps final wrapped definitions to an exact Pi 0.80 allowlist without cloning', () => {
    const read = definition('read');
    const queryPara = definition('mcp__orion__query_para');

    const prepared = registration.preparePiToolRegistration({
      baseTools: [read],
      customTools: [queryPara],
      contextLabel: 'unit',
    });

    expect(prepared.contractVersion).toBe(registration.PI_TOOL_REGISTRATION_CONTRACT_VERSION);
    expect(prepared.tools).toEqual(['read', 'mcp__orion__query_para']);
    expect(prepared.expectedActiveToolNames).toEqual(prepared.tools);
    expect(prepared.customTools).toEqual([read, queryPara]);
    expect(prepared.customTools[0]).toBe(read);
    expect(prepared.customTools[1]).toBe(queryPara);
    expect(prepared.definitionByName.get('read')).toBe(read);
    expect(prepared.definitionByName.get('mcp__orion__query_para')).toBe(queryPara);
    expect(prepared.fingerprint).toMatch(/^pi-tool-registration\/v1\/[a-f0-9]{64}$/);
  });

  it.each([
    ['non-object definition', null],
    ['missing name', definition('read', { name: undefined })],
    ['empty name', definition('')],
    ['padded name', definition(' read ')],
    ['missing parameters', definition('read', { parameters: undefined })],
    ['array parameters', definition('read', { parameters: [] })],
    ['missing execute', definition('read', { execute: undefined })],
  ])('rejects %s before the SDK sees it', (_label, invalidDefinition) => {
    expect(() =>
      registration.preparePiToolRegistration({ baseTools: [invalidDefinition] }),
    ).toThrowError(
      expect.objectContaining({
        name: 'PiToolRegistrationInvalidError',
        code: 'PI_TOOL_REGISTRATION_INVALID',
      }),
    );
  });

  it('rejects duplicate names across base and custom definitions', () => {
    expect(() =>
      registration.preparePiToolRegistration({
        baseTools: [definition('read')],
        customTools: [definition('read')],
        contextLabel: 'duplicate-test',
      }),
    ).toThrowError(
      expect.objectContaining({
        name: 'PiToolRegistrationDuplicateError',
        code: 'PI_TOOL_REGISTRATION_DUPLICATE',
        diagnostic: expect.objectContaining({ toolNames: ['read'] }),
      }),
    );
  });

  it('rejects an empty surface by default and permits only explicit tool-free sessions', () => {
    expect(() => registration.preparePiToolRegistration({})).toThrowError(
      expect.objectContaining({
        name: 'PiToolRegistrationEmptyError',
        code: 'PI_TOOL_REGISTRATION_EMPTY',
      }),
    );

    const prepared = registration.preparePiToolRegistration({ allowEmpty: true });
    expect(prepared.tools).toEqual([]);
    expect(prepared.customTools).toEqual([]);
  });

  it('asserts exact active/registered names and exact wrapped definition identity', () => {
    const read = definition('read');
    const queryPara = definition('mcp__orion__query_para');
    const prepared = registration.preparePiToolRegistration({
      baseTools: [read],
      customTools: [queryPara],
    });
    const byName = new Map([
      ['read', read],
      ['mcp__orion__query_para', queryPara],
    ]);
    const session = {
      getActiveToolNames: () => ['read', 'mcp__orion__query_para'],
      getAllTools: () =>
        ['read', 'mcp__orion__query_para'].map((name) => ({
          name,
          sourceInfo: { source: 'sdk', path: `<sdk:${name}>` },
        })),
      getToolDefinition: (name: string) => byName.get(name),
    };

    const diagnostic = registration.assertPiToolRegistration(session, prepared);

    expect(diagnostic).toEqual({
      registrationVersion: registration.PI_TOOL_REGISTRATION_CONTRACT_VERSION,
      expectedToolCount: 2,
      registeredToolCount: 2,
      activeToolCount: 2,
      sdkToolCount: 2,
      toolNameFingerprint: prepared.fingerprint,
      toolNames: ['read', 'mcp__orion__query_para'],
    });
  });

  it.each([
    {
      label: 'missing active tool',
      active: ['read'],
      registered: ['read', 'mcp__orion__query_para'],
      definitionFor: (name: string, expected: Map<string, unknown>) => expected.get(name),
    },
    {
      label: 'unexpected registered tool',
      active: ['read', 'mcp__orion__query_para'],
      registered: ['read', 'mcp__orion__query_para', 'bash'],
      definitionFor: (name: string, expected: Map<string, unknown>) => expected.get(name),
    },
    {
      label: 'raw vendor definition won',
      active: ['read', 'mcp__orion__query_para'],
      registered: ['read', 'mcp__orion__query_para'],
      definitionFor: (name: string, expected: Map<string, unknown>) =>
        name === 'read' ? definition('read') : expected.get(name),
    },
  ])('fails closed on $label', ({ active, registered, definitionFor }) => {
    const read = definition('read');
    const queryPara = definition('mcp__orion__query_para');
    const prepared = registration.preparePiToolRegistration({
      baseTools: [read],
      customTools: [queryPara],
    });
    const session = {
      getActiveToolNames: () => active,
      getAllTools: () =>
        registered.map((name) => ({
          name,
          sourceInfo: { source: name === 'bash' ? 'builtin' : 'sdk' },
        })),
      getToolDefinition: (name: string) => definitionFor(name, prepared.definitionByName),
    };

    expect(() => registration.assertPiToolRegistration(session, prepared)).toThrowError(
      expect.objectContaining({
        name: 'PiToolSurfaceMismatchError',
        code: 'PI_TOOL_SURFACE_MISMATCH',
        diagnostic: expect.objectContaining({
          registrationVersion: registration.PI_TOOL_REGISTRATION_CONTRACT_VERSION,
          expectedToolCount: 2,
          toolNameFingerprint: prepared.fingerprint,
          toolNames: ['read', 'mcp__orion__query_para'],
        }),
      }),
    );
  });

  it('keeps mismatch diagnostics bounded to exact tool names', () => {
    const definitions = Array.from({ length: 70 }, (_, index) => definition(`tool_${index}`));
    const prepared = registration.preparePiToolRegistration({ baseTools: definitions });
    const session = {
      getActiveToolNames: () => [],
      getAllTools: () => [],
      getToolDefinition: () => undefined,
    };

    try {
      registration.assertPiToolRegistration(session, prepared);
      throw new Error('expected assertion failure');
    } catch (error) {
      expect(error).toBeInstanceOf(registration.PiToolSurfaceMismatchError);
      expect((error as { diagnostic: { toolNames: string[] } }).diagnostic.toolNames).toEqual(
        definitions.slice(0, registration.PI_TOOL_DIAGNOSTIC_NAME_LIMIT).map((tool) => tool.name),
      );
      expect((error as { diagnostic: { toolNames: string[] } }).diagnostic.toolNames).toHaveLength(32);
    }
  });

  it('caps every diagnostic tool name at 128 characters', () => {
    const prepared = registration.preparePiToolRegistration({
      baseTools: [definition(`tool_${'x'.repeat(200)}`)],
    });
    const session = {
      getActiveToolNames: () => [],
      getAllTools: () => [],
      getToolDefinition: () => undefined,
    };

    expect(() => registration.assertPiToolRegistration(session, prepared)).toThrowError(
      expect.objectContaining({
        diagnostic: expect.objectContaining({
          toolNames: [expect.stringMatching(/^.{128}$/)],
        }),
      }),
    );
  });
});

// ---------------------------------------------------------------------------
// Spec 6 (A4) — extendPreparedWithPackageTools: package extension tools join
// the expected surface (names + definition identity + recomputed fingerprint)
// without ever entering the createAgentSession tools/customTools payload.
// ---------------------------------------------------------------------------
describe('extendPreparedWithPackageTools (Spec 6)', () => {
  const definitionFor = (name: string) => ({
    name,
    parameters: { type: 'object', properties: {} },
    execute: async () => ({}),
  });

  const basePrepared = () =>
    registration.preparePiToolRegistration({
      baseTools: [definitionFor('read')],
      customTools: [definitionFor('knowledge_search')],
    });

  it('appends package names + defs and recomputes the fingerprint over the combined surface', () => {
    const prepared = basePrepared();
    const pkgDef = definitionFor('mcp__orion__query_para');
    const extended = registration.extendPreparedWithPackageTools(prepared, [pkgDef]);
    expect(extended.expectedActiveToolNames).toEqual([
      'read',
      'knowledge_search',
      'mcp__orion__query_para',
    ]);
    expect(extended.definitionByName.get('mcp__orion__query_para')).toBe(pkgDef);
    expect(extended.fingerprint).toBe(
      registration.buildPiToolRegistrationFingerprint(extended.expectedActiveToolNames),
    );
    expect(extended.fingerprint).not.toBe(prepared.fingerprint);
    // `tools` is Pi's activation ALLOWLIST — package names must appear
    // (empirically proven by the extension-factory row of
    // pi-tool-registration-real-package.spec.ts); customTools stays the
    // un-extended payload (the extension registers the rest).
    expect(extended.tools).toEqual(extended.expectedActiveToolNames);
    expect(extended.customTools).toEqual(prepared.customTools);
    // Original record is not mutated.
    expect(prepared.expectedActiveToolNames).toEqual(['read', 'knowledge_search']);
  });

  it('returns the prepared record unchanged for an empty extension set', () => {
    const prepared = basePrepared();
    expect(registration.extendPreparedWithPackageTools(prepared, [])).toBe(prepared);
    expect(registration.extendPreparedWithPackageTools(prepared, undefined as never)).toBe(
      prepared,
    );
  });

  it('rejects a package tool name colliding with the prepared surface', () => {
    const prepared = basePrepared();
    expect(() =>
      registration.extendPreparedWithPackageTools(prepared, [definitionFor('knowledge_search')]),
    ).toThrowError(
      expect.objectContaining({ code: 'PI_TOOL_REGISTRATION_DUPLICATE' }),
    );
  });

  it('rejects invalid package defs (fail-closed)', () => {
    const prepared = basePrepared();
    expect(() =>
      registration.extendPreparedWithPackageTools(prepared, [{ name: 'broken' } as never]),
    ).toThrowError(
      expect.objectContaining({ code: 'PI_TOOL_REGISTRATION_INVALID' }),
    );
  });
});
