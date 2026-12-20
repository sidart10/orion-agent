/**
 * Tests for System Reminder Templates (Prompt Architecture v2)
 *
 * Validates template files in prompts/system-reminders/.
 * Templates use HTML-comment frontmatter and ${VARIABLE} interpolation.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { readFileSync, readdirSync, existsSync } from "fs";
import path from "path";

const DIR = path.resolve(__dirname, "../../../prompts/system-reminders");
const SYSTEM_DIR = path.resolve(__dirname, "../../../prompts/system");

function parseFM(c: string): Record<string, string> {
  const m = c.match(/^<!--\n([\s\S]*?)-->/);
  if (!m) return {};
  const fm: Record<string, string> = {};
  for (const l of m[1].split("\n")) {
    const kv = l.match(/^(\w+):\s*(.+)$/);
    if (kv) fm[kv[1]] = kv[2].trim();
  }
  return fm;
}

function getBody(c: string) {
  return c.replace(/^<!--[\s\S]*?-->\n?/, "").trim();
}

function extractVars(b: string) {
  return [...b.matchAll(/\$\{(\w+)\}/g)].map((m) => m[1]);
}

function readTpl(f: string) {
  return readFileSync(path.join(DIR, f), "utf-8");
}

function readMdCorpus(dir: string) {
  return readdirSync(dir)
    .filter((x) => x.endsWith(".md"))
    .sort()
    .map((f) => readFileSync(path.join(dir, f), "utf-8"))
    .join("\n\n");
}

// Old files must be deleted
describe("Old files removed", () => {
  it("no para-context.md", () =>
    expect(existsSync(path.join(DIR, "para-context.md"))).toBe(false));
  it("no para-deadline.md", () =>
    expect(existsSync(path.join(DIR, "para-deadline.md"))).toBe(false));
  it("no hook-success.md (orphaned SDK placeholder)", () =>
    expect(existsSync(path.join(DIR, "hook-success.md"))).toBe(false));
  it("no hook-additional-context.md (orphaned SDK placeholder)", () =>
    expect(existsSync(path.join(DIR, "hook-additional-context.md"))).toBe(false));
  it("no file-modified-externally.md (orphaned, no code wires it)", () =>
    expect(existsSync(path.join(DIR, "file-modified-externally.md"))).toBe(false));
  it("no canvas-components.md (removed with the schema widget renderer, #487)", () =>
    expect(existsSync(path.join(DIR, "canvas-components.md"))).toBe(false));
});

const ALL = [
  "agent-orchestration.md",
  "awareness-datetime.md",
  "awareness-para-snapshot.md",
  "awareness-session-context.md",
  "canvas-media-context.md",
  "canvas-usage.md",
  "connected-services.md",
  "context-budget-critical.md",
  "document-security-warning.md",
  "knowledge-writeback.md",
  "media-generation.md",
  "onboarding-walkthrough.md",
  "para-archive-suggestion.md",
  "para-classification-hint.md",
  "para-cross-link-hint.md",
  "para-deadline-approaching.md",
  "para-deadline-urgent.md",
  "para-entity-templates.md",
  "para-inbox-overflow.md",
  "para-item-captured.md",
  "para-metadata-extraction.md",
  "para-project-context.md",
  "para-resource-stale.md",
  "para-review-due.md",
  "para-stale-project.md",
  "para-tasks-overdue.md",
  "para-tasks-today.md",
  "pi-mcp-proxy-translation.md",
  "scheduling-guidance.md",
];

// Structural validation for every template
describe("Structure", () => {
  it("all files exist", () => {
    for (const f of ALL)
      expect(existsSync(path.join(DIR, f)), `Missing: ${f}`).toBe(true);
  });

  it("no extra files", () => {
    const files = readdirSync(DIR).filter((x) => x.endsWith(".md"));
    for (const f of files)
      expect(ALL.includes(f), `Unexpected: ${f}`).toBe(true);
  });

  describe.each(ALL)("%s", (f) => {
    let c = "",
      fm: Record<string, string> = {},
      b = "";
    beforeAll(() => {
      if (!existsSync(path.join(DIR, f))) return;
      c = readTpl(f);
      fm = parseFM(c);
      b = getBody(c);
    });
    it("frontmatter", () => {
      expect(c).toMatch(/^<!--\n/);
    });
    it("name", () => {
      expect(fm.name).toBeDefined();
    });
    it("description", () => {
      expect(fm.description).toBeDefined();
    });
    it("trigger", () => {
      // trigger must start with 'always' or 'condition' (may have additional description)
      expect(
        fm.trigger === 'always' || fm.trigger?.startsWith('condition'),
        `trigger must be 'always' or start with 'condition', got: ${fm.trigger}`
      ).toBe(true);
    });
    it("variables field", () => {
      expect(fm.variables).toBeDefined();
    });
    it("body", () => {
      expect(b.length).toBeGreaterThan(0);
    });
    it("UPPER vars", () => {
      for (const v of extractVars(b)) expect(v).toMatch(/^[A-Z_]+$/);
    });
    it("declared vars", () => {
      const bv = extractVars(b);
      if (!bv.length) return;
      const d = (fm.variables || "[]")
        .replace(/[\[\]]/g, "")
        .split(",")
        .map((s) => s.trim());
      for (const v of bv) expect(d).toContain(v);
    });
  });
});

// Category A: Ambient Awareness
describe("Category A: Ambient Awareness", () => {
  it("datetime: always, has vars, short", () => {
    const p = path.join(DIR, "awareness-datetime.md");
    if (!existsSync(p)) {
      expect.fail("missing");
      return;
    }
    const c = readTpl("awareness-datetime.md");
    const fm = parseFM(c);
    const b = getBody(c);
    const v = extractVars(b);
    expect(fm.trigger).toBe("always");
    expect(v).toContain("DAY_OF_WEEK");
    expect(v).toContain("DATE");
    expect(v).toContain("TIME");
    expect(v).toContain("TIMEZONE");
    expect(b.length).toBeLessThan(120);
  });

  it("para-snapshot: always, has vars, short", () => {
    const p = path.join(DIR, "awareness-para-snapshot.md");
    if (!existsSync(p)) {
      expect.fail("missing");
      return;
    }
    const c = readTpl("awareness-para-snapshot.md");
    const fm = parseFM(c);
    const b = getBody(c);
    const v = extractVars(b);
    expect(fm.trigger).toBe("always");
    expect(v).toContain("ACTIVE_PROJECTS");
    expect(v).toContain("PROJECT_NAMES");
    expect(v).toContain("AREAS_COUNT");
    expect(v).toContain("RESOURCES_COUNT");
    expect(v).toContain("INBOX_COUNT");
    expect(b).toContain("hook");
    expect(b).toContain("not exact");
    expect(b).not.toContain("active projects");
    expect(b.length).toBeLessThan(200);
  });

  it("session-context: always, has vars, short", () => {
    const p = path.join(DIR, "awareness-session-context.md");
    if (!existsSync(p)) {
      expect.fail("missing");
      return;
    }
    const c = readTpl("awareness-session-context.md");
    const fm = parseFM(c);
    const b = getBody(c);
    const v = extractVars(b);
    expect(fm.trigger).toBe("always");
    expect(v).toContain("SESSION_TYPE");
    expect(v).toContain("PROJECT_CONTEXT");
    expect(v).toContain("MSG_NUMBER");
    expect(b.length).toBeLessThan(150);
  });
});

// Category B: PARA events
describe("Category B: PARA events", () => {
  it("review-due: condition, has vars", () => {
    const p = path.join(DIR, "para-review-due.md");
    if (!existsSync(p)) {
      expect.fail("missing");
      return;
    }
    const c = readTpl("para-review-due.md");
    const fm = parseFM(c);
    const v = extractVars(getBody(c));
    expect(fm.trigger).toBe("condition");
    expect(v).toContain("REVIEW_TYPE");
    expect(v).toContain("ENTITY_NAME");
    expect(v).toContain("ENTITY_TYPE");
    expect(v).toContain("LAST_REVIEW_DATE");
    expect(v).toContain("DAYS_OVERDUE");
    expect(v).toContain("REVIEW_ITEMS");
  });

  it("deadline-approaching: condition, has vars", () => {
    const p = path.join(DIR, "para-deadline-approaching.md");
    if (!existsSync(p)) {
      expect.fail("missing");
      return;
    }
    const c = readTpl("para-deadline-approaching.md");
    const fm = parseFM(c);
    const v = extractVars(getBody(c));
    expect(fm.trigger).toBe("condition");
    expect(v).toContain("DEADLINE_PROJECTS");
  });
});

// Truth contract: ambient reminders are hints with provenance.
describe("Truth Contract", () => {
  it("prompt corpus does not advertise removed fixed MCP surfaces", () => {
    const corpus = `${readMdCorpus(SYSTEM_DIR)}\n${readMdCorpus(DIR)}`;
    expect(corpus).not.toMatch(/\bterminal\b/i);
    expect(corpus).not.toMatch(/\bworkbench\b/i);
    expect(corpus).not.toMatch(/\bcron-management\b/i);
  });

  it("prompt corpus does not tell Orion to blindly trust PARA snapshots", () => {
    const corpus = `${readMdCorpus(SYSTEM_DIR)}\n${readMdCorpus(DIR)}`;
    expect(corpus).not.toMatch(/snapshot is authoritative/i);
    expect(corpus).not.toMatch(/authoritative for current state/i);
    expect(corpus).not.toMatch(/answers listing questions directly from (it|the snapshot)/i);
    expect(corpus).not.toMatch(/without re-fetching/i);
    expect(corpus).not.toMatch(/Listing questions answer from it/i);
    expect(corpus).not.toMatch(/Most listing questions are answerable from the PARA snapshot/i);
  });

  it("task status guidance only names canonical statuses", () => {
    const corpus = `${readMdCorpus(SYSTEM_DIR)}\n${readMdCorpus(DIR)}`;
    expect(corpus).toContain("todo → queued → in_progress → done | blocked");
    expect(corpus).not.toMatch(/task status(?:es| values)?[^.\n]*(registered|planned)/i);
    expect(corpus).not.toMatch(/\bregistered\s*\/\s*planned\b/i);
  });

  it("stateful reminder templates include query provenance or verification guidance", () => {
    expect(getBody(readTpl("para-tasks-overdue.md"))).toContain(
      "DB-backed task query reports",
    );
    expect(getBody(readTpl("para-tasks-overdue.md"))).toContain("query_para");
    expect(getBody(readTpl("para-tasks-today.md"))).toContain(
      "DB-backed task query reports",
    );
    expect(getBody(readTpl("para-inbox-overflow.md"))).toContain(
      "DB-backed inbox query reports",
    );
    expect(getBody(readTpl("para-stale-project.md"))).toContain(
      "Verify with query_para",
    );
    expect(getBody(readTpl("para-resource-stale.md"))).toContain("Verify");
    expect(getBody(readTpl("para-review-due.md"))).toContain(
      "Verify before presenting it as overdue",
    );
    expect(getBody(readTpl("para-project-context.md"))).toContain(
      "Verify with query_para",
    );
  });
});


// Token budget
describe("Budget", () => {
  it("always-on total under 400 chars", () => {
    let t = 0;
    for (const f of [
      "awareness-datetime.md",
      "awareness-para-snapshot.md",
      "awareness-session-context.md",
    ]) {
      const p = path.join(DIR, f);
      if (!existsSync(p)) {
        expect.fail(`Missing: ${f}`);
        return;
      }
      t += getBody(readTpl(f)).length;
    }
    expect(t).toBeLessThan(400);
  });
});
