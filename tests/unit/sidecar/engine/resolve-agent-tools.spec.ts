import { describe, expect, it, vi } from "vitest";
import { resolveAgentTools } from "../../../../src-tauri/sidecar/engine/resolve-agent-tools.mjs";

function stripMcpPrefix(name: string): string {
  return name.includes("__") ? name.split("__").pop()! : name;
}

function canonical(name: string): string {
  const base = stripMcpPrefix(name);
  const piToClaude: Record<string, string> = {
    read: "Read",
    write: "Write",
    edit: "Edit",
    bash: "Bash",
    find: "Glob",
    grep: "Grep",
    spawn_subagent: "Task",
    ask_user_question: "AskUserQuestion",
  };
  return piToClaude[base] || base;
}

describe("resolveAgentTools", () => {
  it("resolves the same restrictive tools set for Claude and Pi modulo engine names", () => {
    const cfg = {
      slug: "parity-agent",
      tools: ["Read", "Bash", "knowledge_search", "query_para", "skill:media-generation"],
    };
    const claudeAvailable = [
      { name: "Read" },
      { name: "Bash" },
      { name: "knowledge_search" },
      { name: "query_para" },
      { name: "MultiEdit" },
    ];
    const piAvailable = [
      { name: "read" },
      { name: "bash" },
      { name: "knowledge_search" },
      { name: "mcp__orion__query_para" },
      { name: "mcp__orion__manage_task" },
    ];

    const claude = resolveAgentTools(cfg, "claude", claudeAvailable);
    const pi = resolveAgentTools(cfg, "pi", piAvailable);

    expect(new Set(claude.matchedNames.map(canonical))).toEqual(
      new Set(["Read", "Bash", "knowledge_search", "query_para"]),
    );
    expect(new Set(pi.matchedNames.map(canonical))).toEqual(
      new Set(["Read", "Bash", "knowledge_search", "query_para"]),
    );
  });

  it("fails closed and logs when a restrictive list matches nothing", () => {
    const log = vi.fn();
    const result = resolveAgentTools(
      { slug: "typo-agent", tools: ["NotATool"] },
      "pi",
      [{ name: "read" }],
      { log, logLabel: "[test]", toolKind: "base coding tools" },
    );

    expect(result.tools).toEqual([]);
    expect(log.mock.calls.join("\n")).toContain("NotATool");
    expect(log.mock.calls.join("\n")).toContain("disabling base coding tools");
  });

  it("preserves author-facing Claude names when no concrete available list exists", () => {
    const result = resolveAgentTools(
      { tools: ["Read(*)", "Task", "skill:media-generation"] },
      "claude",
      null,
      { keepSkillRefs: true },
    );

    expect(result.names).toEqual(["Read", "Task", "skill:media-generation"]);
    expect(result.tools).toBeNull();
  });
});
