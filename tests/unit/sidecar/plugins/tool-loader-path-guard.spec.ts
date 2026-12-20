/**
 * Plugin script-tool path guard (issue #678).
 *
 * The containment check must work with both path flavours: on Windows
 * `path.resolve` returns backslash-separated paths, so a hard-coded
 * `toolsDir + '/'` prefix test rejected every tool there. The helper takes
 * the path module as a parameter so `path.win32` can be exercised on any OS.
 */

import { describe, it, expect, afterEach } from "vitest";
import path from "path";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "fs";
import { tmpdir } from "os";

import {
  isScriptInsideToolsDir,
  loadPluginTools,
} from "../../../../src-tauri/sidecar/plugins/tool-loader.mjs";

describe("isScriptInsideToolsDir", () => {
  describe("win32 paths", () => {
    const toolsDir = "C:\\Users\\me\\Orion\\plugins\\acme\\tools";

    it("accepts a script inside tools\\", () => {
      expect(
        isScriptInsideToolsDir(toolsDir, `${toolsDir}\\run.py`, path.win32),
      ).toBe(true);
    });

    it("accepts a script in a nested directory of tools\\", () => {
      expect(
        isScriptInsideToolsDir(toolsDir, `${toolsDir}\\sub\\run.py`, path.win32),
      ).toBe(true);
    });

    it("rejects an entry_point that climbs out of tools\\", () => {
      const scriptPath = path.win32.resolve(
        path.win32.join(toolsDir, "..\\..\\evil.py"),
      );
      expect(isScriptInsideToolsDir(toolsDir, scriptPath, path.win32)).toBe(false);
    });

    it("rejects a sibling directory sharing the tools prefix", () => {
      expect(
        isScriptInsideToolsDir(
          toolsDir,
          "C:\\Users\\me\\Orion\\plugins\\acme\\tools-evil\\run.py",
          path.win32,
        ),
      ).toBe(false);
    });

    it("rejects a script on a different drive", () => {
      expect(
        isScriptInsideToolsDir(toolsDir, "D:\\evil.py", path.win32),
      ).toBe(false);
    });

    it("rejects the tools directory itself", () => {
      expect(isScriptInsideToolsDir(toolsDir, toolsDir, path.win32)).toBe(false);
    });
  });

  describe("posix paths", () => {
    const toolsDir = "/home/me/Orion/plugins/acme/tools";

    it("accepts a script inside tools/", () => {
      expect(
        isScriptInsideToolsDir(toolsDir, `${toolsDir}/run.py`, path.posix),
      ).toBe(true);
    });

    it("accepts a file whose name starts with two dots", () => {
      expect(
        isScriptInsideToolsDir(toolsDir, `${toolsDir}/..run.py`, path.posix),
      ).toBe(true);
    });

    it("rejects an entry_point that climbs out of tools/", () => {
      const scriptPath = path.posix.resolve(
        path.posix.join(toolsDir, "../../../evil.py"),
      );
      expect(isScriptInsideToolsDir(toolsDir, scriptPath, path.posix)).toBe(false);
    });

    it("rejects a sibling directory sharing the tools prefix", () => {
      expect(
        isScriptInsideToolsDir(
          toolsDir,
          "/home/me/Orion/plugins/acme/tools-evil/run.py",
          path.posix,
        ),
      ).toBe(false);
    });

    it("rejects the tools directory itself", () => {
      expect(isScriptInsideToolsDir(toolsDir, toolsDir, path.posix)).toBe(false);
    });
  });
});

describe("loadPluginTools path guard", () => {
  let root: string;

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
  });

  it("loads a contained script and skips one that escapes tools/", () => {
    root = mkdtempSync(path.join(tmpdir(), "orion-tool-guard-"));
    const pluginDir = path.join(root, "acme");
    mkdirSync(path.join(pluginDir, "tools"), { recursive: true });
    writeFileSync(path.join(pluginDir, "tools", "ok.py"), "print('ok')\n");
    writeFileSync(path.join(root, "evil.py"), "print('evil')\n");
    writeFileSync(
      path.join(pluginDir, "tools", "_registry.yaml"),
      [
        "tools:",
        "  ok_tool:",
        "    entry_point: ok.py",
        "  evil_tool:",
        "    entry_point: ../../evil.py",
        "",
      ].join("\n"),
    );

    const logs: string[] = [];
    const map = loadPluginTools([{ name: "acme", path: pluginDir }], {
      log: (msg: string) => logs.push(msg),
      tool: (name: string) => ({ name }),
      cwd: root,
      orionDir: root,
    });

    expect(map.get("acme")?.map((t: { name: string }) => t.name)).toEqual([
      "ok_tool",
    ]);
    expect(logs.some((l) => l.includes("escapes tools/ directory"))).toBe(true);
  });
});
