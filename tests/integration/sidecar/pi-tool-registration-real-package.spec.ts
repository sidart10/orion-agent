import { afterEach, describe, expect, it } from 'vitest';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  assertPiToolRegistration,
  preparePiToolRegistration,
} from '../../../src-tauri/sidecar/engine/pi-tool-registration.mjs';

const sidecarPackageUrl = (packageName: string, entrypoint: string) =>
  pathToFileURL(
    resolve(
      process.cwd(),
      'src-tauri/sidecar/node_modules',
      packageName,
      'dist',
      entrypoint,
    ),
  ).href;

describe('Pi 0.80 real-package tool registration', () => {
  const createdSessions: Array<{ dispose: () => void }> = [];

  afterEach(() => {
    for (const session of createdSessions.splice(0)) session.dispose();
  });

  it('activates the exact allowlist and keeps Orion definitions over vendor built-ins', async () => {
    const [{ getModel }, codingAgent] = await Promise.all([
      import(
        /* @vite-ignore */ sidecarPackageUrl('@earendil-works/pi-ai', 'compat.js')
      ),
      import(
        /* @vite-ignore */ sidecarPackageUrl(
          '@earendil-works/pi-coding-agent',
          'index.js',
        )
      ),
    ]);
    const {
      createAgentSession,
      createReadTool,
      SessionManager,
      SettingsManager,
    } = codingAgent;
    const cwd = process.cwd();
    const wrappedRead = {
      ...createReadTool(cwd),
      description: 'orion-wrapped-read-regression-marker',
    };
    const queryPara = {
      name: 'mcp__orion__query_para',
      label: 'Query PARA',
      description: 'Read-only regression probe',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      execute: async () => ({
        content: [{ type: 'text', text: 'ok' }],
        details: {},
      }),
    };
    const prepared = preparePiToolRegistration({
      baseTools: [wrappedRead],
      customTools: [queryPara],
      contextLabel: 'real-package-test',
    });

    const created = await createAgentSession({
      cwd,
      model: getModel('openai', 'gpt-4.1'),
      sessionManager: SessionManager.inMemory(),
      settingsManager: SettingsManager.inMemory(),
      tools: prepared.tools,
      customTools: prepared.customTools,
    });
    createdSessions.push(created.session);

    const diagnostic = assertPiToolRegistration(created.session, prepared, {
      contextLabel: 'real-package-test',
    });

    expect(created.session.getActiveToolNames()).toEqual([
      'read',
      'mcp__orion__query_para',
    ]);
    expect(created.session.getToolDefinition('read')).toBe(wrappedRead);
    expect(created.session.getToolDefinition('mcp__orion__query_para')).toBe(queryPara);
    expect(created.session.getAllTools()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'read',
          description: 'orion-wrapped-read-regression-marker',
          sourceInfo: expect.objectContaining({ source: 'sdk' }),
        }),
        expect.objectContaining({
          name: 'mcp__orion__query_para',
          sourceInfo: expect.objectContaining({ source: 'sdk' }),
        }),
      ]),
    );
    expect(diagnostic).toMatchObject({
      expectedToolCount: 2,
      registeredToolCount: 2,
      activeToolCount: 2,
      sdkToolCount: 2,
      toolNameFingerprint: prepared.fingerprint,
    });
  });
});

// ---------------------------------------------------------------------------
// Spec 6 (A5) — extension-registered tools join the ACTIVE surface with
// definition identity preserved. This is the mechanism the @orion/pi-runtime
// package cutover rides: adapters register tools through an inline
// extensionFactory (same channel as the package extension), and
// assertPiToolRegistration must see them in getActiveToolNames/getAllTools
// with getToolDefinition returning the EXACT registered object.
// ---------------------------------------------------------------------------
describe('Pi 0.80 extension-factory tool registration (Spec 6)', () => {
  const createdSessions: Array<{ dispose: () => void }> = [];

  afterEach(() => {
    for (const session of createdSessions.splice(0)) session.dispose();
  });

  it('activates extension tools alongside tools/customTools and preserves identity', async () => {
    const [{ getModel }, codingAgent] = await Promise.all([
      import(
        /* @vite-ignore */ sidecarPackageUrl('@earendil-works/pi-ai', 'compat.js')
      ),
      import(
        /* @vite-ignore */ sidecarPackageUrl(
          '@earendil-works/pi-coding-agent',
          'index.js',
        )
      ),
    ]);
    const {
      createAgentSession,
      createReadTool,
      DefaultResourceLoader,
      SessionManager,
      SettingsManager,
    } = codingAgent;
    const cwd = process.cwd();
    const wrappedRead = { ...createReadTool(cwd) };
    const customProbe = {
      name: 'mcp__orion__query_para',
      label: 'Query PARA',
      description: 'custom probe',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      execute: async () => ({ content: [{ type: 'text', text: 'ok' }], details: {} }),
    };
    const extensionProbe = {
      name: 'mcp__canvas__canvas',
      label: 'Canvas',
      description: 'extension-registered probe',
      parameters: { type: 'object', properties: {} },
      execute: async () => ({ content: [{ type: 'text', text: 'ext-ok' }], details: {} }),
    };
    const prepared = preparePiToolRegistration({
      baseTools: [wrappedRead],
      customTools: [customProbe],
      contextLabel: 'extension-factory-test',
    });
    const { extendPreparedWithPackageTools } = await import(
      '../../../src-tauri/sidecar/engine/pi-tool-registration.mjs'
    );
    const extended = extendPreparedWithPackageTools(prepared, [extensionProbe], {
      contextLabel: 'extension-factory-test',
    });
    const resourceLoader = new DefaultResourceLoader({
      cwd,
      agentDir: cwd,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      extensionFactories: [
        async (pi: { registerTool: (tool: unknown) => void }) => {
          pi.registerTool(extensionProbe);
        },
      ],
    });
    await resourceLoader.reload();

    const created = await createAgentSession({
      cwd,
      model: getModel('openai', 'gpt-4.1'),
      sessionManager: SessionManager.inMemory(),
      settingsManager: SettingsManager.inMemory(),
      // Spec 6 finding: options.tools is an ALLOWLIST — extension tools
      // must be named there to enter the registry + active set. The
      // EXTENDED name list is the registration payload; customTools stays
      // the un-extended set (the extension registered the rest).
      tools: extended.expectedActiveToolNames,
      customTools: prepared.customTools,
      resourceLoader,
    });
    createdSessions.push(created.session);

    const active = created.session.getActiveToolNames();
    expect(active).toContain('read');
    expect(active).toContain('mcp__orion__query_para');
    expect(active).toContain('mcp__canvas__canvas');
    expect(created.session.getToolDefinition('mcp__canvas__canvas')).toBe(extensionProbe);

    // The extended prepared record (package-tool merge) asserts green
    // against the real session — the exact A5 production sequence.
    const diagnostic = assertPiToolRegistration(created.session, extended, {
      contextLabel: 'extension-factory-test',
    });
    expect(diagnostic.expectedToolCount).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// Spec 7 (F4/SPEC7-V-2) — composed CHILD surface at the real package-load seam
// ---------------------------------------------------------------------------
describe('Spec 7 (F4) — child session real surface (zero delta vs pre-Spec-7 children)', () => {
  const createdSessions: Array<{ dispose: () => void }> = [];

  afterEach(() => {
    for (const session of createdSessions.splice(0)) session.dispose();
  });

  it('extension-faithful child load exposes NO spawn_subagent / ask_user_question — name set byte-equal to pre-Spec-7 children', async () => {
    const [{ getModel }, codingAgent] = await Promise.all([
      import(/* @vite-ignore */ sidecarPackageUrl('@earendil-works/pi-ai', 'compat.js')),
      import(
        /* @vite-ignore */ sidecarPackageUrl('@earendil-works/pi-coding-agent', 'index.js')
      ),
    ]);
    const { createAgentSession, createReadTool, SessionManager, SettingsManager } =
      codingAgent;
    const { buildOrionRuntimeLoader, loadOrionRuntimePackage } = await import(
      '../../../src-tauri/sidecar/engine/orion-runtime-package.mjs'
    );
    const { buildPiHostServices } = await import(
      '../../../src-tauri/sidecar/engine/pi-host-services.mjs'
    );
    const { filterChildExtensionToolDefs } = await import(
      '../../../src-tauri/sidecar/engine/pi-session-host.mjs'
    );
    const { extendPreparedWithPackageTools } = await import(
      '../../../src-tauri/sidecar/engine/pi-tool-registration.mjs'
    );

    const cwd = process.cwd();
    // Runner-shaped child inputs: a fresh cwd-bound wrapper + one inherited
    // parent custom def (today's exact child composition).
    const childRead = { ...createReadTool(cwd), description: 'child-read-wrapper' };
    const inheritedCustom = {
      name: 'mcp__orion__query_para',
      label: 'Query PARA',
      description: 'inherited parent def',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      execute: async () => ({ content: [{ type: 'text', text: 'ok' }], details: {} }),
    };

    // Child-shaped services: empty packageSurface, null delegates (the host
    // child path's exact construction).
    const { services } = buildPiHostServices({
      entrypoint: 'subagent',
      conversationId: 'subagent_f4_real',
      packageSurface: null,
      adapterDelegates: null,
      hostRegisteredToolNames: [childRead.name, inheritedCustom.name],
      boundCanUseTool: async () => ({ behavior: 'deny', message: 'no user' }),
      log: () => {},
      noUserAvailable: true,
    });
    const { loader, settingsManager } = buildOrionRuntimeLoader({
      cwd,
      additionalSkillPaths: [],
      compaction: { enabled: false },
      retry: { enabled: true, maxRetries: 3, baseDelayMs: 1000, maxDelayMs: 15000 },
    });
    const registrationReceipt: unknown[] = [];
    const registeredToolDefs: Array<{ name?: string }> = [];
    await loadOrionRuntimePackage(loader, {
      hooksConfig: {},
      hookOptions: { log: () => {}, conversationId: 'subagent_f4_real', requestId: 'req_f4' },
      services,
      registrationReceipt,
      registeredToolDefs,
    });
    // The package load DID stage the two adapter names…
    expect(registeredToolDefs.map((d) => d.name)).toEqual(
      expect.arrayContaining(['spawn_subagent', 'ask_user_question']),
    );
    // …and the host child filter suppresses them (F4 binding: literal zero
    // child-surface delta — children never had these names).
    const childDefs = filterChildExtensionToolDefs(registeredToolDefs);
    expect(childDefs.map((d: { name?: string }) => d.name)).not.toEqual(
      expect.arrayContaining(['spawn_subagent']),
    );

    const { preparePiToolRegistration: prepare } = await import(
      '../../../src-tauri/sidecar/engine/pi-tool-registration.mjs'
    );
    const prepared = prepare({
      baseTools: [childRead],
      customTools: [inheritedCustom],
      contextLabel: 'f4-child-real',
      allowEmpty: true,
    });
    const expectedSurface = extendPreparedWithPackageTools(prepared, childDefs, {
      contextLabel: 'f4-child-real',
    });

    const created = await createAgentSession({
      cwd,
      model: getModel('openai', 'gpt-4.1'),
      sessionManager: SessionManager.inMemory(),
      settingsManager,
      resourceLoader: loader,
      tools: expectedSurface.tools,
      customTools: prepared.customTools,
    });
    createdSessions.push(created.session);

    const active = created.session.getActiveToolNames();
    // Byte-equal to pre-Spec-7 children: base + inherited customs ONLY.
    expect([...active].sort()).toEqual([childRead.name, inheritedCustom.name].sort());
    expect(active).not.toContain('spawn_subagent');
    expect(active).not.toContain('ask_user_question');
  });
});
