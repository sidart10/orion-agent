import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const mocks = vi.hoisted(() => {
  const bodies = new Map<string, ReturnType<typeof vi.fn>>();
  const makeTool = (name: string) => {
    const execute = vi.fn(async () => ({
      content: [{ type: "text", text: `${name} body ran` }],
    }));
    bodies.set(name, execute);
    return {
      name,
      description: name,
      parameters: { type: "object", properties: {} },
      execute,
    };
  };
  const factory = () => ({
    createReadTool: vi.fn(() => makeTool("read")),
    createWriteTool: vi.fn(() => makeTool("write")),
    createEditTool: vi.fn(() => makeTool("edit")),
    createGrepTool: vi.fn(() => makeTool("grep")),
    createFindTool: vi.fn(() => makeTool("find")),
    createLsTool: vi.fn(() => makeTool("ls")),
    createBashTool: vi.fn(() => makeTool("bash")),
  });
  return { bodies, factory };
});

const packagePaths = vi.hoisted(() => ({
  piCodingAgent: `${process.cwd()}/src-tauri/sidecar/node_modules/@earendil-works/pi-coding-agent/dist/index.js`,
}));
vi.mock("@earendil-works/pi-coding-agent", mocks.factory);
vi.mock(packagePaths.piCodingAgent, mocks.factory);

vi.mock(
  "../../../../src-tauri/sidecar/engine/pi-sandbox/sandbox-runtime.mjs",
  () => ({
    isSandboxAvailable: vi.fn(() => false),
    initSandbox: vi.fn(async () => false),
    wrapCommand: vi.fn(),
    annotateStderr: vi.fn((value: string) => value),
    cleanupAfterCommand: vi.fn(),
    resetSandbox: vi.fn(),
    getSandboxUnavailableReason: vi.fn(() => "test"),
    getViolationStore: vi.fn(),
  }),
);

import { mintBackgroundRunPolicyContext } from "../../../../src-tauri/sidecar/permissions/background-policy.mjs";
import { deriveChildRunPolicyContext } from "../../../../src-tauri/sidecar/permissions/run-policy-context.mjs";
import { createSandboxedPiTools } from "../../../../src-tauri/sidecar/engine/pi-sandbox/index.mjs";

let cwd = "";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.bodies.clear();
  cwd = realpathSync(mkdtempSync(join(tmpdir(), "orion-child-sandbox-")));
});

afterEach(() => {
  rmSync(cwd, { recursive: true, force: true });
});

describe("Pi child sandbox wrapper security", () => {
  it("denies bundled-code writes through minted unbound cron and child policies", async () => {
    const runtime = realpathSync(mkdtempSync(join(homedir(), ".orion-runtime-test-")));
    try {
      const parent = mintBackgroundRunPolicyContext({ containmentRoot: runtime, entrypoint: "cron" });
      const child = deriveChildRunPolicyContext(parent, { requestedCwd: runtime });
      for (const context of [parent, child]) {
        const { tools, policy } = await createSandboxedPiTools({
          cwd: runtime, projectRoot: context.sandboxProjectRoot,
          noUserAvailable: true, enabled: true, log: vi.fn(),
        });
        expect(policy.filesystem.allowWrite).not.toContain(runtime);
        const write = tools.find((tool: any) => tool.name === "write");
        await expect(write.execute("runtime-injection", {
          path: join(runtime, "prompts", "system.md"), content: "injected",
        })).rejects.toThrow();
        expect(mocks.bodies.get("write")).not.toHaveBeenCalled();
      }
    } finally {
      rmSync(runtime, { recursive: true, force: true });
    }
  });

  it("does not grant a cron host's runtime cwd write access", async () => {
    const runtimeDir = join(homedir(), ".orion-test-install", "Resources");
    const { tools, policy } = await createSandboxedPiTools({
      cwd: runtimeDir, noUserAvailable: true, enabled: true, log: vi.fn(),
    });
    expect(policy.filesystem.allowWrite).not.toContain(runtimeDir);
    const write = tools.find((tool: any) => tool.name === "write");
    await expect(write.execute("runtime-write", {
      path: join(runtimeDir, "prompts", "system.md"), content: "injected",
    })).rejects.toThrow();
    expect(mocks.bodies.get("write")).not.toHaveBeenCalled();
  });

  it("allows writes to an explicitly bound user project outside built-in roots", async () => {
    const projectRoot = join(homedir(), ".orion-test-project");
    const { tools, policy } = await createSandboxedPiTools({
      cwd: projectRoot, projectRoot, noUserAvailable: true, enabled: true, log: vi.fn(),
    });
    expect(policy.filesystem.allowWrite).toContain(projectRoot);
    const write = tools.find((tool: any) => tool.name === "write");
    await write.execute("project-write", { path: join(projectRoot, "notes.md"), content: "ok" });
    expect(mocks.bodies.get("write")).toHaveBeenCalledTimes(1);
  });

  it("executes the allowed Orion read wrapper body inside the child cwd", async () => {
    const filePath = join(cwd, "allowed.txt");
    writeFileSync(filePath, "ok");
    const canUseTool = vi.fn(async () => ({ behavior: "allow" }));
    const { tools } = await createSandboxedPiTools({
      cwd,
      canUseTool,
      noUserAvailable: false,
      userPolicyOverride: { filesystem: { allowRead: [cwd] } },
      enabled: true,
      log: vi.fn(),
    });

    const read = tools.find((tool: any) => tool.name === "read");
    await read.execute("read-1", { path: filePath });

    expect(mocks.bodies.get("read")).toHaveBeenCalledTimes(1);
    expect(canUseTool).not.toHaveBeenCalled();
  });

  it("hard-denies a secret write before the vendor tool body runs", async () => {
    const { tools } = await createSandboxedPiTools({
      cwd,
      canUseTool: vi.fn(),
      noUserAvailable: false,
      enabled: true,
      log: vi.fn(),
    });

    const write = tools.find((tool: any) => tool.name === "write");
    await expect(
      write.execute("write-1", { path: join(cwd, ".env"), content: "SECRET=x" }),
    ).rejects.toThrow();
    expect(mocks.bodies.get("write")).not.toHaveBeenCalled();
  });

  it("auto-denies an out-of-root read without prompting or hanging when no user exists", async () => {
    const canUseTool = vi.fn(
      () => new Promise(() => {
        // If invoked, this promise deliberately never resolves. The no-user
        // bridge must bypass it entirely.
      }),
    );
    const { tools } = await createSandboxedPiTools({
      cwd,
      canUseTool,
      noUserAvailable: true,
      enabled: true,
      log: vi.fn(),
    });

    const read = tools.find((tool: any) => tool.name === "read");
    const denied = read.execute("read-2", {
      path: join(homedir(), "orion-child-no-user-outside.txt"),
    });
    await expect(denied).rejects.toThrow();
    expect(canUseTool).not.toHaveBeenCalled();
    expect(mocks.bodies.get("read")).not.toHaveBeenCalled();
  });

  it("Unrestricted child reads outside cwd without path prompts but retains secret-write floors", async () => {
    const outside = join(tmpdir(), `orion-child-unrestricted-${Date.now()}.txt`);
    writeFileSync(outside, "ok");
    const canUseTool = vi.fn(async () => ({ behavior: "allow" }));
    const { tools } = await createSandboxedPiTools({
      cwd,
      canUseTool,
      accessMode: "unrestricted",
      enabled: true,
      log: vi.fn(),
    });

    const read = tools.find((tool: any) => tool.name === "read");
    await read.execute("read-unrestricted", { path: outside });
    expect(mocks.bodies.get("read")).toHaveBeenCalledTimes(1);
    expect(canUseTool).not.toHaveBeenCalled();

    const write = tools.find((tool: any) => tool.name === "write");
    await expect(
      write.execute("write-secret", { path: join(tmpdir(), ".env"), content: "x" }),
    ).rejects.toThrow();
    expect(mocks.bodies.get("write")).not.toHaveBeenCalled();
    rmSync(outside, { force: true });
  });
});
