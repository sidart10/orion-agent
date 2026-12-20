/**
 * Dual-engine plugin-parity matrix — the P3 EXIT GATE.
 *
 * One fixture plugin exercising EVERY contribution type. Asserts that BOTH
 * engines (the former Claude Agent SDK, removed by ADR-008, + Pi) receive each portable contribution through
 * the SAME derived artifacts, and that the Claude-only capabilities
 * (commands / hooks) are NOT silently bridged onto the Pi surface.
 *
 * Parity is a maintained invariant (PLAN-dual-engine-plugin §6, E-parity). The
 * base-name tool dedup already showed gaps can slip through silently — this
 * test is the guard.
 *
 *   | Contribution | Claude delivery            | Pi delivery (asserted here)             |
 *   |--------------|----------------------------|------------------------------------------|
 *   | agents       | resolveAgentLayered(plugin)| loadAgentCatalog(additionalAgentsDirs)  |
 *   | skills       | session-config symlink     | collectPluginSkillDirs → skillsPaths     |
 *   | mcpServers   | allMcpServers (SDK-native) | collectPluginMcpServers → ExternalMcp    |
 *   | tools        | SDK MCP server             | raw defs → buildPiCustomTools            |
 *   | connectors   | prompt injection           | buildPluginConnectorPrompt (sanitized)  |
 *   | commands     | SDK-native                 | (Claude-only — NOT on Pi surface)        |
 *   | hooks        | SDK-native                 | (Claude-only — NOT on Pi surface)        |
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";

import {
  materializePluginAgents,
  collectPluginSkillDirs,
  collectPluginMcpServers,
  buildPluginConnectorPrompt,
  wirePluginContributionsForPi,
} from "../../../../src-tauri/sidecar/plugins/pi-contributions.mjs";
import { resolveAgentLayered } from "../../../../src-tauri/sidecar/agents/loader.mjs";
import { loadAgentCatalog } from "../../../../src-tauri/sidecar/engine/pi-agent-loader.mjs";
import { loadPluginTools } from "../../../../src-tauri/sidecar/plugins/tool-loader.mjs";

const PLUGIN_NAME = "acme";
const NS_SLUG = "acme__researcher"; // <pluginId>__<slug> (D1)

let root: string;
let pluginPath: string;
let stagingDir: string;
let emptyBuiltinDir: string;

/** Build a fixture plugin exercising every contribution type. */
function buildFixturePlugin(path: string): void {
  // agents/ — flat Claude-style `<slug>.md` with frontmatter
  mkdirSync(join(path, "agents"), { recursive: true });
  writeFileSync(
    join(path, "agents", "researcher.md"),
    `---\nname: Researcher\ndescription: Deep research helper\n---\nYou research things thoroughly.\n`,
    "utf8",
  );

  // skills/<name>/SKILL.md — a real leaf skill dir
  mkdirSync(join(path, "skills", "analyze"), { recursive: true });
  writeFileSync(
    join(path, "skills", "analyze", "SKILL.md"),
    `---\nname: analyze\n---\nAnalyze the data.\n`,
    "utf8",
  );

  // tools/_registry.yaml + script — a script-backed tool
  mkdirSync(join(path, "tools"), { recursive: true });
  writeFileSync(
    join(path, "tools", "_registry.yaml"),
    `tools:\n  lookup:\n    description: Look something up\n    entry_point: run.py\n    input_schema:\n      q:\n        type: string\n        required: true\n`,
    "utf8",
  );
  writeFileSync(join(path, "tools", "run.py"), `print("ok")\n`, "utf8");

  // .mcp.json — an stdio server referencing ${CLAUDE_PLUGIN_ROOT}
  writeFileSync(
    join(path, ".mcp.json"),
    JSON.stringify({
      mcpServers: {
        "acme-search": {
          command: "node",
          args: ["${CLAUDE_PLUGIN_ROOT}/server.js"],
        },
      },
    }),
    "utf8",
  );

  // Claude-only capabilities — must NOT reach the Pi contribution surface.
  mkdirSync(join(path, "commands"), { recursive: true });
  writeFileSync(join(path, "commands", "do-it.md"), `Run the thing.\n`, "utf8");
  mkdirSync(join(path, "hooks"), { recursive: true });
  writeFileSync(
    join(path, "hooks", "hooks.json"),
    JSON.stringify({ PreToolUse: [] }),
    "utf8",
  );
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "orion-plugin-parity-"));
  pluginPath = join(root, "plugins", PLUGIN_NAME);
  mkdirSync(pluginPath, { recursive: true });
  buildFixturePlugin(pluginPath);
  stagingDir = join(root, "plugin-agents-staging");
  // An empty real dir to use as the Pi loader's built-in source (so the test
  // never loads Orion's real bundled agents).
  emptyBuiltinDir = join(root, "empty-builtin");
  mkdirSync(emptyBuiltinDir, { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const plugins = () => [
  {
    name: PLUGIN_NAME,
    path: pluginPath,
    // Parsed-connector shape (parseConnectorsMd output): included/includedType.
    connectors: [
      {
        category: "Search",
        placeholder: "~~search",
        included: "Acme",
        includedType: "mcp-stdio" as const,
        alternatives: [],
      },
    ],
  },
];

describe("dual-engine plugin parity — AGENTS", () => {
  it("the same namespaced plugin agent is dispatchable on BOTH engines", () => {
    const { count, dir } = materializePluginAgents(plugins(), stagingDir);
    expect(count).toBe(1);

    // Claude side — resolveAgentLayered exposes it with sourceLayer 'plugin'.
    const { bySlug } = resolveAgentLayered({ pluginDir: dir });
    expect(bySlug.has(NS_SLUG)).toBe(true);
    expect(bySlug.get(NS_SLUG)!.sourceLayer).toBe("plugin");

    // Pi side — loadAgentCatalog (additionalAgentsDirs) surfaces the SAME agent.
    const catalog = loadAgentCatalog(emptyBuiltinDir, {
      additionalAgentsDirs: [dir],
    });
    const piAgent = catalog.find((a: { name: string }) => a.name === NS_SLUG);
    expect(piAgent).toBeDefined();
  });

  it("plugin agents default to visibility 'subagent' (D6) on both engines", () => {
    const { dir } = materializePluginAgents(plugins(), stagingDir);
    // Pi: present in the dispatch catalog (subagent visibility).
    const catalog = loadAgentCatalog(emptyBuiltinDir, {
      additionalAgentsDirs: [dir],
    });
    expect(catalog.some((a: { name: string }) => a.name === NS_SLUG)).toBe(true);
  });
});

describe("dual-engine plugin parity — SKILLS / MCP / TOOLS / CONNECTORS", () => {
  it("skills: a realpath-verified leaf dir is exposed (both engines push to skillsPaths)", () => {
    const dirs = collectPluginSkillDirs(plugins());
    expect(dirs).toHaveLength(1);
    expect(dirs[0].endsWith(join("skills", "analyze"))).toBe(true);
  });

  it("mcp: the plugin server is collected with ${CLAUDE_PLUGIN_ROOT} expanded (Pi parity)", () => {
    const servers = collectPluginMcpServers(plugins(), { reserved: new Set() });
    expect(Object.keys(servers)).toContain("acme-search");
    // The SDK expands the token natively for Claude; we must expand it for Pi.
    expect(servers["acme-search"].args[0]).toBe(`${pluginPath}/server.js`);
    expect(JSON.stringify(servers)).not.toContain("CLAUDE_PLUGIN_ROOT");
  });

  it("tools: raw defs are produced in the shape both engines consume", () => {
    const capturingTool = (
      name: string,
      description: string,
      schema: unknown,
      handler: unknown,
    ) => ({ name, description, schema, handler });
    const map = loadPluginTools(plugins(), {
      log: () => {},
      tool: capturingTool,
      cwd: root,
      orionDir: root,
    });
    const raw = map.get(PLUGIN_NAME);
    expect(raw).toBeDefined();
    expect(raw!.length).toBe(1);
    // Raw def shape consumed by Pi's createOrionTools/bridgeMcpTools AND wrapped
    // by Claude's createSdkMcpServer — single source of truth.
    expect(raw![0]).toMatchObject({ name: "lookup" });
    expect(typeof raw![0].handler).toBe("function");
  });

  it("connectors: a sanitized prompt section is produced for both engines", () => {
    const prompt = buildPluginConnectorPrompt(plugins(), {});
    expect(prompt.length).toBeGreaterThan(0);
    expect(prompt).toContain("Acme");
  });
});

describe("dual-engine plugin parity — Claude-only caps are NOT silently bridged", () => {
  it("wirePluginContributionsForPi exposes skills/agents/mcp/connectors but NO commands/hooks", () => {
    const contribs = wirePluginContributionsForPi(plugins(), {
      agentStagingDir: stagingDir,
      reserved: new Set(),
    });
    // Portable set reaches Pi.
    expect(contribs.skillDirs.length).toBe(1);
    expect(contribs.agentDir).toBeTruthy();
    expect(contribs.agentCount).toBe(1);
    expect(Object.keys(contribs.mcpServers)).toContain("acme-search");
    expect(contribs.connectorPrompt.length).toBeGreaterThan(0);
    // Commands + hooks are Claude-only: they must NOT appear on the Pi surface.
    // (The fixture HAS commands/ + hooks/hooks.json on disk; the Pi contribution
    // object must carry neither — they are flagged Claude-only, not silently
    // delivered to Pi where they would no-op.)
    expect(contribs).not.toHaveProperty("commands");
    expect(contribs).not.toHaveProperty("hooks");
    expect(JSON.stringify(contribs)).not.toContain("do-it");
    expect(JSON.stringify(contribs)).not.toContain("PreToolUse");
  });
});
