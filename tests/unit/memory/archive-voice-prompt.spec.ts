/**
 * Archive-voice prompt regression (ISS-20260419-022 / S-8 T7 quality gate).
 *
 * Validates two things:
 *   1. The inline FALLBACK prompt constant (ARCHIVE_VOICE_PROMPT in
 *      askArchive.ts) contains the canonical voice rules.
 *   2. The static file (prompts/tasks/memory-archive-voice.md) exists
 *      and has the required sections.
 *
 * This is the structural guardrail — it cannot judge voice quality. Run
 * the manual voice review (T9) against 5+ real questions for that.
 */

import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";

import { ARCHIVE_VOICE_PROMPT } from "@/lib/memory/askArchive";

describe("memory-archive-voice prompt — inline constant", () => {
  it("contains imperative MUST rules (at least 5)", () => {
    const mustCount = (ARCHIVE_VOICE_PROMPT.match(/\bMUST\b/g) ?? []).length;
    expect(mustCount).toBeGreaterThanOrEqual(5);
  });

  it("contains imperative NEVER rules (at least 5)", () => {
    const neverCount = (ARCHIVE_VOICE_PROMPT.match(/\bNEVER\b/g) ?? []).length;
    expect(neverCount).toBeGreaterThanOrEqual(5);
  });

  it("enforces second person", () => {
    expect(ARCHIVE_VOICE_PROMPT).toMatch(/second person/i);
    expect(ARCHIVE_VOICE_PROMPT).toMatch(/\byou\b/i);
  });

  it("forbids italics explicitly", () => {
    expect(ARCHIVE_VOICE_PROMPT).toMatch(/italics?/i);
  });

  it("forbids bullet points explicitly", () => {
    expect(ARCHIVE_VOICE_PROMPT).toMatch(/bullet/i);
  });

  it("forbids bold explicitly", () => {
    expect(ARCHIVE_VOICE_PROMPT).toMatch(/bold/i);
  });

  it("forbids emoji explicitly", () => {
    expect(ARCHIVE_VOICE_PROMPT).toMatch(/emoji/i);
  });

  it("forbids first person explicitly", () => {
    expect(ARCHIVE_VOICE_PROMPT).toMatch(/first person/i);
  });

  it("requires superscript citations", () => {
    expect(ARCHIVE_VOICE_PROMPT).toMatch(/superscript/i);
    // Every superscript digit 1-9 must appear somewhere in the prompt.
    for (const ch of ["¹", "²", "³", "⁴", "⁵", "⁶", "⁷", "⁸", "⁹"]) {
      expect(ARCHIVE_VOICE_PROMPT).toContain(ch);
    }
  });

  it("describes the Sources list shape", () => {
    expect(ARCHIVE_VOICE_PROMPT).toMatch(/Sources:/);
  });

  it("defines the ---  separator", () => {
    expect(ARCHIVE_VOICE_PROMPT).toContain("---");
  });

  it("includes a few-shot example in the correct voice", () => {
    // Example should itself contain "you" and at least one superscript.
    expect(ARCHIVE_VOICE_PROMPT).toMatch(/Correct output:/i);
    // The few-shot should not contain italic markdown.
    const fewShotStart = ARCHIVE_VOICE_PROMPT.indexOf("Correct output:");
    const fewShot = ARCHIVE_VOICE_PROMPT.slice(fewShotStart);
    expect(fewShot).not.toMatch(/\*[^*\n]+\*/); // single-asterisk italics
    expect(fewShot).not.toMatch(/_[A-Za-z][^_\n]*_/); // underscore italics
  });

  it("forbids curly quotes and uses straight quotes in examples", () => {
    const fewShotStart = ARCHIVE_VOICE_PROMPT.indexOf("Correct output:");
    const fewShot = ARCHIVE_VOICE_PROMPT.slice(fewShotStart);
    expect(fewShot).not.toMatch(/[\u2018\u2019\u201C\u201D]/);
  });

  it("requires 3 to 4 paragraphs", () => {
    expect(ARCHIVE_VOICE_PROMPT).toMatch(/3 to 4 paragraphs/i);
  });

  it("addresses the insufficient-context failure mode", () => {
    expect(ARCHIVE_VOICE_PROMPT).toMatch(
      /insufficient|does not contain|no material/i,
    );
  });
});

describe("memory-archive-voice prompt — static file", () => {
  const filePath = resolve(
    __dirname,
    "../../../prompts/tasks/memory-archive-voice.md",
  );

  it("file exists", () => {
    expect(existsSync(filePath)).toBe(true);
  });

  it("is substantive (>=80 lines)", () => {
    const content = readFileSync(filePath, "utf-8");
    const lineCount = content.split("\n").length;
    expect(lineCount).toBeGreaterThanOrEqual(80);
  });

  it("has at least 4 top-level sections", () => {
    const content = readFileSync(filePath, "utf-8");
    const sectionCount = (content.match(/^## /gm) ?? []).length;
    expect(sectionCount).toBeGreaterThanOrEqual(4);
  });

  it("mentions Identity, Voice Rules, Citation Protocol, Example", () => {
    const content = readFileSync(filePath, "utf-8");
    expect(content).toMatch(/^## Identity/m);
    expect(content).toMatch(/^## Voice Rules/m);
    expect(content).toMatch(/^## Citation Protocol/m);
    expect(content).toMatch(/^## Few-Shot Example/m);
  });

  it("addresses the 'When context is insufficient' failure mode", () => {
    const content = readFileSync(filePath, "utf-8");
    expect(content).toMatch(/## When Context Is Insufficient/i);
  });

  it("example output contains superscript citations", () => {
    const content = readFileSync(filePath, "utf-8");
    expect(content).toMatch(/[¹²³⁴⁵⁶⁷⁸⁹]/);
  });
});
